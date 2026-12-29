import { workspaceLimits } from '../src/workspaceDocument.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyBatchPatch, applyCaptureBatch, applyFilmLookBatch, applyFrameBatch, batchRecipeFields, createBatchPatch, previewFrameBatch, travelPhotoHistory, withoutBatchParticipant } from '../src/batchEdit.ts';
import type { BatchEngine, BatchPatch } from '../src/batchEdit.ts';
import { defaultAdjustments } from '../src/adjustments.ts';
import { frameSelectionPatch } from '../src/frame-ui/captureValues.ts';
import { frameContent } from '../src/frame-ui/content.ts';
import { designNames, designOptions, usesSolverLayout } from '../src/frame-ui/settings.ts';
import { emptyHistory, historyBatchHead, recordEdit, travelHistory } from '../src/editHistory.ts';
import type { Edit, Photo } from '../src/editor';
import { registerPortableLuts } from '../src/externalLut.ts';
import { filmCatalog } from '../src/filmCatalog.ts';
import { gold200, portra400 } from '../src/filmLook.ts';
import { replaceFilmLook } from '../src/lookEdit.ts';
import { initialNativeSettings, nativeColorRecipe } from '../src/nativeSettings.ts';
import type { NativeSettings } from '../src/nativeSettings';

const frame = { frame: 'white' as const, frameWidth: 6, caption: '사진' };
const source = { name: '사진', src: 'blob:working', width: 32, height: 32,
  original: { src: 'blob:original', width: 64, height: 64 }, metadata: { status: 'present' as const, camera: '카메라' } };
type CanvasPhoto = Exclude<Photo, { engine: 'lightcraft' }>;
const canvas = (id: string, edits: Partial<Edit> = {}): CanvasPhoto => ({ ...source, id, edit: { ...defaultAdjustments, ...frame, ...edits } });
const native = (id: string, edits: Partial<NativeSettings> = {}): Extract<Photo, { engine: 'lightcraft' }> =>
  ({ ...source, id, engine: 'lightcraft', edit: { ...frame, native: { ...initialNativeSettings(), ...edits } } });
const canvasText = (edit: unknown) => JSON.stringify({ format: 'photoframe-recipe', version: 1, edit });
const nativeText = (overrides: Partial<NativeSettings>) => JSON.stringify({ ...initialNativeSettings(), ...overrides });
const exposure = (value: number) => createBatchPatch('canvas', canvasText({ exposure: value }), ['exposure']);
const pass = () => {};

test('batch place-only changes use the preview result, preserve unselected photos and undo as one edit', () => {
  for (const roll of [false, true]) {
    const src = canvas('source', { caption: 'TOKYO' });
    const a = canvas('a', { caption: '서울' }), b = native('b'), other = canvas('other');
    const ids = ['a', 'b'];
    const ready = applyFrameBatch([src, a, b, other], src.id, ids, pass, roll);
    const preview = previewFrameBatch(src, ready.slice(1, 3), roll, true);
    const all = applyFrameBatch(ready, src.id, ids, pass, roll, true);
    assert.deepEqual(all.slice(1, 3).map(p => p.edit), preview.map(p => p.edit));
    assert.deepEqual(all.map(p => p.edit.caption), ['TOKYO', 'TOKYO', 'TOKYO', '사진']);
    assert.equal(all[3], other);
    assert.equal(applyFrameBatch(all, src.id, ids, pass, roll, true), all);
    const undo = travelPhotoHistory(all, 'b', 'undo', pass);
    assert.deepEqual(undo.map(p => p.edit), ready.map(p => p.edit));
    assert.deepEqual(travelPhotoHistory(undo, 'a', 'redo', pass).map(p => p.edit), all.map(p => p.edit));
    const empty = canvas('source', { caption: ' ' });
    assert.equal(previewFrameBatch(empty, [all[1]], roll, true)[0].edit.caption, 'TOKYO');
  }
});

test('magazine without a revision keeps existing EXIF and film hidden until selected', () => {
  const photo = canvas('cover', { frame: 'magazine', filmName: '필름', captureFields: ['camera', 'settings'],
    frameDesign: { author: '작가' } });
  assert.equal(designNames.magazine, '잡지 표지');
  assert.equal(usesSolverLayout(photo.edit), true);
  assert.equal(usesSolverLayout({ ...photo.edit, frame: 'white' }), false);
  assert.equal(designOptions(photo.edit).logo, 'none');
  const hidden = frameContent(photo.edit, photo.metadata);
  assert.deepEqual([hidden.caption, hidden.author, hidden.camera, hidden.film], ['사진', '작가', '', '']);
  const selected = frameContent({ ...photo.edit, frameDesign: { ...photo.edit.frameDesign, fields: ['camera', 'film'] } }, photo.metadata);
  assert.deepEqual([selected.camera, selected.film], ['카메라', '필름']);
  assert.deepEqual(frameSelectionPatch(photo.edit, 'white').frameDesign?.fields,
    ['camera', 'iso', 'focalLength', 'aperture', 'shutter', 'film']);
});

test('Studio batch and roll preserve each target’s inactive frame settings through undo and redo', () => {
  const first = canvas('first', { caption: '첫 지명', frameMargins: { top: 2, right: 3, bottom: 12, left: 4 },
    frameDesign: { palette: 'strip', basicBackground: 'ivory',
    studio: { white: { paletteCount: 7 }, gallery: { paperColor: '#eeeeee' } },
    metadataOverrides: { iso: 400, camera: '첫 카메라' } } });
  const second = native('second');
  second.edit.caption = '둘째 지명';
  second.edit.frameDesign = { palette: 'chips', studio: { white: { paletteCount: 3 }, gallery: { shadow: true } },
    metadataOverrides: { iso: 100, camera: '둘째 카메라' } };
  const example = canvas('example', { frame: 'gallery', caption: '기준 지명', frameDesign: {
    background: 'black', studio: { gallery: { paperColor: '#123456', shadow: false }, white: { paletteCount: 5 } },
    metadataOverrides: { camera: '공통 카메라', iso: 800 } } });
  const photos = [example, first, second], targets = [first, second], ids = targets.map(p => p.id);
  for (const roll of [false, true]) {
    const preview = previewFrameBatch(example, targets, roll);
    const applied = applyFrameBatch(photos, example.id, ids, pass, roll);
    assert.deepEqual(applied.slice(1).map(p => p.edit), preview.map(p => p.edit));
    for (const [index, { edit }] of applied.slice(1).entries()) {
      const before = targets[index].edit;
      assert.equal(edit.caption, before.caption);
      assert.equal(edit.frameMargins, undefined);
      assert.equal(edit.frameDesign?.metadataOverrides?.iso, before.frameDesign?.metadataOverrides?.iso);
      assert.equal(edit.frameDesign?.metadataOverrides?.camera, roll ? '공통 카메라' : before.frameDesign?.metadataOverrides?.camera);
      assert.deepEqual(edit.frameDesign?.studio, {
        white: before.frameDesign?.studio?.white, gallery: example.edit.frameDesign?.studio?.gallery,
      });
      const restored = { ...edit, ...frameSelectionPatch(edit, 'white') };
      assert.equal(restored.frameDesign?.palette, before.frameDesign?.palette);
      assert.equal(restored.frameDesign?.basicBackground, before.frameDesign?.basicBackground);
      assert.deepEqual(restored.frameMargins, before.frameMargins);
    }
    const undone = travelPhotoHistory(applied, first.id, 'undo', pass);
    assert.deepEqual(undone.map(p => p.edit), photos.map(p => p.edit));
    const redone = travelPhotoHistory(undone, second.id, 'redo', pass);
    assert.deepEqual(redone.map(p => p.edit), applied.map(p => p.edit));
  }
});

