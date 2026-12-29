import './mockLogos.ts';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { composeDesignedDecorations, composeDesignedFrame, paintDesignedFooter, planDesignedFrame, TextOverflow } from '../../src/frame-ui/renderer.ts';
import { designedGeometry } from '../../src/frame-ui/geometry.ts';
import { brandCatalog } from '../../src/frame-ui/brandCatalog.ts';
import { snapFooterBlock } from '../../src/frame-ui/footerSnap.ts';
import type { FooterRect } from '../../src/frame-ui/footerSnap.ts';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture.ts';
import { designedFrames, hasFrameTextColor, isSocialFrame, validFrameDesign } from '../../src/frame-ui/settings.ts';
import type { DesignFrameSettings, DesignMetadata, FooterLayout } from '../../src/frame-ui/settings.ts';
import { basicLogoMark, finishBasicFrame, frameGeometry, initialEdit } from '../../src/editor.ts';
import { paintLegacyCaptureBlock } from '../../src/frame-ui/footerRenderer.ts';
import { checkExportPhoto } from '../../src/frameExportPreflight.ts';

const legacyDesignedFrames = designedFrames.filter(frame => frame !== 'magazine' && !isSocialFrame(frame));

// A command recorder verifies Canvas orchestration, not rasterized glyphs, SVG decoding or PNG pixels.
type Op = { kind: string; args: any[]; fill: string; font: string; align: string; composite: string };
class Context {
  ops: Op[] = []; fillStyle = '#000000'; strokeStyle = '#000000'; font = '10px sans-serif'; textAlign = 'left'; textBaseline = '';
  letterSpacing = '0px';
  lineWidth = 1; imageSmoothingEnabled = false; imageSmoothingQuality = '';
  globalCompositeOperation = 'source-over';
  stack: { fill: string; font: string; align: string }[] = [];
  pixel = 0;
  record(kind: string, ...args: any[]) { this.ops.push({ kind, args, fill: this.fillStyle, font: this.font, align: this.textAlign, composite: this.globalCompositeOperation }); }
  save() { this.stack.push({ fill: this.fillStyle, font: this.font, align: this.textAlign }); this.record('save'); }
  restore() { const state = this.stack.pop()!; this.fillStyle = state.fill; this.font = state.font; this.textAlign = state.align; this.record('restore'); }
  beginPath() { this.record('beginPath'); }
  rect(...args: number[]) { this.record('rect', ...args); }
  resetTransform() { this.record('resetTransform'); }
  fill(rule: CanvasFillRule) { this.record('fill', rule); }
  clip() { this.record('clip'); }
  scale(...args: number[]) { this.record('scale', ...args); }
  translate(...args: number[]) { this.record('translate', ...args); }
  putImageData(...args: any[]) { this.record('putImageData', ...args); }
  fillRect(...args: number[]) { this.record('fillRect', ...args); }
  fillText(...args: any[]) { this.record('fillText', ...args); }
  moveTo(...args: number[]) { this.record('moveTo', ...args); }
  lineTo(...args: number[]) { this.record('lineTo', ...args); }
  stroke() { this.record('stroke'); }
  drawImage(...args: any[]) { this.pixel = args[0].pixel ?? 0; this.record('drawImage', ...args); }
  getImageData() { return { data: new Uint8ClampedArray([this.pixel, this.pixel, this.pixel, 255]) }; }
  measureText(text: string) { return { width: Array.from(text).length * Number(/([\d.]+)px/.exec(this.font)![1]) * .52 }; }
}
class Canvas {
  width = 1; height = 1; ctx = Object.assign(new Context(), { canvas: this });
  contextOptions?: CanvasRenderingContext2DSettings;
  getContext(_type?: string, options?: CanvasRenderingContext2DSettings) { this.contextOptions = options; return this.ctx; }
}
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
afterEach(() => {
  for (const [name, descriptor] of [['document', originalDocument], ['Image', originalImage]] as const) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

function environment(ready = Promise.resolve(), configureCanvas?: (canvas: Canvas, index: number) => void) {
  const canvases: Canvas[] = [], images: any[] = [];
  const state = { fail: false, failDecode: false, pixel: 0, decoded: 0, decodeReady: Promise.resolve(), fontLoads: [] as string[] };
  class Image {
    naturalWidth = 180; naturalHeight = 50; pixel = state.pixel;
    onload?: () => void; onerror?: () => void;
    set src(_value: string) { images.push(this); queueMicrotask(() => state.fail ? this.onerror?.() : this.onload?.()); }
    async decode() { await state.decodeReady; if (state.failDecode) throw Error('decode'); state.decoded++; }
  }
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: Image });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    fonts: { ready, load: async (value: string) => { state.fontLoads.push(value); return []; } },
    createElement: (tag: string) => { assert.equal(tag, 'canvas'); const canvas = new Canvas(); configureCanvas?.(canvas, canvases.length); canvases.push(canvas); return canvas; },
  } });
  return { canvases, images, state };
}
const edit = (patch: Partial<DesignFrameSettings> = {}): DesignFrameSettings => ({ frame: 'split-signature', frameWidth: 6, caption: '', frameDesign: { logo: 'none' }, ...patch });
const metadata: DesignMetadata = {
  status: 'present', camera: 'FUJIFILM X-T50', lens: 'XF33mmF1.4 R LM WR',
  details: { make: 'FUJIFILM', model: 'X-T50', iso: 125, focalLength: 33, focalLength35mm: 50, fNumber: 16, exposureTime: .01, dateTime: '2024:09:07 14:39:51' },
};
function photo(w = 2530, h = 3797) {
  return Object.freeze({ width: w, height: h, getContext() { throw Error('input must never be read or painted'); } }) as unknown as HTMLCanvasElement;
}
const context = (canvas: HTMLCanvasElement) => (canvas as unknown as Canvas).ctx;
const texts = (canvas: HTMLCanvasElement) => context(canvas).ops.filter(op => op.kind === 'fillText');

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const independentBlocks = ['camera', 'film', 'captureDetails'] as const;

test('element color validates six-digit hex values in all three persisted style maps', () => {
  for (const design of [
    (color: unknown) => ({ slotStyles: { filmCode: { color } } }),
    (color: unknown) => ({ footerLayout: { styles: { lens: { color } } } }),
    (color: unknown) => ({ decorationStyles: { camera: { color } } }),
  ]) {
    const valid = design('#Aa009F');
    assert.ok(validFrameDesign(valid));
    assert.ok(hasFrameTextColor(valid));
    for (const color of ['auto', '#abc', '#12345678', 'red', '#123456\n', '#fffffx', null, undefined, 123456])
      assert.equal(validFrameDesign(design(color)), false, String(color));
  }
  assert.equal(hasFrameTextColor({ slotStyles: { caption: { weight: 700 } } }), false);
  assert.equal(validFrameDesign({ slotStyles: { logo: { color: '#112233' } } }), false);
});

test('legacy compact signature keeps its text bounds when an inline field gets a color', async () => {
  environment();
  const input = photo(1000, 600);
  for (const manual of [false, true]) {
    const settings = edit({ caption: 'Caption', frameDesign: { logo: 'none', layout: 'compact', fields: ['camera', 'lens'],
      textColor: '#224466', ...(manual && { footerHeights: { 'split-signature': 24 } }),
      footerLayout: { base: 'template' } } });
    const colored = { ...settings, frameDesign: { ...settings.frameDesign,
      footerLayout: { base: 'template' as const, styles: { lens: { color: '#a0b1c2' } } } } };
    const render = async (settings: DesignFrameSettings) => {
      const capture: FramePreviewCapture = { lines: [] };
      const plan = await planDesignedFrame(input.width, input.height, settings, metadata, Infinity);
      const { canvas } = await composeDesignedFrame(input, settings, metadata, Infinity, plan, undefined, false, capture);
      return { plan, capture, ops: texts(canvas) };
    };
    const base = await render(settings), custom = await render(colored);
    assert.deepEqual(custom.capture.footerLayout, base.capture.footerLayout);
    const mixed = base.ops.find(op => op.args[0].includes(metadata.lens))!;
    assert.ok(mixed.args[0].includes(metadata.camera));
    const lens = custom.ops.find(op => op.args[0] === metadata.lens)!;
    assert.equal(lens.fill, '#a0b1c2');
    assert.equal(lens.font, mixed.font);
    near(lens.args[2], mixed.args[2]);
    assert.ok(custom.ops.filter(op => op !== lens).every(op => op.fill === '#224466'));
  }
});

test('element colors agree across preview, RGBA8 band and the transparent export layer', async () => {
  environment();
  const input = photo(1000, 600);
  const pairs = [
    { frame: 'split-signature', styles: { layoutRevision: 1, slotStyles: { caption: { color: '#e91234' }, filmCode: { color: '#8000aa' } },
      filmCode: { stock_code: '5219', frame_number: '07', user_override_visible: true } } },
    { frame: 'split-signature', styles: { footerLayout: { styles: { caption: { color: '#e91234' } } } } },
    { frame: 'gallery', styles: { decorationStyles: { caption: { color: '#e91234' }, film: { color: '#0044ff' } } } },
    { frame: 'exif-bar', styles: { decorationStyles: { caption: { color: '#e91234' }, camera: { color: '#0044ff' } } } },
  ] as const;
  for (const { frame, styles } of pairs) {
    const settings = edit({ frame, caption: 'Caption', filmName: 'Film', frameDesign: {
      logo: 'none', fields: ['camera', 'lens', 'film'], textColor: '#213456', footerHeights: { [frame]: 26 }, ...styles,
    } });
    const plan = await planDesignedFrame(input.width, input.height, settings, metadata, Infinity);
    const { canvas } = await composeDesignedFrame(input, settings, metadata, Infinity, plan);
    const ops = texts(canvas);
    assert.deepEqual(ops.filter(op => op.fill === '#e91234').map(op => op.args[0]), ['Caption']);
    assert.ok(ops.some(op => op.fill === '#213456'), frame);
    if ('filmCode' in styles) assert.ok(ops.some(op => op.fill === '#8000aa' && op.args[0].includes('5219')));
    if (frame === 'gallery') assert.deepEqual(ops.filter(op => op.fill === '#0044ff').map(op => op.args[0]), ['Film']);
    if (frame === 'exif-bar') assert.deepEqual(ops.filter(op => op.fill === '#0044ff').map(op => op.args[0]), [metadata.camera]);
    const { y, height } = plan.geometry.footer;
    const pixels = { width: plan.geometry.width, height: Math.ceil(height) } as ImageData;
    const band = await paintDesignedFooter(input.width, input.height, settings, metadata, Infinity, plan,
      new AbortController().signal, Math.floor(y), pixels);
    const layer = await composeDesignedDecorations(input.width, input.height, settings, metadata, Infinity, plan);
    assert.deepEqual(texts(band.canvas), ops, frame);
    assert.deepEqual(texts(layer.canvas), ops, frame);
  }
});

test('legacy EXIF paints the same title when its automatic footer height is re-entered', async () => {
  environment();
  const input = photo(3000, 1000);
  const render = (manual: boolean) => composeDesignedFrame(input, edit({ frame: 'exif-bar', caption: 'A',
    frameDesign: { logo: 'none', fields: [], textPositionX: 1, ...(manual && { footerHeights: { 'exif-bar': 24 } }) } }), undefined, Infinity);
  const auto = await render(false), manual = await render(true);
  for (const { canvas } of [auto, manual]) {
    assert.deepEqual([canvas.width, canvas.height], [3000, 1240]);
    assert.deepEqual(texts(canvas).map(op => op.args[0]), ['A']);
  }
  const [a] = texts(auto.canvas), [b] = texts(manual.canvas);
  assert.equal(b.font, a.font);
  assert.equal(b.align, a.align);
  near(b.args[1], a.args[1]);
  near(b.args[2], a.args[2]);
});

test('legacy compact signature keeps the enlarged lens clear of the camera ink', async () => {
  environment();
  const input = photo(1000, 600);
  const capture: FramePreviewCapture = { lines: [] };
  const settings = edit({ frameDesign: { layout: 'compact', logo: 'none', fields: ['camera', 'lens'],
    footerLayout: { base: 'template', styles: { lens: { size: 175 } } } } });
  const { canvas } = await composeDesignedFrame(input, settings, { status: 'present', camera: 'AAAA', lens: 'BBBBBBBB' },
    Infinity, undefined, undefined, false, capture);
  const [camera, lens] = ['camera', 'lens'].map(id => capture.footerLayout!.elements.find(item => item.id === id)!);
  assert.deepEqual([camera.text, lens.text], ['AAAA', 'BBBBBBBB']);
  const a = camera.box, b = lens.box;
  const overlapX = (Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * canvas.width;
  const overlapY = (Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)) * canvas.height;
  assert.ok(overlapX <= 1e-8 || overlapY <= 1e-8, `camera and lens ink overlap by ${overlapX} × ${overlapY}px`);
});

function extent(boxes: FooterRect[]): FooterRect {
  assert.ok(boxes.length);
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x,
    height: Math.max(...boxes.map(box => box.y + box.height)) - y };
}

const signature = (footerLayout?: FooterLayout): DesignFrameSettings => edit({
  caption: '제주', filmName: 'Portra 400', frameDesign: {
    logo: 'olympus', background: 'black', author: '@lake', swapSides: true, footerHeight: 20,
    fields: ['camera', 'lens', 'film', 'iso', 'date'],
    ...(footerLayout ? { footerLayout } : {}),
  },
});

test('opening the swapped signature in template mode retains every paint command at preview and export sizes', async () => {
  const { state } = environment();
  state.pixel = 16;
  const input = photo(1201, 801), original = signature();
  const edits = [original, signature({ base: 'template' }), signature({ base: 'template', cameraFilmLinked: true }),
    signature({}), signature({ cameraFilmLinked: true }), { ...original, frameDesign: { ...original.frameDesign,
      decorationPositions: { caption: { x: 1, y: 0 }, logo: { x: 0, y: 1 } } } }];
  const plan = await planDesignedFrame(input.width, input.height, edits[0], metadata, 2048);
  const top = Math.floor(plan.geometry.footer.y);
  const pixels = { width: plan.geometry.width, height: Math.ceil(plan.geometry.footer.height) } as ImageData;
  const capture: FramePreviewCapture = { lines: [] };
  const signal = new AbortController().signal;
  const [plain, template, linkedTemplate, grouped, linkedGrouped, carriedDecorations] = await Promise.all(edits.map(async (settings, index) => [
    await composeDesignedFrame(input, settings, metadata, 2048, plan, 1563, false, index === 1 ? capture : undefined),
    await composeDesignedFrame(input, settings, metadata, 2048, plan),
    await composeDesignedDecorations(input.width, input.height, settings, metadata, 2048, plan),
    await paintDesignedFooter(input.width, input.height, settings, metadata, 2048, plan, signal, top, pixels),
  ]));
  for (const [index, result] of plain.entries()) {
    for (const variant of [template, linkedTemplate, carriedDecorations]) {
      assert.deepEqual(context(variant[index].canvas).ops, context(result.canvas).ops);
      assert.deepEqual(variant[index].warnings, result.warnings);
    }
    assert.deepEqual(context(linkedGrouped[index].canvas).ops, context(grouped[index].canvas).ops);
    assert.deepEqual(linkedGrouped[index].warnings, grouped[index].warnings);
  }
  assert.ok(capture.footerLayout?.elements.length);
  assert.notDeepEqual(texts(grouped[1].canvas), texts(plain[1].canvas), 'a saved v15 empty layout still uses grouped placement');
});

test('unmodified signature captures separate roles, clipped ink anchors and the painted badge', async () => {
  const { state } = environment(Promise.resolve(), canvas => {
    const ctx = canvas.ctx;
    const measure = ctx.measureText.bind(ctx);
    ctx.measureText = text => {
      const { width } = measure(text);
      const left = ctx.textAlign === 'right' ? width : ctx.textAlign === 'center' ? width / 2 : 0;
      return { width, actualBoundingBoxLeft: left - 2, actualBoundingBoxRight: width - left - 2,
        actualBoundingBoxAscent: 6, actualBoundingBoxDescent: 3 };
    };
  });
  state.pixel = 16;
  const input = photo(1201, 801), capture: FramePreviewCapture = { lines: [] };
  const { canvas } = await composeDesignedFrame(input, signature(), metadata, 2048, undefined, 1563, false, capture);
  const ops = context(canvas).ops, density = ops.find(op => op.kind === 'scale')!.args[0];
  const width = canvas.width / density, height = canvas.height / density;
  const elements = capture.footerLayout!.elements;
  assert.deepEqual(elements.map(({ id, block }) => [id, block]), [
    ['settings', 'captureDetails'], ['dateTime', 'captureDetails'], ['film', 'film'], ['camera', 'camera'],
    ['lens', 'captureDetails'], ['caption', 'caption'], ['author', 'author'], ['logo', 'logo'],
  ]);
  const { box } = elements.at(-1)!;
  const badge = ops.find(op => op.kind === 'fillRect' && op.fill === '#ffffff')!;
  const [x, y, w, h] = badge.args;
  near(box.x * width, x); near(box.y * height, y); near(box.width * width, w); near(box.height * height, h);
  for (const [index, paint] of texts(canvas).entries()) {
    const [text, x, y] = paint.args, element = elements[index];
    const fontSize = Number(/([\d.]+)px/.exec(paint.font)![1]);
    const advance = Array.from(text).length * fontSize * .52;
    assert.equal(element.text, text);
    assert.deepEqual(capture.lines[index], { text, align: paint.align });
    near(element.box.x * width, x + 2 - (paint.align === 'right' ? advance : 0));
    near(element.box.y * height, y - 6);
    near(element.box.width * width, advance - 4);
    near(element.box.height * height, 9);
    near(element.baseline! * height, y);
  }
  assert.equal(texts(canvas).find(op => op.args[0] === 'Portra 400')!.align, 'right');
  assert.equal(texts(canvas).find(op => op.args[0] === '@lake')!.align, 'left');
});

