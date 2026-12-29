import type { Edit, NativeEdit } from './editor';
import type { CaptureMetadata } from './captureMetadata';
import { parseRecipe } from './editRecipe.ts';
import { minimumCropSize } from './geometry.ts';
import { serializeNativeSettings, validateJsonKeys } from './nativeSettings.ts';
import { orientedSize, validNativeCrop, validateNativeMaskSize } from './nativeComposition.ts';
import { validateNativeBrushRender } from './nativeBrush.ts';
import type { NativeSettings } from './nativeSettings';
import { designedFrames, frameDecorationFields, frameLayoutFields, hasFrameTextWeight, hasIndependentCaptureLayout, hasV23Fields,
  hasV24Fields, hasV26FrameFields, hasV27FrameFields, hasV29FrameFields, hasV32FrameFields, hasV33FrameFields, hasV34FrameFields, hasV36FrameFields, hasV37FrameFields, validFrameDesign, validFrameMargins } from './frame-ui/settings.ts';
import { validFrameOutput } from './frame-ui/output.ts';
import { validCaptureDetails } from './frame-ui/captureDetails.ts';
import { rasterFormat } from './imageFormat.ts';
import { validFilmLook } from './filmLook.ts';
import { validExternalLut } from './externalLut.ts';
import { frameStyleSizeMax, frameStyleSizeMin, validCaptionFont } from './frameText.ts';
import { fitsNativePhotoSize, maxLegacySourceBytes } from './imagePreflight.ts';
import { maxPhotoPixels, maxSourceBytes } from './photoLimits.ts';

export const workspaceLimits = Object.freeze({ photos: 48, assets: 96, assetBytes: maxLegacySourceBytes,
  totalBytes: 4 * 1024 ** 3, manifestBytes: 1024 * 1024, workingEdge: 2048, originalPixels: 40_000_000 });

type PhotoFields = { id: string; name: string; width: number; height: number; metadata?: CaptureMetadata };
type PhotoAssets = (
  { demoId: 'mountains' | 'dunes'; assetKey?: never; original?: never } |
  { assetKey: string; demoId?: never; original?: { assetKey: string; width: number; height: number } }
);
export type WorkspacePhotoV1 = PhotoFields & PhotoAssets & { engine?: never; edit: Edit };
export type WorkspaceCanvasPhoto = PhotoFields & PhotoAssets & { engine: 'canvas'; edit: Edit };
export type WorkspaceNativePhoto = PhotoFields & { engine: 'lightcraft'; edit: NativeEdit } & (
  { demoId: 'mountains'; assetKey?: never; original?: never } |
  { assetKey: string; demoId?: never; original: { assetKey: string; width: number; height: number } }
);
export type WorkspacePhoto = WorkspacePhotoV1 | WorkspaceCanvasPhoto | WorkspaceNativePhoto;
type SnapshotFields = { format: 'photoframe-workspace'; selectedId: string | null };
export type WorkspaceSnapshotV1 = SnapshotFields & { version: 1; photos: WorkspacePhotoV1[] };
export type WorkspaceSnapshot = WorkspaceSnapshotV1
  | (SnapshotFields & { version: 2; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] })
  | (SnapshotFields & { version: 3; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] })
  | (SnapshotFields & { version: 4; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] })
  | (SnapshotFields & { version: 5; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] })
  | (SnapshotFields & { version: 6; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] })
  | (SnapshotFields & { version: 7; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] })
  | (SnapshotFields & { version: 8; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] })
  | (SnapshotFields & { version: 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35 | 36 | 37; photos: (WorkspaceCanvasPhoto | WorkspaceNativePhoto)[] });
export type WorkspaceDocument = { snapshot: WorkspaceSnapshot; assets: Map<string, Blob> };
export type WorkspaceAssetDescriptor = { key: string; mime: 'image/jpeg' | 'image/png' | 'image/tiff'; length: number; sha256: string };

function invalid(): never { throw new Error('사진 작업 데이터가 올바르지 않거나 지원 범위를 벗어났습니다.'); }

