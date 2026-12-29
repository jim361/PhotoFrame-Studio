import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAdjustments, defaultAdjustments } from '../src/adjustments.ts';
import type { Adjustments } from '../src/adjustments.ts';
import { createColorTransform, curveInputs, evaluateCurve, getCurve, getHsl, hasColorDetails, hslBands, setCurvePoint } from '../src/colorDetails.ts';
import type { ColorDetailSettings, CurvePoints } from '../src/colorDetails.ts';

const process = (input: number[], edit: ColorDetailSettings & Partial<Adjustments> = {}) => {
  const output = new Uint8ClampedArray(input);
  applyAdjustments(output, { ...defaultAdjustments, ...edit });
  return [...output];
};
const grayRamp = Array.from({ length: 256 }, (_, i) => [i, i, i, i]).flat();
const zeroHsl = { hue: 0, saturation: 0, lightness: 0 };
const rgbAtHue = (hue: number, round = true) => {
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const value = (0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
    return round ? Math.round(value) : value;
  };
  return [channel(0), channel(8), channel(4), 255];
};

test('absent and explicit neutral color settings preserve pixels and existing adjustments exactly', () => {
  const input = [...grayRamp, 20, 130, 253, 0, 220, 77, 16, 99];
  const neutral = { curves: { rgb: curveInputs, red: curveInputs, green: curveInputs, blue: curveInputs }, hsl: { red: zeroHsl } };
  assert.equal(hasColorDetails(neutral), false);
  assert.deepEqual(process(input, neutral), input);
  const basic = { brightness: -46, contrast: -46, temperature: -41, saturation: -50, exposure: 0.4, shadows: 30, highlights: -15 };
  assert.deepEqual(process(input, { ...basic, ...neutral }), process(input, basic));
});

test('curve edits constrain adjacent output values without mutating source state', () => {
  const original: CurvePoints = [5, 30, 55, 80, 95];
  assert.deepEqual(setCurvePoint(original, 2, 99), [5, 30, 80, 80, 95]);
  assert.deepEqual(setCurvePoint(original, 0, -10), [0, 30, 55, 80, 95]);
  assert.deepEqual(setCurvePoint(original, 4, 200), [5, 30, 55, 80, 100]);
  assert.deepEqual(original, [5, 30, 55, 80, 95]);
});

test('curve interpolation passes through anchors and has no reversals or overshoot', () => {
  for (let seed = 0; seed < 80; seed++) {
    const points = Array.from({ length: 5 }, (_, i) => ((seed + 7) * (i + 11) * 37) % 101).sort((a, b) => a - b) as unknown as CurvePoints;
    curveInputs.forEach((input, i) => assert.equal(evaluateCurve(points, input), points[i]));
    let previous = -1;
    for (let x = 0; x <= 100; x += 0.25) {
      const y = evaluateCurve(points, x);
      assert.ok(y >= previous - 1e-10 && y >= points[0] && y <= points[4]);
      previous = y;
    }
  }
});

test('linked RGB curve preserves neutral ramps and independent R curve changes only red', () => {
  const curve: CurvePoints = [5, 17, 50, 83, 95];
  const ramp = process(grayRamp, { curves: { rgb: curve } });
  for (let i = 0; i < 256; i++) {
    assert.equal(ramp[i * 4], ramp[i * 4 + 1]);
    assert.equal(ramp[i * 4], ramp[i * 4 + 2]);
    assert.equal(ramp[i * 4 + 3], i);
    if (i) assert.ok(ramp[i * 4] >= ramp[(i - 1) * 4]);
  }
  const output = process([64, 90, 130, 177], { curves: { red: [0, 40, 60, 80, 100] } });
  assert.ok(output[0] > 64);
  assert.deepEqual(output.slice(1), [90, 130, 177]);
});

test('basic edits feed float values into master then independent curves without an intermediate byte round', () => {
  const master: CurvePoints = [0, 10, 55, 85, 100], red: CurvePoints = [5, 30, 60, 90, 100];
  for (let value = 1; value < 200; value += 3) {
    const exposed = value * 2 ** 0.013;
    const combined = evaluateCurve(red, evaluateCurve(master, exposed / 255 * 100)) * 2.55;
    const expected = new Uint8ClampedArray([combined])[0];
    assert.equal(process([value, value, value, 255], { brightness: 1.3, curves: { rgb: master, red } })[0], expected);
  }
});