test('template style and position overrides repaint only the selected author or caption', async () => {
  const { state } = environment();
  const input = photo(1201, 801);
  const base = await composeDesignedFrame(input, signature(), metadata, 2048);
  const authorMoved = signature({ base: 'template', positions: { author: { x: .25, y: .85 } } });
  const captionStyled = signature({ base: 'template', styles: { caption: { font: 'serif', size: 125 } } });
  for (const [label, settings] of [['@lake', authorMoved], ['제주', captionStyled]] as const) {
    const changed = await composeDesignedFrame(input, settings, metadata, 2048);
    const retained = (canvas: HTMLCanvasElement) => context(canvas).ops.filter(op => op.kind === 'fillText'
      ? op.args[0] !== label : ['drawImage', 'fillRect', 'moveTo', 'lineTo', 'stroke'].includes(op.kind));
    assert.deepEqual(retained(changed.canvas), retained(base.canvas));
    const original = texts(base.canvas).find(op => op.args[0] === label)!;
    const adjusted = texts(changed.canvas).find(op => op.args[0] === label)!;
    if (label === '@lake') {
      assert.notDeepEqual(adjusted.args, original.args);
      assert.equal(adjusted.font, original.font);
    } else {
      assert.deepEqual(adjusted.args, original.args);
      assert.equal(adjusted.font, `600 ${1201 * .024 * 125 / 100 * 1.08}px Georgia, Batang, serif`);
    }
  }
  assert.ok(state.fontLoads.some(font => font.includes('Batang')));
});

test('template drag moves the complete split capture by one delta and round trips through a 16-bit band', async () => {
  environment();
  const input = photo(1201, 801), settings = signature();
  const plan = await planDesignedFrame(input.width, input.height, settings, metadata, 2048);
  const before: FramePreviewCapture = { lines: [] }, after: FramePreviewCapture = { lines: [] };
  const original = await composeDesignedFrame(input, settings, metadata, 2048, plan, undefined, false, before);
  const { bounds, elements } = before.footerLayout!;
  const group = extent(elements.filter(element => independentBlocks.some(block => block === element.block)).map(element => element.box));
  const drag = snapFooterBlock(bounds, group, [], { x: -.05, y: .2 }, { x: 0, y: 0 });
  const dx = drag.box.x - group.x, dy = drag.box.y - group.y;
  assert.ok(dx && dy);
  const moved = signature({ base: 'template', positions: { capture: drag.position } });
  const preview = await composeDesignedFrame(input, moved, metadata, 2048, plan, undefined, false, after);
  for (const [index, element] of elements.entries()) {
    const match = after.footerLayout!.elements[index];
    if (!independentBlocks.some(block => block === element.block)) {
      assert.deepEqual(match, element);
      continue;
    }
    near(match.box.x, element.box.x + dx); near(match.box.y, element.box.y + dy);
    near(match.baseline!, element.baseline! + dy);
    const paint = texts(original.canvas).find(op => op.args[0] === element.text)!;
    const result = texts(preview.canvas).find(op => op.args[0] === element.text)!;
    near(result.args[1], paint.args[1] + dx * plan.geometry.width);
    near(result.args[2], paint.args[2] + dy * plan.geometry.height);
  }
  const top = Math.floor(plan.geometry.footer.y);
  const pixels = { width: plan.geometry.width, height: Math.ceil(plan.geometry.footer.height) } as ImageData;
  const decorations = await composeDesignedDecorations(input.width, input.height, moved, metadata, 2048, plan);
  const band = await paintDesignedFooter(input.width, input.height, moved, metadata, 2048, plan, new AbortController().signal, top, pixels);
  for (const canvas of [decorations.canvas, band.canvas]) {
    assert.deepEqual(texts(canvas), texts(preview.canvas));
    assert.deepEqual(context(canvas).ops.findLast(op => op.kind === 'drawImage'), context(preview.canvas).ops.findLast(op => op.kind === 'drawImage'));
  }
});

for (const [path, layout] of [['grouped', {}], ['template', { base: 'template' }]] as const) {
  test(`${path} restores legacy capture and moves each independently placed block`, async () => {
    environment();
    const input = photo(1201, 801);
    const plan = await planDesignedFrame(input.width, input.height, signature(layout), metadata, 2048);
    const render = async (override: FooterLayout = {}) => {
      const capture: FramePreviewCapture = { lines: [] };
      const result = await composeDesignedFrame(input, signature({ ...layout, ...override }), metadata, 2048, plan, undefined, false, capture);
      return { ...result, ...capture.footerLayout! };
    };
    const decorations = (canvas: HTMLCanvasElement) => context(canvas).ops.filter(op =>
      ['fillRect', 'drawImage', 'moveTo', 'lineTo', 'stroke'].includes(op.kind));
    const original = await render();
    const legacyPositions = { capture: { x: .35, y: .55 } };
    const restored = await render({ positions: legacyPositions });
    const captureBox = extent(original.elements.filter(element => independentBlocks.some(block => block === element.block)).map(element => element.box));
    const restoredBox = extent(restored.elements.filter(element => independentBlocks.some(block => block === element.block)).map(element => element.box));
    const { bounds } = restored;
    near(restoredBox.x, bounds.x + (bounds.width - captureBox.width) * legacyPositions.capture.x);
    near(restoredBox.y, bounds.y + (bounds.height - captureBox.height) * legacyPositions.capture.y);
    for (const before of original.elements) {
      const after = restored.elements.find(element => element.id === before.id)!;
      if (independentBlocks.some(block => block === before.block)) {
        near(after.box.x - before.box.x, restoredBox.x - captureBox.x);
        near(after.box.y - before.box.y, restoredBox.y - captureBox.y);
      } else assert.deepEqual(after, before);
    }

    for (const [before, positions] of [[original, {}], [restored, legacyPositions]] as const) {
      for (const block of independentBlocks) {
        const selected = before.elements.filter(element => element.block === block);
        const box = extent(selected.map(element => element.box));
        const drag = snapFooterBlock(bounds, box, [], { x: .05, y: -.02 }, { x: 0, y: 0 });
        const dx = drag.box.x - box.x, dy = drag.box.y - box.y;
        assert.ok(dx && dy);
        const moved = await render({ positions: { ...positions, [block]: drag.position } });
        assert.deepEqual(decorations(moved.canvas), decorations(before.canvas));
        for (const element of before.elements) {
          const after = moved.elements.find(item => item.id === element.id)!;
          if (element.block !== block) {
            assert.deepEqual(after, element);
            continue;
          }
          near(after.box.x - element.box.x, dx);
          near(after.box.y - element.box.y, dy);
          near(after.baseline! - element.baseline!, dy);
        }
        const originalText = texts(before.canvas);
        for (const [index, paint] of texts(moved.canvas).entries()) {
          const prior = originalText[index];
          if (selected.some(element => element.text === prior.args[0])) {
            assert.deepEqual({ ...paint, args: [paint.args[0]] }, { ...prior, args: [prior.args[0]] });
            near(paint.args[1] - prior.args[1], dx * plan.geometry.width);
            near(paint.args[2] - prior.args[2], dy * plan.geometry.height);
          } else assert.deepEqual(paint, prior);
        }
      }
    }

    const coordinated = { ...legacyPositions,
      camera: snapFooterBlock(bounds, extent(restored.elements.filter(element => element.block === 'camera').map(element => element.box)),
        [], { x: .05, y: -.02 }, { x: 0, y: 0 }).position,
      film: snapFooterBlock(bounds, extent(restored.elements.filter(element => element.block === 'film').map(element => element.box)),
        [], { x: .05, y: -.02 }, { x: 0, y: 0 }).position };
    const moved = await render({ positions: coordinated });
    const linked = await render({ positions: coordinated, cameraFilmLinked: true });
    assert.deepEqual(linked.elements, moved.elements);
    assert.deepEqual(context(linked.canvas).ops, context(moved.canvas).ops);
    for (const element of restored.elements) {
      if (element.block !== 'camera' && element.block !== 'film') continue;
      const after = moved.elements.find(item => item.id === element.id)!;
      near(after.box.x - element.box.x, .05);
      near(after.box.y - element.box.y, -.02);
    }
    const settings = signature({ ...layout, positions: coordinated, cameraFilmLinked: true });
    const top = Math.floor(plan.geometry.footer.y);
    const pixels = { width: plan.geometry.width, height: Math.ceil(plan.geometry.footer.height) } as ImageData;
    const output = await composeDesignedFrame(input, settings, metadata, 2048, plan);
    const band = await paintDesignedFooter(input.width, input.height, settings, metadata, 2048, plan, new AbortController().signal, top, pixels);
    assert.deepEqual(context(output.canvas).ops, context(linked.canvas).ops);
    assert.deepEqual(texts(band.canvas), texts(linked.canvas));
  });
}

test('compact template preserves joined text and gives wrapped roles a single selection box', async () => {
  environment();
  const input = photo(1201, 801);
  const settings = signature({ base: 'template' });
  settings.caption = '제주\n저녁빛';
  settings.frameDesign!.layout = 'compact';
  const capture: FramePreviewCapture = { lines: [] };
  const short = { ...metadata, camera: 'X-T50', lens: 'XF33' };
  const base = await composeDesignedFrame(input, settings, short, 2048, undefined, undefined, false, capture);
  const combined = texts(base.canvas).find(op => op.args[0] === 'X-T50 · XF33')!;
  assert.ok(combined);
  const elements = capture.footerLayout!.elements;
  const [caption] = elements.filter(element => element.id === 'caption');
  assert.equal(elements.filter(element => element.id === 'caption').length, 1);
  assert.equal(caption.text, '제주\n저녁빛');
  const [first, second] = texts(base.canvas).filter(op => ['제주', '저녁빛'].includes(op.args[0]));
  assert.ok(caption.box.y * base.canvas.height < first.args[2] && (caption.box.y + caption.box.height) * base.canvas.height > second.args[2]);
  for (const id of ['camera', 'lens']) assert.equal(elements.find(element => element.id === id)?.block, 'camera');
  for (const id of ['settings', 'dateTime']) assert.equal(elements.find(element => element.id === id)?.block, 'captureDetails');

  settings.frameDesign!.footerLayout = { base: 'template', styles: { lens: { font: 'mono' } } };
  const styled = await composeDesignedFrame(input, settings, short, 2048);
  const lens = texts(styled.canvas).find(op => op.args[0] === 'XF33')!;
  const cameraAndSeparator = texts(styled.canvas).find(op => op.args[0] === 'X-T50 · ')!;
  assert.ok(lens.font.includes('Consolas'));
  assert.equal(cameraAndSeparator.font, combined.font);
  assert.deepEqual(cameraAndSeparator.args.slice(1), combined.args.slice(1));
  assert.equal(lens.args[2], combined.args[2]);

  settings.frameDesign!.footerLayout.styles!.camera = { font: 'serif', size: 125 };
  const styledCapture: FramePreviewCapture = { lines: [] };
  const restyled = await composeDesignedFrame(input, settings, short, 2048, undefined, undefined, false, styledCapture);
  const camera = texts(restyled.canvas).find(op => op.args[0] === 'X-T50')!;
  assert.ok(camera.font.includes('Batang'));
  const { bounds, elements: parts } = styledCapture.footerLayout!;
  const group = extent(parts.filter(element => element.block === 'camera').map(element => element.box));
  const drag = snapFooterBlock(bounds, group, [], { x: .1, y: .02 }, { x: 0, y: 0 });
  assert.ok(drag.box.x > group.x && drag.box.y > group.y);
  settings.frameDesign!.footerLayout.positions = { camera: drag.position };
  const moved = await composeDesignedFrame(input, settings, short, 2048);
  for (const [index, paint] of texts(moved.canvas).entries()) {
    const before = texts(restyled.canvas)[index];
    if (!['X-T50', ' · ', 'XF33'].includes(paint.args[0])) {
      assert.deepEqual(paint, before);
      continue;
    }
    assert.equal(paint.args[0], before.args[0]);
    assert.equal(paint.font, before.font);
    near(paint.args[1] - before.args[1], (drag.box.x - group.x) * moved.canvas.width);
    near(paint.args[2] - before.args[2], (drag.box.y - group.y) * moved.canvas.height);
  }
});

test('a full-width frame verifies the source aspect before snapping its thumbnail to the raster edge', async () => {
  environment();
  const settings = edit({ frame: 'exif-bar' });
  const plan = await planDesignedFrame(2003, 3001, settings, undefined, 320);
  assert.notEqual(plan.geometry.drawRect.width / plan.geometry.drawRect.height, plan.sourceRatio);
  const result = await composeDesignedFrame(photo(2003, 3001), settings, undefined, 320, plan);
  const [imageDraw] = context(result.canvas).ops.filter(op => op.kind === 'drawImage');
  assert.equal(imageDraw.args[3], result.canvas.width);
});

test('split footer captures actual ink placement, baseline and contrast badge at fractional preview density', async () => {
  const { state } = environment(Promise.resolve(), canvas => {
    const measure = canvas.ctx.measureText.bind(canvas.ctx);
    canvas.ctx.measureText = text => ({ ...measure(text), actualBoundingBoxLeft: 2, actualBoundingBoxAscent: 6, actualBoundingBoxDescent: 3 });
  });
  state.pixel = 16;
  const capture: FramePreviewCapture = { lines: [] };
  const input = photo(1001, 733);
  const settings = edit({ caption: '제주', filmName: 'Portra 400', frameDesign: {
    logo: 'olympus', background: 'black', textColor: '#abcdef', author: '@lake', footerHeight: 18,
    fields: ['camera', 'film', 'lens', 'iso', 'date'],
    footerLayout: { styles: { camera: { font: 'serif', size: 150 }, lens: { font: 'mono', size: 75 } } },
  } });
  const { canvas } = await composeDesignedFrame(input, settings, metadata, 1601, undefined, 1519, false, capture);
  const { bounds, elements } = capture.footerLayout!;
  const ops = context(canvas).ops, density = ops.find(op => op.kind === 'scale')!.args[0];
  const ink = texts(canvas);
  const frameWidth = canvas.width / density, frameHeight = canvas.height / density;
  assert.deepEqual(elements.map(({ id, block }) => [id, block]), [
    ['camera', 'camera'], ['film', 'film'], ['lens', 'captureDetails'], ['settings', 'captureDetails'], ['dateTime', 'captureDetails'],
    ['caption', 'caption'], ['author', 'author'], ['logo', 'logo'],
  ]);
  assert.equal(ink[0].font, `600 ${1001 * .024 * 1.5 * .85}px Georgia, Batang, serif`);
  assert.equal(ink[2].font, `400 ${1001 * .024 * .75 * .8}px Consolas, "Courier New", monospace`);
  assert.equal(ink[0].fill, '#abcdef');
  assert.ok(state.fontLoads.some(font => font.includes('Batang')) && state.fontLoads.some(font => font.includes('Consolas')));
  assert.deepEqual(capture.lines.map(line => line.text), ink.map(op => op.args[0]));
  for (const [index, element] of elements.entries()) {
    const { box, baseline } = element;
    assert.ok(box.x >= bounds.x - 1e-8 && box.x + box.width <= bounds.x + bounds.width + 1e-8);
    assert.ok(box.y >= bounds.y - 1e-8 && box.y + box.height <= bounds.y + bounds.height + 1e-8);
    assert.ok(elements.slice(0, index).every(({ box: other }) => box.x + box.width <= other.x + 1e-8
      || other.x + other.width <= box.x + 1e-8 || box.y + box.height <= other.y + 1e-8 || other.y + other.height <= box.y + 1e-8));
    if (element.id === 'logo') {
      const badge = ops.find(op => op.kind === 'fillRect' && op.fill === '#ffffff')!;
      [box.x * frameWidth, box.y * frameHeight, box.width * frameWidth, box.height * frameHeight]
        .forEach((value, axis) => near(value, badge.args[axis]));
    } else {
      const paint = ink[index];
      assert.equal(element.text, paint.args[0]);
      near(box.x * frameWidth + 2, paint.args[1]);
      near(baseline! * frameHeight, paint.args[2]);
    }
  }
});

