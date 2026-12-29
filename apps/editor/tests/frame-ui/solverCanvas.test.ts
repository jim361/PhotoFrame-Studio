import './mockLogos.ts';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { initialEdit } from '../../src/editor.ts';
import { paintSolverDecorations, planSolverFrame, projectSolverLayout } from '../../src/frame-ui/solverCanvas.ts';
import { frame16Layout } from '../../src/frame16.ts';
import { renderFrame16 } from '../../src/frame16Export.ts';
import { decodeFrame16PhotoPng } from '../../src/frame16Png.ts';
import { checkExportPhoto } from '../../src/frameExportPreflight.ts';
import { initialNativeSettings } from '../../src/nativeSettings.ts';
import { footerSelectionGroup } from '../../src/frame-ui/footerSnap.ts';
import { frameLayoutPresets, solveFrameLayout } from '../../src/frame-ui/frameLayoutSolver.ts';
import type { Grid, Rect, TemplateSpec } from '../../src/frame-ui/frameLayoutSolver.ts';
import { projectFrameRect } from '../../src/frame-ui/geometry.ts';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture.ts';
import { designOptions, frameBackgroundColor, validFrameDesign } from '../../src/frame-ui/settings.ts';
import type { DesignFrameSettings, DesignMetadata, FrameDesign } from '../../src/frame-ui/settings.ts';
import { installCanvas, rasterizeSolverText } from '../fixtures/frame16Canvas.mjs';

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
afterEach(() => {
  for (const [name, original] of [['document', originalDocument], ['Image', originalImage]] as const) {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  }
});
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
const bounds = (outer: Rect, inner: Rect) => assert.ok(inner.x >= outer.x - 1e-8 && inner.y >= outer.y - 1e-8
  && inner.x + inner.width <= outer.x + outer.width + 1e-8 && inner.y + inner.height <= outer.y + outer.height + 1e-8);
function raster(rect: Rect) {
  const x = Math.round(rect.x), y = Math.round(rect.y);
  return { x, y, width: Math.round(rect.x + rect.width) - x, height: Math.round(rect.y + rect.height) - y };
}
const edit = (frame: DesignFrameSettings['frame'], design: FrameDesign = {}, patch: Partial<DesignFrameSettings> = {}): DesignFrameSettings =>
  ({ frame, frameWidth: 6, caption: '', frameDesign: { layoutRevision: 1, ...design }, ...patch });
const film = { stock_code: '5219', frame_number: '007', user_override_visible: null };
const meta: DesignMetadata = { status: 'present', camera: '원래 카메라', lens: '렌즈', date: '2024.09.07 14:39',
  settings: '기존 촬영 한 줄', details: { iso: 320, fNumber: 4, make: 'Canon' } };

// Track affine scale and band origin, with a shaped-run metric that has both overhang and trailing spacing.
class Context {
  font = '10px sans-serif'; fillStyle = ''; globalAlpha = 1; letterSpacing = '0px';
  tx = 0; ty = 0; factor = 1; clipBox?: Rect; path?: Rect;
  stack: Partial<Context>[] = [];
  operations: { text: string; x: number; y: number; size: number; font: string; spacing: number; alpha: number; color: string; clip?: Rect }[] = [];
  images: number[][] = [];
  fills: { rect: Rect; color: string }[] = [];
  measured: string[] = [];
  measuredFonts = new Map<string, string[]>();
  save() { const { tx, ty, factor, clipBox, font, fillStyle, globalAlpha, letterSpacing } = this;
    this.stack.push({ tx, ty, factor, clipBox, font, fillStyle, globalAlpha, letterSpacing }); }
  restore() { Object.assign(this, this.stack.pop()); }
  beginPath() { this.path = undefined; }
  rect(x: number, y: number, w: number, h: number) {
    this.path = { x: this.tx + x * this.factor, y: this.ty + y * this.factor, width: w * this.factor, height: h * this.factor };
  }
  clip() {
    const a = this.path!, b = this.clipBox;
    if (!b) { this.clipBox = a; return; }
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    this.clipBox = { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
      height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
  }
  translate(x: number, y: number) { this.tx += x * this.factor; this.ty += y * this.factor; }
  scale(x: number, y: number) { assert.equal(x, y); this.factor *= x; }
  get size() { return Number(/([\d.]+)px/.exec(this.font)![1]); }
  measureText(text: string) {
    this.measured.push(text);
    const fonts = this.measuredFonts.get(text) ?? [];
    fonts.push(this.font);
    this.measuredFonts.set(text, fonts);
    const clusters = Array.from(new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(text)).length;
    const spacing = parseFloat(this.letterSpacing);
    const width = clusters * (this.size * (this.font.startsWith('700 ') ? .78 : .55) + spacing);
    return { width, actualBoundingBoxLeft: .03 * this.size, actualBoundingBoxRight: width - spacing + .04 * this.size,
      actualBoundingBoxAscent: .8 * this.size, actualBoundingBoxDescent: .2 * this.size };
  }
  getImageData() { return { data: new Uint8ClampedArray([0, 0, 0, 255]) }; }
  fillText(text: string, x: number, y: number) {
    this.operations.push({ text, x: this.tx + x * this.factor, y: this.ty + y * this.factor, size: this.size * this.factor, font: this.font,
      spacing: parseFloat(this.letterSpacing) * this.factor, color: this.fillStyle, alpha: this.globalAlpha, clip: this.clipBox });
  }
  drawImage(_image: unknown, ...args: number[]) { this.images.push(args); }
  fillRect(x: number, y: number, width: number, height: number) {
    this.fills.push({ rect: { x: this.tx + x * this.factor, y: this.ty + y * this.factor,
      width: width * this.factor, height: height * this.factor }, color: this.fillStyle });
  }
  get canvasContext() { return this as unknown as CanvasRenderingContext2D; }
}

function environment(options: { ready?: Promise<unknown>; load?: (font: string, sample: string) => Promise<unknown>;
  insetInk?: boolean } = {}) {
  const canvases: { ctx: Context; width: number; height: number }[] = [];
  const loads: { font: string; sample: string }[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    fonts: { ready: options.ready ?? Promise.resolve(), load: (font: string, sample: string) => {
      loads.push({ font, sample }); return options.load?.(font, sample) ?? Promise.resolve([]);
    } },
    createElement(tag: string) {
      assert.equal(tag, 'canvas');
      const ctx = new Context(), canvas = { ctx, width: 1, height: 1, getContext: () => ctx };
      if (options.insetInk) {
        const measure = ctx.measureText.bind(ctx);
        ctx.measureText = text => {
          const ink = measure(text);
          return { ...ink, actualBoundingBoxLeft: -.10 * ctx.size, actualBoundingBoxRight: ink.width - .24 * ctx.size };
        };
      }
      canvases.push(canvas);
      return canvas;
    },
  } });
  return { loads, canvases };
}

test('basic colors preserve parked legacy values and override the old solver palette', async () => {
  environment();
  for (const frame of ['white', 'instant'] as const) {
    const fallback = edit(frame, { background: 'black' });
    const legacy = { ...fallback, frameDesign: { background: 'black' as const } };
    assert.equal(designOptions(legacy).background, 'ivory');
    assert.equal(designOptions(fallback).background, 'black');
    const { solver: original } = await planSolverFrame(960, 640, fallback, undefined, Infinity);
    assert.equal(original.background, '#151515');
    assert.equal(original.textColor, '#f4f4f4');
    for (const [basicBackground, hex] of [['white', '#ffffff'], ['black', '#151515'], ['ivory', '#f4f0e6']] as const) {
      assert.equal(validFrameDesign({ basicBackground }), true);
      const selected = edit(frame, { background: 'black', basicBackground, textColor: '#abcdef' }, { caption: 'Caption' });
      const { solver } = await planSolverFrame(960, 640, selected, undefined, Infinity);
      assert.equal(designOptions(selected).background, basicBackground);
      assert.equal(solver.background, hex);
      assert.equal(solver.textColor, '#abcdef');
    }
  }
  assert.equal(validFrameDesign({ basicBackground: '#151515' }), false);
  assert.equal(designOptions(edit('gallery', { background: 'white', basicBackground: 'black' })).background, 'white');
  assert.equal(designOptions(edit('gallery', { basicBackground: 'black' })).background, 'white');
  assert.equal(frameBackgroundColor(edit('none', { background: 'black', basicBackground: 'black' })), '#f4f0e6');
});