test('magazine batch copies only cover placements and keeps capture values and opt-in display through undo and redo', () => {
  const point = { x: 1, y: 0 }, parked = { x: .3, y: .4 };
  const cover = canvas('cover', { frame: 'magazine', frameDesign: { regionPositions: { magazine: { caption: point } } } });
  const target = canvas('target', { filmName: '이 사진의 필름', captureFields: ['camera'], frameDesign: {
    slotPositions: { camera: { ...parked, keepRowSize: true } },
    regionPositions: { white: { logo: parked }, magazine: { author: parked } },
    metadataOverrides: { camera: '이 사진의 카메라' },
  } });
  const explicit = native('explicit');
  explicit.edit.frame = 'magazine';
  explicit.edit.frameDesign = { fields: ['film'], logo: 'nikon' };
  const photos = [cover, target, explicit], ids = [target.id, explicit.id];
  const preview = previewFrameBatch(cover, [target, explicit]);
  const applied = applyFrameBatch(photos, cover.id, ids, pass);
  assert.deepEqual(applied.slice(1).map(photo => photo.edit), preview.map(photo => photo.edit));
  assert.deepEqual(applied[1].edit.frameDesign?.regionPositions, { white: { logo: parked }, magazine: { caption: point } });
  assert.deepEqual(applied[1].edit.frameDesign?.slotPositions, target.edit.frameDesign?.slotPositions);
  assert.deepEqual(applied[1].edit.frameDesign?.fields, []);
  assert.equal(applied[1].edit.frameDesign?.logo, 'none');
  assert.equal(applied[1].edit.filmName, target.edit.filmName);
  assert.deepEqual(applied[1].edit.frameDesign?.metadataOverrides, target.edit.frameDesign?.metadataOverrides);
  assert.deepEqual(applied[2].edit.frameDesign?.fields, ['film']);
  assert.equal(applied[2].edit.frameDesign?.logo, 'nikon');
  const undone = travelPhotoHistory(applied, target.id, 'undo', pass);
  assert.deepEqual(undone.map(photo => photo.edit), photos.map(photo => photo.edit));
  assert.deepEqual(travelPhotoHistory(undone, explicit.id, 'redo', pass).map(photo => photo.edit), applied.map(photo => photo.edit));
  assert.deepEqual(applyCaptureBatch(applied, [target.id], { camera: '새 카메라', filmName: '새 필름' }, false, pass)[1].edit.frameDesign?.fields, []);
  assert.deepEqual(applyCaptureBatch(applied, [target.id], { camera: '새 카메라', filmName: '새 필름' }, true, pass)[1].edit.frameDesign?.fields, ['camera', 'film']);
});

test('frame batch round trips both active style maps across engines and keeps each photo’s parked layout and content', () => {
  const source = canvas('source', { frame: 'split-signature', caption: '기준 문구', filmName: '기준 필름', captureFields: ['camera'],
    frameDesign: { layoutRevision: 1, slotStyles: { filmCode: { size: 120, weight: 700 } },
      footerLayout: { styles: { author: { weight: 700 } } }, fields: ['camera'],
      filmCode: { stock_code: 'source', frame_number: '009', user_override_visible: true } } });
  const targets = [canvas('canvas'), native('native')];
  targets.forEach((photo, i) => {
    photo.edit.caption = '사진 문구 ' + i;
    photo.edit.filmName = '사진 필름 ' + i;
    photo.edit.captureFields = ['lens'];
    photo.edit.frameDesign = { footerLayout: { styles: { lens: { weight: i ? 400 : 700 } } },
      fields: ['lens'], metadataOverrides: { lens: '50mm' }, author: '작가 ' + i,
      filmCode: { stock_code: 'target', frame_number: '00' + i, user_override_visible: i ? null : false } };
  });
  const ids = targets.map(p => p.id);
  const applied = applyFrameBatch([source, ...targets], source.id, ids, pass);
  const legacy = canvas('legacy', { frame: 'split-signature',
    frameDesign: { slotStyles: { filmCode: { weight: 400 } }, footerLayout: { styles: { caption: { weight: 400 } } } } });
  const reverted = applyFrameBatch([legacy, ...applied.slice(1)], legacy.id, ids, pass);
  for (const [i, target] of targets.entries()) {
    const solved = applied[i + 1].edit.frameDesign!, footer = reverted[i + 1].edit.frameDesign!;
    assert.deepEqual(solved.slotStyles, source.edit.frameDesign?.slotStyles);
    assert.notEqual(solved.slotStyles?.filmCode, source.edit.frameDesign?.slotStyles?.filmCode);
    assert.equal(solved.layoutRevision, 1);
    assert.equal(solved.footerLayout, target.edit.frameDesign?.footerLayout);
    assert.equal(footer.layoutRevision, undefined);
    assert.deepEqual(footer.footerLayout, legacy.edit.frameDesign?.footerLayout);
    assert.notEqual(footer.footerLayout?.styles?.caption, legacy.edit.frameDesign?.footerLayout?.styles?.caption);
    assert.equal(footer.slotStyles, solved.slotStyles);
    for (const photo of [applied[i + 1], reverted[i + 1]]) {
      assert.equal(photo.edit.caption, target.edit.caption);
      assert.equal(photo.edit.filmName, target.edit.filmName);
      assert.equal(photo.metadata, target.metadata);
      for (const key of ['filmCode', 'metadataOverrides', 'fields', 'author'] as const) {
        assert.deepEqual(photo.edit.frameDesign?.[key], target.edit.frameDesign?.[key]);
      }
      assert.deepEqual(photo.edit.captureFields, target.edit.captureFields);
    }
  }
  assert.deepEqual(previewFrameBatch(source, targets).map(p => p.edit), applied.slice(1).map(p => p.edit));
  assert.deepEqual(previewFrameBatch(legacy, applied.slice(1)).map(p => p.edit), reverted.slice(1).map(p => p.edit));
  assert.equal(applyFrameBatch(reverted, legacy.id, ids, unexpected), reverted);
  const undone = travelPhotoHistory(reverted, ids[0], 'undo', pass);
  assert.deepEqual(undone.slice(1).map(p => p.edit), applied.slice(1).map(p => p.edit));
  assert.deepEqual(travelPhotoHistory(undone, ids[1], 'redo', pass).map(p => p.edit), reverted.map(p => p.edit));
});
const unexpected = () => assert.fail('preflight should not run');

