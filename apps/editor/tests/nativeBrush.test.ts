import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeBrushGesture, brushInputPoint, brushRadiusFromCss, validateNativeBrushRender } from '../src/nativeBrush.ts';
import { compositionOf, nativeToOutput, rotateNative, withAngle, withComposition, withNativeCrop, createNativeMask } from '../src/nativeComposition.ts';
import { initialNativeSettings, serializeNativeSettings, parseNativeSettings, setNativeControl, nativeColorRecipe, applyNativeColorRecipe } from '../src/nativeSettings.ts';
import type { NativeSettings, NativeBrushStroke } from '../src/nativeSettings';
import { readWorkspaceFile, writeWorkspaceFile, validateWorkspaceSnapshot } from '../src/workspaceDocument.ts';
import type { WorkspaceSnapshot } from '../src/workspaceDocument';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const rect = { left: 10, top: 20, width: 400, height: 200 };
const view = { photo: rect, clip: rect };
const options = { size: .04, feather: 25, flow: 80, density: 100, erase: false };
const down = { pointerId: 7, isPrimary: true, button: 0, clientX: 170, clientY: 100 };
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);
function brush(value = initialNativeSettings()) {
  return new NativeBrushGesture(value, 'photo-a', 200, 100, view, null, options, down).finish(value, 'photo-a');
}
function strokes(value: NativeSettings): NativeBrushStroke[] {
  const shape = value.masks!.at(-1)!.shape;
  assert.equal(shape.kind, 'brush');
  if (shape.kind !== 'brush') throw new Error();
  return shape.strokes;
}

test('gesture commits once, keeps the source and old masks, ignores other pointers and stationary samples', () => {
  const base = initialNativeSettings(); base.version = 2;
  base.masks = [createNativeMask(base, 'radial', 200, 100), { ...createNativeMask(base, 'linear', 200, 100), id: 2 }];
  const bytes = serializeNativeSettings(base), frozen = structuredClone(base);
  const draft = new NativeBrushGesture(base, 'photo-a', 200, 100, view, null, options, down);
  draft.move(down); draft.move({ ...down, pointerId: 8, clientX: 250 }); draft.move({ ...down, clientX: 210 });
  assert.deepEqual(base, frozen); assert.equal(serializeNativeSettings(base), bytes);
  const result = draft.finish(base, 'photo-a');
  assert.equal(result.version, 4); assert.equal(strokes(result)[0].points.length, 2);
  assert.deepEqual(result.masks!.slice(0, 2), base.masks); assert.equal(result.masks![2].id, 3);
  assert.throws(() => draft.finish(base, 'photo-a'));
});

test('cancel, changed photo, changed settings and nonprimary starts never commit a draft', () => {
  const base = initialNativeSettings();
  const start = () => new NativeBrushGesture(base, 'photo-a', 200, 100, view, null, options, down);
  const cancelled = start(); cancelled.cancel(); assert.throws(() => cancelled.finish(base, 'photo-a'));
  assert.throws(() => start().finish(base, 'photo-b'));
  assert.throws(() => start().finish(setNativeControl(base, 'light.exposure', 1), 'photo-a'));
  for (const patch of [{ isPrimary: false }, { button: 2 }, { clientX: -1 }])
    assert.throws(() => new NativeBrushGesture(base, 'photo-a', 200, 100, view, null, options, { ...down, ...patch }));
  assert.deepEqual(base, initialNativeSettings());
});

test('leaving/reentering the visible photo starts a new segment without painting a connecting line', () => {
  const base = initialNativeSettings(), draft = new NativeBrushGesture(base, 'photo-a', 200, 100, view, null, options, down);
  draft.move({ ...down, clientX: -30 }); draft.move({ ...down, clientX: 300 });
  const result = draft.finish(base, 'photo-a');
  assert.equal(strokes(result).length, 2); assert.ok(strokes(result).every(s => s.points.length === 1));
  const eraser = new NativeBrushGesture(result, 'photo-a', 200, 100, view, result.masks![0].id, { ...options, erase: true }, down);
  assert.equal(strokes(eraser.finish(result, 'photo-a')).at(-1)!.erase, true);
  assert.throws(() => new NativeBrushGesture(base, 'photo-a', 200, 100, view, null, { ...options, erase: true }, down));
});

test('fit and panned 1:1 CSS/DPI coordinates land on the same subject under crop, turns, flips and free angle', () => {
  for (const rotation of [0, 90, 180, 270] as const) for (const flipX of [false, true]) for (const flipY of [false, true]) for (const angle of [-20, 0, 17]) {
    let value = withComposition(initialNativeSettings(), { rotation, flipX, flipY, crop: { x0: .2, y0: .2, x1: .8, y1: .8 } });
    value = withAngle(value, angle, 200, 100);
    const subject = { x: .43, y: .51 }, output = nativeToOutput(value, subject, 200, 100);
    for (const ratio of [1, 1.5, 2]) {
      const photo = { left: -240 / ratio, top: -70 / ratio, width: 1000 / ratio, height: 600 / ratio };
      const clip = { left: 0, top: 0, width: 600 / ratio, height: 450 / ratio };
      const sample = { pointerId: 7, clientX: photo.left + output.x * photo.width, clientY: photo.top + output.y * photo.height };
      const result = brushInputPoint(value, 200, 100, { photo, clip }, sample)!;
      assert.ok(result); close(result.x, subject.x); close(result.y, subject.y);
      const size = brushRadiusFromCss(value, 200, 100, photo, 10 / ratio);
      close(size, brushRadiusFromCss(value, 200, 100, { ...photo, width: 1000 }, 10));
    }
    const result = brushInputPoint(value, 200, 100, view, { ...down, clientX: rect.left + output.x * rect.width, clientY: rect.top + output.y * rect.height })!;
    close(result.x, subject.x); close(result.y, subject.y);
  }
});

