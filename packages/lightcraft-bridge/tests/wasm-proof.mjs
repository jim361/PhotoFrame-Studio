import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { proofDirectory } from './proof-paths.mjs';

const fixtures = proofDirectory('BRIDGE_PROOF_FIXTURE_DIR');
const wasm = await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url));
await init({ module_or_path: wasm });

function rendered(photo, exposure) {
  const frame = photo.render(exposure, photo.width, photo.height);
  try {
    assert.equal(frame.width, photo.width);
    assert.equal(frame.height, photo.height);
    const rgba = frame.take_rgba();
    assert.equal(frame.take_rgba().length, 0);
    return rgba;
  } finally { frame.free(); }
}

for (const name of ['opaque.png', 'opaque.jpg']) {
  const source = await readFile(new URL(name, fixtures));
  const before = source.slice();
  const photo = new LightCraftPhoto(source);
  try {
    assert.equal(photo.source_width, 6); assert.equal(photo.source_height, 4);
    const zero = rendered(photo, 0), plus = rendered(photo, 1);
    assert.deepEqual(source, before);
    for (let p = 0; p < zero.length; p += 4) {
      assert.ok(Math.abs(zero[p] - 64) <= 2, `${name} 0 EV: ${zero[p]}`);
      assert.ok(Math.abs(plus[p] - 90) <= 2, `${name} +1 EV: ${plus[p]}`);
      assert.equal(zero[p + 3], 255); assert.equal(plus[p + 3], 255);
    }
    assert.deepEqual(rendered(photo, 0), zero);
    assert.ok(photo.cache_bytes() > 0);
    photo.clear_cache(); assert.equal(photo.cache_bytes(), 0);
    assert.deepEqual(rendered(photo, 0), zero);
    for (const ev of [NaN, Infinity, -5.01, 5.01]) assert.throws(() => photo.render(ev, 1, 1));
    assert.throws(() => photo.render(0, 4096, 4096));
    console.log(`${name}: original immutable, 0/+1 EV, cache roundtrip PASS`);
  } finally { photo.free(); }
}

for (const alpha of [0, 254]) {
  const source = await readFile(new URL(`transparent-${alpha}.png`, fixtures));
  const before = source.slice();
  let error;
  try { new LightCraftPhoto(source).free(); } catch (caught) { error = caught; }
  assert.match(String(error), /투명/);
  assert.deepEqual(source, before);
}
console.log('transparent alpha 0/254: explicit rejection PASS');

const orders = [
  [0, 1, 2, 3, 4, 5], [2, 1, 0, 5, 4, 3], [5, 4, 3, 2, 1, 0], [3, 4, 5, 0, 1, 2],
  [0, 3, 1, 4, 2, 5], [3, 0, 4, 1, 5, 2], [5, 2, 4, 1, 3, 0], [2, 5, 1, 4, 0, 3],
];
for (const extension of ['png', 'jpg']) {
 let baseline;
 for (let orientation = 1; orientation <= 8; orientation++) {
  const source = await readFile(new URL(`orientation-${orientation}.${extension}`, fixtures));
  const photo = new LightCraftPhoto(source);
  try {
    assert.equal(photo.exif_orientation, orientation);
    assert.equal(photo.source_width, 3); assert.equal(photo.source_height, 2);
    assert.equal(photo.width, orientation >= 5 ? 2 : 3);
    assert.equal(photo.height, orientation >= 5 ? 3 : 2);
    const rgba = rendered(photo, 0);
    if (orientation === 1) baseline = rgba;
    for (let i = 0; i < 6; i++) for (let c = 0; c < 4; c++) {
      assert.ok(Math.abs(rgba[i * 4 + c] - baseline[orders[orientation - 1][i] * 4 + c]) <= 1);
    }
  } finally { photo.free(); }
 }
}
console.log('JPEG/PNG EXIF orientations 1..8: dimensions, pixel order, original metadata PASS');
console.log(`WASM smoke PASS (${wasm.byteLength} bytes)`);
