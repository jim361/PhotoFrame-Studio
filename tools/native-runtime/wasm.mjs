// The parity driver starts a fresh Node process for one operation, just like native.
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import init, { LightCraftPhoto } from '../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';

const [input, recipe, operation, edgeArg, repeatArg, output] = process.argv.slice(2);
const maxEdge = Number(edgeArg), repeat = Number(repeatArg);
const options = JSON.stringify({ format: operation, maxEdge, ...(operation === 'jpeg' && { quality: 95 }) });
const bytes = readFileSync(input), settings = readFileSync(recipe, 'utf8');
const wasmBytes = readFileSync(new URL('../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
const initStart = performance.now();
const wasm = await init({ module_or_path: wasmBytes });
const initMs = performance.now() - initStart;
const start = performance.now();
const photo = new LightCraftPhoto(bytes);
const decodeMs = performance.now() - start;
const source = {
  width: photo.source_width, height: photo.source_height,
  orientedWidth: photo.width, orientedHeight: photo.height,
  orientation: photo.exif_orientation, bitDepth: photo.bit_depth,
  colorOrigin: photo.color_origin, colorSpace: photo.color_space,
};
const wasmBytesAfterDecode = wasm.memory.buffer.byteLength, iterations = [];
try {
  for (let i = 0; i < repeat; i++) {
    const t = performance.now(), preview = operation === 'rgba';
    const frame = preview ? photo.render_settings(settings, maxEdge, maxEdge) : photo.export_encoded(settings, options);
    let width, height, data;
    try {
      ({ width, height } = frame);
      data = preview ? frame.take_rgba() : frame.take_bytes();
    } finally {
      frame.free();
    }
    iterations.push({ ms: performance.now() - t, width, height, bytes: data.length,
      cacheBytes: photo.cache_bytes(), wasmLinearBytes: wasm.memory.buffer.byteLength });
    if (i + 1 === repeat) writeFileSync(output, data, { flag: 'wx' });
  }
} finally {
  photo.free();
}
console.log(JSON.stringify({ runtime: 'wasm', operation, maxEdge, repeat, initMs, decodeMs,
  wasmBytesAfterDecode, source, iterations }));
