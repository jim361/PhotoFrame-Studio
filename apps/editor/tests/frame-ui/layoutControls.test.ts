import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveFrameLayout } from '../../src/frame-ui/layoutControls.ts';
import { designedGeometry } from '../../src/frame-ui/geometry.ts';
import { validFrameDesign } from '../../src/frame-ui/settings.ts';
import { detailSize } from '../../src/pixelViewport.ts';
import { initialEdit } from '../../src/editor.ts';
import { initialNativeSettings } from '../../src/nativeSettings.ts';
import type { Photo } from '../../src/editor';

test('cover controls follow the cropped and rotated photograph for both engines', () => {
  const edit = { ...initialEdit, frame: 'instax-square' as const, frameDesign: { fit: 'cover' as const, positionX: .1, positionY: .9 } };
  const photo: Photo = { id: 'test', name: 'test', src: '', width: 1200, height: 600, edit };
  assert.deepEqual([effectiveFrameLayout(edit, detailSize(photo))!.positionX, effectiveFrameLayout(edit, detailSize(photo))!.positionY], [true, false]);
  const rotated = { ...photo, edit: { ...edit, geometry: { rotation: 90 } } };
  assert.deepEqual([effectiveFrameLayout(edit, detailSize(rotated))!.positionX, effectiveFrameLayout(edit, detailSize(rotated))!.positionY], [false, true]);
  const cropped = { ...photo, edit: { ...edit, geometry: { crop: { x: 0, y: 0, width: .5, height: 1 } } } };
  assert.deepEqual([effectiveFrameLayout(edit, detailSize(cropped))!.positionX, effectiveFrameLayout(edit, detailSize(cropped))!.positionY], [false, false]);
  const native: Photo = { ...photo, engine: 'lightcraft', edit: { ...edit, native: initialNativeSettings() } };
  native.edit.native = { ...native.edit.native, version: 2, composition: { rotation: 90, flipX: false, flipY: false, crop: { x0: 0, y0: 0, x1: 1, y1: .5 } } };
  assert.deepEqual(detailSize(native), { width: 600, height: 600 });
  assert.equal(effectiveFrameLayout(edit, detailSize(native))!.positionY, false);
  assert.deepEqual(edit.frameDesign, { fit: 'cover', positionX: .1, positionY: .9 });
});

test('gallery layout controls identify only the border minimum without changing the saved setting', () => {
  const edit = { ...initialEdit, frame: 'gallery' as const, frameWidth: 14, frameDesign: { footerHeight: 6 } };
  const layout = effectiveFrameLayout(edit, { width: 1000, height: 1000 })!;
  assert.ok(Math.abs(layout.borderMinimumFooter - 39_200 / 1_280) < 1e-9);
  assert.equal(edit.frameDesign.footerHeight, 6);
  assert.equal(effectiveFrameLayout(edit), undefined);
});

test('independent bottom is the only gallery border minimum, measured against both horizontal margins', () => {
  const size = { width: 1200, height: 1000 };
  const edit = { ...initialEdit, frame: 'gallery' as const, frameWidth: 14, frameDesign: { footerHeight: 6 },
    frameMargins: { top: 8, left: 40, right: 5, bottom: 0 } };
  assert.equal(effectiveFrameLayout(edit, size)!.borderMinimumFooter, 0);
  for (const bottom of [10, 40]) {
    const value = { ...edit, frameMargins: { ...edit.frameMargins, bottom } };
    const model = effectiveFrameLayout(value, size)!;
    const { footer, photoWindow } = designedGeometry(size.width, size.height, value, Infinity);
    assert.equal(model.borderMinimumFooter, bottom * 1000 / 1650);
    assert.ok(Math.abs(model.minimumFooterHeight - footer.height / photoWindow.width * model.photoWidthPercent) < 1e-9);
  }
});

test('only finite in-range numeric layout fields pass the version-aware design validator', () => {
  const design = { textPositionX: 0, textPositionY: 1, logoPositionX: .5, logoPositionY: 1, logoSizePercent: 150 };
  assert.equal(validFrameDesign(design), true);
  assert.equal(validFrameDesign(design, true, false), false);
  assert.equal(validFrameDesign({ logoSize: 150 }, true, false), true);
  for (const key of ['textPositionX', 'textPositionY', 'logoPositionX', 'logoPositionY']) {
    for (const value of [-1, 1.01, NaN, Infinity, null, '1']) assert.equal(validFrameDesign({ [key]: value }), false);
  }
  for (const key of ['logoSize', 'logoSizePercent', 'basicLogoSizePercent']) {
    for (const value of [10, 49, 50, 150, 151, 200, 201, 400]) assert.equal(validFrameDesign({ [key]: value }), true);
    for (const value of [9, 401, NaN, Infinity, null, '1']) assert.equal(validFrameDesign({ [key]: value }), false);
  }
});
