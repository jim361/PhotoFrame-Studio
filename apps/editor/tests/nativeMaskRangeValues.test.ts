import test from 'node:test';
import assert from 'node:assert/strict';
import { validateNativeMaskRange, maskRangeColorHex, maskRangeColorSample } from '../src/nativeMaskRange.ts';

test('range values accept explicit bounds and preserve every supplied number', () => {
  for (const min of [0, .5, 1]) for (const max of [min, 1]) for (const feather of [.001, .1, 1]) {
    const range = { kind: 'luminance', min, max, feather }, text = JSON.stringify(range);
    validateNativeMaskRange(range); assert.equal(JSON.stringify(range), text);
  }
  for (const r of [0, .5, 1]) for (const tolerance of [0, 50, 100])
    validateNativeMaskRange({ kind: 'color', sample: { r, g: 0, b: 1 }, tolerance });
});
test('range values reject unsupported and malformed data without normalizing', () => {
  const luma = { kind: 'luminance', min: 0, max: 1, feather: .1 };
  const color = { kind: 'color', sample: { r: 1, g: 0, b: 0 }, tolerance: 50 };
  const invalid = [null, undefined, [], {}, { ...luma, kind: 'depth' }, { ...luma, extra: 0 },
    { ...luma, min: .8, max: .2 }, { ...luma, feather: 0 }, { ...luma, feather: .0009 },
    { ...color, sample: [1, 0, 0] }, { ...color, sample: null }, { ...color, sample: { r: 1, g: 0 } }];
  for (const base of [luma, color]) for (const key of Object.keys(base)) {
    const next: any = { ...base }; delete next[key]; invalid.push(next);
  }
  for (const bad of [NaN, Infinity, -Infinity, '1', null, undefined, -.0001, 1.0001]) {
    invalid.push({ ...luma, min: bad } as any, { ...luma, max: bad } as any,
      { ...color, sample: { r: 0, g: bad, b: 0 } } as any);
  }
  for (const bad of [NaN, -1, 101, '50', null]) invalid.push({ ...color, tolerance: bad } as any);
  for (const item of invalid) assert.throws(() => validateNativeMaskRange(item));
});
test('chosen sRGB swatches round-trip all 8-bit channel values, including gray and hue seam reds', () => {
  for (let value = 0; value < 256; value++) {
    const hex = value.toString(16).padStart(2, '0');
    for (const swatch of [`#${hex}0000`, `#00${hex}00`, `#0000${hex}`, `#${hex}${hex}${hex}`])
      assert.equal(maskRangeColorHex(maskRangeColorSample(swatch)), swatch);
  }
  for (const swatch of ['#ff0001', '#ff0100', '#000000', '#ffffff'])
    assert.equal(maskRangeColorHex(maskRangeColorSample(swatch)), swatch);
  for (const bad of ['red', '#fff', '#ffff0000', '#12345g', '#123456\n']) assert.throws(() => maskRangeColorSample(bad));
});
