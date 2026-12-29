import { maxFrameEdge, maxFramePixels, maxPhotoEdge, maxPhotoPixels } from './photoLimits.ts';

export function checkFrame16Size(width: number, height: number, photo = false) {
  const edge = photo ? maxPhotoEdge : maxFrameEdge;
  const pixels = photo ? maxPhotoPixels : maxFramePixels;
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= edge) || width * height > pixels)
    throw new RangeError(`16비트 ${photo ? '사진' : '프레임'}은 ${pixels / 10_000}만 화소·긴 변 ${edge}px 이내여야 합니다.`);
}

export const frame16Limits = {
  legacyPngBytes: 80 * 1024 * 1024,
  managedBytes: 480 * 1024 * 1024,
  bandPixels: 65536,
  decorationCanvasPixels: 2 * 1024 * 1024,
} as const;

export function checkFrame16LegacyPngSize(width: number, height: number) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 8192) || width * height > 12_000_000)
    throw new RangeError('16비트 프레임 중간 PNG는 1,200만 화소·긴 변 8192px 이내여야 합니다.');
}

export function frame16BandRows(width: number) {
  return Math.floor(frame16Limits.bandPixels / width);
}

/** Synchronous, per-call diagnostics for logical ownership. No storage or GC events. */
export type Frame16BufferObserver = (
  ...event: ['producer', 'start' | 'end', 0] |
    ['encoded' | 'inflate-icc' | 'inflate-raw' | 'decoded-samples', 'acquire' | 'release' | 'transfer', number]
) => undefined;

export function observeFrame16(observer: Frame16BufferObserver, ...event: Parameters<Frame16BufferObserver>) {
  try { observer(...event); } catch { /* Diagnostics must not replace an output or its error. */ }
}

/** Mutable working buffers. Completed Blob parts have their own file-size limit. */
export function frame16MemoryPlan(photoWidth: number, photoHeight: number, width: number, height: number, encodedBytes = 0) {
  checkFrame16Size(photoWidth, photoHeight, true);
  checkFrame16Size(width, height);
  if (!Number.isSafeInteger(encodedBytes) || encodedBytes < 0 || encodedBytes > frame16Limits.legacyPngBytes)
    throw new Error('16비트 프레임 중간 파일은 80MiB 이내여야 합니다.');
  if (encodedBytes > 0) checkFrame16LegacyPngSize(photoWidth, photoHeight);
  const photo = photoWidth * photoHeight * 6, output = width * height * 6;
  const bandRows = frame16BandRows(width);
  const bandPixels = width * Math.min(height, bandRows);
  const decoration = bandPixels * 4;
  const decorationCanvas = Math.min(width * height, frame16Limits.decorationCanvasPixels) * 4;
  const overhead = 16 * 1024 * 1024;
  const stages = {
    decode: encodedBytes > 0 ? 2 * encodedBytes + 2 * photo + photoHeight + overhead : 0,
    compose: photo + decorationCanvas + 2 * decoration + bandPixels * 6 + overhead,
    encode: photo + decorationCanvas + 2 * decoration + bandPixels * 12 + 2 * bandRows + overhead,
  };
  const peak = Math.max(...Object.values(stages));
  if (peak > frame16Limits.managedBytes) throw new Error('16비트 프레임의 임시 버퍼 예산을 넘습니다. 출력 크기를 줄여 주세요.');
  return { photoBytes: photo, outputBytes: output, decorationBytes: decoration, stages, peak, bandRows };
}

export function waitFrame16<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    // Always observe late rejection, including a promise already started before abort.
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

export async function yieldFrame16(signal?: AbortSignal) {
  signal?.throwIfAborted();
  await waitFrame16(new Promise<void>(resolve => setTimeout(resolve, 0)), signal);
  signal?.throwIfAborted();
}
