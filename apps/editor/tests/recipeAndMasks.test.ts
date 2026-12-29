import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeRecipe, parseRecipe, applyRecipe } from '../src/editRecipe.ts';
import { defaultAdjustments } from '../src/adjustments.ts';
import { maskWeight, newMask, applyLocalAdjustments } from '../src/localAdjustments.ts';
import type { Edit } from '../src/editor.ts';
const initial: Edit = { ...defaultAdjustments, frame: 'white', frameWidth: 6, caption: 'keep' };
test('recipe round trip includes all global color and detail settings but excludes photo-specific composition', () => {
  const edit: Edit = { ...initial, curves: { rgb: [0,20,60,80,100], red: undefined }, hsl: { red: { hue: 10, saturation: 20, lightness: -10 } }, whiteBalance: { warmth: 12, tint: -20 }, vibrance: 21,
    grading: { shadows: { hue: 220, saturation: 14 }, balance: 5 }, blackWhite: { enabled: true, red: 10, green: 0, blue: -10 }, details: { sharpen: 44 }, effects: { grain: 10 }, geometry: { rotation: 90 }, masks: [newMask('radial', 'one')] };
  const parsed = parseRecipe(serializeRecipe(edit));
  assert.equal(parsed.caption, undefined); assert.equal(parsed.geometry, undefined); assert.equal(parsed.masks, undefined);
  assert.deepEqual(parsed.whiteBalance, edit.whiteBalance); assert.deepEqual(parsed.grading, edit.grading); assert.deepEqual(parsed.effects, edit.effects);
  const applied = applyRecipe({ ...initial, geometry: { rotation: 180 }, vibrance: 80 }, parsed);
  assert.equal(applied.caption, 'keep'); assert.equal(applied.geometry?.rotation, 180); assert.equal(applied.vibrance, 21);
  assert.equal(applyRecipe(applied, {}).vibrance, undefined);
});
test('recipe rejects future versions, unknown keys, prototype names, invalid ranges, oversized and malformed content', () => {
  const wrap = (edit: unknown) => JSON.stringify({ format: 'photoframe-recipe', version: 1, edit });
  for (const text of ['{', '{}', 'x'.repeat(100001), '{"format":"photoframe-recipe","version":2,"edit":{}}',
    wrap({ url: 'https://example.com/photo.png' }), wrap({ exposure: 4 }), wrap({ vibrance: '50' }), wrap({ details: { constructor: 10 } }),
    wrap({ constructor: 10 }), '{"format":"photoframe-recipe","version":1,"edit":{"__proto__":{"polluted":true}}}',
    wrap({ curves: { rgb: [0, 25, 70, 50, 100] } }), wrap({ hsl: { pink: {} } }), wrap({ whiteBalance: { warmth: null } })]) assert.throws(() => parseRecipe(text));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});
test('radial and linear masks are continuous, normalized, invertible and movable', () => {
  const mask = newMask('radial', 'one');
  assert.equal(maskWeight(mask, 0.5, 0.5), 1); assert.equal(maskWeight(mask, 0, 0), 0);
  for (let x = 0; x <= 1; x += .01) assert.ok(Math.abs(maskWeight(mask, x, .5) + maskWeight({ ...mask, invert: true }, x, .5) - 1) < 1e-10);
  assert.equal(maskWeight({ ...mask, enabled: false }, .5, .5), 0);
  const linear = newMask('linear', 'two');
  assert.equal(maskWeight(linear, .5, .5), .5);
  assert.ok(maskWeight(linear, .9, .5) > maskWeight(linear, .1, .5));
});
test('local exposure affects only masked pixels, preserves alpha and exact neutral', () => {
  const data = new Float32Array(5 * 5 * 4).fill(64);
  for (let i = 3; i < data.length; i += 4) data[i] = 117;
  const original = data.slice(), mask = newMask('radial', 'one');
  applyLocalAdjustments(data, 5, 5, { masks: [mask] }); assert.deepEqual(data, original);
  applyLocalAdjustments(data, 5, 5, { masks: [{ ...mask, exposure: 1 }] });
  assert.deepEqual(data.slice(0, 4), original.slice(0, 4));
  assert.ok(data[48] > 89 && data[48] < 91); assert.equal(data[51], 117);
  for (let i = 0; i < data.length; i += 4) { assert.equal(data[i], data[i+1]); assert.equal(data[i+1], data[i+2]); }
});
