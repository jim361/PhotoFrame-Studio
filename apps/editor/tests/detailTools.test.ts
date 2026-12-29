import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDetailTools, hasDetailTools } from '../src/detailTools.ts';
import type { DetailSettings } from '../src/detailTools.ts';

function image(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  return data;
}
const gray = (v: number, alpha = 255) => [v, v, v, alpha];
const close = (a: number, b: number, tolerance = 0.00005) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);
const allDetails: DetailSettings = { details: { sharpen: 100, texture: 100, clarity: 100, luminanceNoise: 100, chromaNoise: 100 } };
function variance(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
}
function channels(data: Float32Array, channel = 0): number[] {
  return Array.from(data).filter((_, i) => i % 4 === channel);
}

test('missing/zero controls are byte-exact identity, including alpha and fractional RGB', () => {
  const source = image(2, 2, (x, y) => [x + 0.125, y + 0.375, 37.123, x ? -0 : NaN]);
  const neutral: DetailSettings = { details: { sharpen: 0, texture: 0, clarity: 0, luminanceNoise: 0, chromaNoise: 0 }, effects: { vignette: 0, grain: 0 } };
  for (const edit of [undefined, {}, neutral, { details: { sharpen: -10, clarity: NaN }, effects: { grain: Infinity } }]) {
    const data = source.slice();
    assert.equal(hasDetailTools(edit), false);
    applyDetailTools(data, 2, 2, edit);
    assert.deepEqual(new Uint8Array(data.buffer), new Uint8Array(source.buffer));
  }
});

test('each valid control activates; out-of-range controls clamp and non-finite values disable', () => {
  for (const key of ['sharpen', 'texture', 'clarity', 'luminanceNoise', 'chromaNoise']) {
    assert.equal(hasDetailTools({ details: { [key]: 1 } }), true);
  }
  for (const key of ['vignette', 'grain']) assert.equal(hasDetailTools({ effects: { [key]: 1 } }), true);
  const a = image(7, 7, (x, y) => gray(80 + x + y));
  const b = a.slice();
  applyDetailTools(a, 7, 7, { details: { sharpen: 500, texture: -500 }, effects: { vignette: -500, grain: 500 } });
  applyDetailTools(b, 7, 7, { details: { sharpen: 100, texture: -100 }, effects: { vignette: -100, grain: 100 } });
  assert.deepEqual(a, b);
});

test('invalid geometry/length rejects without partial mutation, including neutral recipes', () => {
  for (const [width, height] of [[0, 1], [-1, 1], [1.5, 1], [NaN, 1], [1, Infinity], [2, 2], [Number.MAX_SAFE_INTEGER, 2]]) {
    for (const edit of [{}, allDetails]) {
      const data = new Float32Array([10.125, 20, 30, 40]);
      const before = data.slice();
      assert.throws(() => applyDetailTools(data, width, height, edit), RangeError);
      assert.deepEqual(data, before);
    }
  }
  assert.throws(() => applyDetailTools(new Float32Array(5), 1, 1, allDetails), RangeError);
});

test('spatial controls keep uniform gray and color uniform, including all boundaries', () => {
  for (const rgb of [[113.25, 113.25, 113.25], [161.25, 88.5, 43.75]]) {
    for (const edit of [allDetails, { details: { texture: -100, clarity: -100 } }]) {
      const data = image(13, 9, () => [...rgb, 73.125]);
      applyDetailTools(data, 13, 9, edit);
      for (let p = 0; p < data.length; p += 4) {
        for (let c = 0; c < 3; c++) close(data[p + c], rgb[c]);
        assert.equal(data[p + 3], 73.125);
      }
    }
  }
});

test('gray stays exactly gray and alpha stays bitwise untouched under combined active tools', () => {
  const data = image(17, 11, (x, y) => gray((x * 23 + y * 17) % 256, (x + y) % 3 === 0 ? NaN : x / 17));
  const before = new Uint32Array(data.slice().buffer);
  applyDetailTools(data, 17, 11, { ...allDetails, effects: { vignette: -55, grain: 67 } });
  const after = new Uint32Array(data.buffer);
  for (let i = 0; i < data.length; i += 4) {
    assert.equal(data[i], data[i + 1]); assert.equal(data[i + 1], data[i + 2]);
    assert.equal(after[i + 3], before[i + 3]);
  }
});

