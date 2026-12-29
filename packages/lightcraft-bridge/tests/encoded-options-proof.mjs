import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { proofOutputDirectory } from './proof-paths.mjs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { rgbPng, readRgb16 } from './stage3-fixtures.mjs';

const wasmBytes = await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url));
const wasm = await init({ module_or_path: wasmBytes });
const schema = JSON.parse(await readFile(new URL('../control-schema.json', import.meta.url)));
const base = { format: 'photoframe-lightcraft', version: 2, revision: schema.revision, process: 2, controls: {} };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const out = await proofOutputDirectory('export-options'), results = [];
const baselineDir = process.argv.find(a => a.startsWith('--baseline='))?.slice('--baseline='.length);
let BaselinePhoto;
if (baselineDir) {
  const old = await import(pathToFileURL(resolve(baselineDir, 'baseline.mjs')));
  await old.default({ module_or_path: await readFile(resolve(baselineDir, 'baseline.wasm')) });
  BaselinePhoto = old.LightCraftPhoto;
}

function encoded(photo, settings, options) {
  const output = photo.export_encoded(settings, JSON.stringify(options));
  try {
    const bytes = output.take_bytes();
    assert.equal(output.take_bytes().length, 0);
    assert.equal(photo.cache_bytes(), 0);
    return { width: output.width, height: output.height, bytes };
  } finally { output.free(); }
}
function oldBytes(photo, settings, format, edge) {
  if (format === 'png16') return edge === 2048 ? photo.export_png16(settings, 2048, 2048) : photo.export_png16_original(settings);
  const output = format === 'jpeg' ? photo.export_jpeg_original(settings) : photo.export_tiff16_original(settings);
  try { return output.take_bytes(); } finally { output.free(); }
}
function tiff16(bytes) {
  const b = Buffer.from(bytes), little = b.toString('ascii', 0, 2) === 'II';
  const u16 = p => little ? b.readUInt16LE(p) : b.readUInt16BE(p);
  const u32 = p => little ? b.readUInt32LE(p) : b.readUInt32BE(p);
  assert.equal(u16(2), 42);
  const ifd = u32(4), tags = new Map();
  for (let i = 0; i < u16(ifd); i++) {
    const p = ifd + 2 + i * 12, tag = u16(p), type = u16(p + 2), count = u32(p + 4), size = type === 3 ? 2 : type === 4 ? 4 : 1;
    const offset = count * size <= 4 ? p + 8 : u32(p + 8);
    tags.set(tag, { offset, count, values: Array.from({ length: count }, (_, n) => type === 3 ? u16(offset + n * 2) : type === 4 ? u32(offset + n * 4) : b[offset + n]) });
  }
  const vals = tag => tags.get(tag)?.values;
  assert.equal(u32(ifd + 2 + u16(ifd) * 12), 0);
  assert.deepEqual(vals(258), [16, 16, 16]); assert.equal(vals(277)[0], 3);
  assert.ok([8, 32946].includes(vals(259)[0])); assert.equal(vals(317)[0], 2);
  assert.equal(vals(262)[0], 2); assert.equal(vals(284)?.[0] ?? 1, 1);
  for (const tag of [34665, 34853]) assert.equal(tags.has(tag), false, 'No EXIF/GPS IFD');
  assert.equal(vals(274)?.[0] ?? 1, 1);
  const width = vals(256)[0], height = vals(257)[0], strips = vals(273).map((p, i) => inflateSync(b.subarray(p, p + vals(279)[i])));
  const data = Buffer.concat(strips), samples = new Uint16Array(width * height * 3);
  assert.equal(data.length, samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = little ? data.readUInt16LE(i * 2) : data.readUInt16BE(i * 2);
    samples[i] = (v + (i % (width * 3) >= 3 ? samples[i - 3] : 0)) & 65535;
  }
  const profile = tags.get(34675); assert.ok(profile);
  return { width, height, samples, icc: b.subarray(profile.offset, profile.offset + profile.count) };
}
function jpeg(bytes) {
  const b = Buffer.from(bytes), profiles = []; let dimensions;
  assert.equal(b.readUInt16BE(0), 0xffd8);
  for (let p = 2; p < b.length;) {
    assert.equal(b[p++], 255); const marker = b[p++];
    if (marker === 0xda || marker === 0xd9) break;
    const length = b.readUInt16BE(p), d = b.subarray(p + 2, p + length); p += length;
    assert.notEqual(marker, 0xe1, 'No copied EXIF/XMP metadata');
    if (marker === 0xe2 && d.toString('ascii', 0, 12) === 'ICC_PROFILE\0') profiles[d[12] - 1] = d.subarray(14);
    if (marker === 0xc0) {
      assert.equal(d[0], 8); assert.equal(d[5], 3);
      assert.deepEqual([d[7], d[10], d[13]], [0x11, 0x11, 0x11]);
      dimensions = { width: d.readUInt16BE(3), height: d.readUInt16BE(1) };
    }
  }
  assert.ok(dimensions); assert.ok(profiles.length);
  return { ...dimensions, icc: Buffer.concat(profiles) };
}
function noPngMetadata(bytes) {
  const b = Buffer.from(bytes);
  for (let p = 8; p < b.length;) {
    assert.ok(!['eXIf', 'tEXt', 'iTXt', 'zTXt'].includes(b.toString('ascii', p + 4, p + 8)));
    p += b.readUInt32BE(p) + 12;
  }
}

