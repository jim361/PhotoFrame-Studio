import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const files = process.argv.slice(2);
assert.equal(files.length, 2, 'node compare.mjs before/result.json after/result.json');
const [before, after] = await Promise.all(files.map(async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))));
assert.equal(before.schema, 1);
assert.equal(after.schema, 1);

const differences = [];
function match(key, left, right) {
  if (JSON.stringify(left) !== JSON.stringify(right)) differences.push({ key, before: left, after: right });
}
match('scope', before.scope, after.scope);
match('machine', before.machine, after.machine);
match('settings', before.settings, after.settings);
match('browser.product', before.browser?.product, after.browser?.product);
for (const key of ['width', 'height', 'devicePixelRatio', 'longTaskObserver', 'runtime']) {
  match('page.' + key, before.page?.[key], after.page?.[key]);
}
match('input.sha256', before.fixtures?.[before.settings.mp]?.sha256, after.fixtures?.[after.settings.mp]?.sha256);
match('camera', before.frame?.camera, after.frame?.camera);
match('film', before.frame?.film, after.frame?.film);
const measured = result => result.iterations.filter(row => !row.warmup && row.export).map(row => row.export);
const samples = [before, after].map(measured);
const comparable = differences.length === 0 && [before, after].every((result, index) =>
  result.status === 'completed' && !result.cleanupError && samples[index].length === result.settings.runs);

function numbers(first, second) {
  const available = Number.isFinite(first) && Number.isFinite(second);
  return { before: first ?? null, after: second ?? null, delta: comparable && available ? second - first : null };
}
const stats = {};
for (const key of ['previewMs', 'renderAndEncodeMs', 'saveMs', 'productExportMs', 'clickToDiskMs']) {
  stats[key] = Object.fromEntries(['n', 'p50', 'p95'].map(p => [p, numbers(before.summary?.[key]?.[p], after.summary?.[key]?.[p])]));
}
for (const key of ['addedPrivateBytesAtPeak', 'idlePrivateBytesMedianChange', 'mainThreadLongTaskCount']) {
  stats[key] = numbers(before.summary?.[key], after.summary?.[key]);
}
for (const key of ['privateBytes', 'workingSet']) {
  stats['sampledPipelinePeak.' + key] = numbers(before.summary?.sampledPipelinePeak?.[key], after.summary?.sampledPipelinePeak?.[key]);
}
function hashes(fingerprints) {
  const [left, right] = fingerprints.map(list => [...new Set(list)].sort());
  const oneStableHashEach = left.length === 1 && right.length === 1;
  return { before: left, after: right, sameStableHash: oneStableHashEach ? left[0] === right[0] : null };
}
const output = samples.map(list => list.map(item => item.output.sha256));
const worker = samples.map(list => list.flatMap(item => item.workerPng.map(png => png.sha256)).filter(Boolean));
console.log(JSON.stringify({
  comparable,
  before: { file: files[0], status: before.status, probe24: before.probe24, artifact: before.dist?.assets ?? before.executable },
  after: { file: files[1], status: after.status, probe24: after.probe24, artifact: after.dist?.assets ?? after.executable },
  differences, stats,
  bytes: {
    outputFile: hashes(output),
    frame16WasmPng: hashes(worker),
    frame16WasmPngObservedRuns: samples.map(list => list.filter(item => item.workerPng.length > 0).length),
    zeroBytePortReplyRuns: samples.map(list => list.filter(item => item.workerTransfers?.some(ack =>
      ack.portSent && ack.mainReplyBytes === 0)).length),
    compositionWorkerOutputRuns: samples.map(list => list.filter(item => item.frameWorkerOutputs?.some(blob =>
      blob.bytes === item.output.bytes)).length),
  },
}, null, 2));
if (!comparable) process.exitCode = 2;
