import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { TestContext } from 'node:test';
import initWasm, { ExternalLut } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import type { Photo } from '../src/editor';
import { linkedExternalLut, registerPortableLuts, replaceWorkspaceLuts, retainWorkspaceLuts, validateExternalLutFile, workspaceLutLimits } from '../src/externalLut.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { filmCatalog } from '../src/filmCatalog.ts';
import { setCaptureBlockHeight } from '../src/frame-ui/settings.ts';
import { validateWorkspaceKey } from '../src/workspaceDocument.ts';
import { readPortableWorkspace, writeWorkspacePng } from '../src/workspacePng.ts';
import * as storage from '../src/workspaceStorage.ts';
import { fixturePng, fixtureSize } from './fixtures/frameBrushFixture.ts';
import { brushSession } from './helpers/brushSession.ts';
import { workspaceIdb } from './helpers/workspaceIdb.ts';

const sha = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');

async function cubeWorker(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  t.after(() => previous ? Object.defineProperty(globalThis, 'Worker', previous) : Reflect.deleteProperty(globalThis, 'Worker'));
  const wasm = readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
  await initWasm({ module_or_path: wasm });
  // Adapt the browser transport. The packaged Rust/WASM cube parser reads the fixture bytes.
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (message: { data: { sha256?: string; error?: string } }) => void;
    async postMessage({ kind, cubeFile }: { kind: string; cubeFile: File }) {
      try {
        assert.equal(kind, 'validate-cube');
        const bytes = new Uint8Array(await cubeFile.arrayBuffer());
        new ExternalLut(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).free();
        this.onmessage?.({ data: { sha256: sha(bytes) } });
      } catch (error) { this.onmessage?.({ data: { error: String(error) } }); }
    }
    terminate() {}
  } });
}

function cube(label: string) {
  const name = label + '.cube';
  const content = [
    'TITLE "' + label + '"', 'LUT_3D_SIZE 2',
    '0 0 0', '1 0 0', '0 1 0', '1 1 0', '0 0 1', '1 0 1', '0 1 1', '1 1 1', '',
  ].join('\n');
  const sha256 = sha(content);
  return { sha256, file: new File([content], name), ref: { name, sha256, strength: 42 }, content };
}

function draft(id: string, ref: ReturnType<typeof cube>['ref']): Extract<Photo, { engine: 'lightcraft' }> {
  const src = 'blob:https://app.test/' + id;
  return { id, name: id + '.png', src, ...fixtureSize, original: { src, ...fixtureSize }, engine: 'lightcraft',
    edit: { frame: 'none', frameWidth: 6, caption: '', native: initialNativeSettings(), cubeLook: ref } };
}

function restart(t: TestContext, id: string) {
  replaceWorkspaceLuts(new Map()); // A new document has no linked Files in memory.
  const session = brushSession(storage, id);
  session.setNativeSourceValidator(async () => ({ orientedWidth: fixtureSize.width, orientedHeight: fixtureSize.height }));
  const boot = session.boot().then(restored => {
    assert.ok(restored);
    t.after(() => restored.urls.forEach(url => URL.revokeObjectURL(url)));
    return restored;
  });
  return { session, boot };
}

test('autosave adds LUT bytes after a hash-only re-link and copies them under a new project ID', async t => {
  await cubeWorker(t);
  const db = workspaceIdb(t), entry = cube('relinked'), photo = draft('look', entry.ref);
  const session = brushSession(storage, 'existing');
  const key = storage.workspaceLutKeyPrefix + entry.sha256;
  assert.throws(() => validateWorkspaceKey(key));
  session.register(photo.src, fixturePng());
  await session.save([photo], photo.id);
  const first = db.projects.get('existing');
  assert.equal(first.revision, 1);
  assert.equal(db.assets.has(db.assetKey('existing', key)), false);
  const legacy = restart(t, 'existing');
  const restored = await legacy.boot;
  assert.equal(linkedExternalLut(entry.ref), undefined);
  await assert.rejects(validateExternalLutFile(cube('wrong-file').file, entry.ref), /SHA-256/);
  const renamed = new File([entry.file], 'renamed.cube');
  assert.deepEqual(await validateExternalLutFile(renamed, entry.ref), entry.ref);
  assert.equal(linkedExternalLut(entry.ref), undefined, 'validation must not publish into a stale selection');
  registerPortableLuts([{ sha256: entry.sha256, file: renamed }]);
  await legacy.session.save(restored.photos, restored.selectedId);
  assert.equal(legacy.session.revision, 2);
  assert.deepEqual(db.projects.get('existing').snapshot, first.snapshot);
  assert.equal(await db.assets.get(db.assetKey('existing', key)).blob.text(), entry.content);
  const reopened = restart(t, 'existing');
  const savedPhotos = await reopened.boot;
  assert.equal(await linkedExternalLut(entry.ref)?.text(), entry.content);
  assert.equal(linkedExternalLut(entry.ref)?.name, entry.ref.name);
  await reopened.session.save(savedPhotos.photos, savedPhotos.selectedId);
  assert.equal(reopened.session.revision, 2);
  await reopened.session.copy(savedPhotos.photos, savedPhotos.selectedId);
  assert.notEqual(reopened.session.id, 'existing');
  assert.equal(reopened.session.revision, 1);
  assert.equal(await db.assets.get(db.assetKey(reopened.session.id, key)).blob.text(), entry.content);
  const copy = restart(t, reopened.session.id);
  await copy.boot;
  assert.equal(await linkedExternalLut(entry.ref)?.text(), entry.content);
  assert.equal(db.projects.get('existing').revision, 2);
});

