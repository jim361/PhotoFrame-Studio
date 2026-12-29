import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultAdjustments } from '../src/adjustments.ts';
import { newMask } from '../src/localAdjustments.ts';
import { parseRecipe, serializeRecipe } from '../src/editRecipe.ts';
import { validateWorkspaceSnapshot, validateWorkspaceAssets, validateWorkspaceAssetDescriptor, validateWorkspaceAssetReference, validateWorkspaceKey,
  workspaceLimits, workspaceAssetKeys, writeWorkspaceFile, readWorkspaceFile } from '../src/workspaceDocument.ts';
import type { WorkspaceSnapshot, WorkspaceSnapshotV1 } from '../src/workspaceDocument.ts';
import { withAngle } from '../src/nativeComposition.ts';
import { initialNativeSettings, nativeSchema } from '../src/nativeSettings.ts';
import { ratioCrop, minimumCropSize } from '../src/geometry.ts';
import { maxSourceBytes } from '../src/photoLimits.ts';

function snapshot(): WorkspaceSnapshotV1 {
  return { format: 'photoframe-workspace', version: 1, selectedId: 'photo-1', photos: [{
    id: 'photo-1', name: '사진.jpg', width: 640, height: 480, assetKey: 'working-1', original: { assetKey: 'original-1', width: 640, height: 480 },
    metadata: { status: 'present', date: '2024.02.29 23:45', camera: 'Synthetic camera', lens: '50mm', settings: 'f/2.8 · ISO 100' },
    edit: { ...defaultAdjustments, frame: 'instant', frameWidth: 14, caption: '빛이 머문 오후', captionFont: 'serif', captionSize: 175,
      captionAlign: 'right', captureFields: ['date', 'camera', 'lens', 'settings'], filmName: 'Test film',
      curves: { rgb: [0, 10, 50, 90, 100], red: undefined, green: [0, 25, 50, 75, 100], blue: [0, 20, 40, 70, 100] },
      hsl: { aqua: { hue: 30, saturation: -100, lightness: 100 } }, whiteBalance: { warmth: 40, tint: -30 }, vibrance: 50,
      blackWhite: { enabled: true, red: 20, green: -20, blue: 0 }, grading: { shadows: { hue: 180, saturation: 20 }, midtones: { hue: 0, saturation: 10 }, highlights: { hue: 360, saturation: 5 }, balance: -10 },
      details: { sharpen: 10, texture: -20, clarity: 30, luminanceNoise: 40, chromaNoise: 50 }, effects: { vignette: -10, grain: 20 },
      geometry: { rotation: 270, flipX: true, flipY: false, crop: { x: .2, y: .1, width: .8, height: .8 } },
      masks: [newMask('radial', 'mask-1'), { ...newMask('linear', 'mask-2'), exposure: 3, angle: -180, invert: true, opacity: 20 }],
    },
  }] };
}
function assets() {
  return new Map([['working-1', new Blob([readFileSync(new URL('./fixtures/base.png', import.meta.url))], { type: 'image/png' })],
    ['original-1', new Blob([readFileSync(new URL('./fixtures/base.jpg', import.meta.url))], { type: 'image/jpeg' })]]);
}

test('panorama ratio crops remain unchanged through workspace file round trips', async () => {
  for (const [width,height] of [[2048,64],[64,2048],[2048,1],[1,2048]]) {
    for (const ratio of [1, 9/16, 16/9]) {
      const doc=snapshot(); doc.photos[0].width=width; doc.photos[0].height=height;
      doc.photos[0].edit.geometry={rotation:90,crop:ratioCrop(width,height,ratio)};
      const restored=await readWorkspaceFile(await writeWorkspaceFile(doc,assets()));
      assert.deepEqual(restored.snapshot.photos[0].edit.geometry,doc.photos[0].edit.geometry);
    }
  }
});
function altered(change: (s: any) => void) { const s = snapshot(); change(s); return s; }
async function manifestOf(file: Blob) {
  const length = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true);
  return { manifest: JSON.parse(await file.slice(12, 12 + length).text()), payload: file.slice(12 + length) };
}
function pack(manifest: unknown, payload: Blob = new Blob()) {
  const bytes = new TextEncoder().encode(JSON.stringify(manifest)), header = new Uint8Array(12);
  header.set(new TextEncoder().encode('PFSTUDIO')); new DataView(header.buffer).setUint32(8, bytes.length, true);
  return new Blob([header, bytes, payload]);
}

test('full edit is detached and portable file preserves every field and original byte', async () => {
  const input = snapshot(), inputAssets = assets(), validated = validateWorkspaceSnapshot(input);
  assert.deepEqual(validated, JSON.parse(JSON.stringify(input)));
  validated.photos[0].edit.masks![0].x = .1;
  assert.equal(input.photos[0].edit.masks![0].x, .5);
  const file = await writeWorkspaceFile(input, inputAssets);
  assert.equal(await file.slice(0, 8).text(), 'PFSTUDIO');
  const loaded = await readWorkspaceFile(file);
  assert.deepEqual(loaded.snapshot, JSON.parse(JSON.stringify(input)));
  for (const [key, blob] of inputAssets) {
    assert.equal(loaded.assets.get(key)?.type, blob.type);
    assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  }
  const { manifest } = await manifestOf(file);
  assert.equal(manifest.assets.length, 2);
  for (const a of manifest.assets) assert.match(a.sha256, /^[0-9a-f]{64}$/);
});