test('luminance denoise reduces noisy-flat variance and preserves a hard luminance edge', () => {
  const width = 32, height = 20;
  const data = image(width, height, (x, y) => gray((x < 16 ? 60 : 190) + ((x * 17 + y * 13) % 11 - 5) * 2));
  const before = data.slice();
  applyDetailTools(data, width, height, { details: { luminanceNoise: 100 } });
  const region = (source: Float32Array) => channels(source).filter((_, i) => i % width < 15);
  assert.ok(variance(region(data)) < variance(region(before)) * 0.65);
  for (let y = 0; y < height; y++) {
    assert.ok(data[(y * width + 15) * 4] < 75);
    assert.ok(data[(y * width + 16) * 4] > 175);
  }
});

test('chroma denoise reduces isoluminant color noise, keeps luma and isoluminant hard edges', () => {
  const width = 32, height = 20;
  const data = image(width, height, (x, y) => {
    const cr = (x < 16 ? -55 : 55) + ((x * 17 + y * 13) % 11 - 5) * 2;
    const cb = ((x * 13 + y * 7) % 9 - 4) * 2;
    return [128 + cr, 128 - (0.2126 * cr + 0.0722 * cb) / 0.7152, 128 + cb, 255];
  });
  const before = data.slice();
  applyDetailTools(data, width, height, { details: { chromaNoise: 100 } });
  const region = (source: Float32Array) => channels(source).filter((_, i) => i % width < 15);
  assert.ok(variance(region(data)) < variance(region(before)) * 0.65);
  for (let i = 0; i < data.length; i += 4) close(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2], 128);
  for (let y = 0; y < height; y++) {
    assert.ok(data[(y * width + 15) * 4] < 85);
    assert.ok(data[(y * width + 16) * 4] > 170);
  }
});

test('thresholded sharpen boosts an impulse with bounded correction and ignores subthreshold detail', () => {
  const data = image(9, 9, (x, y) => gray(x === 4 && y === 4 ? 140 : 100));
  const before = data.slice();
  applyDetailTools(data, 9, 9, { details: { sharpen: 100 } });
  assert.ok(data[(4 * 9 + 4) * 4] > 140);
  data.forEach((v, i) => {
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 255);
    if (i % 4 !== 3) assert.ok(Math.abs(v - before[i]) <= 24.0001);
  });
  const low = image(9, 9, (x, y) => gray(x === 4 && y === 4 ? 100.5 : 100));
  const lowBefore = low.slice();
  applyDetailTools(low, 9, 9, { details: { sharpen: 100 } });
  assert.deepEqual(low, lowBefore);
});

test('texture and clarity have distinct radii and signed local contrast', () => {
  const source = image(201, 201, (x) => gray(x >= 96 && x <= 104 ? 140 : 100));
  const outputs: Float32Array[] = [];
  for (const key of ['texture', 'clarity']) for (const amount of [100, -100]) {
    const data = source.slice();
    applyDetailTools(data, 201, 201, { details: { [key]: amount } });
    const p = (100 * 201 + 96) * 4;
    assert.ok(amount > 0 ? data[p] > source[p] : data[p] < source[p]);
    outputs.push(data);
  }
  assert.notDeepEqual(outputs[0], outputs[2]);
});

test('vignette preserves center, has opposite corner directions and elliptic symmetry', () => {
  for (const amount of [-100, 100]) {
    const data = image(21, 11, () => gray(100));
    applyDetailTools(data, 21, 11, { effects: { vignette: amount } });
    assert.equal(data[(5 * 21 + 10) * 4], 100);
    assert.ok(amount < 0 ? data[0] < 65 : data[0] > 150);
    assert.equal(data[0], data[(21 * 11 - 1) * 4]);
    assert.equal(data[0], data[(21 - 1) * 4]);
  }
});