test('PNG import saves its supplied LUT bytes in the first revision and retains the old row on a later edit', async t => {
  await cubeWorker(t);
  const db = workspaceIdb(t), entry = cube('portable'), photo = draft('portable-photo', entry.ref);
  const author = brushSession(), receiver = brushSession(storage);
  receiver.setNativeSourceValidator(async () => ({ orientedWidth: fixtureSize.width, orientedHeight: fixtureSize.height }));
  author.register(photo.src, fixturePng());
  registerPortableLuts([entry]);
  const { snapshot } = await author.capture([photo], photo.id);
  const cover = new Blob([readFileSync(new URL('./fixtures/base.png', import.meta.url))], { type: 'image/png' });
  const portable = await readPortableWorkspace(await writeWorkspacePng(cover, await author.file([photo], photo.id), snapshot));
  const restored = await receiver.import(portable.document, portable.luts);
  t.after(() => restored.urls.forEach(url => URL.revokeObjectURL(url)));
  const key = db.assetKey(receiver.id, storage.workspaceLutKeyPrefix + entry.sha256);
  assert.equal(receiver.revision, 1);
  assert.equal(await db.assets.get(key).blob.text(), entry.content);
  await receiver.save(restored.photos, restored.selectedId);
  assert.equal(receiver.revision, 1);
  await receiver.save(restored.photos.map(row => ({ ...row, edit: { ...row.edit, caption: '수정' } }) as Photo), restored.selectedId);
  assert.equal(receiver.revision, 2);
  assert.equal(await db.assets.get(key).blob.text(), entry.content);
  const restarted = await restart(t, receiver.id).boot;
  assert.equal(restarted.photos[0].edit.caption, '수정');
  assert.equal(await linkedExternalLut(entry.ref)?.text(), entry.content);
  const invalid = new File(['invalid cube'], 'invalid.cube');
  await assert.rejects(receiver.import(portable.document, [{ sha256: sha('invalid cube'), file: invalid }]));
  assert.equal(db.projects.size, 1);
  assert.equal(await linkedExternalLut(entry.ref)?.text(), entry.content);
  db.failWrite(new DOMException('quota', 'QuotaExceededError'));
  await assert.rejects(receiver.import(portable.document, portable.luts), { name: 'QuotaExceededError' });
  assert.equal(db.projects.size, 1);
  assert.equal(await linkedExternalLut(entry.ref)?.text(), entry.content);
});

test('damaged and missing LUT rows restore references, leave valid siblings linked, and can be repaired', async t => {
  const db = workspaceIdb(t), author = brushSession(storage, 'damaged');
  const damaged = cube('damaged'), missing = cube('missing'), healthy = cube('healthy');
  const photos = [damaged, missing, healthy].map((entry, i) => draft('p' + i, entry.ref));
  photos.forEach(photo => author.register(photo.src, fixturePng()));
  registerPortableLuts([damaged, missing, healthy]);
  await author.save(photos, photos[0].id);
  const key = (entry: typeof damaged) => db.assetKey('damaged', storage.workspaceLutKeyPrefix + entry.sha256);
  const row = db.assets.get(key(damaged));
  db.assets.set(key(damaged), { ...row, blob: new Blob([damaged.content.replace('0 0 0', '1 1 1')]) });
  db.assets.delete(key(missing));
  const { session, boot } = restart(t, 'damaged');
  const restored = await boot;
  assert.deepEqual(restored.photos.map(photo => photo.engine === 'lightcraft' && photo.edit.cubeLook),
    [damaged, missing, healthy].map(entry => entry.ref));
  assert.equal(linkedExternalLut(damaged.ref), undefined);
  assert.equal(linkedExternalLut(missing.ref), undefined);
  assert.equal(await linkedExternalLut(healthy.ref)?.text(), healthy.content);
  registerPortableLuts([damaged]);
  await session.save(restored.photos, restored.selectedId);
  assert.equal(await db.assets.get(key(damaged)).blob.text(), damaged.content);
  assert.equal(db.assets.has(key(missing)), false);
  const legacy = await author.capture([photos[2]], photos[2].id);
  await storage.saveWorkspace('legacy', 0, legacy.snapshot, legacy.assets);
  const next = await session.open('legacy');
  t.after(() => next.urls.forEach(url => URL.revokeObjectURL(url)));
  assert.equal(linkedExternalLut(healthy.ref), undefined, 'File from the previous project cannot mask a missing row');
  assert.equal(linkedExternalLut(damaged.ref), undefined);
});

