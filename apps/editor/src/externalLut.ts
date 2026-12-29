import { invoke, isTauri } from '@tauri-apps/api/core';
import { bundledFilmFor } from './filmCatalog.ts';
import type { WorkspaceSnapshot } from './workspaceDocument.ts';
import type { Photo } from './editor';

export type ExternalLutReference = { name: string; sha256: string; strength: number };

export const workspaceLutLimits = { fileBytes: 32 * 1024 * 1024, totalBytes: 384 * 1024 * 1024 } as const;
const linkedFiles = new Map<string, File>();

export function workspaceExternalLutReferences(photos: readonly (WorkspaceSnapshot['photos'][number] | Photo)[]) {
  const refs = new Map<string, ExternalLutReference>();
  for (const { edit } of photos) {
    const ref = 'cubeLook' in edit ? edit.cubeLook : undefined;
    if (ref && !bundledFilmFor(ref)) refs.set(ref.sha256, ref);
  }
  return refs;
}

export function validExternalLut(value: unknown): value is ExternalLutReference {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const ref = value as Partial<ExternalLutReference>;
  return Object.keys(value).length === 3 && typeof ref.name === 'string' && ref.name.length <= 255
    && /\.cube$/i.test(ref.name) && !/[\p{Cc}\p{Cf}/\\]/u.test(ref.name)
    && typeof ref.sha256 === 'string' && /^[a-f0-9]{64}$/.test(ref.sha256)
    && typeof ref.strength === 'number' && Number.isInteger(ref.strength) && ref.strength >= 0 && ref.strength <= 100;
}

// The caller has already verified the file against its reference.
export function registerPortableLuts(entries: readonly { sha256: string; file: File }[]) {
  for (const { sha256, file } of entries) linkedFiles.set(sha256, file);
}

export function replaceWorkspaceLuts(luts: ReadonlyMap<string, File>) {
  linkedFiles.clear();
  for (const [sha256, file] of luts) linkedFiles.set(sha256, file);
}

export function retainWorkspaceLuts(photos: readonly Photo[], removed?: Photo) {
  if (!linkedFiles.size) return;
  const used = new Set<string>();
  for (const photo of removed ? [...photos, removed] : photos) {
    if (photo.engine !== 'lightcraft') continue;
    for (const { cubeLook: ref } of [photo.edit, ...(photo.history?.past ?? []), ...(photo.history?.future ?? [])]) {
      if (ref && linkedFiles.has(ref.sha256) && !bundledFilmFor(ref)) used.add(ref.sha256);
    }
  }
  for (const sha256 of linkedFiles.keys()) {
    if (!used.has(sha256)) linkedFiles.delete(sha256);
  }
}

export function linkedExternalLut(ref: ExternalLutReference) { return linkedFiles.get(ref.sha256); }
export function availableExternalLut(ref: ExternalLutReference) { return !!linkedExternalLut(ref) || !!bundledFilmFor(ref); }

export function captureWorkspaceLuts(photos: readonly Photo[]): Map<string, File> {
  const luts = new Map<string, File>();
  for (const sha256 of workspaceExternalLutReferences(photos).keys()) {
    const file = linkedFiles.get(sha256);
    if (file) luts.set(sha256, file);
  }
  return luts;
}

export function requireExternalLut(ref: ExternalLutReference): File {
  const file = linkedExternalLut(ref);
  if (!file) throw new Error(`${ref.name} LUT를 다시 연결해 주세요. 저장된 SHA-256과 같은 파일이 필요합니다.`);
  return file;
}

export async function validatePortableLuts(entries: readonly { sha256: string; file: File }[]) {
  let total = 0;
  const seen = new Set<string>();
  for (const { sha256, file } of entries) {
    if (!validExternalLut({ name: file.name, sha256, strength: 100 }) || seen.has(sha256)
      || !file.size || file.size > workspaceLutLimits.fileBytes) throw new Error('작업 PNG의 외부 LUT 정보가 올바르지 않습니다.');
    seen.add(sha256);
    total += file.size;
    if (total > workspaceLutLimits.totalBytes) throw new Error('작업 PNG의 외부 LUT는 합계 384MiB까지입니다.');
  }
  for (const { sha256, file } of entries) {
    if (await validateCube(file) !== sha256) throw new Error('작업 PNG의 LUT 해시가 일치하지 않습니다.');
  }
}

/** Validate in the platform Rust engine before the UI publishes the immutable File. */
export async function validateExternalLutFile(file: File, previous?: ExternalLutReference): Promise<ExternalLutReference> {
  if (!file.size || file.size > workspaceLutLimits.fileBytes || !validExternalLut({ name: file.name, sha256: '0'.repeat(64), strength: 100 })) {
    throw new Error('비어 있지 않은 32MiB 이하의 .cube 파일을 선택해 주세요.');
  }
  const sha256 = await validateCube(file);
  if (previous && previous.sha256 !== sha256) throw new Error('저장된 SHA-256과 다른 LUT입니다. 같은 파일을 선택해 주세요.');
  const reference = previous ?? { name: file.name, sha256, strength: 100 };
  if (!validExternalLut(reference)) throw new Error('LUT 식별값을 읽지 못했습니다.');
  return reference;
}

async function validateCube(file: File): Promise<string> {
  if (isTauri()) return invoke('desktop_validate_cube', await file.arrayBuffer());
  const worker = new Worker(new URL('./lightcraftLabWorker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<string>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('LUT 검사 시간이 초과됐습니다.')), 60_000);
      const fail = (error: Error) => { clearTimeout(deadline); reject(error); };
      worker.onmessage = ({ data }) => {
        clearTimeout(deadline);
        if (data.error) reject(new Error(data.error)); else resolve(data.sha256);
      };
      worker.onerror = () => fail(new Error('LUT를 검사하지 못했습니다.'));
      worker.onmessageerror = () => fail(new Error('LUT 검사 결과를 읽지 못했습니다.'));
      try { worker.postMessage({ kind: 'validate-cube', cubeFile: file }); }
      catch (error) { clearTimeout(deadline); reject(error); }
    });
  } finally { worker.terminate(); }
}

