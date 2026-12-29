import { frameGeometry, initialEdit, paintBasicDecorations, readyBasicDecorationFonts } from './editor.ts';
import type { FrameSettings } from './editor.ts';
import type { CaptureMetadata } from './captureMetadata.ts';
import { composeDesignedDecorations, planDesignedFrame } from './frame-ui/renderer.ts';
import { frameBackgroundColor, isDesignedFrame, usesFramePlan, validFrameDesign, validFrameMargins } from './frame-ui/settings.ts';
import { checkFrame16Photo, checkFrame16Size, frame16BandComposer, frame16Layout } from './frame16.ts';
import type { Frame16Photo } from './frame16.ts';
import { encodeFrame16, encodeFrame16Bands } from './frame16Encoding.ts';
import type { Frame16MetadataOptions } from './frame16Metadata.ts';
import { decodeFrame16PhotoPng } from './frame16Png.ts';
import { frame16MemoryPlan, frame16Limits, observeFrame16, waitFrame16, yieldFrame16 } from './frame16Resources.ts';
import type { Frame16BufferObserver } from './frame16Resources.ts';
import type { Frame16Job } from './frame16Worker';
import { checkFrameOutputExport } from './frame-ui/output.ts';
import { applyFilmLook } from './filmLook.ts';
import { validCaptionFont, frameStyleSizeMin, frameStyleSizeMax } from './frameText.ts';
import { framePhotoEffects } from './frame-ui/photoEffects.ts';
import type { FilmLook } from './filmLook.ts';
import { maxFrame16Bytes, maxFrameEdge, maxFramePixels } from './photoLimits.ts';

export type Frame16ExportOptions = {
  format: 'frame-png16' | 'frame-tiff16';
  maxEdge?: number;
  metadataPolicy?: 'omit' | 'original-capture';
};