export class WorkspaceCapacityError extends Error {
  constructor() {
    super('작업 데이터가 지원 범위를 벗어났습니다. 저장 한도에 맞게 사진 수나 편집 항목을 줄인 뒤 다시 시도해 주세요.');
    this.name = 'WorkspaceCapacityError';
  }
}

// Reject non-data properties BEFORE JSON serialization (which would hide NaN, getters and prototype keys).
function dataCopy(value: unknown, depth = 0, budget = { nodes: 20_000 }): unknown {
  if (--budget.nodes < 0) throw new WorkspaceCapacityError();
  if (depth > 20) invalid();
  if (value === undefined || value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) invalid(); return value; }
  if (typeof value === 'string') { if (value.length > workspaceLimits.manifestBytes) invalid(); return value; }
  if (typeof value !== 'object') invalid();
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) invalid();
  const keys = Reflect.ownKeys(value);
  if (array && (value.length > 1024 || keys.length !== value.length + 1)) invalid();
  const result: Record<string, unknown> | unknown[] = array ? [] : {};
  for (const key of keys) {
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) invalid();
    if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= (value as unknown[]).length)) invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in descriptor) || !descriptor.enumerable || (array && descriptor.value === undefined)) invalid();
    (result as Record<string, unknown>)[key] = dataCopy(descriptor.value, depth + 1, budget);
  }
  return result;
}

function fields(value: unknown, allowed: readonly string[], required: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const obj = value as Record<string, unknown>;
  if (Object.keys(obj).some(key => !allowed.includes(key)) || required.some(key => obj[key] === undefined)) invalid();
  return obj;
}
function range(value: unknown, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) invalid();
  return value;
}
function text(value: unknown, max: number, empty = true): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || /\p{Cc}/u.test(value)) invalid();
  return value;
}
export function validateWorkspaceKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
    || ['__proto__', 'prototype', 'constructor'].includes(value)) invalid();
  return value;
}
function choice<T extends string>(value: unknown, options: readonly T[]): T {
  if (!options.includes(value as T)) invalid();
  return value as T;
}
function bool(value: unknown) { if (typeof value !== 'boolean') invalid(); }
function dimensions(obj: Record<string, unknown>, max: number, maxPixels = max) {
  const width = range(obj.width, 1, max, true), height = range(obj.height, 1, max, true);
  if (width * height > maxPixels) invalid();
  return { width, height };
}

export function requiresWorkspaceV35(width: number, height: number, bytes = 0) {
  return bytes > maxLegacySourceBytes || !fitsNativePhotoSize(width, height, 24_000_000, 8192);
}

const recipeKeys = ['brightness', 'contrast', 'saturation', 'temperature', 'exposure', 'highlights', 'shadows', 'whites', 'blacks',
  'curves', 'hsl', 'whiteBalance', 'vibrance', 'blackWhite', 'grading', 'details', 'effects'];
const nativeFrameKeys = ['frame', 'frameWidth', 'caption', 'captionFont', 'captionSize', 'captionAlign', 'captureFields', 'filmName'];
const frameKeys = [...nativeFrameKeys, 'geometry', 'masks'];
function optionalFrameKeys(version: number) {
  return [...(version >= 4 ? ['frameDesign'] : []), ...(version >= 6 ? ['frameMargins'] : []), ...(version >= 8 ? ['frameOutput'] : [])];
}
export function hasExtendedFrameDesign(design: unknown): boolean {
  return typeof design === 'object' && design !== null && [...frameLayoutFields, 'basicCapture', 'acceptScannerExif']
    .some(key => Object.hasOwn(design, key) && (design as Record<string, unknown>)[key] !== undefined);
}

