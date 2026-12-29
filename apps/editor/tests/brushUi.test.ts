import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as brushApi from '../src/nativeBrush.ts';
import * as toolApi from '../src/brushTool.ts';
import * as settings from '../src/nativeSettings.ts';
import * as perspective from '../src/nativePerspective.ts';
import * as composition from '../src/nativeComposition.ts';
import * as viewportApi from '../src/pixelViewport.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const rangeControls = () => null;
function nodes(node: any): any[] { return Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : []; }
function load(file: string, dependencies: Record<string, unknown>, probe?: (node: any) => null) {
  let source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  if (probe) {
    const start = source.lastIndexOf('  return <div '), end = source.lastIndexOf('</div>;');
    assert.ok(start >= 0 && end > start);
    source = source.slice(0, start) + source.slice(start, end).replace('  return <div ', '  return __probe(<div ') + '</div>);' + source.slice(end + '</div>;'.length);
  }
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} as any };
  const modules: Record<string, unknown> = { react: React, 'react/jsx-runtime': jsxRuntime, './nativeBrush': brushApi, './brushTool': toolApi,
    './NativeMaskRangeControls': { NativeMaskRangeControls: rangeControls },
    './nativePerspective': perspective, './nativeSettings': settings, './nativeComposition': composition, './pixelViewport': viewportApi, ...dependencies };
  vm.compileFunction(code, ['require', 'module', 'exports', '__probe'])((name: string) => { assert.ok(name in modules, name); return modules[name]; }, module, module.exports, probe);
  return module.exports;
}
async function mount(t: TestContext, file: string, props: any, rect = { left: 20, top: 30, width: 600, height: 300 }, parentClass = 'photo-stage') {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const doc: any = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null };
  const events = new EventTarget(), win: any = { document: doc, HTMLIFrameElement: class {}, event: undefined,
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events) };
  const container: any = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc, addEventListener() {}, removeEventListener() {}, textContent: '' };
  doc.documentElement = container; doc.body = container; doc.defaultView = win;
  class FocusNode extends EventTarget {
    readonly className: string;
    readonly parentElement: FocusNode | null;
    constructor(className = '', parentElement: FocusNode | null = null) { super(); this.className = className; this.parentElement = parentElement; }
    ownerDocument = doc;
    matches(selector: string) { return selector === `.${this.className}`; }
    contains(target: FocusNode | null): boolean { return target === this || !!target?.parentElement && this.contains(target.parentElement); }
    focus() {
      const from = doc.activeElement;
      if (from === this) return;
      doc.activeElement = this;
      // This harness has no DOM bubbling or keyboard navigation; deliver focusout to the photo's parent.
      if (parent.contains(from)) parent.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: this }));
    }
  }
  const parent = new FocusNode(parentClass), fitPhoto = new FocusNode('canvas-wrap', parent);
  Object.assign(parent, { querySelector: (selector: string) => selector === ':scope > .canvas-wrap' && parentClass === 'photo-stage' ? fitPhoto : null });
  for (const [key, value] of Object.entries({ window: win, document: doc, Node: FocusNode, devicePixelRatio: 1.5,
    ResizeObserver: class { observe() {} disconnect() {} }, matchMedia: () => ({ addEventListener() {}, removeEventListener() {} }) })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  let tree: any, currentProps = props, image: any;
  const captures = new Set<number>();
  const host = Object.assign(new FocusNode('', parent), { getBoundingClientRect: () => rect, setPointerCapture: (id: number) => captures.add(id),
    hasPointerCapture: (id: number) => captures.has(id), releasePointerCapture: (id: number) => captures.delete(id) });
  const canvas = { width: 0, height: 0, getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    putImageData: (pixels: any) => { image = pixels; } }) };
  const loaded = load(file, { './NativeBrushOverlay': { default: () => null } }, node => {
    tree = node; node.props.ref.current = host;
    nodes(node).filter(n => n.type === 'canvas').forEach(n => { n.props.ref.current = canvas; }); return null;
  });
  const root = createRoot(container);
  const draw = () => flushSync(() => root.render(React.createElement(React.StrictMode, null, React.createElement(loaded.default, currentProps))));
  t.after(async () => { flushSync(() => root.unmount()); await tick(); for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } });
  draw(); await tick();
  return { get tree() { return tree; }, get image() { return image; }, host, parent, fitPhoto,
    get focused() { return doc.activeElement; },
    async focus(target: FocusNode) { flushSync(() => target.focus()); await tick(); },
    outside: new FocusNode('toolbar'),
    async blur() { flushSync(() => window.dispatchEvent(new Event('blur'))); await tick(); },
    async change(patch: any) { currentProps = { ...currentProps, ...patch }; draw(); await tick(); },
    async event(name: string, patch: any = {}) {
      const event = { pointerId: 7, isPrimary: true, pointerType: 'mouse', button: name === 'onPointerMove' ? -1 : 0,
        buttons: name === 'onPointerUp' ? 0 : 1, clientX: 170, clientY: 130,
        currentTarget: host, nativeEvent: {}, preventDefault() {}, stopPropagation() {}, ...patch };
      flushSync(() => tree.props[name](event)); await tick(); return event;
    },
    async dpi(ratio: number) { (globalThis as any).devicePixelRatio = ratio; flushSync(() => events.dispatchEvent(new Event('resize'))); await tick(); },
  };
}
function binding() {
  const commits: any[] = [], errors: string[] = [];
  const photo = { id: 'p', src: 'blob:working', original: { src: 'blob:original', width: 200, height: 100 }, width: 200, height: 100,
    engine: 'lightcraft', name: 'synthetic', edit: { frame: 'none', frameWidth: 6, caption: '', native: settings.initialNativeSettings() } };
  return { commits, errors, props: { photo, selected: null, tool: { ...toolApi.initialBrushTool(), active: true, size: .05 }, showMask: true,
    commit: (patch: any, expected: any) => { commits.push({ patch, expected }); return true; }, error: (text: string) => errors.push(text),
    viewKey: 'fit-1', viewport: () => ({ photo: { left: 20, top: 30, width: 600, height: 300 }, clip: { left: 20, top: 30, width: 600, height: 300 } }) } };
}
for (const pointerType of ['mouse', 'pen', 'touch']) test(`real React brush handlers show a draft/cursor and commit coalesced ${pointerType} samples plus pointer-up exactly once`, async t => {
  const b = binding(), h = await mount(t, 'NativeBrushOverlay.tsx', b.props);
  await h.event('onPointerDown', { pointerType }); await h.event('onPointerMove', { pointerType, clientX: 240, nativeEvent: { getCoalescedEvents: () => [200, 220].map(clientX => ({ pointerId: 7, pointerType, buttons: 1, clientX, clientY: 130 })) } });
  assert.equal(b.commits.length, 0); assert.ok(h.image.data.some((n: number, i: number) => i % 4 === 3 && n > 0));
  assert.ok(nodes(h.tree).some(n => n.type === 'span' && n.props.style.borderRadius === '50%'));
  await h.event('onPointerUp', { pointerId: 99, pointerType }); assert.equal(b.commits.length, 0);
  await h.event('onPointerUp', { pointerType, clientX: 280 }); await h.event('onLostPointerCapture'); await h.event('onPointerUp');
  assert.equal(b.commits.length, 1); assert.equal(b.commits[0].expected, b.props.photo);
  const points = b.commits[0].patch.native.masks[0].shape.strokes[0].points;
  assert.equal(points.length, 5); assert.equal(points.at(-1).x, (280 - 20) / 600);
  assert.deepEqual(b.errors, []); assert.equal(b.props.photo.edit.native.masks, undefined);
});
for (const interruption of ['window blur', 'fit photo focusout', 'inspector host focusout', 'primary release while right held', 'right button up without a release move']) {
  test(`brush discards the entire draft on ${interruption} and accepts the next stroke`, async t => {
    const b = binding(), detail = interruption === 'inspector host focusout';
    const h = await mount(t, 'NativeBrushOverlay.tsx', b.props, undefined, detail ? 'pixel-inspector' : 'photo-stage');
    const original = structuredClone(b.props.photo);
    const draftWidth = () => nodes(h.tree).find(n => n.type === 'canvas').props.ref.current.width;
    if (interruption.endsWith('focusout')) await h.focus(detail ? h.parent : h.fitPhoto);
    await h.event('onPointerDown');
    assert.ok(draftWidth() > 0);
    if (interruption === 'primary release while right held') {
      await h.event('onPointerMove', { button: 2, buttons: 3, clientX: 190 });
      assert.ok(draftWidth() > 0);
      await h.event('onPointerMove', { button: 0, buttons: 2, clientX: 210 });
      await h.event('onPointerMove', { button: -1, buttons: 2, clientX: 240 });
    } else {
      await h.event('onPointerMove', { clientX: 210 });
      if (interruption === 'window blur') await h.blur();
      else if (interruption.endsWith('focusout')) await h.focus(h.outside);
    }
    const beforeUp = draftWidth();
    const right = interruption === 'primary release while right held' || interruption.startsWith('right button');
    await h.event('onPointerUp', { button: right ? 2 : 0, clientX: 270 });
    assert.equal(b.commits.length, 0, JSON.stringify(b.commits[0]?.patch.native.masks[0].shape.strokes[0].points));
    if (!interruption.startsWith('right button')) assert.equal(beforeUp, 0);
    assert.deepEqual(b.props.photo, original);
    assert.deepEqual(b.errors, []);
    assert.equal(draftWidth(), 0);

    await h.focus(h.outside);
    await h.event('onPointerDown', { clientX: 180 });
    assert.equal(h.focused, detail ? h.parent : h.host);
    await h.event('onPointerMove', { clientX: 220 });
    // Moving from the anchor to another target inside the same photo must not cancel.
    await h.focus(detail ? h.host : h.fitPhoto);
    await h.event('onPointerUp', { clientX: 260 });
    assert.equal(b.commits.length, 1);
    assert.equal(b.commits[0].expected, b.props.photo);
    assert.deepEqual(b.commits[0].patch.native.masks[0].shape.strokes[0].points.map((point: any) => point.x), [180, 220, 260].map(x => (x - 20) / 600));
    assert.deepEqual(b.errors, []);
  });
}
for (const cancel of ['onPointerCancel', 'onLostPointerCapture', 'photo', 'source', 'settings', 'view', 'tool']) {
  test(`real brush draft is discarded on ${cancel}, including late old handlers`, async t => {
    const b = binding(), h = await mount(t, 'NativeBrushOverlay.tsx', b.props);
    await h.event('onPointerDown'); const oldUp = h.tree.props.onPointerUp;
    if (cancel.startsWith('on')) await h.event(cancel);
    else if (cancel === 'photo') await h.change({ photo: { ...b.props.photo, id: 'other' } });
    else if (cancel === 'source') await h.change({ photo: { ...b.props.photo, original: { ...b.props.photo.original, src: 'blob:replacement' } } });
    else if (cancel === 'settings') await h.change({ photo: { ...b.props.photo, edit: { ...b.props.photo.edit, native: settings.setNativeControl(b.props.photo.edit.native, 'light.exposure', 1) } } });
    else if (cancel === 'view') await h.change({ viewKey: '1:1-pan' });
    else await h.change({ tool: { ...b.props.tool, erase: true } });
    oldUp({ pointerId: 7, currentTarget: h.host });
    assert.equal(b.commits.length, 0); assert.deepEqual(b.errors, []);
  });
}
test('actual PixelInspector gives full image position with pan, DPI and fractional grid alignment', async t => {
  const b = binding(), host = { left: 20.2, top: 30.3, width: 600, height: 300 };
  const pixels = { width: 2000, height: 1000, data: new Uint8ClampedArray(2000 * 1000 * 4) };
  const h = await mount(t, 'PixelInspector.tsx', { pixels, exit() {}, brush: b.props }, host);
  const layer = () => nodes(h.tree).find(n => typeof n.props.viewport === 'function');
  let rect = layer().props.viewport(h.host), position = viewportApi.pixelWindow(2000, 1000, 900, 450, { x: 0, y: 0 });
  assert.equal(rect.photo.width, 2000 / 1.5);
  assert.equal(rect.photo.left, Math.round(host.left * 1.5) / 1.5 + position.offsetX / 1.5);
  await h.event('onPointerDown'); await h.event('onPointerMove', { clientX: 190 }); await h.event('onPointerUp');
  const panned = layer().props.viewport(h.host); assert.equal(panned.photo.left, rect.photo.left + 20);
  await h.dpi(2); rect = layer().props.viewport(h.host); assert.equal(rect.photo.width, 1000); assert.equal(rect.clip.width, 600);
  assert.ok(rect.photo.left < host.left); assert.equal(rect.photo.height, 500);
});
test('brush controls expose add/select/erase/options and separate photo movement without inserting empty strokes', () => {
  const changes: any[] = [], tools: any[] = [], selected: any[] = [];
  const module = load('NativeCompositionControls.tsx', { './AdvancedControls': { ScalarControl: () => null } });
  let tree: any;
  const props: any = { value: settings.initialNativeSettings(), width: 200, height: 100, overlay: true, toggleOverlay() {}, selected: null,
    select: (id: any) => selected.push(id), brush: toolApi.initialBrushTool(), setBrush: (tool: any) => tools.push(tool), onChange: (value: any) => changes.push(value) };
  function Probe() { tree = module.NativeMaskControls(props); return null; }
  const render = () => renderToStaticMarkup(React.createElement(Probe));
  render(); nodes(tree).find(n => n.type === 'button' && n.props.children === '브러시 마스크 추가').props.onClick();
  assert.equal(tools.at(-1).active, true); assert.equal(selected.at(-1), null); assert.deepEqual(changes, []);
  props.brush = tools.at(-1); render();
  for (const label of ['브러시 반경', '경계 부드러움', '흐름', '최대 농도']) assert.ok(nodes(tree).some(n => n.props.label === label));
  nodes(tree).find(n => n.props.label === '흐름').props.onChange(35); assert.equal(tools.at(-1).flow, 35);
  nodes(tree).find(n => n.type === 'button' && n.props.children === '사진 이동').props.onClick(); assert.equal(tools.at(-1).active, false);
  props.value = { ...settings.initialNativeSettings(), version: 4, masks: [{ id: 3, enabled: true, invert: false,
    adjust: { exposure: 0, contrast: 0, saturation: 0, amount: 100 }, shape: { kind: 'brush', strokes: [{
      points: [{ x: .5, y: .5 }], size: .025, feather: 50, flow: 100, density: 100, erase: false }] } }] };
  props.brush = tools.at(-1); render();
  nodes(tree).find(n => n.type === 'button' && Array.isArray(n.props.children) && n.props.children.includes('브러시')).props.onClick();
  assert.equal(selected.at(-1), 3); props.selected = 3; props.brush = tools.at(-1); render();
  const eraser = nodes(tree).find(n => n.type === 'button' && n.props.children === '지우개');
  assert.equal(eraser.props.disabled, false); eraser.props.onClick(); assert.equal(tools.at(-1).erase, true);
  assert.deepEqual(changes, []);
});

