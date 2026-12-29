import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { readRgb16, rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';
import { applyNativePresetBatch, travelPhotoHistory } from '../src/batchEdit.ts';
import { initialNativeSettings, serializeNativeSettings } from '../src/nativeSettings.ts';
import { readWorkspaceFile, validateWorkspaceSaveCapacity, validateWorkspaceSnapshot, writeWorkspaceFile } from '../src/workspaceDocument.ts';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const colors = ([exposure, saturation]) => ({
  'light.contrast': 10,
  ...(exposure === 0 ? {} : { 'light.exposure': exposure }),
  ...(saturation === 0 ? {} : { 'color.saturation': saturation }),
});

test('photo-specific presets match tiny PNG16 expectations through linked history and a v8 workspace round trip', async () => {
  const wasm = readFileSync(process.env.PHOTOFRAME_WASM_PATH ?? new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
  const wasmHash = hash(wasm);
  assert.equal(wasmHash, '7f137977793666da655c40ebee2f32910c418516fe3d0ae45fb2e0d54c836bf9');
  await init({ module_or_path: wasm });

  const fixtures = [
    { id: 'a', width: 24, height: 16, start: [-.75, -40], expected: [.25, 0], strength: 50 },
    { id: 'b', width: 28, height: 20, start: [.25, -20], expected: [.5, -5], strength: 25 },
    { id: 'c', width: 32, height: 24, start: [-.5, 15], expected: [1.25, 40], strength: 100 },
    { id: 'zero', width: 24, height: 20, start: [.5, -15], expected: [.5, -15], strength: 0 },
    { id: 'outside', width: 32, height: 16, start: [-.25, 5], expected: [-.25, 5] },
  ];
  const originals = fixtures.map(({ width, height }, i) => rgbPng(width, height, 16,
    (x, y) => [9500 + x * 803 + i * 1130, 12000 + y * 901, 19000 + (x + y) * 340]));
  const originalHashes = originals.map(hash);
  const photos = fixtures.map(({ id, width, height, start }, i) => ({
    id, name: `${id}.png`, engine: 'lightcraft', width, height, src: `blob:working-${id}`,
    original: { src: `blob:original-${id}`, width, height },
    metadata: { status: 'present', camera: `Synthetic ${id}` },
    edit: {
      frame: 'white', frameWidth: 6, caption: id,
      ...(i === 0 ? { frameOutput: { mode: 'ratio', width: 3, height: 2 } } : {}),
      native: {
        ...initialNativeSettings(), controls: colors(start),
        ...(i === 0 ? { version: 2,
          composition: { rotation: 0, flipX: false, flipY: false, crop: { x0: .125, y0: .125, x1: .875, y1: .875 } },
          masks: [{ id: 1, enabled: true, invert: false, shape: { kind: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
            adjust: { exposure: .25, contrast: 7, saturation: -5, amount: 100 } }],
        } : {}),
      },
    },
  }));
  const assetKey = id => `preset-batch-source-${id}`;
  const snapshot = items => validateWorkspaceSnapshot({ format: 'photoframe-workspace', version: 8, selectedId: 'b',
    photos: items.map(({ src: _src, original, history: _history, ...item }) => ({ ...item,
      assetKey: assetKey(item.id), original: { assetKey: assetKey(item.id), width: original.width, height: original.height },
    })),
  });
  const preflight = items => validateWorkspaceSaveCapacity(snapshot(items));
  const render = (bytes, native) => {
    const engine = new LightCraftPhoto(bytes);
    try { return engine.export_png16_original(serializeNativeSettings(native)); }
    finally { engine.free(); }
  };
  const output = items => items.map(({ edit }, i) => render(originals[i], edit.native));
  const baseline = output(photos);
  const expected = photos.map(({ edit }, i) => render(originals[i], { ...edit.native, controls: colors(fixtures[i].expected) }));
  const targets = fixtures.filter(({ strength }) => strength !== undefined).map(({ id, strength }) => ({ id, strength })).reverse();
  const applied = applyNativePresetBatch(photos, targets, { format: 'photoframe-color-patch', version: 1,
    controls: { 'light.exposure': 1.25, 'color.saturation': 40 } }, preflight);
  const rendered = output(applied);
  assert.deepEqual(rendered, expected);
  assert.equal(applied[3], photos[3]);
  assert.equal(applied[4], photos[4]);
  for (const [i, bytes] of rendered.entries()) {
    const { width, height } = readRgb16(bytes);
    assert.deepEqual([width, height], i === 0 ? [18, 12] : [fixtures[i].width, fixtures[i].height]);
    if (i < 3) assert.notDeepEqual(bytes, baseline[i]);
    else assert.deepEqual(bytes, baseline[i]);
  }
  const undone = travelPhotoHistory(applied, 'b', 'undo', preflight);
  assert.deepEqual(output(undone), baseline);
  const redone = travelPhotoHistory(undone, 'c', 'redo', preflight);
  assert.deepEqual(output(redone), rendered);

  const assets = new Map(fixtures.map(({ id }, i) => [assetKey(id), new Blob([originals[i]], { type: 'image/png' })]));
  const file = await writeWorkspaceFile(snapshot(redone), assets);
  const outputRoot = process.env.PHOTOFRAME_OUTPUT_ROOT;
  let savedFile = file;
  if (outputRoot) {
    for (const [i, { id }] of fixtures.entries()) {
      writeFileSync(path.join(outputRoot, `source-${id}.png`), originals[i], { flag: 'wx' });
      writeFileSync(path.join(outputRoot, `preset-${id}.png`), rendered[i], { flag: 'wx' });
    }
    const filePath = path.join(outputRoot, 'preset-batch.photoframe');
    writeFileSync(filePath, new Uint8Array(await file.arrayBuffer()), { flag: 'wx' });
    savedFile = new Blob([readFileSync(filePath)]);
  }
  const restored = await readWorkspaceFile(savedFile);
  assert.equal(restored.snapshot.version, 8);
  assert.equal(restored.snapshot.selectedId, 'b');
  assert.deepEqual(restored.snapshot.photos[0].edit.frameOutput, { mode: 'ratio', width: 3, height: 2 });
  for (const [i, item] of restored.snapshot.photos.entries()) {
    assert.deepEqual(item.edit, redone[i].edit);
    assert.deepEqual(item.metadata, photos[i].metadata);
    assert.equal(Object.hasOwn(item, 'history'), false);
    const bytes = new Uint8Array(await restored.assets.get(item.original.assetKey).arrayBuffer());
    assert.equal(hash(bytes), originalHashes[i]);
    assert.deepEqual(render(bytes, item.edit.native), rendered[i]);
  }
  assert.deepEqual(originals.map(hash), originalHashes);
  console.log(JSON.stringify({ wasm: wasmHash, workspaceVersion: 8,
    originals: Object.fromEntries(fixtures.map(({ id }, i) => [id, originalHashes[i]])),
    png16: Object.fromEntries(fixtures.map(({ id }, i) => [id, hash(rendered[i])])) }));
});