test('red HSL independently rotates hue, removes saturation and adjusts lightness', () => {
  assert.deepEqual(process([255, 0, 0, 100], { hsl: { red: { ...zeroHsl, hue: 30 } } }), [255, 128, 0, 100]);
  assert.deepEqual(process([255, 0, 0, 100], { hsl: { red: { ...zeroHsl, saturation: -100 } } }), [128, 128, 128, 100]);
  assert.deepEqual(process([255, 0, 0, 100], { hsl: { red: { ...zeroHsl, lightness: 100 } } }), [255, 128, 128, 100]);
  assert.deepEqual(process([255, 0, 0, 100], { hsl: { red: { ...zeroHsl, lightness: -100 } } }), [128, 0, 0, 100]);
});

test('selective red changes leave other hue anchors unchanged and classification uses the source hue once', () => {
  const edit = { hsl: { red: { hue: 30, saturation: -20, lightness: 10 }, orange: { ...zeroHsl, hue: -30 } } };
  for (const hue of [60, 120, 180, 240, 270, 300]) assert.deepEqual(process(rgbAtHue(hue), edit), rgbAtHue(hue));
  assert.deepEqual(process([255, 0, 0, 255], { hsl: { red: { ...zeroHsl, hue: 30 }, orange: { ...zeroHsl, hue: -30 } } }), [255, 128, 0, 255]);
});

test('HSL preserves every neutral byte and fades adjustments on near-neutral color noise', () => {
  const hsl = Object.fromEntries(hslBands.map(({ key }) => [key, { hue: 30, saturation: 100, lightness: 100 }]));
  assert.deepEqual(process(grayRamp, { hsl }), grayRamp);
  for (const color of [[128, 129, 128, 255], [1, 0, 0, 255], [254, 255, 255, 255]]) {
    const output = process(color, { hsl });
    assert.ok(output.slice(0, 3).every((value, i) => Math.abs(value - color[i]) <= 2));
  }
});

test('hue adjustments wrap smoothly through red and every anchor boundary', () => {
  const edit = { hsl: Object.fromEntries(hslBands.map(({ key }, i) => [key, { hue: i % 2 ? 30 : -30, saturation: i % 2 ? 80 : -80, lightness: i % 2 ? -50 : 50 }])) };
  let previous = process(rgbAtHue(359.5), edit);
  for (let h = 0; h <= 360; h += 0.5) {
    const output = process(rgbAtHue(h % 360), edit);
    // Opposing maximum hue shifts can steepen a half-degree step; include input byte rounding.
    assert.ok(output.slice(0, 3).every((value, i) => Math.abs(value - previous[i]) <= 16), `hue ${h}`);
    previous = output;
  }
  const transform = createColorTransform(edit)!;
  for (const { hue } of hslBands) {
    const leftRgb = rgbAtHue((hue + 359.999) % 360, false), rightRgb = rgbAtHue((hue + 0.001) % 360, false);
    const left = [...transform(leftRgb[0], leftRgb[1], leftRgb[2])];
    const right = [...transform(rightRgb[0], rightRgb[1], rightRgb[2])];
    assert.ok(left.every((value, i) => Math.abs(value - right[i]) < 0.1), `boundary ${hue}`);
  }
});

test('positive selective saturation bounds low-chroma amplification instead of colorizing noise', () => {
  const input = [132, 124, 124, 255];
  const output = process(input, { hsl: { red: { ...zeroHsl, saturation: 100 } } });
  assert.ok(Math.max(...output.slice(0, 3)) - Math.min(...output.slice(0, 3)) <= 16);
  assert.deepEqual(process([128, 127, 127, 255], { hsl: { red: { hue: 30, saturation: 100, lightness: 100 } } }), [128, 127, 127, 255]);
});

test('curve and HSL values are bounded and non-finite input falls back to neutral', () => {
  assert.deepEqual(getCurve({ curves: { rgb: [NaN, -9, 120, 5, Infinity] } }, 'rgb'), [0, 0, 100, 100, 100]);
  assert.deepEqual(getHsl({ hsl: { red: { hue: 90, saturation: -200, lightness: NaN } } }, 'red'), { hue: 30, saturation: -100, lightness: 0 });
  assert.deepEqual(process([43, 98, 176, 70], { hsl: { red: { hue: NaN, saturation: Infinity, lightness: NaN } } }), [43, 98, 176, 70]);
});