test('actual mask controls apply and remove range on the selected mask without changing its shape or other masks', () => {
  const loaded = load('NativeCompositionControls.tsx', { './AdvancedControls': { ScalarControl: () => null } });
  const values: any[] = [];
  const value: settings.NativeSettings = { ...settings.initialNativeSettings(), version: 2, masks: [] };
  value.masks = [composition.createNativeMask(value, 'radial', 200, 100), { ...composition.createNativeMask(value, 'linear', 200, 100), id: 2 }];
  const original = structuredClone(value);
  const props: any = { value, width: 200, height: 100, overlay: false, toggleOverlay() {}, selected: 2,
    select() {}, brush: toolApi.initialBrushTool(), setBrush() {}, onChange: (next: any) => values.push(next) };
  let tree: any;
  function Probe() { tree = loaded.NativeMaskControls(props); return null; }
  const render = () => renderToStaticMarkup(React.createElement(Probe));
  render();
  nodes(tree).find(node => node.type === rangeControls).props.onChange({ kind: 'luminance', min: .2, max: .8, feather: .1 });
  assert.equal(values[0].version, 6); assert.equal(values[0].masks[0].range, undefined);
  assert.equal(values[0].masks[1].range.kind, 'luminance'); assert.deepEqual(value, original);
  assert.deepEqual(values[0].masks.map((mask: any) => mask.shape), value.masks.map(mask => mask.shape));
  props.value = values[0]; render();
  nodes(tree).find(node => node.type === rangeControls).props.onChange(undefined);
  assert.equal(Object.hasOwn(values[1].masks[1], 'range'), false);
});