test('frame batch copies and clears only the logo reserve marker at unchanged coordinates', () => {
  const old = { x: 0, y: 1 }, marked = { ...old, keepReserve: true as const };
  const source = canvas('marked', { frameDesign: { decorationPositions: { logo: marked } } });
  const legacy = canvas('legacy', { frameDesign: { decorationPositions: { logo: old } } });
  const targets = [canvas('canvas'), native('native')];
  for (const target of targets) target.edit.frameDesign = { decorationPositions: { logo: { ...old } } };
  const ids = targets.map(target => target.id);
  const applied = applyFrameBatch([source, ...targets], source.id, ids, pass);
  const logos = applied.slice(1).map(p => p.edit.frameDesign?.decorationPositions?.logo);
  assert.deepEqual(logos, [marked, marked]);
  assert.notEqual(logos[0], logos[1]);
  assert.notEqual(logos[0], marked);
  assert.equal(applyFrameBatch(applied, source.id, ids, unexpected), applied);
  const reset = applyFrameBatch([legacy, ...applied.slice(1)], legacy.id, ids, pass);
  assert.deepEqual(reset.slice(1).map(p => p.edit.frameDesign?.decorationPositions?.logo), [old, old]);
  assert.deepEqual(targets.map(p => p.edit.frameDesign?.decorationPositions?.logo), [old, old]);
});

test('batch preview, apply and undo transfer only active groups and positions across engines', () => {
  const point = { x: 1, y: 0 };
  const targets = [canvas('canvas'), native('native')];
  const ids = targets.map(p => p.id);
  for (const target of targets) target.edit.frameDesign = {
    moveGroups: { white: ['camera', 'film'], gallery: [target.engine === 'lightcraft' ? 'logo' : 'caption'] },
    decorationPositions: { camera: { x: 0, y: 1 } },
  };
  const original = structuredClone(targets);
  const legacy = canvas('legacy');
  for (const members of [[], ['author'], ['film', 'camera']] as const) {
    const source = canvas('source', { frameDesign: { moveGroups: { white: [...members], instant: ['settings'] },
      decorationPositions: { author: point, camera: point, film: point }, slotPositions: { filmName: { ...point, keepRowSize: true } } } });
    const applied = applyFrameBatch([source, ...targets], source.id, ids, pass);
    const edited = applied.slice(1);
    assert.deepEqual(previewFrameBatch(source, targets).map(p => p.edit), edited.map(p => p.edit));
    for (const [i, p] of edited.entries()) {
      const design = p.edit.frameDesign!;
      assert.deepEqual(design.moveGroups, { ...targets[i].edit.frameDesign!.moveGroups, white: members });
      assert.deepEqual(design.decorationPositions, source.edit.frameDesign!.decorationPositions);
      assert.deepEqual(design.slotPositions, source.edit.frameDesign!.slotPositions);
    }
    assert.notEqual(edited[0].edit.frameDesign!.moveGroups!.white, edited[1].edit.frameDesign!.moveGroups!.white);
    assert.equal(applyFrameBatch(applied, source.id, ids, unexpected), applied);
    const reset = applyFrameBatch([legacy, ...edited], legacy.id, ids, pass);
    for (const [i, p] of reset.slice(1).entries()) {
      assert.deepEqual(p.edit.frameDesign?.moveGroups, { gallery: targets[i].edit.frameDesign?.moveGroups?.gallery });
      assert.equal(p.edit.frameDesign?.decorationPositions, undefined);
      assert.equal(p.edit.frameDesign?.slotPositions, undefined);
    }
    assert.deepEqual(travelPhotoHistory(reset, ids[0], 'undo', pass).slice(1).map(p => p.edit), edited.map(p => p.edit));
    assert.deepEqual(targets, original);
  }
});

const local = (photos: Photo[], id: string, exposure: number, group?: string): Photo[] => photos.map(photo => {
  if (photo.id !== id || photo.engine === 'lightcraft') return photo;
  const edit = { ...photo.edit, exposure };
  return { ...photo, edit, history: recordEdit(photo.history ?? emptyHistory(), photo.edit, edit, group) };
});

test('frame batch applies styles across engines and undoes together without copying capture values or composition', () => {
  const base = canvas('source', { frame: 'split-signature', caption: '기준 문구', captionFont: 'mono',
    frameDesign: { background: 'black', logo: 'canon', fields: ['camera'], positionX: 0.1 } });
  const first = canvas('first', { caption: '사진별 문구', filmName: 'Portra', captureFields: ['date'], geometry: { rotation: 90 },
    frameDesign: { author: '작가', logo: 'none', positionX: .8, fields: ['film'], metadataOverrides: { lens: '50mm' } } });
  const second = native('second');
  const untouched = canvas('other');
  const photos = [base, first, second, untouched];
  const ids = ['first', 'second'];
  const result = applyFrameBatch(photos, base.id, ids, pending => assert.equal(pending[1].edit.frame, 'split-signature'));
  assert.equal(result[0], base);
  assert.equal(result[3], untouched);
  const canvasResult = result[1] as typeof first;
  assert.equal(canvasResult.edit.caption, first.edit.caption);
  assert.equal(canvasResult.edit.filmName, first.edit.filmName);
  assert.equal(canvasResult.edit.geometry, first.edit.geometry);
  assert.equal(canvasResult.metadata, first.metadata);
  assert.deepEqual(canvasResult.edit.captureFields, ['date']);
  assert.equal(canvasResult.edit.frameDesign?.background, 'black');
  assert.equal(canvasResult.edit.frameDesign?.author, '작가');
  assert.equal(canvasResult.edit.frameDesign?.logo, 'none');
  assert.equal(canvasResult.edit.frameDesign?.positionX, .8);
  assert.deepEqual(canvasResult.edit.frameDesign?.fields, ['film']);
  assert.deepEqual(canvasResult.edit.frameDesign?.metadataOverrides, { lens: '50mm' });
  assert.equal((result[2] as typeof second).edit.native, second.edit.native);
  assert.equal(result[2].edit.frameDesign?.logo, 'auto');
  assert.equal(applyFrameBatch(result, base.id, ids, unexpected), result);
  const undone = travelPhotoHistory(result, 'first', 'undo', pass);
  assert.deepEqual(undone.map(item => item.edit), photos.map(item => item.edit));
  assert.deepEqual(travelPhotoHistory(undone, 'second', 'redo', pass).map(item => item.edit), result.map(item => item.edit));
  assert.throws(() => applyFrameBatch(photos, base.id, ['source', 'first'], unexpected), /다른 사진/);
  assert.throws(() => applyFrameBatch(photos, base.id, ids, () => { throw new Error('저장 한도'); }), /저장 한도/);
});

test('frame batch preview uses the applied edit without changing the selected photos or their undo history', () => {
  const style = canvas('source', { frame: 'split-signature', captionFont: 'windows:Malgun Gothic',
    frameDesign: { fit: 'cover', positionX: .2, fields: ['camera'] } });
  const landscape = canvas('landscape', { caption: '한글 English', captureFields: ['date'], filmName: 'FP4 Plus',
    frameDesign: { positionX: .8 }, frameOutput: { mode: 'ratio', width: 3, height: 2 } });
  const portrait = { ...native('portrait'), height: 48, metadata: undefined };
  const targets = [landscape, portrait];
  const before = structuredClone(targets);

  const proposed = previewFrameBatch(style, targets);
  assert.deepEqual(targets, before);
  assert.equal(proposed[0].history, landscape.history);
  assert.equal(proposed[1].history, portrait.history);
  assert.equal(proposed[0].edit.caption, '한글 English');
  assert.equal(proposed[0].edit.captionFont, 'windows:Malgun Gothic');
  assert.equal(proposed[0].edit.frameDesign?.fit, 'cover');
  assert.equal(proposed[0].edit.frameDesign?.positionX, .8);
  assert.equal(proposed[0].edit.frameOutput, landscape.edit.frameOutput);
  assert.equal(proposed[1].metadata, undefined);
  const applied = applyFrameBatch([style, ...targets], style.id, targets.map(photo => photo.id), pass);
  assert.deepEqual(proposed.map(photo => photo.edit), applied.slice(1).map(photo => photo.edit));
  assert.ok(applied.slice(1).every(photo => photo.history?.past.length === 1));
});

