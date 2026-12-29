// Same immutable source and settings: measure WASM cache/high-water memory, not OS working set.
import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import { initialNativeSettings, serializeNativeSettings } from '../../apps/editor/src/nativeSettings.ts';
const file = resolve(process.argv[2] ?? 'work/engine-research/tiff-fixtures/memory12mp.tif');
const boot = `
const { parentPort, workerData: d } = require('node:worker_threads');
(async () => {
  const { readFileSync } = require('node:fs');
  const { createHash } = require('node:crypto');
  const bridge = await import(d.bridge);
  const wasm = await bridge.default({ module_or_path: readFileSync(d.wasm) });
  const start = performance.now(), photo = new bridge.LightCraftPhoto(readFileSync(d.file));
  const decodeMs = performance.now() - start, rows = [];
  for (const edge of d.edges) {
    if (d.clear) photo.clear_cache();
    const t = performance.now(), frame = photo.render_settings(d.settings, edge, edge);
    const bytes = frame.take_rgba();
    rows.push({ edge, width: frame.width, height: frame.height, renderMs: performance.now() - t,
      cacheBytes: photo.cache_bytes(), wasmBytes: wasm.memory.buffer.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex') });
    frame.free();
  }
  photo.clear_cache();
  parentPort.postMessage({ decodeMs, rows, clearedCacheBytes: photo.cache_bytes(), retainedWasmBytes: wasm.memory.buffer.byteLength });
  photo.free(); parentPort.close();
})().catch(error => { throw error; });`;
async function run(edges, clear = false) {
  const worker = new Worker(boot, { eval: true, workerData: { file, edges, clear,
    settings: serializeNativeSettings(initialNativeSettings()),
    bridge: new URL('../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js', import.meta.url).href,
    wasm: resolve('packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm') } });
  try {
    return await new Promise((accept, reject) => { worker.once('message', accept); worker.once('error', reject);
      worker.once('exit', code => { if (code) reject(new Error('measurement worker exited: ' + code)); }); });
  } finally { await worker.terminate(); }
}
const baseline = await run([1280, 4096, 1280]);
const detail = await run([4096], true);
const resumedFit = await run([1280], true);
if (baseline.rows[1].sha256 !== detail.rows[0].sha256 || baseline.rows[2].sha256 !== resumedFit.rows[0].sha256) throw new Error('Pixel mismatch');
console.log(JSON.stringify({ file, baseline, detail, resumedFit, pixelsExact: true, note: 'Each new phase terminates its worker; high-water memory is not claimed to shrink via clear_cache alone.' }, null, 2));
