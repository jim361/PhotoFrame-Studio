import test from 'node:test';
import assert from 'node:assert/strict';
import { createStyleLibrary, extractFrameStyle, extractRollStyle, frameStylePatch, STYLE_LIBRARY_KEY, validFrameStyle } from '../src/frame-ui/styleLibrary.ts';
import { resetStudio, studioPatch } from '../src/frame-ui/studio.ts';
import { validFrameDesign } from '../src/frame-ui/settings.ts';
import { applyCaptureBatch, applyFrameBatch, previewFrameBatch, travelPhotoHistory } from '../src/batchEdit.ts';
import { defaultAdjustments } from '../src/adjustments.ts';
import type { Photo } from '../src/editor';

function cover(id: string, caption: string, subtitle: string): Photo {
  return { id, name: id, src: 'blob:' + id, original: { src: 'blob:original', width: 300, height: 200 }, width: 300, height: 200,
    edit: { ...defaultAdjustments, frame: 'magazine', frameWidth: 6, caption,
      frameDesign: { metadataOverrides: { camera: id, iso: 200 }, author: id,
        studio: { magazine: { subtitle, subtitleSize: 115, shadow: true } } } } };
}

test('표지 서식 복사와 과거 저장 스타일 적용은 대상 제목과 부제목을 보존한다', () => {
  const a = cover('a', '서울', 'SEOUL 01'), b = cover('b', '부산', 'BUSAN 02');
  for (const [source, target] of [[a, b], [b, a]]) {
    for (const extract of [extractFrameStyle, extractRollStyle]) {
      const shape = extract(source.edit, true);
      assert.deepEqual(shape.studio, { subtitleSize: 115, shadow: true });
      assert.equal(shape.place, undefined);
      const legacy = { ...shape, studio: { ...shape.studio, subtitle: source.edit.frameDesign!.studio!.magazine!.subtitle } };
      const raw = JSON.stringify({ version: 28, styles: [{ id: '00000000-0000-4000-8000-000000000001', name: '표지', style: legacy }] });
      const library = createStyleLibrary({ id: () => '', locks: () => undefined,
        storage: () => ({ getItem(key) { assert.equal(key, STYLE_LIBRARY_KEY); return raw; }, setItem() { assert.fail(); } }) });
      const saved = library.getSnapshot().entries[0].style;
      for (const style of [shape, saved]) {
        const dest = { ...target.edit, frame: 'white' as const };
        const result = { ...dest, ...frameStylePatch(style, dest) };
        assert.equal(result.caption, target.edit.caption);
        assert.equal(result.frameDesign?.studio?.magazine?.subtitle, target.edit.frameDesign?.studio?.magazine?.subtitle);
        assert.equal(validFrameDesign(result.frameDesign), true);
        assert.equal(frameStylePatch(style, { ...dest, frameDesign: undefined }).frameDesign?.studio?.magazine?.subtitle, undefined);
      }
      assert.deepEqual(saved, legacy);
      assert.equal(validFrameStyle({ ...legacy, studio: { subtitle: '가'.repeat(121) } }), false);
    }
  }
});

test('서식 초기화는 부제목만 남기고, 직접 삭제하면 빈 서식을 저장하지 않는다', () => {
  const { edit } = cover('a', '서울', 'SEOUL 01');
  const reset = { ...edit, frameDesign: resetStudio(edit) };
  assert.deepEqual(reset.frameDesign?.studio?.magazine, { subtitle: 'SEOUL 01' });
  assert.equal(extractFrameStyle(reset).studio, undefined);
  assert.equal(studioPatch(reset, { subtitle: undefined }).frameDesign?.studio, undefined);
  assert.equal(edit.frameDesign?.studio?.magazine?.subtitleSize, 115);
});

