import { validateWorkspaceSnapshot, validateWorkspaceKey, validateWorkspaceAssets, validateWorkspaceBlob,
  validateWorkspaceAssetDescriptor, validateWorkspaceAssetReference, workspaceAssetKeys, workspaceLimits } from './workspaceDocument.ts';
import type { WorkspaceSnapshot, WorkspaceAssetDescriptor, WorkspaceDocument } from './workspaceDocument';
import { workspaceExternalLutReferences, workspaceLutLimits } from './externalLut.ts';
import type { ExternalLutReference } from './externalLut.ts';

type Project = { id: string; revision: number; updatedAt: number; snapshot: WorkspaceSnapshot };
type Asset = WorkspaceAssetDescriptor & { projectId: string; blob: Blob };
type LutAsset = { projectId: string; key: string; sha256: string; blob: Blob };
export type WorkspaceSummary = { id: string; revision: number; updatedAt: number; selectedId: string | null; photoCount: number };
export type StoredWorkspace = WorkspaceDocument & { id: string; revision: number; updatedAt: number; luts: Map<string, File> };

// ':' cannot appear in a workspace photo asset key. Keep the v1 compound key and project schema.
export const workspaceLutKeyPrefix = ':lut:';
const lutKey = (sha256: string) => workspaceLutKeyPrefix + sha256;
const lutCapacityError = () => new Error('사진 작업에 저장할 수 있는 외부 LUT는 합계 384MiB까지입니다.');

function validLutBlob(value: unknown): value is Blob {
  return value instanceof Blob && value.size > 0 && value.size <= workspaceLutLimits.fileBytes;
}

function storedLutBlob(value: unknown, projectId: string, sha256: string): Blob | undefined {
  const row = value as LutAsset | undefined;
  if (row?.projectId === projectId && row.key === lutKey(sha256) && row.sha256 === sha256 && validLutBlob(row.blob)) return row.blob;
}

async function lutSha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function validateIncomingLuts(input: ReadonlyMap<string, Blob>, refs: ReadonlyMap<string, unknown>): Promise<number> {
  let total = 0;
  for (const [sha256, blob] of input) {
    if (!refs.has(sha256) || !validLutBlob(blob)) throw new Error('저장할 LUT 참조 또는 파일 크기(32MiB 이하)를 확인해 주세요.');
    total += blob.size;
    if (total > workspaceLutLimits.totalBytes) throw lutCapacityError();
  }
  for (const [sha256, blob] of input) {
    if (await lutSha256(blob) !== sha256) throw new Error('저장할 LUT의 SHA-256이 일치하지 않습니다.');
  }
  return total;
}

export class WorkspaceConflictError extends Error {
  readonly expectedRevision: number;
  readonly actualRevision: number;
  constructor(expectedRevision: number, actualRevision: number) {
    super('다른 탭에서 작업을 저장했습니다. 현재 편집은 복사본으로 저장해 주세요.');
    this.name = 'WorkspaceConflictError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('이 환경에서는 사진 작업 저장소를 사용할 수 없습니다.')); return; }
    const request = indexedDB.open('photoframe-workspaces', 1);
    let abandoned = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('assets', { keyPath: ['projectId', 'key'] });
    };
    request.onerror = () => reject(request.error ?? new Error('사진 작업 저장소를 열지 못했습니다.'));
    request.onblocked = () => { abandoned = true; reject(new Error('다른 탭이 사진 작업 저장소의 업그레이드를 막고 있습니다.')); };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (abandoned) db.close(); else resolve(db);
    };
  });
}

