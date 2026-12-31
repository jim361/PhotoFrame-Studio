import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsxRuntime from 'react/jsx-runtime';
import * as editor from '../src/editor.ts';
import * as editorShortcuts from '../src/editorShortcuts.ts';
import type { Photo } from '../src/editor';
import * as previewPhoto from '../src/previewPhoto.ts';
import * as sourceErrors from '../src/sourceError.ts';
import * as latestTask from '../src/latestTask.ts';
import * as viewport from '../src/pixelViewport.ts';
import { designedFrames, isDesignedFrame } from '../src/frame-ui/settings.ts';
import { usesSolverLayout } from '../src/frame-ui/settings.ts';
import * as frameGeometryApi from '../src/frame-ui/geometry.ts';
import * as frameInspection from '../src/previewFrameInspection.ts';
import * as frameOutput from '../src/frame-ui/output.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { nativeToOutput } from '../src/nativeComposition.ts';
import { initialBrushTool } from '../src/brushTool.ts';
import type { ProcessingRuntime } from '../src/nativeRuntime.ts';

const { designedGeometry } = frameGeometryApi;

const photo = (engine: 'canvas' | 'lightcraft' = 'canvas', frame: Photo['edit']['frame'] = 'instax-square'): Photo => ({
  id: 'photo', name: 'photo', src: 'working', width: 2400, height: 400,
  original: { src: 'original', width: 2400, height: 400 },
  ...(engine === 'lightcraft' ? { engine, edit: { frame, frameWidth: 6, native: initialNativeSettings(), frameDesign: { fit: 'cover' } } }
    : { engine, edit: { ...editor.initialEdit, frame, frameDesign: { fit: 'cover' }, masks: [{ id: 'mask', shape: 'radial', x: 0, y: 1, radiusX: .2, radiusY: .2, angle: 0 }] } }),
} as Photo);

test('only seven designed mask fit previews get a detached photo; source, corrections and frame design stay intact', () => {
  for (const engine of ['canvas', 'lightcraft'] as const) for (const frame of designedFrames) {
    const original = photo(engine, frame), snapshot = structuredClone(original);
    const preview = previewPhoto.maskPreviewPhoto(original, true, false, false);
    assert.notEqual(preview, original); assert.notEqual(preview.edit, original.edit);
    assert.equal(preview.edit.frame, 'none');
    assert.deepEqual({ ...preview.edit, frame }, original.edit);
    assert.deepEqual(original, snapshot);
    preview.edit.frameDesign!.fit = 'contain';
    assert.equal(original.edit.frameDesign!.fit, 'cover');
    for (const [mask, before, detail] of [[false, false, false], [true, true, false], [true, false, true]]) {
      assert.equal(previewPhoto.maskPreviewPhoto(original, mask, before, detail), original);
    }
  }
  for (const frame of ['none', 'white', 'instant'] as const) {
    const original = photo('canvas', frame);
    assert.equal(previewPhoto.maskPreviewPhoto(original, true, false, false), original);
  }
});