test('drag fractions round trip from capture across the full footer and both export paths paint the same positions', async () => {
  environment();
  const input = photo(1200, 800);
  const settings = edit({ caption: '서울', frameDesign: { logo: 'sigma', author: '@studio', fields: ['camera', 'lens'], footerLayout: {} },
    frameOutput: { mode: 'ratio', width: 4, height: 5 } });
  const plan = await planDesignedFrame(input.width, input.height, settings, metadata, 2048);
  const original: FramePreviewCapture = { lines: [] }, moved: FramePreviewCapture = { lines: [] };
  await composeDesignedFrame(input, settings, metadata, 2048, plan, undefined, false, original);
  const { bounds, elements } = original.footerLayout!;
  const moves = (['camera', 'captureDetails', 'caption', 'author', 'logo'] as const).map(block => {
    const parts = elements.filter(item => item.block === block);
    const box = extent(parts.map(item => item.box));
    const drag = snapFooterBlock(bounds, { ...box, baseline: parts[0].baseline }, [],
      { x: block === 'camera' || block === 'logo' ? 1 : -1, y: block === 'author' ? -1 : 1 }, { x: 0, y: 0 });
    return { block, drag, dx: drag.box.x - box.x, dy: drag.box.y - box.y };
  });
  const positions = Object.fromEntries(moves.map(({ block, drag }) => [block, drag.position]));
  const adjusted = edit({ ...settings, frameDesign: { ...settings.frameDesign, footerLayout: { positions } } });
  const { canvas } = await composeDesignedFrame(input, adjusted, metadata, 2048, plan, undefined, false, moved);
  assert.deepEqual(moved.footerLayout!.bounds, bounds);
  for (const before of elements) {
    const after = moved.footerLayout!.elements.find(item => item.id === before.id)!;
    const { dx, dy } = moves.find(item => item.block === before.block)!;
    near(after.box.x, before.box.x + dx); near(after.box.y, before.box.y + dy);
    assert.equal(after.box.width, before.box.width); assert.equal(after.box.height, before.box.height);
    if (before.baseline !== undefined) near(after.baseline!, before.baseline + dy);
  }
  const top = Math.floor(plan.geometry.footer.y), height = Math.ceil(plan.geometry.footer.height);
  const pixels = { width: plan.geometry.width, height } as ImageData;
  const transparent = await composeDesignedDecorations(input.width, input.height, adjusted, metadata, 2048, plan);
  const band = await paintDesignedFooter(input.width, input.height, adjusted, metadata, 2048, plan, new AbortController().signal, top, pixels);
  for (const output of [transparent.canvas, band.canvas]) {
    assert.deepEqual(texts(output), texts(canvas));
    assert.deepEqual(context(output).ops.find(op => op.kind === 'drawImage')?.args, context(canvas).ops.findLast(op => op.kind === 'drawImage')?.args);
  }
  assert.deepEqual(context(band.canvas).ops.find(op => op.kind === 'translate')?.args, [0, -top]);
  assert.deepEqual(context(band.canvas).ops.find(op => op.kind === 'putImageData')?.args, [pixels, 0, 0]);
});

test('legacy signature modes capture the painted weight, an overridden font and the inherited font key', async () => {
  environment();
  for (const layout of [undefined, { base: 'template' }, {}] as const) {
    const settings = signature(layout && { ...layout, styles: { lens: { font: 'serif', weight: 700 } } });
    settings.captionFont = 'mono';
    const capture: FramePreviewCapture = { lines: [] };
    await composeDesignedFrame(photo(1200, 800), settings, metadata, Infinity, undefined, undefined, false, capture);
    const style = (id: string) => capture.footerLayout!.elements.find(element => element.id === id)?.textStyle;
    assert.deepEqual(style('caption'), { font: 'mono', weight: 600 });
    assert.deepEqual(style('lens'), layout ? { font: 'serif', weight: 700 } : { font: 'mono', weight: 400 });
    assert.equal(style('logo'), undefined);
  }
});

test('legacy template and independent footers preload and paint bold-only styles in all render paths', async () => {
  for (const base of ['template', undefined] as const) {
    for (const manual of [false, true]) {
      const measurements: { text: string; font: string; loaded: boolean }[] = [];
      const { state } = environment(Promise.resolve(), canvas => {
        const measure = canvas.ctx.measureText.bind(canvas.ctx);
        canvas.ctx.measureText = text => {
          const font = canvas.ctx.font;
          const bold = font.startsWith('700 ');
          const loaded = state.fontLoads.some(value => value.startsWith('700 ') && value.endsWith('system-ui, sans-serif'));
          measurements.push({ text, font, loaded });
          return { width: measure(text).width * (bold ? 1.4 : 1) };
        };
      });
      const input = photo(1200, 800), data = { ...metadata, camera: 'CAM', lens: 'LENS' };
      const layout: FooterLayout = { ...(base && { base }), styles: { lens: { weight: 700 }, caption: { weight: 400 } },
        positions: { caption: { x: .25, y: .75 }, logo: { x: .75, y: .25 } } };
      const settings = signature(layout);
      settings.frameDesign!.layout = 'compact';
      if (manual) settings.frameDesign!.footerHeights = { 'split-signature': 0 };
      const plan = await planDesignedFrame(input.width, input.height, settings, data, Infinity);
      if (manual) assert.ok(measurements.some(({ font, text, loaded }) => text === 'LENS' && font.startsWith('700 ') && loaded));
      const capture: FramePreviewCapture = { lines: [] };
      const { canvas } = await composeDesignedFrame(input, settings, data, Infinity, plan, 1639, false, capture);
      const painted = texts(canvas);
      const getPaint = (text: string) => painted.find(op => op.args[0] === text)!;
      const getItem = (id: string) => capture.footerLayout!.elements.find(item => item.id === id)!;
      const label = `${base ?? 'independent'}, manual=${manual}`;
      assert.match(getPaint('LENS').font, /^700 .*system-ui, sans-serif$/, label);
      assert.match(getPaint('제주').font, /^400 /, label);
      assert.match(getPaint('Portra 400').font, /^400 /, label);
      assert.match(getPaint(base === 'template' && !manual ? 'CAM · ' : 'CAM').font, /^600 /, label);
      assert.ok(measurements.some(({ font, text, loaded }) => text === 'LENS' && font.startsWith('700 ') && loaded), label);
      assert.equal(getItem('lens').sizeFitted, base === 'template' && !manual ? true : undefined, label);
      assert.equal(getItem('caption').sizeFitted, undefined, label);
      assert.equal(getItem('logo').sizeFitted, undefined, label);
      assert.equal(capture.logo, brandCatalog.find(brand => brand.id === 'olympus')!.label, label);
      const density = context(canvas).ops.find(op => op.kind === 'scale')!.args[0];
      for (const [id, text] of [['lens', 'LENS'], ['caption', '제주']]) {
        near(getItem(id).baseline! * canvas.height / density, getPaint(text).args[2]);
      }
      const { geometry } = plan;
      const band = await paintDesignedFooter(input.width, input.height, settings, data, Infinity, plan, new AbortController().signal,
        geometry.footer.y, { width: geometry.width, height: geometry.footer.height } as ImageData);
      const transparent = await composeDesignedDecorations(input.width, input.height, settings, data, Infinity, plan);
      for (const output of [band, transparent]) {
        assert.deepEqual(texts(output.canvas), painted, label);
        assert.deepEqual(context(output.canvas).ops.filter(op => op.kind === 'drawImage'),
          context(canvas).ops.filter(op => op.kind === 'drawImage').slice(1), label);
      }
      assert.deepEqual(context(band.canvas).ops.find(op => op.kind === 'translate')?.args, [0, -geometry.footer.y], label);
    }
  }
});

test('an independent footer reports only the text it shrinks below its per-role target', async () => {
  environment();
  const settings = signature({ styles: { caption: { size: 175, weight: 700 } } });
  settings.caption = 'W'.repeat(49);
  const input = photo(1200, 800), capture: FramePreviewCapture = { lines: [] };
  const { canvas } = await composeDesignedFrame(input, settings, metadata, Infinity, undefined, undefined, false, capture);
  const caption = texts(canvas).find(op => op.args[0] === settings.caption)!;
  assert.match(caption.font, /^700 /);
  assert.ok(Number(/([\d.]+)px/.exec(caption.font)![1]) < input.width * .024 * 1.75 * 1.08);
  const fitted = capture.footerLayout!.elements.filter(item => item.sizeFitted).map(item => item.id);
  assert.deepEqual(fitted, ['caption']);
});

test('solver preview, 8-bit composition and 16-bit decoration bands use the same bold geometry', async () => {
  environment();
  const input = photo(1200, 800), settings = edit({
    caption: 'W'.repeat(40), captionSize: 75,
    frameDesign: {
      layoutRevision: 1, fields: ['film'], logo: 'none', footerHeights: { 'split-signature': 28 },
      filmCode: { stock_code: '5219', frame_number: '07', user_override_visible: true },
      slotStyles: { caption: { size: 175, weight: 700 }, filmCode: { weight: 700 } },
      slotPositions: { caption: { x: .95, y: .65 } },
    },
    filmName: 'Film',
  });
  const plan = await planDesignedFrame(input.width, input.height, settings, undefined, Infinity);
  const { geometry, solver } = plan;
  assert.ok(solver);
  const capture: FramePreviewCapture = { lines: [] };
  const preview = await composeDesignedFrame(input, settings, undefined, Infinity, plan, 1789, false, capture);
  const full = await composeDesignedFrame(input, settings, undefined, Infinity, plan);
  const transparent = await composeDesignedDecorations(input.width, input.height, settings, undefined, Infinity, plan);
  const band = await paintDesignedFooter(input.width, input.height, settings, undefined, Infinity, plan, new AbortController().signal,
    geometry.footer.y, { width: geometry.width, height: geometry.footer.height } as ImageData);
  assert.deepEqual(capture.footerLayout!.elements.filter(item => item.sizeFitted).map(item => item.id), ['caption']);
  const placements = solver.layout.text;
  const painted = texts(full.canvas);
  assert.deepEqual(painted.map(op => [op.args[0], Number(op.font.split(' ')[0])]),
    placements.map(line => [line.text, line.role === 'filmName' ? 400 : 700]));
  for (const output of [preview, transparent, band]) assert.deepEqual(texts(output.canvas), painted);
  const transforms = (canvas: HTMLCanvasElement) => context(canvas).ops.filter(op => op.kind === 'translate' || op.kind === 'scale');
  const expected = transforms(full.canvas);
  assert.ok(expected.length === placements.length * 2);
  assert.deepEqual(transforms(preview.canvas).slice(1), expected);
  assert.deepEqual(transforms(transparent.canvas), expected);
  assert.deepEqual(transforms(band.canvas).slice(1), expected);
  for (const [index, line] of placements.entries()) {
    const [position, scale] = expected.slice(index * 2, index * 2 + 2);
    const item = capture.footerLayout!.elements.find(item => item.text === line.text)!;
    near(position.args[1], item.baseline! * geometry.height);
    near(scale.args[0] * 128, line.fontSize * solver.projection.scale);
  }
});

test('split footer reports shrink and recoverable height, and carried layouts are inactive for other frames', async () => {
  environment();
  const input = photo(1280, 800), capture: FramePreviewCapture = { lines: [] };
  const settings = edit({ caption: '여행', filmName: 'Portra 400', frameDesign: { logo: 'none', footerLayout: {}, footerHeight: 6,
    fields: ['camera', 'film', 'lens', 'iso', 'date'] } });
  await assert.rejects(composeDesignedFrame(input, settings, metadata, 2048, undefined, undefined, false, capture),
    (error: unknown) => error instanceof TextOverflow && error.dimension === 'height' && error.footerOverflow === true);
  const taller = edit({ ...settings, frameDesign: { ...settings.frameDesign, footerHeight: 8 } });
  const recovered = await composeDesignedFrame(input, taller, metadata, 2048);
  assert.equal(texts(recovered.canvas).length, 6);
  assert.ok(recovered.warnings.some(warning => warning.includes('글자 크기를 자동으로 줄였습니다')));
  const wide = edit({ ...settings, caption: 'Wide title '.repeat(3).trim(), frameDesign: { ...settings.frameDesign, author: '@lake',
    footerHeight: 24, footerLayout: { styles: { caption: { font: 'mono', size: 175 } } } } });
  const adapted = await composeDesignedFrame(input, wide, metadata, 2048);
  assert.ok(adapted.warnings.some(warning => warning.includes('글자 크기를 자동으로 줄였습니다')));
  near(Number(/([\d.]+)px/.exec(texts(adapted.canvas).at(-1)!.font)![1]), input.width * .024 * .9);
  await assert.rejects(composeDesignedFrame(input, { ...wide, caption: '폭'.repeat(500) }, metadata, 2048),
    (error: unknown) => error instanceof TextOverflow && error.dimension === 'width' && error.footerOverflow === undefined);
  for (const frame of legacyDesignedFrames.filter(frame => frame !== 'split-signature')) {
    const base = edit({ frame, caption: '여행', frameDesign: { logo: 'none', fields: [] } });
    const legacyCapture: FramePreviewCapture = { lines: [] };
    const legacy = await composeDesignedFrame(input, base, metadata, 2048, undefined, undefined, false, legacyCapture);
    const inactive: FramePreviewCapture = { lines: [] };
    const carried = edit({ ...base, frameDesign: { ...base.frameDesign, footerLayout: { styles: { caption: { font: 'mono', size: 175 } } } } });
    const withCarry = await composeDesignedFrame(input, carried, metadata, 2048, undefined, undefined, false, inactive);
    assert.deepEqual(inactive, legacyCapture, frame);
    assert.deepEqual(context(withCarry.canvas).ops, context(legacy.canvas).ops, frame);
  }
});

test('all seven frames allocate an independent Canvas, clip the photo and retain exact drawRect', async () => {
  environment();
  const input = photo(1200, 800);
  for (const frame of legacyDesignedFrames) {
    const settings = edit({ frame, caption: '오후', frameDesign: { logo: 'none', fields: [], fit: 'cover', positionX: 1 } });
    const before = structuredClone(settings);
    const g = designedGeometry(input.width, input.height, settings, 1000);
    const { canvas } = await composeDesignedFrame(input, settings, metadata, 1000);
    assert.notEqual(canvas, input);
    assert.equal(canvas.width, g.width); assert.equal(canvas.height, g.height);
    const ops = context(canvas).ops;
    assert.deepEqual(ops.find(op => op.kind === 'rect')!.args, [g.photoWindow.x, g.photoWindow.y, g.photoWindow.width, g.photoWindow.height]);
    assert.deepEqual(ops.find(op => op.kind === 'drawImage')!.args, [input, g.drawRect.x, g.drawRect.y, g.drawRect.width, g.drawRect.height]);
    assert.ok(ops.findIndex(op => op.kind === 'clip') < ops.findIndex(op => op.kind === 'drawImage'));
    assert.equal(context(canvas).stack.length, 0);
    assert.deepEqual(settings, before);
  }
});

test('a supplied full-source plan is retained with a pre-downsampled photo', async () => {
  environment();
  const settings = edit({ frame: 'instax-square', frameDesign: { fit: 'cover', positionX: 1, logo: 'none' } });
  const g = designedGeometry(4000, 2000, settings, 1000);
  const input = photo(Math.ceil(g.drawRect.width), Math.ceil(g.drawRect.height));
  const plan = { geometry: g };
  const { canvas } = await composeDesignedFrame(input, settings, undefined, 1000, plan);
  assert.equal(canvas.width, g.width); assert.equal(canvas.height, g.height);
  assert.deepEqual(context(canvas).ops.find(op => op.kind === 'drawImage')!.args, [input, g.drawRect.x, g.drawRect.y, g.drawRect.width, g.drawRect.height]);
  await assert.rejects(composeDesignedFrame(input, settings, undefined, 999, plan), /긴 변/);
  await assert.rejects(composeDesignedFrame(input, settings, undefined, Infinity, { geometry: { ...g, width: 16385 } }), /16384/);
  await assert.rejects(composeDesignedFrame(photo(100, 100), settings, undefined, 1000, plan), /해상도/);
  await assert.rejects(composeDesignedFrame(photo(4000, 4000), settings, undefined, 1000, plan), /사진 비율/);
});

