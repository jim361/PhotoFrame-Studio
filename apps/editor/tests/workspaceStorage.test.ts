import test from 'node:test';
import { workspaceIdb } from './helpers/workspaceIdb.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readWorkspaceCard, cleanUnusedImages, inspectWorkspaceUsage, openWorkspace, saveWorkspace, listWorkspaces, WorkspaceConflictError } from '../src/workspaceStorage.ts';
import { defaultAdjustments } from '../src/adjustments.ts';
import { validateWorkspaceAssets } from '../src/workspaceDocument.ts';
import type { WorkspaceSnapshot } from '../src/workspaceDocument.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';

function snapshot(assetKey?: string): WorkspaceSnapshot {
  const photo = { id: 'photo', name: '사진', width: 1, height: 1, edit: { ...defaultAdjustments, frame: 'white' as const, frameWidth: 6, caption: '' } };
  return { format: 'photoframe-workspace', version: 1, selectedId: 'photo', photos: [assetKey ? { ...photo, assetKey } : { ...photo, demoId: 'dunes' }] };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

// Instrumented event stub, NOT an IDB implementation: real transaction isolation/quota/upgrade
// semantics must also be checked in the browser by the integration owner.
function databaseStub(t: any, options: { project?: unknown; rows?: Map<string, unknown>; getError?: Error; getErrorStore?: string; openError?: Error; blocked?: boolean } = {}) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'indexedDB', previous); else delete (globalThis as any).indexedDB; });
  let closed = 0, aborted = false;
  let signalWrite: () => void = () => {};
  const written = new Promise<void>(resolve => { signalWrite = resolve; });
  const writes: { store: string; value: any }[] = [], reads: any[] = [];
  const tx: any = {
    error: null,
    abort() { aborted = true; queueMicrotask(() => tx.onabort?.()); },
    objectStore(store: string) {
      const request = (value: unknown) => {
        const r: any = {};
        queueMicrotask(() => {
          if (aborted) return;
          if (options.getError && (!options.getErrorStore || options.getErrorStore === store)) { tx.error = options.getError; tx.onerror?.(); tx.abort(); }
          else { r.result = value; r.onsuccess?.(); }
        });
        return r;
      };
      return {
        get(key: any) { reads.push([store, key]); return request(store === 'projects' ? options.project : options.rows?.get(key[1])); },
        getAll() { return request(options.project ? [options.project] : []); },
        put(value: any) { writes.push({ store, value }); signalWrite(); return {}; },
        add(value: any) { writes.push({ store, value }); signalWrite(); return {}; },
      };
    },
  };
  const db: any = { close() { closed++; }, transaction() { return tx; } };
  const open: any = {};
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open(name: string, version: number) {
      assert.equal(name, 'photoframe-workspaces'); assert.equal(version, 1);
      queueMicrotask(() => {
        if (options.openError) { open.error = options.openError; open.onerror(); }
        else if (options.blocked) open.onblocked();
        else { open.result = db; open.onsuccess(); }
      });
      return open;
    },
  } });
  return { tx, db, open, writes, reads, written, closed: () => closed, aborted: () => aborted,
    complete() { assert.equal(aborted, false); tx.oncomplete(); } };
}

test('input validation and conflict error do not need IndexedDB', async () => {
  for (const id of ['', '../workspace', 'https://example.org', 'constructor']) {
    await assert.rejects(openWorkspace(id)); await assert.rejects(saveWorkspace(id, 0, snapshot()));
  }
  for (const revision of [-1, NaN, Infinity, .5, Number.MAX_SAFE_INTEGER]) await assert.rejects(saveWorkspace('work', revision, snapshot()));
  const error = new WorkspaceConflictError(2, 3);
  assert.ok(error instanceof Error); assert.equal(error.name, 'WorkspaceConflictError');
  assert.equal(error.expectedRevision, 2); assert.equal(error.actualRevision, 3);
});

