import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import * as batch from '../src/batchEdit.ts';
import { defaultAdjustments } from '../src/adjustments.ts';

const source = readFileSync(new URL('../src/BatchAdjustDialog.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const recipe = (brightness: number) => JSON.stringify({ format: 'photoframe-recipe', version: 1, edit: { brightness, temperature: 40 } });
function harness() {
  const slots: any[] = [], effects: (() => () => void)[] = [], applied: batch.BatchPatch[] = [];
  let cursor = 0, tree: any, cleanup = () => {}, closed = false;
  const deps: Record<string, unknown> = { './batchEdit': batch, './batch-adjust.css': {}, 'react/jsx-runtime': jsx,
    react: {
      useState(initial: any) { const slot = slots[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial }; return [slot.value, (next: any) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }]; },
      useRef(current: any) { return slots[cursor++] ??= { current }; },
      useEffect(effect: () => () => void) { if (!effects.length) effects.push(effect); },
    },
  };
  const api: any = {};
  vm.compileFunction(compiled, ['require', 'exports'])((key: string) => { assert.ok(key in deps, key); return deps[key]; }, api);
  const close = () => { closed = true; cleanup(); };
  const draw = () => { cursor = 0; tree = api.default({ engine: 'canvas', names: ['a', 'b'], recipe: recipe(20), copiedRecipe: recipe(70), apply: (patch: batch.BatchPatch) => applied.push(patch), close }); };
  const nodes = (node: any): any[] => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const find = (type: string, match: (props: any) => boolean = () => true) => { const node = nodes(tree).find(node => node.type === type && match(node.props)); assert.ok(node, type); return node.props; };
  draw(); tree.props.ref.current = { showModal() {}, close() {} }; cleanup = effects[0]();
  return { draw, applied, close, get closed() { return closed; }, find,
    primary: () => find('button', p => p.className === 'primary-button'),
    check: () => { find('input', p => p.type === 'checkbox').onChange({ target: { checked: true } }); draw(); },
    read: (file: any) => find('input', p => p.type === 'file').onChange({ target: { files: [file], value: 'picked' } }),
  };
}

test('batch dialog requires explicit fields and applies only the checked value', () => {
  const h = harness(); assert.equal(h.primary().disabled, true);
  h.check(); h.primary().onClick(); assert.equal(h.applied.length, 1);
  const photos = [{ id: 'a', name: 'a', src: 'local', width: 1, height: 1, edit: { ...defaultAdjustments, frame: 'none' as const, frameWidth: 0, caption: '' } }];
  const next = batch.applyBatchPatch(photos, ['a'], h.applied[0], () => {});
  assert.equal(next[0].edit.brightness, 20); assert.equal(next[0].edit.temperature, 0);
  h.close();
});

test('batch dialog ignores superseded reads and prevents a stale apply while reading', async () => {
  const h = harness(); h.check(); const staleApply = h.primary().onClick;
  let resolve!: (text: string) => void;
  const pending = h.read({ name: 'slow.json', size: 50, text: () => new Promise<string>(done => { resolve = done; }) });
  staleApply(); assert.equal(h.applied.length, 0); h.draw(); assert.equal(h.primary().disabled, true);
  h.find('button', p => p.children === '복사한 보정').onClick(); h.draw();
  resolve(recipe(99)); await pending; h.draw();
  h.check(); h.primary().onClick();
  const photos = [{ id: 'a', name: 'a', src: 'local', width: 1, height: 1, edit: { ...defaultAdjustments, frame: 'none' as const, frameWidth: 0, caption: '' } }];
  assert.equal(batch.applyBatchPatch(photos, ['a'], h.applied[0], () => {})[0].edit.brightness, 70);
  h.close();
});

test('batch dialog rejects malformed JSON without silently applying its previous recipe', async () => {
  const h = harness(); h.check(); const staleApply = h.primary().onClick;
  await h.read({ name: 'bad.json', size: 10, text: async () => '{broken' }); h.draw();
  assert.equal(h.primary().disabled, true); assert.ok(h.find('p', p => p.role === 'alert').children);
  staleApply(); assert.equal(h.applied.length, 0);
  h.close();
});

test('batch dialog cancellation invalidates the pending file result', async () => {
  const h = harness(); let resolve!: (text: string) => void;
  const pending = h.read({ name: 'slow.json', size: 50, text: () => new Promise<string>(done => { resolve = done; }) });
  h.close(); resolve(recipe(99)); await pending;
  assert.equal(h.closed, true); assert.deepEqual(h.applied, []);
});