// Do not await hashes inside IDB callbacks: browsers can commit an inactive transaction meanwhile.
function transaction<T>(db: IDBDatabase, mode: IDBTransactionMode,
  run: (tx: IDBTransaction, done: (value: T) => void, fail: (error: unknown) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try { tx = db.transaction(['projects', 'assets'], mode); } catch (error) { reject(error); return; }
    let result: T, ready = false, failure: unknown;
    const fail = (error: unknown) => {
      failure ??= error;
      try { tx.abort(); } catch { reject(failure); }
    };
    tx.oncomplete = () => ready ? resolve(result) : reject(new Error('사진 작업 읽기가 끝나지 않았습니다.'));
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('사진 작업 저장 트랜잭션이 중단되었습니다.'));
    // The default request error action aborts the whole transaction, including writes already queued.
    tx.onerror = () => { failure ??= tx.error; };
    try { run(tx, value => { result = value; ready = true; }, fail); } catch (error) { fail(error); }
  });
}

function projectRecord(value: unknown, id?: string): Project {
  if (!value || typeof value !== 'object') throw new Error('저장된 사진 작업을 읽지 못했습니다.');
  const p = value as Project;
  if (Object.keys(p).some(key => !['id', 'revision', 'updatedAt', 'snapshot'].includes(key))) throw new Error('저장된 사진 작업 형식이 올바르지 않습니다.');
  validateWorkspaceKey(p.id);
  if ((id !== undefined && p.id !== id) || !Number.isSafeInteger(p.revision) || p.revision < 1 || p.revision >= Number.MAX_SAFE_INTEGER
    || !Number.isSafeInteger(p.updatedAt) || p.updatedAt < 0) throw new Error('저장된 사진 작업 버전이 올바르지 않습니다.');
  return { id: p.id, revision: p.revision, updatedAt: p.updatedAt, snapshot: validateWorkspaceSnapshot(p.snapshot) };
}

function assetRecord(value: unknown, projectId: string, key: string): Asset {
  if (!value || typeof value !== 'object') throw new Error('사진 작업의 이미지 자산이 누락되었습니다.');
  const a = value as Asset;
  if (Object.keys(a).some(key => !['projectId', 'key', 'mime', 'length', 'sha256', 'blob'].includes(key)) || a.projectId !== projectId || a.key !== key) {
    throw new Error('사진 작업의 이미지 자산 정보가 올바르지 않습니다.');
  }
  const descriptor = validateWorkspaceAssetDescriptor({ key: a.key, mime: a.mime, length: a.length, sha256: a.sha256 });
  validateWorkspaceBlob(a.blob, descriptor);
  return { ...descriptor, projectId, blob: a.blob };
}

/** Missing workspaces return null; corrupted/missing/hash-mismatched images reject the entire load.
 * The returned Blobs still require image decoding/dimension checks before the UI replaces its state.
 * A missing or unverified LUT stays in the snapshot as a reference that can be re-linked.
 */