// Execute the real component and effect callbacks. Only hook scheduling and browser I/O are adapted.
const compiled = ts.transpileModule(readFileSync(new URL('../src/Preview.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
type PreviewProps = Parameters<typeof import('../src/Preview').default>[0];
type LayoutSource = ReturnType<typeof editor.canvasPrintSourceSize>;
function harness(original: Photo, loadFailure?: Error, geometryFor?: (input: Photo, layoutSource: LayoutSource) => ReturnType<typeof editor.frameGeometry>) {
  const slots: any[] = [], layoutEffects: (() => void)[] = [], effects: (() => void)[] = [], frames = new Map<number, () => void>();
  const jobs: Photo[] = [], detailJobs: Photo[] = [], disposals: string[] = [];
  const edges: { photoEdge: number; previewEdge?: number }[] = [];
  const renderedCanvases: { width: number; height: number }[] = [], draws: [number, number][] = [];
  const resize: string[] = [], clears: number[][] = [], contextOptions: (CanvasRenderingContext2DSettings | undefined)[] = [];
  let surfaceWidth = 0, surfaceHeight = 0, contextAvailable = true;
  const surface = {
    get width() { return surfaceWidth; }, set width(value) { resize.push('width'); surfaceWidth = value; },
    get height() { return surfaceHeight; }, set height(value) { resize.push('height'); surfaceHeight = value; },
    getContext: (_kind: string, options?: CanvasRenderingContext2DSettings) => {
      contextOptions.push(options);
      if (!contextAvailable) return null;
      return {
        clearRect: (...rect: number[]) => clears.push(rect),
        drawImage: (rendered: { width: number; height: number }) => draws.push([rendered.width, rendered.height]),
      };
    },
  };
  let cursor = 0, dirty = true, tree: any, frameId = 0, renderFailure: Error | undefined;
  let unmounted = false, writesAfterUnmount = 0;
  let held: (() => void) | undefined, hold = false;
  const depsEqual = (a: any[] | undefined, b: any[]) => !!a && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const scheduleEffect = (queue: (() => void)[], fn: () => any, deps: any[]) => {
    const index = cursor++;
    if (!depsEqual(slots[index]?.deps, deps)) queue.push(() => {
      slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: fn() };
    });
  };
  const hooks = {
    useState(initial: any) {
      const index = cursor++;
      slots[index] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, (next: any) => {
        if (unmounted) { writesAfterUnmount++; return; }
        const value = typeof next === 'function' ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; }
      }];
    },
    useRef(initial: any) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useId() { return `preview-test-${cursor++}`; },
    useMemo(fn: () => any, deps: any[]) {
      const index = cursor++;
      if (!depsEqual(slots[index]?.deps, deps)) slots[index] = { value: fn(), deps };
      return slots[index].value;
    },
    useEffect: (fn: () => any, deps: any[]) => scheduleEffect(effects, fn, deps),
    useLayoutEffect: (fn: () => any, deps: any[]) => scheduleEffect(layoutEffects, fn, deps),
  };
  const copyFrame = (edit: Photo['edit']) => {
    const { native: _native, geometry: _geometry, masks: _masks, ...rest } = edit as any;
    return structuredClone(rest);
  };
  const nativeFrameEdit = (edit: Photo['edit']) => ({ ...editor.initialEdit, ...copyFrame(edit) });
  const render = async (input: Photo, edge = 1280, previewEdge?: number, layoutSource?: LayoutSource) => {
    jobs.push(structuredClone(input));
    edges.push({ photoEdge: edge, previewEdge });
    if (hold) await new Promise<void>(resolve => { held = resolve; });
    if (renderFailure) throw renderFailure;
    const size = viewport.detailSize(input);
    const geometry = geometryFor?.(input, layoutSource) ?? (isDesignedFrame(input.edit.frame) ? designedGeometry(size.width, size.height, input.edit, 1280) : undefined);
    const scale = Math.min(1, edge / Math.max(size.width, size.height));
    const width = Math.round(size.width * scale), height = Math.round(size.height * scale);
    const canvas = { width: geometry?.width ?? width, height: geometry?.height ?? height,
      getContext: () => ({ getImageData: () => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) }) };
    renderedCanvases.push(canvas);
    return { canvas, histogram: null, milliseconds: 1, geometry,
      ...(input.engine === 'lightcraft' ? { output: { width: Math.round(size.width * scale), height: Math.round(size.height * scale) } } : {}) };
  };
  const native = { render: (input: Photo, _before: boolean, _clipping: boolean, edge: number, _frameEdge: number, _measure: boolean, previewEdge?: number) => render(input, edge, previewEdge), stop() { disposals.push('native'); }, detail: async (input: Photo) => {
    detailJobs.push(structuredClone(input));
    const { width, height } = viewport.detailSize(input);
    return { buffer: new ArrayBuffer(width * height * 4), width, height };
  } };
  const noop = () => null;
  const dependencies: Record<string, unknown> = {
    react: hooks, 'react-dom': { flushSync(callback: () => void) { callback(); if (dirty) draw(); } },
    'react/jsx-runtime': jsxRuntime, 'lucide-react': new Proxy({}, { get: () => noop }),
    './editorShortcuts.ts': editorShortcuts,
    './editor': { ...editor, loadImage: async (src: string) => { if (loadFailure) throw loadFailure; return { src }; },
      renderPhoto: async (image: { src: string }, edit: Photo['edit'], edge: number, _before: boolean, metadata: Photo['metadata'], _client: unknown,
        _clipping: boolean, previewEdge?: number, _capture?: unknown, layoutSource?: LayoutSource) =>
        render({ ...original, src: image.src, edit, metadata } as Photo, edge, previewEdge, layoutSource) },
    './latestTask': latestTask, './pixelClient': { PixelClient: class { dispose() { disposals.push('canvas'); } } },
    './nativePhoto': { copyFrame, nativeFrameEdit }, './pixelViewport': viewport,
    './previewPhoto.ts': previewPhoto, './sourceError.ts': sourceErrors, './histogram': { histogram: () => null }, './frame-ui/settings.ts': { usesSolverLayout }, './frame-ui/geometry.ts': frameGeometryApi,
    './HistogramPanel': { default: noop }, './MaskOverlay': { default: noop }, './NativeMaskOverlay': { default: noop }, './PixelInspector': { default: noop }, './NativeBrushOverlay': { default: noop },
    './PreviewFrameDetail': { default: noop }, './previewFrameInspection.ts': frameInspection,
    './frame-ui/output.ts': frameOutput, './preview-frame-inspection.css': {},
  };
  const module = { exports: {} as { default: (props: any) => any } };
  const Observer = class { observe() {} disconnect() {} };
  const Pixels = class {
    data: Uint8ClampedArray; width: number; height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) { Object.assign(this, { data, width, height }); }
  };
  let onDpiChange: (() => void) | undefined;
  const display = { devicePixelRatio: 1, matchMedia: () => ({
    addEventListener(_event: string, fn: () => void) { onDpiChange = fn; },
    removeEventListener() { onDpiChange = undefined; },
  }) };
  vm.compileFunction(compiled, ['require', 'module', 'exports', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'ImageData', 'globalThis'])(
    (id: string) => { assert.ok(id in dependencies, id); return dependencies[id]; }, module, module.exports, Observer,
    (fn: () => void) => { frames.set(++frameId, fn); return frameId; }, (id: number) => frames.delete(id), Pixels, display,
  );
  const defaultProps = { photo: original, before: false, maskOverlay: false, zoom: 1, nativeRenderer: native, runtime: 'wasm' as ProcessingRuntime,
    paused: false, brush: initialBrushTool(), brushError: noop,
    setBefore: noop, setZoom: noop, update: noop, updateNative: noop, toggleTools: noop, relink: noop, relinking: false, nativeMaskId: null };
  let props: Pick<PreviewProps, 'footerOverlay' | 'onFrameCapture' | 'shortcutRef' | 'shortcutsDisabled' | 'footerEditing'> & typeof defaultProps = defaultProps;
  const stage = new EventTarget();
  Object.assign(stage, { getBoundingClientRect: () => ({ left: 0, top: 0, width: 700, height: 500 }) });
  function draw() {
    cursor = 0; dirty = false; tree = module.exports.default(props);
    elements(tree).find(node => node.props.className?.startsWith('photo-stage')).props.ref.current = stage;
    elements(tree).find(node => node.type === 'canvas').props.ref.current = surface;
    elements(tree).filter(node => node.props.className === 'mask-photo-area' && node.props.ref).forEach(node => {
      node.props.ref.current = { getBoundingClientRect: () => ({ left: 70, top: 90, width: 800, height: 500 }) };
    });
    layoutEffects.splice(0).forEach(fn => fn());
    effects.splice(0).forEach(fn => fn());
  }
  return {
    stage, jobs, detailJobs, draws, renderedCanvases, disposals, edges, resize, clears, contextOptions,
    dpi(ratio: number) { display.devicePixelRatio = ratio; onDpiChange?.(); },
    get tree() { return tree; },
    get writesAfterUnmount() { return writesAfterUnmount; },
    detach() {
      unmounted = true;
      for (const node of elements(tree)) if (node.props.ref) node.props.ref.current = null;
      return () => slots.forEach(slot => slot?.cleanup?.());
    },
    change(patch: Partial<typeof props>) { props = { ...props, ...patch }; draw(); },
    fail(error?: Error) { renderFailure = error; },
    canvasContext(available: boolean) { contextAvailable = available; },
    hold() { hold = true; }, release() { hold = false; held?.(); },
    async flush(runFrames = true) {
      for (let i = 0; i < 12; i++) {
        if (dirty) draw();
        if (runFrames) { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn()); }
        await new Promise<void>(resolve => setImmediate(resolve));
        if (!dirty && (!runFrames || !frames.size)) break;
      }
    },
  };
}
function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !node.props) return [];
  return [node, ...elements(node.props.children)];
}
const maskAreas = (tree: any) => elements(tree).filter(node => node.props.className === 'mask-photo-area');
const textOf = (node: any): string => Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : typeof node === 'string' ? node : '';
const canvas = (tree: any) => elements(tree).find(node => node.type === 'canvas');
const canvasWrap = (tree: any) => elements(tree).find(node => node.props.className?.startsWith('canvas-wrap'));