test('instant frame roll transfers footer height while retaining photo-specific logos, captions and capture data', () => {
  const first = canvas('first', { frame: 'instant', caption: '사진 문구', filmName: 'Portra', captureFields: ['date'],
    frameDesign: { instantLogo: 'sony', instantFooterHeight: 20, logo: 'none', author: '작가', metadataOverrides: { iso: 100 } } });
  const second = native('second');
  second.edit.frameDesign = { instantLogo: 'auto', logo: 'canon', cameraLabel: '카메라', metadataOverrides: { lens: '50mm' } };
  const third = canvas('third', { frame: 'instant', captionFont: 'mono', frameDesign: { roundedCorners: true, logo: 'nikon' } });
  const targets = [first, second, third], ids = targets.map(photo => photo.id);
  for (const frameDesign of [{ instantLogo: 'nikon', roundedCorners: true, instantFooterHeight: 0 }, { roundedCorners: true }] as const) {
    const base = canvas('source', { frame: 'instant', captionFont: 'mono', frameDesign });
    const photos = [base, ...targets];
    const preview = previewFrameBatch(base, targets);
    const applied = applyFrameBatch(photos, base.id, ids, pass);
    assert.deepEqual(preview.map(photo => photo.edit), applied.slice(1).map(photo => photo.edit));
    for (const [index, photo] of applied.slice(1).entries()) {
      const target = targets[index];
      const { instantFooterHeight: _previousHeight, ...targetDesign } = target.edit.frameDesign!;
      const height = 'instantFooterHeight' in frameDesign ? { instantFooterHeight: frameDesign.instantFooterHeight } : {};
      const { frameMemory, ...activeDesign } = photo.edit.frameDesign!;
      assert.deepEqual(activeDesign, { ...targetDesign, roundedCorners: true, ...height });
      assert.deepEqual(frameMemory, index === 1 ? { white: { design: { logo: 'canon' } } } : undefined);
      assert.equal(photo.edit.caption, target.edit.caption);
      assert.equal(photo.edit.filmName, target.edit.filmName);
      assert.deepEqual(photo.edit.captureFields ?? [], target.edit.captureFields ?? []);
    }
    if (!('instantFooterHeight' in frameDesign)) assert.equal(applied[3], third);
    assert.equal(applyFrameBatch(applied, base.id, ids, unexpected), applied);
  }
});

test('frame roll merges only the new active height across engines and keeps each photo’s content', () => {
  const first = canvas('first', { frame: 'instant', caption: '사진별 문구', filmName: 'Portra', captureFields: ['date'],
    frameDesign: { whiteLogo: 'sony', instantFooterHeight: 21, footerHeights: { instant: 10, white: 90 },
      author: '작가', metadataOverrides: { iso: 100 } } });
  const second = native('second');
  second.metadata = { status: 'present', camera: '두 번째 카메라', lens: '35mm' };
  second.edit.frameDesign = { whiteLogo: 'canon', footerHeights: { gallery: 50 },
    cameraLabel: '직접 입력한 카메라', metadataOverrides: { lens: '85mm' } };
  const targets = [first, second], ids = targets.map(photo => photo.id);
  const manual = canvas('manual', { frameDesign: { footerHeights: { white: 0, instant: 80 },
    author: '기준 작가', metadataOverrides: { lens: '100mm' } } });
  const automatic = canvas('auto', { frameDesign: { footerHeights: { instant: 65 } } });
  const apply = (base: Photo, photos: Photo[]) => applyFrameBatch([base, ...photos], base.id, ids, pass);
  const applied = apply(manual, targets);
  assert.deepEqual(previewFrameBatch(manual, targets).map(photo => photo.edit), applied.slice(1).map(photo => photo.edit));
  assert.deepEqual(applied.slice(1).map(photo => photo.edit.frameDesign?.footerHeights),
    [{ instant: 10, white: 0 }, { gallery: 50, white: 0 }]);
  assert.equal(applyFrameBatch(applied, manual.id, ids, unexpected), applied);
  const cleared = apply(automatic, applied.slice(1));
  assert.deepEqual(cleared.slice(1).map(photo => photo.edit.frameDesign?.footerHeights),
    [{ instant: 10 }, { gallery: 50 }]);
  assert.equal(applyFrameBatch(cleared, automatic.id, ids, unexpected), cleared);
  for (const result of [applied, cleared]) {
    for (const [index, edited] of result.slice(1).entries()) {
      const target = targets[index];
      assert.equal(edited.edit.caption, target.edit.caption);
      assert.equal(edited.edit.filmName, target.edit.filmName);
      assert.deepEqual(edited.edit.captureFields ?? [], target.edit.captureFields ?? []);
      assert.equal(edited.metadata, target.metadata);
      const { footerHeights, frameMemory, ...otherDesign } = edited.edit.frameDesign!;
      const { footerHeights: previousHeights, ...previousDesign } = target.edit.frameDesign!;
      assert.deepEqual(otherDesign, previousDesign);
      assert.deepEqual(frameMemory, index === 0 ? { instant: { captureFields: ['date'] } } : undefined);
      assert.notEqual(footerHeights, previousHeights);
    }
  }
  const undone = travelPhotoHistory(cleared, first.id, 'undo', pass);
  assert.deepEqual(undone.slice(1).map(photo => photo.edit), applied.slice(1).map(photo => photo.edit));
  assert.deepEqual(travelPhotoHistory(undone, second.id, 'redo', pass).map(photo => photo.edit), cleared.map(photo => photo.edit));
});