test('workspace cards count shared assets once and refuse to mix revisions', async t => {
  workspaceIdb(t);
  const blob = new Blob([readFileSync(new URL('./fixtures/base.png', import.meta.url))], { type: 'image/png' });
  const value = snapshot('working');
  value.photos.push({ ...value.photos[0], id: 'second', name: 'selected' });
  value.selectedId = 'second';
  await saveWorkspace('card', 0, value, new Map([['working', blob]]));
  const [item] = await listWorkspaces();
  const card = await readWorkspaceCard(item);
  assert.equal(card.imageBytes, blob.size);
  assert.equal(card.cover?.size, blob.size);
  assert.equal(card.name, 'selected');
  await saveWorkspace('card', 1, value);
  await assert.rejects(readWorkspaceCard(item), WorkspaceConflictError);
});

test('IndexedDB accepts, reopens and revalidates an expanded original even on saves without fresh assets', async t => {
  workspaceIdb(t);
  const working = new Blob([readFileSync(new URL('./fixtures/base.png', import.meta.url))], { type: 'image/png' });
  const original = new Blob([readFileSync(new URL('./fixtures/base.jpg', import.meta.url)), new Uint8Array(20 * 1024 * 1024)],
    { type: 'image/jpeg' });
  const value: WorkspaceSnapshot = { format: 'photoframe-workspace', version: 35, selectedId: 'photo', photos: [{
    id: 'photo', name: 'expanded.jpg', engine: 'lightcraft', width: 640, height: 480, assetKey: 'working',
    original: { assetKey: 'original', width: 640, height: 480 },
    edit: { frame: 'none', frameWidth: 6, caption: '', native: initialNativeSettings() },
  }] };
  assert.equal(await saveWorkspace('work', 0, value, new Map([['working', working], ['original', original]])), 1);
  assert.equal(await saveWorkspace('work', 1, value), 2);
  await assert.rejects(saveWorkspace('work', 2, { ...value, version: 34 }), /20MiB/);
  const reopened = await openWorkspace('work');
  assert.equal(reopened?.revision, 2);
  assert.deepEqual(reopened?.snapshot, value);
  assert.deepEqual(await reopened?.assets.get('original')?.arrayBuffer(), await original.arrayBuffer());
  assert.equal((await inspectWorkspaceUsage('work', 2, new Set())).imageBytes, original.size + working.size);
});

test('unavailable IndexedDB consistently rejects every entry point', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'indexedDB', previous); else delete (globalThis as any).indexedDB; });
  for (const action of [() => openWorkspace('work'), () => saveWorkspace('work', 0, snapshot()), () => listWorkspaces()]) {
    await assert.rejects(action(), /저장소/);
  }
});

test('opening errors propagate without pretending a workspace is missing', async t => {
  const failure = new Error('open failed'); databaseStub(t, { openError: failure });
  await assert.rejects(openWorkspace('work'), e => e === failure);
  await assert.rejects(saveWorkspace('work', 0, snapshot()), e => e === failure);
  await assert.rejects(listWorkspaces(), e => e === failure);
});

test('blocked opening rejects and closes the connection if it eventually opens', async t => {
  const stub = databaseStub(t, { blocked: true });
  await assert.rejects(openWorkspace('work'), /업그레이드/);
  stub.open.result = stub.db; stub.open.onsuccess();
  assert.equal(stub.closed(), 1);
});

test('new snapshot resolves only after transaction complete and connection closes', async t => {
  const stub = databaseStub(t); let settled = false;
  const saved = saveWorkspace('work', 0, snapshot()).then(value => { settled = true; return value; });
  await tick();
  assert.equal(settled, false); assert.equal(stub.writes.length, 1);
  assert.equal(stub.writes[0].value.revision, 1); assert.deepEqual(stub.writes[0].value.snapshot, snapshot());
  assert.equal(stub.closed(), 0); stub.complete();
  assert.equal(await saved, 1); assert.equal(stub.closed(), 1);
});