test('the footer follows the manual toggle across placement and comparison without repainting the main photo', async () => {
  const h = harness(photo('canvas', 'split-signature'));
  const toggle = () => elements(h.tree).find(node => node.props.className === 'preview-frame-detail-toggle');
  await h.flush();
  assert.equal(toggle().props['aria-pressed'], false);
  toggle().props.onClick();
  await h.flush();
  const footerId = toggle().props['aria-controls'];
  assert.ok(footerId);
  for (const footerEditing of [true, false]) {
    h.change({ footerEditing });
    await h.flush();
    assert.equal(toggle().props['aria-pressed'], true);
    assert.equal(toggle().props['aria-controls'], footerId);
  }
  assert.equal(h.jobs.length, 1);
  h.change({ before: true });
  await h.flush();
  assert.equal(toggle().props['aria-pressed'], true);
  assert.equal(h.jobs.length, 2);
  toggle().props.onClick();
  await h.flush();
  h.change({ before: false, footerEditing: true });
  await h.flush();
  assert.equal(toggle().props['aria-pressed'], false);
});

test('the enlarged strip only exposes placement handles while actively editing a valid preview', async () => {
  const h = harness(photo('canvas', 'split-signature'));
  const crop = { x: .1, y: .75, width: .8, height: .2 };
  const overlay = () => elements(h.tree).find(node => node.props.source && node.props.raster)?.props.overlay;
  const calls: unknown[] = [];
  h.change({ footerOverlay: (ready, viewport) => { if (viewport) calls.push([ready, viewport]); return null; } });
  await h.flush();
  elements(h.tree).find(node => node.props.className === 'preview-frame-detail-toggle').props.onClick();
  await h.flush();
  assert.equal(overlay(), undefined);
  h.change({ footerEditing: true });
  await h.flush();
  overlay()(crop);
  assert.deepEqual(calls, [[true, crop]]);
  for (const patch of [{ paused: true }, { paused: false, before: true }, { before: false, footerEditing: false }]) {
    h.change(patch);
    await h.flush();
    assert.equal(overlay(), undefined);
  }
});

function assertPixelView(tree: ReturnType<typeof harness>['tree']) {
  const button = elements(tree).find(node => node.props['aria-label'] === '원배율 1:1');
  assert.equal(button.props['aria-pressed'], true);
  assert.match(textOf(button), /1:1/);
  assert.equal(textOf(elements(tree).find(node => node.props.className === 'zoom-fit')), '맞춤');
}

test('the fit button shows the relative zoom, resets it, and stays distinct from photo pixels', async () => {
  const h = harness(photo('canvas', 'split-signature'));
  const reset: number[] = [];
  h.change({ zoom: 1.5, setZoom: value => reset.push(value) });
  await h.flush();
  const fit = () => elements(h.tree).find(node => node.props['aria-label'] === '화면에 맞추기');
  assert.equal(textOf(fit()), '×1.5');
  assert.equal(fit().props['aria-keyshortcuts'], 'Control+0');
  fit().props.onClick();
  assert.deepEqual(reset, [1]);
  h.change({ zoom: 1 });
  await h.flush();
  assert.equal(textOf(fit()), '맞춤');
  assert.ok(elements(h.tree).some(node => node.props['aria-label'] === '원배율 1:1'));
});

