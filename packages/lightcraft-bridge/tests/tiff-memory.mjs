// Once, in a fresh Node process: 12MP RGB16 TIFF source; 1280 preview and <=4MP deep only.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';

const wasm = await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const bytes = await readFile(new URL('../../../work/engine-research/tiff-fixtures/memory12mp.tif', import.meta.url));
assert.ok(bytes.length <= 20 * 1024 * 1024);
const hash = b => createHash('sha256').update(b).digest('hex'), sourceHash = hash(bytes), started = performance.now();
const p = new LightCraftPhoto(bytes), loadMs = performance.now() - started;
const memory = () => ({ wasmBytes: wasm.memory.buffer.byteLength, rssBytes: process.memoryUsage().rss, cacheBytes: p.cache_bytes() });
try {
  assert.equal(p.source_width, 4000); assert.equal(p.source_height, 3000); assert.equal(p.bit_depth, 16);
  const text = JSON.stringify({ format: 'photoframe-lightcraft', version: 2, revision: 'ae7ac42a109e3a18481c916d55516ed60535e49f', process: 2, controls: {},
    composition: { rotation: 0, flipX: false, flipY: false, crop: { x0: .125, y0: 0, x1: .875, y1: 1 } } });
  const loaded = memory(); let start = performance.now(); const f = p.render_settings(text, 1280, 1280), previewMs = performance.now() - start;
  try { assert.equal(f.width, 1280); assert.equal(f.height, 1280); } finally { f.free(); }
  const preview = memory(); start = performance.now(); const png = p.export_png16(text, 2048, 2048), exportMs = performance.now() - start;
  const exported = memory(), b = Buffer.from(png); assert.equal(b[24], 16); assert.equal(b.readUInt32BE(16), 2000); assert.equal(b.readUInt32BE(20), 2000);
  assert.equal(p.cache_bytes(), 0); assert.equal(hash(bytes), sourceHash);
  const result = { status: 'PASS', source: [4000, 3000], bitDepth: 16, sourceBytes: bytes.length, preview: [1280, 1280], deep: [2000, 2000],
    loaded, previewMemory: preview, exported, loadMs, previewMs, exportMs, pngBytes: png.length, sourceHash };
  await writeFile(new URL('../../../work/engine-research/tiff-memory.json', import.meta.url), JSON.stringify(result, null, 2));
  console.log('TIFF 12MP-source fresh Node memory PASS', JSON.stringify(result));
} finally { p.free(); }