async function prepareFrame16(photo: { width: number; height: number }, frame: FrameSettings, metadata: CaptureMetadata | undefined,
  options: Frame16ExportOptions, signal?: AbortSignal) {
  signal?.throwIfAborted(); checkFrame16Size(photo.width, photo.height, true);
  options = structuredClone(options);
  if (!['frame-png16', 'frame-tiff16'].includes(options.format)
    || (options.maxEdge !== undefined && (!Number.isInteger(options.maxEdge) || options.maxEdge < 1 || options.maxEdge > maxFrameEdge))
    || (options.metadataPolicy !== undefined && !['omit', 'original-capture'].includes(options.metadataPolicy)))
    throw new Error('16비트 프레임 출력 옵션이 올바르지 않습니다.');
  const edit = structuredClone(frame), capture = metadata ? structuredClone(metadata) : undefined;
  if (typeof edit.caption !== 'string' || edit.caption.length > 40 || /\p{Cc}/u.test(edit.caption)
    || (edit.filmName !== undefined && (typeof edit.filmName !== 'string' || edit.filmName.length > 40 || /\p{Cc}/u.test(edit.filmName)))
    || (edit.captionFont !== undefined && !validCaptionFont(edit.captionFont))
    || (edit.captionSize !== undefined && (!Number.isFinite(edit.captionSize) || edit.captionSize < frameStyleSizeMin || edit.captionSize > frameStyleSizeMax))
    || (edit.captionAlign !== undefined && !['left', 'center', 'right'].includes(edit.captionAlign)))
    throw new Error('프레임 문구·글꼴·크기가 올바르지 않습니다. 직접 문구는 40자까지 입력해 주세요.');
  if (!['none', 'white', 'instant'].includes(edit.frame) && !isDesignedFrame(edit.frame)) throw new Error('프레임 종류가 올바르지 않습니다.');
  if (!Number.isFinite(edit.frameWidth) || edit.frameWidth < 0 || edit.frameWidth > 100
    || (edit.frameMargins !== undefined && !validFrameMargins(edit.frameMargins))
    || (edit.frameDesign !== undefined && !validFrameDesign(edit.frameDesign))) throw new Error('프레임 설정이 올바르지 않습니다.');
  const edge = options.maxEdge ?? Infinity;
  checkFrameOutputExport(edit.frameOutput, options.maxEdge, maxFramePixels);
  const designed = usesFramePlan(edit);
  const plan = designed ? await planDesignedFrame(photo.width, photo.height, edit, capture, edge, signal) : undefined;
  const geometry = plan?.geometry ?? frameGeometry(photo.width, photo.height, { ...initialEdit, ...edit }, edge, capture);
  const layout = frame16Layout(plan?.geometry ?? { width: geometry.width, height: geometry.height, card: geometry.card,
    drawRect: { x: geometry.x, y: geometry.y, width: geometry.imageWidth, height: geometry.imageHeight },
    photoWindow: { x: geometry.x, y: geometry.y, width: geometry.imageWidth, height: geometry.imageHeight } });
  const coverDecorations = edit.frame === 'magazine';
  signal?.throwIfAborted();
  const budget = frame16MemoryPlan(photo.width, photo.height, layout.width, layout.height, 0);
  const background = plan?.solver?.background ?? frameBackgroundColor(edit);
  const metadataOptions: Frame16MetadataOptions = { policy: options.metadataPolicy ?? 'omit', original: capture };
  const effects = framePhotoEffects(edit, geometry);
  const basicEdit = { ...initialEdit, ...edit };
  if (!plan && edit.frame !== 'none') {
    if (document.fonts) await waitFrame16(document.fonts.ready, signal);
    await readyBasicDecorationFonts(basicEdit, photo.width, photo.height, capture, signal);
  }

  // Repaint only when moving to the next Canvas tile. The worker reads smaller bands from it.
  const tileRows = Math.floor(frame16Limits.decorationCanvasPixels / (layout.width * budget.bandRows)) * budget.bandRows;
  const closed = new AbortController();
  const paintSignal = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal;
  let canvas: HTMLCanvasElement | undefined;
  let tileTop = -1;
  let context: CanvasRenderingContext2D | undefined;
  const warnings = new Set<string>();
  const clearTile = () => {
    if (canvas) canvas.width = canvas.height = 0;
    canvas = context = undefined;
  };
  const readDecoration = plan || edit.frame !== 'none' ? async (y: number, rows: number) => {
    paintSignal.throwIfAborted();
    if (!Number.isInteger(y) || y < 0 || y >= layout.height || y % budget.bandRows !== 0
      || rows !== Math.min(budget.bandRows, layout.height - y)) throw new Error('장식 띠 위치가 올바르지 않습니다.');
    const top = Math.floor(y / tileRows) * tileRows;
    if (tileTop !== top || !context) {
      clearTile();
      const height = Math.min(tileRows, layout.height - top);
      try {
        if (plan) {
          const layer = await composeDesignedDecorations(photo.width, photo.height, edit, capture, edge, plan, paintSignal, { top, height });
          canvas = layer.canvas;
          for (const warning of layer.warnings) warnings.add(warning);
        } else {
          canvas = document.createElement('canvas');
          canvas.width = layout.width;
          canvas.height = height;
          const basic = canvas.getContext('2d', { willReadFrequently: true });
          if (!basic) throw new Error('프레임 문구를 그릴 수 없습니다.');
          basic.translate(0, -top);
          await paintBasicDecorations(basic, geometry, photo.width, photo.height, basicEdit, capture, undefined, paintSignal);
        }
        paintSignal.throwIfAborted();
        const painted = canvas.getContext('2d', { willReadFrequently: true });
        const attributes = painted?.getContextAttributes?.();
        if (!painted || attributes?.colorSpace !== 'srgb' || !('colorType' in attributes) || attributes.colorType !== 'unorm8')
          throw new Error('프레임 장식의 sRGB RGBA8 Canvas를 확인할 수 없습니다.');
        if (!coverDecorations) {
          const window = layout.photoWindow;
          painted.resetTransform();
          painted.clearRect(window.x, window.y - top, window.width, window.height);
        }
        tileTop = top;
        context = painted;
      } catch (error) {
        clearTile();
        throw error;
      }
    }
    return context.getImageData(0, y - top, layout.width, rows).data;
  } : undefined;
  const dispose = () => { closed.abort(); clearTile(); };
  return { readDecoration, dispose, paintSignal, layout, budget, background, warnings, metadataOptions, format: options.format, coverDecorations, effects };
}

