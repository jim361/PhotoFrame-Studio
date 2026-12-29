import test from 'node:test';
import assert from 'node:assert/strict';
import { initialNativeSettings, setNativeMaskRange, serializeNativeSettings, parseNativeSettings, nativeColorRecipe, applyNativeColorRecipe } from '../src/nativeSettings.ts';
import type { NativeSettings } from '../src/nativeSettings';
import type { NativeMaskRange } from '../src/nativeMaskRange';
import { createNativeMask, withPerspective, rotateNative, withAngle, withNativeCrop, compositionOf } from '../src/nativeComposition.ts';
import { NativeBrushGesture, validateNativeBrushRender } from '../src/nativeBrush.ts';
import { emptyHistory, recordEdit, travelHistory } from '../src/editHistory.ts';
import { validateWorkspaceSnapshot, writeWorkspaceFile, readWorkspaceFile } from '../src/workspaceDocument.ts';
import type { WorkspaceSnapshot } from '../src/workspaceDocument';
import { brushSettings, brushFramePhoto, fixturePng, fixtureTiff } from './fixtures/frameBrushFixture.ts';
import { brushSession } from './helpers/brushSession.ts';

const luma: NativeMaskRange = { kind: 'luminance', min: .2, max: .7, feather: .1 };
const color: NativeMaskRange = { kind: 'color', sample: { r: 1, g: 0, b: .25 }, tolerance: 50 };
function settings() {
  const base = brushSettings();
  base.masks!.push({ ...createNativeMask(base, 'linear', 120, 80), id: 3 });
  return base;
}

