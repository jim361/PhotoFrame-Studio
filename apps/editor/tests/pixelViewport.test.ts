import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { withAngle, rotateNative } from '../src/nativeComposition.ts';
import { detailSize, detailUnavailable, pixelWindow } from '../src/pixelViewport.ts';
import { initialNativeSettings, serializeNativeSettings } from '../src/nativeSettings.ts';
import type { Photo } from '../src/editor';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const native = (width: number, height: number): Photo => ({ id: 'image', name: 'image', src: 'working', width: 1280, height: 960,
  original: { src: 'original', width, height }, engine: 'lightcraft', edit: { frame: 'white', frameWidth: 6, native: initialNativeSettings() } });

test('1:1 eligibility uses original and edited geometry, never the thumbnail or frame', () => {
  const photo = native(4000, 3000);
  assert.deepEqual(detailSize(photo), { width: 4000, height: 3000 }); assert.equal(detailUnavailable(photo), '');
  assert.equal(detailUnavailable(native(6000, 2000)), '');
  assert.equal(detailUnavailable(native(8192, 1000)), '');
  assert.match(detailUnavailable(native(8193, 1000)), /8192/);
  assert.match(detailUnavailable(native(4000, 3001)), /1,200/);
  const legacy = { ...photo, engine: 'canvas', edit: { frame: 'instant', frameWidth: 20, geometry: { rotation: 90, crop: { x: 0, y: 0, width: .5, height: .5 } } } } as Photo;
  assert.deepEqual(detailSize(legacy), { width: 1500, height: 2000 });
});

test('native cropped and rotated dimensions match actual pinned WASM pixels', async () => {
  await init({ module_or_path: readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
  const bytes = rgbPng(97, 65, 8, (x: number, y: number) => [x, y, 100]), engine = new LightCraftPhoto(bytes);
  try {
    for (const rotation of [0, 90, 180, 270] as const) for (const crop of [
      { x0: 0, y0: 0, x1: 1, y1: 1 }, { x0: .13, y0: .17, x1: .86, y1: .94 }, { x0: 0, y0: 0, x1: .04, y1: .1 },
    ]) {
      const photo = native(97, 65); if (photo.engine !== 'lightcraft') throw new Error();
      photo.edit.native = { ...photo.edit.native, version: 2, composition: { rotation, crop, flipX: true, flipY: false } };
      const before = structuredClone(photo), output = engine.render_settings(serializeNativeSettings(photo.edit.native), 4096, 4096);
      try { assert.deepEqual(detailSize(photo), { width: output.width, height: output.height }); assert.deepEqual(photo, before); }
      finally { output.free(); }
    }
  } finally { engine.free(); }
});

test('viewport maps integer source pixels at odd sizes, every DPI, and all pan edges', () => {
  for (const ratio of [1, 1.25, 1.5, 2]) for (const image of [{ width: 4000, height: 3000 }, { width: 97, height: 65 }]) {
    const vw = Math.round(1085 * ratio), vh = Math.round(651 * ratio);
    for (const pan of [{ x: 0, y: 0 }, { x: 100000, y: -100000 }, { x: -100000, y: 100000 }, { x: 1.3, y: -3.7 }]) {
      const p = pixelWindow(image.width, image.height, vw, vh, pan);
      for (const value of [p.offsetX, p.offsetY, p.sourceX, p.sourceY, p.width, p.height]) assert.ok(Number.isInteger(value));
      assert.ok(p.sourceX >= 0 && p.sourceX + p.width <= image.width);
      assert.ok(p.sourceY >= 0 && p.sourceY + p.height <= image.height);
      assert.ok(p.sourceX + p.offsetX >= 0 && p.sourceX + p.offsetX + p.width <= vw);
      assert.ok(p.sourceY + p.offsetY >= 0 && p.sourceY + p.offsetY + p.height <= vh);
      if (image.width >= vw) { assert.equal(p.sourceX + p.offsetX, 0); assert.equal(p.width, vw); }
      if (image.height >= vh) { assert.equal(p.sourceY + p.offsetY, 0); assert.equal(p.height, vh); }
    }
  }
});

test('panning is clamped without leaving a blank pixel at odd-sized edges', () => {
  assert.equal(pixelWindow(4000, 3000, 1085, 651, { x: 99999, y: 0 }).offsetX, 0);
  const p = pixelWindow(4000, 3000, 1085, 651, { x: -99999, y: 99999 });
  assert.equal(p.offsetX, -2915); assert.equal(p.sourceX, 2915); assert.equal(p.offsetY, 0);
  const next = pixelWindow(4000, 3000, 1085, 651, { x: p.x + 32, y: p.y - 32 });
  assert.equal(next.offsetX, p.offsetX + 32); assert.equal(next.offsetY, -32);
});

test('straightened 1:1 and original encoders match the preview box; angle zero preserves bytes', async () => {
  await init({ module_or_path: readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
  const width = 97, height = 65, photo = native(width, height);
  if (photo.engine !== 'lightcraft') throw new Error();
  const engine = new LightCraftPhoto(rgbPng(width, height, 8, (x: number, y: number) => [x, y, 100]));
  const capture = () => {
    const settings = serializeNativeSettings(photo.edit.native), preview = engine.render_settings(settings, 8192, 8192);
    const jpeg = engine.export_jpeg_original(settings), tiff = engine.export_tiff16_original(settings);
    try {
      const png = engine.export_png16_original(settings), ihdr = new DataView(png.buffer, png.byteOffset);
      const sizes = [[preview.width, preview.height], [jpeg.width, jpeg.height], [tiff.width, tiff.height],
        [ihdr.getUint32(16), ihdr.getUint32(20)]];
      const box = detailSize(photo);
      for (const size of sizes) assert.deepEqual(size, [box.width, box.height]);
      return [preview.take_rgba(), png, jpeg.take_bytes(), tiff.take_bytes()];
    } finally { preview.free(); jpeg.free(); tiff.free(); }
  };
  try {
    const legacy = rotateNative(photo.edit.native);
    photo.edit.native = legacy;
    const expected = capture();
    photo.edit.native = { ...legacy, version: 3, composition: { ...legacy.composition!, angle: 0 } };
    assert.deepEqual(capture(), expected);
    for (const angle of [-45, -11.75, 23.4, 45]) {
      photo.edit.native = withAngle(legacy, angle, width, height);
      assert.equal(photo.edit.native.composition!.angle, angle); capture();
      photo.edit.native = rotateNative(photo.edit.native); capture();
    }
  } finally { engine.free(); }
});