test('CAS conflict aborts before writes and preserves the actual revision in the error', async t => {
  const stub = databaseStub(t, { project: { id: 'work', revision: 7, updatedAt: 1, snapshot: snapshot() } });
  await assert.rejects(saveWorkspace('work', 6, snapshot()), e => e instanceof WorkspaceConflictError && e.actualRevision === 7);
  assert.equal(stub.aborted(), true); assert.equal(stub.writes.length, 0); assert.equal(stub.closed(), 1);
});

test('missing assets abort snapshot writes; requests use project-scoped compound keys', async t => {
  const stub = databaseStub(t);
  await assert.rejects(saveWorkspace('work', 0, snapshot('image')), /누락/);
  assert.deepEqual(stub.reads, [['projects', 'work'], ['assets', ['work', 'image']]]);
  assert.equal(stub.writes.length, 0); assert.equal(stub.closed(), 1);
});

test('subsequent snapshot save checks existing assets but queues no Blob rewrite', async t => {
  const s = snapshot('image'), blob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
  const descriptor = (await validateWorkspaceAssets(s, new Map([['image', blob]]))).get('image')!;
  const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: s },
    rows: new Map([['image', { ...descriptor, projectId: 'work', blob }]]) });
  const saved = saveWorkspace('work', 1, s);
  await tick(); assert.equal(stub.writes.length, 1); assert.equal(stub.writes[0].store, 'projects');
  stub.complete(); assert.equal(await saved, 2);
});

test('same asset key with different bytes is rejected', async t => {
  const s = snapshot('image'), bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const blob = new Blob([bytes], { type: 'image/png' }), changed = new Blob([bytes, 'different'], { type: 'image/png' });
  const descriptor = (await validateWorkspaceAssets(s, new Map([['image', blob]]))).get('image')!;
  const stub = databaseStub(t, { rows: new Map([['image', { ...descriptor, projectId: 'work', blob }]]) });
  await assert.rejects(saveWorkspace('work', 0, s, new Map([['image', changed]])), /덮어쓸/);
  assert.equal(stub.writes.length, 0); assert.equal(stub.closed(), 1);
});

test('late quota abort rejects even when the snapshot write was already queued', async t => {
  const stub = databaseStub(t), failure = new DOMException('quota', 'QuotaExceededError');
  const saved = saveWorkspace('work', 0, snapshot());
  const rejected = assert.rejects(saved, e => e === failure);
  await tick(); assert.equal(stub.writes.length, 1);
  stub.tx.error = failure; stub.tx.abort();
  await rejected; assert.equal(stub.closed(), 1);
});

test('asset request failure rejects load and closes its connection', async t => {
  const failure = new Error('read error'), stub = databaseStub(t, { getError: failure, getErrorStore: 'assets',
    project: { id: 'work', revision: 1, updatedAt: 1, snapshot: snapshot('image') } });
  await assert.rejects(openWorkspace('work'), e => e === failure); assert.equal(stub.closed(), 1);
});

test('first asset save queues hashed Blob and snapshot on the same transaction', async t => {
  const s = snapshot('image'), blob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
  const stub = databaseStub(t), saved = saveWorkspace('work', 0, s, new Map([['image', blob]]));
  // Hashing is deliberately outside the transaction; wait for its async digest to finish.
  await stub.written;
  assert.deepEqual(stub.writes.map(write => write.store), ['assets', 'projects']);
  assert.equal(stub.writes[0].value.projectId, 'work'); assert.equal(stub.writes[0].value.blob, blob);
  assert.match(stub.writes[0].value.sha256, /^[0-9a-f]{64}$/);
  stub.complete(); assert.equal(await saved, 1); assert.equal(stub.closed(), 1);
});