function validateFrame(e: Record<string, unknown>, version: number) {
  choice(e.frame, version >= 4 ? ['none', 'white', 'instant', ...designedFrames] : ['none', 'white', 'instant']);
  const { frameDesign } = e;
  if (version < 28 && frameDesign && Object.hasOwn(frameDesign, 'basicBackground')) invalid();
  if (version < 26 && hasV26FrameFields(e.frame, frameDesign)) invalid();
  if (frameDesign !== undefined && (!validFrameDesign(frameDesign, version >= 5)
    || (Object.hasOwn(frameDesign, 'palette') && frameDesign.palette === undefined)
    || (version < 13 && hasExtendedFrameDesign(frameDesign))
    || (version < 14 && frameDesign.fit === 'photo')
    || (version < 15 && Object.hasOwn(frameDesign, 'footerLayout'))
    || (version < 16 && frameDesign.footerLayout?.base === 'template')
    || (version < 17 && hasIndependentCaptureLayout(frameDesign.footerLayout))
    || (version < 18 && frameDesign.roundedCorners === true)
    || (version < 19 && Object.hasOwn(frameDesign, 'instantLogo'))
    || (version < 20 && frameDecorationFields.some(key => Object.hasOwn(frameDesign, key)))
    || (version < 21 && Object.hasOwn(frameDesign, 'instantFooterHeight'))
    || (version < 22 && Object.hasOwn(frameDesign, 'footerHeights'))
    || (version < 23 && hasV23Fields(frameDesign))
    || (version < 24 && hasV24Fields(frameDesign))
    || (version < 25 && hasFrameTextWeight(frameDesign)))) invalid();
  if (e.frameMargins !== undefined && !validFrameMargins(e.frameMargins)) invalid();
  if (e.frameOutput !== undefined && (!validFrameOutput(e.frameOutput, false)
    || (version < 28 && e.frameOutput.coverAnchor === 'photo'))) invalid();
  if (version < 27 && hasV27FrameFields(frameDesign, e.frameOutput)) invalid();
  if (version < 29 && hasV29FrameFields(frameDesign)) invalid();
  if (version < 32 && hasV32FrameFields(frameDesign)) invalid();
  if (version < 34 && hasV34FrameFields(frameDesign)) invalid();
  if (version < 36 && hasV36FrameFields(frameDesign)) invalid();
  if (version < 37 && hasV37FrameFields(frameDesign)) invalid();
  if (version < 31 && frameDesign && Object.hasOwn(frameDesign, 'captureBlockPositions')) invalid();
  if (version < 30 && frameDesign && Object.hasOwn(frameDesign, 'captureBlock')) invalid();
  range(e.frameWidth, 2, 14); text(e.caption, 40);
  if (e.captionFont !== undefined && !validCaptionFont(e.captionFont, version >= 12)) invalid();
  const captionSize = e.captionSize === undefined ? undefined : range(e.captionSize, frameStyleSizeMin, frameStyleSizeMax);
  if (version < 33 && hasV33FrameFields(e.frame, frameDesign, captionSize)) invalid();
  if (e.captionAlign !== undefined) choice(e.captionAlign, ['left', 'center', 'right']);
  if (e.filmName !== undefined) text(e.filmName, 40);
  if (e.captureFields !== undefined) {
    if (!Array.isArray(e.captureFields) || e.captureFields.length > 4 || new Set(e.captureFields).size !== e.captureFields.length) invalid();
    e.captureFields.forEach(field => choice(field, ['date', 'camera', 'lens', 'settings']));
  }
}
function validateNativeEdit(value: unknown, version: number): NativeEdit {
  const e = fields(value, [...nativeFrameKeys, ...optionalFrameKeys(version), ...(version >= 9 ? ['filmLook'] : []),
    ...(version >= 11 ? ['cubeLook'] : []), 'native'], ['frame', 'frameWidth', 'caption', 'native']);
  if (e.filmLook !== undefined && !validFilmLook(e.filmLook)) invalid();
  if (e.cubeLook !== undefined && (e.filmLook !== undefined || !validExternalLut(e.cubeLook))) invalid();
  validateFrame(e, version);
  e.native = JSON.parse(serializeNativeSettings(e.native as NativeSettings));
  if ((e.native as NativeSettings).version >= 6 && version < 8) invalid();
  if ((e.native as NativeSettings).version >= 5 && version < 7) invalid();
  return JSON.parse(JSON.stringify(e)) as NativeEdit;
}
function validateEdit(value: unknown, version: number): Edit {
  const e = fields(value, [...recipeKeys, ...frameKeys, ...optionalFrameKeys(version), ...(version >= 9 ? ['filmLook'] : [])], ['brightness', 'contrast', 'saturation', 'temperature', 'frame', 'frameWidth', 'caption']);
  if (e.filmLook !== undefined && !validFilmLook(e.filmLook)) invalid();
  for (const [key, allowed, required] of [
    ['whiteBalance', ['warmth', 'tint'], ['warmth', 'tint']],
    ['blackWhite', ['enabled', 'red', 'green', 'blue'], ['enabled', 'red', 'green', 'blue']],
    ['details', ['sharpen', 'texture', 'clarity', 'luminanceNoise', 'chromaNoise'], []],
    ['effects', ['vignette', 'grain'], []],
    ['curves', ['rgb', 'red', 'green', 'blue'], []],
    ['hsl', ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'], []],
    ['grading', ['shadows', 'midtones', 'highlights', 'balance'], []],
  ] as [string, string[], string[]][]) if (e[key] !== undefined) fields(e[key], allowed, required);
  if (e.hsl !== undefined) for (const setting of Object.values(e.hsl as Record<string, unknown>)) {
    if (setting !== undefined) fields(setting, ['hue', 'saturation', 'lightness'], ['hue', 'saturation', 'lightness']);
  }
  if (e.grading !== undefined) for (const [band, setting] of Object.entries(e.grading as Record<string, unknown>)) {
    if (band !== 'balance' && setting !== undefined) fields(setting, ['hue', 'saturation'], ['hue', 'saturation']);
  }
  const recipe = Object.fromEntries(Object.entries(e).filter(([key]) => recipeKeys.includes(key)));
  // Reuse recipe v1 validation without adding composition fields to that format.
  parseRecipe(JSON.stringify({ format: 'photoframe-recipe', version: 1, edit: recipe }));
  validateFrame(e, version);
  if (e.geometry !== undefined) {
    const g = fields(e.geometry, ['rotation', 'flipX', 'flipY', 'crop']);
    if (g.rotation !== undefined) { range(g.rotation, -360, 360); if ((g.rotation as number) % 90 !== 0) invalid(); }
    if (g.flipX !== undefined) bool(g.flipX);
    if (g.flipY !== undefined) bool(g.flipY);
    if (g.crop !== undefined) {
      const c = fields(g.crop, ['x', 'y', 'width', 'height'], ['x', 'y', 'width', 'height']);
      const x = range(c.x, 0, 1 - minimumCropSize), y = range(c.y, 0, 1 - minimumCropSize);
      if (range(c.width, minimumCropSize, 1) + x > 1 + 1e-12 || range(c.height, minimumCropSize, 1) + y > 1 + 1e-12) invalid();
    }
  }
  if (e.masks !== undefined) {
    if (!Array.isArray(e.masks) || e.masks.length > 8) invalid();
    const ids = new Set<string>();
    const limits: Record<string, [number, number]> = { x: [0, 1], y: [0, 1], radiusX: [.02, 1], radiusY: [.02, 1], angle: [-180, 180],
      feather: [.02, 1], exposure: [-3, 3], contrast: [-100, 100], saturation: [-100, 100], opacity: [0, 100] };
    const keys = ['id', 'shape', 'enabled', 'invert', ...Object.keys(limits)];
    for (const value of e.masks) {
      const m = fields(value, keys, keys), id = validateWorkspaceKey(m.id);
      if (ids.has(id)) invalid(); ids.add(id);
      choice(m.shape, ['radial', 'linear']); bool(m.enabled); bool(m.invert);
      for (const [key, [min, max]] of Object.entries(limits)) range(m[key], min, max);
    }
  }
  // Drop known optional undefined fields without normalizing any valid edit values.
  return JSON.parse(JSON.stringify(e)) as Edit;
}

/** Returns detached data only. No URLs, credits, history or unknown fields are accepted. */
export function validateWorkspaceSnapshot(value: unknown): WorkspaceSnapshot {
  const doc = fields(dataCopy(value), ['format', 'version', 'selectedId', 'photos'], ['format', 'version', 'photos']);
  const version = doc.version as WorkspaceSnapshot['version'];
  if (doc.format !== 'photoframe-workspace' || ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37].includes(version)
    || !Array.isArray(doc.photos) || doc.photos.length > workspaceLimits.photos) invalid();
  const ids = new Set<string>();
  for (const value of doc.photos) {
    const keys = ['id', 'name', 'width', 'height', 'edit', 'metadata', 'demoId', 'assetKey', 'original'];
    const p = fields(value, version !== 1 ? [...keys, 'engine'] : keys, ['id', 'name', 'width', 'height', 'edit']);
    if (version !== 1) choice(p.engine, ['canvas', 'lightcraft']);
    const native = p.engine === 'lightcraft';
    const id = validateWorkspaceKey(p.id);
    if (ids.has(id)) invalid(); ids.add(id);
    text(p.name, 255, false); dimensions(p, workspaceLimits.workingEdge, workspaceLimits.originalPixels);
    p.edit = native ? validateNativeEdit(p.edit, version) : validateEdit(p.edit, version);
    if (p.demoId !== undefined) {
      choice(p.demoId, native ? ['mountains'] : ['mountains', 'dunes']);
      if (p.assetKey !== undefined || p.original !== undefined) invalid();
    } else {
      validateWorkspaceKey(p.assetKey);
      if (native && p.original === undefined) invalid();
      if (p.original !== undefined) {
        const original = fields(p.original, ['assetKey', 'width', 'height'], ['assetKey', 'width', 'height']);
        validateWorkspaceKey(original.assetKey);
        const { width, height } = dimensions(original, native && version >= 35 ? maxPhotoPixels : workspaceLimits.originalPixels);
        if (native && (version >= 35 ? !fitsNativePhotoSize(width, height)
          : !fitsNativePhotoSize(width, height, version >= 10 ? 24_000_000 : 12_000_000, 8192))) invalid();
      }
    }
    if (native) {
      const settings = (p.edit as NativeEdit).native;
      const source = (p.original ?? p) as { width: number; height: number };
      const size = orientedSize(settings, source.width, source.height);
      if (settings.version >= 3 && settings.composition && !validNativeCrop(settings.composition, size)) invalid();
      if (settings.version >= 4) validateNativeBrushRender(settings, source.width, source.height);
      else for (const mask of settings.masks ?? []) validateNativeMaskSize(mask, size);
    }
    if (p.metadata !== undefined) {
      const meta = fields(p.metadata, ['status', 'date', 'camera', 'lens', 'settings', ...(version >= 4 ? ['details'] : []), ...(version >= 13 ? ['review'] : [])], ['status']);
      choice(meta.status, ['present', 'missing', 'unreadable']);
      if (meta.review !== undefined && (meta.review !== 'scanner' || meta.status !== 'present')) invalid();
      if (meta.details !== undefined && !validCaptureDetails(meta.details)) invalid();
      for (const key of ['date', 'camera', 'lens', 'settings']) if (meta[key] !== undefined) text(meta[key], 200, false);
    }
  }
  if (doc.photos.length === 0 ? doc.selectedId !== null : !ids.has(validateWorkspaceKey(doc.selectedId))) invalid();
  return JSON.parse(JSON.stringify(doc)) as WorkspaceSnapshot;
}

