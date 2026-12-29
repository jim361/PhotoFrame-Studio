import test from 'node:test';
import * as frameText from '../src/frameText.ts';
import * as frameSettings from '../src/frame-ui/settings.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as documentApi from '../src/workspaceDocument.ts';
import * as storageApi from '../src/workspaceStorage.ts';
import * as externalLut from '../src/externalLut.ts';
import * as imageFormat from '../src/imageFormat.ts';
import * as preflight from '../src/imagePreflight.ts';
import { WorkspaceSaveQueue } from '../src/workspaceSaveQueue.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { defaultAdjustments } from '../src/adjustments.ts';
import { gold200 } from '../src/filmLook.ts';
import { readPortableWorkspace, writeWorkspacePng } from '../src/workspacePng.ts';
import { png as fixturePng, pngChunk } from './fixtures/captureFixture.ts';
import type { Photo } from '../src/editor';
import type { WorkspaceDocument, WorkspaceSnapshot, WorkspaceNativePhoto } from '../src/workspaceDocument';
import type { NativeSourceValidator } from '../src/workspaceSession';
import type { FrameDesign } from '../src/frame-ui/settings';

const { validateWorkspaceSnapshot, writeWorkspaceFile, readWorkspaceFile } = documentApi;
const frame = { frame: 'white' as const, frameWidth: 6, caption: '원본 보존' };
const canvasEdit = () => ({ ...defaultAdjustments, ...frame });

// Complete, uncompressed, single-IFD RGB16 TIFF: 2x1 pixels, orientation 6 => 1x2.
// Codec support is tested by the bridge owner; these bytes exercise storage identity and hashing.
function tiff(little = true): Blob {
  const count = 12, bits = 8 + 2 + count * 12 + 4, samples = bits + 6, pixels = samples + 6;
  const bytes = new Uint8Array(pixels + 12), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]); view.setUint32(4, 8, little); view.setUint16(8, count, little);
  const entries = [[256, 4, 1, 2], [257, 4, 1, 1], [258, 3, 3, bits], [259, 3, 1, 1],
    [262, 3, 1, 2], [273, 4, 1, pixels], [274, 3, 1, 6], [277, 3, 1, 3],
    [278, 4, 1, 1], [279, 4, 1, 12], [284, 3, 1, 1], [339, 3, 3, samples]];
  entries.forEach(([tag, type, length, value], i) => {
    const offset = 10 + i * 12;
    view.setUint16(offset, tag, little); view.setUint16(offset + 2, type, little); view.setUint32(offset + 4, length, little);
    if (type === 3 && length === 1) view.setUint16(offset + 8, value, little);
    else view.setUint32(offset + 8, value, little);
  });
  for (let i = 0; i < 3; i++) { view.setUint16(bits + i * 2, 16, little); view.setUint16(samples + i * 2, 1, little); }
  [0, 32768, 65535, 1, 32769, 65534].forEach((value, i) => view.setUint16(pixels + i * 2, value, little));
  return new Blob([bytes], { type: 'image/tiff' });
}
const png = () => new Blob([readFileSync(new URL('./fixtures/base.png', import.meta.url))], { type: 'image/png' });
const jpeg = () => new Blob([readFileSync(new URL('./fixtures/base.jpg', import.meta.url))], { type: 'image/jpeg' });
function snapshot(): Extract<WorkspaceSnapshot, { version: 3 }> {
  return { format: 'photoframe-workspace', version: 3, selectedId: 'native', photos: [{
    id: 'native', name: 'not-an-extension.jpg', engine: 'lightcraft', width: 640, height: 480, assetKey: 'working',
    original: { assetKey: 'original', width: 1, height: 2 }, edit: { ...frame, native: {
      ...initialNativeSettings(), version: 2, controls: { 'light.exposure': 1.25 },
      composition: { rotation: 90, flipX: true, flipY: false, crop: { x0: .1, y0: .2, x1: .8, y1: .9 } },
    } },
  }] };
}
const assets = (original = tiff()) => new Map([['working', png()], ['original', original]]);
function photo(): Extract<Photo, { engine: 'lightcraft' }> {
  const row = snapshot().photos[0] as WorkspaceNativePhoto;
  return { id: row.id, name: row.name, width: row.width, height: row.height, engine: 'lightcraft', edit: row.edit,
    src: 'blob:https://storage.test/working', original: { src: 'blob:https://storage.test/original', width: 1, height: 2 } };
}
async function unpack(file: Blob) {
  const length = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true);
  return { manifest: JSON.parse(await file.slice(12, 12 + length).text()), payload: file.slice(12 + length) };
}
function pack(manifest: unknown, payload: Blob) {
  const bytes = new TextEncoder().encode(JSON.stringify(manifest)), header = new Uint8Array(12);
  header.set(new TextEncoder().encode('PFSTUDIO')); new DataView(header.buffer).setUint32(8, bytes.length, true);
  return new Blob([header, bytes, payload]);
}

for (const little of [true, false]) test(`workspace v3 preserves complete ${little ? 'LE' : 'BE'} TIFF bytes and SHA in PFSTUDIO`, async () => {
  const input = snapshot(), blobs = assets(tiff(little)), before = JSON.stringify(input);
  const file = await writeWorkspaceFile(input, blobs), loaded = await readWorkspaceFile(file);
  assert.equal(await file.slice(0, 8).text(), 'PFSTUDIO'); assert.equal(JSON.stringify(loaded.snapshot), before);
  const { manifest } = await unpack(file), descriptor = manifest.assets.find((a: any) => a.key === 'original');
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', await blobs.get('original')!.arrayBuffer())).toString('hex');
  assert.equal(descriptor.sha256, hash); assert.equal(descriptor.mime, 'image/tiff');
  for (const [key, blob] of blobs) assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  assert.deepEqual(await (await writeWorkspaceFile(loaded.snapshot, loaded.assets)).arrayBuffer(), await file.arrayBuffer());
});