test('frame batch copies decoration positions and basic size while preserving each target logo', () => {
  const first = canvas('first', { frameDesign: { whiteLogo: 'sony', instantLogo: 'auto', logo: 'none',
    decorationPositions: { logo: { x: .2, y: .8 } }, basicLogoSizePercent: 55 } });
  const second = native('second');
  second.edit.frame = 'gallery';
  second.edit.frameDesign = { whiteLogo: 'auto', instantLogo: 'canon', logo: 'nikon', footerLayout: { base: 'template' } };
  const third = canvas('third', { frameDesign: { logo: 'canon' } });
  const targets = [first, second, third], ids = targets.map(photo => photo.id);
  const decorationPositions = { caption: { x: 0, y: .7 }, logo: { x: .8, y: 1 } };
  const layout = { decorationPositions, basicLogoSizePercent: 135 };
  for (const frame of ['white', 'instant'] as const) {
    for (const hasLogo of [true, false]) {
      const logos = hasLogo ? { whiteLogo: 'nikon', instantLogo: 'sony' } as const : {};
      const base = canvas('source', { frame, frameDesign: { ...layout, ...logos } });
      const preview = previewFrameBatch(base, targets);
      const result = applyFrameBatch([base, ...targets], base.id, ids, pass);
      const applied = result.slice(1);
      assert.deepEqual(preview.map(photo => photo.edit), applied.map(photo => photo.edit));
      for (const [index, photo] of applied.entries()) {
        const expected = { ...targets[index].edit.frameDesign, ...layout };
        const { frameMemory, ...activeDesign } = photo.edit.frameDesign!;
        assert.deepEqual(activeDesign, expected);
        const sourceEdit = targets[index].edit;
        if (sourceEdit.frame !== frame && sourceEdit.frame !== 'none') {
          const restored = { ...photo.edit, ...frameSelectionPatch(photo.edit, sourceEdit.frame) };
          assert.deepEqual(restored.frameDesign?.logo, sourceEdit.frameDesign?.logo);
          assert.deepEqual(restored.frameDesign?.decorationPositions, sourceEdit.frameDesign?.decorationPositions);
          assert.ok(frameMemory?.[sourceEdit.frame]);
        }
        assert.notEqual(photo.edit.frameDesign?.decorationPositions?.logo, decorationPositions.logo);
      }
      assert.notEqual(applied[0].edit.frameDesign?.decorationPositions, applied[1].edit.frameDesign?.decorationPositions);
      assert.equal(applyFrameBatch(result, base.id, ids, unexpected), result);
    }
  }
});

test('film look batch copies the applied look and strength across engines and travels as one transaction', () => {
  const look = { id: gold200, strength: 37 } as const;
  const base = canvas('source', { filmLook: look, caption: '기준 문구' });
  const preview = replaceFilmLook(base.edit, { id: portra400, strength: 80 });
  const first = canvas('landscape', { filmLook: { id: gold200, strength: 100 }, caption: '여행', filmName: 'FP4 Plus',
    frame: 'split-signature', frameDesign: { fields: ['film'], positionX: .8 }, exposure: .5, geometry: { rotation: 90 } });
  const secondBase = native('portrait', { controls: { 'light.exposure': -.5 } });
  const bundled = filmCatalog[0];
  const second = { ...secondBase, height: 48, edit: { ...secondBase.edit,
    cubeLook: { name: bundled.filename, sha256: bundled.sha256, strength: 60 } } };
  const equal = canvas('equal', { filmLook: { ...look } });
  const other = canvas('other');
  const photos = [base, first, second, equal, other];
  const targets = [second.id, first.id, equal.id];
  const snapshot = structuredClone(photos);
  let calls = 0;
  const result = applyFilmLookBatch(photos, base.id, targets, proposed => {
    calls++;
    assert.deepEqual(proposed[1].edit, { ...first.edit, filmLook: look });
    assert.deepEqual(proposed[2].edit, { ...secondBase.edit, filmLook: look });
  });
  assert.equal(calls, 1);
  assert.equal(result[0], base);
  assert.equal(result[3], equal);
  assert.equal(result[4], other);
  assert.equal(result[1].edit.frameDesign, first.edit.frameDesign);
  assert.equal(result[1].original, first.original);
  assert.equal(result[1].metadata, first.metadata);
  assert.equal(result[2].original, second.original);
  assert.equal(result[2].metadata, second.metadata);
  assert.notEqual(result[1].edit.filmLook, look);
  assert.notEqual(result[1].edit.filmLook, result[2].edit.filmLook);
  assert.notDeepEqual(result[1].edit.filmLook, preview.filmLook);
  const batch = historyBatchHead(result[1].history, 'undo');
  assert.deepEqual(batch?.members, [first.id, second.id]);
  assert.equal(historyBatchHead(result[2].history, 'undo'), batch);
  assert.equal(applyFilmLookBatch(result, base.id, targets, unexpected), result);
  const undone = travelPhotoHistory(result, first.id, 'undo', pass);
  assert.deepEqual(undone.map(photo => photo.edit), photos.map(photo => photo.edit));
  const redone = travelPhotoHistory(undone, second.id, 'redo', pass);
  assert.deepEqual(redone.map(photo => photo.edit), result.map(photo => photo.edit));
  assert.throws(() => applyFilmLookBatch(photos, base.id, targets, proposed => {
    assert.deepEqual(proposed.map(photo => photo.edit), result.map(photo => photo.edit));
    throw new Error('저장 한도');
  }), /저장 한도/);
  assert.deepEqual(photos, snapshot);
});

test('linked external cube replaces a builtin or renamed cube on LightCraft and rejects a mixed selection atomically', () => {
  const name = 'Warm Print.cube';
  const cube = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 .95 0\n1 .95 0\n0 0 .9\n1 0 .9\n0 .95 .9\n1 .95 .9\n';
  const sha256 = createHash('sha256').update(cube).digest('hex');
  const look = { name, sha256, strength: 62 };
  registerPortableLuts([{ sha256, file: new File([cube], name) }]);
  const base = native('source'), first = native('first'), second = native('second');
  const photos = [
    { ...base, edit: { ...base.edit, cubeLook: look } },
    { ...first, edit: { ...first.edit, filmLook: { id: portra400, strength: 70 } } },
    { ...second, edit: { ...second.edit, cubeLook: { ...look, name: 'old-name.cube' } } },
    canvas('canvas'),
  ];
  const snapshot = structuredClone(photos);
  const ids = [first.id, second.id];
  assert.throws(() => applyFilmLookBatch(photos, base.id, [...ids, 'canvas'], unexpected), /LightCraft/);
  assert.deepEqual(photos, snapshot);
  const result = applyFilmLookBatch(photos, base.id, ids, pass);
  assert.deepEqual(result[1].edit, { ...first.edit, cubeLook: look });
  assert.deepEqual(result[2].edit, { ...second.edit, cubeLook: look });
  assert.equal(applyFilmLookBatch(result, base.id, ids, unexpected), result);
  assert.equal(result[3], photos[3]);
});

test('film look batch checks the source, selected photos, and LUT connection before preflight', () => {
  const noLook = canvas('none');
  const base = canvas('source', { filmLook: { id: gold200, strength: 0 } });
  const offline = native('offline');
  const first = native('first');
  const photos = [noLook, base, first, { ...offline, edit: { ...offline.edit,
    cubeLook: { name: 'Offline.cube', sha256: 'f'.repeat(64), strength: 50 } } }];
  const snapshot = structuredClone(photos);
  assert.throws(() => applyFilmLookBatch(photos, 'missing', [first.id], unexpected), /기준 사진이 작업에서 사라졌습니다/);
  assert.throws(() => applyFilmLookBatch(photos, noLook.id, [first.id], unexpected), /적용된 룩이 없습니다/);
  assert.throws(() => applyFilmLookBatch(photos, offline.id, [first.id], unexpected), /LUT를 다시 연결/);
  assert.throws(() => applyFilmLookBatch(photos, base.id, [base.id, first.id], unexpected), /다른 사진/);
  assert.throws(() => applyFilmLookBatch(photos, base.id, [first.id, 'missing'], unexpected), /선택한 사진이 작업에서 사라졌습니다/);
  assert.deepEqual(photos, snapshot);
  assert.deepEqual(applyFilmLookBatch(photos, base.id, [first.id], pass)[2].edit.filmLook, base.edit.filmLook);
});