test('all five presets use role weights for loading, shaping, positioning, painting, and capture', async () => {
  for (const frame of ['exif-bar', 'split-signature', 'gallery', 'instant', 'white'] as const) {
    const { loads, canvases } = environment();
    const normal = edit(frame, {
      logo: 'none', basicCapture: true, fields: ['camera', 'film'], filmCode: { ...film, user_override_visible: true },
      footerHeights: { [frame]: 80 }, slotPositions: { caption: { x: .75, y: .25 } },
    }, { caption: 'T', captionAlign: 'right', filmName: 'Film' });
    const { solver: original } = await planSolverFrame(1200, 800, normal, meta, 1080);
    assert.deepEqual(original.layout.text.map(line => line.weight), [600, 400, 600, 400], frame);
    loads.length = 0;
    const weighted = { ...normal, frameDesign: { ...normal.frameDesign,
      slotStyles: { camera: { weight: 400 }, caption: { weight: 700 }, filmCode: { font: 'mono', weight: 700 } } } } satisfies DesignFrameSettings;
    const { solver, geometry } = await planSolverFrame(1200, 800, weighted, meta, 1080);
    const defaultPreset = frameLayoutPresets[frame];
    assert.equal(defaultPreset.text.caption!.weight, 600);
    assert.equal(defaultPreset.film_code_slot.weight, 400);
    assert.deepEqual(solver.layout.slots, original.layout.slots);
    assert.deepEqual(solver.layout.text.find(line => line.role === 'filmName'), original.layout.text.find(line => line.role === 'filmName'));
    const ctx = new Context(), capture: FramePreviewCapture = { lines: [] };
    await paintSolverDecorations(ctx.canvasContext, solver, weighted, capture);
    for (const [index, line] of solver.layout.text.entries()) {
      const expected = line.role === 'caption' || line.role === 'filmCode' ? 700 : 400;
      const { font, x, y, size } = ctx.operations[index];
      assert.equal(line.weight, expected);
      assert.equal(JSON.parse(line.runKey)[1], expected);
      assert.ok(font.startsWith(`${expected} 128px `));
      assert.ok(loads.some(load => load.font === font && load.sample.includes(line.text)));
      assert.deepEqual(canvases.at(-1)!.ctx.measuredFonts.get(line.text), [font]);
      close(x, solver.projection.x + line.x * solver.projection.scale);
      close(y, solver.projection.y + line.baselineY * solver.projection.scale);
      close(size, line.fontSize * solver.projection.scale);
      const item = capture.footerLayout!.elements.find(item => item.text === line.text)!;
      close(item.baseline! * geometry.height, y);
      assert.equal(item.sizeFitted, undefined);
      if (line.role === 'filmCode') {
        assert.ok(font.includes('Consolas'));
        assert.equal(line.opacity, defaultPreset.film_code_slot.opacity);
        assert.equal(line.trackingEm, defaultPreset.film_code_slot.trackingEm);
      }
      if (line.role === 'caption') {
        assert.equal(line.anchor.x, 'right');
        close(line.block.x - line.slot.x, (line.slot.width - line.block.width) * .75);
        close(line.block.y - line.slot.y, (line.slot.height - line.block.height) * .25);
        assert.ok(line.ink.width > original.layout.text.find(line => line.role === 'caption')!.ink.width);
      }
    }
    assert.deepEqual((await planSolverFrame(1200, 800, normal, meta, 1080)).solver.layout, original.layout);
  }
});

test('basic capture preserves selected legacy labels, scanner consent, hidden fields and independent film tokens', async () => {
  environment();
  for (const frame of ['white', 'instant'] as const) {
    const original = edit(frame, { author: '숨은 서명', fields: ['lens'], filmCode: film,
      metadataOverrides: { camera: '숨은 대체값' } }, { caption: '제목', captureFields: ['camera'], filmName: '원필름' });
    const run = async (e: DesignFrameSettings, metadata?: DesignMetadata) =>
      (await planSolverFrame(500, 750, e, metadata, 600)).solver.layout.text.map(line => line.text).sort();
    assert.deepEqual(await run(original, meta), ['제목', '원필름', '원래 카메라', ...(frame === 'instant' ? ['5219 · 007'] : [])].sort());
    const manual = edit(frame, { basicCapture: true, author: '작가', fields: ['aperture', 'iso', 'camera', 'film'],
      metadataOverrides: { camera: '선택한 카메라' }, filmCode: { ...film, user_override_visible: true } }, { filmName: '원필름' });
    assert.deepEqual(await run(manual, meta), ['작가', '원필름', '선택한 카메라', 'F4 ISO320', '5219 · 007'].sort());
    assert.deepEqual(await run(manual, { ...meta, review: 'scanner' }), ['작가', '원필름', '선택한 카메라', '5219 · 007'].sort());
    assert.deepEqual(await run(edit(frame, { basicCapture: true, acceptScannerExif: true, fields: ['lens'] }),
      { ...meta, review: 'scanner' }), ['렌즈']);
  }
});

