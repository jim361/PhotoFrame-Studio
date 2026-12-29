import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { rgbPng, readRgb16 } from './stage3-fixtures.mjs';
import { NativeBrushGesture, validateNativeBrushRender } from '../../../apps/editor/src/nativeBrush.ts';
import { compositionOf, withAngle, withComposition, rotateNative, outputToNative } from '../../../apps/editor/src/nativeComposition.ts';
import { initialNativeSettings, parseNativeSettings, serializeNativeSettings } from '../../../apps/editor/src/nativeSettings.ts';

const [basePkg, evidence] = process.argv.slice(2).map(p => resolve(p));
if (!basePkg || !evidence) throw new Error('Pass baseline pkg and lane evidence directories.');
const baseline = await import(pathToFileURL(join(basePkg, 'lightcraft_bridge.js')));
await baseline.default({ module_or_path: await readFile(join(basePkg, 'lightcraft_bridge_bg.wasm')) });
await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
await mkdir(evidence, { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const report = { legacyCases: 0, legacyOutputs: 0, geometryCases: 0, invalidCases: 0, pngSamples: 0, outputs: [] };
function render(photo, settings, edge = 8192) {
  const result = photo.render_settings(JSON.stringify(settings), edge, edge);
  try { return { width: result.width, height: result.height, rgba: result.take_rgba() }; } finally { result.free(); }
}
function encoded(photo, settings, method) {
  if (method === 'export_png16_original') return photo[method](JSON.stringify(settings));
  const result = photo[method](JSON.stringify(settings));
  try { return result.take_bytes(); } finally { result.free(); }
}
const methods = ['export_png16_original', 'export_tiff16_original', 'export_jpeg_original'];
const source = rgbPng(200, 100, 16, () => [16000, 16000, 16000]), sourceSha = sha(source);
const photo = new LightCraftPhoto(source), old = new baseline.LightCraftPhoto(source);
const mask = { id: 1, enabled: true, invert: false,
  adjust: { exposure: 1, contrast: 0, saturation: 0, amount: 100 },
  shape: { kind: 'radial', center: { x: .4, y: .4 }, rx: .06, ry: .06, angle: 0, feather: 0 } };
const plain = initialNativeSettings();
const rect = { left: 0, top: 0, width: 400, height: 200 }, view = { photo: rect, clip: rect };
const down = { pointerId: 1, isPrimary: true, button: 0, clientX: 160, clientY: 80 };
const options = { size: .06, feather: 0, flow: 100, density: 100, erase: false };
const draft = new NativeBrushGesture(plain, 'synthetic', 200, 100, view, null, options, down);
const brush = draft.finish(plain, 'synthetic'); brush.masks[0].adjust.exposure = 1;
try {
  // All prior parser inputs remain identical except the newly defined v4 format.
  const corpus = JSON.parse(await readFile(new URL('settings-cases.json', import.meta.url)));
  for (const text of [...corpus.valid, ...corpus.v3Valid]) {
    const settings = parseNativeSettings(text);
    assert.deepEqual(render(photo, settings), render(old, settings)); report.legacyCases++; report.legacyOutputs++;
  }
  for (const text of [...corpus.invalid, ...corpus.v3Invalid]) {
    assert.throws(() => parseNativeSettings(text)); assert.throws(() => photo.render_settings(text, 200, 100)); report.invalidCases++;
  }
  for (const version of [1, 2, 3]) for (const angle of (version === 3 ? [0, 13] : [0])) {
    let settings = { ...plain, version, controls: { 'light.exposure': .35 } };
    if (version >= 2) settings = { ...settings, masks: [mask, { ...mask, id: 2, shape: { kind: 'linear', start: { x: .2, y: .1 }, end: { x: .8, y: .9 } } }] };
    if (angle) settings = withAngle(settings, angle, 200, 100);
    for (const method of methods) {
      assert.deepEqual(encoded(photo, settings, method), encoded(old, settings, method)); report.legacyOutputs++;
    }
  }
  // Independent circle oracle on every output pixel, including cropped/flipped/free-angle coordinates.
  for (const rotation of [0, 90, 180, 270]) for (const flipX of [false, true]) for (const flipY of [false, true]) for (const angle of [-17, 0, 13]) {
    let settings = structuredClone(brush);
    for (let i = 0; i < rotation / 90; i++) settings = rotateNative(settings);
    settings = withComposition(settings, { ...compositionOf(settings), flipX, flipY, crop: { x0: .15, y0: .2, x1: .85, y1: .8 } });
    settings = withAngle(settings, angle, 200, 100);
    const result = render(photo, settings), neutral = render(photo, { ...settings, masks: [] });
    const center = settings.masks[0].shape.strokes[0].points[0];
    const [w, h] = rotation % 180 ? [100, 200] : [200, 100];
    let inside = 0, outside = 0;
    for (let y = 0; y < result.height; y++) for (let x = 0; x < result.width; x++) {
      const p = outputToNative(settings, { x: (x + .5) / result.width, y: (y + .5) / result.height }, 200, 100);
      const distance = Math.hypot((p.x - center.x) * w, (p.y - center.y) * h), i = (y * result.width + x) * 4;
      if (distance < 11.5) { assert.ok(result.rgba[i] > neutral.rgba[i] + 10); inside++; }
      if (distance > 12.5) { assert.deepEqual(result.rgba.slice(i, i + 4), neutral.rgba.slice(i, i + 4)); outside++; }
    }
    assert.ok(inside > 100 && outside > 100);
    const deep = readRgb16(photo.export_png16_original(JSON.stringify(settings)));
    assert.equal(deep.width, result.width); assert.equal(deep.height, result.height);
    for (let i = 0; i < deep.samples.length; i++) assert.ok(Math.abs(Math.round(deep.samples[i] / 257) - result.rgba[Math.floor(i / 3) * 4 + i % 3]) <= 1);
    report.pngSamples += deep.samples.length; report.geometryCases++;
  }
  // A single hard brush dab and a circular radial mask cover identical pixels.
  assert.deepEqual(render(photo, brush), render(photo, { ...plain, version: 2, masks: [mask] }));
  const invert = structuredClone(brush); invert.masks[0].invert = true;
  const normal = render(photo, brush), inverse = render(photo, invert), neutral = render(photo, plain);
  assert.ok(normal.rgba[(40 * 200 + 80) * 4] > neutral.rgba[(40 * 200 + 80) * 4]);
  assert.equal(inverse.rgba[(40 * 200 + 80) * 4], neutral.rgba[(40 * 200 + 80) * 4]);
  const off = structuredClone(brush); off.masks[0].enabled = false; assert.deepEqual(render(photo, off), neutral);
  const erase = structuredClone(brush); erase.masks[0].shape.strokes.push({ ...options, size: .025, erase: true, points: [{ x: .4, y: .4 }] });
  const erased = render(photo, erase);
  assert.equal(erased.rgba[(40 * 200 + 80) * 4], neutral.rgba[(40 * 200 + 80) * 4]);
  assert.ok(erased.rgba[(40 * 200 + 89) * 4] > neutral.rgba[(40 * 200 + 89) * 4]);
  const soft = structuredClone(brush); Object.assign(soft.masks[0].shape.strokes[0], { feather: 100, flow: 50, density: 40 });
  const softResult = render(photo, soft);
  assert.ok(softResult.rgba[(40 * 200 + 80) * 4] > neutral.rgba[(40 * 200 + 80) * 4]);
  assert.ok(softResult.rgba[(40 * 200 + 80) * 4] < normal.rgba[(40 * 200 + 80) * 4]);
  const line = new NativeBrushGesture(plain, 'synthetic', 200, 100, view, null, options, down);
  line.move({ ...down, clientX: 280 }); const lineSettings = line.finish(plain, 'synthetic'); lineSettings.masks[0].adjust.exposure = 1;
  const lineResult = render(photo, lineSettings);
  for (let x = 80; x <= 140; x++) assert.ok(lineResult.rgba[(40 * 200 + x) * 4] > neutral.rgba[(40 * 200 + x) * 4]);

  const invalid = [];
  for (const version of [1, 2, 3]) invalid.push({ ...brush, version });
  for (const patch of [{ size: 0 }, { size: .251 }, { feather: 101 }, { flow: -1 }, { density: 101 }, { erase: 1 },
    { points: [] }, { points: [{ x: -1, y: .5 }] }, { points: [[.5, .5]] }, { auto_mask: true }, { pressure: [1] }]) {
    const changed = structuredClone(brush); Object.assign(changed.masks[0].shape.strokes[0], patch); invalid.push(changed);
  }
  const empty = structuredClone(brush); empty.masks[0].shape.strokes = []; invalid.push(empty);
  const tooMany = structuredClone(brush); tooMany.masks[0].shape.strokes[0].points = Array.from({ length: 1025 }, () => ({ x: .5, y: .5 })); invalid.push(tooMany);
  const manyStrokes = structuredClone(brush); manyStrokes.masks[0].shape.strokes = Array.from({ length: 65 }, () => structuredClone(brush.masks[0].shape.strokes[0])); invalid.push(manyStrokes);
  for (const settings of invalid) {
    assert.throws(() => serializeNativeSettings(settings));
    assert.throws(() => photo.render_settings(JSON.stringify(settings), 200, 100)); report.invalidCases++;
  }
  const tiny = structuredClone(brush); tiny.masks[0].shape.strokes[0].size = .001;
  assert.throws(() => validateNativeBrushRender(tiny, 200, 100)); assert.throws(() => render(photo, tiny)); report.invalidCases++;
  const duplicate = serializeNativeSettings(brush).replace('"size":0.06', '"size":0.06,"size":0.06');
  assert.throws(() => parseNativeSettings(duplicate)); assert.throws(() => photo.render_settings(duplicate, 200, 100)); report.invalidCases++;
  // Budget failure uses the small fixture with many long small-radius traversals.
  const costly = structuredClone(brush); costly.masks[0].shape.strokes[0].size = .005;
  costly.masks[0].shape.strokes[0].points = Array.from({ length: 1024 }, (_, i) => ({ x: i % 2, y: .5 }));
  assert.throws(() => validateNativeBrushRender(costly, 200, 100), /한도/);
  assert.throws(() => render(photo, costly)); report.invalidCases++;
  // Old product must reject the new contract, never silently ignore a brush.
  assert.throws(() => render(old, brush));
  for (const method of methods) {
    const bytes = encoded(photo, lineSettings, method), file = method + (method.includes('png') ? '.png' : method.includes('tiff') ? '.tif' : '.jpg');
    assert.deepEqual(encoded(photo, lineSettings, method), bytes);
    await writeFile(join(evidence, file), bytes);
    const reopened = new LightCraftPhoto(bytes);
    try {
      assert.equal(reopened.width, 200); assert.equal(reopened.height, 100);
      if (method.includes('tiff')) assert.deepEqual(readRgb16(reopened.export_png16_original(JSON.stringify(plain))).samples,
        readRgb16(encoded(photo, lineSettings, 'export_png16_original')).samples);
    } finally { reopened.free(); }
    report.outputs.push({ file, bytes: bytes.length, sha256: sha(bytes) });
  }
  assert.equal(sha(source), sourceSha);
  await writeFile(join(evidence, 'brush-settings.json'), JSON.stringify(lineSettings, null, 2));
} finally { photo.free(); old.free(); }
await writeFile(join(evidence, 'brush-proof.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
