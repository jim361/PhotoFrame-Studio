// Compare the old PNG16 boundary with the real new WASM export. Separate from the UI benchmark.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeFrame16PhotoPng } from '../apps/editor/src/frame16Png.ts';
import { encodeFrame16 } from '../apps/editor/src/frame16Encoding.ts';
import { applyFilmLook, gold200 } from '../apps/editor/src/filmLook.ts';
import { initialNativeSettings, serializeNativeSettings } from '../apps/editor/src/nativeSettings.ts';
import { readRgb16 } from '../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const [frozenPkg, image, reportFile, runsArg = '7'] = process.argv.slice(2);
assert.ok(frozenPkg && image && reportFile, 'usage: measure-rgb16-boundary.mjs <before pkg> <JPEG> <new JSON report> [runs]');
const runs = Number(runsArg);
assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 30);
const warmup = 3, width = 4000, height = 3000;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function load(pkg) {
  const bytes = await readFile(path.join(pkg, 'lightcraft_bridge_bg.wasm'));
  const engine = await import(pathToFileURL(path.resolve(pkg, 'lightcraft_bridge.js')).href);
  await engine.default({ module_or_path: bytes });
  return { Photo: engine.LightCraftPhoto, sha256: sha(bytes) };
}

const old = await load(frozenPkg), next = await load('packages/lightcraft-bridge/pkg');
assert.notEqual(old.sha256, next.sha256);
const jpeg = new Uint8Array(await readFile(image));
const settings = serializeNativeSettings(initialNativeSettings());
const look = { id: gold200, strength: 100 };
const encoding = JSON.stringify({ format: 'png16' });
const samplesOf = result => {
  assert.deepEqual([result.width, result.height], [width, height]);
  try { return result.take_bytes(); } finally { result.free(); }
};
const time = performance.now.bind(performance);

async function run(which) {
  const started = time();
  const initial = which === 'before' ? old : next;
  const engine = new initial.Photo(jpeg);
  const decoded = time();
  let output, raw, intermediatePngBytes = 0, intermediateEncodeMs = 0, intermediateDecodeMs = 0;
  try {
    if (which === 'before') {
      const intermediate = samplesOf(engine.export_encoded(settings, encoding));
      intermediatePngBytes = intermediate.byteLength;
      intermediateEncodeMs = time() - decoded;
      const decodeStarted = time();
      raw = await decodeFrame16PhotoPng(intermediate);
      intermediateDecodeMs = time() - decodeStarted;
      await applyFilmLook(raw.samples, 3, look);
      output = new Uint8Array(await (await encodeFrame16(raw, 'frame-png16')).arrayBuffer());
    } else {
      output = samplesOf(engine.export_encoded_look(settings, encoding, JSON.stringify(look)));
    }
  } finally { engine.free(); }
  const ended = time();
  const checked = readRgb16(output);
  assert.deepEqual([checked.width, checked.height], [width, height]);
  return { totalMs: ended - started, decodeMs: decoded - started, exportMs: ended - decoded,
    intermediatePngBytes, intermediateEncodeMs, intermediateDecodeMs, outputBytes: output.byteLength,
    pixelSha256: sha(new Uint8Array(checked.samples.buffer)), iccSha256: sha(checked.icc) };
}

const before = [], after = [];
for (let i = 0; i < warmup + runs; i++) {
  const previous = await run('before'), updated = await run('after');
  assert.equal(previous.pixelSha256, updated.pixelSha256);
  assert.equal(previous.iccSha256, updated.iccSha256);
  if (i >= warmup) { before.push(previous); after.push(updated); }
  console.log(JSON.stringify({ iteration: i + 1, warmup: i < warmup, previous, updated }));
}
await writeFile(reportFile, JSON.stringify({ scope: 'node-real-wasm-12mp-photo-png16', node: process.version, width, height,
  inputSha256: sha(jpeg), warmup, runs, beforeWasmSha256: old.sha256, afterWasmSha256: next.sha256, before, after }, null, 2) + '\n',
{ flag: 'wx' });