test('a workspace file accepts 48 photos with 96 assets and rejects a 49th photo', async () => {
  const input = snapshot(), sample = input.photos[0], sampleAssets = assets();
  const all = Array.from({ length: 49 }, (_, i) => ({ ...sample, id: `photo-${i + 1}`, assetKey: `working-${i + 1}`,
    original: { ...sample.original!, assetKey: `original-${i + 1}` } }));
  input.photos = all.slice(0, 48);
  const blobs = new Map(input.photos.flatMap(p => [
    [p.assetKey!, sampleAssets.get('working-1')!] as const,
    [p.original!.assetKey, sampleAssets.get('original-1')!] as const,
  ]));
  const file = await writeWorkspaceFile(input, blobs);
  const loaded = await readWorkspaceFile(file);
  assert.deepEqual(loaded.snapshot, JSON.parse(JSON.stringify(input)));
  assert.deepEqual([...loaded.assets.keys()], [...blobs.keys()]);
  assert.equal(loaded.assets.size, 96);

  const over = { ...input, photos: all };
  const { manifest, payload } = await manifestOf(file);
  await assert.rejects(writeWorkspaceFile(over, blobs), /지원 범위/);
  await assert.rejects(readWorkspaceFile(pack({ ...manifest, snapshot: over }, payload)), /지원 범위/);
});

test('writer and reader share the whole manifest node boundary, including all asset descriptors', async () => {
  const blob = assets().get('working-1')!;
  const blobs = new Map(Array.from({ length: 24 }, (_, i) => [`asset-${i}`, blob]));
  const document = (points: number): WorkspaceSnapshot => ({ format: 'photoframe-workspace', version: 6, selectedId: 'p-0',
    photos: Array.from({ length: 12 }, (_, i) => ({ id: `p-${i}`, name: 'synthetic.png', width: 32, height: 32,
      assetKey: `asset-${i * 2}`, original: { assetKey: `asset-${i * 2 + 1}`, width: 32, height: 32 }, engine: 'lightcraft',
      edit: { frame: 'gallery', frameWidth: 6, frameMargins: { top: 5, right: 10, bottom: 30, left: 20 }, caption: '',
        native: { ...initialNativeSettings(), version: 4, masks: [{ id: 1, enabled: true, invert: false,
          adjust: { exposure: 1, contrast: 0, saturation: 0, amount: 100 }, shape: { kind: 'brush', strokes: [{
            size: 1 / 32, feather: 0, flow: 100, density: 100, erase: false,
            points: Array.from({ length: Math.floor(points / 12) + (i < points % 12 ? 1 : 0) }, () => ({ x: .5, y: .5 })) }] } }] } } })) });
  const descriptors = [...(await validateWorkspaceAssets(document(6000), blobs)).values()];
  const encoded = (points: number) => pack({ snapshot: document(points), assets: descriptors }, new Blob([...blobs.values()]));
  let lo = 6000, hi = 7000;
  await readWorkspaceFile(encoded(lo));
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    try { await readWorkspaceFile(encoded(mid)); lo = mid; } catch { hi = mid; }
  }
  const boundary = document(lo), over = document(hi);
  validateWorkspaceSnapshot(over); // The snapshot alone fits; its real file envelope does not.
  await assert.rejects(readWorkspaceFile(encoded(hi)), /지원 범위/);
  const valid = await writeWorkspaceFile(boundary, blobs);
  assert.deepEqual((await readWorkspaceFile(valid)).snapshot, boundary);
  await assert.rejects(writeWorkspaceFile(over, blobs), /지원 범위/);
});

test('ZWJ emoji and Unicode format characters survive filename and frame text round trips', async () => {
  const input = snapshot(), photo = input.photos[0];
  photo.name = '가족 👨‍👩‍👧.jpg';
  photo.edit.caption = '가족 👨‍👩‍👧';
  photo.edit.filmName = '필름 👩‍👧';
  assert.deepEqual(validateWorkspaceSnapshot(input), JSON.parse(JSON.stringify(input)));
  const loaded = await readWorkspaceFile(await writeWorkspaceFile(input, assets()));
  assert.equal(loaded.snapshot.photos[0].name, photo.name);
  assert.equal(loaded.snapshot.photos[0].edit.caption, photo.edit.caption);
  assert.equal(loaded.snapshot.photos[0].edit.filmName, photo.edit.filmName);
});

test('text still rejects Cc control characters and enforces UI UTF-16 length limits with emoji', () => {
  for (const control of ['\u0000', '\t', '\n', '\r', '\u007f', '\u0085']) {
    for (const change of [
      (s: WorkspaceSnapshot) => { s.photos[0].name = `사진${control}.jpg`; },
      (s: WorkspaceSnapshot) => { s.photos[0].edit.caption = `문구${control}`; },
      (s: WorkspaceSnapshot) => { s.photos[0].edit.filmName = `필름${control}`; },
      (s: WorkspaceSnapshot) => { s.photos[0].metadata!.camera = `카메라${control}`; },
    ]) assert.throws(() => validateWorkspaceSnapshot(altered(change)));
  }
  const input = snapshot();
  input.photos[0].name = '가족 👨‍👩‍👧'.padEnd(255, '가');
  input.photos[0].edit.caption = '가족 👨‍👩‍👧'.padEnd(40, '가');
  input.photos[0].edit.filmName = '필름 👨‍👩‍👧'.padEnd(40, '가');
  assert.doesNotThrow(() => validateWorkspaceSnapshot(input));
  for (const change of [
    (s: WorkspaceSnapshot) => { s.photos[0].name += '가'; },
    (s: WorkspaceSnapshot) => { s.photos[0].edit.caption += '가'; },
    (s: WorkspaceSnapshot) => { s.photos[0].edit.filmName += '가'; },
  ]) {
    const tooLong = structuredClone(input); change(tooLong);
    assert.throws(() => validateWorkspaceSnapshot(tooLong));
  }
});