test('range add/remove is immutable, explicit, versioned and no-op when already off', () => {
  for (const id of [1, 2, 3]) for (const range of [luma, color]) {
    const before = settings(), token = serializeNativeSettings(before), input = structuredClone(range);
    assert.equal(setNativeMaskRange(before, id), before);
    const next = setNativeMaskRange(before, id, input);
    assert.equal(next.version, 6); assert.deepEqual(next.masks!.find(mask => mask.id === id)!.range, range);
    assert.notEqual(next.masks!.find(mask => mask.id === id)!.range, input);
    assert.equal(serializeNativeSettings(before), token);
    assert.deepEqual(parseNativeSettings(serializeNativeSettings(next)), next);
    assert.equal(setNativeMaskRange(next, id, structuredClone(range)), next);
    const off = setNativeMaskRange(next, id);
    assert.equal(off.version, 6); assert.deepEqual(off.masks, before.masks);
    assert.equal(Object.hasOwn(off.masks!.find(mask => mask.id === id)!, 'range'), false);
  }
  assert.throws(() => setNativeMaskRange(settings(), 999, luma));
});
test('strict native boundary rejects old versions, null, undefined, duplicates and nested unknowns', () => {
  const next = setNativeMaskRange(settings(), 1, luma), token = serializeNativeSettings(next);
  for (const version of [1, 2, 3, 4, 5]) assert.throws(() => serializeNativeSettings({ ...next, version } as NativeSettings));
  for (const range of [null, undefined, { ...luma, unknown: 1 }, { ...color, sample: { r: 0, g: 1, b: 0, alpha: 1 } }]) {
    const bad: any = structuredClone(next); bad.masks[0].range = range;
    assert.throws(() => serializeNativeSettings(bad));
  }
  assert.throws(() => parseNativeSettings(token.replace('"min":0.2', '"min":0.2,"min":0.3')));
  assert.throws(() => parseNativeSettings(token.replace('"min":0.2', '"min":0.2,"m\\u0069n":0.3')), /중복/);
  for (const version of ['6.0', '6e0']) {
    assert.throws(() => parseNativeSettings(token.replace('"version":6', `"version":${version}`)), /정수 필드/);
  }
  assert.throws(() => parseNativeSettings('['.repeat(21) + '0' + ']'.repeat(21)), /너무 복잡/);
  assert.throws(() => parseNativeSettings(token.replace('"feather":0.1', '"feather":1e400')));
  assert.equal(serializeNativeSettings(next), token);
});
test('range survives perspective, crop, turns, flips and angle while preserving source-pixel bounds', () => {
  for (const horizontal of [-25, 0, 25]) for (const vertical of [-25, 0, 25]) for (const flipX of [false, true]) {
    let value = settings(); value.composition!.flipX = flipX;
    for (const id of [1, 2, 3]) value = setNativeMaskRange(value, id, id === 2 ? color : luma);
    const original = structuredClone(value.masks);
    value = withPerspective(value, { horizontal, vertical }, 120, 80);
    value = withAngle(value, 3, 120, 80);
    value = withNativeCrop(value, compositionOf(value).crop, 120, 80);
    for (let i = 0; i < 4; i++) {
      value = rotateNative(value); assert.equal(value.version, 6);
      assert.deepEqual(value.masks!.map(mask => mask.range), original!.map(mask => mask.range));
      validateNativeBrushRender(value, 120, 80);
    }
  }
  const value = setNativeMaskRange(settings(), 1, luma);
  const mask = value.masks![0]; assert.equal(mask.shape.kind, 'radial');
  if (mask.shape.kind !== 'radial') throw new Error('fixture');
  mask.shape.rx = 1 / 120; validateNativeBrushRender(value, 120, 80);
  mask.enabled = false; mask.shape.rx = .999 / 120;
  assert.throws(() => validateNativeBrushRender(value, 120, 80));
});
test('range edit undo/redo restores its version and a color recipe never transfers the photo selection', () => {
  const before = settings(), next = setNativeMaskRange(before, 1, color);
  const undo = travelHistory(recordEdit(emptyHistory<NativeSettings>(), before, next), next, 'undo');
  const redo = travelHistory(undo.history, undo.value, 'redo');
  assert.deepEqual(undo.value, before); assert.deepEqual(redo.value, next);
  const recipe = nativeColorRecipe(next);
  assert.equal(recipe.version, 1); assert.equal(recipe.masks, undefined);
  assert.deepEqual(applyNativeColorRecipe(initialNativeSettings(), next), initialNativeSettings());
  assert.deepEqual(applyNativeColorRecipe(next, recipe), next);
});
test('brush commit retains range; changing only the range or cancelling rejects the complete draft', () => {
  const base = setNativeMaskRange(settings(), 2, color), before = serializeNativeSettings(base);
  const rect = { left: 0, top: 0, width: 120, height: 80 };
  const start = () => new NativeBrushGesture(base, 'p', 120, 80, { photo: rect, clip: rect }, 2,
    { size: .04, feather: 25, flow: 80, density: 100, erase: false },
    { pointerId: 1, isPrimary: true, button: 0, clientX: 60, clientY: 40 });
  const completed = start().finish(base, 'p');
  assert.equal(completed.version, 6); assert.deepEqual(completed.masks![1].range, color);
  const cancelled = start(); cancelled.cancel(); assert.throws(() => cancelled.finish(base, 'p'));
  assert.throws(() => start().finish(setNativeMaskRange(base, 2, luma), 'p'));
  assert.equal(serializeNativeSettings(base), before);
});
for (const mime of ['png', 'tiff']) test(`range workspace v8 capture/reopen/resave preserves ${mime} source bytes`, async () => {
  const photo = brushFramePhoto(), session = brushSession(), png = fixturePng(), source = mime === 'png' ? png : fixtureTiff();
  session.register(photo.src, png); session.register(photo.original!.src, source);
  const old = await session.capture([photo], photo.id); assert.equal(old.snapshot.version, 6);
  const oldFile = await writeWorkspaceFile(old.snapshot, old.assets);
  photo.edit.native = setNativeMaskRange(photo.edit.native, 2, color);
  session.preflightEdits([photo], photo.id);
  const document = await session.capture([photo], photo.id); assert.equal(document.snapshot.version, 8);
  const file = await writeWorkspaceFile(document.snapshot, document.assets), loaded = await readWorkspaceFile(file);
  assert.deepEqual(loaded.snapshot, document.snapshot);
  assert.deepEqual(await (await writeWorkspaceFile(loaded.snapshot, loaded.assets)).arrayBuffer(), await file.arrayBuffer());
  for (const [key, blob] of document.assets) assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  for (const version of [1, 2, 3, 4, 5, 6, 7]) assert.throws(() => validateWorkspaceSnapshot({ ...document.snapshot, version }));
  assert.deepEqual(await (await writeWorkspaceFile(old.snapshot, old.assets)).arrayBuffer(), await oldFile.arrayBuffer());
});