/** Compatibility reference with the same geometry and decoration code as the product worker. */
export async function renderFrame16(photo: Frame16Photo, frame: FrameSettings, metadata: CaptureMetadata | undefined,
  options: Frame16ExportOptions, signal?: AbortSignal) {
  signal?.throwIfAborted();
  checkFrame16Photo(photo);
  const { readDecoration, dispose, layout, background, warnings, budget, metadataOptions, format, coverDecorations, effects } =
    await prepareFrame16(photo, frame, metadata, options, signal);
  try {
    const { width, height } = layout;
    const compose = frame16BandComposer(photo, layout, background, coverDecorations, effects);
    const blob = await encodeFrame16Bands(width, height, async (y, rows) => {
      await yieldFrame16(signal);
      return compose(y, rows, await readDecoration?.(y, rows));
    }, format, metadataOptions, signal);
    return { blob, width, height, layout, warnings: [...warnings], budget,
      photoPrecision: 'u16' as const, decorationPrecision: 'u8-alpha' as const };
  } finally { dispose(); }
}

/** The producer must be the existing photo-only `encoded` PNG16 path, with no Canvas decode.
 * An owner supplies cancellation for its renderer; this API never selects a runtime automatically.
 */
export async function renderEncodedFrame16(
  encodePhoto: () => Promise<{ width: number; height: number; buffer: ArrayBuffer }>,
  frame: FrameSettings, metadata: CaptureMetadata | undefined, options: Frame16ExportOptions, signal?: AbortSignal,
  observe?: Frame16BufferObserver, look?: FilmLook,
) {
  signal?.throwIfAborted();
  // Snapshot before engine/font awaits so labels and export policy belong to the same request.
  const snapshot = structuredClone({ frame, metadata, options, look });
  return withEncodedPhoto(encodePhoto, async photo => {
    if (snapshot.look?.strength) await applyFilmLook(photo.samples, 3, snapshot.look, () => signal?.throwIfAborted());
    return renderFrame16(photo, snapshot.frame, snapshot.metadata, snapshot.options, signal);
  }, signal, observe);
}