test('demo and empty workspace need no assets; no demo URL/credit is imported', async () => {
  const s = snapshot(), p = s.photos[0];
  s.photos = [{ id: 'demo', name: '산', width: 1280, height: 575, edit: p.edit, demoId: 'mountains' }]; s.selectedId = 'demo';
  assert.deepEqual((await readWorkspaceFile(await writeWorkspaceFile(s, new Map()))).snapshot, JSON.parse(JSON.stringify(s)));
  assert.deepEqual([...workspaceAssetKeys(s)], []);
  const empty: WorkspaceSnapshot = { format: 'photoframe-workspace', version: 1, photos: [], selectedId: null };
  assert.deepEqual((await readWorkspaceFile(await writeWorkspaceFile(empty, new Map()))).snapshot, empty);
  for (const key of ['src', 'credit', 'url', 'history']) assert.throws(() => validateWorkspaceSnapshot({ ...s, photos: [{ ...s.photos[0], [key]: 'https://example.org/' }] }));
});

test('snapshot rejects malformed versions, types, bounds, metadata, unknown fields and paths', () => {
  const cases: ((s: any) => void)[] = [
    s => { s.version = 2; }, s => { s.version = '1'; }, s => { s.format = 'photoframe-recipe'; }, s => { s.extra = true; },
    s => { delete s.selectedId; }, s => { s.selectedId = 'missing'; }, s => { s.photos[0].id = '../photo'; },
    s => { s.photos.push(structuredClone(s.photos[0])); },
    s => { s.photos[0].name = 'x'.repeat(256); }, s => { s.photos[0].name = '\u0000'; }, s => { s.photos[0].width = 2049; },
    s => { s.photos[0].height = 0; }, s => { s.photos[0].width = 1.5; }, s => { s.photos[0].original.width = 40_000_001; },
    s => { s.photos[0].original.width = 10_000; s.photos[0].original.height = 10_000; },
    s => { s.photos[0].assetKey = 'https://host/a.png'; }, s => { s.photos[0].assetKey = 'C:\\photo.png'; },
    s => { s.photos[0].assetKey = 'a/b'; }, s => { s.photos[0].demoId = 'dunes'; },
    s => { delete s.photos[0].assetKey; s.photos[0].demoId = 'unrecognized'; },
    s => { s.photos[0].metadata.status = 'ok'; }, s => { s.photos[0].metadata.camera = 10; },
    s => { s.photos[0].metadata.lens = 'x'.repeat(201); }, s => { s.photos[0].metadata.gps = [1, 2]; },
    s => { s.photos[0].metadata.url = 'https://example.org'; }, s => { s.photos[0].original.url = 'file:///photo.jpg'; },
  ];
  for (const change of cases) assert.throws(() => validateWorkspaceSnapshot(altered(change)), change.toString());
  for (const value of [null, [], new Date(), Object.create(null)]) assert.throws(() => validateWorkspaceSnapshot(value));
  for (const key of ['', '__proto__', 'constructor', 'prototype', 'a.b', 'a'.repeat(129)]) assert.throws(() => validateWorkspaceKey(key));
});

test('all edit branches reject nonfinite values, wrong enums, extra fields and unsafe ranges', () => {
  const cases: ((e: any) => void)[] = [
    e => { e.exposure = NaN; }, e => { e.brightness = Infinity; }, e => { e.contrast = -101; }, e => { e.exposure = 4; },
    e => { delete e.temperature; }, e => { e.frame = 'external'; }, e => { e.frameWidth = 15; }, e => { e.caption = 'x'.repeat(41); },
    e => { e.captionFont = 'url(font)'; }, e => { e.captionSize = 176; }, e => { e.captionAlign = 'justify'; },
    e => { e.filmName = 'x'.repeat(41); }, e => { e.captureFields = ['gps']; }, e => { e.captureFields = ['date', 'date']; },
    e => { e.curves.rgb = [0, 25, 20, 75, 100]; }, e => { e.curves.red = [0, 1]; }, e => { e.curves.unknown = undefined; },
    e => { e.hsl.aqua.hue = 31; }, e => { e.hsl.aqua.url = undefined; }, e => { e.whiteBalance.warmth = -101; },
    e => { delete e.whiteBalance.tint; }, e => { e.blackWhite.enabled = 'yes'; }, e => { e.grading.balance = 101; },
    e => { e.grading.highlights.hue = 361; }, e => { e.details.sharpen = -1; }, e => { e.effects.grain = 101; },
    e => { e.geometry.rotation = 45; }, e => { e.geometry.rotation = 450; }, e => { e.geometry.flipX = 1; },
    e => { e.geometry.crop.x = -.1; }, e => { e.geometry.crop.width = .9; }, e => { e.geometry.crop.height = minimumCropSize / 2; },
    e => { e.geometry.source = 'x'; }, e => { e.masks = Array.from({ length: 9 }, (_, i) => newMask('radial', `m-${i}`)); },
    e => { e.masks[1].id = e.masks[0].id; }, e => { e.masks[0].shape = 'brush'; }, e => { e.masks[0].enabled = 1; },
    e => { e.masks[0].radiusX = .01; }, e => { e.masks[0].angle = 181; }, e => { e.masks[0].feather = 0; },
    e => { e.masks[0].x = 2; }, e => { e.masks[0].opacity = 101; }, e => { e.masks[0].exposure = -4; },
    e => { e.masks[0].url = 'https://example.org'; }, e => { e.unknown = undefined; },
  ];
  for (const change of cases) assert.throws(() => validateWorkspaceSnapshot(altered(s => change(s.photos[0].edit))), change.toString());
});