test('a bundled catalog cube can be copied to LightCraft without registering an external file', () => {
  const bundled = filmCatalog[0];
  const look = { name: bundled.filename, sha256: bundled.sha256, strength: 23 };
  const base = native('source'), target = native('target');
  const photos = [{ ...base, edit: { ...base.edit, cubeLook: look } }, target];
  const result = applyFilmLookBatch(photos, base.id, [target.id], pass);
  assert.deepEqual(result[1].edit, { ...target.edit, cubeLook: look });
});

test('Canvas offers only provided leaves and merges only selected values', () => {
  const text = canvasText({ exposure: 1, whiteBalance: { warmth: 12 }, hsl: { red: { hue: 11 } },
    blackWhite: { enabled: true, red: 8 }, grading: { shadows: { saturation: 13 }, balance: 4 },
    details: { clarity: 18 }, effects: { grain: 2 }, curves: { rgb: [0, 25, 55, 75, 100] } });
  const engine: BatchEngine = 'canvas';
  const fields = batchRecipeFields(engine, text);
  assert.deepEqual(fields.map(x => x.field), ['exposure', 'whiteBalance.warmth', 'hsl.red.hue', 'blackWhite.enabled',
    'blackWhite.red', 'grading.shadows.saturation', 'grading.balance', 'details.clarity', 'effects.grain', 'curves.rgb']);
  assert.ok(fields.every(field => field.label.length > 0));
  const patch: BatchPatch = createBatchPatch(engine, text, ['whiteBalance.warmth', 'hsl.red.hue', 'blackWhite.red',
    'grading.shadows.saturation', 'details.clarity', 'curves.rgb']);
  const a = canvas('a', { whiteBalance: { warmth: 2, tint: -7 }, hsl: { red: { hue: 0, saturation: 22, lightness: 19 } },
    blackWhite: { enabled: false, red: 5, green: 7, blue: -9 }, grading: { shadows: { hue: 210, saturation: 3 }, balance: 10 },
    details: { sharpen: 7 }, curves: { blue: [0, 22, 47, 73, 100] }, geometry: { rotation: 90, flipX: true },
    frameMargins: { top: 2, bottom: 8, left: 4, right: 3 }, masks: [] });
  const b = canvas('b'), untouched = native('n');
  const next = applyBatchPatch([a, b, untouched], ['b', 'a'], patch, pass);
  assert.deepEqual(next[0].edit, { ...a.edit, whiteBalance: { warmth: 12, tint: -7 },
    hsl: { red: { hue: 11, saturation: 22, lightness: 19 } }, blackWhite: { enabled: false, red: 8, green: 7, blue: -9 },
    grading: { shadows: { hue: 210, saturation: 13 }, balance: 10 }, details: { sharpen: 7, clarity: 18 },
    curves: { ...a.edit.curves, rgb: [0, 25, 55, 75, 100] } });
  assert.deepEqual(next[1].edit, { ...b.edit, whiteBalance: { warmth: 12, tint: 0 }, hsl: { red: { hue: 11, saturation: 0, lightness: 0 } },
    blackWhite: { enabled: false, red: 8, green: 0, blue: 0 }, grading: { shadows: { hue: 0, saturation: 13 } },
    details: { clarity: 18 }, curves: { rgb: [0, 25, 55, 75, 100] } });
  assert.equal(next[0].src, a.src);
  assert.equal(next[0].original, a.original);
  assert.equal(next[0].metadata, a.metadata);
  assert.equal(next[2], untouched);
  assert.notEqual((next[0].edit as Edit).curves!.rgb, (next[1].edit as Edit).curves!.rgb);
});

test('LightCraft uses full IDs, keeps unrelated settings, and upgrades only to the selected version', () => {
  const a = native('a'), b = native('b', { version: 5, controls: { 'light.contrast': 13, 'light.exposure': -2 },
    composition: { rotation: 90, flipX: true, flipY: false, crop: { x0: 0, y0: 0, x1: 1, y1: 1 }, perspective: { horizontal: 0, vertical: 0 } },
    masks: [], curves: { red: [{ x: 0, y: .1 }, { x: 1, y: 1 }] }, treatment: 'bw', grainSeed: 10 });
  const points = [{ x: 0, y: .2 }, { x: 1, y: 1 }];
  const text = nativeText({ version: 5, controls: { 'light.exposure': 1, 'mixer.red.hue': 8, 'grain.amount': 3 },
    curves: { master: points, red: [] }, treatment: 'color', grainSeed: 123 });
  assert.deepEqual(new Set(batchRecipeFields('lightcraft', text).map(x => x.field)),
    new Set(['controls.light.exposure', 'controls.mixer.red.hue', 'controls.grain.amount', 'curves.master', 'curves.red', 'treatment', 'grainSeed']));
  const patch = createBatchPatch('lightcraft', text, ['controls.mixer.red.hue', 'controls.grain.amount', 'curves.master', 'grainSeed']);
  const [nextA, nextB] = applyBatchPatch([a, b], ['a', 'b'], patch, pass) as [typeof a, typeof b];
  const expected = { 'mixer.red.hue': 8, 'grain.amount': 3 };
  assert.deepEqual(nextA.edit.native, { ...a.edit.native, version: 2, controls: expected, curves: { master: points }, grainSeed: 123 });
  assert.deepEqual(nextB.edit.native, { ...b.edit.native, controls: { ...b.edit.native.controls, ...expected },
    curves: { ...b.edit.native.curves, master: points }, grainSeed: 123 });
  assert.equal(nextB.edit.native.composition, b.edit.native.composition);
  assert.equal(nextB.edit.native.masks, b.edit.native.masks);
  assert.equal(nextB.original, b.original);
  const pure = JSON.stringify(nativeColorRecipe(b.edit.native));
  assert.ok(batchRecipeFields('lightcraft', pure).every(field => !/composition|masks/.test(field.field)));
});

test('recipe validation rejects unknown, duplicate, prototype and nonfinite input', () => {
  const canvasRaw = (edit: string) => `{"format":"photoframe-recipe","version":1,"edit":${edit}}`;
  for (const text of [
    canvasText({ geometry: {} }), canvasText({ exposure: NaN }), canvasRaw('{"exposure":1e999}'),
    canvasRaw('{"curves":{"red":[0,25,NaN,75,100]}}'), canvasRaw('{"exposure":4}'),
    canvasRaw(String.raw`{"hsl":{"red":{"hue":1,"h\u0075e":2}}}`),
    canvasRaw('{"whiteBalance":{"__proto__":0}}'), canvasRaw('{"hsl":{"constructor":{}}}'),
    canvasRaw('{}').replace('"version":1', '"version":1,"unknown":false'),
  ]) assert.throws(() => batchRecipeFields('canvas', text), text);
  const text = nativeText({ controls: { 'light.exposure': 1 } });
  for (const malformed of [
    text.replace('"light.exposure":1', '"light.exposure":1e999'),
    text.replace('"light.exposure":1', String.raw`"light.exposure":1,"light.\u0065xposure":2`),
    text.replace('"light.exposure":1', '"__proto__":1'), text.replace('"controls":', '"unknown":1,"controls":'),
    nativeText({ controls: { 'no.such.control': 0 } }), nativeText({ version: 2, grainSeed: -1 }),
  ]) assert.throws(() => batchRecipeFields('lightcraft', malformed), malformed);
  for (const text of [nativeText({ version: 2, masks: [] }), nativeText({ version: 2,
    composition: { rotation: 0, flipX: false, flipY: false, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } } })])
    assert.throws(() => batchRecipeFields('lightcraft', text), /구도나 마스크/);
});

