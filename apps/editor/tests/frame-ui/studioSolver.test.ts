import './mockLogos.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { projectFrameRect } from '../../src/frame-ui/geometry.ts';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture.ts';
import { paintSolverDecorations, planSolverFrame } from '../../src/frame-ui/solverCanvas.ts';
import type { SolverCanvasPayload } from '../../src/frame-ui/solverCanvas.ts';
import type { DesignFrameSettings, FrameDesign } from '../../src/frame-ui/settings.ts';
import { studioPatch } from '../../src/frame-ui/studio.ts';
import type { StudioOptions } from '../../src/frame-ui/studio.ts';
import { Canvas, installCanvas, rasterizeSolverText } from '../fixtures/frame16Canvas.mjs';

const globals = ['document', 'Image', 'ImageData', 'OffscreenCanvas'] as const;
const originals = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
beforeEach(installCanvas);
afterEach(() => globals.forEach((name, i) => {
  const original = originals[i];
  if (original) Object.defineProperty(globalThis, name, original);
  else Reflect.deleteProperty(globalThis, name);
}));

const width = 1200, height = 800;
const editFor = (frame: DesignFrameSettings['frame'], design: FrameDesign = {}): DesignFrameSettings => ({
  frame, frameWidth: 6, caption: 'SEOUL', frameDesign: { layoutRevision: 1, ...design },
});
const change = (edit: DesignFrameSettings, options: StudioOptions) => ({ ...edit, ...studioPatch(edit, options) });
const plan = async (edit: DesignFrameSettings, maxEdge = Infinity) => (await planSolverFrame(width, height, edit, undefined, maxEdge)).solver;
const line = (plan: SolverCanvasPayload, role: SolverCanvasPayload['layout']['text'][number]['role']) => {
  const line = plan.layout.text.find(line => line.role === role);
  assert.ok(line, role);
  return line;
};
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, String(actual) + ' != ' + expected);

test('absent and parked studio settings produce the same plan and synthetic decoration pixels for all five presets and the cover', async () => {
  for (const frame of ['white', 'instant', 'gallery', 'exif-bar', 'split-signature', 'magazine'] as const) {
    const edit = editFor(frame, { fields: [], author: 'Lee' });
    const otherFrame = frame === 'magazine' ? 'white' : 'magazine';
    const parked = { ...edit, frameDesign: { ...edit.frameDesign, studio: { [otherFrame]: { paperColor: '#121212', subtitle: 'Parked' } } } };
    const original = await plan(edit, 480), active = await plan(parked, 480);
    assert.deepEqual(active, original, frame);
    const pixels = async (edit: DesignFrameSettings, solver: SolverCanvasPayload) => {
      const canvas = rasterizeSolverText(new Canvas(), [32, 64, 96, 255]);
      canvas.width = solver.geometry.width;
      canvas.height = solver.geometry.height;
      await paintSolverDecorations(canvas.ctx as unknown as CanvasRenderingContext2D, solver, edit);
      assert.ok(canvas.data.some(Boolean));
      return canvas.data;
    };
    assert.deepEqual(await pixels(parked, active), await pixels(edit, original), frame);
  }
});

test('signature templates use one row, two sides, a centered stack, two rows and region-based free positioning', async () => {
  for (const frame of ['exif-bar', 'split-signature'] as const) {
    const edit = editFor(frame, { author: 'Lee', logo: 'canon', fields: [] });
    const single = await plan(change({ ...edit, caption: 'SEOUL\nNIGHT' }, { signature: 'line' }));
    assert.equal(line(single, 'caption').text, 'SEOUL NIGHT');
    near(line(single, 'caption').baselineY, line(single, 'author').baselineY);
    assert.equal(single.layout.slots.caption?.y, single.layout.slots.logo?.y);
    const split = await plan(change(edit, { signature: 'split' }));
    const flipped = await plan(change(edit, { signature: 'split', flip: true }));
    assert.equal(line(split, 'caption').anchor.x, 'left');
    assert.equal(line(flipped, 'caption').anchor.x, 'right');
    assert.ok(line(split, 'caption').ink.x < split.layout.logo!.ink.x);
    assert.ok(line(flipped, 'caption').ink.x > flipped.layout.logo!.ink.x);

    const center = await plan(change(edit, { signature: 'center' }));
    const title = line(center, 'caption').block, author = line(center, 'author').block;
    near(title.x + title.width / 2, width / 2);
    near(author.x + author.width / 2, width / 2);
    assert.ok(title.y < author.y);
    const double = await plan(change(edit, { signature: 'double' }));
    assert.ok(double.layout.slots.caption!.y < double.layout.slots.filmName!.y);
    const free = await plan(change(editFor(frame, { regionPositions: { [frame]: { caption: { x: .83, y: .72 } } } }), { signature: 'free' }));
    const place = line(free, 'caption').block, delta = free.regionOffsets.caption!;
    near(place.x + delta.x, free.region.x + (free.region.width - place.width) * .83);
    near(place.y + delta.y, free.region.y + (free.region.height - place.height) * .72);
  }
});

