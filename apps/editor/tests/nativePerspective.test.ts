import test from 'node:test';
import assert from 'node:assert/strict';
import { compositionOf, withPerspective, withAngle, withNativeCrop, cropToRatio, rotateNative, nativeToOutput, outputToNative, orientedSize, validNativeCrop, createNativeMask, radialOutline } from '../src/nativeComposition.ts';
import { perspectivePoint, validatePerspective, validPerspectiveCrop } from '../src/nativePerspective.ts';
import { initialNativeSettings, serializeNativeSettings, parseNativeSettings, nativeColorRecipe, applyNativeColorRecipe, neutralNativeSettings } from '../src/nativeSettings.ts';
import type { NativeSettings } from '../src/nativeSettings';
import { NativeBrushGesture, brushInputPoint, validateNativeBrushRender } from '../src/nativeBrush.ts';
import { brushMaskAlpha } from '../src/brushTool.ts';
import { emptyHistory, recordEdit, travelHistory } from '../src/editHistory.ts';
import { brushSettings, brushFramePhoto, fixturePng } from './fixtures/frameBrushFixture.ts';
import { brushSession } from './helpers/brushSession.ts';
import { validateWorkspaceSnapshot, writeWorkspaceFile, readWorkspaceFile } from '../src/workspaceDocument.ts';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 2e-10, `${a} != ${b}`);
const equalPoint = (a: { x: number; y: number }, b: { x: number; y: number }) => { close(a.x, b.x); close(a.y, b.y); };
test('neutral perspective is an exact no-op for v1-v4 and does not introduce saved bytes', () => {
  for (const version of [1, 2, 3, 4] as const) {
    const value = { ...initialNativeSettings(), version }, before = serializeNativeSettings(value);
    assert.equal(withPerspective(value, { horizontal: 0, vertical: 0 }, 96, 64), value);
    assert.equal(serializeNativeSettings(value), before);
    assert.equal(serializeNativeSettings(parseNativeSettings(before)), before);
  }
  const p = { x: .123, y: .876 };
  assert.equal(perspectivePoint(p, { horizontal: 0, vertical: 0 }, { width: 96, height: 64 }), p);
});

test('fixed corner example and inverse match the defined projective transform', () => {
  const perspective = { horizontal: 25, vertical: -25 }, size = { width: 100, height: 100 };
  // At (1,0), centered=(1,-1), denominator=1.5.
  const q = perspectivePoint({ x: 1, y: 0 }, perspective, size);
  equalPoint(q, { x: 5 / 6, y: 1 / 6 });
  equalPoint(perspectivePoint(q, perspective, size, true), { x: 1, y: 0 });
  equalPoint(perspectivePoint({ x: .5, y: .5 }, perspective, size), { x: .5, y: .5 });
});

test('all signs, rotation, flips, angles and narrow images fit without blank pixels and round-trip', () => {
  for (const [width, height] of [[96, 64], [65, 97], [8192, 13], [2, 19], [2, 2]])
    for (const horizontal of [-25, 0, 25]) for (const vertical of [-25, 0, 25])
      for (const angle of [-45, 0, 45]) for (const rotation of [0, 90, 180, 270] as const) {
        const start = withAngle({ ...initialNativeSettings(), version: 2,
          composition: { ...compositionOf(initialNativeSettings()), rotation } }, angle, width, height);
        const next = withPerspective(start, { horizontal, vertical }, width, height);
        for (const flipX of [false, true]) for (const flipY of [false, true]) {
          const value = { ...next, composition: { ...compositionOf(next), flipX, flipY } };
          assert.ok(validNativeCrop(value.composition, orientedSize(value, width, height)));
          for (const x of [0, .19, .5, .81, 1]) for (const y of [0, .27, .5, .73, 1]) {
            const source = outputToNative(value, { x, y }, width, height);
            assert.ok(source.x >= -1e-9 && source.y >= -1e-9 && source.x <= 1 + 1e-9 && source.y <= 1 + 1e-9);
            equalPoint(nativeToOutput(value, source, width, height), { x, y });
          }
        }
      }
});

