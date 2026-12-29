import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { initialEdit } from '../src/editor.ts';
import type { Photo } from '../src/editor';
import { gold200 } from '../src/filmLook.ts';
import { histogram } from '../src/histogram.ts';
import { initialNativeSettings, serializeNativeSettings } from '../src/nativeSettings.ts';
import { brightnessPreview, quickControls, suggestBrightness } from '../src/quickAdjustment.ts';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { readRgb16, rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

function scene(...swatches: (number | readonly [number, number, number])[]) {
  return histogram(Uint8ClampedArray.from(swatches.flatMap(swatch =>
    Array.from({ length: 20 }, () => typeof swatch === 'number' ? [swatch, swatch, swatch, 255] : [...swatch, 255]).flat())));
}
const look = { id: gold200, strength: 63 };
const canvas: Extract<Photo, { engine?: 'canvas' }> = { id: 'one', src: 'source', width: 300, height: 180, name: 'one',
  edit: { ...initialEdit, exposure: .4, temperature: -20, saturation: 12, caption: '원본 유지', filmLook: look } };
const native: Extract<Photo, { engine: 'lightcraft' }> = { ...canvas, engine: 'lightcraft',
  edit: { ...canvas.edit, native: { ...initialNativeSettings(), controls: { 'light.exposure': .4, 'wb.temp': 6500, 'color.saturation': 12 } } } };

test('small tone suggestions preserve high and low key scenes and protect clipped channels', () => {
  const normal = scene(32, 72, 89, 150, 190);
  assert.ok(suggestBrightness(normal)!.exposure > 0);
  assert.ok(suggestBrightness(normal)!.exposure <= .3);
  const backlit = suggestBrightness(scene(25, 54, 80, 198, [255, 240, 190]));
  assert.equal(backlit?.exposure, 0);
  assert.ok(backlit?.shadows && backlit.shadows <= 12);
  assert.ok(suggestBrightness(scene(83, 152, 196, 238, 254))!.highlights < 0);
  for (const risky of [scene(5, 15, 28, 49, 240), scene(180, 195, 210, 235, 255), scene(127, 127, 128)])
    assert.equal(suggestBrightness(risky), undefined);
});

test('quick sliders point to existing settings and leave other fields untouched', () => {
  const basic = quickControls(canvas);
  assert.deepEqual(basic.map(x => x.value), [.4, -20, 12]);
  assert.deepEqual(basic.map((x, i) => x.patch([.5, -10, 16][i])), [{ exposure: .5 }, { temperature: -10 }, { saturation: 16 }]);
  const precise = quickControls(native);
  assert.deepEqual(precise.map(x => x.value), [.4, 0, 12]);
  for (const [index, id, value, expected] of [[0, 'light.exposure', .6, .6], [1, 'wb.temp', -100, 2000],
    [1, 'wb.temp', 100, 50000], [2, 'color.saturation', 25, 25]] as const) {
    const patch = precise[index].patch(value);
    assert.ok('native' in patch && patch.native);
    assert.deepEqual(patch.native.controls, { ...native.edit.native.controls, [id]: expected });
    assert.doesNotThrow(() => serializeNativeSettings(patch.native!));
  }
});

test('a suggestion changes only the existing light controls of both engines', () => {
  const adjustment = suggestBrightness(scene(32, 72, 89, 150, 190))!;
  const beforeCanvas = structuredClone(canvas), beforeNative = structuredClone(native);
  const c = brightnessPreview(canvas, adjustment), n = brightnessPreview(native, adjustment);
  assert.notEqual(c.engine, 'lightcraft');
  assert.equal(n.engine, 'lightcraft');
  assert.deepEqual(c.edit, { ...canvas.edit, exposure: Number((.4 + adjustment.exposure).toFixed(2)) });
  assert.deepEqual(n.edit, { ...native.edit, native: { ...native.edit.native, controls: {
    ...native.edit.native.controls, 'light.exposure': Number((.4 + adjustment.exposure).toFixed(2)),
  } } });
  assert.deepEqual(canvas, beforeCanvas); assert.deepEqual(native, beforeNative);
});

test('the fixed WASM turns a brightness suggestion into brighter preview and U16 output', async () => {
  await init({ module_or_path: readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
  const bytes = rgbPng(40, 8, 16, (x: number) => {
    const code = [32, 72, 89, 150, 190][Math.floor(x / 8)] * 257;
    return [code, code, code];
  });
  const source = new LightCraftPhoto(bytes);
  const settings = { ...native, edit: { ...native.edit, native: initialNativeSettings() } };
  const read = (photo: Extract<Photo, { engine: 'lightcraft' }>) => {
    const frame = source.render_settings(serializeNativeSettings(photo.edit.native), 320, 320);
    try { return histogram(new Uint8ClampedArray(frame.take_rgba())); }
    finally { frame.free(); }
  };
  const output = (photo: Extract<Photo, { engine: 'lightcraft' }>) => {
    const file = source.export_encoded(serializeNativeSettings(photo.edit.native), '{"format":"png16"}');
    try { return readRgb16(file.take_bytes()).samples as Uint16Array; }
    finally { file.free(); }
  };
  try {
    const before = read(settings), suggestion = suggestBrightness(before);
    assert.ok(suggestion?.exposure);
    const preview = brightnessPreview(settings, suggestion);
    assert.ok(preview.engine === 'lightcraft');
    const after = read(preview), sum = (bins: readonly number[]) => bins.reduce((total, n, i) => total + n * i, 0);
    assert.ok(sum(after.luminance) > sum(before.luminance));
    assert.equal(after.highlights, before.highlights);
    const oldPixels = output(settings), newPixels = output(preview);
    assert.ok(newPixels[24] > oldPixels[24]);
    assert.ok(newPixels.every(value => value < 65535));
  } finally { source.free(); }
});