test('preview rerasterizes caption and logo at display density without changing the photo plan or export', async () => {
  const env = environment();
  const settings = edit({ caption: '선명한 문구', frameDesign: { logo: 'sony', fields: [] } });
  const input = photo(1000, 800), plan = await planDesignedFrame(input.width, input.height, settings, undefined, 1280);
  const original = await composeDesignedFrame(input, settings, undefined, 1280, plan);
  const exportMask = env.canvases.at(-1)!.ctx.ops.find(op => op.kind === 'drawImage')!;
  const preview = await composeDesignedFrame(input, settings, undefined, 1280, plan, plan.geometry.width * 2);
  const ops = context(preview.canvas).ops;
  const previewMask = env.canvases.at(-1)!.ctx.ops.find(op => op.kind === 'drawImage')!;
  assert.equal(preview.canvas.width, original.canvas.width * 2);
  assert.equal(preview.canvas.height, original.canvas.height * 2);
  assert.deepEqual(ops.find(op => op.kind === 'scale')?.args, [2, 2]);
  assert.ok(ops.findIndex(op => op.kind === 'scale') < ops.findIndex(op => op.kind === 'fillText'));
  assert.deepEqual(texts(preview.canvas), texts(original.canvas));
  assert.deepEqual(ops.find(op => op.kind === 'drawImage')?.args, context(original.canvas).ops.find(op => op.kind === 'drawImage')?.args);
  assert.ok(previewMask.args[3] > exportMask.args[3] && previewMask.args[4] > exportMask.args[4]);
});

test('CPU raster is scoped to the requested preview while export keeps its default context', async () => {
  environment();
  const settings = edit({ frame: 'exif-bar', caption: '한글 EXIF' });
  const input = photo(1000, 800);
  const preview = await composeDesignedFrame(input, settings, undefined, 1280, undefined, undefined, false, undefined, true);
  const output = await composeDesignedFrame(input, settings, undefined, 1280);
  assert.deepEqual((preview.canvas as unknown as Canvas).contextOptions, { willReadFrequently: true });
  assert.equal((output.canvas as unknown as Canvas).contextOptions, undefined);
  assert.deepEqual(texts(preview.canvas), texts(output.canvas));
});

test('reference split uses settings/date on left and a right-anchored actual logo/divider/camera/lens group', async () => {
  const env = environment();
  const settings = edit({ frameDesign: { logo: 'fujifilm', focalLength: 'equivalent' } });
  const capture: { lines: { text: string; align: string }[]; logo?: string } = { lines: [] };
  const { canvas, warnings } = await composeDesignedFrame(photo(), settings, metadata, Infinity, undefined, undefined, false, capture);
  const ops = context(canvas).ops, text = texts(canvas);
  assert.deepEqual(text.map(op => op.args[0]), ['ISO125 50mm F16 1/100s', '2024/09/07 14:39:51', 'FUJIFILM X-T50', 'XF33mmF1.4 R LM WR']);
  assert.ok(text[0].font.startsWith('600 ')); assert.ok(text[2].font.startsWith('600 ')); assert.ok(text[3].font.startsWith('400 '));
  assert.equal(text[2].align, 'right'); assert.equal(text[3].align, 'right');
  assert.equal(text[2].args[1], text[3].args[1]);
  assert.ok(Math.abs(text[2].args[1] - canvas.width * .97) < 1e-7);
  const mark = ops.filter(op => op.kind === 'drawImage')[1];
  const brand = brandCatalog.find(brand => brand.id === 'fujifilm')!;
  assert.deepEqual(capture.lines, text.map(op => ({ text: op.args[0], align: op.align })));
  assert.equal(capture.logo, brand.label);
  assert.ok(Math.abs(mark.args[3] / mark.args[4] - brand.width / brand.height) < 1e-7);
  assert.ok(mark.args[1] > canvas.width / 3 && mark.args[1] + mark.args[3] < text[2].args[1]);
  assert.equal(ops.filter(op => op.kind === 'stroke').length, 1);
  const g = designedGeometry(2530, 3797, settings, Infinity);
  assert.ok(mark.args[3] <= g.footer.width * .94 * .18 + 1e-7);
  const dividerStart = ops.find(op => op.kind === 'moveTo')!.args[1];
  const dividerEnd = ops.find(op => op.kind === 'lineTo')!.args[1];
  assert.ok(Math.abs(dividerEnd - dividerStart - g.footer.height * .48) < 1e-7);
  assert.ok(Math.abs((dividerStart + dividerEnd) / 2 - g.footer.y - g.footer.height / 2) < 1e-7);
  assert.equal(warnings.length, 0);
  await composeDesignedFrame(photo(), settings, metadata, Infinity);
  assert.equal(env.images.length, 1, 'successful decoded logo is cached');
  assert.equal(env.state.decoded, 1);
});

test('font readiness gates painting, and font/size/alignment, swapSides and separator are honored', async () => {
  let release!: () => void;
  const env = environment(new Promise<void>(resolve => { release = resolve; }));
  const pending = composeDesignedFrame(photo(), edit({ caption: '빛', captionFont: 'mono', captionSize: 150, captionAlign: 'right', frameDesign: { logo: 'none', swapSides: true, separator: false, fields: ['iso'], author: '작가' } }), metadata, Infinity);
  await Promise.resolve(); assert.equal(env.canvases.length, 0);
  release();
  const { canvas } = await pending;
  const text = texts(canvas);
  assert.ok(text.every(op => op.font.includes('Consolas')));
  assert.equal(text.find(op => op.args[0] === '빛')!.align, 'right');
  assert.ok(text.find(op => op.args[0] === 'ISO125')!.args[1] > canvas.width / 2);
  assert.equal(context(canvas).ops.filter(op => op.kind === 'stroke').length, 0);
  assert.equal(env.state.fontLoads.length, 2);
});

test('split text has the same default size for landscape and portrait photos of equal width', async () => {
  environment();
  const settings = edit({ frameDesign: { logo: 'fujifilm', focalLength: 'equivalent' } });
  const landscape = await composeDesignedFrame(photo(1280, 575), settings, metadata, Infinity);
  const portrait = await composeDesignedFrame(photo(1280, 1920), settings, metadata, Infinity);
  assert.deepEqual(landscape.warnings, []);
  assert.deepEqual(portrait.warnings, []);
  const horizontalText = texts(landscape.canvas), verticalText = texts(portrait.canvas);
  assert.deepEqual(horizontalText.map(op => op.args[0]), verticalText.map(op => op.args[0]));
  assert.deepEqual(horizontalText.map(op => op.font), verticalText.map(op => op.font));
  assert.ok(Math.abs(Number(/([\d.]+)px/.exec(horizontalText[0].font)![1]) - 1280 * .024) < 1e-7);
});

test('compact EXIF is one info line, split compact differs, and gallery centers title and author', async () => {
  environment();
  const exif = await composeDesignedFrame(photo(), edit({ frame: 'exif-bar', frameDesign: { logo: 'none', fields: ['iso', 'date'] } }), metadata, Infinity);
  assert.equal(texts(exif.canvas).length, 1);
  const compact = await composeDesignedFrame(photo(), edit({ frameDesign: { logo: 'none', layout: 'compact', fields: ['iso', 'date', 'camera', 'lens'] } }), metadata, Infinity);
  assert.equal(texts(compact.canvas).length, 2);
  const gallery = await composeDesignedFrame(photo(), edit({ frame: 'gallery', caption: '작품명', frameDesign: { logo: 'none', fields: [], author: '작가명' } }), metadata, Infinity);
  assert.deepEqual(texts(gallery.canvas).map(op => op.args[0]), ['작품명', '작가명']);
  assert.ok(texts(gallery.canvas).every(op => op.align === 'center'));
  const instant = await composeDesignedFrame(photo(), edit({ frame: 'instax-mini', caption: '기록' }), metadata, Infinity);
  assert.deepEqual(texts(instant.canvas).map(op => op.args[0]), ['기록']);
});

test('missing EXIF remains blank, metadata warnings stay nonfatal, and unreadable overflow rejects export', async () => {
  environment();
  const blank = await composeDesignedFrame(photo(), edit(), undefined, Infinity);
  assert.equal(texts(blank.canvas).length, 0);
  const { canvas, warnings } = await composeDesignedFrame(photo(), edit(), { status: 'present', settings: 'ISO125 33mm F16 1/100s' }, Infinity);
  assert.ok(warnings.some(value => value.includes('보관된 한 줄')));
  assert.ok(texts(canvas).some(op => op.args[0].includes('ISO125')));
  await assert.rejects(composeDesignedFrame(photo(), edit({ caption: '긴 한글 작품명 '.repeat(60), frameDesign: { logo: 'none', footerHeight: 6 } }), metadata, Infinity), /최소 크기로도/);
});

test('all seven defaults fit the reference metadata, with a single shrink-first EXIF info row', async () => {
  environment();
  for (const [width, height] of [[2530, 3797], [1280, 575], [1280, 1920]]) for (const frame of legacyDesignedFrames) {
    const settings = { frame, frameWidth: 6, caption: '' };
    const { canvas, warnings } = await composeDesignedFrame(photo(width, height), settings, metadata, 4096);
    assert.deepEqual(warnings, [], `${frame}: ${width}x${height}`);
    if (frame === 'exif-bar') assert.equal(texts(canvas).length, 1);
  }
  const huge = { ...metadata, lens: '긴렌즈명'.repeat(100) };
  await assert.rejects(composeDesignedFrame(photo(), edit({ frame: 'exif-bar' }), huge, Infinity), /최소 크기로도/);
});

test('all seven frames paint the selected film and direct value, with identical operations for unselected or blank film', async () => {
  environment();
  const input = photo(1280, 960);
  for (const frame of legacyDesignedFrames) {
    const settings = edit({ frame, frameDesign: { logo: 'none', fields: ['iso'], metadataOverrides: { iso: 800 } } });
    const selected = edit({ ...settings, filmName: 'Portra 400', frameDesign: { ...settings.frameDesign, fields: ['iso', 'film'] } });
    const before = await composeDesignedFrame(input, settings, metadata, Infinity);
    const shown = await composeDesignedFrame(input, selected, metadata, Infinity);
    assert.deepEqual(texts(shown.canvas).map(op => op.args[0]), ['ISO800', 'Portra 400'], frame);
    for (const unchanged of [{ ...selected, filmName: ' ' }, { ...settings, filmName: 'Portra 400' }]) {
      const result = await composeDesignedFrame(input, unchanged, metadata, Infinity);
      assert.deepEqual(context(result.canvas).ops, context(before.canvas).ops, frame);
      assert.deepEqual(result.warnings, before.warnings, frame);
    }
  }
});

test('automatic logo still follows original EXIF make/model after a camera label override', async () => {
  environment();
  const options = edit({ frameDesign: { logo: 'auto', fields: ['camera'], metadataOverrides: { camera: 'Nikon Z8' } } });
  const automatic = await composeDesignedFrame(photo(), options, metadata, Infinity);
  const mark = context(automatic.canvas).ops.filter(op => op.kind === 'drawImage')[1];
  const originalBrand = brandCatalog.find(brand => brand.id === 'fujifilm')!;
  assert.ok(Math.abs(mark.args[3] / mark.args[4] - originalBrand.width / originalBrand.height) < 1e-7);
  assert.deepEqual(texts(automatic.canvas).map(op => op.args[0]), ['Nikon Z8']);
  const noExif = await composeDesignedFrame(photo(), options, undefined, Infinity);
  assert.equal(context(noExif.canvas).ops.filter(op => op.kind === 'drawImage').length, 1);
});

test('a successful legacy EXIF shrink keeps the original one-line font, position and paint order', async () => {
  environment();
  const input = photo(1280, 960);
  const settings = edit({ frame: 'exif-bar', frameDesign: { logo: 'none', fields: ['lens'] } });
  const lens = 'M'.repeat(100); // At these mock metrics, the full size overflows and 94% fits.
  const g = designedGeometry(input.width, input.height, settings, Infinity);
  const { canvas, warnings } = await composeDesignedFrame(input, settings, { status: 'present', lens }, Infinity);
  assert.deepEqual(warnings, []);
  const ops = context(canvas).ops.filter(op => ['fillRect', 'drawImage', 'fillText'].includes(op.kind));
  assert.deepEqual(ops.map(op => op.kind), ['fillRect', 'drawImage', 'fillText']);
  const text = ops[2];
  assert.equal(text.font, `400 ${g.photoWindow.width * .024 * 100 / 100 * .94 * .8}px system-ui, sans-serif`);
  assert.equal(text.align, 'left');
  assert.deepEqual(text.args.slice(0, 2), [lens, g.width * .03]);
  assert.ok(Math.abs(text.args[2] - (g.footer.y + g.footer.height / 2)) < 1e-7);
});

test('default 8% EXIF footer recovers the 175% Hangul caption and ISO without changing the photo plan', async () => {
  const env = environment();
  const input = photo(1280, 960);
  const settings = edit({ frame: 'exif-bar', caption: '빛', captionSize: 175, frameDesign: { logo: 'none', fields: ['iso'] } });
  const source: DesignMetadata = { status: 'present', details: { iso: 100 } };
  const before = structuredClone({ settings, source });
  for (const edge of [1280, Infinity]) {
    const g = designedGeometry(input.width, input.height, settings, edge);
    const { canvas, warnings } = await composeDesignedFrame(input, settings, source, edge, { geometry: g });
    assert.deepEqual(warnings, ['프레임에 문구를 모두 담기 위해 글자 크기를 자동으로 줄였습니다.']);
    const text = texts(canvas);
    assert.deepEqual(text.map(op => op.args[0]), ['빛', 'ISO100']);
    const fontSize = Number(/([\d.]+)px/.exec(text[0].font)![1]) / 1.08;
    assert.ok(fontSize >= g.photoWindow.width * .024 * .75 - 1e-7 && fontSize < g.photoWindow.width * .024 * 1.75 * .72);
    assert.deepEqual(context(canvas).ops.find(op => op.kind === 'drawImage')!.args, [input, g.drawRect.x, g.drawRect.y, g.drawRect.width, g.drawRect.height]);
    assert.deepEqual([canvas.width, canvas.height], [g.width, g.height]);
    assert.equal(context(canvas).stack.length, 0);
  }
  assert.equal(env.canvases.length, 2, 'fallback does not allocate additional canvases');
  assert.deepEqual({ settings, source }, before);
});

test('EXIF fallback keeps long lens names, separators, and decomposed Hangul intact', async () => {
  environment();
  const longLens = 'Wide Super Telephoto 150-600mm F5-6.3 DG OS HSM Contemporary with 1.4x Teleconverter and Adapter '.repeat(2).trim();
  assert.equal(longLens.length, 193);
  const input = photo(1280, 960);
  const settings = edit({ frame: 'exif-bar', captionSize: 75, frameDesign: { logo: 'none', fields: ['iso', 'lens'] } });
  const result = await composeDesignedFrame(input, settings, { status: 'present', lens: longLens, details: { iso: 100 } }, Infinity);
  const lines = texts(result.canvas).map(op => op.args[0] as string);
  assert.ok(lines.length > 1);
  assert.equal(lines.join(' '), `ISO100 · ${longLens}`);
  assert.deepEqual(result.warnings, ['하단 EXIF 정보가 한 줄에 들어가지 않아 여러 줄로 표시했습니다.']);
  assert.ok(texts(result.canvas).every(op => op.font === `400 ${1280 * .024 * 75 / 100 * .8}px system-ui, sans-serif`));
  const enlarged = await composeDesignedFrame(input, { ...settings, captionSize: 175 },
    { status: 'present', lens: longLens, details: { iso: 100 } }, Infinity);
  assert.equal(texts(enlarged.canvas).map(op => op.args[0]).join(' '), `ISO100 · ${longLens}`);
  assert.deepEqual(enlarged.warnings, [...result.warnings, '프레임에 문구를 모두 담기 위해 글자 크기를 자동으로 줄였습니다.']);

  const lens = '가'.repeat(96) + '빛';
  const korean = await composeDesignedFrame(input, { ...settings, frameDesign: { ...settings.frameDesign, footerHeight: 12 } },
    { status: 'present', lens, details: { iso: 100 } }, Infinity);
  const koreanLines = texts(korean.canvas).map(op => op.args[0] as string);
  assert.ok(koreanLines.length > 1);
  assert.equal(koreanLines.join('').replaceAll(' ', ''), `ISO100·${lens}`);
  assert.ok(koreanLines.every(line => !line.startsWith('ᅡ') && !line.endsWith('ᄀ')));
});

test('a wrapped EXIF camera retains internal separators, repeated words and one selection box', async () => {
  environment();
  const camera = ('Model · ' + 'Twin '.repeat(17)).repeat(2).trim();
  const data = { status: 'present' as const, camera, lens: 'Twin', details: { iso: 100 } };
  const settings = edit({ frame: 'exif-bar', captionSize: 75, frameDesign: { logo: 'none', author: 'Twin',
    footerHeight: 24, fields: ['iso', 'camera', 'lens'] } });
  const render = async (value: DesignFrameSettings) => {
    const capture: FramePreviewCapture = { lines: [] };
    const { canvas } = await composeDesignedFrame(photo(1280, 960), value, data, Infinity, undefined, undefined, false, capture);
    return { ops: texts(canvas), handles: capture.footerLayout!.elements };
  };
  const original = await render(settings);
  assert.ok(original.ops.length > 1);
  const moved = await render({ ...settings, frameDesign: { ...settings.frameDesign, decorationPositions: { camera: { x: 0, y: 1 } } } });
  assert.deepEqual(moved.handles.map(({ id, text }) => [id, text]), [['camera', camera], ['author', 'Twin']]);
  assert.deepEqual(moved.handles[1], original.handles[1]);
  const lines = moved.ops.map(op => op.args[0]);
  assert.equal(lines[0], 'ISO100');
  assert.equal(lines.at(-1), 'Twin · Twin');
  assert.equal(lines.slice(1, -1).join(' '), camera);
});

