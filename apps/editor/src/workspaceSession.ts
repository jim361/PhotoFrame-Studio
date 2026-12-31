import { demoPhotos, libraryThumbnail, loadImage } from './editor';
import type { Photo } from './editor';
import { WorkspaceSaveQueue } from './workspaceSaveQueue';
import type { WorkspaceUsage } from './workspaceStorage';
import { cleanUnusedImages, inspectWorkspaceUsage, openWorkspace, saveWorkspace, WorkspaceConflictError } from './workspaceStorage';
import { hasExtendedFrameDesign, requiresWorkspaceV35, validateWorkspaceSnapshot, validateWorkspaceAssets, validateWorkspaceAssetReference, validateWorkspaceSaveCapacity, workspaceAssetKeys, workspaceLimits, writeWorkspaceFile } from './workspaceDocument';
import type { WorkspaceAssetDescriptor, WorkspaceDocument, WorkspaceSnapshot } from './workspaceDocument';
import { preflightImage } from './imagePreflight';
import { initialNativeSettings } from './nativeSettings';
import type { NativeSettings } from './nativeSettings';
import { rasterFormat } from './imageFormat.ts';
import { isDesktop } from './desktopIO';
import { windowsCaptionFontName } from './frameText.ts';
import { frameDecorationFields, hasFrameTextWeight, hasIndependentCaptureLayout, hasV23Fields, hasV24Fields, hasV26FrameFields, hasV27FrameFields, hasV29FrameFields, hasV32FrameFields, hasV33FrameFields, hasV34FrameFields, hasV36FrameFields, hasV37FrameFields } from './frame-ui/settings.ts';
import { captureWorkspaceLuts, replaceWorkspaceLuts, validatePortableLuts } from './externalLut.ts';

type Asset = { key: string; blob: Promise<Blob>; thumbnail?: string };
export type RestoredPhotos = { photos: Photo[]; selectedId: string; urls: string[]; assets: Map<string, Asset> };
export type PhotoProgress = { completed: number; total: number; failed?: number };
type RestoreProgress = (status: string, progress: PhotoProgress) => void;
export type NativeSourceValidator = (blob: Blob, settings: NativeSettings, verifiedHash?: string) =>
  Promise<{ orientedWidth: number; orientedHeight: number; rendererFingerprint?: string; runtime?: string; sourceHash?: string } | void>;
export type ClonedSources = { src: string; original?: { src: string; width: number; height: number }; urls: string[] };
type Handle = { id: string; revision: number; savedKeys: Set<string>; savedLuts: Set<string>; token: string; conflict: boolean };
type SaveJob = { handle: Handle; photos: Photo[]; selectedId: string; luts: Map<string, File> };
const storageKey = `photoframe-workspace:${new URLSearchParams(location.search).get('variant') ?? 'main'}`;
function pointerStorage() { return isDesktop() ? localStorage : sessionStorage; }
const pointerKey = () => isDesktop() ? `desktop:${storageKey}` : storageKey;
function remember(id: string) { try { pointerStorage().setItem(pointerKey(), id); } catch { /* Saved work remains available in the local list. */ } }
function startId() {
  try { const id = pointerStorage().getItem(pointerKey()); if (id && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) return id; } catch { /* Storage access can be denied. */ }
  const id = crypto.randomUUID(); remember(id); return id;
}
const freshHandle = (id: string): Handle => ({ id, revision: 0, savedKeys: new Set(), savedLuts: new Set(), token: '', conflict: false });
const savedHandle = (id: string, revision: number, snapshot: WorkspaceSnapshot, luts: Iterable<string>): Handle => ({
  id, revision, savedKeys: workspaceAssetKeys(snapshot), savedLuts: new Set(luts), token: JSON.stringify(snapshot), conflict: false,
});

function firstDesktopStarterCheck() {
  if (!isDesktop()) return false;
  const key = pointerKey() + ':starter-checked';
  try {
    const storage = pointerStorage();
    if (storage.getItem(key) === '1') return false;
    storage.setItem(key, '1');
  } catch { /* The previous saved work remains available even if its pointer cannot be moved. */ }
  return true;
}

