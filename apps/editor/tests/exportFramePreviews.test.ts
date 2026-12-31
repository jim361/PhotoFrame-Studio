import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { canvasPrintSourceSize } from '../src/editor.ts';
import type { ExportIssue } from '../src/frameExportPreflight';

const code = ts.transpileModule(readFileSync(new URL('../src/frame-ui/ExportFramePreviews.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function deferred<T>() {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(done => { resolve = done; }), resolve };
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const photo = (id: string, engine: 'lightcraft' | 'canvas') => ({ id, engine, name: `${id}.jpg`, src: `blob:${id}`,
  original: { src: `blob:${id}-original` }, edit: { frame: 'exif-bar', caption: `문구 ${id}` }, metadata: { camera: `카메라 ${id}` } });

function fixture(issues: ReadonlyMap<string, ExportIssue> = new Map(), dimensions?: Map<string, {width: number; height: number}>) {
  const slots: any[] = [], calls: string[] = [], targets = new Map<string, { width: number; height: number; getContext(): unknown }>();
  const nativeJobs: { args: unknown[]; rendered: ReturnType<typeof deferred<{canvas: {width: number; height: number}}>> }[] = [];
  const legacyJobs: unknown[][] = [];
  type Effect = { run: () => (() => void) | undefined; dependencies: unknown[]; cleanup?: () => void };
  let cursor = 0, scheduled: Effect[] = [], effects: Effect[] = [], modalRef: any, canvasRef: any, stageRef: any;
  const pendingRender = { current: null as Promise<void> | null };
  const controller = new AbortController(), legacyCanvas = { width: 85, height: 110 };
  let legacyGate: Promise<{canvas: {width: number; height: number}}> | undefined;
  const focus: string[] = [];
  const modal = { showModal() { focus.push('open'); }, close() { focus.push('close'); } };
  const stage = { scrollTop: 0 };
  const makeTarget = (id: string) => ({ width: 0, height: 0, getContext: () => ({ drawImage: (canvas: { width: number }, x: number, y: number) => {
    assert.ok(canvas.width > 0); assert.deepEqual([x, y], [0, 0]); calls.push(`draw:${id}`);
  } }) });
  const zoomTarget = makeTarget('zoom');
  const deps: Record<string, unknown> = {
    react: {
      useRef(current: unknown) { return slots[cursor++] ??= { current }; },
      useState(initial: unknown) {
        const slot = slots[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial };
        return [slot.value, (next: any) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
      },
      useLayoutEffect(run: Effect['run'], dependencies: unknown[]) { scheduled.push({ run, dependencies }); },
    },
    'react/jsx-runtime': jsx,
    '../nativePhoto': { NativePhotoRenderer: class {
      render(...args: unknown[]) {
        const rendered = deferred<{canvas: {width: number; height: number}}>();
        nativeJobs.push({ args, rendered }); calls.push(`render:${(args[0] as { id: string }).id}`);
        return rendered.promise;
      }
      stop() { calls.push('stop'); }
    } },
    '../pixelClient': { PixelClient: class { dispose() { calls.push('dispose'); } } },
    '../editor': {
      canvasPrintSourceSize,
      loadImage: async (src: string) => { calls.push(`load:${src}`); return { src }; },
      renderPhoto: async (...args: unknown[]) => { legacyJobs.push(args); return legacyGate ?? { canvas: legacyCanvas }; },
    },
  };
  const api: any = {};
  vm.compileFunction(code, ['require', 'exports'])((id: string) => { assert.ok(id in deps, id); return deps[id]; }, api);
  const draw = (photos: ReturnType<typeof photo>[], maxEdge: number) => {
    cursor = 0; scheduled = [];
    return api.default({ photos, issues, dimensions, maxEdge, signal: controller.signal, pendingRender });
  };
  function change(photos: ReturnType<typeof photo>[], maxEdge: number) {
    const tree = draw(photos, maxEdge);
    const [grid, zoom] = tree.props.children;
    const changed = scheduled.map((next, i) => next.dependencies.some((value, j) => !Object.is(value, effects[i]?.dependencies[j])) || !effects[i]);
    for (const [i, old] of effects.entries()) if (changed[i]) old.cleanup?.();
    for (const [i, row] of grid.props.children.entries()) {
      const { id } = photos[i];
      const target = targets.get(id) ?? makeTarget(id);
      targets.set(id, target);
      row.props.children.props.children[0].props.children[0].props.ref(target);
    }
    if (zoom) {
      modalRef = zoom.props.ref;
      stageRef = zoom.props.children[1].props.ref;
      canvasRef = zoom.props.children[1].props.children[0].props.ref;
    }
    if (modalRef) modalRef.current = zoom ? modal : null;
    if (stageRef) stageRef.current = zoom ? stage : null;
    if (canvasRef) canvasRef.current = zoom ? zoomTarget : null;
    effects = scheduled.map((next, i) => changed[i] ? { ...next, cleanup: next.run() } : effects[i]);
    return { grid, zoom };
  }
  return { change, controller, pendingRender, targets, calls, nativeJobs, legacyJobs, legacyCanvas, zoomTarget, focus,
    pauseLegacy: (gate: typeof legacyGate) => { legacyGate = gate; } };
}

test('출력 미리보기 100%에서는 실제 규격을 요청하고 큰 인쇄물은 축소본으로 표시한다', async () => {
  for (const [width, edge, label] of [[1600,1600,'100%'], [12000,4096,'축소본 100%']] as const) {
    const ui = fixture(new Map(), new Map([['info', {width, height:800}]]));
    const photos = [photo('info', 'lightcraft')];
    const {grid} = ui.change(photos, 16384); await tick();
    ui.nativeJobs[0].rendered.resolve({canvas:{width:224, height:112}}); await tick();
    grid.props.children[0].props.children.props.onClick({currentTarget:{isConnected:true, focus() {}}});
    ui.change(photos,16384); await tick();
    ui.nativeJobs[1].rendered.resolve({canvas:{width:1024, height:512}}); await tick();
    const {zoom} = ui.change(photos,16384);
    const scale = zoom.props.children[0].props.children[1].props.children[0];
    assert.equal(scale.props.children, label);
    scale.props.onClick();
    ui.change(photos,16384); await tick();
    assert.deepEqual(ui.nativeJobs[2].args.slice(3), [edge, edge, false, edge]);
    ui.nativeJobs[2].rendered.resolve({canvas:{width:edge, height:800}}); await tick();
    assert.equal(ui.zoomTarget.width,edge);
    ui.controller.abort();
  }
});

test('frame previews render real edit inputs sequentially, honor the selected edge and release temporary canvases', async () => {
  const ui = fixture(new Map([['print', { reason: '지정한 mm·DPI 규격보다 출력 긴 변이 작습니다.', example: '예: 원본 크기를 선택하세요.' }]]));
  const precise = photo('precise', 'lightcraft'), legacy = photo('legacy', 'canvas');
  const invalidPrint = { ...photo('print', 'lightcraft'), edit: { ...precise.edit,
    frameOutput: { mode: 'print', widthMm: 101.6, heightMm: 76.2, dpi: 100 } } };
  const photos = [precise, invalidPrint, legacy];
  ui.change(photos, 128); await tick();
  assert.deepEqual(ui.calls, ['render:precise']);
  assert.deepEqual(ui.nativeJobs[0].args, [precise, false, false, 224, 128, false, undefined]);
  assert.ok(ui.pendingRender.current);
  const temporary = { width: 128, height: 83 };
  ui.nativeJobs[0].rendered.resolve({ canvas: temporary }); await tick();
  assert.deepEqual(temporary, { width: 0, height: 0 });
  assert.deepEqual(ui.legacyCanvas, { width: 0, height: 0 });
  assert.deepEqual(ui.calls, ['render:precise', 'stop', 'draw:precise', 'load:blob:legacy-original', 'draw:legacy', 'dispose']);
  assert.deepEqual(ui.legacyJobs[0].slice(0, 5), [{ src: 'blob:legacy-original' }, legacy.edit, 128, false, legacy.metadata]);
  const { grid } = ui.change(photos, 128);
  assert.equal(grid.props['aria-busy'], false);
  const printCard = grid.props.children[1].props.children;
  assert.equal(printCard.props.disabled, true);
  const printStage = printCard.props.children[0];
  assert.equal(printStage.props.children[1].props.children, '출력 제한');
  const firstCard = grid.props.children[0].props.children;
  firstCard.props.onClick({ currentTarget: { isConnected: true, focus() {} } });
  const { zoom } = ui.change(photos, 128);
  zoom.props.children[2].props.children[2].props.onClick();
  assert.equal(ui.change(photos, 128).zoom.props.children[0].props.children[0].props.children, 'legacy.jpg');
  ui.controller.abort();
  assert.ok([...ui.targets.values()].every(canvas => canvas.width === 0 && canvas.height === 0));
});

test('Canvas export thumbnails and zoom pass the print reference dimensions and decode the original', async () => {
  const ui = fixture();
  const source = photo('print', 'canvas');
  const photos = [{ ...source, original: { ...source.original, width: 4000, height: 3000 },
    edit: { ...source.edit, frameOutput: { mode: 'print', widthMm: 254, heightMm: 190.5, dpi: 300 } } }];
  const { grid } = ui.change(photos, 3000);
  await tick();
  const card = grid.props.children[0].props.children;
  card.props.onClick({ currentTarget: { isConnected: true, focus() {} } });
  ui.pauseLegacy(Promise.resolve({ canvas: { width: 1024, height: 768 } }));
  ui.change(photos, 3000);
  await tick();
  assert.equal(ui.legacyJobs.length, 2);
  for (const [index, edge] of [224, 1024].entries()) {
    const args = ui.legacyJobs[index];
    assert.deepEqual(args[0], { src: 'blob:print-original' });
    assert.equal(args[2], edge);
    assert.deepEqual(args[9], { width: 4000, height: 3000 });
  }
  assert.equal(ui.zoomTarget.width, 1024);
  ui.controller.abort();
});

test('changing work and closing a preview stop the active renderer and discard late results', async () => {
  const ui = fixture(), before = photo('before', 'lightcraft'), after = photo('after', 'lightcraft');
  ui.change([before], 2048); await tick();
  ui.change([after], 4096); await tick();
  assert.deepEqual(ui.calls, ['render:before', 'stop']);
  const staleCanvas = { width: 224, height: 166 };
  ui.nativeJobs[0].rendered.resolve({ canvas: staleCanvas }); await tick();
  assert.deepEqual(staleCanvas, { width: 0, height: 0 });
  assert.deepEqual(ui.nativeJobs[1].args, [after, false, false, 224, 224, false, undefined]);
  ui.controller.abort();
  const closedCanvas = { width: 224, height: 105 };
  ui.nativeJobs[1].rendered.resolve({ canvas: closedCanvas }); await tick();
  assert.deepEqual(closedCanvas, { width: 0, height: 0 });
  assert.deepEqual(ui.calls, ['render:before', 'stop', 'render:after', 'stop']);
  assert.equal(ui.pendingRender.current, null);
});

test('zoom prioritizes a clicked photo, serializes navigation and resumes only unfinished thumbnails', async () => {
  const ui = fixture(), first = photo('first', 'lightcraft'), second = photo('second', 'lightcraft');
  const photos = [first, second];
  let { grid, zoom } = ui.change(photos, 4096); await tick();
  assert.equal(zoom, undefined);
  ui.nativeJobs[0].rendered.resolve({ canvas: { width: 224, height: 142 } }); await tick();
  assert.deepEqual(ui.nativeJobs[1].args.slice(0, 5), [second, false, false, 224, 224]);
  const card = grid.props.children[0].props.children;
  assert.equal(card.props['aria-haspopup'], 'dialog');
  card.props.onClick({ currentTarget: { isConnected: true, focus: () => ui.focus.push('restore') } });
  ({ zoom } = ui.change(photos, 4096)); await tick();
  assert.deepEqual(ui.focus, ['open']);
  assert.equal(ui.nativeJobs.length, 2);
  assert.equal(ui.calls.at(-1), 'stop');
  const staleThumbnail = { width: 224, height: 143 };
  ui.nativeJobs[1].rendered.resolve({ canvas: staleThumbnail }); await tick();
  assert.deepEqual(staleThumbnail, { width: 0, height: 0 });
  assert.deepEqual(ui.nativeJobs[2].args, [first, false, false, 1024, 1024, false, 1024]);
  assert.equal(zoom.props.children[2].props.children[0].props['aria-disabled'], true);
  let handled = 0;
  zoom.props.onKeyDown({ key: 'ArrowRight', preventDefault: () => handled++, stopPropagation() {} });
  ({ zoom } = ui.change(photos, 4096)); await tick();
  assert.equal(handled, 1);
  assert.equal(ui.nativeJobs.length, 3);
  const staleZoom = { width: 1024, height: 700 };
  ui.nativeJobs[2].rendered.resolve({ canvas: staleZoom }); await tick();
  assert.deepEqual(staleZoom, { width: 0, height: 0 });
  assert.deepEqual(ui.nativeJobs[3].args, [second, false, false, 1024, 1024, false, 1024]);
  ui.nativeJobs[3].rendered.resolve({ canvas: { width: 1024, height: 711 } }); await tick();
  assert.equal(ui.zoomTarget.width, 1024);
  assert.equal(ui.targets.get('first')?.width, 224);
  assert.equal(zoom.props.children[2].props.children[2].props['aria-disabled'], true);
  let cancelled = 0, stopped = 0;
  zoom.props.onCancel({ preventDefault: () => cancelled++, stopPropagation: () => stopped++ });
  ({ zoom } = ui.change(photos, 4096)); await tick();
  assert.equal(zoom, undefined);
  assert.deepEqual([cancelled, stopped], [1, 1]);
  assert.deepEqual(ui.focus, ['open', 'close', 'restore']);
  assert.equal(ui.zoomTarget.width, 0);
  assert.deepEqual(ui.nativeJobs[4].args.slice(0, 5), [second, false, false, 224, 224]);
  ui.controller.abort();
  ui.nativeJobs[4].rendered.resolve({ canvas: { width: 224, height: 145 } }); await tick();
  assert.deepEqual(ui.calls.filter(call => call.startsWith('draw:')), ['draw:first', 'draw:zoom']);
});

test('zoom also waits for cancelled legacy rendering and keeps small output geometry at higher preview density', async () => {
  const ui = fixture(), legacy = photo('legacy', 'canvas'), precise = photo('precise', 'lightcraft');
  const photos = [legacy, precise], legacyRender = deferred<{canvas: {width: number; height: number}}>();
  ui.pauseLegacy(legacyRender.promise);
  const { grid } = ui.change(photos, 128); await tick();
  assert.equal(ui.legacyJobs.length, 1);
  grid.props.children[1].props.children.props.onClick({ currentTarget: { isConnected: true, focus() {} } });
  ui.change(photos, 128); await tick();
  assert.equal(ui.calls.at(-1), 'dispose');
  assert.equal(ui.nativeJobs.length, 0);
  const stale = { width: 128, height: 87 };
  legacyRender.resolve({ canvas: stale }); await tick();
  assert.deepEqual(stale, { width: 0, height: 0 });
  assert.deepEqual(ui.nativeJobs[0].args, [precise, false, false, 1024, 128, false, 1024]);
  ui.controller.abort();
  ui.nativeJobs[0].rendered.resolve({ canvas: { width: 1024, height: 696 } }); await tick();
  assert.equal(ui.pendingRender.current, null);
});