export function workspaceAssetKeys(snapshot: WorkspaceSnapshot): Set<string> {
  return new Set(snapshot.photos.flatMap(p => p.assetKey ? [p.assetKey, ...(p.original ? [p.original.assetKey] : [])] : []));
}

/** Edits only: include the file envelope's nodes/bytes without reading or hashing any asset. */
export function validateWorkspaceSaveCapacity(value: WorkspaceSnapshot) {
  const snapshot = validateWorkspaceSnapshot(value);
  const keys = [...workspaceAssetKeys(snapshot)];
  if (keys.length > workspaceLimits.assets) invalid();
  const manifest = { snapshot, assets: keys.map(key => ({ key, mime: 'image/jpeg',
    length: snapshot.version >= 35 ? maxSourceBytes : workspaceLimits.assetBytes, sha256: '0'.repeat(64) })) };
  dataCopy(manifest);
  if (new TextEncoder().encode(JSON.stringify(manifest)).length > workspaceLimits.manifestBytes) throw new WorkspaceCapacityError();
}

export function validateWorkspaceAssetDescriptor(value: unknown): WorkspaceAssetDescriptor {
  const a = fields(dataCopy(value), ['key', 'mime', 'length', 'sha256'], ['key', 'mime', 'length', 'sha256']);
  validateWorkspaceKey(a.key);
  const mime = choice(a.mime, ['image/jpeg', 'image/png', 'image/tiff']);
  range(a.length, 1, mime === 'image/tiff' ? maxLegacySourceBytes : maxSourceBytes, true);
  if (typeof a.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256)) invalid();
  return a as WorkspaceAssetDescriptor;
}

