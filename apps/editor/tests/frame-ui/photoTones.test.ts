import assert from 'node:assert/strict';
import test from 'node:test';
import { photoBackdrop, photoPalette } from '../../src/frame-ui/photoTones.ts';
import type { RGB, ToneSource } from '../../src/frame-ui/photoTones.ts';

type RGBA = [number, number, number, number?];
type Backdrop = ReturnType<typeof photoBackdrop>;

function rgba(width: number, height: number, sample: (u: number, v: number, x: number, y: number) => RGBA): ToneSource {
  const samples = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = sample((x + 0.5) / width, (y + 0.5) / height, x, y);
      samples.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return { width, height, samples };
}

function rgb16({ width, height, samples }: ToneSource): ToneSource {
  const rgb = new Uint16Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    for (let channel = 0; channel < 3; channel++) rgb[i * 3 + channel] = samples[i * 4 + channel] * 257;
  }
  return { width, height, samples: rgb };
}

function pixel({ width, data }: Backdrop, x: number, y: number): RGB {
  const index = (y * width + x) * 4;
  return [data[index], data[index + 1], data[index + 2]];
}

function luminance([r, g, b]: RGB): number {
  const linear = (byte: number) => byte <= 10 ? byte / 3294.6 : ((byte / 255 + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function assertPalette(palette: RGB[]) {
  assert.equal(palette.length, 5);
  for (let i = 0; i < palette.length; i++) {
    const color = palette[i];
    assert.equal(color.length, 3);
    assert.ok(color.every(value => Number.isInteger(value) && value >= 0 && value <= 255));
    if (i > 0) assert.ok(luminance(color) > luminance(palette[i - 1]), JSON.stringify(palette));
    for (const other of palette.slice(0, i)) {
      assert.ok(Math.hypot(...color.map((value, channel) => value - other[channel])) >= 14, JSON.stringify(palette));
    }
  }
}

function scenery(u: number, v: number): RGB {
  if (u > 0.64 && u < 0.79 && v > 0.1 && v < 0.26) return [250, 205, 82];
  if (v < 0.35) return [245, 243, 239];
  if (v > 0.78) return [43, 39, 51];
  if (u < 0.68) return [58, 116, 125];
  return [170, 110, 92];
}

test('RGB16 and opaque RGBA8 give the same deterministic result without changing samples', () => {
  const source = rgba(96, 72, scenery);
  const deep = rgb16(source);
  const before8 = source.samples.slice();
  const before16 = deep.samples.slice();
  const palette = photoPalette(source);
  const backdrop = photoBackdrop(source, 0.78);
  assert.deepEqual(photoPalette(deep), palette);
  assert.deepEqual(photoBackdrop(deep, 0.78), backdrop);
  assert.deepEqual(photoPalette(source), palette);
  assert.deepEqual(photoBackdrop(source, 0.78), backdrop);
  assert.deepEqual(source.samples, before8);
  assert.deepEqual(deep.samples, before16);
});

test('a small golden highlight survives a larger pale sky and the palette retains other scene colors', () => {
  const palette = photoPalette(rgba(160, 100, scenery));
  assertPalette(palette);
  assert.ok(palette.slice(-2).some(([r, g, b]) => r - b > 65 && g - b > 42), JSON.stringify(palette));
  assert.ok(palette.some(([r, g, b]) => g - r > 33 && b - r > 40), JSON.stringify(palette));
});

test('tiny and single-color photos yield distinct shades without introducing a color cast', () => {
  for (const gray of [0, 32, 128, 225, 255]) {
    const palette = photoPalette(rgba(1, 1, () => [gray, gray, gray]));
    assertPalette(palette);
    assert.ok(palette.every(([r, g, b]) => r === g && g === b));
  }
  const blue = photoPalette(rgba(2, 1, () => [96, 135, 174]));
  assertPalette(blue);
  assert.ok(blue.every(([r, g, b]) => r < g && g < b));
  assertPalette(photoPalette(rgba(1, 2, (_, v) => v < 0.5 ? [19, 43, 109] : [249, 193, 65])));
});

test('a resized preview with small channel errors stays close to the full-resolution input', () => {
  function scene(u: number, v: number): RGB {
    const glow = Math.exp(-17 * ((u - 0.77) ** 2 + (v - 0.21) ** 2));
    return [44 + 76 * u + 140 * glow, 46 + 88 * (1 - v) + 76 * glow, 70 + 60 * (1 - v) - 45 * glow];
  }
  const full = rgb16(rgba(960, 600, scene));
  const preview = rgba(160, 100, (u, v, x, y) => {
    const [r, g, b] = scene(u, v);
    const error = (x + 2 * y) % 3 - 1;
    return [r + error, g - error, b + error];
  });
  const palette = photoPalette(full);
  const smallPalette = photoPalette(preview);
  for (let i = 0; i < palette.length; i++) {
    assert.ok(palette[i].every((value, channel) => Math.abs(value - smallPalette[i][channel]) <= 12),
      JSON.stringify({ palette, smallPalette }));
  }
  const { data } = photoBackdrop(full, 0.83);
  const small = photoBackdrop(preview, 0.83).data;
  assert.ok(data.every((value, i) => Math.abs(value - small[i]) <= 5));
});

test('backdrop fits landscape, portrait and extreme aspects and is always opaque', () => {
  const source = rgba(1, 1, () => [96, 140, 202]);
  for (const aspect of [1, 3 / 2, 4 / 5, 16 / 9, 1 / 1000, 1000]) {
    const result = photoBackdrop(source, aspect);
    const { width, height, data } = result;
    assert.ok(Math.max(width, height) >= 100 && Math.max(width, height) <= 160);
    assert.equal(Math.min(width, height), Math.max(1, Math.round(Math.max(width, height) * Math.min(aspect, 1 / aspect))));
    assert.ok(data instanceof Uint8ClampedArray);
    assert.equal(data.length, width * height * 4);
    for (let i = 3; i < data.length; i += 4) assert.equal(data[i], 255);
    const [r, g, b] = pixel(result, width - 1, height - 1);
    assert.ok(r < g && g < b);
  }
});

test('center cover excludes outer bands on both crop axes', () => {
  const bands = (value: number): RGB => value > 0.28 && value < 0.72 ? [22, 183, 70] : [243, 24, 35];
  for (const source of [rgba(180, 60, u => bands(u)), rgba(60, 180, (_, v) => bands(v))]) {
    const result = photoBackdrop(source, 1);
    for (const y of [0, result.height >> 1, result.height - 1]) {
      for (const x of [0, result.width >> 1, result.width - 1]) {
        const [r, g, b] = pixel(result, x, y);
        assert.ok(g - r > 35 && g - b > 25);
      }
    }
  }
});

test('backdrop softens a sharp edge while extending the photo colors across the card', () => {
  const result = photoBackdrop(rgba(100, 100, u => u < 0.5 ? [225, 34, 35] : [34, 45, 225]), 1);
  const y = result.height >> 1;
  const reds = Array.from({ length: result.width }, (_, x) => pixel(result, x, y)[0]);
  const left = pixel(result, 0, y);
  const center = pixel(result, result.width >> 1, y);
  const right = pixel(result, result.width - 1, y);
  assert.ok(left[0] - left[2] > 100 && right[2] - right[0] > 100);
  assert.ok(center[0] > 95 && center[2] > 95);
  assert.ok(reds.every((red, x) => x === 0 || (reds[x - 1] >= red && reds[x - 1] - red <= 8)));
});

test('the smooth footer gradient gives white text contrast even on white input', () => {
  const result = photoBackdrop(rgba(5, 5, () => [255, 255, 255]), 0.8);
  const values = Array.from({ length: result.height }, (_, y) => pixel(result, 0, y));
  assert.ok(luminance(values[0]) > 0.30 && luminance(values[0]) < 0.55);
  assert.ok(values.every((rgb, y) => y === 0 || Math.abs(rgb[0] - values[y - 1][0]) <= 3));
  for (const rgb of values.slice(Math.ceil(result.height * 0.77))) {
    assert.ok(1.05 / (luminance(rgb) + 0.05) >= 4.5);
  }
});

test('transparent RGBA pixels never introduce their hidden color', () => {
  const transparent = rgba(12, 8, u => u < 0.6 ? [0, 255, 0, 0] : [200, 66, 88, 128]);
  const solid = rgba(12, 8, () => [200, 66, 88]);
  assert.deepEqual(photoPalette(transparent), photoPalette(solid));
  assert.deepEqual(photoBackdrop(transparent, 1), photoBackdrop(solid, 1));
  const clear = rgba(1, 1, () => [0, 255, 0, 0]);
  const gray = rgba(1, 1, () => [128, 128, 128]);
  assert.deepEqual(photoPalette(clear), photoPalette(gray));
  assert.deepEqual(photoBackdrop(clear, 1), photoBackdrop(gray, 1));
});

test('a mismatched buffer and invalid aspect have explicit errors', () => {
  const source = rgba(1, 1, () => [0, 0, 0]);
  assert.throws(() => photoPalette({ ...source, width: 2 }), RangeError);
  for (const aspect of [0, -1, Infinity, NaN]) assert.throws(() => photoBackdrop(source, aspect), RangeError);
});