export async function openWorkspace(id: string): Promise<StoredWorkspace | null> {
  validateWorkspaceKey(id);
  const db = await openDatabase();
  try {
    type Loaded = { project: Project; rows: Map<string, Asset>; lutRows: Map<string, { ref: ExternalLutReference; blob: Blob }> };
    const loaded = await transaction<Loaded | null>(db, 'readonly', (tx, done, fail) => {
      const request = tx.objectStore('projects').get(id);
      request.onsuccess = () => {
        try {
          if (request.result === undefined) { done(null); return; }
          const project = projectRecord(request.result, id), rows = new Map<string, Asset>(), lutRows: Loaded['lutRows'] = new Map();
          done({ project, rows, lutRows });
          const assets = tx.objectStore('assets');
          for (const key of workspaceAssetKeys(project.snapshot)) {
            const asset = assets.get([id, key]);
            asset.onsuccess = () => { try { rows.set(key, assetRecord(asset.result, id, key)); } catch (error) { fail(error); } };
          }
          for (const [sha256, ref] of workspaceExternalLutReferences(project.snapshot.photos)) {
            const request = assets.get([id, lutKey(sha256)]);
            request.onsuccess = () => {
              try {
                const blob = storedLutBlob(request.result, id, sha256);
                if (blob) lutRows.set(sha256, { ref, blob });
              } catch (error) { fail(error); }
            };
          }
        } catch (error) { fail(error); }
      };
    });
    if (!loaded) return null;
    // IndexedDB may return a File for a saved photo. A plain Blob slice lets
    // both validation passes share this read's digest without trusting the row.
    const { project, rows } = loaded, assets = new Map<string, Blob>();
    for (const [key, { blob }] of rows) {
      const plainFile = typeof File !== 'undefined' && Object.getPrototypeOf(blob) === File.prototype && blob.slice === Blob.prototype.slice;
      assets.set(key, plainFile ? blob.slice(0, blob.size, blob.type) : blob);
    }
    const stored = { ...project, assets, luts: new Map<string, File>() };
    const descriptors = await validateWorkspaceAssets(project.snapshot, assets, true, stored);
    for (const [key, descriptor] of descriptors) if (rows.get(key)!.sha256 !== descriptor.sha256) throw new Error('저장된 사진의 무결성 검사가 실패했습니다.');
    const { luts } = stored;
    let lutBytes = 0;
    for (const [sha256, { ref, blob }] of loaded.lutRows) {
      if (lutBytes + blob.size > workspaceLutLimits.totalBytes) continue;
      try {
        if (await lutSha256(blob) !== sha256) continue;
        luts.set(sha256, new File([blob], ref.name));
        lutBytes += blob.size;
      } catch { /* Unreadable LUT bytes follow the same re-link path as a missing row. */ }
    }
    return stored;
  } finally { db.close(); }
}

/** Revision 0 creates a project. Only new asset keys need Blobs on subsequent saves.
 * Asset keys are immutable within a project; a different original/working image needs a new key.
 * Snapshot + new assets + supplied LUTs + CAS commit together; resolve only after tx.complete, including quota errors.
 * Saving never deletes projects or assets. Only a separately confirmed cleanup can remove unused images.
 */
export async function saveWorkspace(id: string, expectedRevision: number, value: WorkspaceSnapshot,
  input: Map<string, Blob> = new Map(), lutInput: ReadonlyMap<string, Blob> = new Map(), scope?: object): Promise<number> {
  validateWorkspaceKey(id);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER - 1) throw new Error('사진 작업 저장 버전이 올바르지 않습니다.');
  const snapshot = validateWorkspaceSnapshot(value), newAssets = new Map(input), luts = new Map(lutInput);
  const imageKeys = workspaceAssetKeys(snapshot), lutRefs = workspaceExternalLutReferences(snapshot.photos);
  const totalIncomingLutBytes = await validateIncomingLuts(luts, lutRefs);
  const descriptors = await validateWorkspaceAssets(snapshot, newAssets, false, scope);
  const db = await openDatabase();
  try {
    return await transaction<number>(db, 'readwrite', (tx, done, fail) => {
      const projects = tx.objectStore('projects'), assets = tx.objectStore('assets'), request = projects.get(id);
      request.onsuccess = () => {
        try {
          const current = request.result === undefined ? undefined : projectRecord(request.result, id);
          const revision = current?.revision ?? 0;
          if (revision !== expectedRevision) throw new WorkspaceConflictError(expectedRevision, revision);
          let remaining = imageKeys.size + lutRefs.size - luts.size, total = 0, lutBytes = totalIncomingLutBytes;
          const commit = () => {
            // A verified re-link can repair a missing or damaged row at the same content key.
            for (const [sha256, blob] of luts) {
              assets.put({ projectId: id, key: lutKey(sha256), sha256, blob: blob.slice() } satisfies LutAsset);
            }
            projects.put({ id, revision: revision + 1, updatedAt: Date.now(), snapshot } satisfies Project);
            done(revision + 1);
          };
          if (!remaining) { commit(); return; }
          for (const sha256 of lutRefs.keys()) {
            if (luts.has(sha256)) continue;
            const request = assets.get([id, lutKey(sha256)]);
            request.onsuccess = () => {
              try {
                lutBytes += storedLutBlob(request.result, id, sha256)?.size ?? 0;
                if (lutBytes > workspaceLutLimits.totalBytes) throw lutCapacityError();
                if (--remaining === 0) commit();
              } catch (error) { fail(error); }
            };
          }
          for (const key of imageKeys) {
            const request = assets.get([id, key]);
            request.onsuccess = () => {
              try {
                const existing = request.result === undefined ? undefined : assetRecord(request.result, id, key);
                const incoming = descriptors.get(key);
                if (!existing && !incoming) throw new Error('저장할 사진의 이미지 자산이 누락되었습니다.');
                if (existing && incoming && (existing.sha256 !== incoming.sha256 || existing.mime !== incoming.mime || existing.length !== incoming.length)) {
                  throw new Error('기존 이미지 자산 키에 다른 사진을 덮어쓸 수 없습니다.');
                }
                const descriptor = incoming ?? existing!;
                validateWorkspaceAssetReference(snapshot, key, descriptor.mime, descriptor.length);
                total += descriptor.length;
                if (total > workspaceLimits.totalBytes) throw new Error('사진 작업의 전체 용량을 초과했습니다.');
                if (incoming && !existing) assets.add({ ...incoming, projectId: id, blob: newAssets.get(key)! } satisfies Asset);
                if (--remaining === 0) commit();
              } catch (error) { fail(error); }
            };
          }
        } catch (error) { fail(error); }
      };
    });
  } finally { db.close(); }
}

