import assert from 'node:assert/strict';
import test from 'node:test';
import { createFinishingTransform, getWhiteBalanceGains } from '../src/colorTools.ts';
import type { ColorToolsSettings } from '../src/colorTools.ts';

type RGB = readonly [number, number, number];
const process = (input: RGB, edit: ColorToolsSettings = {}): RGB => {
  const transform = createFinishingTransform(edit);
  return transform ? [...transform(...input)] : [...input];
};
const close = (actual: number, expected: number, tolerance = 1e-10) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
const chroma = (rgb: RGB) => Math.max(...rgb) - Math.min(...rgb);
const luma = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const bw = { enabled: true, red: 0, green: 0, blue: 0 };
const tint = { hue: 0, saturation: 100 };

test('absent and explicit neutral settings are exact identity; WB is separate from finishing', () => {
  const edits: (ColorToolsSettings | undefined)[] = [undefined, {}, {
    whiteBalance: { warmth: 0, tint: 0 }, vibrance: 0,
    blackWhite: { ...bw, enabled: false, red: 100 },
    grading: { shadows: { hue: 360, saturation: 0 }, midtones: { hue: 90, saturation: 0 }, highlights: { hue: 100, saturation: 0 }, balance: 100 },
  }, { whiteBalance: { warmth: 100, tint: 100 } }];
  for (const edit of edits) assert.equal(createFinishingTransform(edit), undefined);
  assert.deepEqual(getWhiteBalanceGains(), [1, 1, 1]);
  assert.deepEqual(getWhiteBalanceGains({ whiteBalance: { warmth: 0, tint: 0 } }), [1, 1, 1]);
  assert.deepEqual(process([17.123456789, 98.7654321, 255]), [17.123456789, 98.7654321, 255]);
});

test('relative warmth and tint have distinct positive linear gains and colorize neutral gray', () => {
  const warm = getWhiteBalanceGains({ whiteBalance: { warmth: 100, tint: 0 } });
  assert.ok(warm[0] > 1 && warm[2] < 1);
  assert.equal(warm[1], 1);
  close(warm[0], Math.SQRT2);
  const magenta = getWhiteBalanceGains({ whiteBalance: { warmth: 0, tint: 100 } });
  assert.equal(magenta[0], magenta[2]);
  assert.ok(magenta[0] > magenta[1]);
  for (const warmth of [-100, 0, 100]) for (const tint of [-100, 0, 100]) {
    const gains = getWhiteBalanceGains({ whiteBalance: { warmth, tint } });
    const inverse = getWhiteBalanceGains({ whiteBalance: { warmth: -warmth, tint: -tint } });
    gains.forEach((gain, i) => { assert.ok(gain > 0 && Number.isFinite(gain)); close(gain * inverse[i], 1); });
    close(gains[0] * gains[1] * gains[2], 1);
  }
});

test('positive vibrance favors low saturation and never creates color on a gray ramp', () => {
  const low: RGB = [140, 120, 120], high: RGB = [240, 30, 30];
  const lowGain = chroma(process(low, { vibrance: 100 })) / chroma(low);
  const highGain = chroma(process(high, { vibrance: 100 })) / chroma(high);
  assert.ok(lowGain > highGain && highGain >= 1);
  for (const vibrance of [-100, -50, 50, 100]) for (let v = 0; v <= 255; v++) {
    assert.deepEqual(process([v, v, v], { vibrance }), [v, v, v]);
  }
  assert.deepEqual(process([255, 0, 0], { vibrance: 100 }), [255, 0, 0]);
});

test('negative vibrance desaturates; -100 is gray and preserves display luma', () => {
  const input: RGB = [175.25, 84.5, 23.125];
  assert.ok(chroma(process(input, { vibrance: -50 })) < chroma(input));
  const output = process(input, { vibrance: -100 });
  close(chroma(output), 0);
  close(output[0], luma(input));
});