test('v9 film look preserves the TIFF original and its asset descriptor', async () => {
  const base = snapshot(), original = assets();
  const row = base.photos[0] as WorkspaceNativePhoto;
  const value: WorkspaceSnapshot = { ...base, version: 9, photos: [{ ...row, edit: { ...row.edit, filmLook: { id: gold200, strength: 57 } } }] };
  const output = await writeWorkspaceFile(value, original);
  const loaded = await readWorkspaceFile(output);
  assert.equal(loaded.snapshot.version, 9);
  assert.deepEqual(loaded.snapshot.photos[0].edit.filmLook, value.photos[0].edit.filmLook);
  assert.deepEqual(await loaded.assets.get('original')!.arrayBuffer(), await original.get('original')!.arrayBuffer());
});

test('TIFF is forbidden in v1/v2 and every v3 canvas/working/shared-invalid/unknown reference', async () => {
  const blobs = assets();
  const invalid: any[] = [
    { ...snapshot(), version: 2 },
    { ...snapshot(), version: 1, photos: [{ ...snapshot().photos[0], engine: undefined, edit: canvasEdit() }] },
    { ...snapshot(), photos: [{ ...snapshot().photos[0], engine: 'canvas', edit: canvasEdit() }] },
    { ...snapshot(), photos: [{ ...snapshot().photos[0], assetKey: 'original' }] },
    { ...snapshot(), photos: [{ ...snapshot().photos[0], original: undefined }] },
  ];
  delete invalid[1].photos[0].engine; // A valid legacy manifest still cannot contain TIFF assets.
  const shared = snapshot();
  shared.photos.push({ ...shared.photos[0], id: 'canvas', engine: 'canvas', edit: canvasEdit() }); invalid.push(shared);
  for (const value of invalid) await assert.rejects(writeWorkspaceFile(value, blobs));
  await assert.rejects(writeWorkspaceFile(snapshot(), new Map([...blobs, ['unreferenced', tiff()]])));
  await assert.rejects(writeWorkspaceFile(snapshot(), new Map([['working', png()]])));
  const valid = snapshot(); valid.photos.push({ ...valid.photos[0], id: 'native-copy' });
  valid.photos.push({ id: 'canvas', name: 'PNG', engine: 'canvas', width: 640, height: 480, assetKey: 'working', edit: canvasEdit() });
  assert.equal((await readWorkspaceFile(await writeWorkspaceFile(valid, blobs))).assets.size, 2);
});

test('classic TIFF magic is required; MIME/name, BigTIFF and truncated signatures cannot authorize assets', async () => {
  for (const blob of [tiff().slice(0, 7, 'image/tiff'),
    new Blob([new Uint8Array([73, 73, 43, 0, 8, 0, 0, 0])], { type: 'image/tiff' }),
    png().slice(0, png().size, 'image/tiff'), tiff().slice(0, tiff().size, 'image/jpeg'),
    new Blob(['scan.tiff'], { type: 'image/tiff' })]) await assert.rejects(writeWorkspaceFile(snapshot(), assets(blob)));
});

test('v3 keeps future/unknown field, cross-engine, original size and byte limits', async () => {
  const changes = [
    (s: any) => { s.version = 38; }, (s: any) => { s.revision = 1; }, (s: any) => { s.photos[0].engine = 'future'; },
    (s: any) => { s.photos[0].edit.geometry = {}; }, (s: any) => { s.photos[0].edit.native.process = 3; },
    (s: any) => { s.photos[0].original.width = 4000; s.photos[0].original.height = 3001; },
  ];
  for (const change of changes) { const value = snapshot(); change(value); assert.throws(() => validateWorkspaceSnapshot(value)); }
  const maximum = snapshot(); maximum.photos[0].original!.width = 4000; maximum.photos[0].original!.height = 3000;
  assert.doesNotThrow(() => validateWorkspaceSnapshot(maximum));
  await assert.rejects(writeWorkspaceFile(snapshot(), assets(new Blob([new Uint8Array(documentApi.workspaceLimits.assetBytes + 1)], { type: 'image/tiff' }))));
});

test('TIFF remains limited to 12MP and 20MiB in an expanded workspace', async () => {
  const value = { ...snapshot(), version: 35 } as const;
  const original = value.photos[0].original!;
  Object.assign(original, { width: 4000, height: 3000 });
  await writeWorkspaceFile(value, assets());
  assert.throws(() => documentApi.validateWorkspaceAssetReference(value, original.assetKey, 'image/tiff',
    documentApi.workspaceLimits.assetBytes + 1), /20MiB/);
  ++original.height;
  await assert.rejects(writeWorkspaceFile(value, assets()), /지원 범위/);
});

test('portable reader rejects downgrade, duplicate TIFF descriptors, wrong hashes and changed original bytes', async () => {
  const file = await writeWorkspaceFile(snapshot(), assets()), { manifest, payload } = await unpack(file);
  for (const changed of [
    { ...manifest, snapshot: { ...manifest.snapshot, version: 2 } },
    { ...manifest, assets: [...manifest.assets, manifest.assets[1]] },
    { ...manifest, assets: manifest.assets.map((a: any) => a.key === 'original' ? { ...a, sha256: '0'.repeat(64) } : a) },
  ]) await assert.rejects(readWorkspaceFile(pack(changed, payload)));
  await assert.rejects(readWorkspaceFile(pack(manifest, new Blob([payload.slice(0, -1), new Uint8Array([100])]))));
});