test('Windows role font, measured clustering, opacity, normalized slots and band/DPR transforms agree at paint', async () => {
  const { loads, canvases } = environment();
  const text = '한fi';
  const options = edit('exif-bar', { logo: 'none', fields: ['film'], textColor: '#123456',
    filmCode: { ...film, stock_code: text }, slotStyles: { filmCode: { font: 'windows:시험, 글꼴', size: 100 } },
    slotPositions: { filmCode: { x: 1, y: 1 } } }, { caption: '첫 줄 👩‍🚀\n\n셋째 줄', captionSize: 150, filmName: '원필름' });
  const plan = await planSolverFrame(3021, 2014, options, meta, 1293);
  const { layout, projection, geometry, decorationBounds } = plan.solver;
  assert.equal(plan.sourceRatio, 1.5);
  assert.equal(geometry.width, 1293);
  assert.equal(geometry.drawRect.width, geometry.width);
  assert.equal(geometry.drawRect.y + geometry.drawRect.height, geometry.footer.y);
  assert.deepEqual(frame16Layout(geometry).drawRect, geometry.drawRect);
  assert.ok(loads.some(entry => entry.font.includes('"시험, 글꼴"') && entry.sample.includes(text)));
  assert.ok(canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
  const code = layout.text.find(line => line.role === 'filmCode')!;
  close(code.fontSize, 2014 * .014);
  const clusters = Array.from(new Intl.Segmenter('ko').segment(code.text)).length;
  close(code.ink.width, code.fontSize * (.55 * clusters + .04 * (clusters - 1) + .07));
  const context = new Context(), capture: FramePreviewCapture = { lines: [] };
  context.translate(0, -23);
  context.scale(1.25, 1.25);
  await paintSolverDecorations(context.canvasContext, plan.solver, options, capture, 1.25);
  assert.equal(context.measured.length, 0);
  const painted = context.operations.filter(op => op.text === text + ' · 007');
  assert.equal(painted.length, 1);
  const op = painted[0], px = code.fontSize * projection.scale * 1.25;
  close(op.y, -23 + 1.25 * (projection.y + code.baselineY * projection.scale));
  close(op.size, px); close(op.spacing, px * .04); close(op.alpha, .85);
  assert.equal(op.color, '#123456');
  assert.equal(context.tx, 0); assert.equal(context.ty, -23); assert.equal(context.factor, 1.25);
  assert.deepEqual(capture.footerLayout!.elements.map(el => el.id).sort(), ['caption', 'film', 'filmCode']);
  assert.equal(capture.footerLayout!.elements.find(el => el.id === 'caption')!.text, options.caption);
  for (const item of capture.footerLayout!.elements) bounds(item.slot!, item.box);
  close(capture.footerLayout!.bounds.x * geometry.width, decorationBounds.x);
  close(capture.footerLayout!.bounds.height * geometry.height, decorationBounds.height);
  for (const clip of Object.values(plan.solver.clipSlots)) bounds(raster(decorationBounds), clip);
});

test('geometry projects complete oriented layout through ratio, print, matte and rounded card', async () => {
  environment();
  for (const frameOutput of [undefined, { mode: 'ratio', width: 1, height: 1 },
    { mode: 'print', widthMm: 101.6, heightMm: 76.2, dpi: 300 },
    { mode: 'matte', width: 1, height: 1, inner: { mode: 'ratio', width: 4, height: 3 } }] as const) {
    const options = edit('instant', { roundedCorners: true }, { frameOutput });
    const { geometry, solver, sourceRatio } = await planSolverFrame(1600, 900, options, undefined, 1293);
    assert.equal(sourceRatio, 1600 / 900);
    close(solver.layout.canvas.width / solver.layout.canvas.height, 54 / 86);
    assert.ok(Math.max(geometry.width, geometry.height) <= 1293);
    if (frameOutput?.mode === 'print') assert.deepEqual([geometry.width, geometry.height], [1200, 900]);
    if (frameOutput?.mode === 'ratio' || frameOutput?.mode === 'matte') assert.equal(geometry.width, geometry.height);
    bounds(geometry.photoWindow, geometry.drawRect);
    assert.equal(geometry.photoWindow.y + geometry.photoWindow.height, geometry.footer.y);
    assert.ok(geometry.card!.radius > 0);
    assert.equal(solver.background, '#f4f0e6');
  }
});

test('manual percentages include zero, match automatic footer, and share raster edges across scales', async () => {
  environment();
  const options = edit('exif-bar', { logo: 'none' }, { caption: 'A' });
  const a = await planSolverFrame(3000, 1000, options, undefined, 1293);
  close(a.footerHeight.footerHeightPercent!, 14);
  const manual = edit('exif-bar', { logo: 'none', footerHeights: { 'exif-bar': 14 } }, { caption: 'A' });
  assert.deepEqual(a.solver.layout, (await planSolverFrame(3000, 1000, manual, undefined, 1293)).solver.layout);
  const margins = { top: 0, right: 3, bottom: 7, left: 4 };
  const white = edit('white', { footerHeights: { white: 25 } }, { frameMargins: margins, caption: 'A' });
  const full = await planSolverFrame(3000, 2000, white, undefined, Infinity);
  const small = await planSolverFrame(3000, 2000, white, undefined, 1024);
  assert.deepEqual(full.geometry.photoWindow, { x: 80, y: 0, width: 3000, height: 2000 });
  assert.equal(full.geometry.footer.height, 500);
  assert.deepEqual(small.solver.layout, full.solver.layout);
  assert.equal(small.geometry.width, 1024);
  assert.equal(small.geometry.imageHeight, small.geometry.footer.y);
  const reduced = await planSolverFrame(600, 400, white, undefined, Infinity);
  close(full.solver.layout.text[0].fontSize, reduced.solver.layout.text[0].fontSize * 5);
  const zero = edit('white', { footerHeights: { white: 0 } });
  const noBand = await planSolverFrame(3000, 2000, zero, undefined, 1024);
  assert.deepEqual(noBand.solver.decorationBounds, noBand.geometry.footer);
  await assert.rejects(planSolverFrame(3000, 2000, { ...zero, caption: 'A' }, undefined, 1024), /NoSpace/);
});

test('centering an odd-size original on half pixels cannot add a photo column or row', async () => {
  for (const [w, h] of [[91, 54], [54, 91], [155, 77]]) {
    const options = edit('gallery', {}, { frameOutput: { mode: 'ratio', width: 4, height: 3 } });
    const { geometry } = await planSolverFrame(w, h, options, undefined, 256);
    assert.deepEqual([geometry.imageWidth, geometry.imageHeight], [w, h]);
    assert.deepEqual(frame16Layout(geometry).drawRect, geometry.drawRect);
  }
});

test('no DOM needed for empty content, font rejection and abort occur before allocating a measurement canvas', async () => {
  Reflect.deleteProperty(globalThis, 'document');
  await planSolverFrame(600, 400, edit('white'), undefined, 512);
  const options = edit('gallery', { logo: 'none' }, { caption: '대기 중' });
  const failure = environment({ load: async () => { throw new Error('font load failed'); } });
  await assert.rejects(planSolverFrame(600, 400, options, undefined, 512), /font load failed/);
  assert.equal(failure.canvases.length, 0);
  const env = environment({ ready: new Promise(() => {}) });
  const controller = new AbortController();
  const pending = planSolverFrame(600, 400, options, undefined, 512, controller.signal);
  controller.abort(new Error('중단'));
  await assert.rejects(pending, /중단/);
  assert.deepEqual(env.loads, []);
  assert.deepEqual(env.canvases, []);
  await assert.rejects(planSolverFrame(12000, 11000, edit('white'), undefined, Infinity), /1억 2,800만/);
});

test('basic brands keep their geometry and Nikon gradients are painted after text rasterization', async () => {
  environment();
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: class {
    naturalWidth = 118; naturalHeight = 25; onload?: () => void;
    set src(_url: string) { queueMicrotask(() => this.onload?.()); }
    async decode() {}
  } });
  const options = edit('white', { whiteLogo: 'canon', basicLogoSizePercent: 75 });
  const plan = await planSolverFrame(1200, 800, options, meta, 1024);
  const context = new Context(), capture: FramePreviewCapture = { lines: [] };
  await paintSolverDecorations(context.canvasContext, plan.solver, options, capture);
  assert.equal(capture.logo, 'Canon');
  assert.equal(context.images.length, 1);
  const [x, y, width, height] = context.images[0];
  close(width / height, 118 / 25);
  bounds(raster(plan.solver.decorationBounds), plan.solver.clipSlots.logo!);
  close(plan.solver.layout.logo!.ink.width * plan.solver.projection.scale, width);
  assert.ok(x >= 0 && y >= 0);
  const implicit = await planSolverFrame(1200, 800, edit('white'), meta, 1024);
  assert.equal(implicit.solver.layout.logo, undefined);

  const nikonEdit = edit('instant', { instantLogo: 'nikon' }, { caption: 'TOKYO' });
  const nikon = await planSolverFrame(997, 1451, nikonEdit, undefined, 2048);
  const reads: number[][] = [];
  const nikonContext = Object.assign(new Context(), {
    getImageData(...args: number[]) {
      assert.deepEqual(this.operations.map(line => line.text), ['TOKYO']);
      assert.equal(this.images.length, 0);
      reads.push(args);
    },
  });
  await paintSolverDecorations(nikonContext.canvasContext, nikon.solver, nikonEdit);
  assert.deepEqual(reads, [[0, 0, 1, 1]]);
  assert.equal(nikonContext.images.length, 1);
});

test('top and side slots survive projection, raster photo fencing, local band paint and normalized capture', async () => {
  const options = edit('white', {}, { frameOutput: { mode: 'matte', width: 1, height: 1 } });
  const base = await planSolverFrame(350, 210, options, undefined, 129.99);
  const preset = frameLayoutPresets.white;
  const grid = (side: Grid['side']): Grid => ({ side, safeInsetS: { top: 0, left: 0, right: 0, bottom: 0 },
    rowGapS: 0, colGapS: 0, rowWeights: [1], colWeights: [1] });
  const cell = (grid: string) => ({ grid, row: 0, col: 0 });
  const template: TemplateSpec = { ...preset, marginsS: { top: .31, left: .28, right: .29, bottom: .06 },
    grids: { ...preset.grids, top: grid('top'), left: grid('left'), right: grid('right') },
    text: { ...preset.text, camera: { ...preset.text.camera!, cell: cell('left') },
      caption: { ...preset.text.caption!, cell: cell('top') } },
    film_code_slot: { ...preset.film_code_slot, cell: cell('right') } };
  const solved = solveFrameLayout({ template, photo: { width: 350, height: 210 }, fontScale: 1, marginScale: 1,
    content: { caption: '상단', camera: '왼쪽' }, film: { ...film, user_override_visible: true } },
    req => ({ runKey: req.text, advanceEm: 3, inkLeftEm: 0, inkRightEm: 3, ascentEm: .8, descentEm: .2 }));
  assert.ok(solved.ok);
  const output = projectSolverLayout(solved.plan, 350, options, 129.99);
  const solver = { ...base.solver, layout: solved.plan, ...output };
  const { geometry, decorationBounds } = solver;
  assert.deepEqual([geometry.width, geometry.height], [129, 129]);
  const photo = geometry.photoWindow;
  const context = new Context(), capture: FramePreviewCapture = { lines: [] };
  const bandTop = Math.floor(decorationBounds.y);
  context.translate(0, -bandTop);
  await paintSolverDecorations(context.canvasContext, solver, options, capture);
  assert.equal(context.operations.length, 3);
  for (const op of context.operations) {
    const clip = { ...op.clip!, y: op.clip!.y + bandTop };
    bounds(raster(decorationBounds), clip);
    assert.ok(clip.width > 0 && clip.height > 0);
    assert.ok(clip.y + clip.height <= photo.y + 1e-8 || clip.x + clip.width <= photo.x + 1e-8
      || clip.x >= photo.x + photo.width - 1e-8);
  }
  close(capture.footerLayout!.bounds.y, decorationBounds.y / geometry.height);
  assert.deepEqual(capture.footerLayout!.elements.map(item => item.id).sort(), ['camera', 'caption', 'filmCode']);
});

