import test from 'node:test';
import assert from 'node:assert/strict';
import { frameContent, availableInformation } from '../../src/frame-ui/content.ts';
import { validFrameDesign } from '../../src/frame-ui/settings.ts';
import { validCaptureDetails } from '../../src/frame-ui/captureDetails.ts';
import type { DesignFrameSettings, DesignMetadata } from '../../src/frame-ui/settings';

const edit: DesignFrameSettings = { frame: 'split-signature', frameWidth: 6, caption: '' };
const metadata: DesignMetadata = { status: 'present', camera: 'FUJIFILM X-T50', lens: 'XF33mmF1.4 R LM WR',
  date: '2024.09.07 14:39', settings: 'f/16 · 1/100s · ISO 125 · 33mm',
  details: { make: 'FUJIFILM', model: 'X-T50', dateTime: '2024:09:07 14:39:51', iso: 125, fNumber: 16,
    exposureTime: .01, focalLength: 33, focalLength35mm: 50 } };

test('reference layout values use selectable equivalent focal length and preserve the source', () => {
  const before = structuredClone(metadata);
  const result = frameContent({ ...edit, frameDesign: { focalLength: 'equivalent' } }, metadata);
  assert.equal(result.settings, 'ISO125 50mm F16 1/100s');
  assert.equal(result.dateTime, '2024/09/07 14:39:51');
  assert.equal(result.camera, 'FUJIFILM X-T50');
  assert.deepEqual(result.missingFields, []); assert.deepEqual(result.warnings, []);
  assert.deepEqual(metadata, before);
});

test('selected fields, ordering, custom identity and author-only output are independent', () => {
  const result = frameContent({ ...edit, frameDesign: { fields: ['shutter', 'iso', 'camera'], cameraLabel: 'My camera', author: '김사진' } }, metadata);
  assert.equal(result.settings, '1/100s ISO125'); assert.equal(result.camera, 'My camera'); assert.equal(result.author, '김사진');
  assert.equal(result.dateTime, ''); assert.equal(result.lens, '');
  const author = frameContent({ ...edit, frameDesign: { fields: [], author: '김사진', logo: 'none' } }, metadata);
  assert.equal(author.author, '김사진'); assert.equal(author.settings + author.camera + author.lens + author.dateTime, '');
});

test('missing equivalent focal length is never estimated from the actual length', () => {
  const result = frameContent({ ...edit, frameDesign: { focalLength: 'equivalent' } }, { ...metadata, details: { focalLength: 33 } });
  assert.equal(result.settings, ''); assert.ok(result.missingFields.includes('focalLength'));
  assert.ok(result.warnings.some(message => message.includes('환산')));
});

test('legacy source labels are retained without inventing seconds or reverse parsing settings', () => {
  const { details: _, ...legacy } = metadata;
  const result = frameContent(edit, legacy);
  assert.equal(result.dateTime, '2024/09/07 14:39'); assert.equal(result.settings, legacy.settings);
  assert.equal(frameContent({ ...edit, frameDesign: { fields: ['iso'] } }, legacy).settings, '');
  assert.deepEqual(availableInformation(edit, legacy), ['date', 'time', 'camera', 'lens']);
});

test('manual values and clears resolve before formatting; actual and equivalent focal lengths remain independent', () => {
  const settings: DesignFrameSettings = { ...edit, filmName: '  Portra 400  ', frameDesign: { cameraLabel: 'legacy camera',
    fields: ['camera', 'lens', 'iso', 'focalLength', 'aperture', 'shutter', 'date', 'time', 'film'],
    metadataOverrides: { camera: '', lens: 'Manual lens', iso: null, focalLength: 85, focalLength35mm: null,
      aperture: 2.8, shutter: 1 / 125, date: '', time: '10:23' } } };
  const actual = frameContent(settings, metadata);
  assert.deepEqual(actual, { caption: '', author: '', camera: '', lens: 'Manual lens', settings: '85mm F2.8 1/125s',
    dateTime: '10:23', film: 'Portra 400', missingFields: ['camera', 'iso', 'date'], warnings: [] });
  const equivalent = frameContent({ ...settings, frameDesign: { ...settings.frameDesign, focalLength: 'equivalent' } }, metadata);
  assert.equal(equivalent.settings, 'F2.8 1/125s');
  assert.deepEqual(equivalent.warnings, [], 'a deliberate clear is not a missing EXIF warning');
  assert.equal(frameContent({ ...edit, filmName: 'Portra 400' }, metadata).film, '', 'old default does not print an existing film name');
});

test('manual numeric settings suppress the indivisible legacy summary, including explicit clears', () => {
  const { details: _, ...legacy } = metadata;
  const manual = (metadataOverrides: NonNullable<DesignFrameSettings['frameDesign']>['metadataOverrides']) =>
    frameContent({ ...edit, frameDesign: { metadataOverrides } }, legacy);
  assert.equal(manual({ iso: 800 }).settings, 'ISO800');
  assert.equal(manual({ iso: null }).settings, '');
  assert.match(manual({ iso: null }).warnings[0], /직접 수정한 항목이 있어/);
  assert.equal(manual({ focalLength35mm: 75 }).settings, '');
  assert.equal(manual({ iso: null, focalLength: null, aperture: null, shutter: null }).warnings.length, 0);
  assert.equal(manual({}).settings, legacy.settings);
  assert.equal(frameContent(edit, { status: 'present', date: '보관된 날짜 문구' }).dateTime, '보관된 날짜 문구');
});

test('design validation rejects unknown keys, external logos, unsafe text and invalid numeric settings', () => {
  assert.equal(validFrameDesign({ logo: 'fujifilm', footerHeight: 12, fields: ['iso'], textColor: '#eeeeee' }), true);
  for (const invalid of [{ logo: 'https://example.com/logo.svg' }, { footerHeight: NaN }, { footerHeight: 25 },
    { fields: ['iso', 'iso'] }, { author: 'a\nline' }, { author: 'x'.repeat(61) }, { textColor: 'url(x)' },
    { unknown: undefined }, JSON.parse('{"__proto__":{}}'), { get author() { throw new Error('must not read'); } }]) {
    assert.equal(validFrameDesign(invalid), false);
  }
  assert.equal(validCaptureDetails(metadata.details), true);
  for (const invalid of [{ focalLength35mm: 0 }, { dateTime: '2024:02:30 00:00:00' }, { iso: 1.5 }, { make: '\u202eCanon' }, { unknown: undefined }]) {
    assert.equal(validCaptureDetails(invalid), false);
  }
});
