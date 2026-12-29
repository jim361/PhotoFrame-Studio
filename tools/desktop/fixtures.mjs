// Deterministic, synthetic input for testing multi-chunk saves. Never uses user photos.
import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { resolve, join } from 'node:path';
const dir = resolve(process.argv[2] ?? 'work/desktop-qa/한글 저장');
await mkdir(dir, { recursive: true });
const crc = bytes => {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length); out.write(type, 4); data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, -4)), out.length - 4); return out;
};
const width = 1600, height = 1200, rows = Buffer.alloc(height * (width * 3 + 1));
let seed = 361;
for (let y = 0; y < height; y++) for (let x = 1; x <= width * 3; x++) {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  rows[y * (width * 3 + 1) + x] = seed & 255;
}
const header = Buffer.alloc(13);
header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
  chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
const path = join(dir, '큰 합성 사진.png');
await writeFile(path, png, { flag: 'wx' });
console.log(JSON.stringify({ path, width, height, bytes: png.length }));
