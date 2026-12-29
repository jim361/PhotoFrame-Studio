import { workspaceLimits } from '../src/workspaceDocument.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyNativePresetBatch, travelPhotoHistory } from '../src/batchEdit.ts';
import { defaultAdjustments } from '../src/adjustments.ts';
import { emptyHistory, historyBatchHead, recordEdit } from '../src/editHistory.ts';
import type { NativeEdit, Photo } from '../src/editor';
import type { NativeColorPatch } from '../src/nativeColorPatch';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import type { NativeSettings } from '../src/nativeSettings';

const exposure = 'light.exposure', saturation = 'color.saturation', contrast = 'light.contrast';
const patch = (controls: Record<string, number>): NativeColorPatch => ({ format: 'photoframe-color-patch', version: 1, controls });
const look = patch({ [exposure]: 2, [saturation]: 60 });
const atStrength = (ids: readonly string[], strength: number) => ids.map(id => ({ id, strength }));
type NativePhoto = Extract<Photo, { engine: 'lightcraft' }>;
const photo = (id: string, controls: Record<string, number> = {}, settings: Partial<NativeSettings> = {}): NativePhoto => ({
  id, name: `${id}.png`, engine: 'lightcraft', src: `blob:working-${id}`, width: 32, height: 24,
  original: { src: `blob:original-${id}`, width: 32, height: 24 },
  metadata: { status: 'present', camera: '테스트 카메라' },
  edit: { frame: 'white', frameWidth: 6, caption: id, native: { ...initialNativeSettings(), controls, ...settings } },
});
const pass = () => {};
const unexpected = () => assert.fail('preflight should not run');
const native = (item: Photo) => {
  assert.ok(item.engine === 'lightcraft');
  return item.edit.native;
};
const colors = (items: Photo[]) => items.map(item => [native(item).controls[exposure], native(item).controls[saturation]]);

test('each target interpolates exposure and saturation from its own baseline at strengths 0, 25, 50 and 100', () => {
  const photos = [photo('a', { [exposure]: -2, [saturation]: -20, [contrast]: 13 }),
    photo('b', { [exposure]: 1, [saturation]: 20 }), photo('zero', { [exposure]: -.5, [saturation]: -10 }),
    photo('full', { [exposure]: -1, [saturation]: -30 }), photo('outside')];
  let calls = 0;
  const next = applyNativePresetBatch(photos, [
    { id: 'full', strength: 100 }, { id: 'a', strength: 50 }, { id: 'zero', strength: 0 }, { id: 'b', strength: 25 },
  ], look, all => {
    calls++;
    assert.deepEqual(colors(all), [[undefined, 20], [1.25, 30], [-.5, -10], [2, 60], [undefined, undefined]]);
    assert.equal(all[4], photos[4]);
  });
  assert.equal(calls, 1);
  assert.equal(native(next[0]).controls[contrast], 13);
  assert.equal(next[2], photos[2]);
  assert.equal(next[4], photos[4]);
  const transaction = historyBatchHead(next[0].history, 'undo');
  assert.deepEqual(transaction?.members, ['a', 'b', 'full']);
  for (const item of [next[0], next[1], next[3]]) {
    assert.equal(item.history?.past.length, 1);
    assert.equal(historyBatchHead(item.history, 'undo'), transaction);
  }
});

