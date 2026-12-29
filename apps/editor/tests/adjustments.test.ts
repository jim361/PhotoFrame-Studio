import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAdjustments, defaultAdjustments, hasAdjustments } from '../src/adjustments.ts';
import type { Adjustments } from '../src/adjustments.ts';

function process(values: number[], edit: Partial<Adjustments>) {
  const data = new Uint8ClampedArray(values);
  applyAdjustments(data, { ...defaultAdjustments, ...edit });
  return [...data];
}
const gray = (value: number, edit: Partial<Adjustments>) => process([value, value, value, 255], edit)[0];
const ramp = Array.from({ length: 256 }, (_, i) => [i, i, i, i]).flat();
const linear = (byte: number) => byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4;

test('zero or absent new settings are exact identity, including alpha', () => {
  const input = [...ramp, 12, 128, 251, 0, 40, 73, 201, 128];
  assert.deepEqual(process(input, {}), input);
  assert.equal(hasAdjustments({ brightness: 0, contrast: 0, temperature: 0, saturation: 0 }), false);
});

test('legacy controls retain their previous byte values when new settings are absent', () => {
  const input = [...ramp, 254, 13, 41, 128, 43, 188, 26, 255];
  for (const edit of [
    { brightness: -46, contrast: -46, temperature: -41, saturation: -50 },
    { brightness: 25, contrast: 30, temperature: 15, saturation: 40 },
  ]) {
    const expected = new Uint8ClampedArray(input);
    for (let i = 0; i < expected.length; i += 4) {
      const r = ((expected[i] * 2 ** (edit.brightness / 100) - 128) * (1 + edit.contrast / 100) + 128) + edit.temperature * 0.24;
      const g = ((expected[i + 1] * 2 ** (edit.brightness / 100) - 128) * (1 + edit.contrast / 100) + 128);
      const b = ((expected[i + 2] * 2 ** (edit.brightness / 100) - 128) * (1 + edit.contrast / 100) + 128) - edit.temperature * 0.24;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      expected[i] = y + (r - y) * (1 + edit.saturation / 100);
      expected[i + 1] = y + (g - y) * (1 + edit.saturation / 100);
      expected[i + 2] = y + (b - y) * (1 + edit.saturation / 100);
    }
    assert.deepEqual(process(input, edit), [...expected]);
  }
});

test('one EV doubles or halves linear light rather than encoded byte values', () => {
  for (const value of [32, 64, 96, 128]) for (const exposure of [-1, 1]) {
    const result = gray(value, { exposure });
    assert.ok(Math.abs(linear(result) - linear(value) * 2 ** exposure) < 0.004);
  }
  assert.equal(gray(128, { exposure: 1 }), 176);
  assert.equal(gray(128, { brightness: 100 }), 255);
});

test('tonal sliders change their own ranges and preserve the opposite range', () => {
  for (const sign of [-1, 1]) {
    for (const [key, target, unaffected] of [
      ['shadows', 64, 230], ['highlights', 220, 32], ['blacks', 24, 128], ['whites', 240, 128],
    ] as const) {
      assert.ok((gray(target, { [key]: sign * 80 }) - target) * sign > 0, key);
      assert.equal(gray(unaffected, { [key]: sign * 80 }), unaffected, key);
    }
  }
  assert.equal(gray(0, { shadows: 100 }), 0);
  assert.ok(gray(0, { blacks: 100 }) > 0);
});

test('extreme and mixed settings keep grayscale ramps monotone, neutral and alpha intact', () => {
  for (const exposure of [-3, 0, 3]) for (const shadows of [-100, 0, 100])
    for (const highlights of [-100, 0, 100]) for (const blacks of [-100, 0, 100]) for (const whites of [-100, 0, 100]) {
      const edit = { exposure, shadows, highlights, blacks, whites };
      const output = process(ramp, edit);
      for (let i = 0; i < 256; i++) {
        assert.equal(output[i * 4 + 3], i);
        assert.equal(output[i * 4], output[i * 4 + 1]);
        assert.equal(output[i * 4], output[i * 4 + 2]);
        if (i) assert.ok(output[i * 4] >= output[(i - 1) * 4], `${JSON.stringify(edit)} at ${i}`);
      }
    }
});

test('highlight compression retains distinct values that exposure alone clips', () => {
  assert.equal(gray(192, { exposure: 1 }), 255);
  assert.equal(gray(230, { exposure: 1 }), 255);
  const first = gray(192, { exposure: 1, highlights: -100 });
  const second = gray(230, { exposure: 1, highlights: -100 });
  assert.ok(first < second && second < 255);
});

test('unclipped color ratios remain stable in linear light', () => {
  const original = [90, 120, 160, 173];
  const result = process(original, { exposure: 0.4, highlights: -35 });
  const gains = result.slice(0, 3).map((value, i) => linear(value) / linear(original[i]));
  assert.ok(Math.max(...gains) - Math.min(...gains) < 0.025);
  assert.equal(result[3], 173);
});

test('lifting black adds a neutral floor without amplifying one-code color noise', () => {
  for (const input of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
    const output = process([...input, 255], { blacks: 100 }).slice(0, 3);
    assert.ok(Math.max(...output) - Math.min(...output) <= 2);
    assert.ok(Math.min(...output) >= 19);
  }
  assert.deepEqual(process([120, 145, 170, 255], { blacks: 100 }), [120, 145, 170, 255]);
});

test('out-of-gamut exposure preserves luminance and hue direction by reducing chroma', () => {
  const input = [180, 65, 30, 255];
  const output = process(input, { exposure: 1.5 });
  const source = input.slice(0, 3).map(linear);
  const target = output.slice(0, 3).map(linear);
  const y = (rgb: number[]) => rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  assert.ok(Math.abs(y(target) - y(source) * 2 ** 1.5) < 0.005);
  assert.ok(Math.abs((target[0] - target[1]) / (target[1] - target[2]) - (source[0] - source[1]) / (source[1] - source[2])) < 0.12);
});

test('invalid settings do not poison pixels and out-of-range values are bounded', () => {
  const input = [24, 80, 162, 70, 200, 210, 240, 255];
  assert.deepEqual(process(input, { exposure: NaN, shadows: Infinity }), input);
  assert.deepEqual(process(input, { exposure: 99 }), process(input, { exposure: 3 }));
});