test('concurrent CAS writes commit one snapshot and its LUT, and a later quota abort commits neither', async t => {
  const db = workspaceIdb(t), a = cube('first'), b = cube('second'), author = brushSession();
  const photo = draft('cas-photo', a.ref);
  author.register(photo.src, fixturePng());
  const first = await author.capture([photo], photo.id);
  const second = await author.capture([{ ...photo, edit: { ...photo.edit, cubeLook: b.ref } }], photo.id);
  const lutMap = (entry: typeof a) => new Map([[entry.sha256, entry.file]]);
  const results = await Promise.allSettled([
    storage.saveWorkspace('race', 0, first.snapshot, first.assets, lutMap(a)),
    storage.saveWorkspace('race', 0, second.snapshot, second.assets, lutMap(b)),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const conflict = results.find(result => result.status === 'rejected');
  assert.ok(conflict?.reason instanceof storage.WorkspaceConflictError);
  assert.equal(conflict.reason.actualRevision, 1);
  const winner = results[0].status === 'fulfilled' ? a : b, loser = winner === a ? b : a;
  const key = (entry: typeof a) => db.assetKey('race', storage.workspaceLutKeyPrefix + entry.sha256);
  const previous = db.projects.get('race');
  assert.equal(previous.snapshot.photos[0].edit.cubeLook.sha256, winner.sha256);
  assert.equal(await db.assets.get(key(winner)).blob.text(), winner.content);
  assert.equal(db.assets.has(key(loser)), false);
  const quota = new DOMException('quota', 'QuotaExceededError');
  db.failWrite(quota);
  const update = winner === a ? second : first;
  await assert.rejects(storage.saveWorkspace('race', 1, update.snapshot, update.assets, lutMap(loser)), error => error === quota);
  assert.equal(db.projects.get('race'), previous);
  assert.equal(db.assets.has(key(loser)), false);
});

test('LUT writes reject mismatched SHA-256, oversized files and over-budget batches before any partial save', async t => {
  const db = workspaceIdb(t), entry = cube('checked'), author = brushSession();
  const photo = draft('limit-photo', entry.ref);
  author.register(photo.src, fixturePng());
  const { snapshot, assets } = await author.capture([photo], photo.id);
  const bytes = new Blob([new Uint8Array(workspaceLutLimits.fileBytes + 1)]);
  await assert.rejects(storage.saveWorkspace('budget', 0, snapshot, assets, new Map([[entry.sha256, bytes]])), /32MiB/);
  await assert.rejects(storage.saveWorkspace('budget', 0, snapshot, assets, new Map([[entry.sha256, new Blob(['changed'])]])), /SHA-256/);
  const maxSize = bytes.slice(0, workspaceLutLimits.fileBytes);
  const luts = Array.from({ length: 13 }, (_, i) => cube('budget-' + i));
  const photos = luts.map((lut, i) => ({ ...photo, id: 'photo-' + i, edit: { ...photo.edit, cubeLook: lut.ref } }));
  const batch = await author.capture(photos, photos[0].id);
  await assert.rejects(storage.saveWorkspace('budget', 0, batch.snapshot, batch.assets,
    new Map(luts.map(lut => [lut.sha256, maxSize]))), /384MiB/);
  assert.equal(db.projects.size, 0);
  assert.equal(db.assets.size, 0);

  const full = await author.capture(photos.slice(0, 12), photos[0].id);
  for (const { sha256 } of luts.slice(0, 12)) {
    const key = storage.workspaceLutKeyPrefix + sha256;
    db.assets.set(db.assetKey('budget', key), { projectId: 'budget', key, sha256, blob: maxSize });
  }
  assert.equal(await storage.saveWorkspace('budget', 0, full.snapshot, full.assets), 1);
  await assert.rejects(storage.saveWorkspace('budget', 1, batch.snapshot, batch.assets,
    new Map([[luts[12].sha256, luts[12].file]])), /384MiB/);
  assert.equal(db.projects.get('budget').revision, 1);
});

test('a queued save retains its captured file and one SHA-256 row serves multiple photo references', async t => {
  const db = workspaceIdb(t), entry = cube('queued'), first = draft('first', entry.ref);
  const alias = { ...entry.ref, name: 'alias.cube', strength: 0 }, second = draft('second', alias);
  let started!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const session = brushSession({ ...storage, async saveWorkspace(...args) {
    if (args[1] === 0) { started(); await gate; }
    return storage.saveWorkspace(...args);
  } }, 'queued');
  [first, second].forEach(photo => session.register(photo.src, fixturePng()));
  const initial = assert.rejects(session.save([first], first.id), { name: 'Error', message: /대체됐습니다/ });
  await entered;
  registerPortableLuts([entry]);
  const pending = session.save([first, second], first.id);
  replaceWorkspaceLuts(new Map());
  release();
  await initial;
  await pending;
  assert.equal(session.revision, 2);
  const persisted = [...db.assets.values()].filter(row => row.key.startsWith(storage.workspaceLutKeyPrefix));
  assert.equal(persisted.length, 1);
  assert.equal(await persisted[0].blob.text(), entry.content);
  await restart(t, 'queued').boot;
  assert.equal(linkedExternalLut(entry.ref), linkedExternalLut(alias));
  assert.equal(await linkedExternalLut(alias)?.text(), entry.content);
});

test('undoing a removal persists the retained LUT again if its unreferenced disk row was cleaned', async t => {
  const db = workspaceIdb(t), entry = cube('removed'), photo = draft('removed', entry.ref);
  const session = brushSession(storage, 'removal');
  session.register(photo.src, fixturePng());
  registerPortableLuts([entry]);
  await session.save([photo], photo.id);
  await session.save([], '');
  retainWorkspaceLuts([], photo);
  const key = db.assetKey('removal', storage.workspaceLutKeyPrefix + entry.sha256);
  assert.equal(db.assets.delete(key), true);
  assert.equal(linkedExternalLut(entry.ref), entry.file);
  await session.save([photo], photo.id);
  assert.equal(session.revision, 3);
  assert.equal(await db.assets.get(key).blob.text(), entry.content);
  await restart(t, 'removal').boot;
  assert.equal(await linkedExternalLut(entry.ref)?.text(), entry.content);
});

test('0.1.58 내장 필름 46개의 이름과 SHA-256이 설치 리소스 원본과 일치한다', () => {
  assert.equal(filmCatalog.length, 46);
  assert.equal(new Set(filmCatalog.map(entry => entry.filename)).size, 46);
  for (const entry of filmCatalog) {
    const bytes = readFileSync(new URL('../public/film-luts/' + entry.filename, import.meta.url));
    assert.equal(sha(bytes), entry.sha256, entry.filename);
  }
});

test('v32 촬영 블록과 외부 LUT가 저장·재실행·작업 PNG 가져오기·복사 후 유지된다', async t => {
  await cubeWorker(t);
  workspaceIdb(t);
  const entry = cube('roundtrip-32'), photo = draft('v32', entry.ref);
  photo.edit.frame = 'white';
  photo.edit.frameDesign = setCaptureBlockHeight({ layoutRevision: 1, captureBlock: true, logo: 'nikon',
    fields: ['camera'], metadataOverrides: { camera: 'Nikon F5' } }, 'white', 90);
  const session = brushSession(storage, 'source32'), image = fixturePng();
  session.register(photo.src, image);
  registerPortableLuts([entry]);
  await session.save([photo], photo.id);
  const opened = restart(t, 'source32'), view = await opened.boot;
  const original = await opened.session.file(view.photos, view.selectedId);
  const { snapshot } = await opened.session.capture(view.photos, view.selectedId);
  assert.equal(snapshot.version, 32);
  const portable = await readPortableWorkspace(await writeWorkspacePng(image, original, snapshot));
  const imported = await opened.session.import(portable.document, portable.luts);
  t.after(() => imported.urls.forEach(url => URL.revokeObjectURL(url)));
  await opened.session.copy(imported.photos, imported.selectedId);
  const copy = restart(t, opened.session.id), restored = await copy.boot;
  assert.deepEqual(restored.photos[0].edit.frameDesign, photo.edit.frameDesign);
  assert.equal(await linkedExternalLut(entry.ref)?.text(), entry.content);
  const copyFile = await copy.session.file(restored.photos, restored.selectedId);
  assert.deepEqual(await copyFile.arrayBuffer(), await original.arrayBuffer());
});