test('footer positions round-trip with the full advance/blank-line block and retain the old slot layout', async () => {
  environment({ insetInk: true });
  const caption = '\nAV\n\nVA\n';
  const planAt = (position: { x: number; y: number }) =>
    edit('exif-bar', { logo: 'none', footerHeights: { 'exif-bar': 80 }, slotPositions: { caption: { x: .33, y: .68 } },
      regionPositions: { 'exif-bar': { caption: position } } },
      { caption, frameOutput: { mode: 'matte', width: 1, height: 1 } });
  const old = planAt({ x: .5, y: .375 });
  delete old.frameDesign!.regionPositions;
  const auto = await planSolverFrame(901, 607, old, undefined, 479);
  const render = async (options: DesignFrameSettings) => {
    const { solver, geometry } = await planSolverFrame(901, 607, options, undefined, 479);
    const capture: FramePreviewCapture = { lines: [] };
    await paintSolverDecorations(new Context().canvasContext, solver, options, capture);
    const preview = capture.footerLayout!, item = preview.elements[0];
    const [first, last] = solver.layout.text;
    assert.deepEqual(solver.layout, auto.solver.layout);
    assert.deepEqual(solver.clipSlots.caption, geometry.footer);
    assert.deepEqual(solver.layout.text.map(line => line.lineIndex), [1, 3]);
    assert.ok(first.ink.x > first.x);
    assert.ok(first.block.width > first.ink.width && first.block.y < first.ink.y);
    assert.ok(first.block.y + first.block.height > last.ink.y + last.ink.height);
    assert.deepEqual(first.block, last.block);
    assert.equal(item.text, caption);
    close(item.box.width * geometry.width, first.block.width * solver.projection.scale);
    const rawX = item.slot!.x * geometry.width;
    close(rawX, first.slot.x * solver.projection.scale + solver.projection.x);
    assert.notEqual(rawX, solver.clipSlots.caption!.x);
    return footerSelectionGroup(preview, 'caption', [])!;
  };
  let selected = await render(planAt({ x: .5, y: .375 }));
  for (const x of [0, .5, 1, .5, 0]) {
    const saved = selected.place('x', x).positions.caption;
    close(saved.x, x); close(saved.y, .375);
    selected = await render(planAt(saved));
    close(selected.position.x, x); close(selected.position.y, .375);
  }
});

function installTestImage() {
  class TestImage {
    naturalWidth = 125;
    naturalHeight = 24;
    set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    onload?: () => void;
    async decode() {}
  }
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: TestImage });
}

test('every existing solver exposes the whole footer and moves text and logo without changing its old cells', async () => {
  installTestImage();
  environment();
  const render = async (options: DesignFrameSettings) => {
    const { solver, geometry } = await planSolverFrame(900, 650, options, meta, 475);
    const capture: FramePreviewCapture = { lines: [] }, context = new Context();
    await paintSolverDecorations(context.canvasContext, solver, options, capture);
    return { solver, geometry, preview: capture.footerLayout!, context };
  };
  for (const frame of ['exif-bar', 'split-signature', 'gallery', 'instant', 'white'] as const) {
    const options = edit(frame, { logo: 'canon', instantLogo: 'canon', whiteLogo: 'canon',
      fields: [], slotPositions: { caption: { x: .45, y: .6 }, logo: { x: .39, y: .12 } } }, { caption: 'A' });
    const legacy = await render(options);
    const { geometry, preview } = legacy;
    assert.deepEqual(preview.region!.bounds, { x: geometry.footer.x / geometry.width, y: geometry.footer.y / geometry.height,
      width: geometry.footer.width / geometry.width, height: geometry.footer.height / geometry.height });
    const first = legacy.context.operations[0];
    assert.deepEqual(first.clip, legacy.solver.clipSlots.caption);
    assert.notDeepEqual(first.clip, geometry.footer);
    const changed = await render({ ...options, frameDesign: { ...options.frameDesign, regionPositions: {
      [frame]: { caption: { x: 0, y: 1 }, logo: { x: 1, y: 0 } },
    } } });
    assert.deepEqual(changed.solver.layout, legacy.solver.layout);
    assert.deepEqual(changed.geometry, geometry);
    const [caption, logo] = changed.preview.elements;
    const area = preview.region!.bounds;
    close(caption.box.x, area.x);
    close(caption.box.y + caption.box.height, area.y + area.height);
    close(logo.box.x + logo.box.width, area.x + area.width);
    close(logo.box.y, area.y);
    close(caption.baseline! - preview.elements[0].baseline!, caption.box.y - preview.elements[0].box.y);
    const placed = changed.context.operations[0];
    assert.equal(placed.size, first.size);
    assert.deepEqual(placed.clip, geometry.footer);
    close(placed.x - first.x, (caption.box.x - preview.elements[0].box.x) * geometry.width);
    close(placed.y - first.y, (caption.box.y - preview.elements[0].box.y) * geometry.height);
    close(changed.context.images[0][0] - legacy.context.images[0][0], (logo.box.x - preview.elements[1].box.x) * geometry.width);
  }
});

test('magazine keeps the cropped source fit, ignores inherited slots, and shows only explicitly selected details', async () => {
  environment();
  const options: DesignFrameSettings = { frame: 'magazine', frameWidth: 6, caption: '제목', filmName: '필름',
    frameDesign: { author: '작가', filmCode: film } };
  const render = async (settings: DesignFrameSettings, edge = Infinity) => {
    const { solver, geometry } = await planSolverFrame(601, 901, settings, meta, edge);
    const capture: FramePreviewCapture = { lines: [] }, context = new Context();
    await paintSolverDecorations(context.canvasContext, solver, settings, capture);
    return { solver, geometry, preview: capture.footerLayout!, context };
  };
  const cover = await render(options);
  assert.deepEqual(cover.geometry.drawRect, { x: 0, y: 0, width: 601, height: 901 });
  assert.deepEqual(cover.preview.region!.bounds, { x: 0, y: 0, width: 1, height: 1 });
  const [caption, author] = cover.preview.elements;
  assert.deepEqual(cover.preview.elements.map(({ id }) => id), ['caption', 'author']);
  assert.ok(caption.box.y < .2 && author.box.y > .8);
  assert.ok(cover.context.operations[0].size > cover.context.operations[1].size);
  assert.ok(cover.context.operations.every(op => op.color === '#ffffff'));
  const empty = await render({ ...options, caption: '', frameDesign: undefined });
  assert.deepEqual(empty.preview.region, cover.preview.region);
  assert.deepEqual(empty.preview.elements, []);
  const inherited = await render({ ...options, frameDesign: { ...options.frameDesign, layoutRevision: 1,
    slotPositions: { caption: { x: 1, y: 1 }, author: { x: 1, y: 0 } },
    regionPositions: { gallery: { caption: { x: 1, y: 1 } } },
  } });
  assert.deepEqual(inherited.solver.layout, cover.solver.layout);
  assert.deepEqual(inherited.context.operations, cover.context.operations);
  const moved = await render({ ...options, frameOutput: { mode: 'ratio', width: 1, height: 1 }, frameDesign: {
    ...options.frameDesign, fields: ['camera', 'film'], filmCode: { ...film, user_override_visible: true },
    textColor: '#ff0044', regionPositions: { magazine: { caption: { x: 0, y: 1 } } },
  } }, 451);
  assert.ok(moved.geometry.drawRect.x > 0);
  assert.deepEqual(moved.preview.elements.map(({ id }) => id), ['camera', 'film', 'caption', 'author', 'filmCode']);
  const title = moved.preview.elements.find(({ id }) => id === 'caption')!;
  close(title.box.x, 0);
  close(title.box.y + title.box.height, 1);
  assert.deepEqual(moved.solver.clipSlots.caption, { x: 0, y: 0, width: 451, height: 451 });
  assert.ok(moved.context.operations.every(op => op.color === '#ff0044'));
});

test('cover contrast reads the moved title and author separately before painting either one', async () => {
  environment();
  const options = edit('magazine', { author: '작가', slotStyles: { author: { color: '#000000' } },
    regionPositions: { magazine: { caption: { x: .8, y: 1 }, author: { x: .2, y: 0 } } } }, { caption: 'HAKONE' });
  const { solver, geometry } = await planSolverFrame(600, 900, options, undefined, 900);
  const density = 2;
  const reads: number[][] = [];
  const context = Object.assign(new Context(), {
    canvas: { width: geometry.width * density, height: geometry.height * density },
    getTransform: () => ({ a: density, d: density, e: 0, f: 0 }),
    getImageData(x: number, y: number, width: number, height: number) {
      assert.equal(context.operations.length, 0);
      reads.push([x, y, width, height]);
      const gray = y > geometry.height ? 224 : 40;
      const data = new Uint8ClampedArray(width * height * 4).fill(gray);
      for (let alpha = 3; alpha < data.length; alpha += 4) data[alpha] = 255;
      return { data };
    },
  });
  context.scale(density, density);
  const capture: FramePreviewCapture = { lines: [] };
  await paintSolverDecorations(context.canvasContext, solver, options, capture, density);
  const [title, author] = capture.footerLayout!.elements;
  assert.deepEqual([title.id, author.id], ['caption', 'author']);
  assert.equal(reads.length, 2);
  assert.equal(reads[0][1] + reads[0][3], context.canvas.height);
  assert.equal(reads[1][1], 0);
  for (const [element, color] of [[title, '#000000'], [author, '#ffffff']] as const) {
    const contrast = element.textStyle?.coverContrast;
    assert.ok(contrast && contrast.currentRatio < 3);
    assert.equal(contrast.recommendation?.color, color);
    assert.ok(contrast.recommendation.ratio > 10);
  }
  assert.deepEqual(context.operations.map(op => op.color).sort(), ['#000000', '#ffffff']);
});

