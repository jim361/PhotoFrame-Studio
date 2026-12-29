import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readCaptureMetadata } from '../src/captureMetadata.ts';
import { ascii, jpeg, numbers, png, pngChunk, standardExif, standardIfd, tiff } from './fixtures/captureFixture.ts';

const blob = (bytes: Uint8Array, type = 'image/jpeg') => new Blob([bytes], { type });
const expected = {
  status: 'present', date: '2024.02.29 23:45', camera: 'Canon EOS R6',
  lens: 'RF50mm F1.8 STM', settings: 'f/2.8 · 1/125s · ISO 100 · 50mm',
  details: { make: 'Canon', model: 'Canon EOS R6', dateTime: '2024:02:29 23:45:06', fNumber: 2.8, exposureTime: 1 / 125, iso: 100, focalLength: 50 },
};

test('actual EXIF bytes in a valid JPEG and PNG produce the same capture information', async () => {
  assert.deepEqual(await readCaptureMetadata(blob(jpeg())), expected);
  assert.deepEqual(await readCaptureMetadata(blob(png(), 'image/png')), expected);
});

test('scanner EXIF is preserved as a review candidate while ordinary digital EXIF stays automatic', async () => {
  const scanner = jpeg(tiff([ascii(0x010f, 'Nikon'), ascii(0x0110, 'Nikon COOLSCAN 9000 ED')], []));
  assert.deepEqual(await readCaptureMetadata(blob(scanner)), {
    status: 'present', camera: 'Nikon COOLSCAN 9000 ED', review: 'scanner',
    details: { make: 'Nikon', model: 'Nikon COOLSCAN 9000 ED' },
  });
  const software = jpeg(tiff([ascii(0x010f, 'Epson'), ascii(0x0110, 'R-D1'), ascii(0x0131, 'VueScan')], []));
  assert.equal((await readCaptureMetadata(blob(software))).review, 'scanner');
  const camera = jpeg(tiff([ascii(0x010f, 'Epson'), ascii(0x0110, 'R-D1')], []));
  assert.equal((await readCaptureMetadata(blob(camera))).review, undefined);
});

test('classic TIFF metadata keeps the same capture fields without importing unrelated tags', async () => {
  assert.deepEqual(await readCaptureMetadata(blob(tiff(), 'image/tiff')), expected);
  const ignored = (tag: number) => ({ tag, type: 7, count: 4, data: Buffer.from([255, 0, 255, 0]) });
  const input = tiff([...standardIfd, ignored(0x8825), ignored(0x02bc), ignored(0x83bb), ignored(0x8773)], standardExif);
  assert.deepEqual(await readCaptureMetadata(blob(input, 'image/tiff')), expected);
  assert.deepEqual(await readCaptureMetadata(blob(tiff([], []), 'image/tiff')), { status: 'missing' });
});

test('no EXIF is missing, including original File with a modification timestamp', async () => {
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(null))), { status: 'missing' });
  assert.deepEqual(await readCaptureMetadata(blob(png(null), 'image/png')), { status: 'missing' });
  const file = new File([jpeg(null)], 'photo.jpg', { type: 'image/jpeg', lastModified: 1700000000000 });
  assert.deepEqual(await readCaptureMetadata(file), { status: 'missing' });
});

test('empty, corrupt, unsupported and failed Blob reads are unreadable and never reject', async () => {
  const brokenTiff = tiff();
  brokenTiff.writeUInt32LE(0xfffffff0, 4);
  const failed = new Blob();
  failed.arrayBuffer = () => Promise.reject(new Error('Disk read failed'));
  for (const input of [blob(Buffer.alloc(0)), blob(Buffer.from('corrupt')),
    blob(jpeg(brokenTiff)), blob(png(brokenTiff), 'image/png'),
    blob(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])), failed,
    blob(brokenTiff, 'image/tiff')]) {
    assert.deepEqual(await readCaptureMetadata(input), { status: 'unreadable' });
  }
});

test('runtime inputs reject raw tags, byte buffers, paths and remote URLs', async () => {
  for (const input of [{ Make: 'Canon' }, jpeg(), 'C:/photo.jpg', 'https://example.com/photo.jpg', null]) {
    assert.deepEqual(await readCaptureMetadata(input as unknown as Blob), { status: 'unreadable' });
  }
});

