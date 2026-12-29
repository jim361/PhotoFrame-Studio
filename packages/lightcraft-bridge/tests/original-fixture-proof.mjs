import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';

const exports = await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const memory = () => ({ wasmBytes: exports.memory.buffer.byteLength, rssBytes: process.memoryUsage().rss });

for (const [name, url] of [
  ['12MP', new URL('../../../work/qa/original-12mp.png', import.meta.url)],
  ['capture-metadata', new URL('../../../apps/editor/tests/fixtures/capture-metadata.png', import.meta.url)],
]) {
  const bytes = await readFile(url), before = hash(bytes);
  const started = performance.now();
  const photo = new LightCraftPhoto(bytes);
  console.log(JSON.stringify({ stage: 'load', name, ms: performance.now() - started,
    sourceWidth: photo.source_width, sourceHeight: photo.source_height,
    width: photo.width, height: photo.height, orientation: photo.exif_orientation, ...memory() }));
  try {
    if (name === '12MP') {
      assert.equal(photo.source_width, 4000); assert.equal(photo.source_height, 3000);
    }
    for (const [ev, width, height] of [[0, 1280, 960], [1, 1280, 960], [0, photo.width, photo.height]]) {
      const start = performance.now();
      const frame = photo.render(ev, width, height);
      try {
        const rgba = frame.take_rgba();
        assert.equal(rgba.length, frame.width * frame.height * 4);
        const center = (Math.floor(frame.height / 2) * frame.width + Math.floor(frame.width / 2)) * 4;
        const pixel = [...rgba.subarray(center, center + 4)];
        if (name === '12MP' && ev === 0) {
          [128, 155, 171].forEach((value, i) => assert.ok(Math.abs(pixel[i] - value) <= 2, `${pixel}`));
          assert.equal(pixel[3], 255);
        }
        if (name === '12MP' && ev === 1) assert.ok(pixel[0] > 128 && pixel[1] > 155 && pixel[2] > 171);
        console.log(JSON.stringify({ stage: 'render', name, ev, width: frame.width, height: frame.height,
          ms: performance.now() - start, center: pixel, cacheBytes: photo.cache_bytes(), ...memory() }));
      } finally { frame.free(); }
    }
    assert.equal(hash(bytes), before);
    assert.equal(hash(await readFile(url)), before);
    photo.clear_cache(); assert.equal(photo.cache_bytes(), 0);
  } finally { photo.free(); }
  console.log(`${name}: PASS; source SHA256 ${before}; ${JSON.stringify(memory())}`);
}