test('4:5 padding carries every manually placed cover element with the photo', async () => {
  installTestImage();
  environment();
  const options = edit('magazine', { author: '작가', fields: ['camera'], logo: 'pentax',
    regionPositions: { magazine: { caption: { x: 0, y: .1 }, camera: { x: .5, y: .2 }, author: { x: 1, y: .95 }, logo: { x: .03, y: .15 } } } },
    { caption: 'HAKONE' });
  async function render(frameOutput?: DesignFrameSettings['frameOutput'], maxEdge = Infinity) {
    const settings = { ...options, frameOutput };
    const plan = await planSolverFrame(1442, 2045, settings, meta, maxEdge);
    const ctx = new Context(), capture: FramePreviewCapture = { lines: [] };
    await paintSolverDecorations(ctx.canvasContext, plan.solver, settings, capture);
    return { ...plan, ops: ctx.operations, logo: ctx.images[0], preview: capture.footerLayout! };
  }
  const original = await render();
  for (const frameOutput of [
    { mode: 'matte', width: 4, height: 5 },
    { mode: 'ratio', width: 4, height: 5, color: '#000000', coverAnchor: 'photo' },
  ] as const) {
    const padded = await render(frameOutput);
    assert.deepEqual([padded.geometry.width, padded.geometry.height], [1636, 2045]);
    assert.deepEqual(padded.solver.region, { x: 97, y: 0, width: 1442, height: 2045 });
    assert.deepEqual(padded.preview.region!.bounds, padded.preview.photoBounds);
    close(padded.logo[0], original.logo[0] + 97);
    close(padded.logo[1], original.logo[1]);
    assert.deepEqual(padded.logo.slice(2), original.logo.slice(2));
    assert.equal(padded.ops.length, 3);
    for (const [i, op] of padded.ops.entries()) {
      close(op.x, original.ops[i].x + 97);
      close(op.y, original.ops[i].y);
      close(op.size, original.ops[i].size);
    }
    const small = await render(frameOutput, 1024);
    const { scale, x, y } = small.solver.projection;
    for (const [i, op] of small.ops.entries()) {
      assert.ok(Math.abs(op.x - (x + original.ops[i].x * scale)) <= 1);
      assert.ok(Math.abs(op.y - (y + original.ops[i].y * scale)) <= 1);
      close(op.size, original.ops[i].size * scale);
    }
  }
});

test('padding an older cover carries elements already placed in its margins with the inner canvas', async () => {
  environment();
  const options = edit('magazine', { author: '작가', regionPositions: { magazine: { caption: { x: 0, y: 0 }, author: { x: 1, y: 1 } } } },
    { caption: '표지' });
  const saved = { mode: 'ratio', width: 1, height: 1, color: '#202020', borderColor: '#000000' } as const;
  const padded = { mode: 'matte', width: 4, height: 5, color: saved.color, borderColor: saved.borderColor, inner: saved } as const;
  const [before, after] = await Promise.all([saved, padded].map(async frameOutput => {
    const settings = { ...options, frameOutput }, ctx = new Context();
    const { solver, geometry } = await planSolverFrame(600, 1000, settings, undefined, Infinity);
    await paintSolverDecorations(ctx.canvasContext, solver, settings);
    return { region: solver.region, photo: geometry.photoWindow, ops: ctx.operations };
  }));
  assert.equal(before.region.width, 1000);
  assert.equal(before.photo.width, 600);
  assert.deepEqual(after.region, { ...before.region, y: 125 });
  assert.equal(after.ops.length, 2);
  for (const [i, op] of after.ops.entries()) {
    close(op.x, before.ops[i].x);
    close(op.y, before.ops[i].y + 125);
  }
});

test('the same moved plan paints full-frame and offset-band decorations without sharing transforms', async () => {
  environment();
  const options = edit('magazine', { regionPositions: { magazine: { caption: { x: .8, y: .67 } } } },
    { caption: 'TITLE', frameOutput: { mode: 'matte', width: 5, height: 4 } });
  const { solver, geometry } = await planSolverFrame(245, 411, options, undefined, 445);
  const full = new Context(), band = new Context();
  const top = Math.max(0, Math.floor(solver.decorationBounds.y) - 1);
  band.translate(0, -top);
  await Promise.all([
    paintSolverDecorations(full.canvasContext, solver, options),
    paintSolverDecorations(band.canvasContext, solver, options),
  ]);
  const [a] = full.operations, [b] = band.operations;
  assert.ok(top > 0);
  assert.deepEqual(a.clip, solver.region);
  close(a.x, b.x);
  close(a.y, b.y + top);
  close(a.size, b.size);
  close(b.clip!.y, solver.region.y - top);
  const ink = solver.layout.text[0].ink, { projection, decorationBounds } = solver;
  const delta = solver.regionOffsets.caption!;
  bounds(decorationBounds, { x: projection.x + ink.x * projection.scale + delta.x,
    y: projection.y + ink.y * projection.scale + delta.y,
    width: ink.width * projection.scale, height: ink.height * projection.scale });
});

test('capture block preserves nonmember positions and paints the same divider and styled runs in full preview and export bands', async () => {
  environment();
  installTestImage();
  const frame = 'split-signature';
  const settings = edit(frame, {
    fields: ['camera', 'lens', 'film', 'iso', 'date'], logo: 'pentax', author: 'Author',
    filmCode: film, textColor: '#234567', footerHeights: { [frame]: 20 },
    explicitLogoSizePercent: { [frame]: 150 },
    regionPositions: { [frame]: { caption: { x: .91, y: .12 }, author: { x: .58, y: .98 },
      camera: { x: 1, y: 1 }, logo: { x: .4, y: .9 } } },
    slotStyles: { lens: { color: '#aa2200', font: 'serif', weight: 700 }, filmName: { size: 80 } },
  }, { caption: 'Caption', filmName: 'Film' });
  const grouped: DesignFrameSettings = { ...settings, frameDesign: { ...settings.frameDesign, captureBlock: true } };
  const data: DesignMetadata = { ...meta, details: { ...meta.details, dateTime: '2025:06:26 14:08:44' } };
  const original = await planSolverFrame(1800, 1200, settings, data, Infinity);
  for (const edge of [Infinity, 360]) {
    const { solver, geometry } = await planSolverFrame(1800, 1200, grouped, data, edge);
    assert.deepEqual(solver.layout, (await planSolverFrame(1800, 1200, grouped, data, Infinity)).solver.layout);
    assert.ok(solver.captureDivider);
    bounds(solver.decorationBounds, solver.captureDivider);
    bounds(geometry.footer, solver.captureDivider);
    const baseline = edge === Infinity ? original : await planSolverFrame(1800, 1200, settings, data, edge);
    assert.deepEqual(geometry, baseline.geometry);
    for (const role of ['caption', 'author', 'settings', 'dateTime', 'filmCode'] as const) {
      assert.ok(solver.layout.text.some(line => line.role === role), role);
      assert.deepEqual(solver.layout.text.filter(line => line.role === role), baseline.solver.layout.text.filter(line => line.role === role));
      assert.deepEqual(solver.regionOffsets[role], baseline.solver.regionOffsets[role], role);
    }
    const full = new Context(), band = new Context();
    const top = Math.floor(solver.decorationBounds.y) - 1;
    band.translate(0, -top);
    const capture: FramePreviewCapture = { lines: [] };
    await paintSolverDecorations(full.canvasContext, solver, grouped, capture);
    await paintSolverDecorations(band.canvasContext, solver, grouped);
    assert.deepEqual(full.fills, [{ rect: solver.captureDivider, color: '#234567' }]);
    assert.equal(band.fills.length, 1);
    close(band.fills[0].rect.y + top, full.fills[0].rect.y);
    assert.equal(band.fills[0].color, full.fills[0].color);
    for (const [index, op] of band.operations.entries()) {
      const source = full.operations[index];
      assert.deepEqual([op.text, op.color, op.font, op.size, op.x], [source.text, source.color, source.font, source.size, source.x]);
      close(op.y + top, source.y);
      close(op.clip!.y + top, source.clip!.y);
    }
    assert.equal(full.operations.find(op => op.text === data.lens)!.color, '#aa2200');
    assert.ok(full.operations.find(op => op.text === data.lens)!.font.startsWith('700 '));
    assert.equal(capture.footerLayout!.elements.filter(element => element.id === 'camera').length, 1);
    assert.equal(capture.footerLayout!.elements.filter(element => element.id === 'logo').length, 1);
    const captureById = (id: 'caption' | 'author') => capture.footerLayout!.elements.find(element => element.id === id)!;
    const previous: FramePreviewCapture = { lines: [] };
    await paintSolverDecorations(new Context().canvasContext, baseline.solver, settings, previous);
    for (const id of ['caption', 'author'] as const)
      assert.deepEqual(captureById(id), previous.footerLayout!.elements.find(element => element.id === id));
  }
});