test('prototype keys, exotic objects, sparse arrays, getters and cycles fail before serialization', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const s = snapshot();
    Object.defineProperty(s.photos[0].edit, key, { value: {}, enumerable: true });
    assert.throws(() => validateWorkspaceSnapshot(s));
  }
  let getterCalled = false;
  const getter = snapshot(); Object.defineProperty(getter.photos[0], 'credit', { get() { getterCalled = true; return {}; }, enumerable: true });
  assert.throws(() => validateWorkspaceSnapshot(getter)); assert.equal(getterCalled, false);
  const cycle: any = snapshot(); cycle.photos[0].edit.extra = cycle;
  assert.throws(() => validateWorkspaceSnapshot(cycle));
  const sparse = snapshot(); sparse.photos[0].edit.curves = { rgb: new Array(5) as any };
  assert.throws(() => validateWorkspaceSnapshot(sparse));
  assert.throws(() => validateWorkspaceSnapshot(altered(s => { s.photos[0].edit.geometry = new Date(); })));
  const symbol = snapshot(); Object.defineProperty(symbol, Symbol('private'), { value: 1 });
  assert.throws(() => validateWorkspaceSnapshot(symbol));
  assert.equal(({} as any).polluted, undefined);
});

test('asset validators reject missing/extra assets, unsafe descriptors, MIME mismatches and oversized bytes', async () => {
  const s = snapshot(), all = assets();
  assert.equal((await validateWorkspaceAssets(s, all)).size, 2);
  assert.equal((await validateWorkspaceAssets(s, new Map(), false)).size, 0);
  for (const input of [new Map(), new Map([['original-1', all.get('original-1')!]]),
    new Map([...all, ['extra', all.get('working-1')!]]), new Map([...all, ['working-1', all.get('original-1')!]]),
    new Map([...all, ['working-1', new Blob(['not PNG'], { type: 'image/png' })]]),
    new Map([...all, ['original-1', new Blob(['bad'], { type: 'image/svg+xml' })]]),
    new Map([...all, ['original-1', new Blob([], { type: 'image/jpeg' })]]),
    new Map([...all, ['original-1', new Blob([new Uint8Array(workspaceLimits.assetBytes + 1)], { type: 'image/jpeg' })]])]) {
    await assert.rejects(writeWorkspaceFile(s, input));
  }
  const descriptor = { key: 'test', mime: 'image/png', length: 8, sha256: 'a'.repeat(64) };
  for (const bad of [{ ...descriptor, length: Infinity }, { ...descriptor, length: 1.5 }, { ...descriptor, sha256: undefined },
    { ...descriptor, sha256: 'A'.repeat(64) }, { ...descriptor, offset: 0 }, { ...descriptor, key: '../path' }, { ...descriptor, mime: 'image/svg+xml' }]) {
    assert.throws(() => validateWorkspaceAssetDescriptor(bad));
  }
});

test('reader rejects corrupt headers, manifests, hashes, missing bytes, trailing bytes and untrusted fields atomically', async () => {
  const current = snapshot(), file = await writeWorkspaceFile(current, assets()), before = structuredClone(current);
  const { manifest, payload } = await manifestOf(file);
  const variants: Blob[] = [new Blob(), new Blob(['PFSTUDIO']), new Blob(['BADMAGIC', file.slice(8)]), file.slice(0, file.size - 1), new Blob([file, 'x']),
    pack({ ...manifest, externalURL: 'https://example.org' }, payload), pack({ ...manifest, snapshot: { ...manifest.snapshot, version: 11 } }, payload),
    pack({ ...manifest, assets: manifest.assets.slice(1) }, payload), pack({ ...manifest, assets: [...manifest.assets, manifest.assets[0]] }, payload),
    pack({ ...manifest, assets: manifest.assets.map((a: any) => ({ ...a, sha256: '0'.repeat(64) })) }, payload),
    pack({ ...manifest, assets: manifest.assets.map((a: any) => ({ ...a, sha256: undefined })) }, payload),
    pack({ ...manifest, assets: manifest.assets.map((a: any) => ({ ...a, offset: 12 })) }, payload),
    pack(manifest, new Blob([payload.slice(0, payload.size - 1), new Uint8Array([99])])),
  ];
  const huge = new Uint8Array(12); huge.set(new TextEncoder().encode('PFSTUDIO')); new DataView(huge.buffer).setUint32(8, workspaceLimits.manifestBytes + 1, true);
  variants.push(new Blob([huge]));
  const invalidUtf8 = new Uint8Array(12); invalidUtf8.set(new TextEncoder().encode('PFSTUDIO')); new DataView(invalidUtf8.buffer).setUint32(8, 1, true);
  variants.push(new Blob([invalidUtf8, new Uint8Array([255])]));
  for (const variant of variants) await assert.rejects(readWorkspaceFile(variant));
  const json = JSON.stringify(manifest).replace('"version":1', '"version":1,"__proto__":{"polluted":true}');
  const poisonHeader = new Uint8Array(12); poisonHeader.set(new TextEncoder().encode('PFSTUDIO'));
  const poisonBytes = new TextEncoder().encode(json); new DataView(poisonHeader.buffer).setUint32(8, poisonBytes.length, true);
  await assert.rejects(readWorkspaceFile(new Blob([poisonHeader, poisonBytes, payload])));
  assert.deepEqual(current, before); assert.equal(({} as any).polluted, undefined);
});

test('portable IO slices the file and never asks for the whole container arrayBuffer', async () => {
  const file = await writeWorkspaceFile(snapshot(), assets());
  Object.defineProperty(file, 'arrayBuffer', { value() { throw new Error('whole-container copy'); } });
  assert.equal((await readWorkspaceFile(file)).assets.size, 2);
});

test('recipe v1 keeps excluding frame, text, geometry, metadata and masks', () => {
  const edit = snapshot().photos[0].edit, recipe = parseRecipe(serializeRecipe(edit));
  for (const key of ['frame', 'frameWidth', 'caption', 'geometry', 'captureFields', 'masks', 'filmName']) assert.equal((recipe as any)[key], undefined);
  assert.deepEqual(recipe.details, edit.details);
});