test('perspective React controls produce v5 without changing existing masks', () => {
  const scalars: any[] = [], edits: any[] = [];
  const { NativeGeometryControls } = load('NativeCompositionControls.tsx', {
    './AdvancedControls': { ScalarControl: (props: any) => { scalars.push(props); return null; } },
  });
  const value = settings.initialNativeSettings();
  renderToStaticMarkup(React.createElement(NativeGeometryControls, { value, onChange: (v: any) => edits.push(v), width: 200, height: 100 }));
  const horizontal = scalars.find(s => s.label === '가로 원근'), vertical = scalars.find(s => s.label === '세로 원근');
  assert.equal(horizontal.min, -25); assert.equal(vertical.max, 25);
  horizontal.onChange(20);
  assert.equal(edits[0].version, 5); assert.equal(edits[0].composition.perspective.horizontal, 20);
  assert.equal(value.version, 1); assert.equal(value.composition, undefined);
});

test('a source-short perspective linear mask leaves the current edit, selection and brush tool untouched', () => {
  const changes: unknown[] = [], tools: unknown[] = [], selections: unknown[] = [], overlays: unknown[] = [];
  let value = composition.withPerspective(settings.initialNativeSettings(), { horizontal: 25, vertical: 0 }, 96, 64);
  for (const delta of [{ x0: .4, x1: .6 }, { y0: .5 - .5 / 64, y1: .5 + .5 / 64 }, { x0: .1, x1: .3 }]) {
    value = composition.withNativeCrop(value, { ...composition.compositionOf(value).crop, ...delta }, 96, 64);
  }
  const module = load('NativeCompositionControls.tsx', { './AdvancedControls': { ScalarControl: () => null } });
  const props = { value, width: 96, height: 64, overlay: false, selected: 7,
    brush: { ...toolApi.initialBrushTool(), active: true },
    onChange: (next: unknown) => changes.push(next), setBrush: (next: unknown) => tools.push(next),
    select: (next: unknown) => selections.push(next), toggleOverlay: () => overlays.push(true) };
  let tree: any;
  function Probe() { tree = module.NativeMaskControls(props); return null; }
  renderToStaticMarkup(React.createElement(Probe));
  const before = structuredClone({ value, brush: props.brush });
  assert.doesNotThrow(() => nodes(tree).find(n => n.type === 'button' && n.props.children === '선형 마스크 추가').props.onClick());
  assert.deepEqual({ changes, tools, selections, overlays }, { changes: [], tools: [], selections: [], overlays: [] });
  assert.deepEqual({ value, brush: props.brush }, before);
});

test('perspective brush React draft uses a transformed cursor and commits v5', async t => {
  const b = binding();
  b.props.photo.edit.native = composition.withPerspective(b.props.photo.edit.native, { horizontal: 25, vertical: -25 }, 200, 100);
  const h = await mount(t, 'NativeBrushOverlay.tsx', b.props);
  await h.event('onPointerDown'); await h.event('onPointerMove', { clientX: 240 });
  const cursor = nodes(h.tree).find(n => n.type === 'polyline');
  assert.ok(cursor); assert.equal(/NaN|Infinity/.test(cursor.props.points), false);
  assert.ok(h.image.data.some((n: number, i: number) => i % 4 === 3 && n > 0));
  await h.event('onPointerUp', { clientX: 250 });
  assert.equal(b.errors.length, 0); assert.equal(b.commits.length, 1);
  assert.equal(b.commits[0].patch.native.version, 5);
  assert.deepEqual(b.commits[0].patch.native.composition, b.props.photo.edit.native.composition);
});