test('grading selects shadow/midtone/highlight bands independently', () => {
  for (const band of ['shadows', 'midtones', 'highlights'] as const) {
    const edit = { grading: { [band]: tint } };
    const strengths = [32, 128, 223].map(v => chroma(process([v, v, v], edit)));
    const index = band === 'shadows' ? 0 : band === 'midtones' ? 1 : 2;
    assert.ok(strengths[index] > strengths[(index + 1) % 3] && strengths[index] > strengths[(index + 2) % 3], band);
  }
  assert.deepEqual(process([224, 224, 224], { grading: { shadows: tint } }), [224, 224, 224]);
  assert.deepEqual(process([32, 32, 32], { grading: { highlights: tint } }), [32, 32, 32]);
});

test('grading hue targets red/green/blue and 360 degrees wraps exactly to red', () => {
  for (const [hue, channel] of [[0, 0], [120, 1], [240, 2]]) {
    const output = process([128, 128, 128], { grading: { midtones: { hue, saturation: 100 } } });
    assert.ok(output[channel] > output[(channel + 1) % 3] && output[channel] > output[(channel + 2) % 3]);
  }
  const red = process([111, 99, 140], { grading: { midtones: tint } });
  assert.deepEqual(process([111, 99, 140], { grading: { midtones: { ...tint, hue: 360 } } }), red);
});

test('grading transitions are continuous at tone boundaries and balance moves the masks', () => {
  const grading = { shadows: tint, midtones: { hue: 120, saturation: 100 }, highlights: { hue: 240, saturation: 100 } };
  for (const balance of [-100, 0, 100]) {
    for (const value of [0.25, 0.5, 0.75]) {
      const v = (value - balance / 400) * 255;
      if (v <= 0 || v >= 255) continue;
      const left = process([v - 1e-5, v - 1e-5, v - 1e-5], { grading: { ...grading, balance } });
      const right = process([v + 1e-5, v + 1e-5, v + 1e-5], { grading: { ...grading, balance } });
      left.forEach((channel, i) => close(channel, right[i], 0.001));
    }
  }
  const positive = process([128, 128, 128], { grading: { highlights: tint, balance: 100 } });
  const negative = process([128, 128, 128], { grading: { highlights: tint, balance: -100 } });
  assert.ok(chroma(positive) > chroma(negative));
});

test('grading preserves black/white and display luma, compressing gamut instead of hard clipping', () => {
  const edit = { vibrance: 100, grading: { shadows: tint, midtones: tint, highlights: tint, balance: 100 } };
  assert.deepEqual(process([0, 0, 0], edit), [0, 0, 0]);
  assert.deepEqual(process([255, 255, 255], edit), [255, 255, 255]);
  for (const input of [[254, 30, 10], [20, 250, 12], [70, 30, 253], [128, 128, 128]] as RGB[]) {
    const output = process(input, edit);
    close(luma(output), luma(input));
    assert.ok(output.every(value => value >= 0 && value <= 255));
  }
});

test('default B&W mixer uses linear Rec.709, with exact gray and endpoint preservation', () => {
  const encode = (v: number) => 255 * (1.055 * v ** (1 / 2.4) - 0.055);
  for (const [input, weight] of [[[255, 0, 0], 0.2126], [[0, 255, 0], 0.7152], [[0, 0, 255], 0.0722]] as [RGB, number][]) {
    const output = process(input, { blackWhite: bw });
    output.forEach(value => close(value, encode(weight)));
  }
  for (let v = 0; v <= 255; v++) assert.deepEqual(process([v, v, v], { blackWhite: bw }), [v, v, v]);
});

test('B&W channels adjust nonnegative weights independently and renormalize the sum', () => {
  const channels = ['red', 'green', 'blue'] as const;
  const primaries: RGB[] = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
  for (const [index, channel] of channels.entries()) {
    const increased = { blackWhite: { ...bw, [channel]: 100 } };
    assert.ok(process(primaries[index], increased)[0] > process(primaries[index], { blackWhite: bw })[0]);
    assert.ok(process(primaries[(index + 1) % 3], increased)[0] < process(primaries[(index + 1) % 3], { blackWhite: bw })[0]);
    assert.deepEqual(process(primaries[index], { blackWhite: { ...bw, [channel]: -100 } }), [0, 0, 0]);
    assert.deepEqual(process([255, 255, 255], increased), [255, 255, 255]);
  }
  const input: RGB = [43, 157, 231];
  assert.deepEqual(process(input, { blackWhite: { ...bw, red: -100, green: -100, blue: -100 } }), process(input, { blackWhite: bw }));
});