export function validateWorkspaceBlob(blob: unknown, descriptor?: WorkspaceAssetDescriptor): asserts blob is Blob {
  if (!(blob instanceof Blob) || blob.size < 1 || blob.size > (blob.type === 'image/tiff' ? maxLegacySourceBytes : maxSourceBytes)
    || !['image/jpeg', 'image/png', 'image/tiff'].includes(blob.type)) invalid();
  if (descriptor && (blob.size !== descriptor.length || blob.type !== descriptor.mime)) invalid();
}

// Scope hashes to one detached workspace read/import. Never trust a digest from
// the manifest, another open, or a Blob replacement under the same asset key.
const checkedHashes = new WeakMap<object, WeakMap<Blob, string>>();

async function inspectAsset(key: string, blob: Blob, scope: object): Promise<WorkspaceAssetDescriptor> {
  validateWorkspaceKey(key); validateWorkspaceBlob(blob);
  const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  if (blob.type !== `image/${rasterFormat(bytes)}`) invalid();
  const immutable = blob.constructor === Blob && blob.slice === Blob.prototype.slice && blob.arrayBuffer === Blob.prototype.arrayBuffer;
  let sha256 = immutable ? checkedHashes.get(scope)?.get(blob) : undefined;
  if (!sha256) {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    sha256 = Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
    if (immutable) {
      let hashes = checkedHashes.get(scope);
      if (!hashes) checkedHashes.set(scope, hashes = new WeakMap());
      hashes.set(blob, sha256);
    }
  }
  return { key, mime: blob.type as WorkspaceAssetDescriptor['mime'], length: blob.size, sha256 };
}

