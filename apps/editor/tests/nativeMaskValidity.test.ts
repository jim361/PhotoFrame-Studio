import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compositionOf, createNativeMask, orientedSize, outputToNative, validNativeCrop, withNativeCrop, withPerspective } from '../src/nativeComposition.ts';
import { initialNativeSettings, serializeNativeSettings } from '../src/nativeSettings.ts';
import type { NativeMask, NativeSettings } from '../src/nativeSettings.ts';
import { validateNativeBrushRender } from '../src/nativeBrush.ts';
import { validateWorkspaceSnapshot } from '../src/workspaceDocument.ts';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

await init({ module_or_path: await readFile(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const source = rgbPng(96, 64, 16, (x: number, y: number) => [10000 + x * 113, 12000 + y * 137, 9000 + x * 51 + y * 61]);
const adjust = { exposure: .25, contrast: 0, saturation: 0, amount: 100 };
function snapshot(native: NativeSettings) {
  return { format: 'photoframe-workspace', version: native.version === 5 ? 7 : 2, selectedId: 'p', photos: [{
    id: 'p', name: 'small.png', width: 1, height: 1, assetKey: 'working', engine: 'lightcraft',
    original: { assetKey: 'original', width: 96, height: 64 },
    edit: { frame: 'none', frameWidth: 6, caption: '', native },
  }] };
}
function render(photo: LightCraftPhoto, value: NativeSettings) {
  const output = photo.export_encoded(serializeNativeSettings(value), '{"format":"png16"}');
  try { return Buffer.from(output.take_bytes()); } finally { output.free(); }
}
function thin() {
  let value = withPerspective(initialNativeSettings(), { horizontal: 25, vertical: 0 }, 96, 64);
  for (const delta of [{ x0: .4, x1: .6 }, { y0: .5 - .5 / 64, y1: .5 + .5 / 64 }, { x0: .1, x1: .3 }]) {
    value = withNativeCrop(value, { ...compositionOf(value).crop, ...delta }, 96, 64);
  }
  return value;
}

test('a safe perspective crop cannot create a source-short linear mask or mutate the existing edit', () => {
  const value = thin(), before = serializeNativeSettings(value), photo = new LightCraftPhoto(source);
  try {
    assert.ok(validNativeCrop(compositionOf(value), orientedSize(value, 96, 64)));
    const start = outputToNative(value, { x: .5, y: 0 }, 96, 64), end = outputToNative(value, { x: .5, y: 1 }, 96, 64);
    const length = Math.hypot((end.x - start.x) * 96, (end.y - start.y) * 64);
    assert.ok(Math.abs(length - .8695652173913011) < 1e-12);
    const output = render(photo, value);
    assert.throws(() => createNativeMask(value, 'linear', 96, 64), /1pixel/);
    assert.equal(serializeNativeSettings(value), before);
    assert.deepEqual(render(photo, value), output);
  } finally { photo.free(); }
});

test('all saved mask sizes match the real engine at one pixel across legacy versions, rotation and flips', () => {
  const photo = new LightCraftPhoto(source);
  let checked = 0;
  try {
    for (const version of [2, 3, 4, 5] as const) for (const rotation of [0, 90] as const)
      for (const flipX of [false, true]) for (const flipY of [false, true]) {
        const value: NativeSettings = { ...initialNativeSettings(), version,
          composition: { ...compositionOf(initialNativeSettings()), rotation, flipX, flipY } };
        const size = orientedSize(value, 96, 64), longest = Math.max(size.width, size.height);
        const neutral = render(photo, value);
        for (const px of [1 - 2e-7, 1 - .5e-7, 1, 1 + 2e-7]) {
          const shapes: NativeMask['shape'][] = [
            { kind: 'radial', center: { x: .4, y: .4 }, rx: px / longest, ry: 2 / longest, angle: 0, feather: 50 },
            { kind: 'radial', center: { x: .4, y: .4 }, rx: 2 / longest, ry: px / longest, angle: 0, feather: 50 },
            { kind: 'linear', start: { x: .4, y: .4 }, end: { x: .4 + px / size.width, y: .4 } },
            { kind: 'linear', start: { x: .4, y: .4 }, end: { x: .4, y: .4 + px / size.height } },
            ...(version >= 4 ? [{ kind: 'brush' as const, strokes: [{ points: [{ x: .4, y: .4 }],
              size: px / longest, feather: 50, flow: 100, density: 100, erase: false }] }] : []),
          ];
          for (const shape of shapes) {
            const next = { ...value, masks: [{ id: 1, enabled: false, invert: false, adjust, shape }] };
            const before = serializeNativeSettings(next), saved = snapshot(next), accepted = px + 1e-7 >= 1;
            if (accepted) {
              assert.doesNotThrow(() => validateNativeBrushRender(next, 96, 64));
              assert.deepEqual(validateWorkspaceSnapshot(saved), saved);
              assert.deepEqual(render(photo, next), neutral, 'disabled valid masks preserve the existing pixels');
            } else {
              assert.throws(() => render(photo, next), /1pixel/);
              assert.throws(() => validateNativeBrushRender(next, 96, 64), /1pixel/);
              assert.throws(() => validateWorkspaceSnapshot(saved), /1pixel/);
            }
            assert.equal(serializeNativeSettings(next), before);
            checked++;
          }
        }
      }
    assert.equal(checked, 576);
  } finally { photo.free(); }
});

test('new radial and linear masks under horizontal/vertical perspective either render or reject before changing settings', () => {
  const photo = new LightCraftPhoto(source);
  let accepted = 0, rejected = 0;
  try {
    for (const rotation of [0, 90] as const) for (const horizontal of [-25, 0, 25]) for (const vertical of [-25, 0, 25])
      for (const flipX of [false, true]) for (const flipY of [false, true]) for (const side of [.2, .8]) {
        let value: NativeSettings = { ...initialNativeSettings(), version: 2,
          composition: { ...compositionOf(initialNativeSettings()), rotation, flipX, flipY } };
        value = withPerspective(value, { horizontal, vertical }, 96, 64);
        const size = orientedSize(value, 96, 64);
        for (const delta of [{ x0: .4, x1: .6 }, { y0: .5 - .5 / size.height, y1: .5 + .5 / size.height }, { x0: side - .1, x1: side + .1 }]) {
          value = withNativeCrop(value, { ...compositionOf(value).crop, ...delta }, 96, 64);
        }
        const before = serializeNativeSettings(value);
        for (const kind of ['linear', 'radial'] as const) {
          let mask: NativeMask;
          try { mask = createNativeMask(value, kind, 96, 64); }
          catch (error) { assert.match(String(error), /1pixel/); assert.equal(kind, 'linear'); rejected++; continue; }
          const next = { ...value, masks: [mask] };
          validateWorkspaceSnapshot(snapshot(next)); render(photo, next); accepted++;
          assert.equal(next.version, value.version);
        }
        assert.equal(serializeNativeSettings(value), before);
      }
    assert.equal(accepted + rejected, 288); assert.ok(accepted > 0 && rejected > 0);
  } finally { photo.free(); }
});
