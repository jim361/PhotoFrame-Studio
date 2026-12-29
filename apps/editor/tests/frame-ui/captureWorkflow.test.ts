import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCaptureBatch, applyFrameBatch, previewFrameBatch, travelPhotoHistory } from '../../src/batchEdit.ts';
import { initialEdit } from '../../src/editor.ts';
import type { Photo } from '../../src/editor';
import { frameTextLayout } from '../../src/frameText.ts';
import { captureValues, patchCaptureValues } from '../../src/frame-ui/captureValues.ts';
import { frameContent } from '../../src/frame-ui/content.ts';
import { extractFrameStyle, frameStylePatch } from '../../src/frame-ui/styleLibrary.ts';
import type { DesignFrameSettings, DesignMetadata } from '../../src/frame-ui/settings';

test('roll fill keeps recorded EXIF, manual values and intentional blanks, and undo restores every target', () => {
  const photos: Photo[] = [
    { id: 'a', src: 'a', name: 'a.jpg', width: 640, height: 480, edit: { ...initialEdit } },
    { id: 'b', src: 'b', name: 'b.jpg', width: 640, height: 480, metadata: { status: 'present', camera: 'Existing EXIF' },
      edit: { ...initialEdit, filmName: 'Different stock', frameDesign: { metadataOverrides: { lens: '', iso: 100 } } } },
    { id: 'c', src: 'c', name: 'c.jpg', width: 640, height: 480, metadata: { status: 'present', review: 'scanner', camera: 'Scanner' },
      edit: { ...initialEdit, frameDesign: { metadataOverrides: { shutter: .01 } } } },
  ];
  const values = { camera: 'Nikon FM2', lens: 'Nikkor 50mm', filmName: 'Gold 200' };
  const pass = () => {};
  const changed = applyCaptureBatch(photos, ['a', 'b', 'c'], values, true, pass, true);
  assert.equal(changed[1], photos[1]);
  assert.deepEqual(changed[0].edit.frameDesign?.metadataOverrides, { camera: values.camera, lens: values.lens });
  assert.deepEqual(changed[2].edit.frameDesign?.metadataOverrides, { shutter: .01, camera: values.camera, lens: values.lens });
  assert.deepEqual(changed[2].edit.frameDesign?.fields, ['camera', 'lens', 'film']);
  assert.equal(changed[2].edit.filmName, values.filmName);
  assert.deepEqual(travelPhotoHistory(changed, 'a', 'undo', pass).map(photo => photo.edit), photos.map(photo => photo.edit));

  const overwritten = applyCaptureBatch(photos, ['b'], values, true, pass);
  assert.equal(overwritten[1].edit.filmName, values.filmName);
  assert.deepEqual(overwritten[1].edit.frameDesign?.metadataOverrides, { iso: 100, camera: values.camera, lens: values.lens });
});

test('capture batch changes focal display mode only when showing one supplied focal length', () => {
  const photo = (id: string, focalLength: 'actual' | 'equivalent'): Photo => ({
    id, name: id + '.jpg', src: 'blob:' + id, width: 640, height: 480,
    metadata: { status: 'present', details: { focalLength: 50, focalLength35mm: 75 } },
    edit: { ...initialEdit, frame: 'exif-bar', frameDesign: { fields: ['focalLength'], focalLength } },
  });
  const photos = [photo('a', 'actual'), photo('b', 'actual'), photo('c', 'equivalent')];
  const label = (photo: Photo) => frameContent(photo.edit, photo.metadata).settings;
  const pass = () => {};
  const changed = applyCaptureBatch(photos, ['b', 'c'], { focalLength35mm: 85 }, false, pass);
  assert.equal(changed[0], photos[0]);
  assert.deepEqual(changed.map(label), ['50mm', '50mm', '85mm']);
  for (const [index, mode] of [[1, 'actual'], [2, 'equivalent']] as const) {
    assert.equal(changed[index].edit.frameDesign?.focalLength, mode);
    assert.equal(changed[index].edit.frameDesign?.metadataOverrides?.focalLength35mm, 85);
    assert.equal(changed[index].metadata, photos[index].metadata);
  }
  const undone = travelPhotoHistory(changed, 'b', 'undo', pass);
  assert.deepEqual(undone.map(label), ['50mm', '50mm', '75mm']);
  assert.deepEqual(travelPhotoHistory(undone, 'c', 'redo', pass).map(label), changed.map(label));

  const equivalent = applyCaptureBatch(photos, ['b'], { focalLength35mm: 85 }, true, pass);
  const actual = applyCaptureBatch(photos, ['c'], { focalLength: 35 }, true, pass);
  const both = applyCaptureBatch(photos, ['b', 'c'], { focalLength: 35, focalLength35mm: 85 }, true, pass);
  assert.equal(label(equivalent[1]), '85mm');
  assert.equal(label(actual[2]), '35mm');
  assert.deepEqual(both.map(label), ['50mm', '35mm', '85mm']);
  const hidden: DesignFrameSettings = { ...photos[1].edit, frameDesign: { fields: ['camera'] } };
  const shown = { ...hidden, ...patchCaptureValues(hidden, { focalLength35mm: 85 }, true) };
  assert.deepEqual(shown.frameDesign?.fields, ['camera', 'focalLength']);
  assert.equal(frameContent(shown, photos[1].metadata).settings, '85mm');
});