test('invalid values, singular denominators, invalid crops and overflows reject without mutation', () => {
  const base = initialNativeSettings(), size = { width: 96, height: 64 };
  for (const n of [NaN, Infinity, -Infinity, 25.0001, -25.0001, Number.MAX_VALUE]) {
    assert.throws(() => withPerspective(base, { horizontal: n, vertical: 0 }, 96, 64));
    assert.throws(() => validatePerspective({ horizontal: 0, vertical: n }));
  }
  for (const bad of [null, {}, { horizontal: 1 }, { horizontal: 0, vertical: 0, x: 0 }]) assert.throws(() => validatePerspective(bad as any));
  assert.throws(() => perspectivePoint({ x: 2.5, y: .5 }, { horizontal: 25, vertical: 0 }, { width: 100, height: 100 }, true));
  assert.throws(() => perspectivePoint({ x: Number.MAX_VALUE, y: Number.MAX_VALUE }, { horizontal: 25, vertical: 25 }, size));
  for (const n of [0, -1, 1.5, NaN, Infinity, 8193]) assert.throws(() => perspectivePoint({ x: 0, y: 0 }, undefined, { width: n, height: 10 }));
  const c = { ...compositionOf(base), perspective: { horizontal: 25, vertical: 25 } };
  assert.equal(validPerspectiveCrop(c, size), false);
  for (const x0 of [NaN, Infinity, -1, 1]) assert.equal(validPerspectiveCrop({ ...c, crop: { ...c.crop, x0 } }, size), false);
  assert.equal(withPerspective(base, { horizontal: 25, vertical: 25 }, 1, 1), base);
});

test('custom crop, angle and all three mask shapes remain on their original photo coordinates', () => {
  const base = withNativeCrop(brushSettings(), { x0: .3, y0: .3, x1: .7, y1: .7 }, 120, 80);
  base.masks!.push({ ...createNativeMask(base, 'linear', 120, 80), id: 3 });
  const before = structuredClone(base), next = withPerspective(base, { horizontal: 25, vertical: -25 }, 120, 80);
  assert.deepEqual(next.composition!.crop, base.composition!.crop);
  assert.equal(next.composition!.angle, base.composition!.angle);
  assert.equal(next.masks, base.masks);
  assert.deepEqual(base, before);
  const turned = rotateNative(next);
  for (const p of [{ x: .3, y: .4 }, { x: .5, y: .5 }, { x: .8, y: .7 }]) {
    const old = nativeToOutput(next, p, 120, 80);
    equalPoint(nativeToOutput(turned, { x: 1 - p.y, y: p.x }, 120, 80), { x: 1 - old.y, y: old.x });
  }
  for (const value of [turned, withAngle(next, -45, 120, 80), cropToRatio(next, 120, 80, 1),
    withNativeCrop(next, { x0: 0, y0: 0, x1: 1, y1: 1 }, 120, 80)]) {
    assert.ok(validNativeCrop(compositionOf(value), orientedSize(value, 120, 80)));
    validateNativeBrushRender(value, 120, 80);
  }
  const large = { ...next.masks![0], shape: { kind: 'radial' as const, center: { x: .5, y: .5 }, rx: 2, ry: 2, angle: 0, feather: 50 } };
  assert.doesNotThrow(() => radialOutline(next, large, 120, 80));
});