function mixed(): Extract<WorkspaceSnapshot, { version: 2 }> {
  const legacy = snapshot().photos[0];
  return { format: 'photoframe-workspace', version: 2, selectedId: 'native', photos: [
    { ...legacy, engine: 'canvas' },
    { ...legacy, id: 'native', engine: 'lightcraft', edit: {
      frame: 'instant', frameWidth: 14, caption: '새 사진 👨‍👩‍👧', captionFont: 'mono', captionSize: 175,
      captionAlign: 'left', captureFields: ['date', 'camera', 'lens', 'settings'], filmName: '필름',
      native: { ...initialNativeSettings(), version: 2, controls: Object.fromEntries(nativeSchema.controls.map(c => [c.id, c.min])),
        curves: { master: [{ x: 0, y: .1 }, { x: .4, y: .6 }, { x: 1, y: .9 }],
          red: [{ x: 0, y: 0 }, { x: 1, y: 1 }], green: [], blue: [{ x: 0, y: .2 }, { x: 1, y: 1 }] } },
    } },
  ] };
}

test('frozen v1 JSON validates and reserializes without adding engines or normalizing values', async () => {
  const fixture = '{"format":"photoframe-workspace","version":1,"selectedId":"old","photos":[{"id":"old","name":"이전 사진","width":1280,"height":575,"demoId":"mountains","edit":{"brightness":0,"contrast":-17,"saturation":12,"temperature":9,"frame":"instant","frameWidth":6.5,"caption":"그대로"}}]}';
  const input = JSON.parse(fixture), validated = validateWorkspaceSnapshot(input);
  assert.equal(JSON.stringify(validated), fixture);
  const restored = await readWorkspaceFile(await writeWorkspaceFile(input, new Map()));
  assert.equal(JSON.stringify(restored.snapshot), fixture);
  assert.equal(restored.snapshot.version, 1);
  assert.equal(Object.hasOwn(restored.snapshot.photos[0], 'engine'), false);
  assert.equal(JSON.stringify(input), fixture);
});

test('mixed v2 round trip preserves all native controls, curves, frames, legacy edits and original bytes', async () => {
  const input = mixed(), before = JSON.stringify(input), inputAssets = assets();
  const validated = validateWorkspaceSnapshot(input);
  assert.equal(JSON.stringify(validated), before);
  assert.equal(validated.photos[0].engine, 'canvas');
  const native = validated.photos[1];
  assert.equal(native.engine, 'lightcraft');
  if (native.engine !== 'lightcraft') throw new Error('native photo expected');
  assert.equal(Object.keys(native.edit.native.controls).length, nativeSchema.controls.length);
  native.edit.native.controls['light.exposure'] = 2;
  native.edit.native.curves!.master![0].y = .5;
  native.edit.captureFields!.pop();
  assert.equal(JSON.stringify(input), before);
  const file = await writeWorkspaceFile(input, inputAssets), loaded = await readWorkspaceFile(file);
  assert.equal(await file.slice(0, 8).text(), 'PFSTUDIO');
  assert.equal(JSON.stringify(loaded.snapshot), before);
  assert.equal(loaded.assets.size, 2); // Native copy shares immutable working/original keys.
  for (const [key, blob] of inputAssets) {
    assert.equal(loaded.assets.get(key)!.type, blob.type);
    assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  }
});

test('v2 requires explicit engines and refuses legacy/native fields from the other engine', () => {
  const cases: ((s: any) => void)[] = [
    s => { delete s.photos[0].engine; }, s => { delete s.photos[1].engine; },
    s => { s.photos[1].engine = 'future'; }, s => { s.photos[0].edit.native = initialNativeSettings(); },
    s => { s.photos[1].edit.brightness = 0; }, s => { s.photos[1].edit.exposure = 0; },
    s => { s.photos[1].edit.geometry = {}; }, s => { s.photos[1].edit.masks = []; },
    s => { s.photos[1].edit.curves = {}; }, s => { s.photos[1].edit.hsl = {}; },
    s => { s.photos[1].edit.extra = undefined; }, s => { delete s.photos[1].edit.native; },
  ];
  for (const change of cases) {
    const s = mixed(); change(s);
    assert.throws(() => validateWorkspaceSnapshot(s), change.toString());
  }
  const v1 = snapshot();
  for (const engine of ['canvas', 'lightcraft', undefined]) {
    assert.throws(() => validateWorkspaceSnapshot({ ...v1, photos: [{ ...v1.photos[0], engine }] }));
  }
});

test('workspace v2 preserves native v1 without upgrading and round-trips native v2 photo geometry and masks', async () => {
  const s = mixed(), photo = s.photos[1];
  if (photo.engine !== 'lightcraft') throw new Error('native photo expected');
  photo.edit.native = { ...initialNativeSettings(), controls: Object.fromEntries(nativeSchema.controls.filter(c => c.minVersion === 1).map(c => [c.id,c.min])) };
  const old = structuredClone(photo.edit.native);
  let restored = await readWorkspaceFile(await writeWorkspaceFile(s, assets()));
  assert.deepEqual((restored.snapshot.photos[1].edit as any).native, old);
  assert.equal(Object.keys(old.controls).length,47);
  photo.edit.native = { ...old, version: 2, treatment: 'bw', grainSeed: 4294967295,
    composition: { rotation: 90, flipX: true, flipY: false, crop: { x0:.125,y0:.25,x1:.875,y1:.875 } },
    masks: [{ id: 1, enabled: true, invert: false, shape: { kind:'radial',center:{x:.5,y:.6},rx:.2,ry:.1,angle:20,feather:50 },adjust:{exposure:1,contrast:0,saturation:0,amount:100} },
      { id: 2, enabled: false, invert: true, shape: {kind:'linear',start:{x:.1,y:.2},end:{x:.8,y:.9}},adjust:{exposure:0,contrast:30,saturation:-25,amount:150} }],
  };
  restored = await readWorkspaceFile(await writeWorkspaceFile(s, assets()));
  assert.deepEqual((restored.snapshot.photos[1].edit as any).native,photo.edit.native);
  assert.equal(restored.assets.size,2);
});

