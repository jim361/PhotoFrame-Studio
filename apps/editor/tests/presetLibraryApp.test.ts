import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsxRuntime from 'react/jsx-runtime';
import * as libraryModule from '../src/presetLibrary.ts';
import type XmpPresetControls from '../src/XmpPresetControls';
import type { PresetLibraryControlsProps } from '../src/PresetLibraryControls';
import type { PresetEntry } from '../src/presetLibrary.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
function load<T>(code: string, deps: Record<string, unknown>): T {
  const compiled = ts.transpileModule(code, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const module = { exports: {} };
  vm.compileFunction(compiled, ['require', 'module', 'exports'])(id => {
    assert.ok(Object.hasOwn(deps, id), `unexpected dependency ${id}`);
    return deps[id];
  }, module, module.exports);
  return module.exports as T;
}
const controlsDeps = { react: React, 'react/jsx-runtime': jsxRuntime, './xmp-preset.css': {} };
const controls = load<{ default: typeof XmpPresetControls }>(read('../src/XmpPresetControls.tsx'), controlsDeps);
const { default: LibraryControls } = load<{ default: (props: PresetLibraryControlsProps) => React.ReactElement }>(
  read('../src/PresetLibraryControls.tsx'), { ...controlsDeps, './XmpPresetControls': controls, './presetLibrary.ts': libraryModule });
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const xmpText = (name = '보관한 색', extra = '', exposure = 2) =>
  `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/">
    <rdf:Description rdf:about="" crs:PresetType="Normal" crs:Name="${name}" crs:ProcessVersion="6.7"
      crs:Exposure2012="${exposure}" crs:Saturation="30" crs:Contrast2012="60" ${extra}/>
  </rdf:RDF>`;
function store(initial: string | null = null) {
  let raw = initial, blocked = false, serial = 0, observer: (() => void) | undefined, gate: Promise<void> | undefined;
  let queued: (() => void) | undefined;
  const library = libraryModule.createPresetLibrary({
    storage: () => ({
      getItem: () => raw,
      setItem: (_, value) => { if (blocked) throw new Error('disk full'); raw = value; },
    }),
    locks: () => ({ async request(_key, _options, task) { queued?.(); if (gate) await gate; return task(); } }),
    id: () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`,
    observe: change => { observer = change; return () => { observer = undefined; }; },
  });
  return { library, get raw() { return raw; }, failWrite() { blocked = true; },
    outside(value: string | null) { raw = value; observer?.(); },
    waitForWrite() {
      const arrived = deferred<void>(), release = deferred<void>(); queued = () => arrived.resolve(); gate = release.promise;
      return { arrived: arrived.promise, release: () => release.resolve() };
    },
  };
}
function mount(t: TestContext, element: React.ReactElement) {
  const doc: any = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null };
  const win = Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} });
  const container: any = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc, addEventListener() {}, removeEventListener() {}, textContent: '' };
  doc.documentElement = container; doc.body = container; doc.defaultView = win;
  const globals = Object.entries({ window: win, document: doc }).map(([key, value]) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    return () => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key);
  });
  const root = createRoot(container);
  t.after(async () => { root.unmount(); await tick(); globals.forEach(restore => restore()); });
  const render = (next: React.ReactElement) => flushSync(() => root.render(React.createElement(React.StrictMode, null, next)));
  render(element);
  return render;
}
type Node = React.ReactElement<Record<string, any>>;
function find(tree: Node | null, match: (node: Node) => boolean): Node {
  function search(value: React.ReactNode): Node | undefined {
    if (Array.isArray(value)) {
      for (const child of value) { const found = search(child); if (found) return found; }
    } else if (React.isValidElement<Record<string, any>>(value)) {
      if (match(value)) return value;
      return search(value.props.children);
    }
  }
  const node = search(tree);
  assert.ok(node, 'expected library control');
  return node;
}
const label = (tree: Node | null, name: string) => find(tree, node => node.props['aria-label'] === name);
const button = (tree: Node | null, name: string) => find(tree, node => node.type === 'button'
  && (node.props.children === name || Array.isArray(node.props.children) && node.props.children[0] === name));
const html = (tree: Node | null) => renderToStaticMarkup(tree);
const click = (node: Node) => flushSync(() => node.props.onClick());
const check = (node: Node) => flushSync(() => node.props.onChange({ currentTarget: { checked: true } }));
const fileInput = (tree: Node | null) => label(tree, '라이브러리에 보관할 XMP 파일');
function pick(tree: Node | null, file: Pick<File, 'name' | 'size' | 'text'>) {
  const currentTarget = { files: [file], value: file.name };
  flushSync(() => fileInput(tree).props.onChange({ currentTarget }));
  assert.equal(currentTarget.value, '');
}
function pendingFile() {
  const wait = deferred<string>();
  return { file: { name: '느림.xmp', size: 20, text: () => wait.promise }, resolve: wait.resolve };
}
test('optional batch callback validates source and clears confirmation when selected XMP changes or is deleted', async t => {
  const { library, outside } = store();
  const id = await library.addXmp('같은이름1.xmp', xmpText('같은 이름'));
  await library.addXmp('같은이름2.xmp', xmpText('같은 이름', '', 1));
  await library.addXmp('blocked.xmp', xmpText('차단', 'crs:CameraProfile="Adobe Color"'));
  const sent: [PresetEntry, number, boolean][] = [];
  let tree: Node | null = null;
  const previews: PresetEntry[] = [];
  const props: PresetLibraryControlsProps = { library, onSelect: entry => previews.push(entry), close() {}, onBatch: (...values) => sent.push(values) };
  function ProbeControls() { tree = LibraryControls(props); return null; }
  mount(t, React.createElement(ProbeControls));
  const send = () => button(tree, '여러 사진에 적용');
  click(button(tree, '부드럽게'));
  assert.deepEqual(previews, [], 'Row selection must not fire the App preview callback');
  click(send());
  assert.deepEqual(sent.pop(), [library.getSnapshot().entries[0], 100, false]);
  click(label(tree, '선택 프리셋 미리보기'));
  assert.deepEqual(previews, [library.getSnapshot().entries[0]]);
  assert.match(html(tree), /같은이름1\.xmp.*같은이름2\.xmp/);
  click(button(tree, '같은 이름'));
  assert.equal(send().props.disabled, true);
  click(send()); assert.deepEqual(sent, []);
  const confirmation = find(tree, node => node.type === 'label' && React.Children.toArray(node.props.children).includes('미검증 부분 적용 확인'));
  check(find(confirmation, node => node.type === 'input'));
  assert.equal(send().props.disabled, false);
  click(send());
  assert.deepEqual(sent.pop(), [library.getSnapshot().entries.find(entry => entry.id === id), 100, true]);
  const document = { format: 'photoframe-preset-library', version: 1, builtinFavorites: [],
    entries: [{ id, fileName: '같은이름1.xmp', xmp: xmpText('같은 이름', '', 3), favorite: false }] };
  const reading = pendingFile(); pick(tree, reading.file);
  flushSync(() => outside(JSON.stringify(document)));
  reading.resolve(xmpText('늦은 읽기')); await tick(); await tick();
  assert.equal(library.getSnapshot().entries.some(entry => entry.name === '늦은 읽기'), false);
  assert.equal(send().props.disabled, true);
  flushSync(() => outside(null));
  assert.doesNotMatch(html(tree), /여러 사진에 적용/);
  flushSync(() => outside(JSON.stringify(document)));
  assert.equal(send().props.disabled, true);
  const blocked = await library.addXmp('blocked.xmp', xmpText('차단', 'crs:CameraProfile="Adobe Color"'));
  assert.ok(blocked); await tick();
  click(button(tree, '차단')); assert.equal(send().props.disabled, true);
  click(send()); assert.deepEqual(sent, []);
});
