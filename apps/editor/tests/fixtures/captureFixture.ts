import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// base.jpg/base.png are locally generated 640x480 solid images (Windows System.Drawing).
// All EXIF bytes and capture values below are synthetic; no external photos are used.
type Tag = { id: number; type: number; count: number; data: Buffer };

export const ascii = (id: number, value: string): Tag => {
  const data = Buffer.from(`${value}\0`, 'latin1');
  return { id, type: 2, count: data.length, data };
};

export function numbers(id: number, values: number[], type = 5): Tag {
  const size = type === 3 ? 2 : 8;
  const data = Buffer.alloc(values.length * size);
  values.forEach((value, index) => {
    if (type === 3) data.writeUInt16LE(value, index * size);
    else if (type === 12) data.writeDoubleLE(value, index * size);
    else {
      data.writeUInt32LE(Math.round(value * 1000000), index * size);
      data.writeUInt32LE(1000000, index * size + 4);
    }
  });
  return { id, type, count: values.length, data };
}

export const standardIfd = [ascii(0x010f, 'Canon'), ascii(0x0110, 'Canon EOS R6')];
export const standardExif = [
  ascii(0x9003, '2024:02:29 23:45:06'), ascii(0xa434, 'RF50mm F1.8 STM'),
  numbers(0x829d, [2.8]), numbers(0x829a, [1 / 125]),
  numbers(0x8827, [100], 3), numbers(0x920a, [50]),
];

export function tiff(ifd: Tag[] = standardIfd, exif: Tag[] = standardExif): Buffer {
  const exifOffset = 8 + 2 + (ifd.length + 1) * 12 + 4;
  const pointer = Buffer.alloc(4);
  pointer.writeUInt32LE(exifOffset);
  const imageTags = [...ifd, { id: 0x8769, type: 4, count: 1, data: pointer }];
  const dataOffset = exifOffset + 2 + exif.length * 12 + 4;
  const result = Buffer.alloc(dataOffset + [...imageTags, ...exif].reduce((sum, tag) => sum + (tag.data.length > 4 ? tag.data.length : 0), 0));
  result.write('II'); result.writeUInt16LE(42, 2); result.writeUInt32LE(8, 4);
  let next = dataOffset;
  for (const [offset, tags] of [[8, imageTags], [exifOffset, exif]] as const) {
    result.writeUInt16LE(tags.length, offset);
    [...tags].sort((a, b) => a.id - b.id).forEach((tag, index) => {
      const entry = offset + 2 + index * 12;
      result.writeUInt16LE(tag.id, entry);
      result.writeUInt16LE(tag.type, entry + 2);
      result.writeUInt32LE(tag.count, entry + 4);
      if (tag.data.length <= 4) tag.data.copy(result, entry + 8);
      else {
        result.writeUInt32LE(next, entry + 8);
        tag.data.copy(result, next);
        next += tag.data.length;
      }
    });
  }
  return result;
}

export function jpeg(metadata: Buffer | null = tiff()): Buffer {
  const base = readFileSync(new URL('./base.jpg', import.meta.url));
  if (!metadata) return base;
  const header = Buffer.from([0xff, 0xe1, 0, 0, 69, 120, 105, 102, 0, 0]);
  header.writeUInt16BE(metadata.length + 8, 2);
  return Buffer.concat([base.subarray(0, 2), header, metadata, base.subarray(2)]);
}

export function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length); chunk.write(type, 4); data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

export function png(metadata: Buffer | null = tiff(), extraChunks: Buffer[] = []): Buffer {
  const base = readFileSync(new URL('./base.png', import.meta.url));
  return Buffer.concat([base.subarray(0, 33), ...extraChunks,
    ...(metadata ? [pngChunk('eXIf', metadata)] : []), base.subarray(33)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL('./capture-metadata.jpg', import.meta.url), jpeg());
  writeFileSync(new URL('./capture-metadata.png', import.meta.url), png());
}
