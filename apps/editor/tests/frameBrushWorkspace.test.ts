import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import * as documents from '../src/workspaceDocument.ts';
import * as preflight from '../src/imagePreflight.ts';
import * as imageFormat from '../src/imageFormat.ts';
import * as frameText from '../src/frameText.ts';
import * as frameSettings from '../src/frame-ui/settings.ts';
import * as externalLut from '../src/externalLut.ts';
import { WorkspaceSaveQueue } from '../src/workspaceSaveQueue.ts';
import { initialNativeSettings, nativeColorRecipe, serializeNativeSettings } from '../src/nativeSettings.ts';
import { frameStylePatch, extractFrameStyle } from '../src/frame-ui/styleLibrary.ts';
import { emptyHistory, recordEdit, travelHistory } from '../src/editHistory.ts';
import { brushFramePhoto, fixturePng, fixtureTiff, fixtureSize } from './fixtures/frameBrushFixture.ts';
import type { Photo, NativeEdit } from '../src/editor';
import type { WorkspaceDocument } from '../src/workspaceDocument';
import { applyBatchPatch, createBatchPatch, travelPhotoHistory } from '../src/batchEdit.ts';
import { defaultAdjustments } from '../src/adjustments.ts';

const { readWorkspaceFile, writeWorkspaceFile, validateWorkspaceSnapshot } = documents;
const compiled = ts.transpileModule(readFileSync(new URL('../src/workspaceSession.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function sessionFixture() {
  const saved = new Map<string, WorkspaceDocument>(), writes: any[] = [], created: string[] = [], revoked: string[] = [];
  let pointer = 'previous';
  class URLs extends URL {
    static createObjectURL() { const url = `blob:https://fixture.test/${created.length}`; created.push(url); return url; }
    static revokeObjectURL(url: string) { revoked.push(url); }
  }
  const deps: Record<string, unknown> = {
    './editor': { demoPhotos: [] }, './workspaceSaveQueue': { WorkspaceSaveQueue }, './workspaceDocument': documents,
    './frame-ui/settings.ts': frameSettings, './externalLut.ts': externalLut,
    './imageFormat.ts': imageFormat, './imagePreflight': preflight, './desktopIO': { isDesktop: () => true }, './frameText.ts': frameText, './nativeSettings': { initialNativeSettings },
    './workspaceStorage': {
      saveWorkspace: async (id: string, revision: number, snapshot: any, assets: Map<string, Blob>) => {
        const retained = new Map([...(saved.get(id)?.assets ?? []), ...assets]);
        const keys = documents.workspaceAssetKeys(snapshot);
        const document = { snapshot: validateWorkspaceSnapshot(snapshot), assets: new Map([...retained].filter(([key]) => keys.has(key))) };
        await documents.validateWorkspaceAssets(document.snapshot, document.assets);
        saved.set(id, document); writes.push({ id, revision, document }); return revision + 1;
      },
      openWorkspace: async (id: string) => saved.has(id) ? { ...saved.get(id), id, revision: 1, luts: new Map() } : null,
    },
  };
  const globals = { location: { search: '', origin: 'https://fixture.test', href: 'https://fixture.test/' }, URL: URLs,
    localStorage: { getItem: () => pointer, setItem: (_key: string, id: string) => { pointer = id; } },
    fetch: () => { throw new Error('Unregistered source must not be fetched'); },
    createImageBitmap: async (blob: Blob) => {
      assert.notEqual(blob.type, 'image/tiff');
      return { ...preflight.encodedDimensions(new Uint8Array(await blob.arrayBuffer())), close() {} };
    },
  };
  const module = { exports: {} as typeof import('../src/workspaceSession') };
  vm.compileFunction(compiled, ['require', 'module', 'exports', ...Object.keys(globals)])((key: string) => {
    assert.ok(key in deps, key); return deps[key];
  }, module, module.exports, ...Object.values(globals));
  const session = module.exports.workspaceSession;
  session.setNativeSourceValidator(async (_blob, settings) => {
    serializeNativeSettings(settings!); return { orientedWidth: fixtureSize.width, orientedHeight: fixtureSize.height };
  });
  return { session, saved, writes, created, revoked };
}
function register(h: ReturnType<typeof sessionFixture>, original: Blob) {
  const main = brushFramePhoto(), second = { ...structuredClone(main), id: 'other', name: '다른 사진', edit: structuredClone(main.edit) };
  second.edit.caption = '다른 문구'; second.edit.frameMargins!.left = 23;
  h.session.register(main.src, fixturePng()); h.session.register(main.original!.src, original);
  return { main, photos: [second, main] };
}
async function assetHashes(assets: Map<string, Blob>) {
  return Promise.all([...assets].map(async ([key, blob]) => [key, blob.type, createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex')]));
}

for (const engine of ['lightcraft', 'canvas'] as const) test(`batch JSON recipe: ${engine} selection, atomic history, autosave and portable file round trip`, async () => {
  const h = sessionFixture(), { main } = register(h, fixturePng());
  const native = [main, { ...structuredClone(main), id: 'second', name: '두 번째', edit: { ...structuredClone(main.edit), caption: '두 번째 문구' } }];
  const chosen: Photo[] = engine === 'lightcraft' ? native : native.map(p => ({ ...p, engine: 'canvas' as const,
    edit: { ...defaultAdjustments, frame: 'white', frameWidth: 8, caption: p.edit.caption, details: { clarity: 33, sharpen: 7 },
      geometry: { rotation: 0, flipX: false, flipY: false, crop: { x: .1, y: .1, width: .8, height: .8 } } } }));
  const untouched = { ...structuredClone(main), id: 'untouched' };
  const photos: Photo[] = [...chosen, untouched];
  const before = await h.session.capture(photos, 'second'), beforeFile = await h.session.file(photos, 'second');
  const hashes = await assetHashes(before.assets);
  const text = engine === 'lightcraft'
    ? serializeNativeSettings({ ...nativeColorRecipe(main.edit.native), version: 2, controls: { 'light.exposure': 1.25, 'wb.temp': 7000 } })
    : JSON.stringify({ format: 'photoframe-recipe', version: 1, edit: { brightness: 35, details: { clarity: 80, sharpen: 55 } } });
  const fields = engine === 'lightcraft' ? ['controls.light.exposure'] : ['brightness', 'details.sharpen'];
  const check = (next: Photo[]) => h.session.preflightEdits(next, 'second');
  const applied = applyBatchPatch(photos, chosen.map(p => p.id), createBatchPatch(engine, text, fields), check);
  assert.equal(applied[2], untouched);
  for (let index = 0; index < 2; index++) {
    assert.equal(applied[index].src, photos[index].src);
    assert.equal(applied[index].original, photos[index].original);
    assert.equal(applied[index].metadata, photos[index].metadata);
    assert.equal(applied[index].edit.caption, photos[index].edit.caption);
    if (applied[index].engine !== 'lightcraft') assert.equal((applied[index].edit as any).details.clarity, 33);
  }
  const undone = travelPhotoHistory(applied, 'second', 'undo', check);
  assert.deepEqual(await (await h.session.file(undone, 'second')).arrayBuffer(), await beforeFile.arrayBuffer());
  const redone = travelPhotoHistory(undone, main.id, 'redo', check);
  const file = await h.session.file(redone, 'second'), parsed = await readWorkspaceFile(file);
  await h.session.save(redone, 'second');
  for (const operation of ['open', 'import']) {
    const roundtrip = operation === 'open' ? await h.session.open(h.session.id) : await h.session.import(parsed);
    assert.equal(roundtrip.selectedId, 'second');
    assert.deepEqual(roundtrip.photos.map(p => p.edit), parsed.snapshot.photos.map(p => p.edit));
    assert.ok(roundtrip.photos.every(p => p.history === undefined), 'undo remains session-only');
    const captured = await h.session.capture(roundtrip.photos, roundtrip.selectedId);
    assert.deepEqual(await assetHashes(captured.assets), hashes);
    assert.deepEqual(await (await writeWorkspaceFile(captured.snapshot, captured.assets)).arrayBuffer(), await file.arrayBuffer());
  }
  assert.equal(parsed.snapshot.version, before.snapshot.version);
});

for (const mime of ['png', 'tiff']) test(`brush v4 + gallery v6 + angle: ${mime} capture/read/restore/recapture and workspace copy retain every asset and selection`, async () => {
  const h = sessionFixture(), { main, photos } = register(h, mime === 'tiff' ? fixtureTiff() : fixturePng());
  h.session.preflightEdits(photos, main.id);
  const before = structuredClone(photos), doc = await h.session.capture(photos, main.id);
  assert.equal(doc.snapshot.version, 6); assert.equal(doc.snapshot.selectedId, main.id);
  const hashes = await assetHashes(doc.assets), file = await writeWorkspaceFile(doc.snapshot, doc.assets);
  const reopened = await readWorkspaceFile(file), restored = await h.session.import(reopened);
  assert.equal(restored.selectedId, main.id);
  assert.deepEqual(restored.photos.map(p => p.edit), before.map(p => p.edit));
  assert.deepEqual(restored.photos.map(p => p.metadata), before.map(p => p.metadata));
  const recaptured = await h.session.capture(restored.photos, restored.selectedId);
  assert.deepEqual(recaptured.snapshot, doc.snapshot);
  assert.deepEqual(await assetHashes(recaptured.assets), hashes);
  assert.deepEqual(await (await writeWorkspaceFile(recaptured.snapshot, recaptured.assets)).arrayBuffer(), await file.arrayBuffer());
  const priorId = h.session.id;
  await h.session.copy(restored.photos, restored.selectedId);
  assert.notEqual(h.session.id, priorId);
  const copied = h.saved.get(h.session.id)!;
  assert.deepEqual(copied.snapshot, doc.snapshot); assert.deepEqual(await assetHashes(copied.assets), hashes);
  restored.photos[1].edit.caption = '나중의 변경';
  assert.equal(copied.snapshot.photos[1].edit.caption, before[1].edit.caption);
  const openedCopy = await h.session.open(h.session.id);
  const copiedAgain = await h.session.capture(openedCopy.photos, openedCopy.selectedId);
  assert.deepEqual(await (await writeWorkspaceFile(copiedAgain.snapshot, copiedAgain.assets)).arrayBuffer(), await file.arrayBuffer());
  assert.deepEqual(photos, before);
});

test('repeated autosave and close flush retain source assets, brush edits, margins and latest selection on reopen', async () => {
  const h = sessionFixture(), { main, photos } = register(h, fixtureTiff());
  const first = await h.session.capture(photos, main.id), hashes = await assetHashes(first.assets);
  await h.session.save(photos, main.id);
  const next = structuredClone(photos);
  next[1].edit.frameMargins!.right = 31;
  next[1].edit.native.masks![1].adjust.exposure = 1.5;
  await h.session.save(next, next[0].id);
  next[1].edit.caption = '종료 직전 문구';
  await h.session.flush(next, next[1].id);
  const portable = await h.session.file(next, next[1].id);
  const reopened = await h.session.open(h.session.id);
  assert.equal(reopened.selectedId, next[1].id);
  assert.deepEqual(reopened.photos.map(photo => photo.edit), next.map(photo => photo.edit));
  const document = await h.session.capture(reopened.photos, reopened.selectedId);
  assert.deepEqual(await assetHashes(document.assets), hashes);
  assert.deepEqual(await (await h.session.file(reopened.photos, reopened.selectedId)).arrayBuffer(), await portable.arrayBuffer());
  assert.equal(h.writes.length, 3);
});

test('legacy style and uniform width clear sides while brush, free angle, text, metadata and native v4 survive undo/redo and save', async () => {
  const h = sessionFixture(), { main } = register(h, fixturePng());
  const original = structuredClone(main.edit), oldStyle = extractFrameStyle({ frame: 'white', frameWidth: 8, caption: '' });
  const cases = [
    { patch: frameStylePatch(oldStyle, main.edit), frameDesign: { ...original.frameDesign, basicCapture: true,
      frameMemory: { gallery: { captionFont: 'serif', captionSize: 125, frameMargins: original.frameMargins,
        design: { fields: ['camera', 'lens', 'iso', 'film'], footerHeight: 6, logo: 'canon' } } } }, version: 36 },
    { patch: { frameWidth: 3, frameMargins: undefined }, frameDesign: original.frameDesign, version: 5 },
  ];
  for (const { patch, frameDesign, version } of cases) {
    const changed = { ...main.edit, ...patch };
    assert.equal(changed.frameMargins, undefined); assert.deepEqual(changed.native, original.native);
    assert.equal(changed.caption, original.caption); assert.deepEqual(changed.frameDesign, frameDesign);
    const history = recordEdit(emptyHistory<NativeEdit>(), original, changed);
    const undo = travelHistory(history, changed, 'undo'), redo = travelHistory(undo.history, undo.value, 'redo');
    assert.deepEqual(undo.value, original); assert.deepEqual(redo.value, changed);
    const saved = await h.session.capture([{ ...main, edit: redo.value }], main.id);
    assert.equal(saved.snapshot.version, version);
    assert.equal(Object.hasOwn(saved.snapshot.photos[0].edit, 'frameMargins'), false);
    const reopened = await readWorkspaceFile(await writeWorkspaceFile(saved.snapshot, saved.assets));
    assert.deepEqual(reopened.snapshot.photos[0].edit.frameDesign, frameDesign);
    assert.deepEqual((reopened.snapshot.photos[0].edit as NativeEdit).native, original.native);
    assert.deepEqual(reopened.snapshot.photos[0].metadata, main.metadata);
  }
  const reusable = extractFrameStyle(main.edit), second = { ...main.edit, caption: '대상 문구' };
  const applied = { ...second, ...frameStylePatch(reusable, second) };
  assert.deepEqual(applied.native, original.native); assert.deepEqual(applied.frameMargins, original.frameMargins);
  assert.equal(applied.caption, '대상 문구');
});

test('brush-only PNG/TIFF uses outer v2/v3; clearing the last independent margin preserves inner v4', async () => {
  for (const original of [fixturePng(), fixtureTiff()]) {
    const h = sessionFixture(), { main } = register(h, original);
    const photo: Photo = { ...main, metadata: undefined, edit: { frame: 'none', frameWidth: 6, caption: '', native: main.edit.native } };
    for (const frameMargins of [undefined, main.edit.frameMargins, undefined]) {
      photo.edit = { ...photo.edit, frameMargins };
      const saved = await h.session.capture([photo], photo.id);
      assert.equal(saved.snapshot.version, frameMargins ? 6 : original.type === 'image/tiff' ? 3 : 2);
      assert.equal((saved.snapshot.photos[0].edit as NativeEdit).native.version, 4);
      assert.deepEqual((saved.snapshot.photos[0].edit as NativeEdit).native.masks, main.edit.native.masks);
    }
  }
});

test('combined workspace validator rejects v4 angled crops outside the rotated source', async () => {
  const h = sessionFixture(), { main } = register(h, fixturePng());
  const doc = await h.session.capture([main], main.id), invalid = structuredClone(doc.snapshot);
  const native = (invalid.photos[0].edit as NativeEdit).native;
  native.composition!.crop = { x0: 0, y0: 0, x1: 1, y1: 1 };
  assert.throws(() => validateWorkspaceSnapshot(invalid), /작업 데이터|자르기/);
  const previous = h.session.id;
  await assert.rejects(h.session.import({ ...doc, snapshot: invalid }));
  assert.equal(h.session.id, previous); assert.equal(h.created.length, 0); assert.equal(h.writes.length, 0);
});

test('combined v6 validator enforces original-size brush budgets even for disabled masks', async () => {
  const h = sessionFixture(), { main } = register(h, fixturePng());
  const doc = await h.session.capture([main], main.id);
  for (const enabled of [true, false]) {
    const invalid = structuredClone(doc.snapshot), photo = invalid.photos[0];
    photo.original!.width = 4000; photo.original!.height = 3000;
    const native = (photo.edit as NativeEdit).native, mask = native.masks![1];
    native.composition = { rotation: 0, flipX: false, flipY: false, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } };
    mask.enabled = enabled;
    assert.equal(mask.shape.kind, 'brush');
    if (mask.shape.kind !== 'brush') throw new Error('fixture');
    mask.shape.strokes[0].size = .25;
    mask.shape.strokes[0].points = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 0 }];
    assert.throws(() => validateWorkspaceSnapshot(invalid), /브러시 렌더 한도/);
  }
});