/** Also used for existing IDB assets when a save supplies only new keys. */
export function validateWorkspaceAssetReference(snapshot: WorkspaceSnapshot, key: string, mime: string, length: number): void {
  const references = snapshot.photos.filter(p => p.assetKey === key || p.original?.assetKey === key);
  if (!references.length || (references.some(p => p.assetKey === key) && mime !== 'image/png')) invalid();
  const limit = snapshot.version >= 35 && (mime === 'image/jpeg' || mime === 'image/png')
    && references.every(p => p.engine === 'lightcraft' && p.original?.assetKey === key && p.assetKey !== key)
    ? maxSourceBytes : maxLegacySourceBytes;
  if (!Number.isSafeInteger(length) || length < 1 || length > limit) {
    throw new Error(`작업 데이터가 지원 범위를 벗어났습니다. 이미지 자산은 ${limit / 1024 ** 2}MiB까지 저장할 수 있습니다.`);
  }
  if (mime !== 'image/jpeg' && !(snapshot.version >= 11 && mime === 'image/png')
    && references.some(p => p.engine === 'lightcraft' && p.original?.assetKey === key
    && p.original.width * p.original.height > 12_000_000)) invalid();
  if (mime === 'image/tiff' && (snapshot.version < 3
    || references.some(p => p.engine !== 'lightcraft' || p.original?.assetKey !== key))) invalid();
}

