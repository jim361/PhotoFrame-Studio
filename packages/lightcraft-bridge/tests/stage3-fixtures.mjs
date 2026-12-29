// Procedural test pixels only; no photo downloads or user inputs.
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';

function chunk(kind, data) {
  const body = Buffer.concat([Buffer.from(kind), data]);
  let crc = 0xffffffff;
  for (const byte of body) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

export function rgbPng(width, height, depth, sample) {
  const header = Buffer.alloc(13), bytes = depth / 8, stride = width * 3 * bytes;
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = depth; header[9] = 2;
  const scan = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const rgb = sample(x, y), p = y * (stride + 1) + 1 + x * 3 * bytes;
    for (let c = 0; c < 3; c++) if (depth === 16) scan.writeUInt16BE(rgb[c], p + c * 2); else scan[p + c] = rgb[c];
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(scan)), chunk('IEND', Buffer.alloc(0))]);
}

// Decode PNG row filters independently of the renderer to inspect exact U16 codes.
export function readRgb16(bytes) {
  const b = Buffer.from(bytes), width = b.readUInt32BE(16), height = b.readUInt32BE(20), stride = width * 6, idat = [];
  assert.equal(b[24], 16); assert.equal(b[25], 2);
  let icc;
  for (let p = 8; p < b.length;) {
    const n = b.readUInt32BE(p), kind = b.toString('ascii', p + 4, p + 8), data = b.subarray(p + 8, p + 8 + n);
    if (kind === 'IDAT') idat.push(data);
    if (kind === 'iCCP') { const end = data.indexOf(0); assert.equal(data[end + 1], 0); icc = inflateSync(data.subarray(end + 2)); }
    p += n + 12;
  }
  const scan = inflateSync(Buffer.concat(idat)), out = Buffer.alloc(stride * height);
  assert.equal(scan.length, (stride + 1) * height);
  const paeth = (a, b, c) => { const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c); return x <= y && x <= z ? a : y <= z ? b : c; };
  for (let y = 0; y < height; y++) for (let x = 0; x < stride; x++) {
    const i = y * stride + x, filter = scan[y * (stride + 1)], a = x >= 6 ? out[i - 6] : 0, b = y ? out[i - stride] : 0, c = y && x >= 6 ? out[i - stride - 6] : 0;
    assert.ok(filter <= 4);
    out[i] = (scan[y * (stride + 1) + x + 1] + [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter]) & 255;
  }
  const samples = new Uint16Array(width * height * 3);
  for (let i = 0; i < samples.length; i++) samples[i] = out.readUInt16BE(i * 2);
  return { width, height, samples, icc };
}