test('brush input maps through inverse perspective and new strokes retain v5', () => {
  const value = withPerspective(brushSettings(), { horizontal: -25, vertical: 20 }, 120, 80);
  const view = { photo: { left: 10, top: 20, width: 500, height: 400 }, clip: { left: 10, top: 20, width: 500, height: 400 } };
  const down = { pointerId: 1, clientX: 260, clientY: 220, isPrimary: true, button: 0 };
  equalPoint(brushInputPoint(value, 120, 80, view, down)!, outputToNative(value, { x: .5, y: .5 }, 120, 80));
  assert.equal(brushInputPoint(value, 120, 80, view, { ...down, clientX: -1 }), null);
  const gesture = new NativeBrushGesture(value, 'photo', 120, 80, view, 2,
    { size: .05, feather: 50, flow: 100, density: 100, erase: false }, down);
  gesture.move({ ...down, clientX: 280 });
  const result = gesture.finish(value, 'photo');
  assert.equal(result.version, 5); assert.deepEqual(result.composition, value.composition);
  assert.equal(result.masks![1].shape.kind === 'brush' && result.masks![1].shape.strokes.length, 3);
  const alpha = brushMaskAlpha(result, 2, 120, 80, 64, 48);
  assert.ok(alpha.some(n => n > 0)); assert.ok(alpha.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
});

test('undo/redo and color recipe transfer preserve perspective and masks', () => {
  const before = brushSettings(), next = withPerspective(before, { horizontal: 20, vertical: -10 }, 120, 80);
  const history = recordEdit(emptyHistory<NativeSettings>(), before, next);
  const undo = travelHistory(history, next, 'undo'), redo = travelHistory(undo.history, undo.value, 'redo');
  assert.deepEqual(undo.value, before); assert.deepEqual(redo.value, next);
  assert.deepEqual(neutralNativeSettings(next).composition, next.composition);
  const recipe = nativeColorRecipe({ ...next, controls: { 'light.exposure': 1 } });
  assert.equal(recipe.version, 1); assert.equal(recipe.composition, undefined); assert.equal(recipe.masks, undefined);
  const applied = applyNativeColorRecipe(next, recipe);
  assert.equal(applied.version, 5); assert.deepEqual(applied.composition, next.composition); assert.deepEqual(applied.masks, next.masks);
});

test('a full v5 recipe transfers only color without promoting a legacy workspace', async () => {
  const photo = brushFramePhoto(), session = brushSession(), png = fixturePng();
  session.register(photo.src, png); session.register(photo.original!.src, png);
  const before = photo.edit.native;
  const source = withPerspective({ ...before, controls: { 'light.exposure': 1 }, treatment: 'bw' }, { horizontal: 20, vertical: -15 }, 120, 80);
  const full = parseNativeSettings(serializeNativeSettings(source));
  photo.edit.native = applyNativeColorRecipe(before, full);
  assert.deepEqual(photo.edit.native, { ...before, controls: full.controls, treatment: 'bw' });
  assert.deepEqual(applyNativeColorRecipe(initialNativeSettings(), full), nativeColorRecipe(full));
  const { snapshot } = await session.capture([photo], photo.id);
  assert.equal(snapshot.version, 6);
});

test('only an explicit v5 edit emits workspace v7; file reopen preserves all settings and source bytes', async () => {
  const photo = brushFramePhoto(), session = brushSession(), png = fixturePng();
  session.register(photo.src, png); session.register(photo.original!.src, png);
  const old = await session.capture([photo], photo.id);
  assert.equal(old.snapshot.version, 6);
  photo.edit.native = withPerspective(photo.edit.native, { horizontal: 20, vertical: -15 }, 120, 80);
  const doc = await session.capture([photo], photo.id);
  assert.equal(doc.snapshot.version, 7);
  const file = await writeWorkspaceFile(doc.snapshot, doc.assets), reopened = await readWorkspaceFile(file);
  assert.deepEqual(reopened.snapshot, doc.snapshot);
  assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
  for (const [key, blob] of doc.assets) assert.deepEqual(await reopened.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  for (const version of [1, 2, 3, 4, 5, 6]) assert.throws(() => validateWorkspaceSnapshot({ ...doc.snapshot, version }));
  for (const version of [1, 2, 3, 4]) assert.throws(() => serializeNativeSettings({ ...photo.edit.native, version } as NativeSettings));
  assert.equal(serializeNativeSettings(parseNativeSettings(serializeNativeSettings(photo.edit.native))), serializeNativeSettings(photo.edit.native));
  const zero = withPerspective(photo.edit.native, { horizontal: 0, vertical: 0 }, 120, 80);
  assert.deepEqual(zero.masks, photo.edit.native.masks); assert.equal(zero.version, 5);
});