test('paper color drives inherited contrast and print alignment keeps a saved caption override', async () => {
  for (const frame of ['white', 'instant', 'gallery', 'exif-bar', 'split-signature'] as const) {
    const edit = editFor(frame, { author: 'Lee' });
    const left = await plan(change(edit, { paperColor: '#112233', printAlign: 'left' }));
    const right = await plan(change(edit, { paperColor: '#eeeedd', printAlign: 'right' }));
    assert.equal(left.background, '#112233');
    assert.equal(left.textColor, '#ffffff');
    assert.equal(right.textColor, '#202020');
    assert.equal(line(left, 'caption').anchor.x, 'left');
    assert.ok(line(left, 'caption').x < line(right, 'caption').x);
    const override = await plan(change({ ...edit, captionAlign: 'center',
      frameDesign: { ...edit.frameDesign, textColor: '#010203' } }, { printAlign: 'right', paperColor: '#112233' }));
    assert.equal(override.textColor, '#010203');
    assert.equal(line(override, 'caption').anchor.x, 'center');
  }
});

test('signature logo gap and divider style reach ordinary and fixed-block plans and paint', async () => {
  const options: StudioOptions = { signature: 'line', logoGap: 30, divider: true,
    dividerColor: '#a13048', dividerWidth: 6, dividerLength: 50 };
  for (const grouped of [false, true]) {
    const edit = editFor('split-signature', { logo: 'canon', fields: ['camera'], cameraLabel: 'Canon',
      ...(grouped && { captureBlock: true, captureBlockHeights: { 'split-signature': 70 } }) });
    const custom = change(edit, options);
    const half = await plan(custom), full = await plan(change(edit, { ...options, dividerLength: 100 }));
    const divider = (grouped ? half.captureDivider : half.divider)!;
    const fullDivider = (grouped ? full.captureDivider : full.divider)!;
    assert.ok(divider && fullDivider);
    near(divider.width, 6);
    near(divider.height, fullDivider.height / 2);
    near(divider.y + divider.height / 2, fullDivider.y + fullDivider.height / 2);
    const logo = half.explicitLogoBounds ?? projectFrameRect(half.layout.logo!.ink, half.projection);
    near(line(half, 'camera').ink.x - logo.x - logo.width, height * .030);
    if (grouped) {
      const flipped = await plan(change(edit, { ...options, flip: true }));
      const flippedDivider = flipped.captureDivider!, flippedLogo = flipped.layout.logo!.ink;
      assert.ok(flippedLogo.x > flippedDivider.x + flippedDivider.width);
      near(flippedLogo.x - line(flipped, 'camera').ink.x - line(flipped, 'camera').ink.width, height * .030);
    }
    const band = rasterizeSolverText(new Canvas(), [32, 64, 96, 255]);
    band.width = half.geometry.width;
    band.height = half.geometry.height - Math.floor(half.decorationBounds.y);
    const top = Math.floor(half.decorationBounds.y);
    band.ctx.translate(0, -top);
    await paintSolverDecorations(band.ctx as unknown as CanvasRenderingContext2D, half, custom);
    const sample = (Math.ceil(divider.x) + (Math.ceil(divider.y) - top) * band.width) * 4;
    assert.deepEqual([...band.data.slice(sample, sample + 4)], [161, 48, 72, 255]);
    const hidden = await plan(change(edit, { ...options, divider: false }));
    assert.equal(hidden.divider ?? hidden.captureDivider, undefined);
  }
});

test('magazine separately sizes the subtitle and heading and retains existing position, logo and paint colors', async () => {
  const edit = { ...editFor('magazine', { fields: [], logo: 'canon', author: 'Lee',
    slotStyles: { caption: { size: 75, color: '#abcdef' } }, regionPositions: { magazine: { caption: { x: .8, y: .1 } } } }),
    caption: 'X', captionSize: 70 };
  const original = await plan(edit);
  const defaultSubtitle = await plan(change(edit, { subtitle: 'Summer' }));
  const custom = change(edit, { subtitle: 'Summer', headingSize: 50, subtitleSize: 150, shadow: true });
  const result = await plan(custom);
  near(line(original, 'caption').fontSize, height * .12 * .75);
  near(line(result, 'caption').fontSize, height * .12 * .5);
  near(line(defaultSubtitle, 'subtitle').fontSize, height * .036);
  near(line(result, 'subtitle').fontSize, height * .036 * 1.5);
  assert.equal(line(result, 'subtitle').text, 'Summer');
  assert.equal(line(result, 'caption').text, 'X');
  assert.deepEqual(result.layout.logo, original.layout.logo);
  assert.deepEqual(result.geometry, original.geometry);
  const title = line(result, 'caption').block, delta = result.regionOffsets.caption!;
  near(title.x + delta.x, (width - title.width) * .8);
  near(title.y + delta.y, (height - title.height) * .1);
  const canvas = new Canvas();
  const ctx = canvas.ctx as unknown as CanvasRenderingContext2D;
  ctx.scale = () => {};
  const strokes: { text: string; color: string; blur: number }[] = [];
  ctx.fillText = text => { strokes.push({ text, color: ctx.fillStyle as string, blur: ctx.shadowBlur }); };
  const capture: FramePreviewCapture = { lines: [] };
  await paintSolverDecorations(ctx, result, custom, capture, 2);
  assert.deepEqual(strokes.filter(({ text }) => text !== 'Lee'), ['X', 'Summer'].map(text =>
    ({ text, color: '#abcdef', blur: result.shadow! * 2 })));
  assert.ok(capture.lines.some(entry => entry.text === 'Summer'));
  assert.equal((await plan(change(edit, { subtitle: ' ', shadow: false }))).layout.text.some(line => line.role === 'subtitle'), false);
});
