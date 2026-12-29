// Compare installed-app photo-only queue outputs with the same saved work and WASM.
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { readWorkspaceFile } from '../../apps/editor/src/workspaceDocument.ts';
import { createExportJobs } from '../../apps/editor/src/exportQueue.ts';
import init, { LightCraftPhoto } from '../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';

const [specPath, reportPath] = process.argv.slice(2);
assert.ok(specPath && reportPath, 'Usage: node --experimental-strip-types tools/desktop/verify-queued-exports.mjs spec.json new-report.json');
const spec = JSON.parse(await readFile(specPath));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const workBytes = await readFile(spec.workspace), workspace = await readWorkspaceFile(new Blob([workBytes]));
const wasmBytes = await readFile(new URL('../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
await init({ module_or_path: wasmBytes });
const results = [];
for (const batch of spec.batches) {
  assert.ok(['jpeg', 'png16', 'tiff16'].includes(batch.settings.format));
  const photos = batch.names.map(name => {
    const found = workspace.snapshot.photos.filter(photo => photo.name === name);
    assert.equal(found.length, 1, `unique photo: ${name}`); return found[0];
  });
  // names stays the full original queue order; retry only changes file locations.
  const jobs = createExportJobs(photos, batch.settings);
  const directoryOverrides = batch.directoryOverrides === undefined ? {} : batch.directoryOverrides;
  assert.ok(directoryOverrides && typeof directoryOverrides === 'object' && !Array.isArray(directoryOverrides), 'directoryOverrides must map filenames to directories');
  for (const [filename, directory] of Object.entries(directoryOverrides)) {
    assert.ok(jobs.some(job => job.filename === filename), `unknown override filename: ${filename}`);
    assert.ok(typeof directory === 'string' && directory.trim(), `invalid override directory: ${filename}`);
  }
  const directories = new Set([resolve(batch.directory)]);
  const options = { format: batch.settings.format, ...(batch.settings.maxEdge === undefined ? {} : { maxEdge: batch.settings.maxEdge }),
    ...(batch.settings.format === 'jpeg' ? { quality: batch.settings.quality } : {}) };
  for (const job of jobs) {
    const directory = Object.hasOwn(directoryOverrides, job.filename) ? directoryOverrides[job.filename] : batch.directory;
    directories.add(resolve(directory));
    const path = join(directory, job.filename), actual = await readFile(path);
    assert.equal(job.photo.engine, 'lightcraft');
    const source = Buffer.from(await workspace.assets.get(job.photo.original.assetKey).arrayBuffer());
    const native = new LightCraftPhoto(source);
    let width, height;
    try {
      const output = native.export_encoded(JSON.stringify(job.photo.edit.native), JSON.stringify(options));
      try {
        width = output.width; height = output.height;
        assert.deepEqual(actual, Buffer.from(output.take_bytes()), path);
      } finally { output.free(); }
      assert.equal(native.cache_bytes(), 0);
    } finally { native.free(); }
    results.push({ path: resolve(path), sourceSha256: sha(source), sha256: sha(actual), width, height, bytes: actual.length, options });
  }
  for (const directory of directories) {
    assert.ok((await readdir(directory)).every(name => !name.startsWith('.photoframe-save-')), `no incomplete temp files: ${directory}`);
  }
}
const report = { status: 'PASS', workspaceSha256: sha(workBytes), wasmSha256: sha(wasmBytes), results };
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: 'PASS', files: results.length, report: resolve(reportPath) }));