function uneditedStarter(snapshot: WorkspaceSnapshot) {
  if ((snapshot.version !== 1 && snapshot.version !== 2) || snapshot.selectedId !== 'mountains' || snapshot.photos.length !== 2) return false;
  const expected = demoPhotos.map(({ id, name, width, height, edit }) => {
    const caption = id === 'mountains' ? 'A quiet afternoon' : 'Somewhere, slowly';
    const fields = { id, name, width, height, demoId: id };
    if (snapshot.version === 1) return { ...fields, edit: { ...edit, caption } };
    if (id === 'mountains') return { ...fields, engine: 'lightcraft',
      edit: { frame: edit.frame, frameWidth: edit.frameWidth, caption, native: initialNativeSettings() } };
    return { ...fields, engine: 'canvas', edit: { ...edit, caption } };
  });
  const ordered = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, (item as Record<string, unknown>)[key]])) : item);
  return ordered(snapshot.photos) === ordered(expected);
}

async function imageBlob(blob: Blob): Promise<Blob> {
  const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const format = rasterFormat(bytes);
  if (!format) throw new Error('저장할 JPG·PNG·TIFF 원본을 확인하지 못했습니다. 사진을 다시 연결해 주세요.');
  const type = `image/${format}`;
  return blob.type === type ? blob : blob.slice(0, blob.size, type);
}

async function verifyDimensions(blob: Blob, width: number, height: number, thumbnail = false) {
  await preflightImage(blob);
  if (typeof createImageBitmap === 'function') {
    const image = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    try {
      if (image.width !== width || image.height !== height) throw new Error('사진의 실제 크기와 저장된 작업 정보가 다릅니다.');
      if (thumbnail) return libraryThumbnail?.(image);
    }
    finally { image.close(); }
  } else {
    const url = URL.createObjectURL(blob);
    try { const image = await loadImage(url); if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('사진의 실제 크기와 저장된 작업 정보가 다릅니다.'); }
    finally { URL.revokeObjectURL(url); }
  }
}

// An advisory, bounded cache for the Windows local store only. Entries contain
// no filenames, pixels, settings or paths. Never use manifest hashes as keys.
const checkKey = 'photoframe.restore-checks.v1';
const checkLimit = 2 * workspaceLimits.photos;
const validDigest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
class DesktopRestoreChecks {
  private readonly accepted = new Set<string>();
  private renderer?: string;
  constructor() {
    try {
      const raw = localStorage.getItem(checkKey);
      if (!raw || raw.length > 70 * checkLimit) return;
      const items: unknown = JSON.parse(raw);
      if (Array.isArray(items) && items.length <= checkLimit && items.every(validDigest)) {
        for (const item of items) this.accepted.add(item);
      }
    } catch { /* No storage or invalid JSON: run the normal validator. */ }
  }

  // The first original in each restore goes through the live engine, even on
  // a hit, to establish the currently installed renderer and its availability.
  async key(asset: WorkspaceAssetDescriptor, width: number, height: number, settings: unknown) {
    if (!this.renderer) return;
    const input = [checkKey, this.renderer, asset.sha256, asset.mime, asset.length, width, height, settings];
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }

  reuse(key: string | undefined) {
    if (!key || !this.accepted.delete(key)) return false;
    this.accepted.add(key);
    return true;
  }

  async record(renderer: string | undefined, asset: WorkspaceAssetDescriptor, width: number, height: number, settings: unknown) {
    if (!validDigest(renderer)) return;
    this.renderer = renderer;
    const key = await this.key(asset, width, height, settings);
    if (key) { this.accepted.delete(key); this.accepted.add(key); }
  }

  commit() {
    if (!this.renderer) return;
    try {
      const raw = JSON.stringify([...this.accepted].slice(-checkLimit));
      if (localStorage.getItem(checkKey) !== raw) localStorage.setItem(checkKey, raw);
    } catch { /* A full or unavailable cache must not block opening photos. */ }
  }
}

