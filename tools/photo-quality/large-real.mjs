/** Isolated large-real probe: no product source imports, rebuilds, network, or app state. */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const [jobPath] = process.argv.slice(2);
const job = JSON.parse(await readFile(jobPath, 'utf8'));
const sha = b => createHash('sha256').update(b).digest('hex');
const input = await readFile(job.input);
assert.equal(sha(input), job.inputSha256);
assert(input.length <= 20 * 1024 * 1024);
const bridge = await import(pathToFileURL(resolve(job.pkg, 'lightcraft_bridge.js')).href);
const wasmBytes = await readFile(resolve(job.pkg, 'lightcraft_bridge_bg.wasm'));
assert.equal(sha(wasmBytes), job.wasmSha256);
const wasm = await bridge.default({ module_or_path: wasmBytes });
let photo;
const memory = () => ({ nodeRssBytes: process.memoryUsage().rss,
  nodeHeapUsedBytes: process.memoryUsage().heapUsed,
  wasmLinearBytes: wasm.memory.buffer.byteLength, cacheBytes: photo?.cache_bytes() ?? 0 });
const phase = (name, ms) => console.log(JSON.stringify({ phase: name, ms, ...memory() }));
const t = performance.now();
photo = new bridge.LightCraftPhoto(input);
try {
  const width = photo.width, height = photo.height;
  assert.deepEqual([width, height], job.size);
  assert(Math.max(width, height) > 4096 && Math.max(width, height) <= 8192);
  assert(width * height <= 12_000_000);
  const metadata = { width, height, sourceWidth: photo.source_width, sourceHeight: photo.source_height,
    bitDepth: photo.bit_depth, colorOrigin: photo.color_origin, colorSpace: photo.color_space,
    orientation: photo.exif_orientation };
  phase('decode', performance.now() - t);
  const settings = JSON.stringify(job.settings);
  const render = () => {
    const frame = photo.render_settings(settings, 8192, 8192);
    try {
      assert.deepEqual([frame.width, frame.height], [width, height]);
      return frame.take_rgba();
    } finally { frame.free(); }
  };
  const start = performance.now();
  let rgba = render();
  const renderMs = performance.now() - start;
  assert.equal(rgba.length, width * height * 4);
  for (let i = 3; i < rgba.length; i += 4) assert.equal(rgba[i], 255);
  const rgbaSha256 = sha(rgba);
  await writeFile(job.prefix + '.rgba', rgba, { flag: 'wx' });
  rgba = undefined;
  phase('render8192', renderMs);
  photo.clear_cache();
  const repeatStart = performance.now();
  let repeat = render();
  const repeatSha256 = sha(repeat);
  assert.equal(repeatSha256, rgbaSha256, 'Uncached repeat changed');
  repeat = undefined;
  const repeatRenderMs = performance.now() - repeatStart;
  phase('repeat-uncached', repeatRenderMs);
  const exportStart = performance.now();
  const png = photo.export_png16_original(settings);
  const exportMs = performance.now() - exportStart;
  assert.equal(photo.cache_bytes(), 0, 'Export retained cache');
  assert.equal(Buffer.from(png.buffer, png.byteOffset, png.byteLength).readUInt32BE(16), width);
  assert.equal(Buffer.from(png.buffer, png.byteOffset, png.byteLength).readUInt32BE(20), height);
  await writeFile(job.prefix + '-u16.png', png, { flag: 'wx' });
  phase('export-original-u16', exportMs);
  const result = { id: job.id, metadata, settings: job.settings, renderBox: [8192, 8192],
    inputSha256: sha(input), rgbaSha256, repeatSha256, png16Sha256: sha(png),
    png16Bytes: png.length, renderMs, repeatRenderMs, exportMs, afterExport: memory(),
    exposedSamples: 'U8 RGBA/U16 PNG only; internal float finiteness is not exposed' };
  assert.equal(sha(await readFile(job.input)), job.inputSha256);
  await writeFile(job.prefix + '-engine.json', JSON.stringify(result, null, 2), { flag: 'wx' });
} finally { photo.free(); photo = undefined; phase('freed', performance.now() - t); }