export type WorkspaceCard = { name: string; imageBytes: number; cover?: Blob };

// Lazy, read-only lookup for visible rows. IDB exposes Blob handles without decoding originals.
export async function readWorkspaceCard(work: WorkspaceSummary): Promise<WorkspaceCard> {
  validateWorkspaceKey(work.id);
  const db = await openDatabase();
  try {
    return await transaction<WorkspaceCard>(db, 'readonly', (tx, done, fail) => {
      const request = tx.objectStore('projects').get(work.id);
      request.onsuccess = () => {
        try {
          const { snapshot, revision } = projectRecord(request.result, work.id);
          if (revision !== work.revision) throw new WorkspaceConflictError(work.revision, revision);
          const selected = snapshot.photos.find(p => p.id === snapshot.selectedId) ?? snapshot.photos[0];
          const card: WorkspaceCard = { name: selected?.name ?? '빈 작업', imageBytes: 0 };
          const keys = workspaceAssetKeys(snapshot);
          let remaining = keys.size;
          if (!remaining) done(card);
          for (const key of keys) {
            const row = tx.objectStore('assets').get([work.id, key]);
            row.onsuccess = () => {
              try {
                const asset = assetRecord(row.result, work.id, key);
                card.imageBytes += asset.length;
                if (key === selected?.assetKey) card.cover = asset.blob;
                if (--remaining === 0) done(card);
              } catch (error) { fail(error); }
            };
          }
        } catch (error) { fail(error); }
      };
    });
  } finally { db.close(); }
}

export async function listWorkspaces(onSkipped?: (count: number) => void): Promise<WorkspaceSummary[]> {
  const db = await openDatabase();
  try {
    let skipped = 0;
    const rows = await transaction<WorkspaceSummary[]>(db, 'readonly', (tx, done, fail) => {
      const request = tx.objectStore('projects').getAll();
      request.onsuccess = () => {
        try {
          const projects: Project[] = [];
          for (const value of request.result) {
            try { projects.push(projectRecord(value)); }
            catch { skipped++; }
          }
          done(projects.map(({ id, revision, updatedAt, snapshot }) => ({ id, revision, updatedAt, selectedId: snapshot.selectedId, photoCount: snapshot.photos.length }))
            .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)));
        } catch (error) { fail(error); }
      };
    });
    if (skipped) onSkipped?.(skipped);
    return rows;
  } finally { db.close(); }
}