for (const changed of [false, true]) test('IDB File is verified as bytes within one open, changed=' + changed, async t => {
  const s = snapshot('image');
  const original = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])], 'saved.png', { type: 'image/png' });
  const descriptor = (await validateWorkspaceAssets(s, new Map([['image', original]]))).get('image')!;
  const blob = changed ? new File([original.slice(0, -1), 'x'], 'saved.png', { type: 'image/png' }) : original;
  const stub = databaseStub(t, { project: { id: 'work', revision: 3, updatedAt: 42, snapshot: s },
    rows: new Map([['image', { ...descriptor, projectId: 'work', blob }]]) });
  const opened = openWorkspace('work'); await tick(); stub.complete();
  if (changed) { await assert.rejects(opened, /무결성/); return; }
  const loaded = (await opened)!;
  const value = loaded.assets.get('image')!;
  assert.equal(value.constructor, Blob);
  assert.equal(value.type, original.type);
  assert.deepEqual(await value.arrayBuffer(), await original.arrayBuffer());
  const checked = await validateWorkspaceAssets(s, loaded.assets, true, loaded);
  assert.deepEqual(checked.get('image'), descriptor);
});

test('successful load returns a detached snapshot and complete verified Blob map', async t => {
  const s = snapshot('image'), blob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
  const descriptor = (await validateWorkspaceAssets(s, new Map([['image', blob]]))).get('image')!;
  const stub = databaseStub(t, { project: { id: 'work', revision: 3, updatedAt: 42, snapshot: s },
    rows: new Map([['image', { ...descriptor, projectId: 'work', blob }]]) });
  const opened = openWorkspace('work'); await tick(); stub.complete();
  const loaded = (await opened)!;
  assert.equal(loaded.revision, 3); assert.equal(loaded.updatedAt, 42); assert.equal(loaded.assets.get('image'), blob);
  assert.deepEqual(loaded.snapshot, s); loaded.snapshot.photos[0].edit.contrast = -46;
  assert.equal(s.photos[0].edit.contrast, 0); assert.equal(stub.closed(), 1);
});

test('missing asset rejects the entire load without a partial document', async t => {
  const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: snapshot('image') } });
  await assert.rejects(openWorkspace('work'), /누락/); assert.equal(stub.closed(), 1);
});

test('missing workspace returns null only after the readonly transaction completes', async t => {
  const stub = databaseStub(t), opened = openWorkspace('work');
  await tick(); stub.complete(); assert.equal(await opened, null); assert.equal(stub.closed(), 1);
});

test('load checks stored byte hash after transaction completion', async t => {
  const s = snapshot('image'), blob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
  const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: s },
    rows: new Map([['image', { key: 'image', projectId: 'work', blob, mime: 'image/png', length: blob.size, sha256: '0'.repeat(64) }]]) });
  const rejected = assert.rejects(openWorkspace('work'), /무결성/);
  await tick(); stub.complete(); await rejected; assert.equal(stub.closed(), 1);
});

test('list returns summaries and versionchange closes an open connection', async t => {
  const stub = databaseStub(t, { project: { id: 'work', revision: 2, updatedAt: 123, snapshot: snapshot() } });
  const listed = listWorkspaces(); await tick();
  stub.db.onversionchange(); assert.equal(stub.closed(), 1); stub.complete();
  assert.deepEqual(await listed, [{ id: 'work', revision: 2, updatedAt: 123, selectedId: 'photo', photoCount: 1 }]);
});

