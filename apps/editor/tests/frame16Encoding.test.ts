import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { encodeFrame16, encodeFrame16Bands } from '../src/frame16Encoding.ts';
import { frame16SrgbProfile } from '../src/frame16Profile.ts';

const width = 257;
const height = 2;
const backing = Uint16Array.from({ length: width * height * 3 + 2 }, (_, i) => (i * 137 + 1) % 65536);
const image = { width, height, samples: backing.subarray(1, -1) };

test('PNG16 writes opaque RGB samples, valid chunk CRCs and the fixed ICC even with metadata omitted', async () => {
  const png = await encodeFrame16(image, 'frame-png16');
  assert.equal(png.type, 'image/png');
  const bytes = Buffer.from(await png.arrayBuffer());
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const chunks = new Map<string, Buffer[]>();
  for (let start = 8; start < bytes.length;) {
    const end = start + 8 + bytes.readUInt32BE(start);
    assert.ok(end + 4 <= bytes.length);
    const type = bytes.toString('ascii', start + 4, start + 8);
    const data = bytes.subarray(start + 8, end);
    assert.equal(crc32(bytes.subarray(start + 4, end)), bytes.readUInt32BE(end), type);
    chunks.set(type, [...(chunks.get(type) ?? []), data]);
    start = end + 4;
  }
  assert.deepEqual([...chunks.keys()], ['IHDR', 'iCCP', 'IDAT', 'IEND']);
  const [header] = chunks.get('IHDR')!;
  assert.equal(header.readUInt32BE(0), width);
  assert.equal(header.readUInt32BE(4), height);
  assert.deepEqual([...header.subarray(8)], [16, 2, 0, 0, 0]);
  const [iccp] = chunks.get('iCCP')!;
  const method = iccp.indexOf(0) + 1;
  assert.ok(method > 1);
  assert.equal(iccp[method], 0);
  assert.deepEqual(inflateSync(iccp.subarray(method + 1)), Buffer.from(frame16SrgbProfile));
  const pixels = inflateSync(Buffer.concat(chunks.get('IDAT')!));
  const rowBytes = width * 6 + 1;
  assert.equal(pixels.length, height * rowBytes);
  const decoded: number[] = [];
  for (let row = 0; row < height; row++) {
    assert.equal(pixels[row * rowBytes], 0);
    for (let col = 0; col < width * 3; col++) decoded.push(pixels.readUInt16BE(row * rowBytes + 1 + 2 * col));
  }
  assert.deepEqual(decoded, [...image.samples]);
});

test('TIFF16 writes one little-endian RGB strip and the fixed ICC even with metadata omitted', async () => {
  const tiff = await encodeFrame16(image, 'frame-tiff16', { policy: 'omit' });
  assert.equal(tiff.type, 'image/tiff');
  const bytes = Buffer.from(await tiff.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString('hex'), '49492a00');
  const start = bytes.readUInt32LE(4);
  const fields = new Map<number, number>();
  for (let i = 0; i < bytes.readUInt16LE(start); i++) {
    const entry = start + 2 + 12 * i;
    fields.set(bytes.readUInt16LE(entry), entry + 8);
  }
  const short = (tag: number) => bytes.readUInt16LE(fields.get(tag)!);
  const long = (tag: number) => bytes.readUInt32LE(fields.get(tag)!);
  assert.equal(long(256), width);
  assert.equal(long(257), height);
  assert.deepEqual([0, 2, 4].map(offset => bytes.readUInt16LE(long(258) + offset)), [16, 16, 16]);
  assert.equal(short(259), 1);
  assert.equal(short(262), 2);
  assert.equal(short(277), 3);
  assert.equal(long(278), height);
  assert.equal(long(279), image.samples.length * 2);
  assert.equal(short(284), 1);
  assert.ok(!fields.has(338) && !fields.has(34665)); // No alpha or ExifIFD.
  const iccSize = bytes.readUInt32LE(fields.get(34675)! - 4);
  assert.deepEqual(bytes.subarray(long(34675), long(34675) + iccSize), Buffer.from(frame16SrgbProfile));
  const strip = long(273);
  assert.equal(strip + long(279), bytes.length);
  assert.deepEqual(Array.from(image.samples, (_, i) => bytes.readUInt16LE(strip + 2 * i)), [...image.samples]);
});

test('invalid dimensions, sample layout and format are rejected before encoding', async () => {
  for (const [width, height] of [[0, 1], [-1, 1], [1.5, 1], [1, NaN], [16_385, 1], [1, 16_385], [16_000, 8001]]) {
    await assert.rejects(encodeFrame16({ ...image, width, height }, 'frame-tiff16'), RangeError);
  }
  for (const samples of [new Uint16Array(2), new Uint16Array(4), new Int16Array(3), [1, 2, 3], Object.create(Uint16Array.prototype)]) {
    await assert.rejects(encodeFrame16({ width: 1, height: 1, samples }, 'frame-png16'), TypeError);
  }
  await assert.rejects(encodeFrame16(image, 'jpeg' as 'frame-png16'), TypeError);
});

test('both encoders consume bounded bands in order and preserve samples across an uneven strip boundary', async () => {
  const width = 16_384, height = 9, stride = 3 * width;
  const image = { width, height, samples: Uint16Array.from({ length: stride * height }, (_, i) => (i * 239 + 103) & 65535) };
  for (const format of ['frame-png16', 'frame-tiff16'] as const) {
    const bands: [number, number][] = [];
    const output = await encodeFrame16Bands(width, height, (top, rows) => {
      bands.push([top, rows]);
      return image.samples.subarray(top * stride, (top + rows) * stride);
    }, format);
    assert.deepEqual(bands, [[0, 4], [4, 4], [8, 1]]);
    assert.deepEqual(await output.arrayBuffer(), await (await encodeFrame16(image, format)).arrayBuffer());
    await assert.rejects(encodeFrame16Bands(width, height, () => new Uint16Array(0), format), /RGB Uint16Array/);
  }
});

test('pre-aborted formats and an in-flight PNG reject with the abort reason', async () => {
  const reason = new Error('cancel frame');
  for (const format of ['frame-png16', 'frame-tiff16'] as const) {
    await assert.rejects(encodeFrame16(image, format, undefined, AbortSignal.abort(reason)), error => error === reason);
  }
  const controller = new AbortController();
  const pending = encodeFrame16(image, 'frame-png16', undefined, controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

test('PNG abort after scanline production starts cancels the reader and rejects instead of returning a Blob', async t => {
  const controller = new AbortController();
  const reason = new Error('cancel frame pixels');
  const cancel = t.mock.method(ReadableStreamDefaultReader.prototype, 'cancel');
  const samples = image.samples.slice();
  const length = samples.length;
  let checks = 0;
  Object.defineProperty(samples, 'length', {
    get() {
      // The first check is validation; the second is the first scanline pull.
      if (++checks === 2) queueMicrotask(() => controller.abort(reason));
      return length;
    },
  });
  await assert.rejects(encodeFrame16({ ...image, samples }, 'frame-png16', undefined, controller.signal), error => error === reason);
  assert.ok(cancel.mock.calls.some(call => call.arguments[0] === reason));
});