export type WorkspaceUsage = {
  id: string; revision: number; imageBytes: number; lutBytes: number;
  unusedBytes: number; unused: WorkspaceAssetDescriptor[];
};

function scanImages(tx: IDBTransaction, id: string, revision: number, protectedKeys: ReadonlySet<string>,
  done: (usage: WorkspaceUsage) => void, fail: (error: unknown) => void) {
  const project = tx.objectStore('projects').get(id);
  project.onsuccess = () => {
    try {
      const current = projectRecord(project.result, id);
      if (current.revision !== revision) throw new WorkspaceConflictError(revision, current.revision);
      const needed = workspaceAssetKeys(current.snapshot);
      const usage: WorkspaceUsage = { id, revision, imageBytes: 0, lutBytes: 0, unusedBytes: 0, unused: [] };
      // All image and LUT keys are strings. Compound keys keep other projects outside the scan.
      const cursor = tx.objectStore('assets').openCursor(IDBKeyRange.bound([id], [id, []], false, true));
      cursor.onsuccess = () => {
        try {
          const row = cursor.result;
          if (!row) {
            if (needed.size) throw new Error('현재 작업에서 사용하는 이미지가 누락되어 정리를 중단했습니다.');
            done(usage);
            return;
          }
          const primary = row.primaryKey;
          if (!Array.isArray(primary) || primary.length !== 2 || primary[0] !== id || typeof primary[1] !== 'string')
            throw new Error('작업 저장소의 자산 키를 확인할 수 없습니다.');
          const key = primary[1];
          if (key.startsWith(workspaceLutKeyPrefix)) {
            const blob = storedLutBlob(row.value, id, key.slice(workspaceLutKeyPrefix.length));
            if (!blob) throw new Error('작업의 LUT 파일 정보를 확인할 수 없습니다.');
            usage.lutBytes += blob.size;
          } else {
            const { mime, length, sha256 } = assetRecord(row.value, id, key);
            usage.imageBytes += length;
            if (needed.delete(key)) validateWorkspaceAssetReference(current.snapshot, key, mime, length);
            else if (!protectedKeys.has(key)) {
              usage.unused.push({ key, mime, length, sha256 });
              usage.unusedBytes += length;
            }
          }
          row.continue();
        } catch (error) { fail(error); }
      };
    } catch (error) { fail(error); }
  };
}

export async function inspectWorkspaceUsage(id: string, revision: number, protectedKeys: ReadonlySet<string>): Promise<WorkspaceUsage> {
  validateWorkspaceKey(id);
  const db = await openDatabase();
  try {
    return await transaction<WorkspaceUsage>(db, 'readonly', (tx, done, fail) => scanImages(tx, id, revision, protectedKeys, done, fail));
  } finally { db.close(); }
}

/** Re-scan within the deleting transaction. A preview alone never authorizes a key. */
export async function cleanUnusedImages(preview: WorkspaceUsage, protectedKeys: ReadonlySet<string>): Promise<WorkspaceUsage> {
  const { id, revision } = preview;
  validateWorkspaceKey(id);
  const approved = JSON.stringify(preview.unused);
  const db = await openDatabase();
  try {
    return await transaction<WorkspaceUsage>(db, 'readwrite', (tx, done, fail) => {
      scanImages(tx, id, revision, protectedKeys, usage => {
        if (JSON.stringify(usage.unused) !== approved) throw new Error('정리 대상이 변경되었습니다. 저장 공간을 다시 확인해 주세요.');
        const assets = tx.objectStore('assets');
        for (const asset of usage.unused) assets.delete([id, asset.key]);
        done({ ...usage, imageBytes: usage.imageBytes - usage.unusedBytes, unused: [], unusedBytes: 0 });
      }, fail);
    });
  } finally { db.close(); }
}
