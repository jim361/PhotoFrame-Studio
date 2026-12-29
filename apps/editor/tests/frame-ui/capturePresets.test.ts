import assert from 'node:assert/strict';
import test from 'node:test';
import { readCaptureMetadata } from '../../src/captureMetadata.ts';
import { capturePresetDraft, capturePresetPatch, readCapturePresets, saveCapturePreset, savedCaptureValues } from '../../src/frame-ui/capturePresets.ts';
import { patchCaptureValues } from '../../src/frame-ui/captureValues.ts';
import { frameContent } from '../../src/frame-ui/content.ts';
import type { DesignFrameSettings } from '../../src/frame-ui/settings.ts';
import { ascii, png, standardExif, tiff } from '../fixtures/captureFixture.ts';

const names = { camera: 'Nikon F5', lens: 'Nikkor 50mm f/1.8', filmName: 'Kodak Portra 400' };
const target: DesignFrameSettings = { frame: 'split-signature', frameWidth: 6, caption: '저녁 산책', filmName: '기존 필름',
  frameDesign: { logo: 'nikon', fields: ['iso'], metadataOverrides: { lens: '기존 렌즈', iso: 400 } } };

function memoryStorage(values = new Map<string, string>()) {
  return {
    get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
  } as Storage;
}

test('촬영 정보 프리셋은 수동 입력과 유효한 원본 정보를 함께 읽는다', () => {
  const filmName = ` ${names.filmName} `;
  const edit = { ...target, filmName, frameDesign: { metadataOverrides: { lens: names.lens } } };
  const draft = capturePresetDraft(edit, { status: 'present', camera: names.camera, lens: '원본 렌즈' });
  assert.deepEqual(draft, { names, values: { ...names, filmName } });
});

test('적용은 한 번에 이름을 켜며 기존 룩, 프레임 설정과 빈 항목의 값을 보존한다', () => {
  const edit = { ...target, filmLook: { id: 'silver-noir-v1', strength: 27 } };
  const patch = capturePresetPatch(edit, { ...names, lens: '' });
  const applied = { ...edit, ...patch };
  assert.equal(applied.caption, target.caption);
  assert.equal(applied.frameDesign?.logo, 'nikon');
  assert.equal(applied.filmLook, edit.filmLook);
  assert.deepEqual(applied.frameDesign?.metadataOverrides, { camera: names.camera, lens: '기존 렌즈', iso: 400 });
  assert.deepEqual(applied.frameDesign?.fields, ['iso', 'camera', 'film']);
  const content = frameContent(applied, { status: 'present', camera: '원본 카메라' });
  assert.deepEqual([content.camera, content.film, content.settings], [names.camera, names.filmName, 'ISO400']);
  assert.deepEqual(target.frameDesign?.fields, ['iso']);
});

test('저장소를 다시 읽어도 여러 프리셋이 남고 잘못된 항목은 독립적으로 제외한다', () => {
  const storage = memoryStorage(new Map([['photoframe-frame-styles', 'existing-data']]));
  const first = saveCapturePreset(storage, '  Nikon 산책  ', names);
  const second = saveCapturePreset(storage, '필름만', { camera: '', lens: '', filmName: names.filmName });
  assert.notEqual(first, second);
  assert.equal(readCapturePresets(storage).length, 2);
  const entry = readCapturePresets(storage).find(item => item.key === first);
  assert.ok(entry);
  assert.equal(entry.preset.name, 'Nikon 산책');
  assert.deepEqual(savedCaptureValues(entry.preset), names);
  assert.throws(() => saveCapturePreset(storage, '빈 조합', { camera: '', lens: '', filmName: '' }));
  storage.setItem(first, '{invalid');
  assert.deepEqual(readCapturePresets(storage).map(entry => entry.key), [second]);
  assert.equal(storage.getItem('photoframe-frame-styles'), 'existing-data');
});

test('101자 EXIF 카메라명을 제외해도 롤의 유효한 렌즈와 ISO를 저장하고 재사용한다', async () => {
  const bytes = png(tiff([ascii(0x0110, 'M'.repeat(101))], standardExif));
  const metadata = await readCaptureMetadata(new Blob([bytes], { type: 'image/png' }));
  assert.equal(metadata.camera?.length, 101);
  const draft = capturePresetDraft({ ...target, filmName: undefined, frameDesign: undefined }, metadata);
  assert.equal(draft.names.camera, '');
  assert.equal(draft.values.camera, undefined);
  assert.equal(draft.values.lens, 'RF50mm F1.8 STM');
  assert.equal(draft.values.iso, 100);

  const storage = memoryStorage();
  saveCapturePreset(storage, '합성 롤', draft.names, draft.values);
  const [{ preset }] = readCapturePresets(storage);
  const reloaded = savedCaptureValues(preset);
  assert.deepEqual(reloaded, draft.values);
  const patch = patchCaptureValues(target, reloaded, true);
  assert.equal(patch.frameDesign?.metadataOverrides?.lens, 'RF50mm F1.8 STM');
  assert.equal(patch.frameDesign?.metadataOverrides?.iso, 100);
  assert.equal(patch.frameDesign?.metadataOverrides?.camera, undefined);
});

test('촬영 정보 프리셋은 수동 무효값을 거부하고 직접 비움과 ISO를 함께 복원한다', () => {
  const storage = memoryStorage();
  for (const overrides of [{ camera: 'M'.repeat(101) }, { camera: '\n카메라' }, { lens: '렌즈\u200B' }, { shutter: -1 }]) {
    const draft = capturePresetDraft({ ...target, frameDesign: { metadataOverrides: { iso: 320, ...overrides } } });
    assert.throws(() => saveCapturePreset(storage, '무효 롤', draft.names, draft.values), /프리셋 이름과 저장할/);
  }
  assert.equal(storage.length, 0);

  const draft = capturePresetDraft({
    ...target, filmName: undefined, frameDesign: { metadataOverrides: { camera: '', iso: 320, shutter: null } },
  });
  saveCapturePreset(storage, '직접 비움', draft.names, draft.values);
  const [{ preset }] = readCapturePresets(storage);
  assert.deepEqual(savedCaptureValues(preset), { camera: '', iso: 320, shutter: null });
});