// Execute the actual session module in the same realm. Only browser decoding/URLs and IDB calls
// are mocked; real snapshot, magic, preflight, hash, container and queue implementations run.
const sessionSource = readFileSync(new URL('../src/workspaceSession.ts', import.meta.url), 'utf8');
const compiledSession = ts.transpileModule(sessionSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function sessionHarness(options: { stored?: WorkspaceDocument; saveError?: Error; desktop?: boolean; localId?: string; sessionId?: string; storageDenied?: boolean;
  cache?: Map<string, string>; cacheFull?: boolean; thumbnail?: () => string;
  beforeSave?: (revision: number) => Promise<void> } = {}) {
  const created: string[] = [], revoked: string[] = [], decoded: Blob[] = [], writes: unknown[][] = [];
  const pointerWrites: { storage: string; key: string; id: string }[] = [];
  const pointer = (storage: string, id: string) => ({
    getItem: (key: string) => {
      if (options.storageDenied) throw new Error('storage denied');
      return key === restoreKey ? options.cache?.get(key) ?? null : id;
    },
    setItem: (key: string, id: string) => {
      if (options.storageDenied) throw new Error('storage denied');
      if (key === restoreKey) {
        if (options.cacheFull) throw new Error('quota');
        options.cache?.set(key, id); return;
      }
      pointerWrites.push({ storage, key, id });
    },
  });
  class URLs extends URL {
    static createObjectURL() { const src = `blob:https://storage.test/generated-${created.length}`; created.push(src); return src; }
    static revokeObjectURL(src: string) { revoked.push(src); }
  }
  const dependencies: Record<string, unknown> = {
    './editor': { demoPhotos: [], libraryThumbnail: options.thumbnail, loadImage: async () => { throw new Error('unexpected image fallback'); } },
    './workspaceSaveQueue': { WorkspaceSaveQueue }, './desktopIO': { isDesktop: () => !!options.desktop },
    './workspaceDocument': documentApi, './imageFormat.ts': imageFormat, './imagePreflight': preflight, './frameText.ts': frameText, './nativeSettings': { initialNativeSettings },
    './frame-ui/settings.ts': frameSettings, './externalLut.ts': externalLut,
    './workspaceStorage': { ...storageApi,
      openWorkspace: async () => options.stored ? { ...options.stored, id: 'stored', revision: 7, updatedAt: 1, luts: new Map() } : null,
      saveWorkspace: async (...args: unknown[]) => {
        writes.push(args);
        if (options.saveError) throw options.saveError;
        const revision = Number(args[1]);
        await options.beforeSave?.(revision);
        return revision + 1;
      },
    },
  };
  const globals = {
    location: { search: '', href: 'https://storage.test/', origin: 'https://storage.test' }, URL: URLs,
    sessionStorage: pointer('session', options.sessionId ?? 'previous'), localStorage: pointer('local', options.localId ?? 'desktop-previous'),
    fetch: async () => { throw new Error('unregistered source'); },
    createImageBitmap: async (blob: Blob) => {
      assert.notEqual(blob.type, 'image/tiff', 'TIFF must never reach the browser decoder'); decoded.push(blob);
      return { ...preflight.encodedDimensions(new Uint8Array(await blob.arrayBuffer())), close() {} };
    },
  };
  const module = { exports: {} };
  vm.compileFunction(compiledSession, ['require', 'module', 'exports', ...Object.keys(globals)])((name: string) => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`); return dependencies[name];
  }, module, module.exports, ...Object.values(globals));
  const api = module.exports as typeof import('../src/workspaceSession');
  return { ...api, session: api.workspaceSession, created, revoked, decoded, writes, pointerWrites };
}
function register<T extends Photo>(harness: ReturnType<typeof sessionHarness>, item: T, original = tiff()): T {
  harness.session.register(item.src, png()); harness.session.register(item.original!.src, original); return item;
}
const oriented = async () => ({ orientedWidth: 1, orientedHeight: 2 });

test('saving a workspace copy with a marked logo preserves the original v20 file and TIFF bytes', async () => {
  const harness = sessionHarness(), item = register(harness, photo());
  const point = { x: 0, y: 1 };
  item.edit.frameDesign = { decorationPositions: { logo: point } };
  const originalFile = await harness.session.file([item], item.id);
  const original = await readWorkspaceFile(originalFile);
  assert.equal(original.snapshot.version, 20);
  const marked = { ...point, keepReserve: true as const };
  item.edit.frameDesign.decorationPositions = { logo: marked };
  const oldId = harness.session.id;
  await harness.session.copy([item], item.id);
  assert.notEqual(harness.session.id, oldId);
  assert.equal(harness.writes.length, 1);
  const [copyId, revision, snapshot, blobs] = harness.writes[0] as [string, number, WorkspaceSnapshot, Map<string, Blob>];
  assert.equal(copyId, harness.session.id);
  assert.equal(revision, 0);
  assert.equal(snapshot.version, 24);
  const copy = await readWorkspaceFile(await writeWorkspaceFile(snapshot, blobs));
  assert.deepEqual(copy.snapshot.photos[0].edit.frameDesign?.decorationPositions?.logo, marked);
  assert.notEqual(snapshot.photos[0].edit.frameDesign?.decorationPositions?.logo, marked);
  for (const [key, blob] of original.assets) assert.deepEqual(await copy.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  item.edit.frameDesign.decorationPositions = { logo: point };
  assert.deepEqual(await (await harness.session.file([item], item.id)).arrayBuffer(), await originalFile.arrayBuffer());
});

test('desktop restart pointer uses localStorage while browser keeps its session pointer', async () => {
  for (const desktop of [false, true]) {
    const harness = sessionHarness({ desktop });
    assert.equal(harness.session.id, desktop ? 'desktop-previous' : 'previous');
    const item = register(harness, photo());
    await harness.session.copy([item], item.id);
    assert.deepEqual(harness.pointerWrites, [{ storage: desktop ? 'local' : 'session', key: desktop ? 'desktop:photoframe-workspace:main' : 'photoframe-workspace:main', id: harness.session.id }]);
  }
});

test('invalid or denied restart pointers create a fresh safe ID without preventing editing', () => {
  for (const desktop of [false, true]) {
    for (const storageDenied of [false, true]) {
      const harness = sessionHarness({ desktop, storageDenied, localId: '../invalid', sessionId: '../invalid' });
      assert.match(harness.session.id, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
      assert.equal(harness.pointerWrites.length, storageDenied ? 0 : 1);
    }
  }
});

test('an empty snapshot waits behind the first save and restores as zero photos with no selection', async () => {
  let entered!: () => void, release!: () => void;
  const writing = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const harness = sessionHarness({ beforeSave: async revision => { if (revision === 0) { entered(); await blocked; } } });
  await harness.session.flush([], '');
  assert.deepEqual(harness.writes, []);
  const item = register(harness, photo());
  const first = assert.rejects(harness.session.save([item], item.id), /새 편집 요청으로 대체/);
  await writing;
  const clear = harness.session.flush([], '');
  release();
  await Promise.all([first, clear]);
  assert.deepEqual(harness.writes.map(args => args[1]), [0, 1]);
  const empty = harness.writes[1][2] as WorkspaceSnapshot;
  assert.deepEqual([empty.photos, empty.selectedId], [[], null]);
  const reopened = await sessionHarness({ stored: { snapshot: empty, assets: new Map() } }).session.boot();
  assert.deepEqual([reopened?.photos, reopened?.selectedId], [[], '']);
});

test('asset preflight counts actual unique source bytes before touching storage', async () => {
  const { assetBytes, totalBytes } = documentApi.workspaceLimits;
  assert.equal(totalBytes, 2 ** 32);
  const pixels = png(), original = jpeg();
  const canvasBlob = new Blob([pixels, new Uint8Array(assetBytes - pixels.size)], { type: 'image/png' });
  const originalBlob = new Blob([original, new Uint8Array(totalBytes / 32 - assetBytes - original.size)], { type: 'image/jpeg' });
  const harness = sessionHarness();
  const items = Array.from({ length: 32 }, (_, index) => {
    const item = photo();
    item.id += index; item.src += index; item.original!.src += index;
    harness.session.register(item.src, canvasBlob);
    harness.session.register(item.original!.src, originalBlob);
    return item;
  });
  await harness.session.preflightSources(items, items[0].id);
  const sharing = [...items, { ...items[0], id: 'share' }];
  assert.equal(await harness.session.imageBytes(sharing), totalBytes);
  await harness.session.preflightSources(sharing, items[0].id);
  harness.session.register(items[0].original!.src, new Blob([originalBlob, new Uint8Array(1)], { type: 'image/jpeg' }));
  await assert.rejects(harness.session.preflightSources(items, items[0].id), /4GiB/);
  harness.session.register(items[0].src, new Blob([canvasBlob, new Uint8Array(1)], { type: 'image/png' }));
  await assert.rejects(harness.session.preflightSources(items.slice(0, 1), items[0].id), /20MiB/);
  assert.deepEqual(harness.writes, []);
});

test('a PNG original over 20MiB selects v35 and reopens from a work PNG without a browser original decode', async () => {
  const harness = sessionHarness({ desktop: true }), working = png();
  const original = new Blob([fixturePng(null, [pngChunk('pfAD', Buffer.alloc(documentApi.workspaceLimits.assetBytes))])], { type: 'image/png' });
  const item = photo();
  Object.assign(item.original!, { width: 640, height: 480 });
  harness.session.register(item.src, working);
  harness.session.register(item.original!.src, working);
  assert.equal((await harness.session.capture([item], item.id)).snapshot.version, 2);
  const highResolution = { ...item, original: { ...item.original!, width: 8000, height: 8000 } };
  harness.session.preflightEdits([highResolution], item.id);
  assert.equal((await harness.session.capture([highResolution], item.id)).snapshot.version, 35);
  harness.session.register(item.original!.src, original);
  await harness.session.preflightSources([item], item.id);
  const captured = await harness.session.capture([item], item.id);
  assert.equal(captured.snapshot.version, 35);
  const legacyFile = await writeWorkspaceFile(captured.snapshot, captured.assets);
  const { manifest, payload } = await unpack(legacyFile);
  await assert.rejects(readWorkspaceFile(pack({ ...manifest, snapshot: { ...captured.snapshot, version: 34 } }, payload)), /20MiB/);
  const portable = await readPortableWorkspace(await writeWorkspacePng(working, legacyFile, captured.snapshot));
  assert.deepEqual(portable.document.snapshot, captured.snapshot);
  const originalKey = captured.snapshot.photos[0].original!.assetKey;
  assert.deepEqual(await portable.document.assets.get(originalKey)!.arrayBuffer(), await original.arrayBuffer());

  const wrongSize: NativeSourceValidator = async () => ({ orientedWidth: 480, orientedHeight: 640 });
  await assert.rejects(harness.restorePhotos(portable.document, wrongSize), /PNG 원본의 실제 방향 적용 크기/);
  assert.deepEqual(harness.revoked, harness.created);
  harness.decoded.length = 0;
  const restored = await harness.restorePhotos(portable.document, async blob => {
    assert.equal(blob.size, original.size);
    return { orientedWidth: 640, orientedHeight: 480 };
  });
  assert.deepEqual([restored.photos[0].original?.width, restored.photos[0].original?.height], [640, 480]);
  assert.deepEqual(harness.decoded.map(blob => blob.size), [working.size]);
});

test('capture normalizes MIME without changing bytes, detaches before await, and selects v3 by actual assets', async () => {
  const harness = sessionHarness(), original = tiff(false), raw = new File([original], 'disguised.jpg', { type: 'image/jpeg' });
  const item = register(harness, photo(), raw), before = structuredClone(item.edit);
  const pending = harness.session.capture([item], item.id);
  item.edit.native.controls['light.exposure'] = -2; item.edit.caption = 'later'; item.original!.width = 99;
  const captured = await pending;
  assert.equal(captured.snapshot.version, 3); assert.deepEqual(captured.snapshot.photos[0].edit, before);
  assert.equal(captured.snapshot.photos[0].original!.width, 1);
  const normalized = await harness.session.sourceBlob(item.original!.src);
  assert.equal(normalized.type, 'image/tiff'); assert.deepEqual(await normalized.arrayBuffer(), await raw.arrayBuffer());
  assert.equal(await harness.session.sourceBlob(item.original!.src), normalized);
  assert.equal(captured.assets.get(captured.snapshot.photos[0].original!.assetKey), normalized);
  const loaded = await readWorkspaceFile(await writeWorkspaceFile(captured.snapshot, captured.assets));
  assert.deepEqual(loaded.snapshot, captured.snapshot);
});

test('capture picks v5 only for overrides or film, preserves TIFF bytes and reopens with unchanged capture metadata', async () => {
  const harness = sessionHarness(), item = register(harness, photo());
  const source = Object.freeze({ status: 'present' as const, camera: 'Original', details: Object.freeze({ iso: 125 }) });
  item.metadata = source;
  item.edit.frame = 'gallery';
  item.edit.filmName = 'Stored film name';
  item.edit.frameDesign = { fields: ['camera'], cameraLabel: 'Legacy' };
  const old = await harness.session.capture([item], item.id);
  assert.equal(old.snapshot.version, 4);
  const legacyFile = await writeWorkspaceFile(old.snapshot, old.assets);
  const legacy = await readWorkspaceFile(legacyFile);
  assert.deepEqual(await (await writeWorkspaceFile(legacy.snapshot, legacy.assets)).arrayBuffer(), await legacyFile.arrayBuffer());

  const designs: FrameDesign[] = [{ metadataOverrides: { camera: '', iso: null } }, { fields: ['film'] }];
  for (const design of designs) {
    item.edit.frameDesign = design;
    const before = structuredClone(item.edit);
    const pending = harness.session.file([item], item.id);
    if (item.edit.frameDesign.metadataOverrides) item.edit.frameDesign.metadataOverrides.iso = 400;
    const reopened = await readWorkspaceFile(await pending);
    assert.equal(reopened.snapshot.version, 5);
    assert.deepEqual(reopened.snapshot.photos[0].edit, before);
    assert.deepEqual(reopened.snapshot.photos[0].metadata, source);
    for (const [key, blob] of old.assets) assert.deepEqual(await reopened.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
    const validator: NativeSourceValidator = async blob => {
      assert.equal(blob.type, 'image/tiff');
      return oriented();
    };
    const restored = await harness.restorePhotos(reopened, validator);
    assert.deepEqual(restored.photos[0].edit, before);
    assert.deepEqual(restored.photos[0].metadata, source);
  }
  item.edit.frameDesign = { fields: ['camera'] };
  assert.equal((await harness.session.capture([item], item.id)).snapshot.version, 4);
});

test('capture retains v1/v2 JSON and portable bytes without TIFF and rejects canvas TIFF sources', async () => {
  for (const native of [false, true]) {
    const harness = sessionHarness(), item: Photo = native ? photo() : { ...photo(), engine: 'canvas', edit: canvasEdit() };
    register(harness, item, jpeg());
    item.original!.width = 640; item.original!.height = 480;
    const captured = await harness.session.capture([item], item.id);
    assert.equal(captured.snapshot.version, native ? 2 : 1);
    assert.equal(Object.hasOwn(captured.snapshot.photos[0], 'engine'), native);
    const file = await writeWorkspaceFile(captured.snapshot, captured.assets), loaded = await readWorkspaceFile(file);
    assert.equal(JSON.stringify(loaded.snapshot), JSON.stringify(captured.snapshot));
    assert.deepEqual(await (await harness.session.file([item], item.id)).arrayBuffer(), await file.arrayBuffer());
  }
  const harness = sessionHarness(), native = register(harness, photo());
  await assert.rejects(harness.session.capture([{ ...native, engine: 'canvas', edit: canvasEdit() }], native.id));
});

test('TIFF clones share immutable asset keys while forget/relink keeps the other URLs and original alive', async () => {
  const harness = sessionHarness(), item = register(harness, photo()), before = await harness.session.capture([item], item.id);
  const sources = await harness.session.cloneSources(item), copy = { ...item, id: 'copy', src: sources.src, original: sources.original };
  assert.notEqual(copy.src, item.src); assert.notEqual(copy.original!.src, item.original!.src); assert.equal(sources.urls.length, 2);
  harness.session.forget(item.src); harness.session.forget(item.original!.src);
  harness.session.register(item.original!.src, jpeg());
  const captured = await harness.session.capture([copy], copy.id);
  assert.equal(captured.snapshot.version, 3);
  assert.equal(captured.snapshot.photos[0].original!.assetKey, before.snapshot.photos[0].original!.assetKey);
  for (const [key, blob] of before.assets) assert.equal(captured.assets.get(key), blob);
  const ownBlob = await harness.session.sourceBlob(copy.original!.src); assert.equal(ownBlob.type, 'image/tiff');
  assert.equal((await harness.session.sourceBlob(item.original!.src)).type, 'image/jpeg');
});

test('restore uses full-settings hook source orientation, ignoring raw or cropped output dimensions', async () => {
  const harness = sessionHarness(), document = { snapshot: snapshot(), assets: assets() }; let calls = 0;
  const restored = await harness.restorePhotos(document, async (blob, settings) => {
    calls++; assert.equal(blob, document.assets.get('original')); assert.deepEqual(settings, (document.snapshot.photos[0].edit as any).native);
    return { orientedWidth: 1, orientedHeight: 2, sourceWidth: 2, sourceHeight: 1, width: 300, height: 200 };
  });
  assert.equal(calls, 1); assert.equal(harness.decoded.length, 1); assert.equal(harness.decoded[0].type, 'image/png');
  assert.equal(restored.photos[0].original!.width, 1); assert.equal(restored.photos[0].original!.height, 2);
  assert.deepEqual(restored.photos[0].edit, document.snapshot.photos[0].edit); assert.equal(restored.photos[0].engine, 'lightcraft');
});

test('TIFF restore rejects absent/noninteger/wrong source metadata even when rendered width and height match', async () => {
  for (const value of [undefined, {}, { width: 1, height: 2 }, { orientedWidth: 2, orientedHeight: 1, width: 1, height: 2 },
    { orientedWidth: 1, orientedHeight: 2.1 }, { orientedWidth: NaN, orientedHeight: 2 },
    { orientedWidth: '1', orientedHeight: 2 }, { orientedWidth: 0, orientedHeight: 2 }]) {
    const harness = sessionHarness();
    await assert.rejects(harness.restorePhotos({ snapshot: snapshot(), assets: assets() }, (async () => value) as NativeSourceValidator), /TIFF 원본/);
    assert.equal(harness.created.length, 1); assert.deepEqual(harness.revoked, harness.created);
    assert.equal(harness.decoded.length, 1);
  }
  const harness = sessionHarness();
  await assert.rejects(harness.restorePhotos({ snapshot: snapshot(), assets: assets() }), /원본 검증/);
  assert.deepEqual(harness.created, []);
});

test('JPG/PNG native restore keeps void hook compatibility and browser checks for both images', async () => {
  for (const original of [jpeg(), png()]) {
    const harness = sessionHarness(), value = { ...snapshot(), version: 2 as const };
    value.photos[0].original!.width = 640; value.photos[0].original!.height = 480;
    await harness.restorePhotos({ snapshot: value, assets: assets(original) }, async () => {});
    assert.equal(harness.decoded.length, 2);
  }
});

const restoreKey = 'photoframe.restore-checks.v1';
function twoOriginals() {
  const value = snapshot(), files = assets(jpeg());
  const first = value.photos[0] as WorkspaceNativePhoto;
  first.original = { assetKey: 'original', width: 640, height: 480 };
  const second = structuredClone(first);
  second.id = 'second'; second.original!.assetKey = 'second-original';
  value.photos.push(second);
  files.set('second-original', png());
  return { snapshot: value, assets: files };
}
function nativeProbe() {
  const probe = { calls: [] as (string | undefined)[], fingerprint: 'a'.repeat(64) };
  const validate: NativeSourceValidator = async (_blob, _settings, sourceHash) => {
    probe.calls.push(sourceHash);
    return { runtime: 'native-helper', rendererFingerprint: probe.fingerprint, sourceHash, orientedWidth: 640, orientedHeight: 480 };
  };
  return { probe, validate };
}

test('desktop verifies only one working image ahead and keeps thumbnails out of the photo and saved assets', async () => {
  const stored = twoOriginals(), third = structuredClone(stored.snapshot.photos[0]);
  third.id = 'third'; stored.snapshot.photos.push(third);
  let count = 0;
  const h = sessionHarness({ stored, desktop: true, thumbnail: () => 'data:image/png;base64,small' + ++count });
  const { validate } = nativeProbe();
  let first = true;
  h.session.setNativeSourceValidator(async (...args) => {
    if (first) {
      first = false;
      for (let i = 0; i < 20 && count < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(count, 2);
    }
    return validate(...args);
  });
  const restored = (await h.session.boot())!;
  assert.equal(count, 3);
  const photo = restored.photos[0], src = photo.src;
  assert.match(h.session.listImage(src), /^data:image\/png/);
  assert.equal(h.session.listImage(photo.original!.src), photo.original!.src);
  assert.equal(await h.session.sourceBlob(src), stored.assets.get('working'));
  assert.ok(!JSON.stringify(restored.photos).includes('base64'));
  const clone = await h.session.cloneSources(photo);
  assert.equal(h.session.listImage(clone.src), h.session.listImage(src));
  h.session.forget(src);
  assert.equal(h.session.listImage(src), src);
  assert.notEqual(h.session.listImage(clone.src), clone.src);
});

test('prefetched working PNG mismatch is reported in order and never publishes a partial workspace', async () => {
  const stored = twoOriginals(), cache = new Map<string, string>();
  stored.snapshot.photos[1].name = 'bad-next.jpg';
  stored.snapshot.photos[1].width++;
  const h = sessionHarness({ stored, desktop: true, cache });
  const { validate, probe } = nativeProbe();
  const old = h.session.id;
  h.session.setNativeSourceValidator(validate);
  await assert.rejects(h.session.open('stored'), /bad-next\.jpg.*실제 크기/);
  assert.equal(probe.calls.length, 1);
  assert.equal(h.session.id, old);
  assert.equal(cache.size, 0); assert.deepEqual(h.revoked, h.created);
});

test('failure of the current original takes precedence over a later working image error', async () => {
  const stored = twoOriginals();
  stored.snapshot.photos[1].width++;
  const h = sessionHarness({ stored, desktop: true });
  h.session.setNativeSourceValidator(async () => { throw new Error('first failure'); });
  await assert.rejects(h.session.open('stored'), /first failure/);
  assert.deepEqual(h.revoked, h.created);
});

test('desktop boot and reopen probe the live engine and reuse only identical verified inputs', async () => {
  const stored = twoOriginals(), cache = new Map<string, string>(), { probe, validate } = nativeProbe();
  const boot = sessionHarness({ stored, desktop: true, cache }), progress: string[] = [];
  boot.session.setNativeSourceValidator(validate);
  const counts: number[][] = [];
  await boot.session.boot((text, { completed, total }) => {
    progress.push(text);
    counts.push([completed, total]);
  });
  assert.deepEqual(counts, [[0, 2], [1, 2]], 'the photo under validation is not yet restored');
  assert.deepEqual(progress, ['사진 복원 중 · 1/2장', '사진 복원 중 · 2/2장']);
  assert.equal(probe.calls.length, 2);
  assert.ok(probe.calls.every(hash => hash && /^[0-9a-f]{64}$/.test(hash)));
  assert.equal(boot.decoded.length, 2, 'only working images reach the browser');
  assert.match(cache.get(restoreKey)!, /^\["[a-f0-9]{64}","[a-f0-9]{64}"\]$/);
  const next = sessionHarness({ stored, desktop: true, cache });
  next.session.setNativeSourceValidator(validate);
  const reopen = async (expected: number) => {
    probe.calls.length = 0;
    assert.equal((await next.session.open('stored')).photos.length, 2);
    assert.equal(probe.calls.length, expected);
  };
  await reopen(1);
  assert.equal(next.decoded.length, 2);
  const row = stored.snapshot.photos[1] as WorkspaceNativePhoto;
  row.edit.native.controls['light.exposure'] = 0.25;
  await reopen(2);
  await reopen(1);
  stored.assets.set('second-original', new Blob([png(), 'new bytes'], { type: 'image/png' }));
  await reopen(2);
  probe.fingerprint = 'b'.repeat(64);
  await reopen(2);
  await reopen(1);
  row.original!.width++;
  await assert.rejects(next.session.open('stored'), /실제 방향 적용 크기/);
  row.original!.width--;
  probe.calls.length = 0;
  await next.session.import(stored);
  assert.deepEqual(probe.calls, [undefined, undefined], 'portable files always run full validation');
});

test('a failed native probe or a later mismatch cannot publish partial checks or replace the previous work', async () => {
  for (const failure of ['offline', 'hash', 'size']) {
    const stored = twoOriginals(), cache = new Map<string, string>(), { validate } = nativeProbe();
    const h = sessionHarness({ stored, desktop: true, cache });
    const previous = h.session.id;
    h.session.setNativeSourceValidator(async (...args) => {
      if (failure === 'offline') throw new Error('offline');
      const checked = await validate(...args);
      if (args[0] === stored.assets.get('original')) return checked;
      assert.ok(checked);
      return failure === 'hash' ? { ...checked, sourceHash: 'b'.repeat(64) } : { ...checked, orientedHeight: 481 };
    });
    await assert.rejects(h.session.open('stored'), /offline|원본 검증 결과|실제 방향 적용 크기/);
    assert.equal(cache.size, 0);
    assert.equal(h.session.id, previous);
    assert.deepEqual(h.created, h.revoked);
  }
});

test('malformed, oversized, denied or full cache does not prevent restoring or permit skipping checks', async () => {
  for (const bad of ['{', JSON.stringify(['x']), JSON.stringify(Array(97).fill('a'.repeat(64))), 'denied', 'full']) {
    const cache = new Map([[restoreKey, bad]]), { probe, validate } = nativeProbe();
    const h = sessionHarness({ stored: twoOriginals(), desktop: true, cache, storageDenied: bad === 'denied', cacheFull: bad === 'full' });
    h.session.setNativeSourceValidator(validate);
    assert.equal((await h.session.boot())?.photos.length, 2);
    assert.equal(probe.calls.length, 2);
  }
});

test('local TIFF still uses the strict source check on every open and never writes restore digests', async () => {
  const cache = new Map<string, string>(), stored = { snapshot: snapshot(), assets: assets() };
  const h = sessionHarness({ stored, desktop: true, cache });
  let calls = 0;
  h.session.setNativeSourceValidator(async (_blob, _settings, hash) => {
    calls++; assert.equal(hash, undefined);
    return { runtime: 'native-helper', rendererFingerprint: 'a'.repeat(64), orientedWidth: 1, orientedHeight: 2 };
  });
  await h.session.boot(); await h.session.open('stored');
  assert.equal(calls, 2); assert.equal(cache.size, 0);
});

test('strict TIFF restore failure is atomic for import/open and cleans already-created URLs', async () => {
  for (const operation of ['import', 'open'] as const) {
    const value = snapshot(); value.photos.push({ ...structuredClone(value.photos[0]), id: 'second' });
    const document = { snapshot: value, assets: assets() }, harness = sessionHarness({ stored: document });
    const old = register(harness, photo()), previous = await harness.session.capture([old], old.id), id = harness.session.id;
    let calls = 0;
    harness.session.setNativeSourceValidator(async () => { if (++calls === 2) throw new Error('strict codec rejected'); return oriented(); });
    await assert.rejects(operation === 'import' ? harness.session.import(document) : harness.session.open('stored'), /strict codec rejected/);
    assert.equal(calls, 2); assert.equal(harness.session.id, id); assert.equal(harness.session.revision, 0); assert.equal(harness.writes.length, 0);
    assert.equal(harness.created.length, 3); assert.deepEqual(harness.revoked, harness.created);
    assert.deepEqual((await harness.session.capture([old], old.id)).snapshot, previous.snapshot);
  }
});

test('failed photo restore identifies the source while retaining the current session and portable backup', async () => {
  for (const operation of ['boot', 'import', 'open'] as const) {
    const value = snapshot();
    value.photos.push({ ...structuredClone(value.photos[0]), id: 'bad-tiff', name: '비트 순서 2 스캔.tif' });
    const document = { snapshot: value, assets: assets() }, harness = sessionHarness({ stored: document });
    const old = register(harness, photo()), id = harness.session.id;
    const backup = await harness.session.file([old], old.id);
    const incoming = await writeWorkspaceFile(document.snapshot, document.assets);
    let calls = 0;
    harness.session.setNativeSourceValidator(async () => {
      if (++calls === 2) throw new Error('이 TIFF의 픽셀 비트 순서는 아직 지원하지 않습니다.');
      return oriented();
    });
    await assert.rejects(operation === 'boot' ? harness.session.boot() : operation === 'import'
      ? harness.session.import(document) : harness.session.open('stored'), /비트 순서 2 스캔\.tif.*비트 순서.*원본.*변경하지/);
    assert.equal(harness.session.id, id); assert.equal(harness.session.revision, 0);
    assert.deepEqual(harness.writes, []); assert.deepEqual(harness.pointerWrites, []);
    assert.deepEqual(harness.revoked, harness.created);
    assert.deepEqual(await (await harness.session.file([old], old.id)).arrayBuffer(), await backup.arrayBuffer());
    assert.deepEqual(await (await writeWorkspaceFile(document.snapshot, document.assets)).arrayBuffer(), await incoming.arrayBuffer());
  }
});

test('TIFF working PNG still requires browser dimension verification', async () => {
  const harness = sessionHarness(), value = snapshot(); value.photos[0].width = 63;
  let called = false;
  await assert.rejects(harness.restorePhotos({ snapshot: value, assets: assets() }, async () => { called = true; return oriented(); }), /실제 크기/);
  assert.equal(called, false); assert.equal(harness.decoded.length, 1); assert.deepEqual(harness.created, []);
});

test('TIFF import save failure preserves the active handle and revokes restored URLs', async () => {
  const harness = sessionHarness({ saveError: new Error('quota') }), old = register(harness, photo());
  const previous = await harness.session.capture([old], old.id); harness.session.setNativeSourceValidator(oriented);
  await assert.rejects(harness.session.import({ snapshot: snapshot(), assets: assets() }), /quota/);
  assert.equal(harness.session.id, 'previous'); assert.equal(harness.created.length, 2); assert.deepEqual(harness.revoked, harness.created);
  assert.deepEqual((await harness.session.capture([old], old.id)).snapshot, previous.snapshot);
});

test('successful TIFF import/open activates only validated sources and preserves capture v3', async () => {
  for (const operation of ['import', 'open'] as const) {
    const document = { snapshot: snapshot(), assets: assets() }, harness = sessionHarness({ stored: document });
    harness.session.setNativeSourceValidator(oriented);
    const restored = operation === 'import' ? await harness.session.import(document) : await harness.session.open('stored');
    assert.notEqual(harness.session.id, 'previous'); assert.equal(harness.session.revision, operation === 'open' ? 7 : 1);
    assert.equal(harness.writes.length, operation === 'import' ? 1 : 0); assert.deepEqual(harness.revoked, []);
    const captured = await harness.session.capture(restored.photos, restored.selectedId);
    assert.deepEqual(captured.snapshot, document.snapshot);
    for (const [key, blob] of document.assets) assert.equal(captured.assets.get(key), blob);
  }
});


test('v4 TIFF capture, file read and restore preserve new designs without downgrading', async () => {
  const h = sessionHarness();
  const item = register(h, photo());
  item.edit.frame = 'instax-square';
  item.edit.frameDesign = { fit: 'cover', positionX: .8, fields: ['iso', 'time'], author: '이름' };
  item.metadata = { status: 'present', settings: 'ISO 400', details: { iso: 400, focalLength35mm: 75, dateTime: '2024:02:29 23:45:06' } };
  const captured = await h.session.capture([item], item.id);
  item.edit.frameDesign.fields!.push('camera'); item.metadata.details!.iso = 800;
  assert.equal(captured.snapshot.version, 4); assert.equal(captured.snapshot.photos[0].engine, 'lightcraft');
  assert.deepEqual(captured.snapshot.photos[0].edit.frameDesign!.fields, ['iso', 'time']);
  assert.equal(captured.snapshot.photos[0].metadata!.details!.iso, 400);
  const loaded = await readWorkspaceFile(await writeWorkspaceFile(captured.snapshot, captured.assets));
  assert.deepEqual(loaded.snapshot, captured.snapshot);
  h.session.setNativeSourceValidator(oriented);
  const restored = await h.session.import(loaded);
  const recaptured = await h.session.capture(restored.photos, restored.selectedId);
  assert.equal(recaptured.snapshot.version, 4);
  for (const [key, bytes] of captured.assets) assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await bytes.arrayBuffer());
});

test('v6 TIFF capture, file read, import and recapture retain independent sides and original bytes', async () => {
  const h = sessionHarness(), item = register(h, photo());
  item.edit.frame = 'gallery';
  item.edit.frameMargins = { top: 0, right: 4, bottom: 28, left: 12 };
  item.edit.frameDesign = { fields: ['camera', 'film'], metadataOverrides: { camera: '직접 카메라', iso: null } };
  const captured = await h.session.capture([item], item.id);
  assert.equal(captured.snapshot.version, 6);
  const file = await writeWorkspaceFile(captured.snapshot, captured.assets), loaded = await readWorkspaceFile(file);
  h.session.setNativeSourceValidator(oriented);
  const restored = await h.session.import(loaded);
  const recaptured = await h.session.capture(restored.photos, restored.selectedId);
  assert.deepEqual(recaptured.snapshot, captured.snapshot);
  assert.deepEqual(await (await writeWorkspaceFile(recaptured.snapshot, recaptured.assets)).arrayBuffer(), await file.arrayBuffer());
  for (const [key, bytes] of captured.assets) assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await bytes.arrayBuffer());
});

test('capture selects v4 independently for a new frame, design options or metadata details in Canvas', async () => {
  for (const patch of [
    (item: Photo) => { item.edit.frame = 'exif-bar'; },
    (item: Photo) => { item.edit.frameDesign = { background: 'black' }; },
    (item: Photo) => { item.metadata = { status: 'present', details: { iso: 100 } }; },
  ]) {
    const h = sessionHarness(), item: Photo = { ...photo(), engine: 'canvas', edit: canvasEdit() };
    register(h, item, jpeg()); patch(item);
    const captured = await h.session.capture([item], item.id);
    assert.equal(captured.snapshot.version, 4); assert.equal(captured.snapshot.photos[0].engine, 'canvas');
    const loaded = await readWorkspaceFile(await writeWorkspaceFile(captured.snapshot, captured.assets));
    assert.deepEqual(loaded.snapshot, captured.snapshot);
  }
});

test('native restore errors identify the photo and verified source format while preserving the cause', async () => {
  for (const original of [tiff(), jpeg(), png()]) {
    const harness = sessionHarness(), value = snapshot();
    value.photos[0].name = '문제 스캔 원본.jpg';
    const cause = new Error('strict codec rejected');
    await assert.rejects(harness.restorePhotos({ snapshot: value, assets: assets(original) }, async () => { throw cause; }), error => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(value.photos[0].name));
      assert.ok(error.message.includes(`${original.type === 'image/tiff' ? 'TIFF' : original.type === 'image/jpeg' ? 'JPG' : 'PNG'} 원본`));
      assert.match(error.message, /strict codec rejected/); assert.equal(error.cause, cause);
      return true;
    });
    assert.deepEqual(harness.revoked, harness.created);
  }
});