test('copying a hidden lens keeps the saved legacy date label, with or without structured seconds', () => {
  const metadata: DesignMetadata[] = [
    { status: 'present', date: '2026.04.03 13:25' },
    { status: 'present', date: '2026.04.03 13:25', details: { dateTime: '2026:04:03 13:25:42' } },
    { status: 'present', date: '2026.04.03', details: { dateTime: '2026:04:03 13:25:42' } },
    { status: 'present', date: '2026.04.03' },
  ];
  const photos: Photo[] = metadata.map((metadata, index) => ({
    id: String(index), name: index + '.jpg', src: 'blob:' + index, width: 640, height: 480, metadata,
    edit: { ...initialEdit, frame: index % 2 === 0 ? 'white' : 'instant', captureFields: ['date'] },
  }));
  const printed = (photos: Photo[]) => photos.map(photo => frameTextLayout(photo.edit, photo.metadata, 480).lines.map(line => line.text));
  const before = [['2026.04.03 13:25'], ['2026.04.03 13:25'], ['2026.04.03'], ['2026.04.03']];
  const pass = () => {};
  const changed = applyCaptureBatch(photos, ['0', '1', '2', '3'], { lens: 'QA Lens' }, false, pass);
  assert.deepEqual(printed(photos), before);
  assert.deepEqual(printed(changed), before);
  for (const [index, photo] of changed.entries()) {
    assert.equal(photo.edit.frameDesign?.metadataOverrides?.lens, 'QA Lens');
    assert.equal(photo.metadata, photos[index].metadata);
    assert.equal(photo.src, photos[index].src);
  }
  const undone = travelPhotoHistory(changed, '0', 'undo', pass);
  assert.deepEqual(undone.map(photo => photo.edit), photos.map(photo => photo.edit));
  const redone = travelPhotoHistory(undone, '3', 'redo', pass);
  assert.deepEqual(redone.map(photo => photo.edit), changed.map(photo => photo.edit));
  assert.deepEqual(printed(redone), before);
});