function nativeSnapshot(): Extract<WorkspaceSnapshot, { version: 2 }> {
  const legacy = snapshot('image').photos[0];
  return { format: 'photoframe-workspace', version: 2, selectedId: 'native', photos: [
    { ...legacy, engine: 'canvas' },
    { id: 'native', name: '원본 복사본', width: 1, height: 1, engine: 'lightcraft', assetKey: 'image',
      original: { assetKey: 'original', width: 1, height: 1 },
      edit: { frame: 'instant', frameWidth: 8.5, caption: '문구', native: {
        ...initialNativeSettings(), controls: { 'light.exposure': 1.25 },
        curves: { master: [{ x: 0, y: .1 }, { x: 1, y: .9 }] },
      } } },
  ] };
}
function nativeAssets() {
  return new Map([
    ['image', new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' })],
    ['original', new Blob([new Uint8Array([255, 216, 255, 1, 2])], { type: 'image/jpeg' })],
  ]);
}

test('mixed native v2 saves and loads losslessly in the existing version 1 database', async t => {
  const s = nativeSnapshot(), blobs = nativeAssets();
  const state: { project?: unknown; rows: Map<string, unknown> } = { rows: new Map() };
  const stub = databaseStub(t, state), saved = saveWorkspace('native-work', 0, s, blobs);
  await stub.written;
  // All asset callbacks run in this microtask turn before the caller can complete the tx.
  assert.deepEqual(stub.writes.map(write => write.store), ['assets', 'assets', 'projects']);
  assert.equal(stub.writes[2].value.snapshot.version, 2);
  assert.equal(stub.writes[2].value.revision, 1);
  stub.complete(); assert.equal(await saved, 1);
  for (const write of stub.writes) {
    if (write.store === 'projects') state.project = write.value;
    else state.rows.set(write.value.key, write.value);
  }
  const opening = openWorkspace('native-work'); await tick(); stub.complete();
  const loaded = (await opening)!;
  assert.deepEqual(loaded.snapshot, s); assert.equal(loaded.revision, 1);
  for (const [key, blob] of blobs) {
    assert.equal(loaded.assets.get(key), blob);
    assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  }
  const native = loaded.snapshot.photos[1];
  if (native.engine !== 'lightcraft') throw new Error('native photo expected');
  native.edit.native.controls['light.exposure'] = -2;
  assert.equal((s.photos[1].edit as any).native.controls['light.exposure'], 1.25);
  assert.equal(stub.closed(), 2);
});

test('native copy reuses existing immutable asset keys without rewriting blobs', async t => {
  const s = nativeSnapshot(), blobs = nativeAssets(), descriptors = await validateWorkspaceAssets(s, blobs);
  const rows = new Map([...descriptors].map(([key, descriptor]) => [key, { ...descriptor, projectId: 'work', blob: blobs.get(key)! }]));
  const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: snapshot('image') }, rows });
  const saved = saveWorkspace('work', 1, s);
  await stub.written;
  assert.deepEqual(stub.writes.map(write => write.store), ['projects']);
  assert.deepEqual(stub.reads, [['projects', 'work'], ['assets', ['work', 'image']], ['assets', ['work', 'original']]]);
  stub.complete(); assert.equal(await saved, 2);
});

for (const version of [24, 26] as const) test(`v${version} autosave reuses old image assets and reads back only the edited frame data`, async t => {
  const old = nativeSnapshot(), input = { ...structuredClone(old), version };
  input.photos[1].edit.frameDesign = { moveGroups: { white: [], instant: ['author', 'film'] },
    decorationPositions: { author: { x: 0, y: .4 } }, slotPositions: { filmName: { x: .2, y: 1, keepRowSize: true } } };
  if (version === 26) {
    input.photos[1].edit.frame = 'magazine';
    input.photos[1].edit.frameDesign.regionPositions = { magazine: { caption: { x: 0, y: .5 } }, white: { logo: { x: 1, y: 1 } } };
  }
  const blobs = nativeAssets(), descriptors = await validateWorkspaceAssets(old, blobs);
  const rows = new Map([...descriptors].map(([key, descriptor]) => [key, { ...descriptor, projectId: 'work', blob: blobs.get(key)! }]));
  const state = { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: old }, rows };
  const db = databaseStub(t, state);
  const saving = saveWorkspace('work', 1, input);
  await db.written;
  db.complete();
  assert.equal(await saving, 2);
  assert.deepEqual(db.writes.map(w => w.store), ['projects']);
  state.project = db.writes[0].value;
  const opening = openWorkspace('work');
  await tick();
  db.complete();
  const reopened = await opening;
  assert.deepEqual(reopened?.snapshot, input);
  assert.deepEqual(reopened?.snapshot.photos[0], old.photos[0]);
  for (const [key, blob] of blobs) assert.equal(reopened?.assets.get(key), blob);
});

