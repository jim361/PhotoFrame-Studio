// Optional fresh-process measurement. 12MP source, never a 12MP deep export.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { rgbPng } from './stage3-fixtures.mjs';

const wasm = await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const schema = JSON.parse(await readFile(new URL('../control-schema.json', import.meta.url)));
const bytes = rgbPng(4000, 3000, 8, (x, y) => [32 + x % 160, 32 + y % 160, 32 + (x + y) % 160]);
const sha = b => createHash('sha256').update(b).digest('hex'), sourceHash = sha(bytes), started = performance.now();
const photo = new LightCraftPhoto(bytes), loadedMs = performance.now() - started;
const mem = () => ({ wasmBytes: wasm.memory.buffer.byteLength, rssBytes: process.memoryUsage().rss, cacheBytes: photo.cache_bytes() });
const s = JSON.stringify({ format: 'photoframe-lightcraft', version: 2, revision: schema.revision, process: 2, controls: {},
  composition: { rotation: 0, flipX: true, flipY: false, crop: { x0: .125, y0: 0, x1: .875, y1: 1 } },
  masks: Array.from({ length: 8 }, (_, id) => ({ id, enabled: true, invert: false,
    shape: id % 2 ? { kind: 'linear', start: { x: .05, y: .1 }, end: { x: .95, y: .9 } }
      : { kind: 'radial', center: { x: .2 + id * .08, y: .5 }, rx: .2, ry: .3, angle: id * 10, feather: 50 },
    adjust: { exposure: .1, contrast: 5, saturation: 5, amount: 100 } })) });
try {
  const load = mem(); let start = performance.now(); const frame = photo.render_settings(s, 1280, 1280), previewMs = performance.now() - start;
  try { assert.equal(frame.width, 1280); assert.equal(frame.height, 1280); } finally { frame.free(); }
  const preview = mem(); photo.clear_cache(); const cleared = mem();
  start = performance.now(); const png = photo.export_png16(s, 2048, 2048), exportMs = performance.now() - start;
  const deep = mem(), b = Buffer.from(png); assert.equal(b[24], 16); assert.equal(b.readUInt32BE(16), 2000); assert.equal(b.readUInt32BE(20), 2000);
  assert.equal(deep.cacheBytes, 0); assert.equal(sha(bytes), sourceHash);
  const result = { source: [4000, 3000], maskCount: 8, preview: [1280, 1280], deep: [2000, 2000],
    load, previewMemory: preview, cleared, deepMemory: deep, loadedMs, previewMs, exportMs, pngBytes: png.length, sourceHash };
  await writeFile(new URL('../../../work/engine-research/composition-v2-memory.json', import.meta.url), JSON.stringify(result, null, 2));
  console.log('WASM 12MP-source / 8-mask memory PASS', JSON.stringify(result));
} finally { photo.free(); }