test('irrecoverable width and height offer different controls and release the output canvas', async () => {
  const env = environment(Promise.resolve(), (canvas, index) => {
    if (index === 0) {
      // Model one grapheme wider than the entire text area, even at minimum size.
      const measure = canvas.ctx.measureText.bind(canvas.ctx);
      canvas.ctx.measureText = text => text.includes('폭') ? { width: 2000 } : measure(text);
    }
  });
  const input = photo(1280, 960);
  const settings = edit({ frame: 'exif-bar', captionSize: 75, frameDesign: { logo: 'none', fields: ['lens'] } });
  await assert.rejects(composeDesignedFrame(input, settings, { status: 'present', lens: '폭' }, Infinity, undefined, undefined, false, { lines: [] }),
    (error: unknown) => error instanceof TextOverflow && error.dimension === 'width' && error.footerOverflow === undefined
      && error.message === '프레임의 글 영역이 너무 좁아 최소 크기로도 문구를 담을 수 없습니다. 문구를 짧게 하거나 표시 항목을 줄여 주세요.');
  const lens = '긴렌즈이름'.repeat(38);
  const crowded: DesignMetadata = { ...metadata, lens, camera: '긴카메라모델명'.repeat(12) };
  await assert.rejects(composeDesignedFrame(input, { ...settings, caption: '빛'.repeat(40), frameDesign: { ...settings.frameDesign, footerHeight: 6 } }, crowded, Infinity),
    /높이가 부족해.*하단 띠 높이를 늘려/);
  await assert.rejects(composeDesignedFrame(input, { ...settings, frame: 'instax-wide', caption: '빛'.repeat(40), captionSize: 175,
    frameDesign: { logo: 'fujifilm', author: '작가'.repeat(30), fields: ['lens', 'camera', 'iso', 'date'] } }, crowded, Infinity,
    undefined, undefined, false, { lines: [] }),
    (error: unknown) => error instanceof TextOverflow && error.dimension === 'height' && error.footerOverflow === undefined
      && error.message.includes('높이가 부족해') && error.message.includes('글자 크기를 낮추면') && !/하단.*높이/.test(error.message));
  for (const canvas of env.canvases) assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  assert.deepEqual([input.width, input.height], [1280, 960]);
});

test('only height failures that fit at a higher footer setting offer footer recovery', async () => {
  environment();
  const input = photo(1280, 960);
  const settings = edit({ caption: '중앙 정렬 제목', captionAlign: 'center' });
  const source: DesignMetadata = { status: 'present', camera: 'Canon EOS R5', lens: 'RF 24-105mm F4' };
  const compose = (settings: DesignFrameSettings) => composeDesignedFrame(input, settings, source, 1280,
    undefined, undefined, false, { lines: [] });
  const baseline = await compose(settings);
  assert.deepEqual(texts(baseline.canvas).map(op => [op.args[0], op.align]), [
    ['Canon EOS R5', 'right'], ['RF 24-105mm F4', 'right'], ['중앙 정렬 제목', 'center'],
  ]);

  const withAuthor = { ...settings, frameDesign: { ...settings.frameDesign, author: '작가' } };
  await assert.rejects(compose(withAuthor), (error: unknown) => error instanceof TextOverflow
    && error.dimension === 'height' && error.footerOverflow === true && /높이가 부족해.*하단 띠 높이를 늘려/.test(error.message));
  const taller = { ...withAuthor, frameDesign: { ...withAuthor.frameDesign, footerHeight: 24 } };
  const recovered = await compose(taller);
  assert.deepEqual(texts(recovered.canvas).map(op => [op.args[0], op.align]), [
    ['Canon EOS R5', 'right'], ['RF 24-105mm F4', 'right'], ['중앙 정렬 제목', 'center'], ['작가', 'right'],
  ]);

  const caption = '긴 문구 '.repeat(150);
  for (const variant of [withAuthor, taller]) {
    await assert.rejects(compose({ ...variant, caption }), (error: unknown) => error instanceof TextOverflow
      && error.dimension === 'height' && error.footerOverflow === undefined);
  }
});

test('failed composition releases the allocated output Canvas and preserves the input photo', async () => {
  const env = environment();
  const input = photo();
  await assert.rejects(composeDesignedFrame(input, edit({
    caption: '긴 한글 작품명 '.repeat(60), frameDesign: { logo: 'none', footerHeight: 6 },
  }), metadata, Infinity), /최소 크기로도/);
  assert.equal(env.canvases.length, 1);
  const output = env.canvases[0];
  assert.ok(output.ctx.ops.some(op => op.kind === 'drawImage' && op.args[0] === input), 'failure follows photo composition');
  assert.equal(output.width, 0);
  assert.equal(output.height, 0);
  assert.equal(input.width, 2530);
  assert.equal(input.height, 3797);
});

test('logo failures reject visibly and retry after both loading and decoding failures', async () => {
  const env = environment();
  const settings = edit({ frameDesign: { logo: 'canon', fields: [] } });
  env.state.fail = true;
  await assert.rejects(composeDesignedFrame(photo(), settings, undefined, Infinity), /Canon 로고를 불러오지/);
  assert.equal(env.canvases.length, 0, 'load failure precedes output allocation');
  env.state.fail = false; env.state.failDecode = true;
  await assert.rejects(composeDesignedFrame(photo(), settings, undefined, Infinity), /디코딩/);
  assert.equal(env.canvases.length, 0, 'decode failure precedes output allocation');
  env.state.failDecode = false;
  await composeDesignedFrame(photo(), settings, undefined, Infinity);
  assert.equal(env.images.length, 3);
});

test('concurrent composition waits for the same in-flight decoded logo', async () => {
  const env = environment();
  let release!: () => void;
  env.state.decodeReady = new Promise<void>(resolve => { release = resolve; });
  const settings = edit({ frameDesign: { logo: 'leica', fields: [] } });
  const first = composeDesignedFrame(photo(), settings, undefined, Infinity);
  const second = composeDesignedFrame(photo(), settings, undefined, Infinity);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(env.images.length, 1);
  assert.equal(env.canvases.length, 0, 'no composition before decode finishes');
  release();
  const results = await Promise.all([first, second]);
  assert.equal(env.state.decoded, 1);
  assert.notEqual(results[0].canvas, results[1].canvas);
});

test('only explicitly neutral marks use a source-in alpha mask with contrast tint and no badge', async () => {
  environment();
  for (const logo of ['sony', 'hasselblad', 'pentax', 'panasonic', 'lumix', 'om-system', 'sigma'] as const) {
    assert.equal(brandCatalog.find(brand => brand.id === logo)!.neutralMonochrome, true);
    for (const background of ['white', 'black'] as const) {
      const { canvas } = await composeDesignedFrame(photo(), edit({ frameDesign: { logo, background, fields: [] } }), undefined, Infinity);
      assert.equal(context(canvas).ops.filter(op => op.kind === 'fillRect').length, 1);
      const mask = context(canvas).ops.filter(op => op.kind === 'drawImage')[1].args[0] as Canvas;
      assert.ok(mask instanceof Canvas);
      assert.equal(mask.width, 0);
      assert.equal(mask.height, 0);
      assert.ok(canvas.width > 0 && canvas.height > 0);
      const fill = mask.ctx.ops.find(op => op.kind === 'fillRect')!;
      assert.equal(fill.composite, 'source-in');
      assert.equal(fill.fill, background === 'black' ? '#ffffff' : '#151515');
      assert.ok(mask.ctx.ops.find(op => op.kind === 'drawImage'));
    }
  }
});

test('logo sampling releases its temporary Canvas on failure and success while retaining the cached Image', async () => {
  const env = environment(Promise.resolve(), (canvas, index) => {
    if (index === 1) canvas.ctx.getImageData = () => { throw Error('pixel read failed'); };
  });
  const input = photo();
  const settings = edit({ frameDesign: { logo: 'ricoh', background: 'black', fields: [] } });
  await assert.rejects(composeDesignedFrame(input, settings, undefined, Infinity), /로고 픽셀/);
  assert.equal(env.canvases.length, 2);
  for (const canvas of env.canvases) assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  const { canvas } = await composeDesignedFrame(input, settings, undefined, Infinity);
  assert.deepEqual([env.canvases[3].width, env.canvases[3].height], [0, 0]);
  assert.ok(canvas.width > 0 && canvas.height > 0);
  await composeDesignedFrame(input, settings, undefined, Infinity);
  assert.equal(env.canvases.length, 5, 'successful luminance sampling is cached');
  assert.equal(env.images.length, 1);
  assert.equal(env.state.decoded, 1);
  assert.deepEqual([env.images[0].naturalWidth, env.images[0].naturalHeight], [180, 50]);
  assert.deepEqual([input.width, input.height], [2530, 3797]);
});

test('logo mask is released even when drawing it to the output fails', async () => {
  const failure = new Error('mask draw failed');
  const env = environment(Promise.resolve(), (canvas, index) => {
    if (index !== 0) return;
    const drawImage = canvas.ctx.drawImage.bind(canvas.ctx);
    canvas.ctx.drawImage = (...args: any[]) => {
      if (args[0] instanceof Canvas) throw failure;
      drawImage(...args);
    };
  });
  const input = photo();
  await assert.rejects(composeDesignedFrame(input, edit({ frameDesign: { logo: 'sony', fields: [] } }), undefined, Infinity), error => error === failure);
  assert.equal(env.canvases.length, 2);
  for (const canvas of env.canvases) assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  assert.deepEqual([input.width, input.height], [2530, 3797]);
});

test('Canon and multicolor source artwork is preserved; only low contrast on black adds a white badge', async () => {
  const env = environment();
  assert.equal(brandCatalog.find(brand => brand.id === 'canon')!.monochrome, true);
  assert.equal(brandCatalog.find(brand => brand.id === 'canon')!.neutralMonochrome, false);
  const a = await composeDesignedFrame(photo(), edit({ frameDesign: { logo: 'canon', fields: [] } }), undefined, Infinity);
  assert.ok(!(context(a.canvas).ops.filter(op => op.kind === 'drawImage')[1].args[0] instanceof Canvas));
  assert.equal(context(a.canvas).ops.filter(op => op.kind === 'fillRect').length, 1);
  const b = await composeDesignedFrame(photo(), edit({ frameDesign: { logo: 'fujifilm', background: 'black', fields: [] } }), undefined, Infinity);
  assert.deepEqual(context(b.canvas).ops.filter(op => op.kind === 'fillRect').map(op => op.fill), ['#151515', '#ffffff']);
  assert.ok(!(context(b.canvas).ops.filter(op => op.kind === 'drawImage')[1].args[0] instanceof Canvas));
  env.state.pixel = 255;
  const c = await composeDesignedFrame(photo(), edit({ caption: '명시색', frameDesign: { logo: 'nikon', background: 'black', fields: [], textColor: '#123456' } }), undefined, Infinity);
  assert.equal(context(c.canvas).ops.filter(op => op.kind === 'fillRect').length, 1);
  assert.ok(texts(c.canvas).every(op => op.fill === '#123456'));
});

test('legacy basic frames keep explicit ink and give automatic ink and logos contrast on black', async () => {
  environment();
  for (const [frame, logoField] of [['white', 'whiteLogo'], ['instant', 'instantLogo']] as const) {
    const oldEdit = { ...initialEdit, frame, caption: 'Caption', frameDesign: { textColor: '#aabbcc' } };
    const oldCanvas = document.createElement('canvas');
    await finishBasicFrame(oldCanvas.getContext('2d')!, frameGeometry(1200, 800, oldEdit, Infinity), 1200, 800, oldEdit);
    assert.deepEqual(texts(oldCanvas).map(op => op.fill), ['#49483f']);
    for (const [logo, textColor, expected] of [['sony', 'auto', '#f4f4f4'], ['fujifilm', '#aabbcc', '#aabbcc']] as const) {
      const edit = { ...initialEdit, frame, caption: 'Caption',
        frameDesign: { basicBackground: 'black' as const, [logoField]: logo, textColor } };
      const canvas = document.createElement('canvas');
      const geometry = frameGeometry(1200, 800, edit, Infinity);
      const capture: FramePreviewCapture = { lines: [] };
      await finishBasicFrame(canvas.getContext('2d')!, geometry, 1200, 800, edit, undefined, undefined, capture);
      assert.deepEqual(texts(canvas).map(op => op.fill), [expected]);
      const ops = context(canvas).ops;
      const draw = ops.find(op => op.kind === 'drawImage')!;
      const badge = ops.find(op => op.kind === 'fillRect');
      if (logo === 'sony') {
        assert.equal(badge, undefined);
        const mask = draw.args[0] as Canvas;
        assert.ok(mask instanceof Canvas);
        assert.ok(mask.ctx.ops.some(op => op.kind === 'fillRect' && op.fill === '#ffffff' && op.composite === 'source-in'));
      } else {
        assert.ok(!(draw.args[0] instanceof Canvas));
        assert.equal(badge?.fill, '#ffffff');
        const { y, height } = basicLogoMark(geometry, edit)!;
        assert.ok(badge.args[1] >= y - 1e-8 && badge.args[1] + badge.args[3] <= y + height + 1e-8);
      }
      assert.equal(capture.logo, brandCatalog.find(brand => brand.id === logo)!.label);
    }
  }
});

test('logo size changes actual mark dimensions without changing its aspect ratio', async () => {
  environment();
  const widths: number[] = [];
  for (const logoSize of [50, 150]) {
    const { canvas } = await composeDesignedFrame(photo(), edit({ frameDesign: { logo: 'pentax', fields: [], logoSize } }), undefined, Infinity);
    widths.push(context(canvas).ops.filter(op => op.kind === 'drawImage')[1].args[3]);
  }
  assert.ok(widths[1] > widths[0] * 1.5);
});

test('gallery logo size grows from 100% to 130% and 150% after the legacy sizing plateau', async () => {
  environment();
  const input = photo(1200, 800);
  const legacy: Record<number, number> = {};
  const explicit: Record<number, number> = {};
  for (const logoSize of [100, 130, 150]) {
    const before = edit({ frame: 'gallery', caption: '오후', frameDesign: { logo: 'nikon', logoSize, fields: [] } });
    const original = await composeDesignedFrame(input, before, undefined, Infinity);
    legacy[logoSize] = context(original.canvas).ops.filter(op => op.kind === 'drawImage').at(-1)!.args[3];
    const settings = { ...before, frameDesign: { ...before.frameDesign, logoSizePercent: logoSize } };
    const plan = await planDesignedFrame(input.width, input.height, settings, undefined, Infinity);
    const capture: FramePreviewCapture = { lines: [] };
    const { canvas } = await composeDesignedFrame(input, settings, undefined, Infinity, plan, undefined, false, capture);
    const mark = context(canvas).ops.filter(op => op.kind === 'drawImage').at(-1)!.args;
    explicit[logoSize] = mark[3];
    assert.equal(mark[3], mark[4]);
    near(capture.footerLayout!.elements.find(element => element.id === 'logo')!.box.width * canvas.width, mark[3]);
    assert.ok(mark[2] + mark[4] <= plan.geometry.footer.y + plan.geometry.footer.height);
    const output = await checkExportPhoto({ id: 'synthetic', src: '', name: '합성.png', width: input.width, height: input.height,
      edit: { ...initialEdit, ...settings } }, { format: 'frame-png' });
    assert.deepEqual(output, { width: canvas.width, height: canvas.height });
  }
  assert.equal(legacy[100], legacy[130]);
  assert.equal(legacy[100], legacy[150]);
  assert.ok(explicit[100] > legacy[100]);
  near(explicit[130], explicit[100] * 1.3);
  near(explicit[150], explicit[100] * 1.5);
});