test('규격·촬영 정보·문구의 여덟 조합이 미리보기와 적용, 실행 취소와 다시 실행에서 일치한다', () => {
  const a = cover('a', '서울', 'SEOUL 01'), b = cover('b', '부산', 'BUSAN 02'), other = cover('c', '대전', '03');
  a.edit.frameOutput = { mode: 'ratio', width: 4, height: 5, coverAnchor: 'photo' };
  a.edit.frameDesign!.metadataOverrides!.iso = 400;
  b.edit.frameOutput = { mode: 'print', widthMm: 100, heightMm: 150, dpi: 300 };
  b.edit.frameDesign!.studio!.magazine!.subtitleSize = 95;
  const photos = [a, b, other], before = structuredClone(photos);
  for (const roll of [false, true]) for (const place of [false, true]) for (const output of [false, true]) {
    const [preview] = previewFrameBatch(a, [b], roll, place, output);
    const { edit } = preview;
    assert.equal(edit.frameDesign?.studio?.magazine?.subtitleSize, 115);
    assert.equal(edit.frameDesign?.studio?.magazine?.subtitle, place ? 'SEOUL 01' : 'BUSAN 02');
    assert.equal(edit.caption, place ? '서울' : '부산');
    assert.equal(edit.frameDesign?.metadataOverrides?.camera, roll ? 'a' : 'b');
    assert.equal(edit.frameDesign?.author, roll ? 'a' : 'b');
    assert.equal(edit.frameDesign?.metadataOverrides?.iso, 200);
    assert.deepEqual(edit.frameOutput, output ? a.edit.frameOutput : b.edit.frameOutput);
    assert.equal(previewFrameBatch(a, [preview], roll, place, output)[0], preview);
    const check = () => {};
    const applied = applyFrameBatch(photos, a.id, [b.id], check, roll, place, output);
    assert.deepEqual(applied[1].edit, edit);
    assert.equal(applied[2], other);
    assert.equal(applyFrameBatch(applied, a.id, [b.id], check, roll, place, output), applied);
    const undo = travelPhotoHistory(applied, b.id, 'undo', check);
    assert.deepEqual(undo.map(p => p.edit), before.map(p => p.edit));
    assert.deepEqual(travelPhotoHistory(undo, b.id, 'redo', check)[1].edit, edit);
  }
  assert.deepEqual(photos, before);
  assert.deepEqual(previewFrameBatch(a, [b], true)[0].edit.frameOutput, a.edit.frameOutput);
});

test('빈 항목을 덮지 않으며 부제목만 또는 규격만 달라도 변경으로 인식한다', () => {
  const a = cover('a', ' ', '서울'), b = cover('b', '부산', '부산');
  const [ready] = previewFrameBatch(a, [b]);
  assert.equal(previewFrameBatch(a, [ready])[0], ready);
  const [copy] = previewFrameBatch(a, [ready], false, true, false);
  assert.equal(copy.edit.caption, '부산');
  assert.equal(copy.edit.frameDesign?.studio?.magazine?.subtitle, '서울');
  a.edit.frameDesign!.studio!.magazine!.subtitle = ' ';
  assert.equal(previewFrameBatch(a, [ready], false, true, false)[0], ready);
  a.edit.frameOutput = { mode: 'print', widthMm: 100, heightMm: 150, dpi: 300 };
  const [print] = previewFrameBatch(a, [ready], false, false, true);
  assert.deepEqual(print.edit.frameOutput, a.edit.frameOutput);
  delete a.edit.frameOutput;
  assert.equal(previewFrameBatch(a, [print], false, false, true)[0].edit.frameOutput, undefined);
});

test('촬영 정보 일괄 적용은 표시 유지·표시·숨김과 기존 불리언을 그대로 전달한다', () => {
  const photo = cover('a', '서울', '01');
  photo.edit.frameDesign!.fields = ['camera'];
  for (const visibility of ['keep', 'show', 'hide', true, false] as const) {
    const fields = visibility === 'hide' ? [] : visibility === 'show' || visibility === true ? ['camera', 'lens'] : ['camera'];
    const changed = applyCaptureBatch([photo], [photo.id], { camera: 'F3', lens: '50mm' }, visibility, () => {});
    assert.deepEqual(changed[0].edit.frameDesign?.fields, fields);
    assert.equal(changed[0].edit.frameDesign?.metadataOverrides?.camera, 'F3');
    assert.deepEqual(travelPhotoHistory(changed, photo.id, 'undo', () => {})[0].edit, photo.edit);
  }
});
