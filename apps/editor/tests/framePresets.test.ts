import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultAdjustments } from '../src/adjustments.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { newMask } from '../src/localAdjustments.ts';
import { readWorkspaceFile, writeWorkspaceFile } from '../src/workspaceDocument.ts';
import type { WorkspaceSnapshot } from '../src/workspaceDocument.ts';
import type { Edit, FrameSettings, NativeEdit } from '../src/editor';

const frame: FrameSettings = {
  frame: 'instant', frameWidth: 14, caption: '빛이 머문 오후 👨‍👩‍👧', captionFont: 'mono',
  captionSize: 150, captionAlign: 'right', filmName: 'Portra 400',
  captureFields: ['date', 'camera', 'lens', 'settings'],
};
function edits(): [Edit, NativeEdit] {
  return [{
    ...defaultAdjustments, ...structuredClone(frame), exposure: 1.25, contrast: -15,
    curves: { rgb: [0, 15, 50, 80, 100] }, hsl: { blue: { hue: 10, saturation: -20, lightness: 15 } },
    whiteBalance: { warmth: 20, tint: -10 }, details: { sharpen: 15, texture: -10 }, effects: { grain: 25 },
    geometry: { rotation: 90, flipX: true, crop: { x: .1, y: .2, width: .8, height: .7 } },
    masks: [newMask('radial', 'mask-1')],
  }, {
    ...structuredClone(frame), native: {
      ...initialNativeSettings(), version: 2, controls: { 'light.exposure': 1.25 },
      curves: { master: [{ x: 0, y: 0 }, { x: .5, y: .6 }, { x: 1, y: 1 }] },
      composition: { rotation: 90, flipX: true, flipY: false, crop: { x0: .1, y0: .2, x1: .9, y1: .9 } },
      treatment: 'bw', grainSeed: 42,
    },
  }];
}

for (const frameWidth of [3, 6, 8, 12]) {
  test(`legacy margin width ${frameWidth}: Canvas and LightCraft edits round-trip through the actual workspace file`, async () => {
    const [canvas, native] = edits();
    const snapshot: WorkspaceSnapshot = {
      format: 'photoframe-workspace', version: 2, selectedId: 'native', photos: [
        { id: 'canvas', engine: 'canvas', name: '보정.png', width: 1, height: 1, assetKey: 'working',
          edit: { ...canvas, frameWidth } },
        { id: 'native', engine: 'lightcraft', name: '정밀.png', width: 1, height: 1, assetKey: 'working',
          original: { assetKey: 'original', width: 1, height: 1 }, edit: { ...native, frameWidth },
          metadata: { status: 'present', date: '2026.11.05', camera: 'Test Camera' } },
      ],
    };
    const bytes = readFileSync(new URL('./fixtures/base.png', import.meta.url));
    const assets = new Map(['working', 'original'].map(key => [key, new Blob([bytes], { type: 'image/png' })]));
    const restored = await readWorkspaceFile(await writeWorkspaceFile(snapshot, assets));
    assert.deepEqual(restored.snapshot, snapshot);
    for (const photo of restored.snapshot.photos) {
      assert.equal(photo.edit.frameWidth, frameWidth);
      assert.deepEqual(photo.edit.captureFields, frame.captureFields, 'missing metadata selections are still saved');
    }
    for (const [key, blob] of restored.assets) assert.deepEqual(await blob.arrayBuffer(), await assets.get(key)!.arrayBuffer());
  });
}
