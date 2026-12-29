import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { proofDirectory, proofReport, writeProofFile } from './proof-paths.mjs';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';

const root = proofDirectory('BRIDGE_PROOF_FIXTURE_DIR');
const resultPath = proofReport('stage2-memory.json', 'BRIDGE_PROOF_RESULT_PATH');
const fixture = name => readFile(new URL(`stage2-${name}`, root));
const schema = JSON.parse(await readFile(new URL('../control-schema.json', import.meta.url), 'utf8'));
const settings = controls => ({ format: 'photoframe-lightcraft', version: 1,
  revision: schema.revision, process: schema.process, controls });
const exports = await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const memory = photo => ({ wasmBytes: exports.memory.buffer.byteLength, rssBytes: process.memoryUsage().rss, cacheBytes: photo.cache_bytes() });

function render(photo, doc) {
  const f = photo.render_settings(JSON.stringify(doc), photo.width, photo.height);
  try { assert.equal(f.width, photo.width); assert.equal(f.height, photo.height); return f.take_rgba(); }
  finally { f.free(); }
}

const color = await fixture('color.png'), originalHash = sha(color);
const photo = new LightCraftPhoto(color), neutral = settings({});
try {
  assert.equal(photo.bit_depth, 8); assert.equal(photo.color_origin, 'Untagged'); assert.equal(photo.color_space, 'Srgb');
  const base = render(photo, neutral);
  assert.deepEqual(render(photo, settings(Object.fromEntries(schema.controls.filter(c => c.minVersion === 1).map(c => [c.id, c.default])))), base);
  for (const ev of [-5, -2, -1, 0, 1, 2, 5]) {
    const old = photo.render(ev, photo.width, photo.height);
    try { assert.deepEqual(render(photo, settings({ 'light.exposure': ev })), old.take_rgba()); }
    finally { old.free(); }
  }
  const groups = [
    ['light', { 'light.highlights': -70, 'light.shadows': 60 }],
    ['WB', { 'wb.temp': 9500, 'wb.tint': 30 }],
    ['color', { 'color.vibrance': 70 }],
    ['HSL', { 'mixer.red.hue': 70, 'mixer.blue.sat': -60 }],
    ['detail', { 'detail.sharpenAmount': 100, 'detail.sharpenRadius': 1.5 }],
    ['NR', { 'detail.nrLuminance': 70, 'detail.nrColor': 60 }],
    ['effects', { 'effects.texture': 60, 'effects.clarity': 40, 'effects.dehaze': 20 }],
  ];
  for (const [group, controls] of groups) {
    assert.notDeepEqual(render(photo, settings(controls)), base, group);
    assert.deepEqual(render(photo, neutral), base, `${group} cache roundtrip`);
  }
  const curve = { ...neutral, curves: { master: [{ x: 0, y: 0 }, { x: .4, y: .65 }, { x: 1, y: 1 }] } };
  assert.notDeepEqual(render(photo, curve), base);
  assert.notDeepEqual(render(photo, { ...neutral, curves: { red: [{ x: 0, y: 1 }, { x: 1, y: 0 }] } }), base);
  const invalid = [];
  for (const key of ['format', 'version', 'revision', 'process', 'controls']) {
    const doc = { ...neutral }; delete doc[key]; invalid.push(JSON.stringify(doc));
    invalid.push(JSON.stringify({ ...neutral, [key]: null }));
  }
  for (const row of schema.controls.filter(c => c.minVersion === 1)) for (const value of [row.min - 1, row.max + 1])
    invalid.push(JSON.stringify(settings({ [row.id]: value })));
  for (const controls of [{ 'geometry.rotate': 0 }, { 'profile.amount': 100 }, { raw: 0 },
    { 'light.exposure': null }, { 'light.exposure': '1' }, { 'light.exposure': true }])
    invalid.push(JSON.stringify(settings(controls)));
  const text = JSON.stringify(neutral);
  for (const raw of ['{"light.exposure":1,"light.exposure":2}', '{"light.exposure":1,"light.\\u0065xposure":2}',
    '{"light.exposure":NaN}', '{"light.exposure":Infinity}', '{"light.exposure":1e309}'])
    invalid.push(text.replace('"controls":{}', `"controls":${raw}`));
  invalid.push(text.replace('"version":1', '"version":1,"version":1'), '[]', `${text} null`, `${text}${' '.repeat(100001)}`);
  for (const patch of [{ version: 7 }, { revision: 'future' }, { process: 3 }, { controls: [] }, { masks: [] },
    { curves: null }, { curves: [[], [], [], []] }, { curves: { master: [[0, 0], [1, 1]] } },
    { curves: { master: [{ x: .1, y: 0 }, { x: 1, y: 1 }] } },
    { curves: { master: [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }] } },
    { curves: { master: Array.from({ length: 65 }, (_, i) => ({ x: i / 64, y: .5 })) } }])
    invalid.push(JSON.stringify({ ...neutral, ...patch }));
  invalid.push(`${text.slice(0, -1)},"curves":{"master":[],"master":[]}}`,
    `${text.slice(0, -1)},"curves":{"master":[{"x":0,"x":0,"y":0},{"x":1,"y":1}]}}`);
  for (const bad of invalid) {
    assert.throws(() => photo.render_settings(bad, 64, 48), undefined, bad);
    assert.throws(() => photo.export_png16(bad, 64, 48), undefined, bad);
  }
  for (const [w, h] of [[0, 1], [1, 0], [8193, 1]]) assert.throws(() => photo.render_settings(text, w, h));
  for (const [w, h] of [[0, 1], [1, 0], [2049, 1]]) assert.throws(() => photo.export_png16(text, w, h));
  assert.deepEqual(render(photo, neutral), base);
  photo.clear_cache(); assert.equal(photo.cache_bytes(), 0); assert.deepEqual(render(photo, neutral), base);
  assert.equal(sha(color), originalHash); assert.equal(sha(await fixture('color.png')), originalHash);
  console.log(`WASM settings: legacy equality, 8 groups/curves, ${invalid.length} invalid requests, cache/source PASS`);
} finally { photo.free(); }