test('native imports require original, retain 12MP/20MiB limits and accept only the mountains JPEG demo', async () => {
  const s = mixed(), native = s.photos[1];
  assert.equal(native.engine, 'lightcraft');
  if (native.engine !== 'lightcraft' || !native.original) throw new Error('native original expected');
  native.original.width = 4000; native.original.height = 3000;
  assert.doesNotThrow(() => validateWorkspaceSnapshot(s));
  native.original.height++;
  assert.throws(() => validateWorkspaceSnapshot(s));
  for (const original of [undefined, null]) {
    const invalid: any = mixed(); invalid.photos[1].original = original;
    assert.throws(() => validateWorkspaceSnapshot(invalid));
  }
  const imported: any = mixed(); delete imported.photos[1].original;
  await assert.rejects(writeWorkspaceFile(imported, assets()));
  const demo: any = mixed(); delete demo.photos[1].assetKey; delete demo.photos[1].original;
  demo.photos[1].demoId = 'mountains'; demo.photos[1].width = 1280; demo.photos[1].height = 575;
  assert.doesNotThrow(() => validateWorkspaceSnapshot(demo));
  demo.photos[1].demoId = 'dunes';
  assert.throws(() => validateWorkspaceSnapshot(demo));
  const oversized = assets();
  oversized.set('original-1', new Blob([new Uint8Array(workspaceLimits.assetBytes + 1)], { type: 'image/jpeg' }));
  await assert.rejects(writeWorkspaceFile(mixed(), oversized));
  const legacy = snapshot(); legacy.photos[0].original!.width = 8000; legacy.photos[0].original!.height = 5000;
  assert.doesNotThrow(() => validateWorkspaceSnapshot(legacy));
});

test('v2 rejects unsafe native data before invoking getters or silently converting nonfinite values', () => {
  let getterCalls = 0;
  const changes: ((s: any) => void)[] = [
    s => { Object.defineProperty(s.photos[1].edit.native, 'controls', { enumerable: true, get() { getterCalls++; return {}; } }); },
    s => { Object.defineProperty(s.photos[1].edit.native.controls, 'light.exposure', { enumerable: true, get() { getterCalls++; return 1; } }); },
    s => { s.photos[1].edit.native.controls['light.exposure'] = NaN; },
    s => { s.photos[1].edit.native.curves.master[0].y = Infinity; },
    s => { s.photos[1].edit.native.controls = Object.create(null); },
    s => { s.photos[1].edit.native.curves.master = new Array(2); },
    s => { Object.defineProperty(s.photos[1].edit.native.controls, '__proto__', { value: {}, enumerable: true }); },
    s => { s.photos[1].edit.native.curves.master[0] = new Date(); },
    s => { s.photos[1].edit.native.extra = undefined; },
    s => { s.photos[1].edit.native.controls.unknown = 0; },
  ];
  for (const change of changes) { const s = mixed(); change(s); assert.throws(() => validateWorkspaceSnapshot(s)); }
  assert.equal(getterCalls, 0);
});

test('future workspace/native format versions, revisions, process and corrupt original reject atomically', async () => {
  const current = mixed(), before = JSON.stringify(current);
  const file = await writeWorkspaceFile(current, assets()), { manifest, payload } = await manifestOf(file);
  const changes: ((s: any) => void)[] = [
    s => { s.version = 38; }, s => { s.format = 'future'; },
    s => { s.photos[1].edit.native.format = 'future'; }, s => { s.photos[1].edit.native.version = 7; },
    s => { s.photos[1].edit.native.revision = 'future'; }, s => { s.photos[1].edit.native.process = 3; },
    s => { s.photos[1].edit.native.controls['light.exposure'] = 6; },
  ];
  for (const change of changes) {
    const altered = structuredClone(manifest); change(altered.snapshot);
    await assert.rejects(readWorkspaceFile(pack(altered, payload)));
  }
  await assert.rejects(readWorkspaceFile(pack(manifest, new Blob([payload.slice(0, payload.size - 1), new Uint8Array([99])]))));
  assert.equal(JSON.stringify(current), before);
});

test('workspace v19 round trips active and hidden instant logos and rejects them in older versions', async () => {
  const doc = { ...mixed(), version: 19 } as const;
  const [canvas, native] = doc.photos;
  canvas.edit.frameDesign = { instantLogo: 'auto', logo: 'none' };
  native.edit.frame = 'gallery';
  native.edit.frameDesign = { instantLogo: 'nikon', logo: 'canon', metadataOverrides: { lens: '50mm' } };
  const file = await writeWorkspaceFile(doc, assets());
  const { snapshot } = await readWorkspaceFile(file);
  assert.deepEqual(snapshot, JSON.parse(JSON.stringify(doc)));

  const { manifest, payload } = await manifestOf(file);
  for (const version of [4, 18]) {
    manifest.snapshot.version = version;
    await assert.rejects(readWorkspaceFile(pack(manifest, payload)));
  }
  for (const instantLogo of ['none', 'unknown', 'https://example.com/logo.svg', null, undefined]) {
    const invalid = structuredClone(doc);
    Object.assign(invalid.photos[1].edit.frameDesign!, { instantLogo });
    assert.throws(() => validateWorkspaceSnapshot(invalid), /작업 데이터/);
  }
});