test('basic style reuse and frame batches keep each target’s capture values and visibility', () => {
  const make = (id: string, edit: Photo['edit']): Photo => ({
    id, name: id + '.jpg', src: 'blob:' + id, width: 640, height: 480,
    original: { src: 'blob:original-' + id, width: 640, height: 480 },
    metadata: { status: 'present', camera: 'Original QA Camera' },
    edit,
  });
  const gallery: DesignFrameSettings = { ...initialEdit, frame: 'gallery', captureFields: ['camera'], filmName: 'Hidden QA Film',
    frameDesign: { fields: ['camera'], author: '사진가 QA', metadataOverrides: { camera: '' }, textPositionX: .2 } };
  const target = make('target', { ...initialEdit, ...gallery });
  const untouched = make('untouched', { ...initialEdit, ...gallery });
  const lines = (photo: Photo) => frameTextLayout(photo.edit, photo.metadata, 480).lines.map(line => line.text);
  const pass = () => {};
  for (const frame of ['white', 'instant'] as const) {
    const source = make('source', { ...initialEdit, frame, filmName: 'Source Film', frameDesign: { textPositionY: .7 } });
    const style = extractFrameStyle(source.edit);
    const styled = { ...target, edit: { ...target.edit, ...frameStylePatch(style, target.edit) } };
    assert.deepEqual(lines(styled), ['사진가 QA']);
    assert.equal(styled.edit.frameDesign?.textPositionX, undefined);
    assert.equal(styled.edit.frameDesign?.textPositionY, .7);
    const [preview] = previewFrameBatch(source, [target]);
    const originals = [source, target, untouched];
    const applied = applyFrameBatch(originals, source.id, [target.id], pass);
    const changed = applied[1];
    assert.deepEqual(changed.edit, preview.edit);
    assert.deepEqual(lines(changed), ['사진가 QA']);
    assert.equal(changed.metadata, target.metadata);
    assert.equal(changed.original, target.original);
    assert.equal(changed.edit.filmName, 'Hidden QA Film');
    assert.equal(changed.edit.frameDesign?.metadataOverrides?.camera, '');
    assert.equal(applied[0], source);
    assert.equal(applied[2], untouched);
    const undone = travelPhotoHistory(applied, target.id, 'undo', pass);
    assert.deepEqual(undone[1].edit, target.edit);
    assert.deepEqual(travelPhotoHistory(undone, target.id, 'redo', pass)[1].edit, changed.edit);
  }
});

const scan: DesignMetadata = {
  status: 'present', review: 'scanner', date: '2026.04.03 13:25', camera: 'Nikon COOLSCAN', settings: 'ISO 100',
  details: { make: 'Nikon', model: 'COOLSCAN' },
};

test('pending scanner metadata stays out of basic and designed text, while manual overrides survive adoption', () => {
  const edit: DesignFrameSettings = { frame: 'white', frameWidth: 6, caption: '', captureFields: ['camera', 'date', 'settings'] };
  assert.deepEqual(frameTextLayout(edit, scan, 600).lines, []);
  const values = patchCaptureValues(edit, { camera: '수동 Camera', filmName: '필름 Film', author: '작가 Author' }, true);
  const next = { ...edit, ...values };
  assert.deepEqual(frameTextLayout(next, scan, 600).lines.map(line => line.text), ['작가 Author', '수동 Camera', '필름 Film']);
  assert.equal(captureValues(edit, scan).camera, undefined);
  const designed: DesignFrameSettings = { ...next, frame: 'gallery', frameDesign: {
    ...next.frameDesign, acceptScannerExif: true,
  } };
  assert.equal(frameContent(designed, scan).camera, '수동 Camera');
  assert.match(frameContent(designed, scan).dateTime, /2026.04.03/);
});

test('capture batch changes only selected fields/photos and supports explicit empty and atomic undo', () => {
  const make = (id: string): Photo => ({ id, name: id + '.jpg', src: 'blob:' + id, width: 640, height: 480,
    edit: { ...initialEdit, frame: 'gallery', frameDesign: { fields: ['camera'], metadataOverrides: { shutter: .008 } } } });
  const original = [make('a'), make('b'), make('c')];
  let checked = 0;
  const updated = applyCaptureBatch(original, ['b', 'c'], { camera: '', filmName: 'Portra 400', iso: 400 }, false, () => checked++);
  assert.equal(checked, 1);
  assert.equal(updated[0], original[0]);
  assert.deepEqual(updated[1].edit.frameDesign?.metadataOverrides, { shutter: .008, camera: '', iso: 400 });
  assert.deepEqual(updated[2].edit.frameDesign?.fields, ['camera']);
  assert.equal(updated[2].edit.filmName, 'Portra 400');
  const undone = travelPhotoHistory(updated, 'b', 'undo', () => {});
  assert.deepEqual(undone.map(photo => photo.edit), original.map(photo => photo.edit));
  assert.throws(() => applyCaptureBatch(original, ['b','b'], { camera: '새 카메라' }, false, () => {}), /서로 다른/);
  assert.throws(() => applyCaptureBatch(original, ['b'], { camera: '새 카메라' }, false, () => { throw Error('한도'); }), /한도/);
  assert.equal(original[1].edit.frameDesign?.metadataOverrides?.camera, undefined);
});
