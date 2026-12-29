import assert from 'node:assert/strict';
import test from 'node:test';
import { readCaptureMetadata } from '../src/captureMetadata.ts';
import { encodeFrame16 } from '../src/frame16Encoding.ts';
import type { Frame16MetadataOptions } from '../src/frame16Metadata.ts';

const image = { width: 2, height: 1, samples: Uint16Array.of(0, 1, 256, 257, 258, 65535) };
const formats = ['frame-png16', 'frame-tiff16'] as const;
const original = {
  status: 'present' as const, date: 'Display date', camera: 'Display camera', settings: 'Display settings', lens: 'Prime 35mm',
  details: { make: 'AC', model: 'Cam A', dateTime: '2024:02:29 15:27:43', iso: 400, exposureTime: 1 / 8000, fNumber: 2.8, focalLength: 35.5, focalLength35mm: 50 },
  gps: 'private coordinates', makerNote: 'private note', thumbnail: 'private thumbnail',
  width: 6000, height: 4000, orientation: 8,
};

async function exifBytes(blob: Blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  if (blob.type === 'image/tiff') return bytes;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 8 + size;
    assert.ok(end + 4 <= bytes.length);
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'eXIf') return bytes.subarray(offset + 8, end);
    offset = end + 4;
  }
}

function directory(bytes: Buffer, offset: number) {
  const count = bytes.readUInt16LE(offset);
  const fields = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    fields.set(bytes.readUInt16LE(entry), entry + 8);
  }
  assert.deepEqual([...fields.keys()], [...fields.keys()].sort((a, b) => a - b));
  assert.equal(bytes.readUInt32LE(offset + 2 + count * 12), 0);
  return fields;
}

test('both outputs round-trip the capture allowlist and generate fresh EXIF geometry', async () => {
  for (const format of formats) {
    const options = { policy: 'original-capture' as const, original, caption: 'Private caption', overrides: { lens: 'Edited lens' } };
    const blob = await encodeFrame16(image, format, options);
    const parsed = await readCaptureMetadata(blob);
    assert.deepEqual(parsed, {
      status: 'present', date: '2024.02.29 15:27', camera: 'AC Cam A', lens: 'Prime 35mm',
      settings: 'f/2.8 · 1/8000s · ISO 400 · 35.5mm',
      details: { make: 'AC', model: 'Cam A', dateTime: '2024:02:29 15:27:43', iso: 400, exposureTime: 1 / 8000, fNumber: 2.8, focalLength: 35.5 },
    });
    const bytes = (await exifBytes(blob))!;
    assert.equal(bytes.subarray(0, 4).toString('hex'), '49492a00');
    const primary = directory(bytes, bytes.readUInt32LE(4));
    const exif = directory(bytes, bytes.readUInt32LE(primary.get(0x8769)!));
    assert.equal(bytes.readUInt16LE(primary.get(0x0112)!), 1);
    assert.equal(bytes.readUInt16LE(exif.get(0xa001)!), 1);
    assert.equal(bytes.readUInt32LE(exif.get(0xa002)!), image.width);
    assert.equal(bytes.readUInt32LE(exif.get(0xa003)!), image.height);
    assert.deepEqual([...exif.keys()], [0x829a, 0x829d, 0x8827, 0x9000, 0x9003, 0x920a, 0xa001, 0xa002, 0xa003, 0xa434]);
    for (const forbidden of [0x010e, 0x013b, 0x0201, 0x0202, 0x8825, 0x927c]) assert.ok(!primary.has(forbidden));
    assert.doesNotMatch(bytes.toString('ascii'), /Display|Private|Edited|private/);
  }
});

test('metadata is omitted by default and explicitly, even when original capture data is supplied', async () => {
  for (const format of formats) {
    for (const options of [undefined, { policy: 'omit' as const, original }]) {
      const blob = await encodeFrame16(image, format, options);
      const bytes = await exifBytes(blob);
      if (format === 'frame-png16') assert.equal(bytes, undefined);
      else {
        const fields = directory(bytes!, bytes!.readUInt32LE(4));
        for (const tag of [0x010f, 0x0110, 0x0112, 0x8769]) assert.ok(!fields.has(tag));
      }
      assert.deepEqual(await readCaptureMetadata(blob), { status: 'missing' });
    }
  }
});

test('unsupported text and invalid or absent capture details do not become EXIF values', async () => {
  const cases = [
    { ...original, status: 'unreadable' as const },
    { ...original, lens: '렌즈', details: { make: '카메라', model: 'Cam\0A', dateTime: '2024:02:30 15:27:43' } },
    { ...original, lens: 'Lens\u200b', details: { make: '카메라', model: 'Modèle', iso: 65535, exposureTime: 1e-20 } },
    { ...original, lens: undefined, details: undefined },
    undefined,
  ];
  for (const original of cases) {
    const blob = await encodeFrame16(image, 'frame-png16', { policy: 'original-capture', original });
    assert.deepEqual(await readCaptureMetadata(blob), { status: 'missing' });
    const bytes = (await exifBytes(blob))!;
    const primary = directory(bytes, bytes.readUInt32LE(4));
    assert.deepEqual([...primary.keys()], [0x0112, 0x8769]);
    const exif = directory(bytes, bytes.readUInt32LE(primary.get(0x8769)!));
    assert.deepEqual([...exif.keys()], [0x9000, 0xa001, 0xa002, 0xa003]);
  }
});

test('unknown and missing explicit policy values fail in both formats', async () => {
  for (const format of formats) {
    for (const options of [null, {}, { policy: 'copy' }]) {
      await assert.rejects(encodeFrame16(image, format, options as Frame16MetadataOptions), TypeError);
    }
  }
});