export async function restorePhotos(document: WorkspaceDocument, validateNativeSource?: NativeSourceValidator, scope: object = document,
  local?: { progress?: RestoreProgress; checks?: DesktopRestoreChecks }): Promise<RestoredPhotos> {
  const snapshot = validateWorkspaceSnapshot(document.snapshot), inputAssets = new Map(document.assets);
  const descriptors = await validateWorkspaceAssets(snapshot, inputAssets, true, scope);
  const checks = local?.checks;
  if (snapshot.photos.some(item => item.engine === 'lightcraft') && !validateNativeSource) {
    throw new Error('새 엔진의 원본 검증을 준비하지 못했습니다. 현재 작업을 유지합니다.');
  }
  const urls: string[] = [], assets = new Map<string, Asset>(), photos: Photo[] = [];
  let restoringName = '', restoringSource = '';
  const sourceLabel = (blob: Blob) => `${blob.type === 'image/tiff' ? 'TIFF' : blob.type === 'image/jpeg' ? 'JPG' : 'PNG'} 원본`;
  // Decode at most one small working PNG ahead while the native engine checks
  // the current original. Hold no ImageBitmap and report failures in photo order.
  const checkWorking = (index: number) => {
    const next = snapshot.photos[index];
    const blob = next.assetKey && inputAssets.get(next.assetKey);
    if (!blob || next.demoId || next.width * next.height > 2048 * 2048) return;
    return verifyDimensions(blob, next.width, next.height, true)
      .then(thumbnail => ({ thumbnail }), error => ({ error }));
  };
  let ahead: ReturnType<typeof checkWorking>;
  const makeUrl = (key: string, blob: Blob, thumbnail?: string) => {
    const src = URL.createObjectURL(blob); urls.push(src); assets.set(src, { key, blob: Promise.resolve(blob), thumbnail }); return src;
  };
  try {
    for (const item of snapshot.photos) {
      restoringName = item.name; restoringSource = '';
      local?.progress?.(`사진 복원 중 · ${photos.length + 1}/${snapshot.photos.length}장`,
        { completed: photos.length, total: snapshot.photos.length });
      const edit = item.engine === 'lightcraft' ? { engine: item.engine, edit: item.edit } as const
        : item.engine === 'canvas' ? { engine: item.engine, edit: item.edit } as const : { edit: item.edit };
      if (item.demoId) {
        const demo = demoPhotos.find(p => p.id === item.demoId)!;
        if (item.width !== demo.width || item.height !== demo.height) throw new Error('샘플 사진 정보가 일치하지 않습니다.');
        if (item.engine === 'lightcraft') {
          const response = await fetch(demo.src);
          if (!response.ok) throw new Error('샘플 사진 원본을 읽지 못했습니다.');
          const blob = await imageBlob(await response.blob());
          restoringSource = sourceLabel(blob);
          await validateNativeSource!(blob, item.edit.native);
          await verifyDimensions(blob, item.width, item.height);
        }
        const { edit: _edit, history: _history, engine: _engine, ...source } = demo;
        photos.push({ ...source, ...edit, id: item.id, name: item.name, metadata: item.metadata });
      } else {
        const blob = inputAssets.get(item.assetKey)!;
        if (!blob) throw new Error('작업 이미지가 누락되었습니다.');
        const prepared = await ahead;
        ahead = undefined;
        if (prepared && 'error' in prepared) throw prepared.error;
        const thumbnail = prepared ? prepared.thumbnail : await verifyDimensions(blob, item.width, item.height, !!checks);
        const photo: Photo = { id: item.id, name: item.name, width: item.width, height: item.height, ...edit, metadata: item.metadata, src: makeUrl(item.assetKey, blob, thumbnail) };
        if (item.original) {
          const original = inputAssets.get(item.original.assetKey);
          if (!original) throw new Error('사진 원본이 누락되었습니다.');
          restoringSource = sourceLabel(original);
          const { width, height, assetKey } = item.original;
          const descriptor = descriptors.get(assetKey)!;
          const settings = item.engine === 'lightcraft' ? item.edit.native : undefined;
          const cache = settings && original.type !== 'image/tiff' ? checks : undefined;
          const key = await cache?.key(descriptor, width, height, settings);
          if (!cache?.reuse(key)) {
            if (cache && photos.length + 1 < snapshot.photos.length) ahead = checkWorking(photos.length + 1);
            const size = settings ? await validateNativeSource!(original, settings, cache ? descriptor.sha256 : undefined) : undefined;
            const verified = cache && size && size.runtime === 'native-helper';
            if (verified || original.type === 'image/tiff' || (snapshot.version >= 35 && settings
              && requiresWorkspaceV35(width, height, original.size))) {
              // The engine already decoded the full original. Its oriented source
              // dimensions, not the resized/cropped output, must match the snapshot.
              if (!size || size.orientedWidth !== width || size.orientedHeight !== height) {
                throw new Error(`${restoringSource}의 실제 방향 적용 크기와 저장된 작업 정보가 다릅니다.`);
              }
              if (verified) {
                if (size.sourceHash !== descriptor.sha256) throw new Error('원본 검증 결과가 일치하지 않습니다.');
                await cache.record(size.rendererFingerprint, descriptor, width, height, settings);
              }
            } else await verifyDimensions(original, width, height);
          }
          photo.original = { src: makeUrl(item.original.assetKey, original), width: item.original.width, height: item.original.height };
        }
        photos.push(photo);
      }
    }
    checks?.commit();
    return { photos, selectedId: snapshot.selectedId ?? '', urls, assets };
  } catch (error) {
    await ahead;
    urls.forEach(url => URL.revokeObjectURL(url));
    throw new Error(`"${restoringName}" 사진${restoringSource ? `의 ${restoringSource}` : ''} 복원 실패: ${error instanceof Error ? error.message : String(error)} 원본과 저장된 작업은 변경하지 않았습니다.`, { cause: error });
  }
}