test('inner 4:5 viewing clips the painted canvas without changing the render edit or removing position handles', async () => {
  const original = photo('canvas', 'split-signature');
  original.edit.frameOutput = { mode: 'ratio', width: 4, height: 5, color: '#000000' };
  const h = harness(original);
  const marker = jsxRuntime.jsx('span', { className: 'position-marker' });
  h.change({ footerOverlay: ready => ready ? marker : null });
  await h.flush();
  const view = () => elements(h.tree).find(node => node.props.className === 'preview-frame-views');
  const button = (name: string) => elements(view()).find(node => node.type === 'button' && textOf(node) === name);
  const meta = elements(h.tree).find(node => node.props.className === 'preview-meta');
  assert.match(textOf(meta), /4:5 · (좌우|상하) 여백 \d+%/);
  assert.doesNotMatch(textOf(view()), /4:5/);
  assert.equal(canvasWrap(h.tree).props.style.clipPath, undefined);
  button('인화 영역').props.onClick();
  await h.flush();
  assert.match(canvasWrap(h.tree).props.style.clipPath, /^inset\(/);
  assert.equal(button('인화 영역').props['aria-pressed'], true);
  assert.ok(elements(canvasWrap(h.tree)).includes(marker));
  assert.deepEqual(h.jobs.at(-1)?.edit.frameOutput, original.edit.frameOutput);
  button('전체 보기').props.onClick();
  await h.flush();
  assert.equal(canvasWrap(h.tree).props.style.clipPath, undefined);
});

test('footer crop follows the finished 4:5 frame and covers the full text width in either orientation', () => {
  for (const [width, height] of [[2400, 3600], [3600, 2400]]) {
    const geometry = designedGeometry(width, height, { ...editor.initialEdit, frame: 'split-signature',
      frameOutput: { mode: 'matte', width: 4, height: 5, color: '#000000' } }, 1280);
    const matte = frameInspection.frameMatteBounds(geometry)!;
    const footer = frameInspection.frameFooterBounds(geometry)!;
    assert.equal(geometry.width * 5, geometry.height * 4);
    assert.ok(width < height ? matte.x > 0 : matte.y > 0);
    assert.equal(footer.x, geometry.footer.x);
    assert.equal(footer.x + footer.width, geometry.footer.x + geometry.footer.width);
    assert.ok(footer.y <= geometry.footer.y);
    assert.equal(footer.y + footer.height, geometry.footer.y + geometry.footer.height);
    assert.ok(footer.y + footer.height <= matte.y + matte.height);
    const raster = { width: Math.round(geometry.width * 1.6), height: geometry.height * 1.6 };
    const crop = frameInspection.frameFooterPixels(footer, geometry, raster)!;
    assert.equal(crop.x, Math.round(footer.x * raster.width / geometry.width));
    assert.equal(crop.y + crop.height, Math.round((matte.y + matte.height) * raster.height / geometry.height));
  }
});

test('stage wheel and keyboard share boundaries, locks, anchor and listener cleanup', async () => {
  const h = harness(photo('lightcraft', 'white'));
  const scales: number[] = [];
  const shortcutRef: NonNullable<PreviewProps['shortcutRef']> = { current: null };
  h.change({ shortcutRef, setZoom: (value: number) => { scales.push(value); } });
  await h.flush();
  const wheel = (ctrlKey = true, deltaY = -120) => {
    const event = Object.assign(new Event('wheel', { cancelable: true }), {
      ctrlKey, clientX: 390, clientY: 230, deltaMode: 0, deltaY,
    });
    h.stage.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(wheel(false), false);
  assert.equal(wheel(), true);
  wheel();
  assert.deepEqual(scales, [1.25, 1.5]);
  h.change({ zoom: 1.5 });
  await h.flush();
  assert.equal(canvasWrap(h.tree).props.style.transform, 'translate(-20px, 10px) scale(1.5)');
  shortcutRef.current!('smaller');
  assert.equal(scales.at(-1), 1.25);
  h.change({ zoom: 1.25, shortcutsDisabled: true });
  wheel();
  shortcutRef.current!('larger');
  assert.equal(scales.length, 3);
  h.change({ zoom: 4, shortcutsDisabled: false });
  wheel();
  assert.equal(scales.length, 3);
  shortcutRef.current!('fit');
  assert.equal(scales.at(-1), 1);
  h.detach()();
  assert.equal(shortcutRef.current, null);
  assert.equal(wheel(), false);
});

for (const engine of ['canvas', 'lightcraft'] as const) {
  test(`${engine}: the last completed solver preview stays fitted through formatting and position edits`, async () => {
    const original = photo(engine, 'gallery');
    original.edit.frameDesign = { ...original.edit.frameDesign, layoutRevision: 1 };
    const formatted = structuredClone(original);
    formatted.edit.frameDesign!.slotStyles = { caption: { size: 110 } };
    const moved = structuredClone(formatted);
    moved.edit.frameDesign!.slotPositions = { caption: { x: .3, y: .7 } };
    const geometry = (footer: number) => designedGeometry(original.width, original.height, original.edit, 1280, footer);
    const first = geometry(1440), pending = geometry(1200), final = geometry(960);
    const h = harness(original, undefined, ({ edit }) => edit.frameDesign?.slotPositions ? final
      : edit.frameDesign?.slotStyles ? pending : first);
    const captures: Photo[] = [];
    const overlay = (tree: any) => elements(tree).find(node => node.key === 'footer');
    h.change({
      onFrameCapture: sample => captures.push(sample.photo),
      footerOverlay: ready => jsxRuntime.jsx('div', { 'data-ready': ready }, 'footer'),
    });
    await h.flush();
    const firstStyle = canvasWrap(h.tree).props.style;
    assert.equal(overlay(h.tree).props['data-ready'], true);
    assert.deepEqual(captures, [original]);
    const initialResize = h.resize.length;

    h.hold(); h.change({ photo: formatted }); await h.flush();
    assert.equal(canvas(h.tree).props.className, '');
    assert.deepEqual(canvasWrap(h.tree).props.style, firstStyle);
    assert.equal(overlay(h.tree).props['data-ready'], false, 'keep the keyboard overlay mounted without measured handles');
    assert.doesNotMatch(textOf(h.tree), /사진 준비 중/);
    h.change({ photo: moved });
    h.release(); await h.flush(false);
    assert.deepEqual(h.draws, [[first.width, first.height]], 'a superseded raster must not reach the display surface');
    assert.equal(h.resize.length, initialResize);
    assert.deepEqual(canvasWrap(h.tree).props.style, firstStyle);
    assert.equal(overlay(h.tree).props['data-ready'], false);
    assert.deepEqual(captures, [original]);

    await h.flush();
    const finalStyle = canvasWrap(h.tree).props.style;
    assert.notDeepEqual(finalStyle, firstStyle);
    assert.ok(Math.abs(finalStyle.width / finalStyle.height - final.width / final.height) < 1e-7);
    assert.deepEqual(h.draws, [[first.width, first.height], [final.width, final.height]]);
    assert.deepEqual(captures, [original, moved]);
    assert.equal(overlay(h.tree).props['data-ready'], true);
  });

  test(`${engine}: fit reuse stops at photo, source, frame and view changes`, async () => {
    const original = photo(engine, 'gallery');
    original.edit.frameDesign = { ...original.edit.frameDesign, layoutRevision: 1 };
    const toggleClipping = (h: ReturnType<typeof harness>) => elements(h.tree).find(node => node.props.toggle).props.toggle();
    const byLabel = (h: ReturnType<typeof harness>, label: string) =>
      elements(h.tree).find(node => node.props['aria-label'] === label);
    const transitions: ((h: ReturnType<typeof harness>) => void)[] = [
      h => h.change({ photo: { ...original, id: 'other' } }),
      h => h.change({ photo: { ...original, src: 'replacement-working' } }),
      h => h.change({ photo: { ...original, original: { ...original.original!, src: 'replacement-original' } } }),
      h => h.change({ photo: { ...original, edit: { ...original.edit, frame: 'instax-square' } } as Photo }),
      h => h.change({ before: true }),
      h => toggleClipping(h),
      h => byLabel(h, '원배율 1:1').props.onClick(),
    ];
    for (const switchView of transitions) {
      const h = harness(original); await h.flush();
      assert.equal(canvas(h.tree).props.className, '');
      const draws = h.draws.length;
      switchView(h); await h.flush(false);
      assert.equal(canvas(h.tree).props.className, 'canvas-loading');
      assert.equal(h.draws.length, draws);
      assert.match(textOf(h.tree), /사진 준비 중|원배율 계산 중/);
    }
    const h = harness(original); await h.flush();
    toggleClipping(h); await h.flush(false);
    toggleClipping(h); await h.flush(false);
    assert.equal(canvas(h.tree).props.className, 'canvas-loading', 'returning before the next render must not expose the old fit');
    await h.flush();
    assert.equal(canvas(h.tree).props.className, '');
    byLabel(h, '원배율 1:1').props.onClick(); await h.flush(false);
    byLabel(h, '화면에 맞추기').props.onClick(); await h.flush(false);
    assert.equal(canvas(h.tree).props.className, 'canvas-loading');
  });
}

test('basic Canvas estimates can size the first frame but only a completed raster can show or persist', async () => {
  const original = photo('canvas', 'instant'), h = harness(original);
  h.hold(); await h.flush();
  const fitted = canvasWrap(h.tree).props.style;
  assert.ok(fitted.width > 0 && fitted.height > 0);
  assert.deepEqual(h.draws, []);
  assert.equal(canvas(h.tree).props.className, 'canvas-loading');
  h.release(); await h.flush();
  assert.equal(canvas(h.tree).props.className, '');
  assert.deepEqual(canvasWrap(h.tree).props.style, fitted);

  const resized = structuredClone(original);
  resized.edit.frameDesign!.instantFooterHeight = 60;
  h.hold(); h.change({ photo: resized }); await h.flush();
  assert.equal(canvas(h.tree).props.className, '');
  assert.deepEqual(canvasWrap(h.tree).props.style, fitted);
  h.fail(new Error('프레임 합성 실패')); h.release(); await h.flush();
  assert.match(textOf(h.tree), /프레임 합성 실패/);
  assert.equal(canvas(h.tree).props.className, 'canvas-loading');
  assert.match(canvasWrap(h.tree).props.className, /canvas-loading/);
  assert.equal(h.draws.length, 1);
  h.fail(); h.change({ photo: original }); await h.flush();
  assert.equal(canvas(h.tree).props.className, '');
  assert.deepEqual(canvasWrap(h.tree).props.style, fitted);
});

test('a result cannot expose the fit canvas or publish a successful capture without a display context', async () => {
  const original = photo('canvas', 'instant'), h = harness(original);
  const captures: Parameters<NonNullable<PreviewProps['onFrameCapture']>>[0][] = [];
  h.canvasContext(false);
  h.change({ onFrameCapture: sample => captures.push(sample) });
  await h.flush();
  assert.equal(canvas(h.tree).props.className, 'canvas-loading');
  assert.match(textOf(h.tree), /미리보기를 그리지 못했습니다/);
  assert.equal(h.draws.length, 0);
  assert.equal(captures.length, 1);
  assert.ok(captures[0].capture.error);
  assert.deepEqual(h.renderedCanvases.map(({ width, height }) => [width, height]), [[0, 0]]);

  h.canvasContext(true); h.change({ photo: { ...original } }); await h.flush();
  assert.equal(canvas(h.tree).props.className, '');
  assert.equal(h.draws.length, 1);
  assert.equal(captures.length, 2);
  assert.equal(captures[1].capture.error, undefined);
});

test('same-size fit previews clear and repaint the CPU-raster surface without reallocating it', async () => {
  const h = harness(photo('lightcraft', 'none'));
  await h.flush();
  assert.deepEqual(h.resize, ['width', 'height']);
  assert.equal(h.clears.length, 0);
  const [width, height] = h.draws[0];
  h.change({ before: true });
  await h.flush();
  assert.deepEqual(h.resize, ['width', 'height']);
  assert.deepEqual(h.clears, [[0, 0, width, height]]);
  assert.deepEqual(h.draws, [[width, height], [width, height]]);
  assert.ok(h.contextOptions.every(options => options?.willReadFrequently === true));
});

test('DPI and zoom increase only the framed display buffer, up to 2048px', async () => {
  for (const engine of ['canvas', 'lightcraft'] as const) {
    const original = photo(engine, 'split-signature'), h = harness(original);
    await h.flush();
    assert.deepEqual(h.edges.at(-1), { photoEdge: 1280, previewEdge: undefined });
    h.dpi(2); await h.flush();
    assert.ok(h.edges.at(-1)!.previewEdge! > 1280);
    h.change({ zoom: 4 }); await h.flush();
    assert.deepEqual(h.edges.at(-1), { photoEdge: 1280, previewEdge: 2048 });
    h.change({ photo: photo(engine, 'none') }); await h.flush();
    assert.deepEqual(h.edges.at(-1), { photoEdge: 1280, previewEdge: undefined });
  }
});

test('brush fit preview passes the actual frame-free photo rectangle and full stage clip to its input layer', async () => {
  const original = photo('lightcraft', 'instax-square'), h = harness(original);
  h.change({ brush: { ...initialBrushTool(), active: true }, zoom: 2 }); await h.flush();
  const layer = elements(h.tree).find(node => typeof node.props.viewport === 'function'); assert.ok(layer);
  assert.equal(layer.props.photo, original);
  const clip = { left: 10, top: 20, width: 900, height: 600 };
  assert.deepEqual(layer.props.viewport({ getBoundingClientRect: () => clip }), { photo: { left: 70, top: 90, width: 800, height: 500 }, clip });
  assert.equal(h.jobs.at(-1)!.edit.frame, 'none');
  h.change({ paused: true }); await h.flush(); assert.equal(elements(h.tree).some(node => typeof node.props.viewport === 'function'), false);
});

for (const engine of ['canvas', 'lightcraft'] as const) {
  test(`${engine}: real preview renders full corrected mask photo, rejects stale layout and restores framed comparison`, async () => {
    const original = photo(engine), snapshot = structuredClone(original), h = harness(original);
    await h.flush(); assert.equal(h.jobs.at(-1)!.edit.frame, 'instax-square');
    h.hold(); h.change({ maskOverlay: true });
    assert.equal(maskAreas(h.tree).length, 0);
    const loadingCanvas = elements(h.tree).find(node => node.type === 'canvas');
    assert.equal(loadingCanvas.props.className, 'canvas-loading');
    // Even before the new result, sizing must discard the old square geometry.
    const wrap = elements(h.tree).find(node => node.props.className?.startsWith('canvas-wrap'));
    const expected = editor.frameGeometry(original.width, original.height, { ...editor.initialEdit, frame: 'none' }, 1280);
    assert.equal(wrap.props.style.width / wrap.props.style.height, expected.width / expected.height);
    await h.flush(); assert.equal(h.jobs.at(-1)!.edit.frame, 'none');
    h.release(); await h.flush();
    const [area] = maskAreas(h.tree); assert.ok(area);
    assert.equal(area.props.style.left, 0); assert.equal(area.props.style.top, 0);
    assert.equal(area.props.style.width / area.props.style.height, expected.imageWidth / expected.imageHeight);
    assert.equal(Object.hasOwn(area.props.style, 'clipPath'), false);
    assert.match(textOf(h.tree), /마스크 표시 중에는 사진 전체를 표시합니다/);
    assert.deepEqual(original, snapshot);
    h.change({ before: true }); assert.equal(maskAreas(h.tree).length, 0);
    await h.flush(); assert.equal(h.jobs.at(-1)!.edit.frame, 'instax-square');
    assert.match(textOf(h.tree), /보정 전 · 프레임 유지/);
    assert.doesNotMatch(textOf(h.tree), /마스크 표시 중에는/);
    h.change({ before: false }); assert.equal(maskAreas(h.tree).length, 0);
    await h.flush(); assert.equal(maskAreas(h.tree).length, 1);
    h.change({ maskOverlay: false }); await h.flush();
    assert.equal(h.jobs.at(-1)!.edit.frame, 'instax-square'); assert.equal(maskAreas(h.tree).length, 0);
  });

  test(`${engine}: processing, caption, composition and limit errors hide relink and mask over old pixels`, async () => {
    const h = harness(photo(engine)); h.change({ maskOverlay: true }); await h.flush();
    assert.equal(maskAreas(h.tree).length, 1);
    for (const message of ['보정 실패', '프레임 문구가 여백을 넘습니다.', '프레임 합성 실패', '사진 영역 8192px 한도']) {
      h.fail(new Error(message)); h.change({ photo: { ...photo(engine) } }); await h.flush();
      assert.match(textOf(h.tree), new RegExp(message));
      assert.doesNotMatch(textOf(h.tree), /사진 다시 연결|같은 사진을 다시 선택/);
      assert.equal(maskAreas(h.tree).length, 0);
    }
    h.fail(new sourceErrors.PhotoSourceError(new Error('원본 읽기 실패')));
    h.change({ photo: { ...photo(engine) } }); await h.flush();
    assert.match(textOf(h.tree), /원본 읽기 실패.*같은 사진을 다시 선택.*사진 다시 연결/);
    h.fail(); h.change({ photo: { ...photo(engine) } }); await h.flush();
    assert.equal(maskAreas(h.tree).length, 1); assert.doesNotMatch(textOf(h.tree), /사진 다시 연결/);
  });

  test(`${engine}: detail preserves its labels and hides masks until a fresh fit result returns`, async () => {
    const h = harness(photo(engine)); h.change({ maskOverlay: true }); await h.flush();
    elements(h.tree).find(node => node.props['aria-label'] === '원배율 1:1').props.onClick();
    await h.flush();
    assert.doesNotMatch(textOf(h.tree), /마스크 표시 중에는/);
    assert.equal(elements(h.tree).find(node => node.props.className?.startsWith('canvas-wrap')).props.style.display, 'none');
    assertPixelView(h.tree);
    if (engine === 'lightcraft') assert.equal(h.detailJobs.at(-1)!.edit.frame, 'instax-square');
    h.change({ before: true }); await h.flush();
    assert.equal(textOf(elements(h.tree).find(node => node.props.className === 'before-label')), '보정 전');
    h.change({ before: false }); await h.flush();
    h.hold(); elements(h.tree).find(node => node.props['aria-label'] === '화면에 맞추기').props.onClick();
    await h.flush(); assert.equal(maskAreas(h.tree).length, 0);
    h.release(); await h.flush(); assert.equal(maskAreas(h.tree).length, 1);
    assert.match(textOf(h.tree), /마스크 표시 중에는 사진 전체를 표시합니다/);
  });
}

test('Canvas initial original load error alone exposes reconnection', async () => {
  const h = harness(photo(), new Error('원본 URL 만료')); await h.flush();
  assert.match(textOf(h.tree), /원본 URL 만료.*사진 다시 연결/); assert.equal(h.jobs.length, 0);
});

test('Canvas workspace print fit keeps the reduced source and uses the original photo placement', async () => {
  const base = photo('canvas', 'white');
  if (base.engine === 'lightcraft') assert.fail('Canvas fixture');
  const original = { src: 'original', width: 4000, height: 3000 };
  const edit = { ...base.edit, frameOutput: { mode: 'print', widthMm: 254, heightMm: 190.5, dpi: 300 } as const };
  const input = { ...base, width: 2048, height: 1536, original, edit };
  const h = harness(input, undefined, (job, layoutSource) => {
    assert.notEqual(job.engine, 'lightcraft');
    assert.equal(job.src, input.src);
    assert.deepEqual(layoutSource, { width: 4000, height: 3000 });
    return editor.frameGeometry(layoutSource!.width, layoutSource!.height, edit, 1280);
  });
  h.change({ maskOverlay: true });
  await h.flush();
  assert.deepEqual(h.draws.at(-1), [1280, 960]);
  const wrap = elements(h.tree).find(node => node.props.className?.startsWith('canvas-wrap')).props.style;
  const bounds = maskAreas(h.tree)[0].props.style;
  assert.equal((bounds.width / wrap.width * 100).toFixed(1), '89.3');
  assert.equal(Math.round(bounds.left / wrap.width * 1280), 69);
  assert.equal(Math.round(bounds.top / wrap.height * 960), 51);
});

test('Canvas fit, pan limits and mask area follow the current rendered geometry', async () => {
  const original = photo('canvas', 'gallery');
  original.metadata = { status: 'present', camera: 'FUJIFILM X-T50', details: { iso: 125 } };
  const snapshot = structuredClone(original);
  const planned = designedGeometry(original.width, original.height, original.edit, 1280, 1440);
  const decoded = editor.frameGeometry(1600, 600, { ...editor.initialEdit, frame: 'none' }, 1280);
  const h = harness(original, undefined, input => input.edit.frame === 'gallery' ? planned : decoded);
  const wrap = () => elements(h.tree).find(node => node.props.className?.startsWith('canvas-wrap')).props.style;
  const stage = () => elements(h.tree).find(node => node.props.className?.startsWith('photo-stage')).props;
  await h.flush();
  const scale = Math.min(660 / planned.width, 460 / planned.height);
  assert.deepEqual([wrap().width, wrap().height], [planned.width * scale, planned.height * scale]);
  assert.deepEqual(h.draws.at(-1), [planned.width, planned.height]);
  h.change({ zoom: 2 });
  stage().onPointerDown({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 0, clientY: 0, currentTarget: { setPointerCapture() {} } });
  stage().onPointerMove({ pointerId: 1, clientX: 5000, clientY: 5000 });
  await h.flush();
  // At maximum pan the near edge keeps at most its fit gutter or the 40px drag allowance.
  const leftGutter = Math.max(40, (700 - planned.width * scale) / 2);
  const topGutter = Math.max(40, (500 - planned.height * scale) / 2);
  const panX = planned.width * scale - 350 + leftGutter;
  const panY = planned.height * scale - 250 + topGutter;
  assert.equal(wrap().transform, `translate(${panX}px, ${panY}px) scale(2)`);

  h.hold(); h.change({ maskOverlay: true }); await h.flush();
  assert.deepEqual(maskAreas(h.tree), []);
  h.release(); await h.flush();
  const maskScale = Math.min(660 / decoded.width, 460 / decoded.height);
  assert.deepEqual(maskAreas(h.tree)[0].props.style, {
    left: decoded.x * maskScale, top: decoded.y * maskScale,
    width: decoded.imageWidth * maskScale, height: decoded.imageHeight * maskScale,
  });
  assert.equal(h.jobs.at(-1)!.edit.frame, 'none');
  assert.deepEqual(h.jobs.at(-1)!.metadata, snapshot.metadata);
  assert.deepEqual(original, snapshot);
});

for (const change of ['layout', 'source'] as const) {
  test(`Canvas ignores a late geometry and raster when the ${change} changes before the next frame`, async () => {
    const original = photo('canvas', 'gallery');
    const base = editor.frameGeometry(original.width, original.height, { ...editor.initialEdit, ...original.edit }, 1280);
    const current = change === 'layout' ? { ...original, edit: { ...original.edit, caption: '새 문구' } } : { ...original, src: 'replacement' };
    const plan = (footer: number) => designedGeometry(original.width, original.height, original.edit, 1280, footer);
    const old = plan(1440), fresh = plan(960);
    const h = harness(original, undefined, input => input.src === 'replacement' || input.edit.caption === '새 문구' ? fresh : old);
    const wrap = () => elements(h.tree).find(node => node.props.className?.startsWith('canvas-wrap')).props.style;
    const canvas = () => elements(h.tree).find(node => node.type === 'canvas').props;
    h.hold(); await h.flush();
    assert.equal(h.jobs.length, 1);
    h.change({ photo: current });
    h.release(); await h.flush(false);
    assert.equal(h.jobs.length, 1, 'the newer render has not been requested yet');
    assert.equal(h.draws.length, 0);
    assert.equal(canvas().className, 'canvas-loading');
    assert.deepEqual(h.renderedCanvases.map(({ width, height }) => [width, height]), [[0, 0]]);
    assert.ok(Math.abs(wrap().width / wrap().height - base.width / base.height) < 1e-7);
    await h.flush();
    assert.equal(canvas().className, '');
    assert.deepEqual(h.draws, [[fresh.width, fresh.height]]);
    assert.ok(Math.abs(wrap().width / wrap().height - fresh.width / fresh.height) < 1e-7);
  });
}

test('native Preview ignores a late relink result and a paused render, then resumes fit and detail', async () => {
  const original = photo('lightcraft', 'none');
  const relinked = { ...original, src: 'replacement-preview', original: { src: 'replacement', width: 600, height: 400 } };
  const h = harness(original);
  h.hold(); h.change({}); await h.flush();
  assert.equal(h.jobs.length, 1);
  // Coalesce a second job for the old photo while the first job is still running.
  h.change({ before: true }); await h.flush();
  assert.deepEqual(h.disposals, [], 'an edit on the same photo keeps its queue');
  assert.equal(h.jobs.length, 1);
  h.change({ photo: relinked }); h.release(); await h.flush(false);
  assert.equal(h.jobs.length, 1, 'the old queued request must not start after replacement');
  assert.deepEqual(h.disposals, ['canvas', 'native']);
  assert.deepEqual(h.draws, []);
  assert.deepEqual(h.renderedCanvases.map(({ width, height }) => [width, height]), [[0, 0]]);

  h.hold(); await h.flush();
  assert.equal(h.jobs.at(-1)!.original!.src, 'replacement');
  h.change({ paused: true }); h.release(); await h.flush();
  assert.deepEqual(h.disposals, ['canvas', 'native', 'canvas', 'native']);
  assert.deepEqual(h.draws, []);

  h.change({ paused: false }); await h.flush();
  assert.deepEqual(h.draws, [[600, 400]]);
  elements(h.tree).find(node => node.props['aria-label'] === '원배율 1:1').props.onClick();
  await h.flush();
  assert.equal(h.detailJobs[0].original!.src, 'replacement');
  assertPixelView(h.tree);
});

test('native Preview reuses a finished fit across export and refreshes after an edit', async () => {
  const original = photo('lightcraft', 'none');
  const h = harness(original);
  await h.flush();
  assert.equal(h.jobs.length, 1);
  h.change({ paused: true }); await h.flush();
  h.change({ paused: false }); await h.flush();
  assert.equal(h.jobs.length, 1);
  assert.equal(h.draws.length, 1);

  h.change({ paused: true, photo: { ...original, edit: { ...original.edit, caption: '새 문구' } } }); await h.flush();
  h.change({ paused: false }); await h.flush();
  assert.equal(h.jobs.length, 2);
  assert.equal(h.jobs.at(-1)!.edit.caption, '새 문구');
  assert.equal(h.draws.length, 2);

  h.change({ paused: true }); await h.flush();
  h.change({ runtime: 'native-helper', paused: false }); await h.flush();
  assert.equal(h.jobs.length, 3);
  assert.equal(h.draws.length, 3);
});

for (const transition of ['pause', 'replace'] as const) {
  test(`native Preview keeps a late fatal error after ${transition} and a later successful preview`, async () => {
    const original = photo('lightcraft', 'none'), h = harness(original);
    const alert = () => textOf(elements(h.tree).find(node => node.props.role === 'alert'));
    h.hold(); await h.flush(); assert.equal(h.jobs.length, 1);
    if (transition === 'pause') h.change({ paused: true });
    else h.change({ photo: { ...original, id: 'next', src: 'replacement' } });
    const failure = Object.assign(new Error('native 처리기를 회수하지 못했습니다.'), {
      code: transition === 'pause' ? 'cleanup' : 'host', fatal: true,
    });
    h.fail(failure); h.release(); await h.flush(false);
    assert.equal(alert(), failure.message);
    h.fail();
    if (transition === 'pause') h.change({ paused: false });
    await h.flush();
    assert.equal(h.jobs.length, 2);
    assert.equal(h.draws.length, 1);
    assert.equal(alert(), failure.message);
  });
}

test('native Preview ignores stale nonfatal errors and supersession', async () => {
  for (const failure of [Object.assign(new Error('timeout'), { fatal: false }), new latestTask.Superseded()]) {
    const h = harness(photo('lightcraft', 'none'));
    h.hold(); await h.flush(); assert.equal(h.jobs.length, 1);
    h.change({ paused: true }); h.fail(failure); h.release(); await h.flush();
    assert.equal(elements(h.tree).some(node => node.props.role === 'alert'), false);
  }
});

test('native Preview does not update state after refs detach, even before passive cleanup', async () => {
  const h = harness(photo('lightcraft', 'none'));
  h.hold(); await h.flush(); assert.equal(h.jobs.length, 1);
  const cleanup = h.detach();
  h.fail(Object.assign(new Error('reap failed after unmount'), { fatal: true }));
  h.release(); await h.flush(false);
  cleanup();
  assert.equal(h.writesAfterUnmount, 0);
});

test('native crop/rotation retains mask coordinates on the full corrected photo', () => {
  const original = photo('lightcraft'); if (original.engine !== 'lightcraft') throw new Error();
  original.edit.native = { ...original.edit.native, version: 2,
    composition: { rotation: 90, flipX: true, flipY: false, crop: { x0: .1, y0: .2, x1: .9, y1: .8 } } };
  const preview = previewPhoto.maskPreviewPhoto(original, true, false, false);
  if (preview.engine !== 'lightcraft') throw new Error();
  for (const point of [{ x: .2, y: .3 }, { x: .7, y: .6 }]) {
    assert.deepEqual(nativeToOutput(preview.edit.native, point, 96, 64), nativeToOutput(original.edit.native, point, 96, 64));
  }
  assert.deepEqual(viewport.detailSize(preview), viewport.detailSize(original));
});

test('App previews saved edits with mask editing inactive', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === 'Preview') {
      const prop = node.attributes.properties.find(prop => ts.isJsxAttribute(prop) && prop.name.getText(ast) === 'maskOverlay');
      if (prop && ts.isJsxAttribute(prop) && prop.initializer && ts.isJsxExpression(prop.initializer)) expression = prop.initializer.expression;
    }
    ts.forEachChild(node, visit);
  };
  visit(ast); assert.ok(expression);
  assert.equal(expression.kind, ts.SyntaxKind.FalseKeyword);
});