test('workspace v20 round trips active and parked decorations and keeps legacy coordinates separate', async () => {
  const assetMap = assets();
  const old = { ...mixed(), version: 19 } as const;
  old.photos[0].edit.frameDesign = { instantLogo: 'auto', logoPositionX: 0, textPositionY: 1, logoSizePercent: 80 };
  const legacyFile = await writeWorkspaceFile(old, assetMap);
  const doc = { ...structuredClone(old), version: 20 } as const;
  const decorations = { decorationPositions: { caption: { x: 0, y: 1 }, logo: { x: .7, y: .2 } },
    whiteLogo: 'nikon', basicLogoSizePercent: 150 } as const;
  doc.photos[0].edit.frame = 'white';
  Object.assign(doc.photos[0].edit.frameDesign!, decorations);
  doc.photos[1].edit.frame = 'split-signature';
  doc.photos[1].edit.frameDesign = { ...decorations, footerLayout: { positions: { logo: { x: 1, y: 0 } } } };
  const file = await writeWorkspaceFile(doc, assetMap);
  const reopened = await readWorkspaceFile(file);
  assert.deepEqual(reopened.snapshot, JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());

  for (const frame of ['white', 'split-signature', 'none'] as const) {
    for (const [key, value] of Object.entries(decorations)) {
      const { manifest, payload } = await manifestOf(legacyFile);
      manifest.snapshot.photos[1].edit.frame = frame;
      manifest.snapshot.photos[1].edit.frameDesign = { [key]: value };
      await assert.rejects(readWorkspaceFile(pack(manifest, payload)), /작업 데이터/);
    }
  }
  const legacy = await readWorkspaceFile(legacyFile);
  assert.deepEqual(await (await writeWorkspaceFile(legacy.snapshot, legacy.assets)).arrayBuffer(), await legacyFile.arrayBuffer());
});