test('dates remain unchanged in UTC, Seoul and Los Angeles including an EXIF offset', () => {
  const moduleUrl = new URL('../src/captureMetadata.ts', import.meta.url).href;
  const fixtureUrl = new URL('./fixtures/captureFixture.ts', import.meta.url).href;
  const script = `import { readCaptureMetadata } from ${JSON.stringify(moduleUrl)};
    import { ascii, jpeg, tiff } from ${JSON.stringify(fixtureUrl)};
    const result = await readCaptureMetadata(new Blob([jpeg(tiff([], [
      ascii(0x9003, '2024:03:10 02:30:45'), ascii(0x9011, '+09:00')
    ]))])); console.log(JSON.stringify(result));`;
  for (const TZ of ['UTC', 'Asia/Seoul', 'America/Los_Angeles']) {
    const result = execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
      env: { ...process.env, TZ }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.deepEqual(JSON.parse(result), { status: 'present', date: '2024.03.10 02:30', details: { dateTime: '2024:03:10 02:30:45' } }, TZ);
  }
});

test('malformed dates are omitted without DateTime, ModifyDate or digitization fallbacks', async () => {
  const invalidDates = ['2023:02:29 12:00:00', '1900:02:29 12:00:00', '2024:04:31 12:00:00',
    '0000:01:01 12:00:00', '2024:00:01 12:00:00', '2024:13:01 12:00:00', '2024:01:00 12:00:00',
    '2024:01:01 24:00:00', '2024:01:01 12:60:00', '2024:01:01 12:00:60',
    '2024-01-01T12:00:00Z', '2024:01:01 12:00:00+09:00', 'unknown', '2024:01:01 12:00:\u0001'];
  for (const value of invalidDates) {
    const input = tiff([ascii(0x0132, '2024:01:01 12:00:00')], [
      ascii(0x9003, value), ascii(0x9004, '2024:01:01 12:00:00'),
    ]);
    assert.deepEqual(await readCaptureMetadata(blob(jpeg(input))), { status: 'missing' }, value);
  }
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(tiff([ascii(0x0132, '2024:01:01 12:00:00')], [])))), { status: 'missing' });
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(tiff([], [ascii(0x9003, '2000:02:29 00:00:00')])))),
    { status: 'present', date: '2000.02.29 00:00', details: { dateTime: '2000:02:29 00:00:00' } });
});

test('camera names avoid duplicate manufacturers while preserving separate names', async () => {
  for (const [make, model, camera] of [
    ['Canon', 'Canon EOS R6', 'Canon EOS R6'], ['CANON', 'canon EOS R6', 'canon EOS R6'],
    ['NIKON CORPORATION', 'NIKON D850', 'NIKON D850'], ['Canon', 'EOS R6', 'Canon EOS R6'],
    ['Fuji', 'Fujifilm X-T5', 'Fuji Fujifilm X-T5'], ['Canon', 'Canon', 'Canon'],
    ['', 'X-T5', 'X-T5'], ['Canon', '', 'Canon'],
  ]) {
    assert.deepEqual(await readCaptureMetadata(blob(jpeg(tiff([ascii(0x010f, make), ascii(0x0110, model)], [])))),
      { status: 'present', camera, details: { ...(make ? { make } : {}), ...(model ? { model } : {}) } });
  }
});

test('numeric strings, arrays, NaN, Infinity, zero and negative settings never become display text', async () => {
  for (const value of [NaN, Infinity, -Infinity, 0, -2]) {
    const input = tiff([], [numbers(0x829d, [value], 12), numbers(0x829a, [value], 12),
      numbers(0x8827, [value], 12), numbers(0x920a, [value], 12)]);
    assert.deepEqual(await readCaptureMetadata(blob(jpeg(input))), { status: 'missing' }, String(value));
  }
  for (const bad of [numbers(0x829d, [2, 8]), ascii(0x829d, '2.8'), ascii(0x829d, '2.8\u0001')]) {
    assert.deepEqual(await readCaptureMetadata(blob(jpeg(tiff([], [bad])))), { status: 'missing' });
  }
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(tiff([], [numbers(0x8827, [100.5], 12)])))), { status: 'missing' });
});

