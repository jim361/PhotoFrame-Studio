import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { proofDirectory, proofReport, writeProofFile } from './proof-paths.mjs';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { readRgb16 } from './stage3-fixtures.mjs';

const root = proofDirectory('BRIDGE_TIFF_FIXTURE_DIR');
const resultPath = proofReport('tiff-wasm-result.json');
const manifest = JSON.parse(await readFile(new URL('manifest.json', root)));
const source = name => readFile(new URL(name, root));
const hash = b => createHash('sha256').update(b).digest('hex');
await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const neutral = { format: 'photoframe-lightcraft', version: 2, revision: manifest.revision, process: 2, controls: {} };
const text = JSON.stringify(neutral);
const code = (x, y) => y === 0 && x < 2 ? [30000 + x, 30000 + x, 30000 + x]
  : [12000 + x % 96 * 200 + y % 64 * 17, 9000 + x % 96 * 110 + y % 64 * 80, 8000 + x % 96 * 61 + y % 64 * 140];
let maximum = 0;
for (const c of manifest.valid) {
  const bytes = await source(c.file), original = hash(bytes), p = new LightCraftPhoto(bytes);
  try {
    const o = c.orientation, [w, h] = o >= 5 ? [64, 96] : [96, 64];
    assert.equal(p.source_width, 96); assert.equal(p.source_height, 64); assert.equal(p.width, w); assert.equal(p.height, h);
    assert.equal(p.exif_orientation, o); assert.equal(p.bit_depth, 16); assert.equal(p.color_space, c.space); assert.equal(p.color_origin, c.origin);
    const frame = p.render_settings(text, 4096, 4096); let rgba;
    try { assert.equal(frame.width, w); assert.equal(frame.height, h); rgba = frame.take_rgba(); } finally { frame.free(); }
    const old = p.render(0, w, h);
    try { assert.deepEqual(old.take_rgba(), rgba); } finally { old.free(); }
    const png = p.export_png16(text, 2048, 2048), out = readRgb16(png);
    assert.equal(out.width, w); assert.equal(out.height, h); assert.equal(p.cache_bytes(), 0);
    if (c.space === 'Srgb') {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const [sx, sy] = o === 1 ? [x, y] : o === 2 ? [95 - x, y] : o === 3 ? [95 - x, 63 - y] : o === 4 ? [x, 63 - y]
          : o === 5 ? [y, x] : o === 6 ? [y, 63 - x] : o === 7 ? [95 - y, 63 - x] : [95 - y, x];
        const want = code(sx, sy), i = y * w + x;
        for (let ch = 0; ch < 3; ch++) {
          const error = Math.abs(out.samples[i * 3 + ch] - want[ch]); maximum = Math.max(maximum, error); assert.ok(error <= 2, c.file);
          assert.ok(Math.abs(rgba[i * 4 + ch] - Math.round(out.samples[i * 3 + ch] / 257)) <= 1);
        }
      }
    }
    assert.ok(new Set(out.samples).size > 256); assert.ok(out.samples.some(v => v % 257));
    const decoded = new LightCraftPhoto(png);
    try { assert.equal(decoded.bit_depth, 16); assert.equal(decoded.color_space, 'Srgb'); assert.equal(decoded.color_origin, 'IccMatrixTrc'); assert.equal(decoded.exif_orientation, 1); }
    finally { decoded.free(); }
    assert.equal(hash(bytes), original);
    if (c.file === 'limit20mib.tif') { const below = new LightCraftPhoto(bytes.subarray(0, bytes.length - 1)); below.free(); }
  } finally { p.free(); }
}
for (const c of manifest.invalid) {
  const bytes = await source(c.file);
  assert.throws(() => new LightCraftPhoto(bytes), new RegExp(c.message));
}

// Exercise one immutable TIFF with the existing v2 pipeline and invalid-input recovery.
const input = await source('untagged.tif'), p = new LightCraftPhoto(input);
try {
  const edited = JSON.stringify({ ...neutral, controls: { 'light.exposure': .5 },
    composition: { rotation: 90, flipX: true, flipY: false, crop: { x0: .125, y0: .25, x1: .875, y1: .875 } },
    masks: [{ id: 1, enabled: true, invert: false, shape: { kind: 'linear', start: { x: .1, y: .2 }, end: { x: .8, y: .7 } },
      adjust: { exposure: .5, contrast: 0, saturation: 0, amount: 100 } }] });
  const a = p.export_png16(edited, 2048, 2048); assert.equal(p.cache_bytes(), 0); p.clear_cache();
  assert.deepEqual(p.export_png16(edited, 2048, 2048), a);
  assert.throws(() => p.export_png16('{}', 2048, 2048)); assert.equal(p.cache_bytes(), 0);
  assert.deepEqual(p.export_png16(edited, 2048, 2048), a);
  const out = readRgb16(a); assert.equal(out.width, 48); assert.equal(out.height, 60);
} finally { p.free(); }
const result = { status: 'PASS', valid: manifest.valid.length, invalid: manifest.invalid.length, maximumU16CodeError: maximum };
await writeProofFile(resultPath, JSON.stringify(result, null, 2));
console.log('TIFF actual WASM PASS', JSON.stringify(result));