test('native v2 retains CAS protection and never commits a snapshot with a missing original', async t => {
  const stub = databaseStub(t, { project: { id: 'work', revision: 7, updatedAt: 1, snapshot: nativeSnapshot() } });
  await assert.rejects(saveWorkspace('work', 6, nativeSnapshot()), e => e instanceof WorkspaceConflictError && e.actualRevision === 7);
  assert.equal(stub.writes.length, 0); assert.equal(stub.aborted(), true);
});

test('missing native original aborts before a project snapshot write', async t => {
  const s = nativeSnapshot(), blobs = nativeAssets(); blobs.delete('original');
  const stub = databaseStub(t);
  await assert.rejects(saveWorkspace('work', 0, s, blobs), /누락/);
  assert.equal(stub.aborted(), true);
  assert.equal(stub.writes.some(write => write.store === 'projects'), false);
});

test('future native revision is rejected before IDB writes and a future stored format aborts loading', async t => {
  const invalid = nativeSnapshot(), photo = invalid.photos[1];
  if (photo.engine !== 'lightcraft') throw new Error('native photo expected');
  photo.edit.native.revision = 'future';
  const future = { ...nativeSnapshot(), version: 38 };
  const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: future } });
  await assert.rejects(saveWorkspace('work', 0, invalid, nativeAssets()));
  assert.deepEqual(stub.reads, []); assert.deepEqual(stub.writes, []);
  await assert.rejects(openWorkspace('work'));
  assert.deepEqual(stub.reads, [['projects', 'work']], 'future format is rejected before reading assets');
  assert.equal(stub.aborted(), true); assert.equal(stub.writes.length, 0);
});

test('native v2 load still rejects original SHA mismatches after transaction completion', async t => {
  const s = nativeSnapshot(), blobs = nativeAssets(), descriptors = await validateWorkspaceAssets(s, blobs);
  const rows = new Map([...descriptors].map(([key, descriptor]) => [key, { ...descriptor,
    sha256: key === 'original' ? '0'.repeat(64) : descriptor.sha256, projectId: 'work', blob: blobs.get(key)! }]));
  const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: s }, rows });
  const rejected = assert.rejects(openWorkspace('work'), /무결성/);
  await tick(); stub.complete(); await rejected;
  assert.equal(stub.closed(), 1); assert.equal(stub.writes.length, 0);
});

function tiffSnapshot(): Extract<WorkspaceSnapshot, { version: 3 }> { return { ...nativeSnapshot(), version: 3 }; }
function tiffAssets() {
  const blobs = nativeAssets();
  // Storage recognizes magic only. Full TIFF and strict restore fixtures live in workspaceTiff.test.ts.
  blobs.set('original', new Blob([new Uint8Array([73, 73, 42, 0, 8, 0, 0, 0])], { type: 'image/tiff' }));
  return blobs;
}

test('TIFF v3 save/load and key reuse preserve original bytes in the existing IDB version 1', async t => {
  const s = tiffSnapshot(), blobs = tiffAssets(), state: { project?: unknown; rows: Map<string, unknown> } = { rows: new Map() };
  const stub = databaseStub(t, state), saved = saveWorkspace('tiff-work', 0, s, blobs);
  await stub.written;
  assert.deepEqual(stub.writes.map(write => write.store), ['assets', 'assets', 'projects']);
  stub.complete(); assert.equal(await saved, 1);
  for (const write of stub.writes) {
    if (write.store === 'projects') state.project = write.value;
    else state.rows.set(write.value.key, write.value);
  }
  const opened = openWorkspace('tiff-work'); await tick(); stub.complete();
  const loaded = (await opened)!; assert.deepEqual(loaded.snapshot, s);
  for (const [key, blob] of blobs) {
    assert.equal(loaded.assets.get(key), blob); assert.deepEqual(await loaded.assets.get(key)!.arrayBuffer(), await blob.arrayBuffer());
  }
  const reused = structuredClone(s); reused.photos[1].edit.caption = '새 문구';
  const next = saveWorkspace('tiff-work', 1, reused); await tick();
  assert.deepEqual(stub.writes.slice(3).map(write => write.store), ['projects']);
  stub.complete(); assert.equal(await next, 2); assert.equal(stub.closed(), 3);
});