test('workspace v21 round trips active and parked instant footer heights and rejects older versions', async () => {
  const doc = { ...mixed(), version: 21 } as const;
  doc.photos[0].edit.frameDesign = { instantFooterHeight: 0 };
  doc.photos[1].edit.frame = 'gallery';
  doc.photos[1].edit.frameDesign = { instantFooterHeight: 40, footerHeight: 12 };
  const file = await writeWorkspaceFile(doc, assets());
  const reopened = await readWorkspaceFile(file);
  assert.deepEqual(reopened.snapshot, JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
  for (const photo of doc.photos) {
    const { manifest, payload } = await manifestOf(file);
    manifest.snapshot.version = 20;
    for (const other of manifest.snapshot.photos) {
      if (other.id !== photo.id) delete other.edit.frameDesign.instantFooterHeight;
    }
    await assert.rejects(readWorkspaceFile(pack(manifest, payload)), /작업 데이터/);
  }
  for (const instantFooterHeight of [undefined, null, '0', -0.1, 40.1, NaN, Infinity]) {
    const invalid = structuredClone(doc);
    Object.assign(invalid.photos[1].edit.frameDesign!, { instantFooterHeight });
    assert.throws(() => validateWorkspaceSnapshot(invalid), /작업 데이터/);
  }
});

test('workspace v22 round trips active and inactive footer heights across engines alongside legacy values', async () => {
  const doc = { ...mixed(), version: 22 } as const;
  doc.photos[0].edit.frameDesign = { footerHeights: { instant: 0, white: 100 }, instantFooterHeight: 20 };
  doc.photos[1].edit.frame = 'none';
  doc.photos[1].edit.frameDesign = { footerHeights: { 'split-signature': 12.5, 'instax-wide': 99 }, footerHeight: 12 };

  const file = await writeWorkspaceFile(doc, assets());
  const reopened = await readWorkspaceFile(file);
  assert.deepEqual(reopened.snapshot, JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
  const { manifest, payload } = await manifestOf(file);
  manifest.snapshot.version = 21;
  delete manifest.snapshot.photos[0].edit.frameDesign.footerHeights;
  await assert.rejects(readWorkspaceFile(pack(manifest, payload)), /작업 데이터/);
  delete manifest.snapshot.photos[1].edit.frameDesign.footerHeights;
  const legacy = await readWorkspaceFile(pack(manifest, payload));
  assert.equal(legacy.snapshot.photos[0].edit.frameDesign?.instantFooterHeight, 20);

  const getter = Object.defineProperty({}, 'instant', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const footerHeights of [undefined, {}, [], { none: 10 }, { white: 20, typo: 10 }, { instant: 101 }, getter]) {
    const invalid = structuredClone(doc);
    Object.assign(invalid.photos[0].edit.frameDesign!, { footerHeights });
    assert.throws(() => validateWorkspaceSnapshot(invalid), /작업 데이터/);
  }
});

test('v10 extends only the JPEG asset limit and retains the original bytes and built-in look', async () => {
  const doc = { ...mixed(), version: 10 } as const;
  const native = doc.photos[1];
  assert.equal(native.engine, 'lightcraft');
  assert.ok(native.original);
  Object.assign(native.original, { width: 6000, height: 4000 });
  native.edit.filmLook = { id: 'kodak-gold-200-e7022-v1', strength: 37 };
  const input = assets(), restored = await readWorkspaceFile(await writeWorkspaceFile(doc, input));
  assert.equal(restored.snapshot.version, 10);
  assert.deepEqual(restored.snapshot.photos[1], native);
  assert.deepEqual(await restored.assets.get(native.original.assetKey)!.arrayBuffer(), await input.get(native.original.assetKey)!.arrayBuffer());
  await assert.rejects(writeWorkspaceFile({ ...doc, version: 9 }, input));
  await assert.rejects(writeWorkspaceFile(doc, new Map(input).set(native.original.assetKey, input.get('working-1')!)));
  ++native.original.width;
  assert.throws(() => validateWorkspaceSnapshot(doc));
});

test('v11 round trips a 24MP PNG and the hash required to relink an external LUT', async () => {
  const doc = { ...mixed(), version: 11 } as const;
  const photo = doc.photos[1];
  assert.equal(photo.engine, 'lightcraft');
  assert.ok(photo.original);
  Object.assign(photo.original, { width: 6000, height: 4000 });
  const cubeLook = { name: 'demo.cube', sha256: 'ab'.repeat(32), strength: 37 };
  photo.edit.cubeLook = cubeLook;
  const input = assets();
  const png = input.get('working-1')!;
  input.set(photo.original.assetKey, png);
  const restored = await readWorkspaceFile(await writeWorkspaceFile(doc, input));
  assert.deepEqual(restored.snapshot, JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(await restored.assets.get(photo.original.assetKey)!.arrayBuffer(), await png.arrayBuffer());
  assert.throws(() => validateWorkspaceSnapshot({ ...doc, version: 10 }));
  photo.edit.cubeLook = { ...cubeLook, sha256: 'wrong' };
  assert.throws(() => validateWorkspaceSnapshot(doc));
  photo.edit.cubeLook = cubeLook;
  photo.edit.filmLook = { id: 'kodak-gold-200-e7022-v1', strength: 100 };
  assert.throws(() => validateWorkspaceSnapshot(doc));
});

test('v35 accepts expanded native dimensions and keeps old-version and wide-photo boundaries', () => {
  const doc = { ...mixed(), version: 35 } as const;
  const photo = doc.photos[1];
  assert.equal(photo.engine, 'lightcraft');
  assert.ok(photo.original);
  photo.original = { ...photo.original };
  for (const [width, height] of [[8000, 8000], [12288, 5000], [5000, 12288], [9000, 2000]]) {
    Object.assign(photo.original, { width, height });
    validateWorkspaceSnapshot(doc);
    assert.throws(() => validateWorkspaceSnapshot({ ...doc, version: 34 }));
  }
  for (const [width, height] of [[8001, 8000], [12289, 5000], [16000, 751]]) {
    Object.assign(photo.original, { width, height });
    assert.throws(() => validateWorkspaceSnapshot(doc));
  }
  Object.assign(photo.original, { width: 16000, height: 750 });
  validateWorkspaceSnapshot({ ...doc, version: 2 });
  validateWorkspaceSnapshot(doc);
});

test('v35 grants 128MiB only to native JPG and PNG original asset keys', () => {
  const doc = { ...mixed(), version: 35 } as const;
  const photo = doc.photos[1];
  assert.equal(photo.engine, 'lightcraft');
  assert.ok(photo.original);
  photo.original = { ...photo.original, assetKey: 'native-original' };
  const key = photo.original.assetKey, expanded = workspaceLimits.assetBytes + 1;
  for (const mime of ['image/jpeg', 'image/png']) {
    const descriptor = { key, mime, length: maxSourceBytes, sha256: 'ab'.repeat(32) };
    validateWorkspaceAssetDescriptor(descriptor);
    validateWorkspaceAssetReference(doc, key, mime, maxSourceBytes);
    assert.throws(() => validateWorkspaceAssetDescriptor({ ...descriptor, length: maxSourceBytes + 1 }));
    assert.throws(() => validateWorkspaceAssetReference(doc, key, mime, maxSourceBytes + 1), /128MiB/);
    assert.throws(() => validateWorkspaceAssetReference({ ...doc, version: 34 }, key, mime, expanded), /20MiB/);
  }
  assert.throws(() => validateWorkspaceAssetReference(doc, key, 'image/tiff', expanded), /20MiB/);
  assert.throws(() => validateWorkspaceAssetReference(doc, photo.assetKey, 'image/png', expanded), /20MiB/);
  const canvas = doc.photos[0];
  assert.ok(canvas.original);
  assert.throws(() => validateWorkspaceAssetReference(doc, canvas.original!.assetKey, 'image/jpeg', expanded), /20MiB/);
  const shared = { ...doc, photos: [{ ...canvas, original: { ...canvas.original, assetKey: key } }, photo] };
  assert.throws(() => validateWorkspaceAssetReference(shared, key, 'image/png', expanded), /20MiB/);
});

test('workspace v5 preserves native v3 and rejects a crop outside the angled source', async () => {
  const doc = { ...mixed(), version: 5 } as const;
  const photo = doc.photos[1];
  if (photo.engine !== 'lightcraft' || !photo.original) throw new Error('native original expected');
  const { width, height } = photo.original;
  const legacyFile = await writeWorkspaceFile(doc, assets());
  const legacy = await readWorkspaceFile(legacyFile);
  assert.deepEqual(await (await writeWorkspaceFile(legacy.snapshot, legacy.assets)).arrayBuffer(), await legacyFile.arrayBuffer());
  photo.edit.native = withAngle(initialNativeSettings(), 17.2, width, height);
  const saved = await writeWorkspaceFile(doc, assets()), loaded = await readWorkspaceFile(saved);
  assert.deepEqual((loaded.snapshot.photos[1].edit as typeof photo.edit).native, photo.edit.native);
  const { manifest, payload } = await manifestOf(saved);
  manifest.snapshot.photos[1].edit.native.composition.crop = { x0: 0, y0: 0, x1: 1, y1: 1 };
  await assert.rejects(readWorkspaceFile(pack(manifest, payload)));
});

test('작업 하나의 같은 Blob만 해시를 재사용하고 새 파일·새 읽기는 검증한다', async t => {
  const file = await writeWorkspaceFile(snapshot(), assets());
  const digest = t.mock.method(crypto.subtle, 'digest');
  const first = await readWorkspaceFile(file);
  assert.equal(digest.mock.callCount(), 2);
  await validateWorkspaceAssets(first.snapshot, first.assets, true, first);
  assert.equal(digest.mock.callCount(), 2);
  first.assets.set('original-1', assets().get('original-1')!);
  await validateWorkspaceAssets(first.snapshot, first.assets, true, first);
  assert.equal(digest.mock.callCount(), 3);
  await readWorkspaceFile(file);
  assert.equal(digest.mock.callCount(), 5);
  const bytes = new Uint8Array(await file.arrayBuffer());
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(readWorkspaceFile(new Blob([bytes])), /작업 데이터/);
});