test('a capture position moves the whole block within 4:5 footers and photo-anchored covers', async () => {
  environment();
  installTestImage();
  for (const frame of ['split-signature', 'magazine'] as const) {
    const settings = edit(frame, {
      captureBlock: true, logo: 'pentax', fields: ['camera', 'lens', 'film', 'iso', 'date'], author: 'Writer',
      footerHeights: { 'split-signature': 35 }, captureBlockPositions: { white: { x: 0, y: 0 } },
    }, { caption: 'Title', filmName: 'Film', frameOutput: { mode: 'ratio', width: 4, height: 5,
      ...(frame === 'magazine' && { coverAnchor: 'photo' }) } });
    const position = { x: .92, y: .9 };
    const moved = { ...settings, frameDesign: { ...settings.frameDesign, captureBlockPositions: { [frame]: position } } };
    const { captureBlockPositions: _positions, ...design } = settings.frameDesign!;
    const unpositioned = { ...settings, frameDesign: design };
    const { solver: before } = await planSolverFrame(1200, 900, settings, meta, 500);
    const { solver: after } = await planSolverFrame(1200, 900, moved, meta, 500);
    assert.deepEqual(before, (await planSolverFrame(1200, 900, unpositioned, meta, 500)).solver);
    assert.deepEqual(after.geometry, before.geometry);
    assert.deepEqual(after.layout, before.layout);
    assert.deepEqual(after.region, frame === 'magazine' ? after.geometry.photoWindow : after.geometry.footer);
    const block = after.captureBlockBounds!;
    const { region, geometry } = after;
    bounds(region, block);
    close(block.x, region.x + (region.width - block.width) * position.x);
    close(block.y, region.y + (region.height - block.height) * position.y);
    const dx = block.x - before.captureBlockBounds!.x, dy = block.y - before.captureBlockBounds!.y;
    assert.ok(Math.abs(dx) > 1 && Math.abs(dy) > 1, frame);
    const original = new Context(), translated = new Context();
    const previous: FramePreviewCapture = { lines: [] }, capture: FramePreviewCapture = { lines: [] };
    await paintSolverDecorations(original.canvasContext, before, settings, previous);
    await paintSolverDecorations(translated.canvasContext, after, moved, capture);
    const preview = capture.footerLayout!;
    const normalize = (r: Rect) => ({ x: r.x / geometry.width, y: r.y / geometry.height,
      width: r.width / geometry.width, height: r.height / geometry.height });
    assert.equal(preview.captureBlock, true);
    assert.deepEqual(preview.captureBlockBounds, normalize(block));
    assert.deepEqual(preview.captureBlockArea, normalize(region));
    const members = ['camera', 'lens', 'film', 'logo'];
    for (const [index, item] of preview.elements.entries()) {
      const prior = previous.footerLayout!.elements[index];
      if (!members.includes(item.id)) {
        assert.deepEqual(item, prior);
        continue;
      }
      close(item.box.x - prior.box.x, dx / geometry.width);
      close(item.box.y - prior.box.y, dy / geometry.height);
      if (item.baseline !== undefined) close(item.baseline - prior.baseline!, dy / geometry.height);
      bounds(preview.captureBlockBounds!, item.box);
    }
    for (const [index, op] of translated.operations.entries()) {
      const prior = original.operations[index];
      if (!['filmName', 'camera', 'lens'].includes(after.layout.text[index].role)) {
        assert.deepEqual(op, prior);
        continue;
      }
      close(op.x - prior.x, dx);
      close(op.y - prior.y, dy);
      close(op.clip!.x, Math.max(region.x, prior.clip!.x + dx));
      close(op.clip!.y, Math.max(region.y, prior.clip!.y + dy));
      bounds(region, op.clip!);
    }
    close(translated.images[0][0] - original.images[0][0], dx);
    close(translated.images[0][1] - original.images[0][1], dy);
    close(after.captureDivider!.x - before.captureDivider!.x, dx);
    close(after.captureDivider!.y - before.captureDivider!.y, dy);
    bounds(after.decorationBounds, block);
  }
});

test('moving a subpixel capture logo to a footer edge keeps a valid small export', async () => {
  const settings = edit('exif-bar', { captureBlock: true, logo: 'pentax', fields: [],
    captureBlockPositions: { 'exif-bar': { x: 1, y: 1 } },
  }, { frameOutput: { mode: 'ratio', width: 4, height: 5 } });
  const { solver } = await planSolverFrame(1200, 900, settings, undefined, 40);
  bounds(solver.region, solver.captureBlockBounds!);
  bounds(solver.clipSlots.logo!, solver.captureBlockBounds!);
  assert.ok(solver.clipSlots.logo!.height > 0 && solver.clipSlots.logo!.height < 1);
});

test('an explicit capture block fits Nikon F5 at 200%, preserves other sizes, and has the set divider height', async () => {
  environment();
  installTestImage();
  const frame = 'split-signature';
  const settings = edit(frame, {
    captureBlock: true, captureBlockHeights: { [frame]: 72 }, logo: 'nikon',
    footerHeights: { [frame]: 17 }, author: 'Author', fields: ['camera', 'lens', 'film', 'iso'],
    explicitLogoSizePercent: { [frame]: 125 }, slotStyles: { filmName: { size: 80 } },
  }, { caption: 'Caption', filmName: 'Kodak Verita 200D' });
  const data = { ...meta, camera: 'Nikon F5', lens: '' };
  const get = (value: DesignFrameSettings, lens = '') => planSolverFrame(1200, 900, value, { ...data, lens }, Infinity);
  const camera200 = { ...settings, frameDesign: { ...settings.frameDesign, slotStyles: {
    ...settings.frameDesign?.slotStyles, camera: { size: 200 } } } };
  const { solver: baseline } = await get(settings);
  const { solver: raised } = await get(camera200);
  const line = (solver: typeof raised, role: string) => solver.layout.text.find(item => item.role === role)!;
  close(line(raised, 'camera').fontSize, .026 * 900 * 2);
  close(line(raised, 'filmName').fontSize, line(baseline, 'filmName').fontSize);
  close(raised.layout.logo!.ink.height, baseline.layout.logo!.ink.height);
  assert.equal(line(raised, 'lens'), undefined);
  for (const role of ['caption', 'author', 'settings'])
    assert.deepEqual(line(raised, role), line(baseline, role));

  for (const lens of ['', 'Nikkor 50mm']) {
    const { solver } = await get(camera200, lens);
    close(solver.captureBlockBounds!.height, solver.region.height * .72);
    close(solver.captureDivider!.height, solver.captureBlockBounds!.height);
    close(line(solver, 'camera').fontSize, line(raised, 'camera').fontSize);
    close(line(solver, 'filmName').fontSize, line(raised, 'filmName').fontSize);
  }
  const smaller = { ...camera200, frameDesign: { ...camera200.frameDesign, captureBlockHeights: { [frame]: 36 } } };
  const { solver: fitted } = await get(smaller);
  assert.ok(line(fitted, 'camera').sizeFitted);
  close(line(fitted, 'filmName').fontSize, line(raised, 'filmName').fontSize);
  const full = new Context(), band = new Context(), capture: FramePreviewCapture = { lines: [] };
  await paintSolverDecorations(full.canvasContext, fitted, smaller, capture);
  await paintSolverDecorations(band.canvasContext, fitted, smaller);
  assert.deepEqual(full.operations, band.operations);
  assert.equal(capture.footerLayout!.captureBlockFitLimit, 'height');
  const camera = capture.footerLayout!.elements.find(element => element.id === 'camera')!;
  close(camera.fittedSize!, full.operations.find(op => op.text === 'Nikon F5')!.size * 100 / (.026 * 900));
  assert.equal(capture.footerLayout!.elements.find(element => element.id === 'film')!.sizeFitted, undefined);
});

