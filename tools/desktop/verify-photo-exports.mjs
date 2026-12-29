// Verify JPEG/TIFF files saved through the installed UI against its saved work.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readWorkspaceFile } from '../../apps/editor/src/workspaceDocument.ts';
import init, { LightCraftPhoto } from '../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';

const [workspacePath, jpegPath, tiffPath, previousPath] = process.argv.slice(2);
assert.ok(workspacePath && jpegPath && tiffPath,
  'Usage: node --experimental-strip-types tools/desktop/verify-photo-exports.mjs workspace jpeg tiff [unchanged-previous-workspace]');
const sha = b => createHash('sha256').update(b).digest('hex');
const load = async path => readWorkspaceFile(new Blob([await readFile(path)]));
const doc = await load(workspacePath);
if (previousPath) {
  const previous = await load(previousPath);
  assert.deepEqual(doc.snapshot, previous.snapshot);
  assert.equal(doc.assets.size, previous.assets.size);
  for (const [key, blob] of previous.assets) {
    assert.deepEqual(Buffer.from(await doc.assets.get(key).arrayBuffer()), Buffer.from(await blob.arrayBuffer()));
  }
}
const photo = doc.snapshot.photos.find(p => p.id === doc.snapshot.selectedId);
assert.equal(photo.engine, 'lightcraft');
const source = Buffer.from(await doc.assets.get(photo.original.assetKey).arrayBuffer());
const wasmBytes = await readFile(new URL('../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
await init({ module_or_path: wasmBytes });
const native = new LightCraftPhoto(source), results = [];
try {
  for (const [format, path, method, depth] of [
    ['jpeg', jpegPath, 'export_jpeg_original', 8], ['tiff16', tiffPath, 'export_tiff16_original', 16],
  ]) {
    const actual = await readFile(path), expected = native[method](JSON.stringify(photo.edit.native));
    let width, height;
    try {
      width = expected.width; height = expected.height;
      assert.deepEqual(actual, Buffer.from(expected.take_bytes()));
    } finally { expected.free(); }
    assert.equal(native.cache_bytes(), 0);
    const withinInputLimit = actual.length <= 20 * 1024 * 1024;
    if (withinInputLimit) {
      const reopened = new LightCraftPhoto(actual);
      try {
        assert.equal(reopened.width, width); assert.equal(reopened.height, height);
        assert.equal(reopened.bit_depth, depth);
      } finally { reopened.free(); }
    }
    results.push({ format, path, width, height, bytes: actual.length, sha256: sha(actual),
      exactWasmBytes: true, reopenedInEngine: withinInputLimit });
  }
} finally { native.free(); }
console.log(JSON.stringify({ status: 'PASS', workspacePath, photo: photo.name,
  originalSha256: sha(source), wasmSha256: sha(wasmBytes),
  unchangedWorkspaceAndAssets: Boolean(previousPath), results }, null, 2));