test('bad text and non-string camera/lens/date fields are omitted but valid partial values survive', async () => {
  const input = tiff([ascii(0x010f, 'Ca\u0001non'), numbers(0x0110, [1, 2], 3)], [
    numbers(0x9003, [2024], 3), ascii(0xa434, 'RF\u007f50mm'), numbers(0x920a, [35]),
  ]);
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(input))), { status: 'present', settings: '35mm', details: { focalLength: 35 } });
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(tiff([], [ascii(0xa434, '   ')])))), { status: 'missing' });
});

test('real PNG EXIF omits text above 200 characters including combined camera names', async () => {
  for (const length of [200, 201, 10000]) {
    const value = 'X'.repeat(length);
    const input = png(tiff([ascii(0x0110, value)], [
      ascii(0xa434, value), ascii(0x9003, '2024:02:29 23:45:06'),
    ]));
    assert.deepEqual(await readCaptureMetadata(blob(input, 'image/png')), length === 200
      ? { status: 'present', date: expected.date, camera: value, lens: value, details: { model: value, dateTime: '2024:02:29 23:45:06' } }
      : { status: 'present', date: expected.date, details: { dateTime: '2024:02:29 23:45:06' } });
  }
  for (const modelLength of [99, 100]) {
    const make = 'A'.repeat(100);
    const model = 'B'.repeat(modelLength);
    const input = png(tiff([ascii(0x010f, make), ascii(0x0110, model)], []));
    assert.deepEqual(await readCaptureMetadata(blob(input, 'image/png')), modelLength === 99
      ? { status: 'present', camera: `${make} ${model}`, details: { make, model } }
      : { status: 'present', details: { make, model } });
  }
});

test('partial settings omit gaps, and slow and fractional exposures are formatted accurately', async () => {
  for (const [exposure, result] of [[2.5, '2.5s'], [1, '1s'], [0.3, '0.3s'], [0.8, '0.8s'], [1 / 8000, '1/8000s']] as const) {
    const input = tiff([], [numbers(0x829a, [exposure], 12), numbers(0x8827, [400], 3)]);
    assert.deepEqual(await readCaptureMetadata(blob(jpeg(input))), { status: 'present', settings: `${result} · ISO 400`, details: { exposureTime: exposure, iso: 400 } });
  }
});

test('GPS, thumbnail, XMP, IPTC, ICC, MakerNote and UserComment tags are not parsed', async () => {
  const ignored = (id: number) => ({ ...ascii(id, 'invalid'), type: 999 });
  const input = tiff([...standardIfd, ignored(0x8825), ignored(0x02bc), ignored(0x83bb), ignored(0x8773)],
    [...standardExif, ignored(0x927c), ignored(0x9286), ignored(0xa005)]);
  input.writeUInt32LE(0xfffffff0, 8 + 2 + 7 * 12);
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(input))), expected);
  assert.deepEqual(await readCaptureMetadata(blob(png(input), 'image/png')), expected);
});

test('PNG skips unrelated iCCP, XMP and text chunks including invalid compressed data', async () => {
  const extra = [pngChunk('iCCP', Buffer.from('broken-profile\0\0invalid-zlib')),
    pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<invalid>')),
    pngChunk('tEXt', Buffer.from('DateTimeOriginal\x002000:01:01 00:00:00'))];
  assert.deepEqual(await readCaptureMetadata(blob(png(tiff(), extra), 'image/png')), expected);
});

test('saved JPEG/PNG capture fixtures remain in sync with the generator', async () => {
  for (const extension of ['jpg', 'png']) {
    const data = readFileSync(new URL(`./fixtures/capture-metadata.${extension}`, import.meta.url));
    assert.deepEqual(data, extension === 'jpg' ? jpeg() : png());
    assert.deepEqual(await readCaptureMetadata(blob(data)), expected);
  }
});


test('35mm equivalent is retained independently without changing legacy settings text', async () => {
  const value = await readCaptureMetadata(blob(jpeg(tiff([], [numbers(0xa405, [75], 3), numbers(0x920a, [50])]))));
  assert.deepEqual(value, { status: 'present', settings: '50mm', details: { focalLength: 50, focalLength35mm: 75 } });
  assert.deepEqual(await readCaptureMetadata(blob(jpeg(tiff([], [numbers(0xa405, [75], 3)])))),
    { status: 'present', details: { focalLength35mm: 75 } });
});