test('B&W runs last and stays achromatic with vibrance and every grading band enabled', () => {
  const finishing = { vibrance: 75, grading: { shadows: tint, midtones: { hue: 130, saturation: 100 }, highlights: { hue: 260, saturation: 100 } } };
  const mixer = { ...bw, red: 70, green: -80, blue: 90 };
  for (const input of [[32, 16, 90], [100, 180, 55], [250, 210, 180]] as RGB[]) {
    const output = process(input, { ...finishing, blackWhite: mixer });
    assert.equal(output[0], output[1]); assert.equal(output[1], output[2]);
    const expected = process(process(input, finishing), { blackWhite: mixer });
    output.forEach((value, i) => close(value, expected[i]));
  }
});

test('non-finite settings fall back to neutral; finite out-of-range settings are clamped', () => {
  assert.deepEqual(getWhiteBalanceGains({ whiteBalance: { warmth: NaN, tint: Infinity } }), [1, 1, 1]);
  assert.deepEqual(getWhiteBalanceGains({ whiteBalance: { warmth: 1000, tint: -1000 } }), getWhiteBalanceGains({ whiteBalance: { warmth: 100, tint: -100 } }));
  assert.equal(createFinishingTransform({ vibrance: NaN, grading: { shadows: { hue: Infinity, saturation: NaN }, balance: -Infinity } }), undefined);
  const input: RGB = [71, 140, 220];
  assert.deepEqual(process(input, { vibrance: 1000 }), process(input, { vibrance: 100 }));
  assert.deepEqual(process(input, { blackWhite: { ...bw, red: NaN, green: Infinity, blue: -Infinity } }), process(input, { blackWhite: bw }));
  assert.deepEqual(process(input, { blackWhite: { ...bw, red: -1000, green: 1000 } }), process(input, { blackWhite: { ...bw, red: -100, green: 100 } }));
  assert.deepEqual(process(input, { grading: { midtones: { hue: -90, saturation: 200 }, balance: 500 } }), process(input, { grading: { midtones: tint, balance: 100 } }));
  const invalidHue = { grading: { midtones: { hue: NaN, saturation: 100 } } };
  assert.deepEqual(process(input, invalidHue), process(input, { grading: { midtones: tint } }));
});

test('extreme combined settings and malformed pixels stay finite and within gamut', () => {
  for (const vibrance of [-100, 100]) for (const balance of [-100, 100]) for (const enabled of [false, true]) {
    const transform = createFinishingTransform({ vibrance, grading: { shadows: tint, midtones: { hue: 120, saturation: 100 }, highlights: { hue: 240, saturation: 100 }, balance }, blackWhite: { enabled, red: 100, green: -100, blue: 100 } })!;
    const values = [0, 1, 32, 128, 224, 254, 255, -50, 500, NaN, Infinity, -Infinity];
    for (const r of values) for (const g of values) for (const b of values) {
      const output = transform(r, g, b);
      assert.ok(output.every(v => Number.isFinite(v) && v >= 0 && v <= 255));
      if (enabled) { assert.equal(output[0], output[1]); assert.equal(output[1], output[2]); }
    }
  }
});

test('transform snapshots settings, returns floats, and reuses only its own result buffer', () => {
  const edit = { vibrance: 20.5, grading: { midtones: { hue: 120, saturation: 44.5 } }, blackWhite: { ...bw, enabled: false } };
  const before = structuredClone(edit);
  const transform = createFinishingTransform(edit)!;
  const other = createFinishingTransform(edit)!;
  const input: RGB = [30.125, 100.25, 205.5];
  const first = transform(...input), snapshot = [...first];
  assert.ok(first.some(v => v !== Math.round(v)));
  assert.notEqual(first, other(...input));
  assert.deepEqual(edit, before);
  edit.vibrance = -100; edit.grading.midtones.hue = 0; edit.blackWhite.enabled = true;
  assert.deepEqual(transform(...input), snapshot);
  assert.equal(first, transform(2, 3, 4));
  assert.notDeepEqual(first, snapshot);
});