const inputs = [
  { id: 'ramp', bytes: rgbPng(6000, 32, 16, (x, y) => [3000 + x * 9, 10000 + y * 500, 20000 + x * 4]) },
  { id: 'small', bytes: rgbPng(31, 17, 16, (x, y) => [3000 + x * 911, 10000 + y * 123, 20000 + x * 257]) },
];
if (process.argv.includes('--photos')) {
  for (const [id, path] of [['landscape', 'work/assets/fronalpstock.jpg'], ['large', 'work/large-photo/wide12.png']]) {
    inputs.push({ id, path, bytes: await readFile(path) });
  }
}
let oldApiPairs = 0, invalid = 0;
for (const input of inputs) {
  const sourceSha256 = sha(input.bytes), photo = new LightCraftPhoto(input.bytes), old = BaselinePhoto && new BaselinePhoto(input.bytes);
  try {
    const compositions = input.id === 'ramp' ? [0, 90, 180, 270].flatMap(rotation => [false, true].map(crop => ({ rotation, crop }))) : [{ rotation: 0, crop: false }];
    for (const { rotation, crop } of compositions) {
      const settings = JSON.stringify({ ...base, controls: { 'light.exposure': .37 }, composition: { rotation, flipX: true, flipY: false,
        crop: crop ? { x0: .125, y0: .125, x1: .875, y1: .875 } : { x0: 0, y0: 0, x1: 1, y1: 1 } } });
      for (const maxEdge of [2048, 4096, undefined]) {
        const edge = maxEdge ?? 8192, frame = photo.render_settings(settings, edge, edge);
        let width, height, rgba;
        try { width = frame.width; height = frame.height; rgba = frame.take_rgba(); } finally { frame.free(); }
        assert.ok(width * height <= 12_000_000); assert.ok(Math.max(width, height) <= edge);
        if (input.id === 'small') assert.deepEqual([width, height], [31, 17]);
        const id = `${input.id}-${rotation}-${crop ? 'crop' : 'full'}-${maxEdge ?? 'original'}`;
        const options = maxEdge === undefined ? {} : { maxEdge };
        const png = encoded(photo, settings, { format: 'png16', ...options }), deep = readRgb16(png.bytes);
        assert.deepEqual([png.width, png.height], [width, height]); noPngMetadata(png.bytes);
        assert.ok(deep.samples.some(v => v % 257 !== 0), 'Engine deep U16 precision must survive');
        assert.equal(deep.icc.toString('ascii', 36, 40), 'acsp');
        await writeFile(join(out, id + '.png'), png.bytes, { flag: 'wx' });
        const row = { id, inputSha256: sourceSha256, settings: JSON.parse(settings), maxEdge: maxEdge ?? null, width, height,
          files: { png: { sha256: sha(png.bytes), bytes: png.bytes.length } } };
        for (const format of ['jpeg', 'tiff16']) {
          const start = performance.now(), result = encoded(photo, settings, { format, ...options });
          const decoded = format === 'jpeg' ? jpeg(result.bytes) : tiff16(result.bytes);
          assert.deepEqual([result.width, result.height, decoded.width, decoded.height], [width, height, width, height]);
          assert.deepEqual(decoded.icc, deep.icc);
          if (format === 'tiff16') assert.deepEqual(decoded.samples, deep.samples);
          const extension = format === 'jpeg' ? 'jpg' : 'tif';
          await writeFile(join(out, id + '.' + extension), result.bytes, { flag: 'wx' });
          row.files[extension] = { sha256: sha(result.bytes), bytes: result.bytes.length, milliseconds: performance.now() - start };
          if (maxEdge === undefined) {
            assert.deepEqual(result.bytes, oldBytes(photo, settings, format)); oldApiPairs++;
            if (old) { assert.deepEqual(result.bytes, oldBytes(old, settings, format)); oldApiPairs++; }
          }
          if (format === 'jpeg') assert.deepEqual(encoded(photo, settings, { format, ...options, quality: 95 }).bytes, result.bytes);
        }
        if (maxEdge === undefined || maxEdge === 2048 && width * height <= 4_000_000) {
          assert.deepEqual(png.bytes, oldBytes(photo, settings, 'png16', maxEdge)); oldApiPairs++;
          if (old) { assert.deepEqual(png.bytes, oldBytes(old, settings, 'png16', maxEdge)); oldApiPairs++; }
        }
        // Current defaults are U8; deep output remains within one quantization code.
        for (let i = 0; i < deep.samples.length; i++) assert.ok(Math.abs(rgba[Math.floor(i / 3) * 4 + i % 3] - Math.round(deep.samples[i] / 257)) <= 1);
        results.push(row);
      }
    }
    const plain = JSON.stringify(base), expected = encoded(photo, plain, { format: 'jpeg', maxEdge: 2048 }).bytes;
    const bad = ['{}', 'null', '[]', '["jpeg"]', '["jpeg",2048,95]', '"jpeg"', '{"format":"jpg"}', '{"format":"JPEG"}', '{"format":null}', '{"format":1}', '{"format":true}', '{"format":[]}', '{"format":{}}', '{"format":{"jpeg":null}}', '{"format":"jpeg","extra":1}',
      '{"format":"jpeg","format":"png16"}', '{"format":"jpeg","maxEdge":2048,"maxEdge":4096}'];
    for (const key of ['maxEdge', 'quality']) for (const value of ['null', '"95"', 'true', '[]', '{}', 'NaN', 'Infinity', '-Infinity', '1e400', '1.0', '-1', '0', '0.5', key === 'quality' ? '101' : '8193']) bad.push(`{"format":"jpeg","${key}":${value}}`);
    for (const format of ['png16', 'tiff16']) bad.push(JSON.stringify({ format, quality: 95 }));
    for (const options of bad) {
      const warm = photo.render_settings(plain, 32, 32); warm.free();
      assert.throws(() => photo.export_encoded(plain, options), options); assert.equal(photo.cache_bytes(), 0); invalid++;
      assert.deepEqual(encoded(photo, plain, { format: 'jpeg', maxEdge: 2048 }).bytes, expected);
    }
    assert.throws(() => photo.export_encoded('{}', '{"format":"jpeg"}')); assert.equal(photo.cache_bytes(), 0);
    if (input.id === 'ramp' || input.id === 'small') {
      const qualities = [];
      for (const quality of [1, 50, 95, 100]) {
        const result = encoded(photo, plain, { format: 'jpeg', quality, maxEdge: 2048 }); jpeg(result.bytes);
        const id = `${input.id}-quality-${quality}`; await writeFile(join(out, id + '.jpg'), result.bytes, { flag: 'wx' });
        qualities.push({ quality, sha256: sha(result.bytes), bytes: result.bytes.length });
      }
      assert.equal(new Set(qualities.map(q => q.sha256)).size, 4);
      results.push({ id: input.id + '-qualities', qualities });
    }
    assert.equal(sha(input.bytes), sourceSha256);
    if (input.path) assert.equal(sha(await readFile(input.path)), sourceSha256);
  } finally { photo.free(); old?.free(); }
}
for (const side of [8192, 8193]) {
  const photo = new LightCraftPhoto(rgbPng(side, 1, 8, () => [50, 100, 150]));
  try {
    for (const format of ['jpeg', 'png16', 'tiff16']) {
      if (side === 8192) assert.equal(encoded(photo, JSON.stringify(base), { format }).width, side);
      else { assert.throws(() => photo.export_encoded(JSON.stringify(base), JSON.stringify({ format })), /8192/); assert.equal(photo.cache_bytes(), 0); }
      assert.equal(encoded(photo, JSON.stringify(base), { format, maxEdge: 4096 }).width, 4096);
      if (side === 8193) {
        const cropped = JSON.stringify({ ...base, composition: { rotation: 90, flipX: false, flipY: false,
          crop: { x0: 0, y0: 0, x1: 1, y1: .5 } } });
        const output = encoded(photo, cropped, { format });
        assert.deepEqual([output.width, output.height], [1, 4096]);
      }
    }
  } finally { photo.free(); }
}
// Legacy WASM accepts PNG input up to 24 MP. U16 output has a separate budget.
const accepted = new LightCraftPhoto(rgbPng(4000, 3001, 8, () => [50, 100, 150]));
try { assert.deepEqual([accepted.width, accepted.height], [4000, 3001]); }
finally { accepted.free(); }
const overBudget = rgbPng(6000, 4001, 8, () => [50, 100, 150]);
assert.throws(() => new LightCraftPhoto(overBudget), /2,400/);
const recovered = new LightCraftPhoto(inputs[1].bytes);
try {
  for (const format of ['jpeg', 'png16', 'tiff16']) for (const maxEdge of [1, 8192]) {
    const result = encoded(recovered, JSON.stringify(base), { format, maxEdge });
    assert.ok(result.width <= Math.min(maxEdge, 31)); assert.ok(result.height <= Math.min(maxEdge, 17));
  }
} finally { recovered.free(); }
const report = { status: 'PASS', wasmSha256: sha(wasmBytes), baselineWasmSha256: baselineDir ? sha(await readFile(resolve(baselineDir, 'baseline.wasm'))) : null,
  oldApiPairs, invalid, cacheBytes: 0, wasmBytes: wasm.memory.buffer.byteLength, results };
await writeFile(join(out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: 'PASS', conditions: results.length, oldApiPairs, invalid, output: out }));
