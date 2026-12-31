import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { TestContext } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { act, createElement, StrictMode } from 'react';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as jsxRuntime from 'react/jsx-runtime';
import * as editor from '../src/editor.ts';
import type { Photo } from '../src/editor';
import * as latestTask from '../src/latestTask.ts';
import * as pixelClient from '../src/pixelClient.ts';
import * as viewport from '../src/pixelViewport.ts';
import * as editorShortcuts from '../src/editorShortcuts.ts';
import * as previewPhoto from '../src/previewPhoto.ts';
import * as sourceErrors from '../src/sourceError.ts';
import * as histogram from '../src/histogram.ts';
import { usesSolverLayout } from '../src/frame-ui/settings.ts';
import * as frameGeometryApi from '../src/frame-ui/geometry.ts';
import * as frameInspection from '../src/previewFrameInspection.ts';
import * as frameOutput from '../src/frame-ui/output.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { initialBrushTool } from '../src/brushTool.ts';

function load(file: string, dependencies: Record<string, unknown> = {}) {
  const code = ts.transpileModule(readFileSync(new URL(`../src/${file}.tsx`, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const modules: Record<string, unknown> = { react: React, 'react/jsx-runtime': jsxRuntime, ...dependencies };
  const module = { exports: { default: () => null } };
  vm.compileFunction(code, ['require', 'module', 'exports'])((id: string) => {
    assert.ok(id in modules, id);
    return modules[id];
  }, module, module.exports);
  return module.exports;
}

const noop = () => null;
const Preview = load('Preview', {
  'react-dom': { flushSync },
  './editor': editor, './latestTask': latestTask, './pixelClient': pixelClient, './pixelViewport': viewport,
  './editorShortcuts.ts': editorShortcuts, './previewPhoto.ts': previewPhoto, './sourceError.ts': sourceErrors, './histogram': histogram,
  './frame-ui/settings.ts': { usesSolverLayout }, './frame-ui/geometry.ts': frameGeometryApi,
  './nativePhoto': { copyFrame: ({ frame, frameWidth, caption }) => ({ frame, frameWidth, caption }),
    nativeFrameEdit: ({ frame, frameWidth, caption }) => ({ ...editor.initialEdit, frame, frameWidth, caption }) },
  './HistogramPanel': load('HistogramPanel'),
  './MaskOverlay': { default: noop }, './NativeMaskOverlay': { default: noop },
  './NativeBrushOverlay': { default: noop }, './PixelInspector': { default: noop },
  './PreviewFrameDetail': load('PreviewFrameDetail', { './previewFrameInspection.ts': frameInspection }),
  './previewFrameInspection.ts': frameInspection, './frame-ui/output.ts': frameOutput, './preview-frame-inspection.css': {},
  'lucide-react': new Proxy({}, { get: () => noop }),
}).default as React.ComponentType<any>;

// ReactDOM commits the real JSX and refs; only the host DOM and image I/O are simulated.
class HostNode extends EventTarget {
  parentNode: HostNode | null = null;
  children: HostNode[] = [];
  attrs = new Map<string, string>();
  style = {};
  constructor(ownerDocument: any, tagName: string, namespaceURI = 'http://www.w3.org/1999/xhtml', nodeType = 1, content = '') {
    super(); Object.assign(this, { ownerDocument, tagName, namespaceURI, nodeType, content });
  }
  declare readonly ownerDocument: any;
  declare readonly tagName: string;
  declare readonly namespaceURI: string;
  declare readonly nodeType: number;
  declare private content: string;
  get nodeName() { return this.tagName; }
  get textContent(): string { return this.content + this.children.map(child => child.textContent).join(''); }
  set textContent(value: string) { this.content = value; for (const child of [...this.children]) this.removeChild(child); }
  get nodeValue() { return this.content; }
  set nodeValue(value: string) { this.content = value; }
  setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  appendChild(child: HostNode) { this.insertBefore(child, null); }
  insertBefore(child: HostNode, next: HostNode | null) {
    child.parentNode?.removeChild(child);
    this.children.splice(next === null ? this.children.length : this.children.indexOf(next), 0, child);
    child.parentNode = this;
  }
  removeChild(child: HostNode) {
    const index = this.children.indexOf(child);
    assert.notEqual(index, -1);
    this.children.splice(index, 1);
    child.parentNode = null;
  }
  find(predicate: (node: HostNode) => boolean): HostNode | undefined {
    if (predicate(this)) return this;
    for (const child of this.children) { const match = child.find(predicate); if (match) return match; }
  }
}
class Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  constructor(data: Uint8ClampedArray, width: number, height: number) { this.data = data; this.width = width; this.height = height; }
}
class TestImage {
  naturalWidth = 3; naturalHeight = 2;
  source = '';
  pixels = new Uint8ClampedArray(Array.from({ length: 6 }, () => [64, 128, 192, 255]).flat());
  onload?: () => void;
  set src(value: string) { this.source = value; queueMicrotask(() => this.onload?.()); }
}
class HostCanvas extends HostNode {
  width = 0; height = 0;
  source = '';
  pixels = new Uint8ClampedArray();
  draw?: { input: TestImage | HostCanvas; rect: number[] };
  getContext() {
    return {
      canvas: this,
      clearRect: noop, fillRect: noop, save: noop, restore: noop, translate: noop, scale: noop, rotate: noop,
      drawImage: (input: TestImage | HostCanvas, ...rect: number[]) => {
        this.draw = { input, rect }; this.source = input.source; this.pixels = input.pixels.slice();
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => new Pixels(this.pixels.slice(), w, h),
      putImageData: (pixels: Pixels) => { this.pixels = pixels.data; },
    };
  }
}

function photo(id: string, engine: Photo['engine']): Photo {
  const source = { id, name: id, src: `blob:${id}`, width: 3, height: 2 };
  const edit = { ...editor.initialEdit, frame: 'none' as const };
  return engine === 'lightcraft' ? { ...source, engine, edit: { ...edit, native: initialNativeSettings() } }
    : { ...source, engine, edit };
}
const fatal = () => Object.assign(new Error('native 처리기를 회수하지 못했습니다.'), { code: 'cleanup', fatal: true });

function mount(t: TestContext, footerExpanded = false) {
  const doc: any = {
    nodeType: 9, activeElement: null, addEventListener: noop, removeEventListener: noop,
    createElement: (tag: string) => tag === 'canvas' ? new HostCanvas(doc, tag) : new HostNode(doc, tag),
    createElementNS: (ns: string, tag: string) => new HostNode(doc, tag, ns),
    createTextNode: (text: string) => new HostNode(doc, '#text', '', 3, text),
  };
  const container = new HostNode(doc, 'DIV');
  const window = { document: doc, HTMLIFrameElement: class {} };
  doc.defaultView = window; doc.documentElement = container; doc.body = container;
  const frames = new Map<number, () => void>();
  let frameId = 0;
  const globals = { window, document: doc, Image: TestImage, ImageData: Pixels, IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: { getItem: (key: string) => key === 'photoframe-footer-expanded' && footerExpanded ? 'on' : null },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (callback: () => void) => { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  };
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(container);
  t.after(async () => {
    try { await act(async () => root.unmount()); }
    finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  type Rendered = Awaited<ReturnType<typeof editor.renderPhoto>>;
  const jobs: { photo: Photo; resolve: (result: Rendered) => void; reject: (reason: Error) => void }[] = [];
  const nativeRenderer = {
    render: (photo: Photo) => new Promise<Rendered>((resolve, reject) => jobs.push({ photo, resolve, reject })),
    stop: noop,
    resume: () => assert.fail('Canvas 전환이 native 세션을 복구하면 안 됩니다.'),
  };
  const props = { before: false, zoom: 1, brush: initialBrushTool(), nativeRenderer, paused: false,
    setBefore: noop, setZoom: noop, toggleTools: noop, relink: noop, update: noop, updateNative: noop, brushError: noop };
  return {
    jobs, container,
    canvas: () => container.find(node => node instanceof HostCanvas) as HostCanvas,
    alert: () => container.find(node => node.attrs.get('role') === 'alert')?.textContent,
    show: (photo: Photo, before = false, trialBase?: Photo) => act(async () => root.render(createElement(StrictMode, null,
      createElement(Preview, { ...props, key: 'native-helper', photo, before, trialBase })))),
    frame: () => act(async () => {
      const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback());
    }),
    reject: (index: number, error: Error) => act(async () => jobs[index].reject(error)),
    finishNative: (index: number, geometry?: Rendered['geometry']) => act(async () => {
      const canvas = new HostCanvas(doc, 'canvas');
      canvas.width = geometry ? 2 * geometry.width : 3;
      canvas.height = geometry ? 2 * geometry.height : 2;
      canvas.source = jobs[index].photo.src;
      jobs[index].resolve({ canvas: canvas as unknown as HTMLCanvasElement, geometry: geometry!, backend: 'native', milliseconds: 1,
        histogram: histogram.histogram(new Uint8ClampedArray([64, 128, 192, 255])) });
    }),
    detach: () => act(async () => root.render(null)),
  };
}

const hidden = (node: HostNode | null) => node?.attrs.get('class')?.split(' ').includes('canvas-loading') ?? false;

test('a look trial reuses the exact applied photo and discards its reference on exit', async t => {
  const h = mount(t), base = photo('tower', 'lightcraft');
  await h.show(base); await h.frame(); await h.finishNative(0);
  const applied = h.canvas();
  const candidate = { ...base, edit: { ...base.edit } } as Photo;
  await h.show(candidate, false, base);
  const reference = h.container.find(node => node.attrs.get('aria-label') === '현재 적용한 색감') as HostCanvas;
  assert.ok(reference.draw?.input === applied);
  assert.ok(!reference.parentNode?.attrs.has('hidden'));
  assert.equal(h.jobs.length, 1);
  await h.frame(); await h.finishNative(1);
  assert.equal(h.jobs.length, 2);
  await h.show(base);
  assert.deepEqual([reference.width, reference.height], [0, 0]);
  await h.show(candidate, false, { ...base });
  const stale = h.container.find(node => node.attrs.get('aria-label') === '현재 적용한 색감') as HostCanvas;
  assert.ok(stale.parentNode?.attrs.has('hidden'));
  assert.ok(!stale.draw);
});

test('the footer canvas copies only the painted text strip and refreshes for comparison', async t => {
  const h = mount(t, true), source = photo('print', 'lightcraft');
  source.edit.frame = 'split-signature';
  const geometry = { width: 80, height: 100, scale: 1, x: 10, y: 0, imageWidth: 60, imageHeight: 90,
    footer: { x: 10, y: 90, width: 60, height: 10 }, innerFrame: { x: 10, y: 0, width: 60, height: 100 } };
  const footer = () => h.container.find(node => node.attrs.get('aria-label') === '출력 프레임 하단') as HostCanvas | undefined;
  await h.show(source); await h.frame(); await h.finishNative(0, geometry);
  const detail = footer()!;
  assert.ok(detail);
  assert.equal(detail.draw?.input, h.canvas());
  assert.deepEqual(detail.draw?.rect, [20, 178, 120, 22, 0, 0, 120, 22]);
  assert.notEqual(detail.parentNode?.parentNode, h.canvas().parentNode?.parentNode);

  await h.show(source, true); await h.frame();
  assert.equal(footer(), undefined);
  assert.deepEqual([detail.width, detail.height], [0, 0]);
  await h.finishNative(1, geometry);
  assert.deepEqual(footer()?.draw?.rect, detail.draw?.rect);
});

test('late native fatal leaves the Canvas result visible on the same React mount and still blocks native photos', async t => {
  const h = mount(t), native = photo('native', 'lightcraft'), canvas = photo('canvas', undefined);
  await h.show(native); await h.frame();
  const surface = h.canvas(), stage = surface.parentNode?.parentNode;
  assert.deepEqual(h.jobs.map(job => job.photo.id), [native.id]);

  await h.show(canvas); await h.frame();
  assert.equal(h.canvas(), surface);
  assert.equal(surface.parentNode?.parentNode, stage);
  assert.equal(surface.attrs.get('aria-label'), 'canvas, 보정 후 미리보기');
  assert.deepEqual([surface.source, surface.width, surface.height, surface.pixels.length], [canvas.src, 3, 2, 24]);
  assert.match(h.container.textContent, /3 × 2 px.*암부 0\.0% · 명부 0\.0%/);
  const meta = h.container.find(node => node.attrs.get('class') === 'preview-meta');
  assert.equal(meta?.children[0].attrs.get('title'), 'canvas');
  assert.match(meta?.children.at(-1)?.attrs.get('title') ?? '', /기본 처리 · \d+ms/);
  assert.equal(hidden(surface), false);
  assert.equal(hidden(surface.parentNode), false);
  assert.equal(h.alert(), undefined);

  const failure = fatal();
  await h.reject(0, failure);
  assert.equal(h.alert(), undefined, '이전 native 오류가 Canvas 위에 표시되면 안 됩니다.');
  assert.equal(hidden(surface.parentNode), false);
  assert.equal(surface.source, canvas.src);
  assert.match(h.container.textContent, /3 × 2 px.*암부 0\.0% · 명부 0\.0%/);

  await h.show(native);
  assert.equal(h.canvas(), surface);
  assert.equal(h.alert(), failure.message, '후속 native 요청이 실패하기 전에도 기존 fatal이 남아 있어야 합니다.');
  assert.equal(hidden(surface.parentNode), true);
  await h.frame();
  await h.finishNative(1);
  assert.equal(surface.source, native.src, '후속 native 렌더가 실제로 캔버스에 그려져야 합니다.');
  assert.equal(h.alert(), failure.message);
  assert.equal(hidden(surface.parentNode), true);
});

test('normal Superseded allows the queued native render to display', async t => {
  const h = mount(t), native = photo('native', 'lightcraft');
  await h.show(native); await h.frame();
  await h.show(native, true); await h.frame();
  assert.equal(h.jobs.length, 1);
  await h.reject(0, new latestTask.Superseded());
  assert.equal(h.jobs.length, 2);
  await h.finishNative(1);
  assert.equal(h.alert(), undefined);
  assert.equal(h.canvas().source, native.src);
  assert.equal(hidden(h.canvas()), false);
  assert.equal(hidden(h.canvas().parentNode), false);
});

test('late fatal after unmount does not affect a later Preview and its pending job', async t => {
  const h = mount(t);
  await h.show(photo('previous', 'lightcraft')); await h.frame();
  const previous = h.canvas();
  await h.detach();
  assert.equal(h.container.children.length, 0);
  const later = photo('later', 'lightcraft');
  await h.show(later); await h.frame();
  assert.notEqual(h.canvas(), previous);
  assert.deepEqual(h.jobs.map(job => job.photo.id), ['previous', 'later']);
  await h.reject(0, fatal());
  await h.finishNative(1);
  assert.equal(h.alert(), undefined);
  assert.equal(h.canvas().source, later.src);
  assert.equal(hidden(h.canvas().parentNode), false);
});
