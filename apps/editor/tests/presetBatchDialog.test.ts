import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as patchModule from '../src/nativeColorPatch.ts';
import * as nativeSettings from '../src/nativeSettings.ts';
import { readXmpPreset } from '../src/xmpPreset.ts';
import type PresetBatchDialog from '../src/PresetBatchDialog';

type Props = React.ComponentProps<typeof PresetBatchDialog>;
const patch: Props['patch'] = { format: 'photoframe-color-patch', version: 1, controls: { 'light.exposure': 2 } };
const photos: Props['photos'] = [-1, 1].map((exposure, index) => ({ id: String(index), name: `${index}.jpg`, width: 8, height: 6, src: `local-${index}`,
  engine: 'lightcraft', edit: { frame: 'none', frameWidth: 0, caption: '', native: { ...nativeSettings.initialNativeSettings(), controls: { 'light.exposure': exposure } } } }));
const report = (extra = '') => readXmpPreset(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"><rdf:Description crs:PresetType="Normal" crs:Name="&lt;b&gt;이름&lt;/b&gt;" crs:ProcessVersion="6.7" crs:Exposure2012="2" crs:Contrast2012="50" ${extra}/></rdf:RDF>`);
const source = readFileSync(new URL('../src/PresetBatchDialog.tsx', import.meta.url), 'utf8')
  .replace('return <dialog', 'return __probe(<dialog').replace('</dialog>;', '</dialog>);');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const reports: Record<string, unknown> = {};
vm.compileFunction(ts.transpileModule(readFileSync(new URL('../src/XmpPresetControls.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText,
  ['require', 'exports'])((key: string) => key === 'react/jsx-runtime' ? jsx : {}, reports);
async function harness(t: TestContext, overrides: Partial<Props> = {}) {
  const doc: any = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null };
  const win = Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} });
  const container: any = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc,
    addEventListener() {}, removeEventListener() {}, textContent: '' };
  doc.documentElement = container; doc.body = container; doc.defaultView = win;
  const globals = Object.entries({ window: win, document: doc }).map(([key, value]) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    return () => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key);
  });
  let tree: any, closed = false;
  const applied: { targets: Parameters<Props['apply']>[0]; acknowledged: boolean }[] = [];
  const deps: Record<string, unknown> = { react: React, 'react/jsx-runtime': jsx, './nativeSettings': nativeSettings, './nativeColorPatch': patchModule,
    './XmpPresetControls': reports, './batch-adjust.css': {} };
  const api: any = {};
  const dialog = { showModal() {}, close() {} }; // No native/browser dialog is opened.
  vm.compileFunction(compiled, ['require', 'exports', '__probe'])((key: string) => { assert.ok(key in deps, key); return deps[key]; }, api,
    (value: any) => { tree = value; tree.props.ref.current = dialog; return null; });
  const props: Props = { name: '<b>이름</b>', photos, patch, initialStrength: 50,
    apply: (targets, acknowledged) => applied.push({ targets, acknowledged }), close: () => { closed = true; }, ...overrides };
  const root = createRoot(container);
  t.after(async () => { root.unmount(); await new Promise<void>(resolve => setImmediate(resolve)); globals.forEach(restore => restore()); });
  flushSync(() => root.render(React.createElement(React.StrictMode, null, React.createElement(api.default, props))));
  const nodes = (node: any): any[] => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const find = (type: string, match: (props: any) => boolean = () => true) => {
    const node = nodes(tree).find(node => node.type === type && match(node.props)); assert.ok(node, type); return node.props;
  };
  return { find, applied, get closed() { return closed; }, get tree() { return tree; },
    primary: () => find('button', props => props.className === 'primary-button'),
    strength: (index: number, value: number) => flushSync(() => find('input', props => props['aria-label'] === `${index}.jpg 프리셋 강도`).onChange({ currentTarget: { valueAsNumber: value } })),
    acknowledge: (value: boolean) => flushSync(() => find('input', props => props.type === 'checkbox').onChange({ target: { checked: value } })),
  };
}

test('real React preset dialog shows independent baseline values and applies common/individual strength', async t => {
  const h = await harness(t);
  const html = renderToStaticMarkup(h.tree);
  assert.match(html, /노출 -1 → 0.5/);
  assert.match(html, /노출 1 → 1.5/);
  assert.match(html, /&lt;b&gt;이름&lt;\/b&gt;/);
  flushSync(() => h.find('input', p => p.type === 'range').onChange({ currentTarget: { valueAsNumber: 100 } }));
  h.strength(0, 0);
  flushSync(() => h.primary().onClick());
  assert.deepEqual(h.applied, [{ targets: [{ id: '0', strength: 0 }, { id: '1', strength: 100 }], acknowledged: true }]);
  assert.equal(photos[0].edit.native.controls['light.exposure'], -1);
});

test('preset dialog requires fresh report acknowledgment and rejects invalid numbers', async t => {
  const h = await harness(t, { report: report() });
  assert.equal(h.primary().disabled, true);
  flushSync(() => h.primary().onClick()); assert.deepEqual(h.applied, []);
  assert.match(renderToStaticMarkup(h.tree), /Contrast2012.*미지원 · 적용 제외/);
  h.acknowledge(true);
  for (const value of [NaN, Infinity, -1, 101]) {
    h.strength(1, value);
    assert.equal(h.primary().disabled, true);
    flushSync(() => h.primary().onClick()); assert.deepEqual(h.applied, []);
  }
  h.strength(1, 12.5);
  assert.equal(h.primary().disabled, false);
  flushSync(() => h.primary().onClick());
  assert.equal(h.applied[0].targets[1].strength, 12.5);
});

test('blocked report remains disabled at zero strength and cancel invalidates captured apply', async t => {
  const h = await harness(t, { report: report('crs:CameraProfile="Adobe Color"'), initialStrength: 0 });
  h.acknowledge(true);
  assert.equal(h.primary().disabled, true);
  flushSync(() => h.primary().onClick()); assert.deepEqual(h.applied, []);
  assert.match(renderToStaticMarkup(h.tree), /CameraProfile: Adobe Color/);
  const stale = h.primary().onClick;
  flushSync(() => h.find('button', p => p['aria-label'] === '프리셋 일괄 적용 취소').onClick());
  flushSync(stale);
  assert.equal(h.closed, true);
  assert.deepEqual(h.applied, []);
});

test('failed application stays open with an error and preserves the draft', async t => {
  const h = await harness(t, { apply: () => { throw new Error('전체 작업 사전 검사 실패'); } });
  flushSync(() => h.primary().onClick());
  assert.equal(h.closed, false);
  assert.equal(h.find('p', p => p.role === 'alert').children, '전체 작업 사전 검사 실패');
  assert.equal(h.find('input', p => p['aria-label'] === '0.jpg 프리셋 강도').value, 50);
});
