import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { applyFilmLook } from '../../../apps/editor/src/filmLook.ts';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { readRgb16, rgbPng } from './stage3-fixtures.mjs';

const read = path => readFile(new URL(path, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(await read('../../../benchmarks/fixtures/golden-manifest.json'));
const schema = JSON.parse(await read('../control-schema.json'));
assert.equal(sha(await read('../../../' + manifest.source.path)), manifest.source.sha256);
const tables = Object.entries(manifest.files).filter(([name]) => name.startsWith('table-'));
assert.equal(tables.length, 6);
for (const [name, { bytes, sha256 }] of tables) {
  const table = await read(`../assets/${name}`);
  assert.equal(table.length, bytes);
  assert.equal(sha(table), sha256);
}

await init({ module_or_path: await read('../pkg/lightcraft_bridge_bg.wasm') });
const width = 127, height = 89;
const settings = JSON.stringify({ format: 'photoframe-lightcraft', version: 2, revision: schema.revision,
  process: schema.process, controls: { 'light.exposure': .37 } });
const source = rgbPng(width, height, 16, (x, y) => [
  (x * 1091 + y * 107) & 65535, (x * 751 + y * 1451) & 65535, (x * 2411 + y * 391) & 65535,
]);
const photo = new LightCraftPhoto(source);

function rgba(look) {
  const frame = photo.render_settings(settings, width, height);
  try {
    if (look) frame.apply_look(look);
    const sampled = frame.sample_rgba(257);
    const pixels = frame.take_rgba();
    const stride = Math.max(1, Math.ceil(pixels.length / 4 / 257)) * 4;
    const expected = [];
    for (let i = 0; i < pixels.length; i += stride) expected.push(...pixels.subarray(i, i + 4));
    assert.deepEqual(sampled, Uint8Array.from(expected));
    assert.equal(frame.sample_rgba(257).length, 0);
    return pixels;
  } finally { frame.free(); }
}

function rgb16(look) {
  const rendered = photo.export_rgb16(settings, width, look);
  try {
    assert.deepEqual([rendered.width, rendered.height], [width, height]);
    const samples = rendered.take_samples();
    assert.equal(samples.length, width * height * 3);
    assert.equal(rendered.take_samples().length, 0);
    return samples;
  } finally { rendered.free(); }
}

function encoded(format, look) {
  const options = JSON.stringify({ format });
  const result = look === undefined ? photo.export_encoded(settings, options) : photo.export_encoded_look(settings, options, look);
  try {
    assert.deepEqual([result.width, result.height], [width, height]);
    return result.take_bytes();
  } finally { result.free(); }
}

try {
  const baseline8 = rgba(), baseline16 = rgb16('');
  assert.deepEqual(readRgb16(encoded('png16')).samples, baseline16);
  for (const format of ['jpeg', 'png16', 'tiff16']) assert.deepEqual(encoded(format, ''), encoded(format));
  for (const [name] of tables) {
    const id = name.slice('table-'.length, -'.f32le'.length);
    for (const strength of [0, 37, 100]) {
      const look = { id, strength }, json = JSON.stringify(look);
      const expected8 = baseline8.slice(), expected16 = baseline16.slice();
      await applyFilmLook(expected8, 4, look);
      await applyFilmLook(expected16, 3, look);
      assert.deepEqual(rgba(json), expected8, `${id} ${strength}% RGBA8`);
      assert.deepEqual(rgb16(json), expected16, `${id} ${strength}% RGB16`);
      assert.deepEqual(readRgb16(encoded('png16', json)).samples, expected16, `${id} ${strength}% PNG16`);
      if (strength === 0) {
        for (const format of ['jpeg', 'png16', 'tiff16']) assert.deepEqual(encoded(format, json), encoded(format));
      }
    }
  }
  const look = '{"id":"amber-fade-v1","strength":100}';
  for (const format of ['jpeg', 'tiff16']) assert.notDeepEqual(encoded(format, look), encoded(format));
  const frame = photo.render_settings(settings, width, height);
  try {
    assert.equal(frame.sample_rgba(0).length, 0);
    assert.equal(frame.sample_rgba(1).length, 4);
    assert.equal(frame.sample_rgba(width * height + 1).length, width * height * 4);
    assert.throws(() => frame.apply_look(''));
    for (const invalid of ['[]', 'null', '{"id":"missing","strength":0}', '{"id":"amber-fade-v1","strength":101}',
      '{"id":"amber-fade-v1","strength":1.0}', '{"id":"amber-fade-v1","strength":37.5}',
      '{"id":"amber-fade-v1","strength":"37"}', '{"id":"amber-fade-v1","strength":-1}',
      '{"id":"amber-fade-v1","strength":0,"extra":true}', '{"id":"amber-fade-v1"}',
      '{"id":"amber-fade-v1","strength":0,"strength":1}']) {
      assert.throws(() => frame.apply_look(invalid));
      assert.throws(() => photo.export_rgb16(settings, width, invalid));
      assert.throws(() => encoded('png16', invalid));
    }
    assert.deepEqual(frame.take_rgba(), baseline8);
    for (const edge of [0, 8193]) assert.throws(() => photo.export_rgb16(settings, edge, ''));
  } finally { frame.free(); }
} finally { photo.free(); }

console.log('제품 WASM LUT 6종 × 3강도 RGBA8·RGB16·PNG16 채널 일치, 샘플링·레거시 출력·룩 거부 검증 통과');