const invalidAuthor = 'Kim\u200BPhoto';

for (const engine of ['canvas', 'lightcraft']) {
  test('shared Preview: ' + engine + ' rejects invalid FrameDesign inline and recovers after correction', async () => {
    const original = photo(engine, 'gallery'), h = harness(original);
    await h.flush();
    const wrap = () => elements(h.tree).find(node => node.props.className?.startsWith('canvas-wrap'));
    const byLabel = label => elements(h.tree).find(node => node.props['aria-label'] === label);
    const alert = () => elements(h.tree).find(node => node.props.role === 'alert');
    const fitStyle = wrap().props.style;
    assert.ok(fitStyle.width > 0 && fitStyle.height > 0);
    const invalid = structuredClone(original);
    invalid.edit.frameDesign.author = invalidAuthor;
    assert.throws(() => editor.frameGeometry(invalid.width, invalid.height,
      { ...editor.initialEdit, ...invalid.edit }, 1280), /프레임 설정이 올바르지 않습니다/);

    h.hold();
    h.change({ photo: { ...original } }); await h.flush();
    const queued = h.jobs.length;
    h.change({ photo: invalid }); await h.flush();
    assert.match(textOf(alert()), /프레임 설정이 올바르지 않습니다.*프레임 설정을 확인해 주세요/);
    assert.doesNotMatch(textOf(h.tree), /사진 다시 연결|같은 사진을 다시 선택|사진 준비 중/);
    assert.ok(byLabel('도구 접고 사진 크게 보기'));
    assert.ok(byLabel('화면에 맞추기'));
    assert.equal(maskAreas(h.tree).length, 0);
    assert.match(wrap().props.className, /canvas-loading/);
    h.release(); await h.flush();
    assert.ok(alert(), 'a prior in-flight render must not clear the active error');
    assert.equal(h.jobs.length, queued, 'do not request a render for an invalid frame');

    byLabel('원배율 1:1').props.onClick(); await h.flush();
    assert.equal(alert(), undefined);
    assertPixelView(h.tree);
    assert.equal(wrap().props.style.display, 'none');
    byLabel('화면에 맞추기').props.onClick(); await h.flush();
    assert.ok(alert(), 'returning to fit validates the frame again');

    h.change({ maskOverlay: true }); await h.flush();
    assert.equal(alert(), undefined);
    assert.equal(maskAreas(h.tree).length, 1);
    assert.equal(h.jobs.at(-1).edit.frame, 'none');
    h.change({ maskOverlay: false }); await h.flush();
    assert.ok(alert(), 'turning the mask off validates the frame again');

    const fixed = structuredClone(invalid);
    delete fixed.edit.frameDesign.author;
    h.change({ photo: fixed }); await h.flush();
    assert.equal(alert(), undefined);
    assert.deepEqual(wrap().props.style, fitStyle);
    assert.equal(h.jobs.at(-1).edit.frame, 'gallery');
    assert.equal(invalid.edit.frameDesign.author, invalidAuthor);
  });
}