test('field and target selection fail before preflight; a copied patch is not trusted', () => {
  const text = canvasText({ whiteBalance: { warmth: 10 } });
  for (const fields of [[], ['whiteBalance'], ['whiteBalance.tint'], ['whiteBalance.warmth', 'whiteBalance.warmth'], ['__proto__']])
    assert.throws(() => createBatchPatch('canvas', text, fields));
  const patch = exposure(1), a = canvas('a'), n = native('n');
  for (const targets of [[], ['a', 'a'], ['a', 'missing'], ['a', 'n'], ['n']])
    assert.throws(() => applyBatchPatch([a, n], targets, patch, unexpected));
  assert.throws(() => applyBatchPatch([a, a], ['a'], patch, unexpected), /서로 다른 사진/);
  assert.throws(() => applyBatchPatch([a], ['a'], { ...patch }, unexpected), /검증된/);
  const photos = Array.from({ length: workspaceLimits.photos }, (_, index) => canvas(`p${index}`));
  assert.equal(applyBatchPatch(photos, photos.map(p => p.id), patch, pass).length, workspaceLimits.photos);
  assert.throws(() => applyBatchPatch([...photos, a], ['a'], patch, unexpected), new RegExp(workspaceLimits.photos + '장'));
});

test('explicit defaults do not add a version or history when the effect is unchanged', () => {
  const photos = [native('a')];
  const text = nativeText({ version: 2, controls: { 'light.exposure': 0, 'grain.amount': 0 }, treatment: 'color', curves: { master: [] } });
  const patch = createBatchPatch('lightcraft', text, batchRecipeFields('lightcraft', text).map(field => field.field));
  assert.equal(applyBatchPatch(photos, ['a'], patch, unexpected), photos);
  const v1Change = createBatchPatch('lightcraft', nativeText({ version: 2, controls: { 'light.exposure': 1, 'grain.amount': 0 } }),
    ['controls.light.exposure', 'controls.grain.amount']);
  const changed = applyBatchPatch(photos, ['a'], v1Change, pass)[0] as typeof photos[number];
  assert.equal(changed.edit.native.version, 1);
  assert.deepEqual(changed.edit.native.controls, { 'light.exposure': 1 });
  const reset = applyBatchPatch([changed], ['a'], patch, pass)[0] as typeof changed;
  assert.equal(reset.edit.native.version, 1);
  assert.deepEqual(reset.edit.native.controls, {});
  assert.equal(reset.history!.past.length, 2);
  const canvasPhotos = [canvas('a')];
  const canvasNeutral = canvasText({ hsl: { red: { saturation: 0 } }, curves: { rgb: [0, 25, 50, 75, 100] } });
  assert.equal(applyBatchPatch(canvasPhotos, ['a'], createBatchPatch('canvas', canvasNeutral, ['hsl.red.saturation', 'curves.rgb']), unexpected), canvasPhotos);
});

test('default grain seed and identity native curves retain the existing representation and history', () => {
  const points = [{ x: 0, y: 0 }, { x: .25, y: .25 }, { x: 1, y: 1 }];
  const text = nativeText({ version: 2, grainSeed: 0, curves: { master: points } });
  const patch = createBatchPatch('lightcraft', text, ['grainSeed', 'curves.master']);
  const absent = [native('a')], explicit = [native('a', { version: 2, grainSeed: 0, curves: { master: points } })];
  assert.equal(applyBatchPatch(absent, ['a'], patch, unexpected), absent);
  const empty = createBatchPatch('lightcraft', nativeText({ curves: { master: [] } }), ['curves.master']);
  assert.equal(applyBatchPatch(explicit, ['a'], empty, unexpected), explicit);
  const changed = [native('a', { version: 2, grainSeed: 9, curves: { master: [{ x: 0, y: .2 }, { x: 1, y: 1 }] } })];
  const reset = applyBatchPatch(changed, ['a'], patch, pass);
  assert.notEqual(reset, changed); assert.equal(reset[0].history!.past.length, 1);
  assert.equal(applyBatchPatch(reset, ['a'], patch, unexpected), reset);
});

test('apply, undo and redo each preflight the full state once and throw without mutation', () => {
  const before = [canvas('a'), canvas('b'), canvas('c')];
  const copy = structuredClone(before);
  let calls = 0;
  assert.throws(() => applyBatchPatch(before, ['a', 'b'], exposure(1), next => {
    calls++;
    assert.deepEqual(next.map(photo => (photo.edit as Edit).exposure), [1, 1, 0]);
    throw new Error('저장 한도');
  }), /저장 한도/);
  assert.equal(calls, 1);
  assert.deepEqual(before, copy);
  const changed = applyBatchPatch(before, ['a', 'b'], exposure(1), pass);
  const undo = (direction: 'undo' | 'redo', start: Photo[], expected: number[]) => {
    const snapshot = structuredClone(start);
    calls = 0;
    assert.throws(() => travelPhotoHistory(start, 'a', direction, next => {
      calls++;
      assert.deepEqual(next.map(photo => (photo.edit as Edit).exposure), expected);
      throw new Error('저장 한도');
    }), /저장 한도/);
    assert.equal(calls, 1);
    assert.deepEqual(start, snapshot);
    return travelPhotoHistory(start, 'b', direction, pass);
  };
  const undone = undo('undo', changed, [0, 0, 0]);
  assert.deepEqual(undo('redo', undone, [1, 1, 0]).map(photo => photo.edit), changed.map(photo => photo.edit));
  assert.throws(() => applyBatchPatch(before, ['a'], exposure(1), async () => { throw new Error('async'); }), /동기/);
});

test('only changed members are marked and successive batches move in stack order', () => {
  const photos = [canvas('z'), canvas('b', { exposure: 1 }), canvas('a')];
  const first = applyBatchPatch(photos, ['z', 'b', 'a'], exposure(1), pass);
  assert.equal(first[1], photos[1]);
  assert.equal(travelPhotoHistory(first, 'b', 'undo', unexpected), first);
  const mark = historyBatchHead(first[0].history, 'undo')!;
  assert.deepEqual(mark.members, ['a', 'z']);
  assert.equal(historyBatchHead(first[2].history, 'undo')?.id, mark.id);
  const second = applyBatchPatch(first, ['z', 'a'], exposure(2), pass);
  assert.notEqual(historyBatchHead(second[0].history, 'undo')?.id, mark.id);
  const one = travelPhotoHistory(second, 'a', 'undo', pass);
  const zero = travelPhotoHistory(one, 'z', 'undo', pass);
  assert.deepEqual(zero.map(photo => photo.edit), photos.map(photo => photo.edit));
  const redoOne = travelPhotoHistory(zero, 'a', 'redo', pass);
  assert.deepEqual(redoOne.map(photo => photo.edit), first.map(photo => photo.edit));
  assert.deepEqual(travelPhotoHistory(redoOne, 'z', 'redo', pass).map(photo => photo.edit), second.map(photo => photo.edit));
  assert.throws(() => travelHistory((first[0] as CanvasPhoto).history!, (first[0] as CanvasPhoto).edit, 'undo'), /참여 사진/);
});