// One session per document. App component refreshes reuse it; full reloads restore from IndexedDB.
export class WorkspaceImageLimitError extends Error {
  constructor() {
    super(`원본과 작업용 이미지의 합계가 ${workspaceLimits.totalBytes / 1024 ** 3}GiB를 넘습니다.`);
  }
}

class WorkspaceSession {
  private handle = freshHandle(startId());
  private sources = new Map<string, Asset>();
  private validateNativeSource?: NativeSourceValidator;
  private bootProgress?: RestoreProgress;
  private bootPromise?: Promise<RestoredPhotos | null>;
  initialized = false;
  private queue = new WorkspaceSaveQueue<SaveJob>(async job => {
    if (job.handle.conflict) throw new Error('다른 탭의 변경을 보호하기 위해 자동 저장을 멈췄습니다. 복사본으로 저장해 주세요.');
    if (!job.photos.length && job.handle.revision === 0) return;
    const document = await this.capture(job.photos, job.selectedId);
    const token = JSON.stringify(document.snapshot);
    const freshLuts = new Map([...job.luts].filter(([sha256]) => !job.handle.savedLuts.has(sha256)));
    if (job.handle.token === token && freshLuts.size === 0) return;
    // Existing saves remain readable. Every new revision must also fit the portable file.
    validateWorkspaceSaveCapacity(document.snapshot);
    const freshAssets = new Map([...document.assets].filter(([key]) => !job.handle.savedKeys.has(key)));
    try {
      job.handle.revision = await saveWorkspace(job.handle.id, job.handle.revision, document.snapshot, freshAssets, freshLuts);
      job.handle.savedKeys = workspaceAssetKeys(document.snapshot); job.handle.token = token;
      job.handle.savedLuts = new Set(job.luts.keys());
    } catch (error) { if (error instanceof WorkspaceConflictError) job.handle.conflict = true; throw error; }
  });
  get id() { return this.handle.id; }
  get revision() { return this.handle.revision; }
  setNativeSourceValidator(validate: NativeSourceValidator) { this.validateNativeSource = validate; }
  listImage(src: string) { return this.sources.get(src)?.thumbnail ?? src; }
  register(src: string, blob: Blob, thumbnail?: string) {
    const pending = imageBlob(blob);
    // Keep the error for save/export while avoiding an unhandled rejection before autosave starts.
    void pending.catch(() => {});
    this.sources.set(src, { key: crypto.randomUUID(), blob: pending, thumbnail });
  }
  forget(src?: string) { if (src) this.sources.delete(src); }
  private source(src: string): Asset {
    let record = this.sources.get(src);
    if (!record) {
      const url = new URL(src, location.href);
      const demo = url.origin === location.origin && url.pathname === '/demo/fronalpstock.jpg' && !url.search && !url.hash;
      if (!demo && (url.protocol !== 'blob:' || url.origin !== location.origin)) {
        throw new Error('원본 연결을 확인하지 못했습니다. 사진을 다시 연결해 주세요.');
      }
      const pending = fetch(src).then(response => {
        if (!response.ok) throw new Error('저장할 사진을 읽지 못했습니다. 다시 연결해 주세요.');
        return response.blob();
      }).then(imageBlob);
      void pending.catch(() => {});
      record = { key: crypto.randomUUID(), blob: pending };
      this.sources.set(src, record);
    }
    return record;
  }
  private protectedImageKeys(removed?: Photo | Photo[]) {
    const keys = new Set<string>();
    const photos = !removed ? [] : Array.isArray(removed) ? removed : [removed];
    for (const src of photos.flatMap(photo => [photo.src, photo.original?.src])) {
      const record = src && this.sources.get(src);
      if (record) keys.add(record.key);
    }
    return keys;
  }
  async usage(removed?: Photo | Photo[]) {
    if (!this.revision) throw new Error('현재 작업에 저장한 사진이 없습니다.');
    return inspectWorkspaceUsage(this.id, this.revision, this.protectedImageKeys(removed));
  }
  async cleanImages(preview: WorkspaceUsage, removed?: Photo | Photo[]) {
    if (preview.id !== this.id || preview.revision !== this.revision || this.handle.conflict)
      throw new Error('작업이 바뀌었습니다. 저장 공간을 다시 확인해 주세요.');
    return cleanUnusedImages(preview, this.protectedImageKeys(removed));
  }
  async sameOriginal(photo: Photo, file: Blob): Promise<boolean | undefined> {
    if (!photo.original) return;
    try {
      const original = await this.sourceBlob(photo.original.src);
      if (original.size !== file.size) return false;
      const digest = async (blob: Blob) => new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
      const [a, b] = await Promise.all([digest(original), digest(file)]);
      return a.every((byte, index) => byte === b[index]);
    } catch {
      // An unavailable original cannot establish identity. The caller must ask before replacement.
      return;
    }
  }
  async sourceBlob(src: string): Promise<Blob> { return this.source(src).blob; }
  async cloneSources(photo: Photo): Promise<ClonedSources> {
    const urls: string[] = [];
    const clone = async (src: string) => {
      if (demoPhotos.some(demo => demo.src === src)) return src;
      const asset = this.source(src), url = URL.createObjectURL(await asset.blob);
      urls.push(url); this.sources.set(url, asset); return url;
    };
    try {
      const src = await clone(photo.src);
      const original = photo.original ? { ...photo.original, src: await clone(photo.original.src) } : undefined;
      return { src, original, urls };
    } catch (error) {
      for (const url of urls) { this.forget(url); URL.revokeObjectURL(url); }
      throw error;
    }
  }
  private restoreLocal(stored: WorkspaceDocument, progress?: RestoreProgress) {
    return restorePhotos(stored, this.validateNativeSource, stored, {
      progress, checks: isDesktop() ? new DesktopRestoreChecks() : undefined,
    });
  }
  async boot(progress?: RestoreProgress): Promise<RestoredPhotos | null> {
    if (this.initialized) return null;
    this.bootProgress = progress;
    this.bootPromise ??= (async () => {
      const stored = await openWorkspace(this.id);
      const firstStarterCheck = firstDesktopStarterCheck();
      if (firstStarterCheck && stored?.revision === 1 && uneditedStarter(stored.snapshot)) {
        // Keep the previously saved example in the work list and give the blank editor a new ID.
        this.handle = freshHandle(crypto.randomUUID());
        remember(this.id);
        this.initialized = true;
        return null;
      }
      if (!stored) { this.initialized = true; return null; }
      const restored = await this.restoreLocal(stored, (text, progress) => this.bootProgress?.(text, progress));
      this.activate(stored.id, stored.revision, stored.snapshot, restored, stored.luts);
      this.bootPromise = undefined;
      return restored;
    })();
    try { return await this.bootPromise; }
    finally { if (this.bootProgress === progress) this.bootProgress = undefined; }
  }
  private activate(id: string, revision: number, snapshot: WorkspaceSnapshot, restored: RestoredPhotos, luts: Map<string, File>) {
    this.handle = savedHandle(id, revision, snapshot, luts.keys());
    replaceWorkspaceLuts(luts);
    this.sources = new Map(restored.assets); this.initialized = true; remember(id);
  }
  private snapshot(photos: Photo[], selectedId: string, source: (src: string) => string): WorkspaceSnapshot {
    // Version selection runs before snapshot validation, so inspect only data properties.
    const footers = photos.map(({ edit }) => edit.frameDesign && Object.getOwnPropertyDescriptor(edit.frameDesign, 'footerLayout'));
    const version = photos.some(({ edit }) => hasV37FrameFields(edit.frameDesign)) ? 37
      : photos.some(({ edit }) => hasV36FrameFields(edit.frameDesign)) ? 36
      : photos.some(photo => photo.engine === 'lightcraft' && photo.original
      && requiresWorkspaceV35(photo.original.width, photo.original.height)) ? 35
      : photos.some(({ edit }) => hasV34FrameFields(edit.frameDesign)) ? 34
      : photos.some(({ edit }) => {
        const captionSize: unknown = Object.getOwnPropertyDescriptor(edit, 'captionSize')?.value;
        return hasV33FrameFields(edit.frame, edit.frameDesign, typeof captionSize === 'number' ? captionSize : undefined);
      }) ? 33
      : photos.some(({ edit }) => hasV32FrameFields(edit.frameDesign)) ? 32
      : photos.some(({ edit }) => edit.frameDesign && Object.hasOwn(edit.frameDesign, 'captureBlockPositions')) ? 31
      : photos.some(({ edit }) => Object.getOwnPropertyDescriptor(edit.frameDesign ?? {}, 'captureBlock')?.value === true) ? 30
      : photos.some(({ edit }) => hasV29FrameFields(edit.frameDesign)) ? 29
      : photos.some(({ edit }) => Object.getOwnPropertyDescriptor(edit.frameOutput ?? {}, 'coverAnchor')?.value === 'photo'
      || Object.getOwnPropertyDescriptor(edit.frameDesign ?? {}, 'basicBackground')?.value !== undefined) ? 28
      : photos.some(({ edit }) => hasV27FrameFields(edit.frameDesign, edit.frameOutput)) ? 27
      : photos.some(({ edit }) => hasV26FrameFields(edit.frame, edit.frameDesign)) ? 26
      : photos.some(({ edit }) => hasFrameTextWeight(edit.frameDesign)) ? 25
      : photos.some(({ edit }) => hasV24Fields(edit.frameDesign)) ? 24
      : photos.some(({ edit }) => hasV23Fields(edit.frameDesign)) ? 23
      : photos.some(({ edit }) => edit.frameDesign && Object.hasOwn(edit.frameDesign, 'footerHeights')) ? 22
      : photos.some(({ edit }) => edit.frameDesign && Object.hasOwn(edit.frameDesign, 'instantFooterHeight')) ? 21
      : photos.some(({ edit: { frameDesign } }) => frameDesign
      && frameDecorationFields.some(key => Object.getOwnPropertyDescriptor(frameDesign, key)?.value !== undefined)) ? 20
      : photos.some(({ edit }) => edit.frameDesign && Object.hasOwn(edit.frameDesign, 'instantLogo')) ? 19
      : photos.some(({ edit }) => edit.frameDesign
      && Object.getOwnPropertyDescriptor(edit.frameDesign, 'roundedCorners')?.value === true) ? 18
      : footers.some(footer => hasIndependentCaptureLayout(footer?.value)) ? 17
      : footers.some(footer => footer?.value != null && Object.getOwnPropertyDescriptor(footer.value, 'base')?.value === 'template') ? 16
      : footers.some(footer => footer !== undefined) ? 15
      : photos.some(photo => photo.edit.frameDesign?.fit === 'photo') ? 14
      : photos.some(photo => photo.metadata?.review !== undefined || hasExtendedFrameDesign(photo.edit.frameDesign)) ? 13
      : photos.some(photo => windowsCaptionFontName(photo.edit.captionFont)) ? 12
      : photos.some(photo => photo.engine === 'lightcraft' && photo.edit.cubeLook !== undefined) ? 11
      : photos.some(photo => photo.engine === 'lightcraft' && photo.original !== undefined
      && photo.original.width * photo.original.height > 12_000_000) ? 10
      : photos.some(photo => photo.edit.filmLook !== undefined) ? 9
      : photos.some(photo => photo.edit.frameOutput !== undefined
      || (photo.engine === 'lightcraft' && photo.edit.native.version >= 6)) ? 8
      : photos.some(photo => photo.engine === 'lightcraft' && photo.edit.native.version >= 5) ? 7 : photos.some(photo => photo.edit.frameMargins !== undefined) ? 6 : photos.some(photo => !['none', 'white', 'instant'].includes(photo.edit.frame)
      || photo.edit.frameDesign !== undefined || photo.metadata?.details !== undefined) ? 5
      : photos.some(photo => photo.engine === 'lightcraft') ? 2 : 1;
    const rows = photos.map(photo => {
      // Clearing optional frame settings must restore the legacy shape before strict validation.
      const edit = { ...photo.edit };
      if (edit.frameDesign === undefined) delete edit.frameDesign;
      if (edit.frameMargins === undefined) delete edit.frameMargins;
      if (edit.frameOutput === undefined) delete edit.frameOutput;
      if (edit.filmLook === undefined) delete edit.filmLook;
      if ('cubeLook' in edit && edit.cubeLook === undefined) delete edit.cubeLook;
      const fields = { id: photo.id, name: photo.name, width: photo.width, height: photo.height, edit, metadata: photo.metadata,
        ...(version >= 2 ? { engine: photo.engine ?? 'canvas' } : {}) };
      const demo = demoPhotos.find(p => p.src === photo.src);
      if (demo) return { ...fields, demoId: demo.id as 'mountains' | 'dunes' };
      return { ...fields, assetKey: source(photo.src), original: photo.original ? { assetKey: source(photo.original.src), width: photo.original.width, height: photo.original.height } : undefined };
    });
    // Validate and detach edits before awaiting bytes; concurrent UI edits cannot change this save.
    let snapshot = validateWorkspaceSnapshot({ format: 'photoframe-workspace', version, selectedId: photos.length ? selectedId : null, photos: rows });
    if (snapshot.version === 5 && !snapshot.photos.some(({ edit }) =>
      edit.frameDesign?.metadataOverrides !== undefined || edit.frameDesign?.fields?.includes('film'))) {
      snapshot = { ...snapshot, version: 4 };
    }
    return snapshot;
  }
  preflightEdits(photos: Photo[], selectedId: string) {
    const keys = new Map([...this.sources].map(([src, asset]) => [src, asset.key]));
    const used = new Set(keys.values());
    let index = 0;
    const source = (src: string) => {
      if (!keys.has(src)) {
        let key: string;
        do { key = `preflight-${++index}`.padEnd(36, '0'); } while (used.has(key));
        keys.set(src, key); used.add(key);
      }
      return keys.get(src)!;
    };
    validateWorkspaceSaveCapacity(this.snapshot(photos, selectedId, source));
  }
  async capture(photos: Photo[], selectedId: string): Promise<WorkspaceDocument> {
    const assets = new Map<string, Blob>(), pending = new Map<string, Asset>();
    let snapshot = this.snapshot(photos, selectedId, src => {
      const record = this.source(src);
      pending.set(record.key, record); return record.key;
    });
    await Promise.all([...pending].map(async ([key, record]) => { assets.set(key, await record.blob); }));
    if (snapshot.version < 35 && snapshot.photos.some(photo => {
      if (photo.engine !== 'lightcraft' || !photo.original) return false;
      const original = assets.get(photo.original.assetKey);
      return original && original.type !== 'image/tiff' && original.size > workspaceLimits.assetBytes;
    })) {
      snapshot = validateWorkspaceSnapshot({ ...snapshot, version: 35 });
    } else if (snapshot.version === 10 && snapshot.photos.some(photo => photo.engine === 'lightcraft' && photo.original
      && photo.original.width * photo.original.height > 12_000_000 && assets.get(photo.original.assetKey)?.type === 'image/png')) {
      snapshot = validateWorkspaceSnapshot({ ...snapshot, version: 11 });
    }
    if ([...assets.values()].some(blob => blob.type === 'image/tiff')) {
      if (snapshot.version < 3) snapshot = validateWorkspaceSnapshot({ ...snapshot, version: 3 });
      for (const [key, blob] of assets) validateWorkspaceAssetReference(snapshot, key, blob.type, blob.size);
    }
    return { snapshot, assets };
  }
  private photoSources(photos: Photo[]) {
    const sources = new Map<string, Asset>();
    for (const photo of photos) {
      if (demoPhotos.some(demo => demo.src === photo.src)) continue;
      sources.set(photo.src, this.source(photo.src));
      if (photo.original) sources.set(photo.original.src, this.source(photo.original.src));
    }
    return sources;
  }
  async imageBytes(photos: Photo[]) {
    const unique = new Map<string, Promise<Blob>>();
    for (const asset of this.photoSources(photos).values()) unique.set(asset.key, asset.blob);
    const blobs = await Promise.all(unique.values());
    return blobs.reduce((total, blob) => total + blob.size, 0);
  }
  async preflightSources(photos: Photo[], selectedId: string) {
    const { snapshot, assets } = await this.capture(photos, selectedId);
    let total = 0;
    for (const [key, blob] of assets) {
      validateWorkspaceAssetReference(snapshot, key, blob.type, blob.size);
      total += blob.size;
      if (total > workspaceLimits.totalBytes) throw new WorkspaceImageLimitError();
    }
    validateWorkspaceSaveCapacity(snapshot);
  }
  // Keep the job's LUT files alive even if a later UI edit drops the last live reference.
  private saveJob(photos: Photo[], selectedId: string): SaveJob {
    return { handle: this.handle, photos, selectedId, luts: captureWorkspaceLuts(photos) };
  }
  save(photos: Photo[], selectedId: string) { return this.queue.save(this.saveJob(photos, selectedId)); }
  flush(photos: Photo[], selectedId: string) { return this.queue.flush(this.saveJob(photos, selectedId)); }
  async file(photos: Photo[], selectedId: string) { const doc = await this.capture(photos, selectedId); return writeWorkspaceFile(doc.snapshot, doc.assets); }
  async startNew(photos: Photo[]): Promise<RestoredPhotos> {
    const restored = { photos, selectedId: photos[0].id, urls: [], assets: this.photoSources(photos) };
    await this.saveNew(photos, restored.selectedId, restored);
    return restored;
  }
  async copy(photos: Photo[], selectedId: string) {
    await this.saveNew(photos, selectedId);
  }
  private async saveNew(photos: Photo[], selectedId: string, restored?: RestoredPhotos) {
    const luts = captureWorkspaceLuts(photos);
    const document = await this.capture(photos, selectedId), id = crypto.randomUUID();
    validateWorkspaceSaveCapacity(document.snapshot);
    const revision = await saveWorkspace(id, 0, document.snapshot, document.assets, luts);
    if (restored) return this.activate(id, revision, document.snapshot, restored, luts);
    this.handle = savedHandle(id, revision, document.snapshot, luts.keys());
    this.initialized = true; remember(id);
  }
  async open(id: string, progress?: RestoreProgress): Promise<RestoredPhotos> {
    const stored = await openWorkspace(id); if (!stored) throw new Error('저장된 작업을 찾지 못했습니다.');
    const restored = await this.restoreLocal(stored, progress);
    this.activate(id, stored.revision, stored.snapshot, restored, stored.luts);
    return restored;
  }
  async import(document: WorkspaceDocument, portableLuts: readonly { sha256: string; file: File }[] = []): Promise<RestoredPhotos> {
    const imported = { snapshot: validateWorkspaceSnapshot(document.snapshot), assets: new Map(document.assets) };
    const entries = portableLuts.map(({ sha256, file }) => ({ sha256, file }));
    const luts = new Map(entries.map(({ sha256, file }) => [sha256, file]));
    await validatePortableLuts(entries);
    const restored = await restorePhotos(imported, this.validateNativeSource, document), id = crypto.randomUUID();
    try {
      const revision = await saveWorkspace(id, 0, imported.snapshot, imported.assets, luts, document);
      this.activate(id, revision, imported.snapshot, restored, luts);
      return restored;
    }
    catch (error) { restored.urls.forEach(url => URL.revokeObjectURL(url)); throw error; }
  }
}
export const workspaceSession = new WorkspaceSession();