test('each text or logo anchor moves only its chosen axis in every designed frame', async () => {
  environment();
  const input = photo(1200, 800);
  for (const frame of legacyDesignedFrames) {
    const settings = edit({ frame, caption: '오후', frameDesign: { logo: 'nikon', footerHeight: 18, fields: [] } });
    const plan = await planDesignedFrame(input.width, input.height, settings, undefined, Infinity);
    for (const [key, axis, layer] of [
      ['textPositionX', 0, 0], ['textPositionY', 1, 0], ['logoPositionX', 0, 1], ['logoPositionY', 1, 1],
    ] as const) {
      const points: number[][][] = [];
      for (const position of [0, 1]) {
        const edit = { ...settings, frameDesign: { ...settings.frameDesign, [key]: position } };
        const { canvas } = await composeDesignedFrame(input, edit, undefined, Infinity, plan);
        const mark = context(canvas).ops.filter(op => op.kind === 'drawImage').at(-1)!;
        points.push([texts(canvas)[0].args.slice(1, 3), mark.args.slice(1, 3)]);
      }
      assert.ok(points[0][layer][axis] < points[1][layer][axis], `${frame} ${key}`);
      assert.equal(points[0][layer][1 - axis], points[1][layer][1 - axis], `${frame} ${key} other axis`);
      assert.deepEqual(points[0][1 - layer], points[1][1 - layer], `${frame} ${key} other layer`);
    }
  }
});

test('legacy designed frames expose visible roles and keep caption and logo moves independent across output layers', async () => {
  const ink = (text: string, width: number, align: string) => {
    if (!text) return { actualBoundingBoxLeft: 0, actualBoundingBoxRight: 0, actualBoundingBoxAscent: 0, actualBoundingBoxDescent: 0 };
    const anchor = align === 'right' ? width : align === 'center' ? width / 2 : 0;
    return { actualBoundingBoxLeft: anchor + (text.length === 1 ? -2 : 2), actualBoundingBoxRight: width - anchor - 1,
      actualBoundingBoxAscent: 5, actualBoundingBoxDescent: 3 };
  };
  environment(Promise.resolve(), ({ ctx }) => {
    const measure = ctx.measureText.bind(ctx);
    ctx.measureText = text => {
      const metrics = measure(text);
      return { ...metrics, ...ink(text, metrics.width, ctx.textAlign) };
    };
  });
  const input = photo(720, 900), previewEdge = 2003;
  const rectNear = (actual: FooterRect, expected: FooterRect) => {
    for (const key of ['x', 'y', 'width', 'height'] as const) near(actual[key], expected[key]);
  };
  for (const frame of legacyDesignedFrames.filter(frame => frame !== 'split-signature')) {
    const caption = frame === 'gallery' ? '낮\n\n밤' : '겨울\n오후';
    const captionLineCount = caption.split('\n').length;
    const settings = edit({ frame, caption, captionAlign: 'left', filmName: 'Portra 400',
      frameDesign: { logo: 'olympus', background: 'black', fields: ['film', 'iso'], author: '@studio', footerHeight: 24,
        textPositionX: 0, logoPositionX: .7 }, frameOutput: { mode: 'ratio', width: 4, height: 5 } });
    const plan = await planDesignedFrame(input.width, input.height, settings, metadata, 2048);
    const render = async (settings: DesignFrameSettings) => {
      const capture: FramePreviewCapture = { lines: [] };
      const { canvas } = await composeDesignedFrame(input, settings, metadata, 2048, plan, previewEdge, false, capture);
      return { canvas, capture };
    };
    const original = await render(settings);
    const ops = context(original.canvas).ops;
    const density = ops.find(op => op.kind === 'scale')!.args[0];
    const width = original.canvas.width / density, height = original.canvas.height / density;
    const normalize = (x: number, y: number, w: number, h: number) => ({ x: x / width, y: y / height, width: w / width, height: h / height });
    const { bounds, elements } = original.capture.footerLayout!;
    const { x, y, width: w, height: h } = plan.geometry.footer;
    rectNear(bounds, normalize(x, y, w, h));
    assert.deepEqual(elements.map(({ id, block, text }) => [id, block, text]), [
      ['caption', 'caption', caption], ['author', 'author', '@studio'], ['film', 'film', 'Portra 400'], ['logo', 'logo', 'OLYMPUS'],
    ], frame);
    const [captionHandle] = elements, logoHandle = elements.find(element => element.id === 'logo')!;
    const captionPaint = (canvas: HTMLCanvasElement) => texts(canvas).slice(0, captionLineCount);
    const [clipX, clipY, clipW, clipH] = ops.slice(0, ops.findIndex(op => op.kind === 'fillText')).findLast(op => op.kind === 'rect')!.args;
    const inkBox = extent(captionPaint(original.canvas).filter(op => op.args[0]).map(({ args: [text, x, y], font, align }) => {
      const size = Number(/([\d.]+)px/.exec(font)![1]);
      const metrics = ink(text, text.length * size * .52, align);
      const left = Math.max(clipX, x - metrics.actualBoundingBoxLeft), top = Math.max(clipY, y - metrics.actualBoundingBoxAscent);
      return normalize(left, top, Math.min(clipX + clipW, x + metrics.actualBoundingBoxRight) - left,
        Math.min(clipY + clipH, y + metrics.actualBoundingBoxDescent) - top);
    }));
    rectNear(captionHandle.box, inkBox);
    const badge = (canvas: HTMLCanvasElement) => context(canvas).ops.find(op => op.kind === 'fillRect' && op.fill === '#ffffff')!
      .args as [number, number, number, number];
    rectNear(logoHandle.box, normalize(...badge(original.canvas)));

    const captionDrag = snapFooterBlock(bounds, captionHandle.box, [], { x: 1, y: -1 }, { x: 0, y: 0 });
    const logoDrag = snapFooterBlock(bounds, logoHandle.box, [], { x: -1, y: 1 }, { x: 0, y: 0 });
    const positioned = (decorationPositions: NonNullable<DesignFrameSettings['frameDesign']>['decorationPositions']) =>
      ({ ...settings, frameDesign: { ...settings.frameDesign, decorationPositions } });
    const captionOnly = await render(positioned({ caption: captionDrag.position }));
    const logoOnly = await render(positioned({ logo: logoDrag.position }));
    assert.deepEqual(captionOnly.capture.footerLayout!.elements.find(e => e.id === 'logo'), logoHandle, frame);
    assert.deepEqual(logoOnly.capture.footerLayout!.elements[0], captionHandle, frame);
    assert.deepEqual(texts(logoOnly.canvas), texts(original.canvas), frame);
    assert.deepEqual(badge(captionOnly.canvas), badge(original.canvas), frame);

    const moved = positioned({ caption: captionDrag.position, logo: logoDrag.position });
    const adjusted = await render(moved);
    rectNear(adjusted.capture.footerLayout!.elements[0].box, captionDrag.box);
    rectNear(adjusted.capture.footerLayout!.elements.find(e => e.id === 'logo')!.box, logoDrag.box);
    rectNear(normalize(...badge(adjusted.canvas)), logoDrag.box);
    assert.deepEqual(texts(adjusted.canvas).slice(captionLineCount), texts(original.canvas).slice(captionLineCount), frame);
    assert.ok(texts(adjusted.canvas).some(op => op.args[0].includes('@studio')));
    assert.ok(texts(adjusted.canvas).some(op => op.args[0] === 'Portra 400'));
    for (const [index, line] of captionPaint(adjusted.canvas).entries()) {
      const before = captionPaint(original.canvas)[index];
      assert.deepEqual([line.args[0], line.font, line.align], [before.args[0], before.font, before.align]);
      near(line.args[1] - before.args[1], (captionDrag.box.x - captionHandle.box.x) * width);
      near(line.args[2] - before.args[2], (captionDrag.box.y - captionHandle.box.y) * height);
    }

    const transparent = await composeDesignedDecorations(input.width, input.height, moved, metadata, 2048, plan);
    const pixels = { width: plan.geometry.width, height: Math.ceil(h) } as ImageData;
    const band = await paintDesignedFooter(input.width, input.height, moved, metadata, 2048, plan, new AbortController().signal, Math.floor(y), pixels);
    for (const layer of [transparent.canvas, band.canvas]) {
      assert.deepEqual(texts(layer), texts(adjusted.canvas), frame);
      assert.deepEqual(badge(layer), badge(adjusted.canvas), frame);
    }
  }
});

test('legacy gallery and EXIF place camera, author and film independently in preview and output bands', async () => {
  environment();
  for (const frame of ['gallery', 'exif-bar'] as const) {
    const input = photo(1000, 600);
    const settings = edit({ frame, caption: 'TOKYO', filmName: 'Kodak Vision3 500T', frameDesign: {
      logo: 'none', author: 'y_stone02', fields: ['camera', 'lens', 'date', 'film'], footerHeight: 24, dateStyle: 'dots',
      metadataOverrides: { camera: 'Nikon F5', lens: 'Nikon F5' },
    } });
    const plan = await planDesignedFrame(input.width, input.height, settings, metadata, Infinity);
    const capture: FramePreviewCapture = { lines: [] };
    const base = await composeDesignedFrame(input, settings, metadata, Infinity, plan, undefined, false, capture);
    const roles = capture.footerLayout!.elements;
    assert.deepEqual(roles.map(e => e.id).sort(), ['author', 'camera', 'caption', 'film']);
    const original = texts(base.canvas);
    assert.deepEqual(texts((await composeDesignedDecorations(input.width, input.height, settings, metadata, Infinity, plan)).canvas), original);
    for (const role of ['camera', 'author', 'film'] as const) {
      const moved = { ...settings, frameDesign: { ...settings.frameDesign, decorationPositions: { [role]: { x: 1, y: 1 } } } };
      const after: FramePreviewCapture = { lines: [] };
      const result = await composeDesignedFrame(input, moved, metadata, Infinity, plan, undefined, false, after);
      const { bounds, elements } = after.footerLayout!;
      assert.deepEqual(elements.filter(e => e.id !== role), roles.filter(e => e.id !== role));
      const handle = elements.find(e => e.id === role)!;
      near(handle.box.x + handle.box.width, bounds.x + bounds.width);
      near(handle.box.y + handle.box.height, bounds.y + bounds.height);
      const ops = texts(result.canvas);
      const expectedText = frame === 'gallery' || role === 'film' ? original.map(op => op.args[0]) : role === 'camera'
        ? ['TOKYO', '2024.09.07', 'Nikon F5', 'Nikon F5 · y_stone02', 'Kodak Vision3 500T']
        : ['TOKYO', '2024.09.07 · Nikon F5 · Nikon F5', 'y_stone02', 'Kodak Vision3 500T'];
      assert.deepEqual(ops.map(op => op.args[0]), expectedText);
      const pixels = { width: plan.geometry.width, height: Math.ceil(plan.geometry.footer.height) } as ImageData;
      const band = await paintDesignedFooter(input.width, input.height, moved, metadata, Infinity, plan, new AbortController().signal,
        Math.floor(plan.geometry.footer.y), pixels);
      assert.deepEqual(texts(band.canvas), ops);
    }
  }
});

