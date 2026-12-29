import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';
import { applyBatchPatch, createBatchPatch, travelPhotoHistory } from '../src/batchEdit.ts';
import { initialNativeSettings, serializeNativeSettings } from '../src/nativeSettings.ts';
import { validateWorkspaceSnapshot, writeWorkspaceFile, readWorkspaceFile } from '../src/workspaceDocument.ts';

test('batch JSON and portable workspace reproduce tiny pinned product-WASM PNG16 outputs', async () => {
  const wasm = readFileSync(process.env.PHOTOFRAME_WASM_PATH ?? new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash(wasm), '7f137977793666da655c40ebee2f32910c418516fe3d0ae45fb2e0d54c836bf9');
  await init({ module_or_path: wasm });
  const bytes = rgbPng(24, 16, 8, (x, y) => [40 + x * 3, 50 + y * 4, 70]);
  const originalHash = hash(bytes);
  const photos = ['a', 'b', 'c'].map(id => ({ id, name: `${id}.png`, width: 24, height: 16,
    src: 'blob:https://fixture.test/working', original: { src: 'blob:https://fixture.test/original', width: 24, height: 16 }, engine: 'lightcraft',
    edit: { frame: 'none', frameWidth: 6, caption: id, native: initialNativeSettings() } }));
  const photo = new LightCraftPhoto(bytes);
  const output = p => photo.export_png16_original(serializeNativeSettings(p.edit.native));
  const snapshot = items => validateWorkspaceSnapshot({ format: 'photoframe-workspace', version: 2, selectedId: 'b',
    photos: items.map(({ src: _src, original: _original, history: _history, ...p }) => ({ ...p,
      assetKey: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', original: { assetKey: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', width: 24, height: 16 } })) });
  try {
    const grain = { ...initialNativeSettings(), version: 2, controls: { 'grain.amount': 25 } };
    const encoded = settings => photo.export_png16_original(serializeNativeSettings(settings));
    assert.deepEqual(encoded(grain), encoded({ ...grain, grainSeed: 0 }), 'pinned engine defaults grain seed to zero');
    for (const channel of ['master', 'red', 'green', 'blue']) {
      assert.deepEqual(encoded(grain), encoded({ ...grain, curves: { [channel]: [{ x: 0, y: 0 }, { x: .25, y: .25 }, { x: 1, y: 1 }] } }), 'pinned engine bypasses identity curves');
    }
    const baseline = photos.map(output);
    const text = serializeNativeSettings({ ...initialNativeSettings(), controls: { 'light.exposure': .75, 'color.saturation': -50 } });
    const next = applyBatchPatch(photos, ['a', 'b'], createBatchPatch('lightcraft', text, ['controls.light.exposure']), snapshot);
    const rendered = next.map(output);
    assert.notDeepEqual(rendered[0], baseline[0]); assert.deepEqual(rendered[0], rendered[1]); assert.deepEqual(rendered[2], baseline[2]);
    const undo = travelPhotoHistory(next, 'b', 'undo', snapshot);
    undo.forEach((p, i) => assert.deepEqual(output(p), baseline[i]));
    const redo = travelPhotoHistory(undo, 'a', 'redo', snapshot);
    redo.forEach((p, i) => assert.deepEqual(output(p), rendered[i]));
    const assets = new Map([['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', new Blob([bytes], { type: 'image/png' })]]);
    const file = await writeWorkspaceFile(snapshot(redo), assets), restored = await readWorkspaceFile(file);
    restored.snapshot.photos.forEach((p, i) => assert.deepEqual(output(p), rendered[i]));
    assert.equal(hash(new Uint8Array(await restored.assets.get('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa').arrayBuffer())), originalHash);
    assert.equal(hash(bytes), originalHash);
    if (process.env.PHOTOFRAME_OUTPUT_ROOT) {
      for (const [index, name] of ['batch-a.png', 'batch-b.png', 'untouched.png'].entries())
        writeFileSync(path.join(process.env.PHOTOFRAME_OUTPUT_ROOT, name), rendered[index], { flag: 'wx' });
      writeFileSync(path.join(process.env.PHOTOFRAME_OUTPUT_ROOT, 'batch.photoframe'), new Uint8Array(await file.arrayBuffer()), { flag: 'wx' });
    }
    photo.clear_cache(); assert.equal(photo.cache_bytes(), 0);
    console.log(JSON.stringify({ width: 24, height: 16, wasm: hash(wasm), original: originalHash, png16: rendered.map(hash) }));
  } finally { photo.free(); }
});