for (const invalidUse of ['v1', 'v2', 'canvas', 'working', 'shared-canvas'] as const) {
  test(`existing TIFF key reuse cannot bypass ${invalidUse} reference rejection without incoming bytes`, async t => {
    const original = tiffSnapshot(), blobs = tiffAssets(), descriptors = await validateWorkspaceAssets(original, blobs);
    const rows = new Map([...descriptors].map(([key, descriptor]) => [key, { ...descriptor, projectId: 'work', blob: blobs.get(key)! }]));
    const value: any = structuredClone(original);
    if (invalidUse === 'v1') {
      value.version = 1;
      value.photos = value.photos.map((p: any) => { const { engine: _, ...fields } = p; return { ...fields, edit: snapshot().photos[0].edit }; });
    } else if (invalidUse === 'v2') value.version = 2;
    else if (invalidUse === 'canvas') { value.photos[1].engine = 'canvas'; value.photos[1].edit = snapshot().photos[0].edit; }
    else if (invalidUse === 'working') value.photos[0].assetKey = 'original';
    else value.photos[0].original = { ...value.photos[1].original };
    const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: original }, rows });
    await assert.rejects(saveWorkspace('work', 1, value));
    assert.equal(stub.aborted(), true); assert.deepEqual(stub.writes, []);
  });
}

test('TIFF v3 retains CAS protection before asset writes', async t => {
  const stub = databaseStub(t, { project: { id: 'work', revision: 7, updatedAt: 1, snapshot: tiffSnapshot() } });
  await assert.rejects(saveWorkspace('work', 6, tiffSnapshot(), tiffAssets()), e => e instanceof WorkspaceConflictError && e.actualRevision === 7);
  assert.deepEqual(stub.writes, []); assert.equal(stub.aborted(), true);
});

test('TIFF v3 rejects a different original under the same immutable key', async t => {
  const s = tiffSnapshot(), blobs = tiffAssets(), descriptors = await validateWorkspaceAssets(s, blobs);
  const rows = new Map([...descriptors].map(([key, descriptor]) => [key, { ...descriptor, projectId: 'work', blob: blobs.get(key)! }]));
  const changed = new Map([['original', new Blob([blobs.get('original')!, new Uint8Array([1])], { type: 'image/tiff' })]]);
  const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: s }, rows });
  await assert.rejects(saveWorkspace('work', 1, s, changed), /덮어쓸 수 없습니다/);
  assert.deepEqual(stub.writes, []); assert.equal(stub.aborted(), true);
});

for (const corruption of ['sha', 'downgrade'] as const) {
  test(`TIFF load rejects stored ${corruption} corruption after transaction completion`, async t => {
    const s = tiffSnapshot(), blobs = tiffAssets(), descriptors = await validateWorkspaceAssets(s, blobs);
    const rows = new Map([...descriptors].map(([key, descriptor]) => [key, { ...descriptor,
      sha256: corruption === 'sha' && key === 'original' ? '0'.repeat(64) : descriptor.sha256, projectId: 'work', blob: blobs.get(key)! }]));
    const stored = corruption === 'downgrade' ? { ...s, version: 2 } : s;
    const stub = databaseStub(t, { project: { id: 'work', revision: 1, updatedAt: 1, snapshot: stored }, rows });
    const rejected = assert.rejects(openWorkspace('work')); await tick(); stub.complete(); await rejected;
    assert.equal(stub.closed(), 1); assert.deepEqual(stub.writes, []);
  });
}

