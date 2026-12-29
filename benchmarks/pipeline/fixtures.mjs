import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { identity, root, runPowerShell } from './platform.mjs';

export const camera = 'Spec3 Synthetic 01';
export const capture = { make: 'Spec3', model: 'Synthetic 01', dateTime: '2026:01:02 03:04:05', iso: 200, fNumber: 5.6, exposureTime: 1 / 125 };

function exif() {
  const strings = [capture.make, capture.model, capture.dateTime].map(value => value + '\0');
  const ifd0 = 8, exifIfd = ifd0 + 2 + 4 * 12 + 4, data = exifIfd + 2 + 4 * 12 + 4;
  const tiff = Buffer.alloc(data + strings.reduce((sum, item) => sum + item.length, 0) + 16);
  tiff.write('II', 0, 'ascii');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(ifd0, 4);
  let offset = data;
  const ascii = value => {
    const start = offset;
    offset += tiff.write(value, offset, 'ascii');
    return [2, value.length, start];
  };
  const rational = (numerator, denominator) => {
    const start = offset;
    tiff.writeUInt32LE(numerator, offset);
    tiff.writeUInt32LE(denominator, offset + 4);
    offset += 8;
    return [5, 1, start];
  };
  const writeIfd = (index, entries) => {
    tiff.writeUInt16LE(entries.length, index);
    for (const [tag, [type, count, value]] of entries) {
      index += 2;
      tiff.writeUInt16LE(tag, index);
      tiff.writeUInt16LE(type, index + 2);
      tiff.writeUInt32LE(count, index + 4);
      tiff.writeUInt32LE(value, index + 8);
      index += 10;
    }
  };
  writeIfd(ifd0, [[0x10f, ascii(strings[0])], [0x110, ascii(strings[1])], [0x112, [3, 1, 1]], [0x8769, [4, 1, exifIfd]]]);
  writeIfd(exifIfd, [[0x829a, rational(1, 125)], [0x829d, rational(56, 10)], [0x8827, [3, 1, 200]], [0x9003, ascii(strings[2])]]);
  assert.equal(offset, tiff.length);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
  const header = Buffer.from([255, 225, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

export function readCaptureTiff(tiff) {
  const endian = tiff.toString('ascii', 0, 2);
  assert.ok(endian === 'II' || endian === 'MM', 'TIFF byte order');
  const n16 = offset => endian === 'II' ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);
  const n32 = offset => endian === 'II' ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);
  assert.equal(n16(2), 42, 'TIFF magic');
  const get = (ifd, tag, type) => {
    const count = n16(ifd);
    assert.ok(ifd + 2 + count * 12 + 4 <= tiff.length, 'EXIF directory length');
    for (let entry = ifd + 2; entry < ifd + 2 + count * 12; entry += 12) {
      if (n16(entry) !== tag) continue;
      assert.equal(n16(entry + 2), type, 'EXIF value type');
      const items = n32(entry + 4), value = entry + 8;
      if (type === 2) {
        const start = items > 4 ? n32(value) : value;
        assert.ok(items > 0 && start + items <= tiff.length && tiff[start + items - 1] === 0, 'EXIF ASCII value length');
        return tiff.toString('ascii', start, start + items - 1);
      }
      assert.equal(items, 1);
      if (type === 3) return n16(value);
      if (type === 4) return n32(value);
      const offset = n32(value);
      return n32(offset) / n32(offset + 4);
    }
  };
  const ifd0 = n32(4), exifIfd = get(ifd0, 0x8769, 4);
  assert.ok(exifIfd, 'EXIF sub-IFD');
  return { make: get(ifd0, 0x10f, 2), model: get(ifd0, 0x110, 2), dateTime: get(exifIfd, 0x9003, 2),
    iso: get(exifIfd, 0x8827, 3), fNumber: get(exifIfd, 0x829d, 5), exposureTime: get(exifIfd, 0x829a, 5) };
}

export function jpegSize(jpeg) {
  assert.equal(jpeg.readUInt16BE(0), 0xffd8, 'JPEG SOI');
  for (let i = 2; i + 8 < jpeg.length;) {
    assert.equal(jpeg[i++], 255, 'JPEG segment marker');
    while (jpeg[i] === 255) i++;
    const marker = jpeg[i++];
    if (marker === 0xda || marker === 0xd9) break;
    const length = jpeg.readUInt16BE(i);
    assert.ok(length >= 2 && i + length <= jpeg.length, 'JPEG segment length');
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      assert.ok(length >= 8, 'JPEG SOF length');
      return { width: jpeg.readUInt16BE(i + 5), height: jpeg.readUInt16BE(i + 3), bitDepth: jpeg[i + 2] };
    }
    i += length;
  }
  throw new Error('JPEG dimensions are missing');
}

export async function makeFixtures(directory) {
  await mkdir(directory);
  await runPowerShell('make-fixtures.ps1', ['-OutputDirectory', directory]);
  const fixtures = {};
  for (const mp of [12, 24]) {
    const ppm = path.join(root, 'benchmarks', 'fixtures', 'generated', `gradient-${mp}mp.ppm`);
    const plain = await readFile(path.join(directory, `${mp}mp-untagged.jpg`));
    const size = jpegSize(plain);
    assert.equal(size.width * size.height, mp * 1_000_000);
    const file = path.join(directory, `synthetic-${mp}mp.jpg`);
    const firstSegment = plain.readUInt16BE(2) === 0xffe0 ? 4 + plain.readUInt16BE(4) : 2;
    const metadata = exif();
    assert.deepEqual(readCaptureTiff(metadata.subarray(10)), capture);
    await writeFile(file, Buffer.concat([plain.subarray(0, firstSegment), metadata, plain.subarray(firstSegment)]), { flag: 'wx' });
    fixtures[mp] = { file, ...size, ...await identity(file), ppm: await identity(ppm), camera, jpegQuality: 92 };
  }
  return fixtures;
}
