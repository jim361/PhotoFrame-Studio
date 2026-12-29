import assert from 'node:assert/strict';
import test from 'node:test';
import { amberFade, applyFilmLook, buildGold200Lut, coastalBlue, ektar100, gold200, gold200LutSize, portra400, silverNoir, validFilmLook } from '../src/filmLook.ts';

test('Gold 200 LUT is deterministic and keeps the endpoints and reference gray', async () => {
  const lut = buildGold200Lut(), last = lut.length - 3;
  assert.equal(lut.length, gold200LutSize ** 3 * 3);
  assert.deepEqual(lut, buildGold200Lut());
  assert.ok(lut.every(x => x >= 0 && x <= 1));
  assert.deepEqual(Array.from(lut.slice(0, 3)), [0, 0, 0]);
  assert.deepEqual(Array.from(lut.slice(last)), [1, 1, 1]);
  const gray = new Uint8ClampedArray([118, 118, 118, 255]);
  await applyFilmLook(gray, 4, { id: gold200, strength: 100 });
  assert.ok(gray.slice(0, 3).every(x => Math.abs(x - 118) <= 1));
});

test('8-bit preview and 16-bit output share the look, strength and RGB order', async () => {
  const before = new Uint8ClampedArray([52, 126, 181, 113, 174, 88, 37, 255]);
  const zero = before.slice(), half = before.slice(), full = before.slice();
  const deep = Uint16Array.from([52, 126, 181, 174, 88, 37], n => n * 257);
  await applyFilmLook(zero, 4, { id: gold200, strength: 0 });
  await applyFilmLook(half, 4, { id: gold200, strength: 50 });
  await applyFilmLook(full, 4, { id: gold200, strength: 100 });
  await applyFilmLook(deep, 3, { id: gold200, strength: 100 });
  assert.deepEqual(zero, before);
  assert.notDeepEqual(full, before);
  assert.deepEqual([full[3], full[7]], [113, 255]);
  assert.ok(full[0] < full[1] && full[1] < full[2] && full[4] > full[5] && full[5] > full[6]);
  for (let p = 0; p < 2; p++) for (let c = 0; c < 3; c++) {
    const i = p * 4 + c;
    assert.ok(Math.abs(half[i] - (before[i] + full[i]) / 2) <= 1);
    assert.ok(Math.abs(full[i] - deep[p * 3 + c] / 257) <= 0.5);
  }
});

test('different stock IDs select different chromatic and tone responses across repeated switches', async () => {
  const before = Uint16Array.of(0, 0, 0, 12000, 12000, 12000, 44000, 44000, 44000, 48000, 23000, 12000, 65535, 65535, 65535);
  const results = new Map<string, Uint16Array>();
  for (const id of [portra400, ektar100, gold200, ektar100, portra400, gold200]) {
    const zero = before.slice(), full = before.slice(), half = before.slice();
    await applyFilmLook(zero, 3, { id, strength: 0 });
    await applyFilmLook(full, 3, { id, strength: 100 });
    await applyFilmLook(half, 3, { id, strength: 50 });
    assert.deepEqual(zero, before);
    assert.deepEqual(full.slice(0, 3), before.slice(0, 3));
    assert.deepEqual(full.slice(-3), before.slice(-3));
    for (let i = 0; i < before.length; i++) assert.ok(Math.abs(half[i] - (before[i] + full[i]) / 2) <= 1);
    if (results.has(id)) assert.deepEqual(full, results.get(id));
    results.set(id, full);
  }
  const p = results.get(portra400)!, e = results.get(ektar100)!;
  assert.notDeepEqual(p.slice(3, 9), e.slice(3, 9));
  assert.notDeepEqual(p.slice(9, 12), e.slice(9, 12));
  assert.ok(e[9] - e[11] > p[9] - p[11]);
  assert.ok(e.slice(9, 12).every(n => n > 0 && n < 65535));
});

test('invalid settings are rejected, and long owned buffers can be cancelled', async () => {
  for (const look of [null, [], { id: 'future', strength: 0 }, { id: gold200, strength: 0.1 }, { id: gold200, strength: 101 },
    { id: gold200, strength: 1, unexpected: true }]) assert.equal(validFilmLook(look), false);
  const signal = new AbortController();
  const pixels = new Uint16Array(262145 * 3).fill(27000);
  const pending = applyFilmLook(pixels, 3, { id: gold200, strength: 100 }, () => signal.signal.throwIfAborted());
  signal.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(pixels.at(-1), 27000);
});

test('creative LUTs give distinct monochrome, cool shadows and warm lifted blacks in both bit depths', async () => {
  const input = Uint8Array.of(0, 0, 0, 72, 72, 72, 193, 119, 82);
  const results = [];
  for (const id of [silverNoir, coastalBlue, amberFade]) {
    const full = input.slice(), half = input.slice(), zero = input.slice(), deep = Uint16Array.from(input, value => value * 257);
    await applyFilmLook(zero, 3, { id, strength: 0 });
    await applyFilmLook(half, 3, { id, strength: 50 });
    await applyFilmLook(full, 3, { id, strength: 100 });
    await applyFilmLook(deep, 3, { id, strength: 100 });
    assert.deepEqual(zero, input);
    for (let i = 0; i < full.length; i++) {
      assert.ok(Math.abs(deep[i] / 257 - full[i]) <= 0.51);
      assert.ok(Math.abs(half[i] - (input[i] + full[i]) / 2) <= 1);
    }
    results.push(full);
  }
  const [silver, blue, amber] = results;
  assert.deepEqual(silver.slice(6), Uint8Array.of(silver[6], silver[6], silver[6]));
  assert.ok(blue[5] - blue[3] > 24);
  assert.ok(amber[0] > amber[1] && amber[2] > 0 && amber[3] - amber[5] > 20);
});