test('손상·미지원 작업은 그대로 두고 정상 작업만 최신순으로 표시한다', async t => {
  const db = workspaceIdb(t);
  const project = { revision: 1, updatedAt: 10, snapshot: snapshot() };
  db.projects.set('old', { ...project, id: 'old' });
  db.projects.set('broken', { ...project, id: 'broken', snapshot: null });
  db.projects.set('future', { ...project, id: 'future', snapshot: { ...snapshot(), version: 100 } });
  db.projects.set('recent', { ...project, id: 'recent', updatedAt: 11 });
  let skipped = 0;
  const rows = await listWorkspaces(count => { skipped = count; });
  assert.deepEqual(rows.map(row => row.id), ['recent', 'old']);
  assert.equal(skipped, 2);
  assert.equal(db.projects.size, 4);
  assert.equal((await openWorkspace('old'))?.revision, 1);
  await assert.rejects(openWorkspace('broken'));
});

async function usageFixture(t: Parameters<typeof workspaceIdb>[0]) {
  const db = workspaceIdb(t);
  const blob = new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' });
  for (const project of ['work', 'copy']) {
    await saveWorkspace(project, 0, snapshot('stale'), new Map([['stale', blob]]));
    await saveWorkspace(project, 1, snapshot('undoable'), new Map([['undoable', blob]]));
    await saveWorkspace(project, 2, snapshot('live'), new Map([['live', blob]]));
  }
  const sha256 = '9'.repeat(64), key = ':lut:' + sha256;
  db.assets.set(db.assetKey('work', key), { projectId: 'work', key, sha256, blob });
  return db;
}

test('현재 작업의 이미지 사용량과 정리 후보에서 다른 작업·복구 가능 사진·LUT를 구분한다', async t => {
  const db = await usageFixture(t);
  const usage = await inspectWorkspaceUsage('work', 3, new Set(['undoable']));
  assert.deepEqual(usage.unused.map(entry => entry.key), ['stale']);
  assert.deepEqual([usage.imageBytes, usage.lutBytes, usage.unusedBytes], [24, 8, 8]);
  assert.equal(db.assets.size, 7);
  await assert.rejects(inspectWorkspaceUsage('work', 2, new Set()), WorkspaceConflictError);
  db.assets.delete(db.assetKey('work', 'live'));
  await assert.rejects(inspectWorkspaceUsage('work', 3, new Set()), /누락/);
});

test('미사용 이미지만 정리하고 다른 작업과 현재 원본을 그대로 다시 연다', async t => {
  const db = await usageFixture(t), keep = new Set(['undoable']);
  const before = await inspectWorkspaceUsage('work', 3, keep);
  const bytes = async (id: string) => [...new Uint8Array(await (await openWorkspace(id))!.assets.get('live')!.arrayBuffer())];
  const original = await bytes('work');
  const result = await cleanUnusedImages(before, keep);
  assert.equal(result.unusedBytes, 0);
  assert.equal(result.imageBytes, 16);
  assert.equal(db.assets.size, 6);
  assert.equal(db.assets.has(db.assetKey('work', 'stale')), false);
  assert.equal(db.assets.has(db.assetKey('copy', 'stale')), true);
  assert.deepEqual(await bytes('work'), original);
  assert.deepEqual(await bytes('copy'), original);
});

test('정리 직전 갱신, 복구 보호 변경, 트랜잭션 중단 시 삭제를 남기지 않는다', async t => {
  const db = await usageFixture(t);
  const before = await inspectWorkspaceUsage('work', 3, new Set());
  await assert.rejects(cleanUnusedImages(before, new Set(['stale'])), /대상이 변경/);
  db.failWrite(new Error('abort'));
  await assert.rejects(cleanUnusedImages(before, new Set()), /abort/);
  assert.equal(db.assets.size, 7);
  await saveWorkspace('work', 3, snapshot('stale'));
  await assert.rejects(cleanUnusedImages(before, new Set()), WorkspaceConflictError);
  assert.equal(db.assets.size, 7);
  assert.ok((await openWorkspace('work'))?.assets.has('stale'));
});