test('shared output: real Canvas frame geometry rejects the same invalid FrameDesign before PNG encoding', async () => {
  const input = photo('canvas', 'gallery');
  input.edit.frameDesign.author = invalidAuthor;
  const snapshot = structuredClone(input);
  let encodes = 0, disposed = 0;
  const dependencies = {
    './editor': { ...editor, loadImage: async () => ({ naturalWidth: input.width, naturalHeight: input.height }),
      canvasBlob: () => { encodes++; throw new Error('unexpected encode'); } },
    './nativePhoto': {}, './pixelClient': { PixelClient: class { dispose() { disposed++; } } },
    './frameExportPreflight': await import('../src/frameExportPreflight.ts'),
    './pixelViewport': viewport, './exportQueue': await import('../src/exportQueue.ts'), './pngColor': {}, './frame16Export': {}, './frameJpeg': {}, './latestTask': latestTask,
  };
  const code = ts.transpileModule(readFileSync(new URL('../src/renderExport.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.compileFunction(code, ['require', 'module', 'exports'])((id) => {
    assert.ok(id in dependencies, id); return dependencies[id];
  }, module, module.exports);
  await assert.rejects(module.exports.renderExport(input, { format: 'frame-png', maxEdge: 2048, quality: 95 }, new AbortController().signal),
    /프레임 설정이 올바르지 않습니다/);
  assert.equal(encodes, 0);
  assert.equal(disposed, 0);
  assert.deepEqual(input, snapshot);
});
