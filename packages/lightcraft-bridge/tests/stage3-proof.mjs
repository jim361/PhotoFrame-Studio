import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { readRgb16, rgbPng } from './stage3-fixtures.mjs';

const schema = JSON.parse(await readFile(new URL('../control-schema.json', import.meta.url)));
const cases = JSON.parse(await readFile(new URL('settings-cases.json', import.meta.url)));
await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const doc = () => ({ format: 'photoframe-lightcraft', version: 2, revision: schema.revision, process: 2, controls: {} });
const comp = (rotation, flipX, flipY) => ({ rotation, flipX, flipY, crop: { x0: .125, y0: .25, x1: .875, y1: .875 } });
const mask = radial => ({ id: 1, enabled: true, invert: false,
  shape: radial ? { kind: 'radial', center: { x: .5, y: .6 }, rx: .23, ry: .13, angle: 25, feather: 40 }
    : { kind: 'linear', start: { x: .15, y: .35 }, end: { x: .85, y: .7 } },
  adjust: { exposure: 1, contrast: 0, saturation: 0, amount: 100 } });
const render = (p, s) => {
  const f = p.render_settings(JSON.stringify(s), 4096, 4096);
  try { return { width: f.width, height: f.height, rgba: f.take_rgba() }; } finally { f.free(); }
};
function pair(p, s) {
  const a = render(p, s), bytes = p.export_png16(JSON.stringify(s), 2048, 2048), b = readRgb16(bytes);
  assert.equal(a.width, b.width); assert.equal(a.height, b.height); assert.equal(p.cache_bytes(), 0);
  for (let i = 0; i < b.samples.length; i++) assert.ok(Math.abs(a.rgba[Math.floor(i / 3) * 4 + i % 3] - Math.round(b.samples[i] / 257)) <= 1);
  return { ...a, ...b, bytes };
}
const code = (x, y) => [12000 + 200 * x + 17 * y, 9000 + 110 * x + 80 * y, 8000 + 61 * x + 140 * y];
const source = rgbPng(96, 64, 16, code), hash = createHash('sha256').update(source).digest('hex'), p = new LightCraftPhoto(source);
try {
  const base = render(p, doc());
  assert.deepEqual(render(p, { ...doc(), controls: Object.fromEntries(schema.controls.filter(c => c.minVersion === 2).map(c => [c.id, c.default])),
    composition: { rotation: 0, flipX: false, flipY: false, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } }, treatment: 'color', grainSeed: 0, masks: [] }), base);
  assert.deepEqual(render(p, { ...doc(), version: 1 }), base);
  const old = p.render(0, 96, 64);
  try { assert.deepEqual(base.rgba, old.take_rgba()); } finally { old.free(); }
  for (const [w, h] of [[64, 64], [95, 63], [91, 47], [65, 43], [1, 1], [4096, 1]]) for (const ev of [-1, 0, 1]) {
    const a = p.render(ev, w, h), b = p.render_settings(JSON.stringify({ ...doc(), version: 1, controls: { 'light.exposure': ev } }), w, h);
    try { assert.equal(a.width, b.width); assert.equal(a.height, b.height); assert.deepEqual(a.take_rgba(), b.take_rgba()); }
    finally { a.free(); b.free(); }
  }
  for (const rotation of [0, 90, 180, 270]) for (const fx of [false, true]) for (const fy of [false, true]) {
    const out = pair(p, { ...doc(), composition: comp(rotation, fx, fy) });
    const [ow, oh] = rotation % 180 ? [64, 96] : [96, 64], cw = ow * 3 / 4, ch = oh * 5 / 8;
    assert.equal(out.width, cw); assert.equal(out.height, ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const ox = ow / 8 + (fx ? cw - 1 - x : x), oy = oh / 4 + (fy ? ch - 1 - y : y);
      const [sx, sy] = rotation === 0 ? [ox, oy] : rotation === 90 ? [oy, 63 - ox] : rotation === 180 ? [95 - ox, 63 - oy] : [95 - oy, ox];
      const want = code(sx, sy);
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(out.samples[(y * cw + x) * 3 + c] - want[c]) <= 2);
    }
  }
  const smooth = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
  function alpha(radial, nx, ny, ow, oh) {
    const l = Math.max(ow, oh), px = nx * ow / l, py = ny * oh / l;
    if (radial) {
      const dx = px - .5 * ow / l, dy = py - .6 * oh / l, a = -25 * Math.PI / 180;
      const r = Math.hypot((dx * Math.cos(a) - dy * Math.sin(a)) / .23, (dx * Math.sin(a) + dy * Math.cos(a)) / .13);
      return 1 - smooth((r - .6) / .4);
    }
    const dx = (.85 - .15) * ow / l, dy = (.7 - .35) * oh / l;
    return 1 - smooth(((px - .15 * ow / l) * dx + (py - .35 * oh / l) * dy) / (dx * dx + dy * dy));
  }
  for (const rotation of [0, 90, 180, 270]) for (const fx of [false, true]) for (const fy of [false, true]) {
  const s = { ...doc(), composition: comp(rotation, fx, fy) }, plain = pair(p, s);
  const [ow, oh] = rotation % 180 ? [64, 96] : [96, 64], { width: w, height: h } = plain;
  for (const radial of [true, false]) for (const invert of [false, true]) {
    const m = { ...mask(radial), invert }, adjusted = pair(p, { ...s, masks: [m] });
    let inside = 0, outside = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = (x + .5) / w, v = (y + .5) / h;
      const a = alpha(radial, .125 + (fx ? 1 - u : u) * .75, .25 + (fy ? 1 - v : v) * .625, ow, oh);
      const weight = invert ? 1 - a : a, i = y * w + x;
      const changed8 = [0, 1, 2].some(c => plain.rgba[i * 4 + c] !== adjusted.rgba[i * 4 + c]);
      const changed16 = [0, 1, 2].some(c => plain.samples[i * 3 + c] !== adjusted.samples[i * 3 + c]);
      if (weight > .2) { inside++; assert.ok(changed8 && changed16); }
      if (weight === 0) { outside++; assert.ok(!changed8 && !changed16); }
    }
    assert.ok(inside > 30 && outside > 5);
    m.enabled = false; assert.deepEqual(pair(p, { ...s, masks: [m] }).rgba, plain.rgba);
    p.clear_cache(); assert.deepEqual(render(p, s).rgba, plain.rgba);
  }
  }
  for (const raw of cases.valid) { const f = p.render_settings(raw, 1280, 1280); f.free(); }
  for (const raw of [...cases.invalid, ...cases.dynamicInvalid]) {
    assert.throws(() => p.render_settings(raw, 1280, 1280), undefined, raw);
    assert.throws(() => p.export_png16(raw, 2048, 2048), undefined, raw); assert.equal(p.cache_bytes(), 0);
  }
  for (const spec of schema.controls.filter(c => c.minVersion === 2))
    assert.throws(() => p.render_settings(JSON.stringify({ ...doc(), version: 1, controls: { [spec.id]: spec.default } }), 1280, 1280));
  for (const patch of [{ treatment: 'bw', controls: { 'bw.red': 60 } },
    { controls: { 'grading.global.hue': 30, 'grading.global.sat': 40 } },
    { controls: { 'vignette.amount': -50 } }, { grainSeed: 42, controls: { 'grain.amount': 50 } }]) {
    const setting = { ...doc(), ...patch }, out = pair(p, setting);
    assert.notDeepEqual(out.rgba, base.rgba); assert.ok(new Set(out.samples).size > 256); assert.ok(out.samples.some(v => v % 257));
    assert.equal(out.icc.toString('ascii', 36, 40), 'acsp');
    const decoded = new LightCraftPhoto(out.bytes);
    try { assert.equal(decoded.bit_depth, 16); assert.equal(decoded.color_origin, 'IccMatrixTrc'); assert.equal(decoded.color_space, 'Srgb'); }
    finally { decoded.free(); }
    if (patch.grainSeed !== undefined) assert.deepEqual(p.export_png16(JSON.stringify(setting), 2048, 2048), out.bytes);
  }
  assert.deepEqual(render(p, doc()), base);
  assert.equal(createHash('sha256').update(source).digest('hex'), hash);
} finally { p.free(); }

const square = new LightCraftPhoto(rgbPng(2048, 2048, 8, () => [64, 96, 128]));
try {
  const f = square.render_settings(JSON.stringify(doc()), 4096, 4096);
  try { assert.equal(f.width, 2048); assert.equal(f.height, 2048); } finally { f.free(); }
  const out = square.export_png16(JSON.stringify(doc()), 2048, 2048);
  assert.equal(Buffer.from(out).readUInt32BE(16), 2000); assert.equal(Buffer.from(out).readUInt32BE(20), 2000); assert.equal(square.cache_bytes(), 0);
  for (const dims of [[0, 1], [1, 0], [8193, 1]]) assert.throws(() => square.render_settings(JSON.stringify(doc()), ...dims));
  for (const dims of [[0, 1], [1, 0], [2049, 1]]) assert.throws(() => square.export_png16(JSON.stringify(doc()), ...dims));
  assert.equal(square.cache_bytes(), 0);
} finally { square.free(); }
console.log(`WASM v2 PASS: 16 rotation/flip crops + radial/linear U8/U16 regions; 6 valid / ${cases.invalid.length}+${cases.dynamicInvalid.length} invalid; frozen v1; BW/grading/vignette/seeded grain; square-fit budgets`);