test('shared intensity uses each baseline and does not change any undeclared control or photo data', () => {
  const a = photo('a', { [exposure]: -2, [saturation]: -40, [contrast]: 12 }, {
    version: 2,
    composition: { rotation: 90, flipX: true, flipY: false, crop: { x0: .125, y0: .125, x1: .875, y1: .875 } },
    masks: [{ id: 1, enabled: true, invert: false, shape: { kind: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
      adjust: { exposure: .25, contrast: 10, saturation: -5, amount: 100 } }],
    curves: { red: [{ x: 0, y: .1 }, { x: 1, y: 1 }] }, grainSeed: 7,
  });
  a.edit.frameOutput = { mode: 'print', widthMm: 100, heightMm: 150, dpi: 300 };
  const b = photo('b', { [exposure]: 1, [saturation]: 10 });
  const photos = [a, b], before = structuredClone(photos);
  const targets = atStrength(['b', 'a'], 50);
  const next = applyNativePresetBatch(photos, targets, look, pass);
  assert.deepEqual(colors(next), [[undefined, 10], [1.5, 35]]);
  const partial = applyNativePresetBatch(photos, targets, patch({ [exposure]: 2 }), pass);
  assert.deepEqual(colors(partial), [[undefined, -40], [1.5, 10]]);
  assert.deepEqual(partial[0].edit, { ...a.edit, native: { ...a.edit.native, controls: { [saturation]: -40, [contrast]: 12 } } });
  assert.equal(partial[0].edit.frameOutput, a.edit.frameOutput);
  assert.equal(native(partial[0]).composition, a.edit.native.composition);
  assert.equal(native(partial[0]).masks, a.edit.native.masks);
  assert.equal(partial[0].original, a.original);
  assert.equal(partial[0].metadata, a.metadata);
  assert.equal(partial[0].src, a.src);
  assert.deepEqual(photos, before);
});

test('zero, equal values, and already neutral defaults keep array, version and existing history', () => {
  const a = photo('a', { [exposure]: 2, [saturation]: 60 });
  a.history = { past: [], future: [a.edit] };
  const photos = [a, photo('b'), photo('c', { [exposure]: 0 })];
  const targets = (strength: number) => photos.map(({ id }) => ({ id, strength }));
  assert.equal(applyNativePresetBatch(photos, targets(0), look, unexpected), photos);
  assert.equal(applyNativePresetBatch(photos, [{ id: 'a', strength: 37 }], look, unexpected), photos);
  const neutral = patch({ [exposure]: 0, [saturation]: 0 });
  assert.equal(applyNativePresetBatch(photos, targets(100).slice(1), neutral, unexpected), photos);
  const reset = applyNativePresetBatch(photos, targets(100), neutral, pass);
  assert.deepEqual(native(reset[0]).controls, {});
  assert.equal(native(reset[0]).version, 1);
  assert.equal(reset[0].history?.past.length, 1);
  assert.deepEqual(reset[0].history?.future, []);
  assert.equal(reset[1], photos[1]);
  assert.equal(reset[2], photos[2]);
  assert.equal(photos[0].history?.future.length, 1);
});

test('bad targets and invalid patch or strength reject the whole batch before preflight', () => {
  const a = photo('a'), b = photo('b');
  const canvas: Photo = { id: 'canvas', name: 'canvas.png', src: 'blob:canvas', width: 32, height: 24,
    edit: { ...defaultAdjustments, frame: 'none', frameWidth: 6, caption: '' } };
  const invalid = photo('invalid', { [exposure]: NaN });
  const photos = [a, b, canvas, invalid], before = structuredClone(photos);
  const first = { id: 'a', strength: 100 };
  let calls = 0;
  const preflight = () => { calls++; };
  for (const ids of [[], ['a', 'a'], ['a', 'missing'], ['a', 'canvas'], ['a', 'invalid']])
    assert.throws(() => applyNativePresetBatch(photos, atStrength(ids, 100), look, preflight));
  for (const strength of [NaN, -1, 101, Infinity, '50' as unknown as number])
    assert.throws(() => applyNativePresetBatch(photos, [first, { id: 'b', strength }], look, preflight), /강도/);
  for (const bad of [patch({}), patch({ [contrast]: 10 }), patch({ [saturation]: NaN }), patch({ [saturation]: -101 }),
    patch({ [exposure]: 6 }), patch({ [exposure]: Infinity }), { ...look, version: 2 } as unknown as NativeColorPatch])
    assert.throws(() => applyNativePresetBatch(photos, [{ id: 'a', strength: 0 }], bad, preflight));
  assert.throws(() => applyNativePresetBatch([a, a], [first], look, preflight), /서로 다른 사진/);
  assert.equal(calls, 0);
  assert.deepEqual(photos, before);
});

test('failure or an asynchronous preflight leaves edits and history untouched', () => {
  const a = photo('a'), b = photo('b'), outside = photo('c');
  a.history = { past: [], future: [a.edit] };
  const photos = [a, b, outside], before = structuredClone(photos);
  let calls = 0;
  const targets = atStrength(['a', 'b'], 50);
  assert.throws(() => applyNativePresetBatch(photos, targets, look, next => {
    calls++;
    assert.deepEqual(colors(next), [[1, 30], [1, 30], [undefined, undefined]]);
    assert.equal(next[2], outside);
    throw new Error('저장 한도');
  }), /저장 한도/);
  assert.equal(calls, 1);
  assert.deepEqual(photos, before);
  assert.throws(() => applyNativePresetBatch(photos, targets, look, async () => {
    throw new Error('async');
  }), /동기로/);
  assert.deepEqual(photos, before);
});

test('one undo or redo moves the entire batch and protects later and earlier local edits', () => {
  const local = (item: NativePhoto, value: number): NativePhoto => {
    const edit = { ...item.edit, native: { ...item.edit.native, controls: { ...item.edit.native.controls, [exposure]: value } } };
    return { ...item, edit, history: recordEdit(item.history ?? emptyHistory<NativeEdit>(), item.edit, edit) };
  };
  const photos = [photo('a'), local(photo('b'), -.5), photo('c')];
  const applied = applyNativePresetBatch(photos, atStrength(['a', 'b'], 50), look, pass);
  const after = [applied[0], local(applied[1] as NativePhoto, 1.75), applied[2]];
  const snapshot = structuredClone(after);
  assert.throws(() => travelPhotoHistory(after, 'a', 'undo', unexpected), /후속 편집을 먼저 취소/);
  assert.deepEqual(after, snapshot);
  const backToBatch = travelPhotoHistory(after, 'b', 'undo', pass);
  let calls = 0;
  const undone = travelPhotoHistory(backToBatch, 'a', 'undo', next => {
    calls++;
    assert.deepEqual(next.map(item => item.edit), photos.map(item => item.edit));
  });
  assert.equal(calls, 1);
  assert.equal(undone[2], photos[2]);
  const beforeLocal = travelPhotoHistory(undone, 'b', 'undo', pass);
  assert.throws(() => travelPhotoHistory(beforeLocal, 'a', 'redo', unexpected), /먼저 다시 실행/);
  const ready = travelPhotoHistory(beforeLocal, 'b', 'redo', pass);
  calls = 0;
  const redone = travelPhotoHistory(ready, 'b', 'redo', next => {
    calls++;
    assert.deepEqual(next.map(item => item.edit), applied.map(item => item.edit));
  });
  assert.equal(calls, 1);
  assert.equal(redone[2], photos[2]);
});

test('the workspace limit fits a preset batch and one more photo is rejected', () => {
  const photos = Array.from({ length: workspaceLimits.photos + 1 }, (_, i) => photo(`p${i}`));
  const withinLimit = photos.slice(0, workspaceLimits.photos), ids = photos.map(({ id }) => id);
  const next = applyNativePresetBatch(withinLimit, atStrength(ids.slice(0, workspaceLimits.photos), 100), look, pass);
  assert.equal(next.length, workspaceLimits.photos);
  assert.ok(next.every(item => historyBatchHead(item.history, 'undo')?.members.length === workspaceLimits.photos));
  assert.throws(() => applyNativePresetBatch(photos, atStrength(ids, 100), look, unexpected), new RegExp(workspaceLimits.photos + '장'));
  assert.throws(() => applyNativePresetBatch(withinLimit, atStrength(ids, 100), look, unexpected), new RegExp(workspaceLimits.photos + '장'));
});