test('a taller magazine capture block retains the requested film name size beside a wide caption', async () => {
  environment();
  const data = { ...meta, camera: 'Nikon F5', lens: 'Nikkor 50mm' };
  for (const height of [85, 90]) {
    const settings = edit('magazine', { captureBlock: true, captureBlockHeights: { magazine: height },
      logo: 'none', fields: ['camera', 'lens', 'film', 'iso'] },
    { caption: 'M'.repeat(18), filmName: 'Kodak Verita 200D' });
    const { solver } = await planSolverFrame(800, 1200, settings, data, Infinity);
    close(solver.captureBlockBounds!.height, solver.captureArea!.height * height / 100);
    const film = solver.layout.text.find(line => line.role === 'filmName')!;
    close(film.fontSize, 14.4);
    assert.equal(solver.layout.captureBlock?.fitLimit, undefined);
    noCaptureOverlap(solver, `${height}%`);
  }
});

test('an oversized film name reports the width limit and its painted size to the preview', async () => {
  environment();
  const settings = edit('magazine', { captureBlock: true, captureBlockHeights: { magazine: 90 },
    logo: 'none', fields: ['film'], slotStyles: { filmName: { size: 200 } } }, { filmName: 'M'.repeat(72) });
  const { solver } = await planSolverFrame(800, 1200, settings, meta, Infinity);
  const capture: FramePreviewCapture = { lines: [] }, context = new Context();
  await paintSolverDecorations(context.canvasContext, solver, settings, capture);
  assert.equal(capture.footerLayout!.captureBlockFitLimit, 'width');
  const film = capture.footerLayout!.elements.find(element => element.id === 'film')!;
  assert.ok(film.sizeFitted && film.fittedSize! < 200);
  close(film.fittedSize!, 100 * context.operations[0].size / 14.4);
});

function noCaptureOverlap(solver: Awaited<ReturnType<typeof planSolverFrame>>['solver'], label: string) {
  const project = (ink: Rect, role: keyof typeof solver.regionOffsets) => ({
    x: solver.projection.x + ink.x * solver.projection.scale + (solver.regionOffsets[role]?.x ?? 0),
    y: solver.projection.y + ink.y * solver.projection.scale + (solver.regionOffsets[role]?.y ?? 0),
    width: ink.width * solver.projection.scale, height: ink.height * solver.projection.scale,
  });
  const element = (line: typeof solver.layout.text[number]) => ({ role: line.role, box: project(line.ink, line.role) });
  const grouped = solver.layout.text.filter(line => ['camera', 'lens', 'filmName'].includes(line.role));
  const independent = solver.layout.text.filter(line => !grouped.includes(line)).map(element);
  const content: { role: string; box: Rect }[] = grouped.map(element);
  if (solver.layout.logo) content.push({ role: 'logo', box: project(solver.layout.logo.ink, 'logo') });
  if (solver.captureDivider) content.push({ role: 'divider', box: solver.captureDivider });
  for (const [index, { role, box }] of content.entries()) {
    bounds(solver.captureBlockBounds!, box);
    for (const other of [...content.slice(index + 1), ...independent]) {
      const a = box, b = other.box;
      assert.ok(Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) < 1e-8 ||
        Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) < 1e-8, `${label}: ${role} × ${other.role}`);
    }
  }
}

test('fixed capture blocks retain height and avoid other text in all 648 preset combinations', async () => {
  environment();
  const data = { ...meta, camera: 'Nikon F5', lens: 'Nikkor 50mm' };
  const presets = Object.keys(frameLayoutPresets) as (keyof typeof frameLayoutPresets)[];
  let count = 0;
  for (const frame of presets) {
    for (const [width, height] of [[1200, 900], [800, 1200], [1000, 1000]]) {
      for (const length of [0, 7, 18, 32, 48, 72]) {
        for (const author of ['', 'Photographer']) {
          const design: FrameDesign = { basicCapture: true, logo: 'none', fields: ['camera', 'lens', 'film', 'iso'], author };
          const text = { caption: 'M'.repeat(length), filmName: 'Kodak Verita 200D' };
          const baseline = (await planSolverFrame(width, height, edit(frame, design, text), data, Infinity)).solver;
          const independent = (line: typeof baseline.layout.text[number]) => !['camera', 'lens', 'filmName'].includes(line.role);
          const previousSizes = new Map<string, number>();
          for (const percent of [50, 90, 100]) {
            const label = `${frame} ${width}×${height} ${length} ${author || '–'} ${percent}%`;
            const settings = edit(frame, { ...design, captureBlock: true, captureBlockHeights: { [frame]: percent } }, text);
            const { solver } = await planSolverFrame(width, height, settings, data, Infinity);
            const { captureBlockBounds, captureArea } = solver;
            assert.ok(captureBlockBounds && captureArea, label);
            bounds(captureArea, captureBlockBounds);
            close(captureBlockBounds.height, captureArea.height * percent / 100);
            assert.deepEqual(solver.geometry, baseline.geometry, label);
            assert.deepEqual(solver.layout.text.filter(independent), baseline.layout.text.filter(independent), label);
            for (const role of ['camera', 'lens', 'filmName']) {
              const line = solver.layout.text.find(line => line.role === role);
              assert.ok(line && line.fontSize > 0, `${label}: ${role}`);
              assert.ok(line.fontSize + 1e-8 >= (previousSizes.get(role) ?? 0), `${label}: ${role} ${line.fontSize}`);
              previousSizes.set(role, line.fontSize);
            }
            noCaptureOverlap(solver, label);
            count++;
          }
        }
      }
    }
  }
  assert.equal(count, 648);
});

test('moving a fixed cover block keeps its divider and text clear of other elements', async () => {
  environment();
  const settings = edit('magazine', { captureBlock: true, captureBlockHeights: { magazine: 90 },
    captureBlockPositions: { magazine: { x: .5, y: 0 } }, logo: 'nikon', separator: true,
    fields: ['camera', 'lens', 'film', 'iso'], author: 'Photographer' },
  { caption: 'M'.repeat(18), filmName: 'Kodak Verita 200D' });
  for (const edge of [Infinity, 600]) {
    const { solver } = await planSolverFrame(800, 1200, settings, { ...meta, camera: 'Nikon F5', lens: 'Nikkor 50mm' }, edge);
    assert.ok(solver.captureDivider);
    close(solver.captureDivider.height, solver.captureArea!.height * .9);
    noCaptureOverlap(solver, `${edge}`);
  }
});

test('fixed-height block movement uses the selected 4:5 cover anchor and card bounds', async () => {
  environment();
  for (const coverAnchor of ['photo', undefined] as const) {
    const frame = 'magazine';
    const options: DesignFrameSettings['frameOutput'] = { mode: 'matte', width: 4, height: 5,
      inner: { mode: 'ratio', width: 1, height: 1 },
      ...(coverAnchor && { coverAnchor }), borderColor: '#102030' };
    const base = edit(frame, { captureBlock: true, captureBlockHeights: { [frame]: 60 }, logo: 'nikon',
      separator: false, roundedCorners: true, fields: ['camera', 'film'], author: 'Author' },
    { frameOutput: options, caption: 'Title', filmName: 'Kodak Verita 200D' });
    const disabled = { ...base, frameDesign: { ...base.frameDesign } };
    delete disabled.frameDesign.captureBlock;
    const { solver: off } = await planSolverFrame(1200, 900, disabled, meta, 500);
    for (const value of [0, 1]) {
      const moved = { ...base, frameDesign: { ...base.frameDesign, captureBlockPositions: { [frame]: { x: value, y: value } } } };
      const { solver } = await planSolverFrame(1200, 900, moved, meta, 500);
      assert.deepEqual(solver.geometry, off.geometry);
      assert.deepEqual(solver.region, coverAnchor === 'photo' ? solver.geometry.photoWindow : solver.geometry.innerFrame);
      const area = solver.captureArea!, box = solver.captureBlockBounds!;
      bounds(area, box);
      close(box.height, area.height * .6);
      close(box.x - area.x, (area.width - box.width) * value);
      close(box.y - area.y, (area.height - box.height) * value);
      assert.equal(solver.captureDivider, undefined);
      assert.deepEqual(solver.layout.text.filter(line => ['caption', 'author'].includes(line.role)),
        off.layout.text.filter(line => ['caption', 'author'].includes(line.role)));
    }
  }
});