/** Checks bytes/signatures/hashes, not image decoding. Restore must verify decoded dimensions
 * (TIFF through the strict native hook) before atomically replacing state.
 * Pass original Blobs unchanged; these APIs never re-encode or fetch a photo.
 */
export async function validateWorkspaceAssets(snapshot: WorkspaceSnapshot, input: Map<string, Blob>, requireAll = true, scope: object = {}): Promise<Map<string, WorkspaceAssetDescriptor>> {
  if (!(input instanceof Map)) invalid();
  const assets = new Map(input), required = workspaceAssetKeys(snapshot);
  if (assets.size > workspaceLimits.assets || (requireAll && required.size !== assets.size)) invalid();
  let total = 0;
  for (const [key, blob] of assets) {
    if (!required.has(key)) invalid();
    validateWorkspaceBlob(blob); total += blob.size;
    if (total > workspaceLimits.totalBytes) invalid();
    validateWorkspaceAssetReference(snapshot, key, blob.type, blob.size);
  }
  const descriptors = new Map<string, WorkspaceAssetDescriptor>();
  for (const [key, blob] of assets) descriptors.set(key, await inspectAsset(key, blob, scope));
  return descriptors;
}

const magic = new TextEncoder().encode('PFSTUDIO');

/** PFSTUDIO (8 bytes), uint32 LE manifest length, UTF-8 {snapshot,assets}, then raw asset bytes. */
export async function writeWorkspaceFile(value: WorkspaceSnapshot, input: Map<string, Blob>): Promise<Blob> {
  const snapshot = validateWorkspaceSnapshot(value), assets = new Map(input);
  const descriptors = await validateWorkspaceAssets(snapshot, assets);
  const manifest = new TextEncoder().encode(JSON.stringify(dataCopy({ snapshot, assets: [...descriptors.values()] })));
  if (manifest.length > workspaceLimits.manifestBytes) throw new WorkspaceCapacityError();
  const header = new Uint8Array(12); header.set(magic); new DataView(header.buffer).setUint32(8, manifest.length, true);
  return new Blob([header, manifest, ...assets.values()], { type: 'application/octet-stream' });
}

/** Fully validates a detached document; callers keep the current workspace on any rejection. */
export async function readWorkspaceFile(file: Blob): Promise<WorkspaceDocument> {
  if (!(file instanceof Blob) || file.size < 12 || file.size > 12 + workspaceLimits.manifestBytes + workspaceLimits.totalBytes) invalid();
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (!magic.every((v, i) => header[i] === v)) invalid();
  const length = new DataView(header.buffer).getUint32(8, true);
  if (!length || length > workspaceLimits.manifestBytes || 12 + length > file.size) invalid();
  const json = new TextDecoder('utf-8', { fatal: true }).decode(await file.slice(12, 12 + length).arrayBuffer());
  const manifest = fields(dataCopy(JSON.parse(json)), ['snapshot', 'assets'], ['snapshot', 'assets']);
  const snapshot = validateWorkspaceSnapshot(manifest.snapshot);
  if (snapshot.version >= 8) validateJsonKeys(json, 'workspace');
  if (!Array.isArray(manifest.assets) || manifest.assets.length > workspaceLimits.assets) invalid();
  const descriptors = manifest.assets.map(validateWorkspaceAssetDescriptor), assets = new Map<string, Blob>();
  let offset = 12 + length, total = 0;
  for (const descriptor of descriptors) {
    if (assets.has(descriptor.key)) invalid();
    total += descriptor.length;
    if (total > workspaceLimits.totalBytes || offset + descriptor.length > file.size) invalid();
    assets.set(descriptor.key, file.slice(offset, offset + descriptor.length, descriptor.mime));
    offset += descriptor.length;
  }
  if (offset !== file.size) invalid();
  const document = { snapshot, assets };
  const actual = await validateWorkspaceAssets(snapshot, assets, true, document);
  for (const descriptor of descriptors) if (actual.get(descriptor.key)?.sha256 !== descriptor.sha256) invalid();
  return document;
}