/** Product path. The engine applied the LUT to RGB16 before handing off ownership. */
export async function renderRawFrame16(
  produce: (port: MessagePort) => Promise<unknown>,
  source: { width: number; height: number }, frame: FrameSettings, metadata: CaptureMetadata | undefined,
  options: Frame16ExportOptions, signal?: AbortSignal,
  observe?: Frame16BufferObserver,
) {
  signal?.throwIfAborted();
  const { readDecoration, dispose, paintSignal, layout, background, metadataOptions, format, coverDecorations, effects } =
    await prepareFrame16(source, frame, metadata, options, signal);
  const channel = new MessageChannel();
  const decoration = readDecoration && new MessageChannel();
  let worker: Worker | undefined;
  try {
    signal?.throwIfAborted();
    const target = new Worker(new URL('./frame16Worker.ts', import.meta.url), { type: 'module' });
    worker = target;
    const result = new Promise<{ blob: Blob; width: number; height: number }>((resolve, reject) => {
      target.onmessage = ({ data }) => {
        if (data?.error || !(data?.blob instanceof Blob) || !data.blob.size || data.blob.size > maxFrame16Bytes
          || data.width !== layout.width || data.height !== layout.height)
          reject(new Error(data?.error || '16비트 프레임 Worker 결과가 올바르지 않습니다.'));
        else resolve(data);
      };
      target.onerror = () => reject(new Error('16비트 프레임 Worker가 중단됐습니다.'));
      target.onmessageerror = () => reject(new Error('16비트 프레임 Worker 결과를 읽지 못했습니다.'));
      if (decoration && readDecoration) {
        const port = decoration.port1;
        port.onmessageerror = () => reject(new Error('16비트 프레임 장식 요청을 읽지 못했습니다.'));
        port.onmessage = async ({ data }) => {
          try {
            const band = await readDecoration(data.y, data.rows);
            port.postMessage(band, [band.buffer as ArrayBuffer]);
          } catch (error) { reject(error); }
        };
      }
    });
    const composed = waitFrame16(result, paintSignal);
    void composed.catch(() => {});
    const job: Frame16Job = { port: channel.port2, source, layout, decoration: decoration?.port2,
      background, format, metadata: metadataOptions, coverDecorations, effects };
    target.postMessage(job, [channel.port2, ...(decoration ? [decoration.port2] : [])]);
    if (observe) observeFrame16(observe, 'producer', 'start', 0);
    const raw = Promise.resolve().then(() => produce(channel.port1)).finally(() => {
      if (observe) observeFrame16(observe, 'producer', 'end', 0);
    });
    // An aborted UI must still wait for native cancellation and child-process reaping.
    await raw;
    return await composed;
  } finally {
    dispose();
    decoration?.port1.close(); decoration?.port2.close();
    channel.port1.close(); channel.port2.close(); worker?.terminate();
  }
}

export async function renderEncodedPhoto16(
  encodePhoto: () => Promise<{ width: number; height: number; buffer: ArrayBuffer }>,
  format: 'png16' | 'tiff16', look: FilmLook, signal: AbortSignal,
) {
  const snapshot = { ...look };
  return withEncodedPhoto(encodePhoto, async photo => {
    await applyFilmLook(photo.samples, 3, snapshot, () => signal.throwIfAborted());
    const blob = await encodeFrame16(photo, format === 'png16' ? 'frame-png16' : 'frame-tiff16', undefined, signal);
    return { blob, width: photo.width, height: photo.height, kind: format === 'png16' ? 'png' as const : 'tiff' as const };
  }, signal);
}

async function withEncodedPhoto<T>(
  encodePhoto: () => Promise<{ width: number; height: number; buffer: ArrayBuffer }>,
  finish: (photo: Frame16Photo) => Promise<T>, signal?: AbortSignal, observe?: Frame16BufferObserver,
) {
  signal?.throwIfAborted();
  let encoded: Awaited<ReturnType<typeof encodePhoto>> | undefined;
  let photo: Frame16Photo | undefined;
  try {
    if (observe) observeFrame16(observe, 'producer', 'start', 0);
    try { encoded = await encodePhoto(); }
    finally { if (observe) observeFrame16(observe, 'producer', 'end', 0); }
    const bytes = encoded.buffer.byteLength;
    if (observe) observeFrame16(observe, 'encoded', 'acquire', bytes);
    try {
      signal?.throwIfAborted();
      if (bytes > frame16Limits.legacyPngBytes) throw new Error('16비트 프레임 중간 파일은 80MiB 이내여야 합니다.');
      photo = await decodeFrame16PhotoPng(new Uint8Array(encoded.buffer), signal, observe);
      if (photo.width !== encoded.width || photo.height !== encoded.height) throw new Error('정밀 사진의 보고 크기와 PNG 크기가 다릅니다.');
    } finally {
      encoded = undefined;
      if (observe) observeFrame16(observe, 'encoded', 'release', bytes);
    }
    return await finish(photo);
  } finally {
    // This decoded buffer is owned by this request, never by the original or a caller's U16 input.
    if (photo) {
      const bytes = photo.samples.byteLength;
      photo.samples = new Uint16Array(0);
      if (observe) observeFrame16(observe, 'decoded-samples', 'release', bytes);
    }
  }
}