test('grain is deterministic, neutral, nonuniform and agrees at matching normalized coordinates', () => {
  const a = image(15, 9, () => gray(128));
  const b = a.slice(), large = image(45, 27, () => gray(128));
  const edit = { effects: { grain: 100 } };
  applyDetailTools(a, 15, 9, edit); applyDetailTools(b, 15, 9, edit); applyDetailTools(large, 45, 27, edit);
  assert.deepEqual(a, b);
  assert.ok(variance(channels(a)) > 10);
  assert.ok(channels(a).every(v => v >= 116 && v <= 140));
  for (let y = 0; y < 9; y++) for (let x = 0; x < 15; x++) {
    assert.equal(a[(y * 15 + x) * 4], large[((y * 3 + 1) * 45 + x * 3 + 1) * 4]);
  }
});

test('1x1 and 2x2 are finite, alpha-safe, meaningful spatial/effect edge cases', () => {
  const one = new Float32Array([80, 120, 160, 0.125]);
  applyDetailTools(one, 1, 1, { ...allDetails, effects: { vignette: -100 } });
  [80, 120, 160, 0.125].forEach((v, i) => close(one[i], v));
  const tiny = image(2, 2, (x, y) => gray(100 + x * 12 + y * 8, x + y));
  const before = tiny.slice();
  applyDetailTools(tiny, 2, 2, { details: { luminanceNoise: 100 } });
  assert.ok(variance(channels(tiny)) < variance(channels(before)));
  assert.ok(tiny[0] > before[0] && tiny[12] < before[12]);
  for (let i = 0; i < tiny.length; i++) {
    assert.ok(Number.isFinite(tiny[i]));
    if (i % 4 === 3) assert.equal(tiny[i], before[i]);
  }
});

test('clarity scales its spatial support with image size at matching normalized positions', () => {
  const make = (size: number) => image(size, size, x => {
    const distance = ((x + 0.5) / size - 0.5) / 0.015;
    return gray(100 + 40 * Math.exp(-distance * distance / 2));
  });
  const small = make(201), large = make(603);
  applyDetailTools(small, 201, 201, { details: { clarity: 100 } });
  applyDetailTools(large, 603, 603, { details: { clarity: 100 } });
  assert.ok(small[(100 * 201 + 100) * 4] > 145);
  for (const x of [90, 95, 98, 100, 102, 105, 110]) {
    close(small[(100 * 201 + x) * 4], large[(301 * 603 + x * 3 + 1) * 4], 1);
  }
});

test('thin images and saturated impulses stay finite and in gamut with maximal tools', () => {
  for (const [width, height] of [[1, 9], [9, 1], [2, 2], [9, 9]]) {
    for (const sign of [-100, 100]) {
      const data = image(width, height, (x, y) => (x + y) % 2 ? [255, 0, 255, 7.25] : [0, 255, 0, 7.25]);
      applyDetailTools(data, width, height, { details: { ...allDetails.details, texture: sign, clarity: sign }, effects: { vignette: sign, grain: 100 } });
      data.forEach((value, i) => {
        assert.ok(Number.isFinite(value) && value >= 0 && value <= 255);
        if (i % 4 === 3) assert.equal(value, 7.25);
      });
    }
  }
});

test('spatial scratch allocation is 12 bytes/pixel without chroma denoise, 20 with it', () => {
  const width = 17, height = 11, count = width * height;
  const source = image(width, height, (x, y) => [100 + x + y, 90 + x - y, 80 - x + y, x / width]);
  const nativeFloat32Array = globalThis.Float32Array;
  for (const [chromaNoise, budget] of [[0, 12], [100, 20]]) {
    const data = source.slice();
    let allocatedBytes = 0;
    globalThis.Float32Array = new Proxy(nativeFloat32Array, {
      construct(target, args) {
        const result = Reflect.construct(target, args) as Float32Array;
        allocatedBytes += result.byteLength;
        return result;
      },
    });
    try {
      applyDetailTools(data, width, height, { details: { ...allDetails.details, chromaNoise } });
    } finally {
      globalThis.Float32Array = nativeFloat32Array;
    }
    assert.equal(allocatedBytes, count * budget);
    assert.notDeepEqual(data, source);
    for (let p = 0; p < data.length; p += 4) {
      assert.equal(data[p + 3], source[p + 3]);
      if (!chromaNoise) {
        // Luma-only changes preserve source chroma before gamut clipping.
        close(data[p] - data[p + 1], source[p] - source[p + 1]);
        close(data[p + 2] - data[p + 1], source[p + 2] - source[p + 1]);
      }
    }
  }
});
