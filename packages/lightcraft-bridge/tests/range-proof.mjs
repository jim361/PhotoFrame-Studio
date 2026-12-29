// Only generated 96x64 pixels; native/candidate-WASM/product-core are distinct.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadHelper, callHelper } from './helper-wire.mjs';

const [pkg, fixtures, baselinePkg, nativeManifest, output] = process.argv.slice(2);
assert.ok(pkg && fixtures && baselinePkg && nativeManifest && output);
const sha = value => createHash('sha256').update(value).digest('hex');
const open = async directory => {
  const mod = await import(pathToFileURL(path.join(directory, 'lightcraft_bridge.js')));
  const wasm = readFileSync(path.join(directory, 'lightcraft_bridge_bg.wasm'));
  await mod.default({ module_or_path: wasm });
  return { ...mod, sha256: sha(wasm) };
};
const next = await open(pkg), old = await open(baselinePkg);
assert.equal(old.sha256, 'a087270ae54b7dfc9ca49a23836c71592a7be738796737d8054b5ff49db0dcf0');
assert.notEqual(next.sha256, old.sha256);
const helper = loadHelper(nativeManifest, next.sha256);
const source = readFileSync(path.join(fixtures,'source.png')), sourceSha = sha(source);
const photo = new next.LightCraftPhoto(source), legacy = new old.LightCraftPhoto(source);
const render = (target, text) => {
  const result = target.export_encoded(text, '{"format":"png16"}');
  try { return Buffer.from(result.take_bytes()); } finally { result.free(); }
};
const rows = JSON.parse(readFileSync(path.join(fixtures, 'manifest.json'), 'utf8'));
assert.equal(rows.length, 53);
assert.equal(new Set(rows.map(row => row.name)).size, 53);
assert.equal(rows.filter(row => row.legacy).length, 17);
const results = [], compatFailures = [];
let invalidChecks = 0;
try {
  for (const row of rows) {
    const text = readFileSync(path.join(fixtures, `${row.name}.json`),'utf8');
    const native = readFileSync(path.join(fixtures, `${row.name}.png`));
    const wasm = render(photo,text);
    const debugNativeEqual = wasm.equals(native);
    const actual = callHelper(helper, source, text, {kind:'encode',format:'png16',maxEdge:8192});
    assert.equal(actual.header.event, 'ok');
    assert.equal(actual.header.output.format, 'png16'); assert.equal(actual.header.output.bitDepth, 16);
    const compat9Equal = wasm.equals(actual.payload);
    const comparison = {name:row.name, debugNativeEqual, compat9Equal,
      nativeDebugSha256:sha(native), wasmSha256:sha(wasm), compat9Sha256:sha(actual.payload)};
    writeFileSync(path.join(output, `${row.name}.comparison.json`), JSON.stringify(comparison,null,2)+'\n', {flag:'wx'});
    writeFileSync(path.join(output, `${row.name}.compat9.png`), actual.payload, {flag:'wx'});
    if (!compat9Equal) compatFailures.push(row.name);
    if (row.legacy) assert.deepEqual(wasm,render(legacy,text), `old product PNG16 parity: ${row.name}`);
    else assert.throws(() => render(legacy,text), /unknown field `range`|지원하지 않는/);
    writeFileSync(path.join(output, `${row.name}.png`), wasm, { flag:'wx' });
    results.push({ ...row, ...comparison, png16Sha256:sha(wasm) });
  }
  assert.deepEqual(compatFailures, [], 'Actual compat9 helper/WASM PNG16 parity');
  const sample = JSON.parse(readFileSync(path.join(fixtures,'shape0-invfalse-warpfalse-range0.json'),'utf8'));
  const unchanged = render(photo,JSON.stringify(sample));
  const invalid = [];
  for (const range of [null, {}, [], {kind:'future'}, {kind:'luminance',min:0,max:1,feather:0},
    {kind:'luminance',min:.8,max:.2,feather:.1}, {kind:'luminance',min:0,max:1,feather:.1,extra:0},
    {kind:'color',sample:null,tolerance:50}, {kind:'color',sample:{r:1,g:0,b:0},tolerance:101}]) {
    const value = structuredClone(sample); value.masks[0].range = range; invalid.push(JSON.stringify(value));
  }
  const text = JSON.stringify(sample);
  invalid.push(text.replace('"min":0.3','"min":0.3,"min":0.4'));
  invalid.push(text.replace('"min":0.3','"min":1e400'));
  for (const bad of invalid) {
    assert.throws(() => render(photo,bad)); assert.deepEqual(render(photo,text),unchanged); invalidChecks++;
  }
  for (const geometry of [0,1,2]) {
    const base = JSON.parse(readFileSync(path.join(fixtures,`shape${geometry}-invfalse-warpfalse-range0.json`),'utf8'));
    base.masks[0].enabled = false;
    const s = base.masks[0].shape;
    const setSize = v => { if (s.kind === 'radial') s.rx = v; else if (s.kind === 'linear') {s.start={x:0,y:0};s.end={x:v,y:0};} else s.strokes[0].size = v; };
    setSize(1/96); render(photo,JSON.stringify(base));
    setSize(.999/96); assert.throws(() => render(photo,JSON.stringify(base))); invalidChecks++;
  }
  // Exported byte ownership is independent. Cancellation uses App/history tests;
  // this synchronous core test does not claim to interrupt an in-flight render.
  const accepted = render(photo,text);
  const independent = render(photo,text); independent.fill(0);
  assert.deepEqual(render(photo,text),accepted);
  photo.clear_cache(); assert.equal(photo.cache_bytes(),0);
  assert.deepEqual(render(photo,text),accepted);
} finally { photo.free(); legacy.free(); }
assert.equal(sha(source),sourceSha);
const report = { candidateWasmSha256:next.sha256, productWasmSha256:old.sha256, sourceSha256:sourceSha,
  sourceSize:[96,64], compat9WasmOutputPairs:results.length,
  nativeDebugWasmEqualPairs:results.filter(row=>row.debugNativeEqual).length,
  nativeDebugDifferences:results.filter(row=>!row.debugNativeEqual).map(row=>row.name),
  helperSha256:helper.manifest.exeSha256, rendererFingerprint:helper.manifest.rendererFingerprint, legacyProductOutputPairs:results.filter(x=>x.legacy).length,
  invalidAndBoundaryRejections:invalidChecks, exportedBufferIsolationChecks:1,
  limitations:['Noncompat native debug differences are reported separately; this does not prove their numerical cause.', 'Synchronous core render cannot be interrupted; real worker termination is not claimed.', 'No 12MP, OS memory, real photo quality, installed application or UI validation.'], results };
writeFileSync(path.join(output,'range-proof.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report,null,2));
