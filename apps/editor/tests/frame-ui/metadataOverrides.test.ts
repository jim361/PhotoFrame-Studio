import assert from 'node:assert/strict';
import test from 'node:test';
import { frameMetadataState, metadataInputValue, parseMetadataInput, validMetadataOverrides } from '../../src/frame-ui/metadataOverrides.ts';
import type { MetadataOverrideKey } from '../../src/frame-ui/metadataOverrides.ts';

test('input preserves editable numbers and validates units, ranges and camera wall time', () => {
  const accepted: [MetadataOverrideKey, string, string | number | null][] = [
    ['camera', ' EOS R6 ', ' EOS R6 '], ['lens', '', ''], ['iso', 'ISO 125', 125], ['iso', '1000000000', 1e9],
    ['aperture', 'F2.8', 2.8], ['aperture', 'f/2.8', 2.8], ['aperture', '2.8', 2.8],
    ['shutter', '1/125', .008], ['shutter', '1/125s', .008], ['shutter', '0.5', .5], ['shutter', '0.5s', .5],
    ['shutter', ' ', null], ['focalLength', '50mm', 50], ['focalLength35mm', '50', 50],
    ['date', '2000-02-29', '2000-02-29'], ['date', '', ''], ['time', '00:00', '00:00'], ['time', '23:59:59', '23:59:59'],
    ['time', '', ''],
  ];
  for (const [key, text, value] of accepted) {
    assert.deepEqual(parseMetadataInput(key, text), { value });
    assert.deepEqual(parseMetadataInput(key, metadataInputValue(key, value)), { value });
  }
  assert.equal(metadataInputValue('shutter', .008), '1/125');
  assert.equal(metadataInputValue('iso', undefined), '');
  for (const value of [1 / 250, .008001, 1e-10, Number.MIN_VALUE]) {
    assert.deepEqual(parseMetadataInput('shutter', metadataInputValue('shutter', value)), { value });
  }
  const rejected: [MetadataOverrideKey, string[]][] = [
    ['camera', ['a\u200b', 'c'.repeat(101)]], ['lens', ['\n', 'l'.repeat(201)]], ['iso', ['0', '125.0', 'ISO-125', '1000000001']],
    ['aperture', ['f//2.8', 'NaN', '2.8x', '1e2']], ['focalLength', ['-50', '50 mm mm']],
    ['shutter', ['0', '-1/125', '1/0', '1/-1', '1/1.5', '1.5/125', '1/2/3', 'Infinity']],
    ['date', ['1900-02-29', '0000-01-01', '2024-04-31', '2024-2-01', '2024/02/01', '2024-02-01T00:00']],
    ['time', ['24:00', '00:60', '00:00:60', '12:00Z', '12:00+09:00', '2:00']],
  ];
  for (const [key, inputs] of rejected) for (const input of inputs) assert.ok('error' in parseMetadataInput(key, input), input);
});

test('names keep a typed trailing space so the next word remains separated', () => {
  for (const key of ['camera', 'lens'] as const) {
    const firstWord = parseMetadataInput(key, 'Leica ');
    assert.deepEqual(firstWord, { value: 'Leica ' });
    if (!('value' in firstWord)) assert.fail(firstWord.error);
    assert.deepEqual(parseMetadataInput(key, metadataInputValue(key, firstWord.value) + 'M6'), { value: 'Leica M6' });
  }
});

test('only plain enumerable own data with the declared types crosses the validation boundary', () => {
  assert.ok(validMetadataOverrides({ camera: '', lens: 'l'.repeat(200), iso: 100, aperture: 2.8, shutter: null,
    focalLength: 50, focalLength35mm: 1e9, date: '2024-02-29', time: '23:59' }));
  for (const value of [null, [], new Date(), Object.create(null), Object.create({ iso: 100 }),
    { unknown: undefined }, { [Symbol('iso')]: 100 }, { iso: undefined }, { iso: 1.5 }, { iso: '100' },
    { aperture: 0 }, { shutter: -1 }, { focalLength: Infinity }, { focalLength35mm: 1e9 + 1 },
    { camera: null }, { lens: 'a\u0000b' }, { date: '2023-02-29' }, { time: '23:59\n' },
    Object.defineProperty({}, 'iso', { value: 100 }), { get iso() { assert.fail('getter invoked'); } },
    JSON.parse('{"__proto__":{}}')]) assert.equal(validMetadataOverrides(value), false);
});

test('clear, legacy camera precedence and reset distinguish manual state from original EXIF', () => {
  const source = Object.freeze({ status: 'present' as const, camera: 'Original', date: '2024.02.29 23:59',
    details: Object.freeze({ iso: 100, focalLength: 33, focalLength35mm: 50 }) });
  const legacy = { frameDesign: { cameraLabel: '  Legacy  ' } };
  const manual = frameMetadataState({ frameDesign: { ...legacy.frameDesign, metadataOverrides: { camera: '', iso: null, focalLength35mm: 55, time: '' } } }, source);
  assert.deepEqual(manual.camera, { value: '', original: 'Original', manual: true });
  assert.deepEqual(manual.iso, { value: null, original: 100, manual: true });
  assert.deepEqual(manual.focalLength, { value: 33, original: 33, manual: false });
  assert.deepEqual(manual.focalLength35mm, { value: 55, original: 50, manual: true });
  assert.deepEqual(manual.date, { value: '2024-02-29', original: '2024-02-29', manual: false });
  assert.deepEqual(manual.time, { value: '', original: '23:59', manual: true });
  assert.deepEqual(frameMetadataState(legacy, source).camera, { value: 'Legacy', original: 'Original', manual: true });
  assert.deepEqual(frameMetadataState({ frameDesign: { cameraLabel: '' } }, source).camera,
    { value: 'Original', original: 'Original', manual: false });
  assert.deepEqual(frameMetadataState({}, source).iso, { value: 100, original: 100, manual: false });
  assert.equal(frameMetadataState({}, { status: 'present', date: '2024.02.30 24:00' }).date.original, undefined);
});