test('brush points follow quarter turns; crop, angle, flips and look application preserve version and strokes', () => {
  const base = brush(), frozen = structuredClone(base), original = strokes(base)[0].points[0];
  const turned = rotateNative(base), after = strokes(turned)[0].points[0];
  close(after.x, 1 - original.y); close(after.y, original.x);
  let back = turned; for (let i = 0; i < 3; i++) back = rotateNative(back);
  close(strokes(back)[0].points[0].x, original.x); close(strokes(back)[0].points[0].y, original.y);
  for (const next of [withAngle(base, 12, 200, 100), withNativeCrop(base, { x0: .1, y0: .1, x1: .9, y1: .9 }, 200, 100),
    withComposition(base, { ...compositionOf(base), flipX: true }), setNativeControl(base, 'light.exposure', 1),
    applyNativeColorRecipe(base, initialNativeSettings())]) {
    assert.equal(next.version, 4); assert.deepEqual(next.masks, base.masks); serializeNativeSettings(next);
  }
  assert.equal(nativeColorRecipe(base).masks, undefined); assert.deepEqual(base, frozen);
});

test('strict brush wire rejects old versions, missing/extra fields, invalid numbers and count/work limits', () => {
  const valid = brush(); assert.deepEqual(parseNativeSettings(serializeNativeSettings(valid)), valid);
  for (const version of [1, 2, 3]) assert.throws(() => serializeNativeSettings({ ...valid, version } as NativeSettings));
  for (const patch of [{ size: 0 }, { size: .251 }, { size: NaN }, { feather: 101 }, { flow: -1 }, { density: 101 }, { erase: 1 },
    { auto_mask: true }, { pressure: [1] }, { points: [] }, { points: [{ x: -1, y: .5 }] }, { points: [[.5, .5]] }]) {
    const changed = structuredClone(valid); Object.assign(strokes(changed)[0], patch); assert.throws(() => serializeNativeSettings(changed));
  }
  const pointLimit = structuredClone(valid); strokes(pointLimit)[0].points = Array.from({ length: 1025 }, () => ({ x: .5, y: .5 }));
  assert.throws(() => serializeNativeSettings(pointLimit));
  const sparse = structuredClone(valid); strokes(sparse)[0].points = new Array(3); assert.throws(() => serializeNativeSettings(sparse));
  const strokeLimit = structuredClone(valid); strokes(strokeLimit).push(...Array.from({ length: 64 }, () => structuredClone(strokes(valid)[0])));
  assert.throws(() => serializeNativeSettings(strokeLimit));
  const expensive = structuredClone(valid); strokes(expensive)[0].size = .25;
  strokes(expensive)[0].points = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 0 }];
  assert.throws(() => validateNativeBrushRender(expensive, 4000, 3000), /렌더 한도/);
  const thin = structuredClone(valid); strokes(thin)[0].size = .001;
  assert.throws(() => validateNativeBrushRender(thin, 200, 100), /1pixel/);
});

test('point budget is aggregate, accepts the boundary, and cancels a gesture that would exceed it', () => {
  const base = brush(); strokes(base)[0].points = Array.from({ length: 1023 }, () => ({ x: .5, y: .5 }));
  const atLimit = new NativeBrushGesture(base, 'photo-a', 200, 100, view, base.masks![0].id, options, down);
  const saved = atLimit.finish(base, 'photo-a');
  assert.equal(strokes(saved).reduce((n, s) => n + s.points.length, 0), 1024);
  const overLimit = new NativeBrushGesture(base, 'photo-a', 200, 100, view, base.masks![0].id, options, down);
  assert.throws(() => overLimit.move({ ...down, clientX: 200 }), /1,024/);
  assert.throws(() => overLimit.finish(base, 'photo-a'), /종료/);
  assert.equal(strokes(base).length, 1); assert.equal(strokes(base)[0].points.length, 1023);
});

test('workspace save/reopen/resave preserves strokes, other masks and embedded source bytes', async () => {
  const base = brush(), source = new Blob([rgbPng(200, 100, 8, () => [64, 64, 64])], { type: 'image/png' });
  const snapshot: WorkspaceSnapshot = { format: 'photoframe-workspace', version: 5, selectedId: 'photo-a', photos: [{
    id: 'photo-a', name: 'synthetic.png', width: 200, height: 100, engine: 'lightcraft', assetKey: 'original-a',
    original: { assetKey: 'original-a', width: 200, height: 100 }, edit: { frame: 'none', frameWidth: 8, caption: '', native: base },
  }] };
  const file = await writeWorkspaceFile(snapshot, new Map([['original-a', source]])), loaded = await readWorkspaceFile(file);
  assert.deepEqual(loaded.snapshot, snapshot);
  assert.deepEqual(await loaded.assets.get('original-a')!.arrayBuffer(), await source.arrayBuffer());
  assert.deepEqual(await (await writeWorkspaceFile(loaded.snapshot, loaded.assets)).arrayBuffer(), await file.arrayBuffer());
  const unsafe = structuredClone(snapshot); unsafe.photos[0].edit.native.composition = { rotation: 0, flipX: false, flipY: false, angle: 20, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } };
  assert.throws(() => validateWorkspaceSnapshot(unsafe));
});
