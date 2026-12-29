import { invoke, isTauri } from '@tauri-apps/api/core';
import { workspaceLimits } from './workspaceDocument.ts';
import { workspaceFileLimit, workspacePngLimit } from './workspacePng.ts';
import { maxFrame8Bytes, maxFrame16Bytes } from './photoLimits.ts';

export const isDesktop = () => isTauri();
export type SaveKind = 'workspace' | 'workspace-png' | 'png' | 'jpeg' | 'tiff' | 'recipe';
type SavedFile = { name: string };
export type OutputBatch = { id: string; name: string };
const chunkBytes = 4 * 1024 * 1024;
const sizeLimits: Record<SaveKind, number> = { workspace: workspaceFileLimit, 'workspace-png': workspacePngLimit,
  png: maxFrame16Bytes, jpeg: maxFrame8Bytes, tiff: maxFrame16Bytes, recipe: 100_000 };

export async function saveOutput(blob: Blob, filename: string, kind: SaveKind,
  browserDownload: (blob: Blob, filename: string) => void, progress?: (percent: number) => void): Promise<SavedFile | null> {
  if (!isDesktop()) { browserDownload(blob, filename); return { name: filename }; }
  if (!Number.isSafeInteger(blob.size) || blob.size < 1 || blob.size > sizeLimits[kind]) throw new Error('저장할 파일이 지원 크기를 벗어났습니다.');
  let target: { id: string; name: string } | null = null;
  try {
    target = await invoke<{ id: string; name: string } | null>('desktop_begin_save', { filename, kind, size: blob.size });
    if (!target) return null;
    for (let offset = 0; offset < blob.size; offset += chunkBytes) {
      const bytes = await blob.slice(offset, offset + chunkBytes).arrayBuffer();
      await invoke('desktop_write_chunk', bytes, { headers: { 'x-save-id': target.id, 'x-save-offset': String(offset) } });
      progress?.(Math.round(100 * (offset + bytes.byteLength) / blob.size));
    }
    return await invoke<SavedFile>('desktop_commit_save', { id: target.id });
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    if (target) {
      try { await invoke('desktop_abort_save', { id: target.id }); }
      catch (abortError) { throw new Error(`${failure.message} 임시 저장 파일도 정리하지 못했습니다: ${abortError instanceof Error ? abortError.message : String(abortError)}`); }
    }
    throw failure;
  }
}

export const confirmDesktopDiscard = () => invoke<boolean>('desktop_confirm_discard');

export class BatchSaveError extends Error {
  fatal: boolean;
  constructor(message: string, fatal: boolean) {
    super(message); this.name = 'BatchSaveError'; this.fatal = fatal;
  }
}

function batchError(error: unknown): BatchSaveError {
  if (error instanceof BatchSaveError) return error;
  if (typeof error === 'object' && error !== null && 'message' in error && 'fatal' in error
    && typeof error.message === 'string' && typeof error.fatal === 'boolean') {
    return new BatchSaveError(error.message, error.fatal);
  }
  return new BatchSaveError(error instanceof Error ? error.message : String(error), true);
}

function requireBatchDesktop() {
  if (!isDesktop()) throw new BatchSaveError('일괄 출력은 Windows 앱에서만 사용할 수 있습니다.', true);
}

export async function beginOutputBatch(count: number): Promise<OutputBatch | null> {
  requireBatchDesktop();
  if (!Number.isInteger(count) || count < 1 || count > workspaceLimits.photos)
    throw new BatchSaveError(`한 번에 1~${workspaceLimits.photos}개만 출력할 수 있습니다.`, true);
  try { return await invoke<OutputBatch | null>('desktop_begin_batch', { count }); }
  catch (error) { throw batchError(error); }
}

export async function saveBatchOutput(batch: OutputBatch, blob: Blob, filename: string,
  kind: 'png' | 'jpeg' | 'tiff', signal: AbortSignal): Promise<SavedFile> {
  requireBatchDesktop();
  const checkAbort = () => { if (signal.aborted) throw new DOMException('일괄 출력을 취소했습니다.', 'AbortError'); };
  let target: { id: string; name: string } | undefined;
  try {
    checkAbort();
    if (!['png', 'jpeg', 'tiff'].includes(kind) || !blob.size || blob.size > sizeLimits[kind]) {
      throw new BatchSaveError('출력 형식 또는 파일 크기가 올바르지 않습니다.', false);
    }
    target = await invoke<{ id: string; name: string }>('desktop_begin_batch_item', { batchId: batch.id, filename, kind, size: blob.size });
    checkAbort();
    for (let offset = 0; offset < blob.size; offset += chunkBytes) {
      checkAbort();
      const bytes = await blob.slice(offset, offset + chunkBytes).arrayBuffer();
      checkAbort();
      await invoke('desktop_write_chunk', bytes, { headers: { 'x-save-id': target.id, 'x-save-offset': String(offset) } });
      checkAbort();
    }
    checkAbort();
    // Once commit is sent, its actual result wins over a concurrent cancellation.
    return await invoke<SavedFile>('desktop_batch_commit_save', { batchId: batch.id, id: target.id });
  } catch (error) {
    const failure = error instanceof DOMException && error.name === 'AbortError' ? error : batchError(error);
    if (target) {
      try { await invoke('desktop_abort_save', { id: target.id }); }
      catch (cleanup) { throw new BatchSaveError(`${failure.message} 임시 저장 파일도 정리하지 못했습니다: ${batchError(cleanup).message}`, true); }
    }
    throw failure;
  }
}

export async function endOutputBatch(batch: OutputBatch): Promise<boolean> {
  requireBatchDesktop();
  try { return await invoke<boolean>('desktop_end_batch', { id: batch.id }); }
  catch (error) { throw batchError(error); }
}

export async function openOutputFolder(batch: OutputBatch): Promise<void> {
  requireBatchDesktop();
  try { await invoke('desktop_open_output_folder', { id: batch.id }); }
  catch (error) { throw batchError(error); }
}

export function listenForDesktopClose(onClose: (destroy: () => Promise<void>) => Promise<void>, onError: (error: unknown) => void) {
  let active = true;
  let unlisten: (() => void) | undefined;
  void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
    if (!active) return;
    const window = getCurrentWindow();
    unlisten = await window.onCloseRequested(event => {
      event.preventDefault();
      if (active) return onClose(async () => { if (active) await window.destroy(); });
    });
    if (!active) unlisten();
  }).catch(error => { if (active) onError(error); });
  return () => { active = false; unlisten?.(); };
}


export const drainNativeProcessing = () => nativeCloseCommand('desktop_native_drain');
export const resumeNativeProcessing = () => nativeCloseCommand('desktop_native_resume');
async function nativeCloseCommand(command: string): Promise<void> {
  try { await invoke(command); }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      throw new Error(error.message);
    }
    throw error instanceof Error ? error : new Error(String(error));
  }
}
