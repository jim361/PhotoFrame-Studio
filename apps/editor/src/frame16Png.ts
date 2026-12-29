import { frame16BandRows, frame16Limits, frame16MemoryPlan, observeFrame16, yieldFrame16 } from './frame16Resources.ts';
import type { Frame16BufferObserver } from './frame16Resources.ts';
import type { Frame16Photo } from './frame16.ts';
import { frame16SrgbProfile } from './frame16Profile.ts';

const invalid = () => new Error('고정 정밀 엔진의 RGB16 sRGB PNG 출력을 확인할 수 없습니다.');
const table = Uint32Array.from({ length: 256 }, (_, byte) => {
  let n = byte;
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n >>> 0;
});
async function crc(bytes: Uint8Array, signal?: AbortSignal) {
  let n = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    if (i && i % 65536 === 0) await yieldFrame16(signal);
    n = table[(n ^ bytes[i]) & 255] ^ (n >>> 8);
  }
  return (n ^ 0xffffffff) >>> 0;
}

async function inflate(bytes: Uint8Array<ArrayBuffer>[], expected: number, label: 'inflate-icc' | 'inflate-raw',
  signal?: AbortSignal, observe?: Frame16BufferObserver) {
  signal?.throwIfAborted();
  const reader = new Blob(bytes).stream().pipeThrough(new DecompressionStream('deflate'), { signal }).getReader();
  let output: Uint8Array<ArrayBuffer> | undefined;
  let offset = 0;
  try {
    output = new Uint8Array(expected);
    if (observe) observeFrame16(observe, label, 'acquire', output.byteLength);
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (offset + value.length > expected) throw invalid();
      output.set(value, offset); offset += value.length;
    }
    if (offset !== expected) throw invalid();
  } catch (error) {
    if (observe && output) observeFrame16(observe, label, 'release', output.byteLength);
    throw error;
  } finally { try { await reader.cancel(); } catch { /* Preserve the original decode/abort error. */ } reader.releaseLock(); }
  return output;
}

/** Only fixed engine output. Borrows encoded bytes and transfers decoded samples on success. */
export async function decodeFrame16PhotoPng(
  bytes: Uint8Array<ArrayBuffer>, signal?: AbortSignal, observe?: Frame16BufferObserver,
): Promise<Frame16Photo> {
  signal?.throwIfAborted();
  if (!(bytes instanceof Uint8Array) || bytes.length < 45 || bytes.length > frame16Limits.legacyPngBytes
    || ![137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), data: Uint8Array<ArrayBuffer>[] = [];
  let width = 0, height = 0, profile = false, ended = false, offset = 8, chunks = 0;
  while (offset < bytes.length) {
    signal?.throwIfAborted();
    if (++chunks > 65536 || offset + 12 > bytes.length) throw invalid();
    const length = view.getUint32(offset), end = offset + length + 12;
    if (end > bytes.length || length > 0x7fffffff) throw invalid();
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (view.getUint32(end - 4) !== await crc(bytes.subarray(offset + 4, end - 4), signal)) throw invalid();
    const part = bytes.subarray(offset + 8, end - 4);
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw invalid();
      width = view.getUint32(offset + 8); height = view.getUint32(offset + 12);
      frame16MemoryPlan(width, height, width, height, bytes.length);
      if (part[8] !== 16 || part[9] !== 2 || part[10] || part[11] || part[12]) throw invalid();
    } else if (!width) throw invalid();
    else if (type === 'iCCP') {
      if (profile || data.length || length > 65536) throw invalid();
      const zero = part.indexOf(0);
      if (zero < 1 || zero > 79 || part[zero + 1] !== 0) throw invalid();
      const icc = await inflate([part.subarray(zero + 2)], frame16SrgbProfile.length, 'inflate-icc', signal, observe);
      try {
        if (!icc.every((v, i) => v === frame16SrgbProfile[i])) throw invalid();
        profile = true;
      } finally {
        if (observe) observeFrame16(observe, 'inflate-icc', 'release', icc.byteLength);
      }
    } else if (type === 'IDAT') {
      if (!profile) throw invalid();
      data.push(part);
    } else if (type === 'IEND') {
      if (length || !data.length || end !== bytes.length) throw invalid();
      ended = true;
    } else throw invalid(); // fixed encoder emits only IHDR/iCCP/IDAT/IEND
    offset = end;
  }
  if (!ended) throw invalid();
  const stride = width * 6, raw = await inflate(data, (stride + 1) * height, 'inflate-raw', signal, observe);
  let samples: Uint16Array<ArrayBuffer> | undefined;
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  try {
    samples = new Uint16Array(width * height * 3);
    if (observe) observeFrame16(observe, 'decoded-samples', 'acquire', samples.byteLength);
    const bandRows = frame16BandRows(width);
    for (let y = 0; y < height; y++) {
      if (y % bandRows === 0) await yieldFrame16(signal);
      signal?.throwIfAborted();
      const start = y * (stride + 1) + 1, filter = raw[start - 1];
      if (filter > 4) throw invalid();
      for (let x = 0; x < stride; x++) {
        const a = x >= 6 ? raw[start + x - 6] : 0, b = y ? raw[start + x - stride - 1] : 0;
        const c = y && x >= 6 ? raw[start + x - stride - 7] : 0;
        raw[start + x] += filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : filter === 4 ? paeth(a, b, c) : 0;
      }
      for (let x = 0; x < stride; x += 2) samples[y * width * 3 + x / 2] = raw[start + x] * 256 + raw[start + x + 1];
    }
  } catch (error) {
    if (observe && samples) observeFrame16(observe, 'decoded-samples', 'release', samples.byteLength);
    throw error;
  } finally {
    if (observe) observeFrame16(observe, 'inflate-raw', 'release', raw.byteLength);
  }
  if (observe) observeFrame16(observe, 'decoded-samples', 'transfer', samples.byteLength);
  return { width, height, samples, colorSpace: 'srgb' };
}
