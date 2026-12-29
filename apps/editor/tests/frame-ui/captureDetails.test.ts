import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDateTime, readCaptureDetails } from '../../src/frame-ui/captureDetails.ts';

test('source values preserve seconds and keep actual and equivalent focal lengths distinct', () => {
  const tags = { Make: 'FUJIFILM', Model: 'X-T50', DateTimeOriginal: '2024:09:07 14:39:51',
    ISO: 125, FNumber: 16, ExposureTime: .01, FocalLength: 33, FocalLengthIn35mmFormat: 50 };
  const before = structuredClone(tags);
  assert.deepEqual(readCaptureDetails(tags), { make: 'FUJIFILM', model: 'X-T50', dateTime: '2024:09:07 14:39:51',
    iso: 125, fNumber: 16, exposureTime: .01, focalLength: 33, focalLength35mm: 50 });
  assert.deepEqual(tags, before);
});

test('missing or invalid EXIF is omitted without invented settings', () => {
  assert.equal(readCaptureDetails({}), undefined);
  assert.equal(readCaptureDetails({ Make: '\u0000Canon', Model: 'x'.repeat(201), ISO: -1, ExposureTime: NaN,
    FNumber: Infinity, FocalLength: '33', FocalLengthIn35mmFormat: 0 }), undefined);
  assert.deepEqual(readCaptureDetails({ Make: ' SONY ', ISO: 100, FocalLengthIn35mmFormat: 0 }), { make: 'SONY', iso: 100 });
});

test('camera wall time is validated without local timezone normalization', () => {
  assert.equal(captureDateTime('2024:02:29 23:59:59'), '2024:02:29 23:59:59');
  for (const invalid of ['2023:02:29 12:00:00', '2024:13:01 00:00:00', '2024:04:31 00:00:00',
    '2024:01:01 24:00:00', '2024:01:01 00:60:00', '2024:01:01 00:00:60', '0000:01:01 00:00:00',
    '2024:01:01 00:00', '2024-01-01T00:00:00Z']) assert.equal(captureDateTime(invalid), undefined);
});