// Read U16 samples independently of LightCraft; implement PNG row filters, not a second renderer.
function png16Samples(bytes) {
  const b = Buffer.from(bytes), idat = []; let profile;
  assert.equal(b[24], 16); assert.equal(b[25], 2);
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), stride = w * 6;
  for (let p = 8; p < b.length;) {
    const length = b.readUInt32BE(p), kind = b.toString('ascii', p + 4, p + 8), data = b.subarray(p + 8, p + 8 + length);
    if (kind === 'IDAT') idat.push(data);
    if (kind === 'iCCP') { const end = data.indexOf(0); assert.equal(data[end + 1], 0); profile = inflateSync(data.subarray(end + 2)); }
    p += length + 12;
  }
  assert.ok(profile); assert.equal(profile.toString('ascii', 36, 40), 'acsp');
  const scan = inflateSync(Buffer.concat(idat)), out = Buffer.alloc(stride * h);
  assert.equal(scan.length, (stride + 1) * h);
  const paeth = (a, b, c) => { const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c); return x <= y && x <= z ? a : y <= z ? b : c; };
  for (let y = 0; y < h; y++) {
    const filter = scan[y * (stride + 1)]; assert.ok(filter <= 4);
    for (let x = 0; x < stride; x++) {
      const offset = y * stride + x, a = x >= 6 ? out[offset - 6] : 0, b = y ? out[offset - stride] : 0, c = y && x >= 6 ? out[offset - stride - 6] : 0;
      const predictor = [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter];
      out[offset] = (scan[y * (stride + 1) + x + 1] + predictor) & 255;
    }
  }
  const codes = new Set(); for (let i = 0; i < out.length; i += 2) codes.add(out.readUInt16BE(i));
  assert.ok(codes.size > 256); assert.ok([...codes].some(v => v % 257));
  return { width: w, height: h, uniqueSamples: codes.size, iccBytes: profile.length };
}