for (const mime of ['png', 'tiff']) for (const [rangeEnabled, frameEnabled] of [
  [false, false], [true, false], [false, true], [true, true],
] as const) test(`workspace ${mime} minimum version and full byte round trip: range=${rangeEnabled}, frameOutput=${frameEnabled}`, async () => {
  const photo = brushFramePhoto(), session = brushSession(), png = fixturePng();
  const source = mime === 'png' ? png : fixtureTiff();
  session.register(photo.src, png); session.register(photo.original!.src, source);
  photo.edit = { frame: 'white', frameWidth: 6, caption: '', native: photo.edit.native };
  delete photo.metadata;
  const legacyNative = serializeNativeSettings(photo.edit.native);
  const frameOutput = { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300 } as const;
  if (rangeEnabled) photo.edit.native = setNativeMaskRange(photo.edit.native, 2, luma);
  if (frameEnabled) photo.edit.frameOutput = frameOutput;
  const expected = rangeEnabled || frameEnabled ? 8 : mime === 'tiff' ? 3 : 2;
  session.preflightEdits([photo], photo.id);
  const document = await session.capture([photo], photo.id);
  assert.equal(document.snapshot.version, expected);
  const file = await writeWorkspaceFile(document.snapshot, document.assets), reopened = await readWorkspaceFile(file);
  assert.deepEqual(reopened.snapshot, document.snapshot);
  const loaded = reopened.snapshot.photos[0];
  if (loaded.engine !== 'lightcraft') throw new Error('fixture');
  assert.equal(loaded.edit.native.version, rangeEnabled ? 6 : 4);
  assert.deepEqual(loaded.edit.native.masks![1].range, rangeEnabled ? luma : undefined);
  assert.deepEqual(loaded.edit.frameOutput, frameEnabled ? frameOutput : undefined);
  assert.equal(Object.hasOwn(loaded.edit, 'frameOutput'), frameEnabled);
  assert.equal(Object.hasOwn(loaded.edit.native.masks![1], 'range'), rangeEnabled);
  if (!rangeEnabled) assert.equal(serializeNativeSettings(loaded.edit.native), legacyNative);
  assert.deepEqual(await reopened.assets.get(loaded.original!.assetKey)!.arrayBuffer(), await source.arrayBuffer());
  assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
  await assert.rejects(writeWorkspaceFile({ ...reopened.snapshot, version: expected - 1 } as WorkspaceSnapshot, reopened.assets));
});

async function replaceManifest(file: Blob, from: string, to: string): Promise<Blob> {
  const header = await file.slice(0, 12).arrayBuffer(), view = new DataView(header);
  const payloadOffset = 12 + view.getUint32(8, true);
  const manifest = await file.slice(12, payloadOffset).text();
  assert.ok(manifest.includes(from), `expected fixture token: ${from}`);
  const encoded = new TextEncoder().encode(manifest.replace(from, to));
  view.setUint32(8, encoded.length, true);
  return new Blob([header, encoded, file.slice(payloadOffset)]);
}

test('workspace v8 rejects raw duplicate keys without changing the current work or source bytes', async () => {
  const photo = brushFramePhoto(), session = brushSession(), activeId = session.id;
  session.register(photo.src, fixturePng()); session.register(photo.original!.src, fixtureTiff());
  const before = await session.file([photo], photo.id);
  const incoming = { ...photo, edit: { ...photo.edit, native: setNativeMaskRange(photo.edit.native, 2, luma) } };
  const file = await session.file([incoming], photo.id);
  for (const [from, to] of [
    ['"min":0.2', '"min":0.1,"min":0.2'],
    ['"min":0.2', '"min":0.1,"m\\u0069n":0.2'],
    ['"version":8', '"version":7,"version":8'],
  ]) {
    const corrupt = await replaceManifest(file, from, to);
    await assert.rejects(async () => session.import(await readWorkspaceFile(corrupt)), /중복/);
    assert.equal(session.id, activeId);
  }

  const compatible = await readWorkspaceFile(await replaceManifest(file, '"version":8', '"version":8e0'));
  assert.deepEqual(await (await writeWorkspaceFile(compatible.snapshot, compatible.assets)).arrayBuffer(), await file.arrayBuffer());
  const legacy = await readWorkspaceFile(await replaceManifest(before, '"version":6', '"version":5,"version":6'));
  assert.deepEqual(await (await writeWorkspaceFile(legacy.snapshot, legacy.assets)).arrayBuffer(), await before.arrayBuffer());
  assert.deepEqual(await (await session.file([photo], photo.id)).arrayBuffer(), await before.arrayBuffer());
});
