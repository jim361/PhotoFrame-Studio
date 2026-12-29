import test from 'node:test';
import assert from 'node:assert/strict';
import { processPixels } from '../src/pixelPipeline.ts';
import { initialEdit } from '../src/editor.ts';
import { newMask } from '../src/localAdjustments.ts';

test('before view bypasses every adjustment and histogram describes the source', () => {
  const source = new Uint8ClampedArray([0,0,0,255, 128,155,171,255, 255,255,255,255]);
  const result = processPixels(source.slice(), 3, 1, {
    ...initialEdit, exposure: 2, whiteBalance: { warmth: 60, tint: -20 },
    details: { sharpen: 100, luminanceNoise: 50 }, effects: { vignette: -80, grain: 100 },
    masks: [{ ...newMask('radial', 'test'), exposure: -2 }],
  }, true);
  assert.deepEqual(result.data, source);
  assert.equal(result.histogram.red[128], 1);
});

test('preview clipping never changes the histogram or a subsequent ordinary render', () => {
  const source = new Uint8ClampedArray([0,0,0,255, 128,155,171,255, 255,255,255,255]);
  const normal = processPixels(source.slice(), 3, 1, initialEdit);
  const overlay = processPixels(source.slice(), 3, 1, initialEdit, false, true);
  assert.deepEqual(overlay.histogram, normal.histogram);
  assert.notDeepEqual(overlay.data, normal.data);
  assert.deepEqual(processPixels(source.slice(), 3, 1, initialEdit).data, source);
});

test('combined monochrome, spatial detail, grain and local exposure stay gray and preserve alpha', () => {
  const source = new Uint8ClampedArray(9 * 9 * 4);
  for (let p = 0; p < source.length; p += 4) source.set([30 + p % 100, 70, 140, p % 256], p);
  const result = processPixels(source.slice(), 9, 9, {
    ...initialEdit, blackWhite: { enabled: true, red: 20, green: 0, blue: -10 },
    details: { sharpen: 50, texture: 30, clarity: 20, luminanceNoise: 20, chromaNoise: 40 },
    effects: { vignette: -30, grain: 20 }, masks: [{ ...newMask('radial', 'test'), exposure: 1 }],
  });
  for (let p = 0; p < result.data.length; p += 4) {
    assert.equal(result.data[p], result.data[p + 1]);
    assert.equal(result.data[p], result.data[p + 2]);
    assert.equal(result.data[p + 3], source[p + 3]);
  }
});

test('malformed dimensions fail before touching the input', () => {
  const source = new Uint8ClampedArray([30,60,90,255]);
  for (const [width, height] of [[0,1], [1,2], [NaN,1], [1.5,1], [25000000,1]]) {
    assert.throws(() => processPixels(source, width, height, { ...initialEdit, exposure: 3 }));
    assert.deepEqual(source, new Uint8ClampedArray([30,60,90,255]));
  }
});

test('pixel processing accepts the photo edge and rejects the next pixel even for a narrow raster', () => {
  const source = new Uint8ClampedArray(12289 * 4);
  const atLimit = source.subarray(0, 12288 * 4);
  assert.equal(processPixels(atLimit, 12288, 1, initialEdit, true).data, atLimit);
  assert.throws(() => processPixels(source, 1, 12289, initialEdit, true), /처리 가능한 사진 크기/);
});
