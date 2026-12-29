import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { decodeFrame16PhotoPng } from '../src/frame16Png.ts';
import { frame16SrgbProfile } from '../src/frame16Profile.ts';

const chunk = (type: string, data: Uint8Array) => {
  const result = Buffer.alloc(data.length + 12); result.writeUInt32BE(data.length); result.write(type, 4, 4); result.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, -4)) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4); return result;
};
function png(raw: Uint8Array, profile = frame16SrgbProfile, headerPatch?: (header: Buffer) => void, extra?: Buffer) {
  const head = Buffer.alloc(13); head.writeUInt32BE(2); head.writeUInt32BE(2, 4); head[8] = 16; head[9] = 2; headerPatch?.(head);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('iCCP', Buffer.concat([Buffer.from('sRGB\0\0'), deflateSync(profile)])), ...(extra ? [extra] : []),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('all PNG filters reconstruct full 16-bit samples including byte carries', async () => {
  const values = Uint16Array.of(1, 256, 1023, 4095, 65535, 30001, 9, 257, 2047, 60000, 255, 3);
  const raw = Buffer.alloc(26), unfiltered = Buffer.alloc(24);
  values.forEach((v, i) => unfiltered.writeUInt16BE(v, i * 2));
  for (let filter = 0; filter <= 4; filter++) {
    for (let y = 0; y < 2; y++) {
      raw[y * 13] = filter;
      for (let x = 0; x < 12; x++) {
        const a = x >= 6 ? unfiltered[y * 12 + x - 6] : 0, b = y ? unfiltered[x] : 0, c = y && x >= 6 ? unfiltered[x - 6] : 0;
        const p = a + b - c, distances = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        const paeth = [a, b, c][distances.indexOf(Math.min(...distances))];
        raw[y * 13 + x + 1] = (unfiltered[y * 12 + x] - [0, a, b, Math.floor((a + b) / 2), paeth][filter] + 256) & 255;
      }
    }
    assert.deepEqual((await decodeFrame16PhotoPng(png(raw))).samples, values);
  }
});

test('rejects CRC damage, foreign ICC, 8-bit, dimensions, unknown chunks and inflated overflow', async () => {
  const valid = png(Buffer.alloc(26)), damaged = Buffer.from(valid); damaged[16] ^= 1;
  const foreign = frame16SrgbProfile.slice(); foreign[80] ^= 1;
  for (const bytes of [damaged, valid.subarray(0, -1), png(Buffer.alloc(26), foreign), png(Buffer.alloc(26), undefined, h => { h[8] = 8; }),
    png(Buffer.alloc(26), undefined, h => h.writeUInt32BE(8193)), png(Buffer.alloc(26), undefined, undefined, chunk('tEXt', Buffer.from('x\0y'))),
    png(Buffer.alloc(27)), png(Buffer.alloc(25)), png(Buffer.from([5, ...Array(25).fill(0)]))]) {
    await assert.rejects(decodeFrame16PhotoPng(bytes));
  }
  await assert.rejects(decodeFrame16PhotoPng(valid, AbortSignal.abort()), { name: 'AbortError' });
});

test('decode errors release each owned buffer and do not transfer samples', async () => {
  const icc = frame16SrgbProfile.byteLength;
  for (const [raw, samplesAllocated] of [[Buffer.alloc(25), false], [Buffer.alloc(26, 5), true]] as const) {
    const events: unknown[][] = [];
    await assert.rejects(decodeFrame16PhotoPng(png(raw), undefined, (...event) => {
      events.push(event);
      throw new Error('observer failure');
    }), { message: '고정 정밀 엔진의 RGB16 sRGB PNG 출력을 확인할 수 없습니다.' });
    assert.deepEqual(events, [
      ['inflate-icc', 'acquire', icc], ['inflate-icc', 'release', icc], ['inflate-raw', 'acquire', 26],
      ...(samplesAllocated ? [['decoded-samples', 'acquire', 24], ['decoded-samples', 'release', 24]] : []),
      ['inflate-raw', 'release', 26],
    ]);
  }
});