const source = await fixture('ramp16.png'), sourceHash = sha(source), ramp = new LightCraftPhoto(source);
try {
  assert.equal(ramp.bit_depth, 16);
  const doc = JSON.stringify(neutral), output = ramp.export_png16(doc, 512, 512), info = png16Samples(output);
  assert.equal(ramp.cache_bytes(), 0);
  assert.equal(info.width, 64); assert.equal(info.height, 32);
  const decoded = new LightCraftPhoto(output);
  try { assert.equal(decoded.bit_depth, 16); assert.equal(decoded.color_space, 'Srgb'); assert.equal(decoded.color_origin, 'IccMatrixTrc'); }
  finally { decoded.free(); }
  ramp.clear_cache(); assert.equal(ramp.cache_bytes(), 0); assert.deepEqual(ramp.export_png16(doc, 512, 512), output);
  assert.equal(ramp.cache_bytes(), 0);
  for (const [text, w, h] of [['{}', 64, 32], [doc, 2049, 1]]) {
    render(ramp, neutral); assert.ok(ramp.cache_bytes() > 0);
    assert.throws(() => ramp.export_png16(text, w, h)); assert.equal(ramp.cache_bytes(), 0);
  }
  assert.equal(sha(source), sourceHash); assert.equal(sha(await fixture('ramp16.png')), sourceHash);
  console.log('WASM U16 export: real samples, new sRGB ICC, decode, no upscale/source mutation PASS', JSON.stringify(info));
} finally { ramp.free(); }

for (const [name, origin, space] of [['p3.png', 'IccMatrixTrc', 'DisplayP3'], ['lut.png', 'IccCms', 'Rec2020']]) {
  const input = await fixture(name), p = new LightCraftPhoto(input);
  try {
    assert.equal(p.color_origin, origin); assert.equal(p.color_space, space);
    const output = p.export_png16(JSON.stringify(neutral), 64, 48), d = new LightCraftPhoto(output);
    try { assert.equal(d.color_origin, 'IccMatrixTrc'); assert.equal(d.color_space, 'Srgb'); assert.equal(d.bit_depth, 16); }
    finally { d.free(); }
    if (name === 'p3.png') {
      const untagged = new LightCraftPhoto(color);
      try { assert.notDeepEqual(render(p, neutral), render(untagged, neutral)); } finally { untagged.free(); }
    }
  } finally { p.free(); }
}
for (const name of ['broken-icc.png', 'cmyk.jpg']) {
  const bytes = await fixture(name);
  assert.throws(() => new LightCraftPhoto(bytes), /ICC|CMYK/);
}
for (const bytes of [Buffer.from('49492a00080000000000', 'hex'),
  Buffer.from('49492a0008000000010012c60100040000000104000000000000', 'hex')])
  assert.throws(() => new LightCraftPhoto(bytes), /TIFF/);
console.log('WASM ICC matrix/P3/CMS provenance, fresh sRGB export, broken ICC/CMYK/unsupported TIFF/RAW rejection PASS');

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) { c ^= byte; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]), result = Buffer.alloc(body.length + 8);
  result.writeUInt32BE(data.length); body.copy(result, 4); result.writeUInt32BE(crc32(body), body.length + 4); return result;
}
function previewRamp(width, height) {
  const header = Buffer.alloc(13), scan = Buffer.alloc((1 + width * 6) * height);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 16; header[9] = 2;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++)
    scan.writeUInt16BE(Math.round(x * 65535 / (width - 1)), y * (width * 6 + 1) + 1 + x * 6 + c * 2);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(scan)), chunk('IEND', Buffer.alloc(0))]);
}

// Preview-size measurement only. No 12 MP deep export or mobile performance claim.
const preview = new LightCraftPhoto(previewRamp(1024, 768));
try {
  const load = memory(preview), text = JSON.stringify(settings({ 'light.exposure': .25 }));
  const frame = preview.render_settings(text, 1024, 768); frame.free();
  const beforeClear = memory(preview); preview.clear_cache(); const cleared = memory(preview);
  assert.equal(cleared.cacheBytes, 0);
  const start = performance.now(), bytes = preview.export_png16(text, 1024, 768), elapsed = performance.now() - start;
  const exported = memory(preview), info = png16Samples(bytes); preview.clear_cache(); const afterClear = memory(preview);
  assert.equal(exported.cacheBytes, 0);
  assert.equal(afterClear.cacheBytes, 0); assert.equal(info.width, 1024); assert.equal(info.height, 768);
  const result = { width: 1024, height: 768, load, beforeClear, cleared, exported, afterClear,
    exportMs: elapsed, pngBytes: bytes.length, uniqueSamples: info.uniqueSamples };
  await writeProofFile(resultPath, JSON.stringify(result, null, 2));
  console.log('WASM preview-size memory PASS', JSON.stringify(result));
} finally { preview.free(); }