test('capture block divider shares preflight dimensions and reaches PNG16 and TIFF16 output', async t => {
  const originalImageData = Object.getOwnPropertyDescriptor(globalThis, 'ImageData');
  t.after(() => {
    if (originalImageData) Object.defineProperty(globalThis, 'ImageData', originalImageData);
    else Reflect.deleteProperty(globalThis, 'ImageData');
  });
  installCanvas();
  const create = document.createElement;
  t.mock.method(document, 'createElement', (tag: 'canvas') => rasterizeSolverText(create(tag), [35, 69, 103, 255]));
  const width = 900, height = 800, settings = edit('exif-bar', {
    captureBlock: true, logo: 'ricoh', fields: ['camera', 'lens'], author: 'Author', textColor: '#123456',
    captureBlockPositions: { 'exif-bar': { x: .82, y: .9 } },
  }, { caption: 'Caption' });
  const { solver, geometry } = await planSolverFrame(width, height, settings, meta, Infinity);
  const { x, y } = solver.captureDivider!;
  const pixel = Math.ceil(y) * geometry.width + Math.ceil(x);
  const source = { width, height, colorSpace: 'srgb' as const, samples: new Uint16Array(width * height * 3).fill(43210) };
  const photo = { id: 'capture-block', name: 'capture-block.png', width, height, src: '', engine: 'lightcraft' as const,
    edit: { ...initialEdit, ...settings, native: initialNativeSettings() }, metadata: meta };
  for (const format of ['frame-png', 'frame-png16', 'frame-tiff16'] as const)
    assert.deepEqual(await checkExportPhoto(photo, { format }), { width: geometry.width, height: geometry.height });
  for (const format of ['frame-png16', 'frame-tiff16'] as const) {
    const output = await renderFrame16(source, settings, meta, { format });
    const data = await output.blob.arrayBuffer();
    assert.deepEqual([output.width, output.height], [geometry.width, geometry.height]);
    let sample: number[];
    if (format === 'frame-png16') {
      const decoded = await decodeFrame16PhotoPng(new Uint8Array(data));
      sample = [...decoded.samples.subarray(pixel * 3, pixel * 3 + 3)];
    } else {
      const tiff = new DataView(data);
      const ifd = tiff.getUint32(4, true);
      const tags = Array.from({ length: tiff.getUint16(ifd, true) }, (_, index) => ifd + 2 + index * 12);
      const offset = tiff.getUint32(tags.find(at => tiff.getUint16(at, true) === 273)! + 8, true);
      sample = [0, 2, 4].map(channel => tiff.getUint16(offset + pixel * 6 + channel, true));
    }
    assert.deepEqual(sample, [0x1212, 0x3434, 0x5656], format);
  }
});

test('explicit PENTAX size crosses its cover cell while old jobs keep their fitted ink', async () => {
  environment();
  installTestImage();
  const old = edit('magazine', { logo: 'pentax', logoSizePercent: 185, author: 'A' }, { caption: 'Title' });
  const base = await planSolverFrame(800, 1200, old, undefined, Infinity);
  close(base.solver.layout.logo!.ink.width, 158.24);
  for (const size of [50, 85, 185, 200]) {
    const options = { ...old, frameDesign: { ...old.frameDesign, explicitLogoSizePercent: { magazine: size },
      regionPositions: { magazine: { logo: { x: 1, y: 0 } } } } };
    for (const edge of [Infinity, 600]) {
      const { solver } = await planSolverFrame(800, 1200, options, undefined, edge);
      assert.deepEqual(solver.layout, base.solver.layout);
      const box = solver.explicitLogoBounds!, height = .045 * 800 * (size / 100) * solver.projection.scale;
      close(box.height, height);
      close(box.width, height * 125 / 24);
      close(box.x + box.width, solver.region.x + solver.region.width);
      close(box.y, solver.region.y);
      bounds(solver.decorationBounds, box);
      bounds(solver.clipSlots.logo!, box);
      const capture: FramePreviewCapture = { lines: [] }, ctx = new Context();
      await paintSolverDecorations(ctx.canvasContext, solver, options, capture);
      const handle = capture.footerLayout!.elements.find(e => e.id === 'logo')!;
      close(handle.box.width * solver.geometry.width, box.width);
      close(ctx.images.at(-1)![2], box.width);
      assert.equal(handle.sizeFitted, undefined);
    }
  }
});

test('explicit gallery logo size preserves the saved footer height and neighboring text', async () => {
  environment();
  const old = edit('gallery', { logo: 'pentax', logoSizePercent: 150, footerHeights: { gallery: 8 } }, { caption: 'Gallery' });
  const { solver: before } = await planSolverFrame(800, 1200, old, undefined, Infinity);
  const options = { ...old, frameDesign: { ...old.frameDesign, explicitLogoSizePercent: { gallery: 200 } } };
  const { solver: after } = await planSolverFrame(800, 1200, options, undefined, Infinity);
  assert.deepEqual(after.geometry, before.geometry);
  assert.deepEqual(after.layout.text, before.layout.text);
  assert.ok(after.explicitLogoBounds!.height > before.layout.logo!.ink.height);
  bounds(after.region, after.explicitLogoBounds!);
});

test('10–400% changes painted text and logo when the footer can fit them', async () => {
  installTestImage();
  environment();
  async function render(size: number, height = 80, caption = '빛') {
    const options = edit('exif-bar', { logo: 'canon', fields: [], explicitLogoSizePercent: { 'exif-bar': size }, footerHeights: { 'exif-bar': height },
      slotStyles: { caption: { size } } }, { caption, captionFont: 'windows:맑은 고딕' });
    const { solver } = await planSolverFrame(1200, 800, options, undefined, Infinity);
    const capture: FramePreviewCapture = { lines: [] }, context = new Context();
    await paintSolverDecorations(context.canvasContext, solver, options, capture);
    return { glyphSize: context.operations[0].size, logoHeight: context.images[0][3], elements: capture.footerLayout!.elements, solver };
  }
  const small = await render(10), previous = await render(150), large = await render(400);
  close(large.glyphSize, 40 * small.glyphSize);
  close(large.logoHeight, 40 * small.logoHeight);
  assert.ok(large.glyphSize > previous.glyphSize && large.logoHeight > previous.logoHeight);
  assert.deepEqual(large.elements[0].textStyle, { font: 'windows:맑은 고딕', weight: 600 });
  const fixed = await render(400, 12, 'W'.repeat(40));
  const actualSize = 100 * fixed.glyphSize / (frameLayoutPresets['exif-bar'].text.caption!.baseRatio * 800);
  assert.ok(actualSize < 400);
  close(fixed.elements[0].fittedSize!, actualSize);
  assert.ok(fixed.elements[1].fittedSize! < 400);
  const { layout, clipSlots } = fixed.solver;
  bounds(layout.slots.caption!, layout.text[0].ink);
  bounds(clipSlots.logo!, fixed.solver.explicitLogoBounds!);
});

test('a fixed capture block fits 400% requests and keeps the 10% element within its own row', async () => {
  installTestImage();
  environment();
  const options = edit('exif-bar', {
    captureBlock: true, captureBlockHeights: { 'exif-bar': 65 }, logo: 'canon', fields: ['camera', 'lens'],
    explicitLogoSizePercent: { 'exif-bar': 400 }, slotStyles: { lens: { size: 10 } },
  }, { captionSize: 400 });
  const { solver } = await planSolverFrame(1200, 800, options,
    { ...meta, camera: 'Wide camera name'.repeat(5), lens: '35mm' }, 913);
  const capture: FramePreviewCapture = { lines: [] }, context = new Context();
  await paintSolverDecorations(context.canvasContext, solver, options, capture);
  const elements = capture.footerLayout!.elements;
  const camera = elements.find(element => element.id === 'camera')!;
  const lens = elements.find(element => element.id === 'lens')!;
  const logo = elements.find(element => element.id === 'logo')!;
  assert.ok(camera.sizeFitted && camera.fittedSize! < 400);
  assert.ok(logo.sizeFitted && logo.fittedSize! < 400);
  assert.equal(lens.sizeFitted, undefined);
  for (const role of ['camera', 'lens'] as const) {
    const line = solver.layout.text.find(line => line.role === role)!;
    bounds(solver.clipSlots[role]!, projectFrameRect(line.ink, solver.projection));
  }
});

test('photo alignment captures only the intersection of the drawn photo and the window', async () => {
  environment();
  const options = edit('instant', {}, { caption: '빛', frameOutput: { mode: 'matte', width: 1, height: 1 } });
  const { solver, geometry } = await planSolverFrame(920, 720, options, undefined, 504);
  const capture: FramePreviewCapture = { lines: [] };
  const captureBounds = async () => {
    await paintSolverDecorations(new Context().canvasContext, solver, options, capture);
    return capture.footerLayout!.photoBounds;
  };
  const { drawRect, photoWindow, width, height } = geometry;
  assert.notDeepEqual(drawRect, photoWindow);
  assert.deepEqual(await captureBounds(), { x: drawRect.x / width, y: drawRect.y / height,
    width: drawRect.width / width, height: drawRect.height / height });
  geometry.drawRect = { x: photoWindow.x - 20, y: photoWindow.y, width: photoWindow.width + 40, height: photoWindow.height };
  assert.deepEqual(await captureBounds(), { x: photoWindow.x / width, y: photoWindow.y / height,
    width: photoWindow.width / width, height: photoWindow.height / height });
});