test('instant frames expose just the logo when caption is empty, including at the largest logo size', async () => {
  environment();
  const input = photo(400, 640);
  for (const frame of ['instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const) {
    const sizes = [];
    for (const logoSizePercent of [50, 150]) {
      const capture: FramePreviewCapture = { lines: [] };
      const settings = edit({ frame, frameDesign: { logo: 'nikon', logoSizePercent, fields: [],
        decorationPositions: { caption: { x: 1, y: 0 }, logo: { x: 0, y: 1 } } } });
      const { canvas } = await composeDesignedFrame(input, settings, undefined, Infinity, undefined, undefined, false, capture);
      const { bounds, elements } = capture.footerLayout!;
      assert.deepEqual(elements.map(element => element.id), ['logo'], frame);
      const { box } = elements[0];
      near(box.x, bounds.x);
      near(box.y + box.height, bounds.y + bounds.height);
      const [, , , width] = context(canvas).ops.findLast(op => op.kind === 'drawImage')!.args;
      near(box.width * canvas.width, width);
      assert.deepEqual(texts(canvas), []);
      sizes.push(width);
    }
    assert.ok(sizes[1] > sizes[0], frame);
  }
});

test('legacy settings and empty input are rejected by the new compositor', async () => {
  environment();
  await assert.rejects(composeDesignedFrame(photo(), edit({ frame: 'white' }), undefined, Infinity), /새 프레임/);
  await assert.rejects(composeDesignedFrame(photo(0, 0), edit(), undefined, Infinity), /비어/);
});

test('gallery grows for the Korean caption, author, camera and Leica logo without shrinking type', async () => {
  const env = environment();
  const settings = edit({ frame: 'gallery', caption: '산에서 보낸 오후',
    frameDesign: { background: 'black', logo: 'leica', author: '산 작가', cameraLabel: '산 카메라' } });
  const before = structuredClone(settings);
  for (const [width, height] of [[1200, 539], [1280, 575]]) {
    const input = photo(width, height);
    const g = designedGeometry(width, height, settings, Infinity);
    const { canvas, warnings } = await composeDesignedFrame(input, settings, undefined, Infinity);
    assert.equal(canvas.width, g.width);
    assert.ok(canvas.height > g.height);
    const draws = context(canvas).ops.filter(op => op.kind === 'drawImage');
    assert.equal(draws.length, 2);
    assert.deepEqual(draws[0].args, [input, Math.round(g.drawRect.x), Math.round(g.drawRect.y), width, height]);
    const badge = context(canvas).ops.filter(op => op.kind === 'fillRect').at(-1)!;
    assert.equal(badge.fill, '#ffffff');
    assert.equal(badge.args[2], badge.args[3]);
    const text = texts(canvas);
    assert.deepEqual(text.map(op => op.args[0]), ['산에서 보낸 오후', '산 작가', '산 카메라']);
    assert.ok(Math.abs(Number(/([\d.]+)px/.exec(text[0].font)![1]) / 1.08 - width * .024) < 1e-7);
    assert.ok(text.every(op => op.args[2] > g.footer.y && op.args[2] < draws[1].args[2]));
    assert.deepEqual(warnings, []);
    assert.equal(context(canvas).stack.length, 0);
  }
  assert.deepEqual(settings, before);
  assert.deepEqual(env.canvases.map(canvas => canvas.width === 0), [true, false, true, true, false]);
});

test('asymmetric gallery keeps text, manual metadata and logos inside the shared automatic footer at every size', async () => {
  environment();
  for (const [left, right] of [[0, 40], [40, 0], [3, 19]]) for (const logo of ['canon', 'leica', 'sony'] as const) {
    const settings = edit({ frame: 'gallery', caption: '산에서 보낸 오후', captionSize: 175, filmName: 'Portra 400',
      frameMargins: { top: 0, right, bottom: 0, left }, frameDesign: { logo, footerHeight: 6, author: '산 작가',
        fields: ['camera', 'lens', 'iso', 'film'], metadataOverrides: { camera: '직접 카메라', iso: 200 } } });
    const before = structuredClone({ settings, metadata });
    let lines: string[] | undefined;
    for (const edge of [256, 1280, Infinity]) {
      const plan = await planDesignedFrame(1200, 800, settings, metadata, edge);
      const base = designedGeometry(1200, 800, settings, edge);
      const input = photo(Math.ceil(plan.geometry.drawRect.width), Math.ceil(plan.geometry.drawRect.height));
      const result = await composeDesignedFrame(input, settings, metadata, edge, plan);
      const g = plan.geometry, text = texts(result.canvas);
      assert.ok(g.footer.height / g.photoWindow.width > base.footer.height / base.photoWindow.width);
      assert.deepEqual([result.canvas.width, result.canvas.height], [g.width, g.height]);
      const drawn = context(result.canvas).ops.filter(op => op.kind === 'drawImage');
      assert.deepEqual(drawn[0].args, [input, g.drawRect.x, g.drawRect.y, g.drawRect.width, g.drawRect.height]);
      assert.ok(text.every(op => op.args[1] >= g.footer.x && op.args[1] <= g.footer.x + g.footer.width
        && op.args[2] > g.footer.y && op.args[2] < g.footer.y + g.footer.height));
      const mark = drawn.at(-1)!;
      assert.ok(mark.args[1] >= g.footer.x && mark.args[1] + mark.args[3] <= g.footer.x + g.footer.width + 1e-7);
      assert.ok(mark.args[2] > text.at(-1)!.args[2] && mark.args[2] + mark.args[4] <= g.footer.y + g.footer.height + 1e-7);
      const words = text.map(op => op.args[0]);
      if (lines) assert.deepEqual(words, lines); else lines = words;
      assert.ok(words.includes('직접 카메라')); assert.ok(words.includes('Portra 400'));
      assert.ok(words.some(word => word.includes('ISO200')));
      assert.deepEqual(result.warnings, []);
    }
    assert.deepEqual({ settings, metadata }, before);
  }
});

test('stacked recovery fits an instant cover frame without changing its physical ratio or photo crop', async () => {
  environment();
  const input = photo(1280, 960);
  const settings = edit({ frame: 'instax-wide', caption: '산에서 보낸 오후', frameDesign: {
    logo: 'leica', author: '산 작가', cameraLabel: '산 카메라', fields: ['camera', 'date'], fit: 'cover', positionY: .8,
  } });
  const g = designedGeometry(input.width, input.height, settings, Infinity);
  const { canvas, warnings } = await composeDesignedFrame(input, settings, { status: 'present', date: '2026.11.05' }, Infinity);
  assert.deepEqual([canvas.width, canvas.height], [g.width, g.height]);
  assert.ok(Math.abs(g.photoWindow.width / g.photoWindow.height - 99 / 62) < 1e-7);
  const photoDraw = context(canvas).ops.find(op => op.kind === 'drawImage');
  assert.deepEqual(photoDraw?.args, [input, g.drawRect.x, g.drawRect.y, g.drawRect.width, g.drawRect.height]);
  assert.deepEqual(texts(canvas).map(op => op.args[0]), ['산에서 보낸 오후', '산 작가', '산 카메라', '2026/11/05']);
  assert.ok(warnings.some(warning => warning.includes('위아래 여백')));
  assert.ok(warnings.some(warning => warning.includes('글자 크기를 자동으로 줄였습니다')));
});

test('instant logo scales around the legacy 100% mark without changing photo or text layout', async () => {
  environment();
  for (const frame of ['instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const) {
    for (const input of [photo(640, 400), photo(400, 640)]) {
      const settings = edit({ frame, caption: '빛 A7', frameDesign: { logo: 'nikon', fields: [] } });
      const render = async (logoSizePercent?: number) => (await composeDesignedFrame(input, {
        ...settings, frameDesign: { ...settings.frameDesign, logoSizePercent },
      }, undefined, Infinity)).canvas;
      const baseline = await render();
      const explicit = await render(100);
      assert.deepEqual(context(explicit).ops, context(baseline).ops);
      const baselineDraws = context(baseline).ops.filter(op => op.kind === 'drawImage');
      for (const percent of [50, 125, 150]) {
        const canvas = await render(percent);
        const [photoDraw, logoDraw] = context(canvas).ops.filter(op => op.kind === 'drawImage');
        const label = `${frame} ${input.width}×${input.height} ${percent}%`;
        assert.deepEqual([canvas.width, canvas.height], [baseline.width, baseline.height], label);
        assert.deepEqual(photoDraw, baselineDraws[0], label);
        for (const dimension of [3, 4]) {
          assert.ok(Math.abs(logoDraw.args[dimension] / baselineDraws[1].args[dimension] - percent / 100) < 1e-8, label);
        }
        assert.deepEqual(texts(canvas).map(({ args, font }) => [args[0], font]),
          texts(baseline).map(({ args, font }) => [args[0], font]), label);
      }
    }
  }
});

test('instant logo at 150% stays inside its footer and leaves room for mixed captions at slider endpoints', async () => {
  environment();
  const caption = '겨울 오후의 첫 장면 Winter Light 서울에서 만난 빛과 기억'.padEnd(40, '빛').slice(0, 40);
  for (const frame of ['instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const) {
    for (const input of [photo(640, 400), photo(400, 640)]) {
      const settings = edit({ frame, caption, captionSize: 175, frameDesign: { logo: 'nikon', fields: [] } });
      const { footer } = designedGeometry(input.width, input.height, settings, Infinity);
      const { canvas: baseline } = await composeDesignedFrame(input, settings, undefined, Infinity);
      for (const position of [0, 1]) {
        const { canvas } = await composeDesignedFrame(input, {
          ...settings, frameDesign: { ...settings.frameDesign, logoSizePercent: 150,
            logoPositionX: position, logoPositionY: position, textPositionX: 1 - position, textPositionY: position },
        }, undefined, Infinity);
        const [, logoDraw] = context(canvas).ops.filter(op => op.kind === 'drawImage');
        const [, x, y, width, height] = logoDraw.args;
        const label = `${frame} ${input.width}×${input.height} ${position}`;
        assert.ok(x >= footer.x && x + width <= footer.x + footer.width, label);
        assert.ok(y >= footer.y && y + height <= footer.y + footer.height, label);
        const text = texts(canvas);
        assert.deepEqual(text.map(({ args, font }) => [args[0], font]),
          texts(baseline).map(({ args, font }) => [args[0], font]), label);
        for (const line of text) {
          const lineHeight = 1.3 * Number(/([\d.]+)px/.exec(line.font)![1]);
          assert.ok(line.args[2] - lineHeight / 2 >= footer.y - 1e-8, label);
          assert.ok(line.args[2] + lineHeight / 2 <= y, label);
        }
      }
    }
  }
});

// Gallery settings projected from qa-manual-metadata-seven-v5.photoframe (the local binary is ignored).
const manualGallery = edit({ frame: 'gallery', filmName: 'Portra 400', frameDesign: {
  author: '', logo: 'fujifilm', fields: ['iso', 'focalLength', 'aperture', 'shutter', 'date', 'time', 'camera', 'lens', 'film'],
  metadataOverrides: { camera: 'Leica M6', lens: 'Summicron 50mm', iso: 400, aperture: 2.8, shutter: .008,
    focalLength: 50, focalLength35mm: 75, date: '2025-01-02', time: '03:04:05' },
} });
const manualLines = ['Leica M6', 'Summicron 50mm', 'ISO400 50mm F2.8 1/125s', '2025/01/02 03:04:05', 'Portra 400'];

test('gallery keeps all nine manual fields plus the selected Fuji mark at 12% and keeps a sufficient 24% footer', async () => {
  environment();
  const before = structuredClone({ edit: manualGallery, metadata });
  const input = photo(1200, 800);
  for (const footerHeight of [12, 24]) {
    const settings = { ...manualGallery, frameDesign: { ...manualGallery.frameDesign, footerHeight } };
    const base = designedGeometry(1200, 800, settings, Infinity);
    const { canvas, warnings } = await composeDesignedFrame(input, settings, metadata, Infinity);
    assert.equal(canvas.width, base.width);
    assert.equal(canvas.height > base.height, footerHeight === 12);
    assert.ok(canvas.height >= base.height);
    assert.deepEqual(texts(canvas).map(op => op.args[0]), manualLines);
    const draws = context(canvas).ops.filter(op => op.kind === 'drawImage');
    assert.deepEqual(draws[0].args, [input, base.drawRect.x, base.drawRect.y, 1200, 800]);
    assert.equal(draws.length, 2);
    assert.ok(texts(canvas).every(op => op.args[2] > base.footer.y && op.args[2] < draws[1].args[2]));
    assert.deepEqual(warnings, []);
  }
  assert.deepEqual({ edit: manualGallery, metadata }, before);
});

test('gallery plans the same seven rows, wrapping and font choice at 2048px and a small preview', async () => {
  environment();
  const caption = '빛'.repeat(70), lens = '초망원렌즈긴이름'.repeat(14);
  for (const [width, height] of [[3600, 2400], [2400, 3600]]) for (const captionSize of [75, 100, 175]) {
    const settings = { ...manualGallery, caption, captionSize, captionFont: 'serif' as const,
      frameDesign: { ...manualGallery.frameDesign, author: '작가명', logo: 'none' as const,
        metadataOverrides: { ...manualGallery.frameDesign!.metadataOverrides, lens } } };
    const layouts = [];
    for (const edge of [2048, 96]) {
      const plan = await planDesignedFrame(width, height, settings, metadata, edge);
      const g = plan.geometry;
      const input = photo(Math.round(g.drawRect.width), Math.round(g.drawRect.height));
      const { canvas, warnings } = await composeDesignedFrame(input, settings, metadata, edge, plan);
      assert.equal(Math.max(canvas.width, canvas.height), edge);
      assert.ok(Math.abs(g.drawRect.width / g.drawRect.height - width / height) < 1e-7);
      assert.ok(g.footer.height / g.footer.width > .12);
      assert.deepEqual(warnings, []);
      const text = texts(canvas), lines = text.map(op => op.args[0]);
      const expected = [caption, '작가명', 'Leica M6', lens, ...manualLines.slice(2)].join('');
      assert.equal(lines.join(''), expected);
      assert.ok(text.every(op => op.font.endsWith('Georgia, Batang, serif')));
      const actualFont = Number(/([\d.]+)px/.exec(text[0].font)![1]);
      assert.ok(Math.abs(actualFont - g.photoWindow.width * .024 * captionSize / 100 * 1.08) < 1e-7);
      assert.ok(text.every(op => op.args[2] > g.footer.y && op.args[2] < g.footer.y + g.footer.height));
      assert.ok(lines.filter(line => line.startsWith('ᄇ')).every(line => line.endsWith('ᆾ')));
      layouts.push({ lines, ratio: g.footer.height / g.footer.width });
    }
    assert.deepEqual(layouts[0].lines, layouts[1].lines);
    assert.ok(Math.abs(layouts[0].ratio - layouts[1].ratio) < 1e-7);
  }
});

test('gallery with no information keeps geometry with or without a standalone logo', async () => {
  environment();
  for (const logo of ['auto', 'none', 'fujifilm'] as const) {
    const settings = edit({ frame: 'gallery', frameDesign: { logo, fields: ['camera', 'lens', 'film'] } });
    const g = designedGeometry(1200, 800, settings, 96);
    const plan = await planDesignedFrame(1200, 800, settings, undefined, 96);
    assert.deepEqual(plan.geometry, g);
    near(plan.footerHeight!.footerHeightPercent!, g.footer.height / (800 * g.scale) * 100);
    const { canvas } = await composeDesignedFrame(photo(1200, 800), settings, undefined, 96, plan);
    assert.equal(context(canvas).ops.filter(op => op.kind === 'drawImage').length, logo === 'fujifilm' ? 2 : 1);
    assert.deepEqual(texts(canvas), []);
  }
});

test('gallery waits for the selected font and gives tall measured glyphs room', async () => {
  let loaded!: () => void;
  const fonts = new Promise<void>(resolve => { loaded = resolve; });
  const env = environment(fonts, canvas => {
    const measure = canvas.ctx.measureText.bind(canvas.ctx);
    canvas.ctx.measureText = text => ({
      ...measure(text), actualBoundingBoxAscent: 85, actualBoundingBoxDescent: 12,
    });
  });
  const settings = edit({ frame: 'gallery', caption: '빛', captionFont: 'mono' });
  const pending = planDesignedFrame(1000, 800, settings, undefined, Infinity);
  assert.equal(env.canvases.length, 0);
  loaded();
  const plan = await pending;
  assert.ok(plan.geometry.footer.height > designedGeometry(1000, 800, settings, Infinity).footer.height);
  assert.ok(plan.geometry.footer.height > 170);
  assert.equal(env.state.fontLoads.length, 2);
  assert.ok(env.state.fontLoads.every(value => value.includes('Consolas')));
  assert.deepEqual(env.canvases.map(canvas => [canvas.width, canvas.height]), [[0, 0]]);
});

test('manual designed footers replace only the band, including zero and all instant fitting modes', async () => {
  environment();
  const width = 1200, height = 700, maxEdge = 300;
  for (const frame of legacyDesignedFrames) {
    for (const fit of ['photo', 'contain', 'cover'] as const) {
      const legacy = edit({ frame, frameDesign: { fit, positionX: .23, positionY: .81, logo: 'none' } });
      const original = await planDesignedFrame(width, height, legacy, undefined, Infinity);
      for (const value of [0, 37.5, 100]) {
        const manual = edit({ ...legacy, frameDesign: { ...legacy.frameDesign, footerHeights: { [frame]: value } } });
        const full = await planDesignedFrame(width, height, manual, undefined, Infinity);
        assert.deepEqual(full.geometry.photoWindow, original.geometry.photoWindow);
        assert.deepEqual(full.geometry.drawRect, original.geometry.drawRect);
        near(full.geometry.footer.height, height * value / 100);
        const padded = { ...manual, frameOutput: { mode: 'matte', width: 1, height: 1,
          inner: { mode: 'ratio', width: 4, height: 5 } } } as const;
        const scaled = await planDesignedFrame(width, height, padded, undefined, maxEdge);
        near(scaled.geometry.footer.height, full.geometry.footer.height * scaled.geometry.photoWindow.width / full.geometry.photoWindow.width);
        near(scaled.geometry.footer.y, scaled.geometry.photoWindow.y + scaled.geometry.photoWindow.height);
        const capture: FramePreviewCapture = { lines: [] };
        await composeDesignedFrame(photo(width, height), padded, undefined, maxEdge, scaled, undefined, false, capture);
        near(capture.footerHeightPercent!, value);
        near(capture.minFooterHeightPercent!, 0);
      }
    }
  }
  const panoramic = edit({ frame: 'exif-bar' });
  const capture: FramePreviewCapture = { lines: [] };
  await composeDesignedFrame(photo(2000, 100), panoramic, undefined, 1280, undefined, undefined, false, capture);
  near(capture.footerHeightPercent!, 160);
  assert.equal(capture.minFooterHeightPercent, undefined);
});

test('manual decorated designs fit zero requests without losing long text at reduced and full sizes', async () => {
  environment();
  const lens = '빛렌즈'.repeat(28);
  const metadata: DesignMetadata = { status: 'present', lens };
  const input = photo(1200, 680);
  for (const frame of legacyDesignedFrames) {
    const layouts: (FooterLayout | undefined)[] = frame === 'split-signature'
      ? [{ base: 'template', styles: { lens: { size: 150, font: 'serif' } } },
        { styles: { lens: { size: 150, font: 'serif' } } }] : [undefined];
    for (const footerLayout of layouts) {
      const settings = edit({ frame, caption: '작은 글씨로도 읽는 사진', captionSize: 75,
        frameDesign: { logo: 'nikon', fields: ['lens'], footerHeights: { [frame]: 0 }, ...(footerLayout && { footerLayout }) } });
      const captures: FramePreviewCapture[] = [];
      for (const edge of [97, Infinity]) {
        const plan = await planDesignedFrame(input.width, input.height, settings, metadata, edge);
        const capture: FramePreviewCapture = { lines: [] };
        const { canvas } = await composeDesignedFrame(input, settings, metadata, edge, plan, undefined, false, capture);
        const painted = texts(canvas).map(op => op.args[0]).join('');
        assert.ok(painted.includes(lens), frame);
        assert.ok(painted.replaceAll(' ', '').includes(settings.caption.replaceAll(' ', '')), frame);
        assert.equal(capture.logo, 'Nikon');
        assert.ok(capture.minFooterHeightPercent! > 0 && capture.minFooterHeightPercent! < 75, frame);
        near(capture.footerHeightPercent!, capture.minFooterHeightPercent!);
        captures.push(capture);
      }
      near(captures[0].footerHeightPercent!, captures[1].footerHeightPercent!);
      assert.deepEqual(captures[0].lines, captures[1].lines, frame);
    }
  }
});

test('gallery planning observes the 16384px and 128MP caps without silently scaling original-size output', async () => {
  environment();
  const settings = { ...manualGallery, caption: '빛'.repeat(70), captionSize: 175, frameWidth: 0 };
  const original = await planDesignedFrame(10000, 6400, { ...settings, caption: '' }, metadata, Infinity);
  assert.deepEqual([original.geometry.imageWidth, original.geometry.imageHeight], [10000, 6400]);
  await assert.rejects(planDesignedFrame(12000, 11000, settings, metadata, Infinity), /1억 2,800만/);
  await assert.rejects(planDesignedFrame(16385, 1000, settings, metadata, Infinity), /16384/);
  const { geometry } = await planDesignedFrame(5200, 3700, settings, metadata, 2048);
  assert.equal(Math.max(geometry.width, geometry.height), 2048);
  assert.ok(geometry.width * geometry.height <= 128_000_000);
});

test('stacked recovery propagates a Canvas measurement error without retrying', async () => {
  const failure = new Error('Canvas measurement failed');
  let measurements = 0;
  const env = environment(Promise.resolve(), canvas => {
    canvas.ctx.measureText = () => { measurements++; throw failure; };
  });
  await assert.rejects(composeDesignedFrame(photo(1200, 539), edit({ frame: 'gallery', caption: '빛' }), undefined, Infinity),
    error => error === failure);
  assert.equal(measurements, 1);
  assert.deepEqual([env.canvases[0].width, env.canvases[0].height], [0, 0]);
});

function assertMovedLegacyBlock(before: { canvas: HTMLCanvasElement; capture: FramePreviewCapture },
  after: { canvas: HTMLCanvasElement; capture: FramePreviewCapture }, point: { x: number; y: number }) {
  const original = before.capture.footerLayout!, moved = after.capture.footerLayout!;
  const area = moved.captureBlockArea!, box = moved.captureBlockBounds!, previousBox = original.captureBlockBounds!;
  assert.deepEqual(area, original.captureBlockArea);
  near(box.width, previousBox.width);
  near(box.height, previousBox.height);
  near(box.x, area.x + (area.width - box.width) * point.x);
  near(box.y, area.y + (area.height - box.height) * point.y);
  const dx = (box.x - previousBox.x) * after.canvas.width, dy = (box.y - previousBox.y) * after.canvas.height;
  assert.ok(Math.hypot(dx, dy) > 1);
  const argumentsFor = (canvas: HTMLCanvasElement, op: string) => context(canvas).ops.filter(entry => entry.kind === op).at(-1)!.args;
  for (const [op, start] of [['drawImage', 1], ['fillRect', 0], ['rect', 0]] as const) {
    const a = argumentsFor(before.canvas, op).slice(start), b = argumentsFor(after.canvas, op).slice(start);
    near(b[0] - a[0], dx);
    near(b[1] - a[1], dy);
    near(b[2], a[2]);
    near(b[3], a[3]);
  }
  const a = texts(before.canvas), b = texts(after.canvas);
  assert.deepEqual(a.slice(0, -3), b.slice(0, -3));
  for (const [index, row] of b.slice(-3).entries()) {
    const prior = a.slice(-3)[index];
    assert.deepEqual([row.args[0], row.font, row.fill], [prior.args[0], prior.font, prior.fill]);
    near(row.args[1] - prior.args[1], dx);
    near(row.args[2] - prior.args[2], dy);
  }
  for (const [index, item] of moved.elements.entries()) {
    const prior = original.elements[index];
    if (!['logo', 'camera', 'lens', 'film'].includes(item.id)) {
      assert.deepEqual(item, prior);
      continue;
    }
    near((item.box.x - prior.box.x) * after.canvas.width, dx);
    near((item.box.y - prior.box.y) * after.canvas.height, dy);
    if (item.baseline !== undefined) near((item.baseline - prior.baseline!) * after.canvas.height, dy);
  }
}

test('basic capture block preserves mixed-row coordinates and moves paints and handles together', async () => {
  environment();
  const width = 1200, height = 800;
  const metadata: DesignMetadata = { status: 'present', date: 'Date', camera: 'Camera', lens: 'Lens', settings: 'Settings' };
  for (const frame of ['white', 'instant'] as const) {
    const base = { ...initialEdit, frame, caption: 'Title', filmName: 'Film',
      captureFields: ['date', 'camera', 'lens', 'settings'] as const };
    const render = async (active: boolean, point?: { x: number; y: number }) => {
      const edit = { ...base, captureFields: [...base.captureFields], frameDesign: {
        ...(active && { captureBlock: true as const }), [frame === 'white' ? 'whiteLogo' : 'instantLogo']: 'fujifilm' as const,
        ...(point && { captureBlockPositions: { [frame]: point } }),
        decorationStyles: { film: { color: '#a0123d' } },
      } };
      const geometry = frameGeometry(width, height, edit, Infinity);
      const canvas = document.createElement('canvas');
      canvas.width = geometry.width; canvas.height = geometry.height;
      const capture: FramePreviewCapture = { lines: [] };
      await finishBasicFrame(canvas.getContext('2d')!, geometry, width, height, edit, metadata, undefined, capture);
      return { geometry, canvas, capture };
    };
    const original = await render(false), grouped = await render(true);
    assert.deepEqual(grouped.geometry, original.geometry);
    const before = texts(original.canvas), after = texts(grouped.canvas);
    const obtain = (ops: Op[], text: string) => ops.find(op => op.args[0] === text)!;
    assert.deepEqual(obtain(after, 'Title'), obtain(before, 'Title'));
    for (const [origin, text, prefix] of [['Date · Camera', 'Date', ''], ['Lens · Settings · ', 'Settings', 'Lens · ']]) {
      const old = obtain(before, origin), retained = obtain(after, text);
      const measure = (value: string) => {
        context(original.canvas).font = old.font;
        return context(original.canvas).measureText(value).width;
      };
      near(retained.args[1], old.args[1] + measure(prefix) + (measure(text) - measure(origin)) / 2);
      near(retained.args[2], old.args[2]);
      assert.deepEqual([retained.font, retained.fill], [old.font, old.fill]);
    }
    assert.deepEqual(after.slice(-3).map(op => op.args[0]), ['Camera', 'Lens', 'Film']);
    assert.equal(obtain(after, 'Film').fill, '#a0123d');
    assert.equal(context(grouped.canvas).ops.filter(op => op.kind === 'drawImage').length, 1);
    assert.equal(context(grouped.canvas).ops.filter(op => op.kind === 'fillRect').length, 1);
    assert.equal(grouped.capture.footerLayout?.captureBlock, true);
    assert.deepEqual(grouped.capture.footerLayout?.elements.map(item => item.id), ['caption', 'logo', 'camera', 'lens', 'film']);
    const camera = grouped.capture.footerLayout?.elements.find(item => item.id === 'camera')!;
    near(camera.baseline! * grouped.geometry.height, obtain(after, 'Camera').args[2]);
    assert.deepEqual(camera.textStyle, { font: 'sans', weight: 400 });
    assert.equal(grouped.capture.logo, 'FUJIFILM');
    const point = { x: 1, y: 1 };
    assertMovedLegacyBlock(grouped, await render(true, point), point);
  }
});

test('fixed instant and other legacy designs replace only their painted capture roles', async () => {
  environment();
  const input = photo(1600, 1200);
  for (const frame of legacyDesignedFrames) {
    const base = edit({ frame, caption: 'Title', filmName: 'Film', frameDesign: {
      author: 'Writer', logo: 'fujifilm', fields: ['camera', 'lens', 'film', 'date'],
      footerHeights: { [frame]: 30 }, decorationStyles: { film: { color: '#a0123d' } },
    } });
    const result = async (settings: DesignFrameSettings) => {
      const capture: FramePreviewCapture = { lines: [] };
      const plan = await planDesignedFrame(input.width, input.height, settings, metadata, Infinity);
      const { canvas } = await composeDesignedFrame(input, settings, metadata, Infinity, plan, undefined, false, capture);
      return { canvas, capture, geometry: plan.geometry };
    };
    const before = await result(base);
    const after = await result({ ...base, frameDesign: { ...base.frameDesign, captureBlock: true } });
    assert.deepEqual(after.geometry, before.geometry, frame);
    const title = (canvas: HTMLCanvasElement) => texts(canvas).filter(op => op.args[0] === 'Title');
    assert.deepEqual(title(after.canvas), title(before.canvas), frame);
    const group = texts(after.canvas).slice(-3);
    assert.deepEqual(group.map(op => op.args[0]), [metadata.camera, metadata.lens, 'Film'], frame);
    if (frame !== 'split-signature') assert.equal(group[2].fill, '#a0123d', frame);
    assert.equal(after.capture.logo, 'FUJIFILM', frame);
    const handles = after.capture.footerLayout!.elements;
    assert.deepEqual(handles.filter(item => ['camera', 'lens', 'film', 'logo'].includes(item.id)).map(item => item.id),
      ['logo', 'camera', 'lens', 'film'], frame);
    const draws = context(after.canvas).ops.filter(op => op.kind === 'drawImage');
    assert.equal(draws.length, 2, frame);
    const [, x, y, width, height] = draws[1].args;
    const { footer } = after.geometry;
    assert.ok(x >= footer.x - 1e-8 && y >= footer.y - 1e-8 &&
      x + width <= footer.x + footer.width + 1e-8 && y + height <= footer.y + footer.height + 1e-8, frame);
    for (const [index, id] of ['camera', 'lens', 'film'].entries()) {
      const handle = handles.find(item => item.id === id)!;
      near(handle.baseline! * after.canvas.height, group[index].args[2]);
      assert.ok(handle.box.width > 0 && handle.box.height > 0);
    }
    const point = { x: 1, y: 1 };
    const moved = await result({ ...base, frameDesign: { ...base.frameDesign,
      captureBlock: true, captureBlockPositions: { [frame]: point } } });
    assert.deepEqual(moved.geometry, after.geometry);
    assertMovedLegacyBlock(after, moved, point);
  }
});

test('a legacy block with hidden logo and empty fields uses the first visible row and paints no divider', async () => {
  environment();
  const input = photo(1600, 1200);
  const base = edit({ frame: 'instax-wide', frameDesign: { logo: 'none', fields: ['camera', 'lens', 'film'],
    metadataOverrides: { camera: '' }, captureBlock: true } });
  const capture: FramePreviewCapture = { lines: [] };
  const { canvas } = await composeDesignedFrame(input, base, metadata, Infinity, undefined, undefined, false, capture);
  assert.deepEqual(texts(canvas).map(op => op.args[0]), [metadata.lens]);
  assert.equal(context(canvas).ops.filter(op => op.kind === 'fillRect').length, 1);
  assert.equal(context(canvas).ops.filter(op => op.kind === 'drawImage').length, 1);
  assert.deepEqual(capture.footerLayout?.elements.map(item => item.id), ['lens']);
});

test('legacy individual and template signatures retain date, settings, title and author paints', async () => {
  environment();
  const input = photo(1600, 1200);
  for (const footerLayout of [{}, { base: 'template' as const }]) {
    const settings = edit({ caption: 'Title', filmName: 'Film', frameDesign: {
      author: 'Writer', fields: ['camera', 'lens', 'film', 'iso', 'date'], logo: 'canon', layout: 'compact',
      footerHeights: { 'split-signature': 30 },
      footerLayout: { ...footerLayout, positions: { caption: { x: .78, y: .65 }, logo: { x: .25, y: .5 } },
        styles: { lens: { color: '#2468ab', weight: 700 } } },
    } });
    const before = await composeDesignedFrame(input, settings, metadata, Infinity);
    const capture: FramePreviewCapture = { lines: [] };
    const after = await composeDesignedFrame(input, { ...settings, frameDesign: { ...settings.frameDesign, captureBlock: true } },
      metadata, Infinity, undefined, undefined, false, capture);
    const retained = (canvas: HTMLCanvasElement) => texts(canvas).filter(op => /Title|Writer|2024|ISO125/u.test(op.args[0]));
    assert.ok(retained(before.canvas).length >= 3);
    assert.deepEqual(retained(after.canvas), retained(before.canvas));
    const lens = texts(after.canvas).find(op => op.args[0] === metadata.lens)!;
    assert.equal(lens.fill, '#2468ab');
    assert.match(lens.font, /^700 /);
    assert.equal(capture.footerLayout?.elements.find(item => item.id === 'lens')?.textStyle?.weight, 700);
  }
});

test('a completely occupied legacy footer still paints capture text within the output boundary', () => {
  environment();
  const canvas = document.createElement('canvas');
  const capture: FramePreviewCapture = { lines: [] };
  const footer = { x: -4, y: 50, width: 120, height: 20 };
  paintLegacyCaptureBlock(canvas.getContext('2d')!, { camera: { text: 'Camera', font: '400 10px sans-serif', x: 100, y: 65 } },
    undefined, footer, { width: 100, height: 64 }, [footer], 50, true, '#232323', capture);
  assert.deepEqual(texts(canvas).map(op => op.args[0]), ['Camera']);
  const box = capture.footerLayout!.elements[0].box;
  assert.ok(box.x >= 0 && box.x + box.width <= 1 + 1e-8 && box.y + box.height <= 1 + 1e-8);
});

test('a fixed legacy capture block reports a fully occupied area before painting over it', () => {
  environment();
  const canvas = document.createElement('canvas');
  const footer = { x: 0, y: 50, width: 100, height: 20 };
  assert.throws(() => paintLegacyCaptureBlock(canvas.getContext('2d')!, {
    camera: { text: 'Camera', font: '400 10px sans-serif', x: 0, y: 60 },
  }, undefined, footer, { width: 100, height: 70 }, [footer], 50, true, '#232323', undefined, undefined, undefined, 90),
  /촬영 정보 블록을 다른 글자와 겹치지 않게 배치할 공간이 부족합니다\. 블록 높이를 줄이거나, 주변 문구를 옮기거나 짧게 줄여 주세요\./);
  assert.deepEqual(texts(canvas), []);
});

test('explicit legacy capture height paints unfitted Nikon F5 and applies independent lens typography', async () => {
  environment();
  const frame = 'exif-bar';
  const input = photo(1200, 900);
  const data = { ...metadata, camera: 'Nikon F5', lens: 'Nikkor 50mm' };
  const size = (op: Op) => Number(op.font.match(/([\d.]+)px/)![1]);
  const settings = edit({ frame, caption: 'Caption', filmName: 'Kodak Verita 200D', frameDesign: {
    logo: 'nikon', captureBlock: true, captureBlockHeights: { [frame]: 80 }, footerHeights: { [frame]: 24 },
    fields: ['camera', 'film'], decorationStyles: { film: { size: 80 } },
  } });
  const render = async (settings: DesignFrameSettings, showLens = false) => {
    const capture: FramePreviewCapture = { lines: [] };
    const plan = await planDesignedFrame(input.width, input.height, settings, data, Infinity);
    const { canvas } = await composeDesignedFrame(input, settings, data, Infinity, plan, 1800, false, capture);
    const layer = await composeDesignedDecorations(input.width, input.height, settings, data, Infinity, plan);
    assert.deepEqual(texts(canvas), texts(layer.canvas));
    const camera = texts(canvas).find(op => op.args[0] === data.camera)!;
    const film = texts(canvas).find(op => op.args[0] === settings.filmName)!;
    const lens = texts(canvas).find(op => op.args[0] === data.lens);
    assert.equal(!!lens, showLens);
    const preview = capture.footerLayout!;
    near(preview.captureBlockBounds!.height, preview.captureBlockArea!.height * settings.frameDesign!.captureBlockHeights![frame]! / 100);
    near(context(canvas).ops.filter(op => op.kind === 'fillRect').at(-1)!.args[3], preview.captureBlockBounds!.height * plan.geometry.height);
    return { camera, film, lens, preview };
  };
  const base = await render(settings);
  const inactiveSignature = { styles: { lens: { color: '#ee0033' } } };
  const raised = { ...settings, frameDesign: { ...settings.frameDesign, footerLayout: inactiveSignature,
    decorationStyles: { ...settings.frameDesign?.decorationStyles,
    camera: { size: 200 }, lens: { font: 'serif', weight: 700, size: 125, color: '#335577' } as const } } };
  const enlarged = await render(raised);
  near(size(enlarged.camera), size(base.camera) * 2);
  near(size(enlarged.film), size(base.film));
  near(enlarged.preview.elements.find(item => item.id === 'logo')!.box.height,
    base.preview.elements.find(item => item.id === 'logo')!.box.height);
  assert.deepEqual(enlarged.preview.elements.find(item => item.id === 'caption'),
    base.preview.elements.find(item => item.id === 'caption'));
  const three = await render({ ...raised, frameDesign: { ...raised.frameDesign, fields: ['camera', 'lens', 'film'] } }, true);
  assert.equal(three.lens!.fill, '#335577');
  assert.match(three.lens!.font, /^700 .*Georgia/);
  near(size(three.lens!), size(base.camera) * 1.25);
  const tight = await render({ ...raised, frameDesign: { ...raised.frameDesign, captureBlockHeights: { [frame]: 25 } } });
  assert.ok(size(tight.camera) < size(enlarged.camera));
  near(size(tight.film), size(enlarged.film));
  const fitted = tight.preview.elements.find(item => item.id === 'camera')!;
  assert.equal(tight.preview.captureBlockFitLimit, 'height');
  assert.equal(fitted.sizeFitted, true);
  near(fitted.fittedSize!, size(tight.camera) * 100 / size(base.camera));
});

test('explicit basic capture retains the fixed box without a separator and styles the lens only inside the block', async () => {
  environment();
  const edit = { ...initialEdit, frame: 'white' as const, caption: '', filmName: 'Kodak Verita 200D',
    captureFields: ['camera', 'lens'] as const,
    frameDesign: { captureBlock: true as const, captureBlockHeights: { white: 75 }, whiteLogo: 'nikon' as const,
      footerHeights: { white: 24 }, separator: false,
      decorationStyles: { lens: { font: 'serif' as const, weight: 700 as const, size: 150, color: '#335577' } } },
  };
  const width = 1200, height = 900, data = { ...metadata, camera: 'Nikon F5', lens: 'Nikkor 50mm' };
  const render = async (grouped: boolean) => {
    const design = { ...edit.frameDesign, captureBlockPositions: { white: { x: 1, y: 1 } } };
    if (!grouped) Reflect.deleteProperty(design, 'captureBlock');
    const settings = { ...edit, captureFields: [...edit.captureFields], frameDesign: design };
    const geometry = frameGeometry(width, height, settings, Infinity, data);
    const canvas = new Canvas();
    Object.assign(canvas, { width: geometry.width, height: geometry.height });
    const capture: FramePreviewCapture = { lines: [] };
    const result = await finishBasicFrame(canvas.ctx as unknown as CanvasRenderingContext2D, geometry, width, height, settings, data, undefined, capture);
    return { capture, ops: texts(result), geometry };
  };
  const on = await render(true), off = await render(false);
  const { captureBlockBounds: box, captureBlockArea: area } = on.capture.footerLayout!;
  near(box!.height, area!.height * .75);
  near(box!.x + box!.width, area!.x + area!.width);
  near(box!.y + box!.height, area!.y + area!.height);
  const lens = on.ops.find(op => op.args[0] === data.lens)!;
  assert.equal(lens.fill, '#335577');
  assert.match(lens.font, /^700 .*Georgia/);
  assert.ok(off.ops.every(op => op.fill !== '#335577'));
  assert.deepEqual(on.geometry, off.geometry);
});