test('local gesture groups stop at batch boundaries and undo blockers do not consume history', () => {
  let photos = local([canvas('a'), canvas('b')], 'b', .5, 'drag');
  photos = applyBatchPatch(photos, ['a', 'b'], exposure(1), pass);
  photos = local(local(photos, 'b', 1.5, 'drag'), 'b', 2, 'drag');
  assert.equal(photos[1].history!.past.length, 3);
  const snapshot = structuredClone(photos);
  assert.throws(() => travelPhotoHistory(photos, 'a', 'undo', unexpected), /후속 편집을 먼저 취소/);
  assert.deepEqual(photos, snapshot);
  const afterLocal = travelPhotoHistory(photos, 'b', 'undo', pass);
  const afterBatch = travelPhotoHistory(afterLocal, 'a', 'undo', pass);
  assert.deepEqual(afterBatch.map(photo => (photo.edit as Edit).exposure), [0, .5]);
  const earlier = travelPhotoHistory(afterBatch, 'b', 'undo', pass);
  assert.throws(() => travelPhotoHistory(earlier, 'a', 'redo', unexpected), /먼저 다시 실행/);
  const restored = travelPhotoHistory(travelPhotoHistory(earlier, 'b', 'redo', pass), 'a', 'redo', pass);
  assert.deepEqual(restored.map(photo => (photo.edit as Edit).exposure), [1, 1]);
});

test('redo branch, missing participant, and an expired marker block the whole batch', () => {
  const before = [canvas('a'), canvas('b')];
  const applied = applyBatchPatch(before, ['a', 'b'], exposure(1), pass);
  assert.throws(() => travelPhotoHistory([applied[0]], 'a', 'undo', unexpected), /사라졌습니다.*다시 적용/);
  let undone = travelPhotoHistory(applied, 'a', 'undo', pass);
  assert.equal(travelPhotoHistory(local(undone, 'b', 0), 'a', 'redo', pass)[0].history!.past.length, 1);
  undone = travelPhotoHistory(travelPhotoHistory(undone, 'b', 'redo', pass), 'b', 'undo', pass);
  const branch = local(undone, 'b', 2);
  assert.equal(branch[1].history!.future.length, 0);
  assert.throws(() => travelPhotoHistory(branch, 'a', 'redo', unexpected), /갈라졌거나 만료.*다시 적용/);
  let expired = applied;
  for (let i = 0; i < 60; i++) expired = local(expired, 'b', i + 2);
  assert.equal(expired[1].history!.past.length, 60);
  assert.equal(expired[1].history!.batches, undefined);
  assert.throws(() => travelPhotoHistory(expired, 'a', 'undo', unexpected), /갈라졌거나 만료.*다시 적용/);
  assert.equal((expired[0].edit as Edit).exposure, 1);
});

test('명시적으로 뺀 사진은 남은 일괄 기록과 그 이전 편집의 취소를 막지 않는다', () => {
  const a = canvas('a');
  a.history = recordEdit(emptyHistory(), { ...a.edit, caption: 'before' }, a.edit);
  const applied = applyFrameBatch([canvas('source', { frameWidth: 12 }), a, canvas('b')], 'source', ['a', 'b'], pass);
  const kept = withoutBatchParticipant(applied, 'b');
  assert.deepEqual(historyBatchHead(applied[1].history, 'undo')?.members, ['a', 'b']);
  const undone = travelPhotoHistory(kept, 'a', 'undo', pass);
  assert.equal(undone[1].edit.frameWidth, 6);
  assert.equal(travelPhotoHistory(undone, 'a', 'undo', pass)[1].edit.caption, 'before');
  assert.equal(travelPhotoHistory(undone, 'a', 'redo', pass)[1].edit.frameWidth, 12);
});

test('세 장에 적용한 뒤 취소하고 한 장을 빼도 두 장이 함께 다시 적용된다', () => {
  const applied = applyFrameBatch([canvas('ref', { frameWidth: 12 }), canvas('a'), canvas('b'), native('c')], 'ref', ['a', 'b', 'c'], pass);
  const kept = withoutBatchParticipant(travelPhotoHistory(applied, 'c', 'undo', pass), 'b');
  assert.deepEqual(historyBatchHead(kept[1].history, 'redo')?.members, ['a', 'c']);
  assert.deepEqual(travelPhotoHistory(kept, 'c', 'redo', pass).map(p => p.edit.frameWidth), [12, 12, 12]);
});

test('optional frame and roll batch shares one preview, commit and undo while leaving each caption and exposure independent', () => {
  const src = canvas('roll', { frame: 'split-signature', caption: 'TOKYO', filmName: 'Double-X',
    frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#000000' },
    frameDesign: { logo: 'pentax', author: '작가', fields: ['camera', 'film', 'lens'],
      metadataOverrides: { camera: 'PENTAX MZ-7 · Half Frame', lens: '40mm', iso: 400 } } });
  const a = canvas('a', { caption: '서울', filmName: '다른 필름', frameDesign: { metadataOverrides: { iso: 100 } } });
  const b = native('b'); b.edit.caption = '';
  const photos = [src, a, b], ids = [a.id, b.id];
  const shapes = applyFrameBatch(photos, src.id, ids, pass);
  assert.equal(shapes[1].edit.filmName, a.edit.filmName);
  assert.equal(shapes[2].edit.frameOutput, undefined);
  const preview = previewFrameBatch(src, [a, b], true);
  const edited = applyFrameBatch(photos, src.id, ids, pass, true);
  assert.deepEqual(edited.slice(1).map(p => p.edit), preview.map(p => p.edit));
  assert.equal(edited[0], src);
  assert.deepEqual(edited.slice(1).map(p => p.edit.caption), ['서울', '']);
  for (const photo of edited.slice(1)) {
    assert.equal(photo.edit.frameDesign?.logo, 'pentax');
    assert.deepEqual(photo.edit.frameOutput, src.edit.frameOutput);
    assert.equal(photo.edit.filmName, 'Double-X');
    assert.equal(photo.edit.frameDesign?.author, '작가');
    assert.equal(frameContent(photo.edit, photo.metadata).camera, 'PENTAX MZ-7 · Half Frame');
  }
  assert.equal(edited[1].edit.frameDesign?.metadataOverrides?.iso, 100);
  assert.equal(edited[2].edit.frameDesign?.metadataOverrides?.iso, undefined);
  assert.equal(applyFrameBatch(edited, src.id, ids, () => assert.fail('no second edit'), true), edited);
  const undo = travelPhotoHistory(edited, b.id, 'undo', pass);
  assert.deepEqual(undo.map(p => p.edit), photos.map(p => p.edit));
  assert.deepEqual(travelPhotoHistory(undo, a.id, 'redo', pass).map(p => p.edit), edited.map(p => p.edit));
});
