import { tagSrgbCanvasPng } from './pngColor.ts';
import { verifyFrameJpeg } from './frameJpeg.ts';
import { checkFinishedFrameSize, paintFrameCard } from './frame-ui/output.ts';
import type { FrameCard } from './frame-ui/output.ts';
import { paintBackdrop, paintPalette, paintPhotoBorder, resolvePhotoEffects } from './frame-ui/photoEffects.ts';
import type { PhotoEffects } from './frame-ui/photoEffects';
import { maxPhotoEdge, maxPhotoPixels } from './photoLimits.ts';

type Rect = { x: number; y: number; width: number; height: number };
export type Frame8DecorationBand = { top: number; height: number; left?: number; width?: number };
export type Frame8Job = {
  port: MessagePort;
  width: number;
  height: number;
  photoWindow: Rect;
  drawRect: Rect;
  background: string;
  card?: FrameCard;
  effects?: PhotoEffects;
  coverDecorations?: boolean;
  decoration?: ImageBitmap;
  decorationTop?: number;
  decorationLeft?: number;
  quality?: number;
  highQuality: boolean;
  legacyPng?: { band?: Frame8DecorationBand & { port: MessagePort } };
  traceMemory?: boolean;
};

function canCopyOpaquePhoto(buffer: ArrayBuffer, source: { width: number; height: number }, draw: Rect, clip: Rect) {
  if (source.width !== draw.width || source.height !== draw.height ||
    ![draw.x, draw.y, clip.x, clip.y, clip.width, clip.height].every(Number.isInteger) ||
    clip.x > draw.x || clip.y > draw.y || clip.x + clip.width < draw.x + draw.width || clip.y + clip.height < draw.y + draw.height)
    return false;
  // putImageData bypasses both antialiased clipping and source-over blending.
  const bytes = new Uint8ClampedArray(buffer);
  for (let alpha = 3; alpha < bytes.length; alpha += 4) if (bytes[alpha] !== 255) return false;
  return true;
}

function putOwnedPhoto(context: OffscreenCanvasRenderingContext2D, buffer: ArrayBuffer & { transfer?: (length: number) => ArrayBuffer },
  { width, height }: { width: number; height: number }, x: number, y: number) {
  context.putImageData(new ImageData(new Uint8ClampedArray(buffer), width, height), x, y);
  // Canvas has copied the transferred pixels. Detach before encoding can hold its own bitmap.
  buffer.transfer?.(0);
}

async function replaceDecorationBand(context: OffscreenCanvasRenderingContext2D, band: Frame8DecorationBand & { port: MessagePort }) {
  const { top, height, port, left = 0, width = context.canvas.width } = band;
  const pixels = context.getImageData(left, top, width, height);
  const buffer = pixels.data.buffer;
  const bitmap = await new Promise<ImageBitmap>((resolve, reject) => {
    port.onmessage = ({ data }) => resolve(data);
    port.onmessageerror = () => reject(new Error('프레임 장식을 읽지 못했습니다.'));
    port.postMessage(buffer, [buffer]);
  });
  try { context.drawImage(bitmap, left, top); }
  finally { bitmap.close(); port.close(); }
}

self.onmessage = ({ data: job }: MessageEvent<Frame8Job>) => {
  job.port.onmessage = async ({ data }) => {
    job.port.close();
    let raw: OffscreenCanvas | undefined, canvas: OffscreenCanvas | undefined;
    const memoryStages: { phase: string; epochMs: number; bufferBytes?: number }[] | undefined = job.traceMemory ? [] : undefined;
    const trace = (phase: string, bufferBytes?: number) => {
      memoryStages?.push({ phase, epochMs: performance.timeOrigin + performance.now(), bufferBytes });
    };
    try {
      const { width, height, decoration, decorationTop = 0, decorationLeft = 0, quality, background, photoWindow, drawRect, legacyPng } = job;
      checkFinishedFrameSize(width, height);
      const source = { width: data.width, height: data.height };
      if (![source.width, source.height].every(edge => Number.isInteger(edge) && edge > 0 && edge <= maxPhotoEdge)
        || source.width * source.height > maxPhotoPixels || !(data.buffer instanceof ArrayBuffer)
        || data.buffer.byteLength !== source.width * source.height * 4)
        throw new Error('프레임의 보정 사진 버퍼 크기가 올바르지 않습니다.');
      trace('compose-start', data.buffer.byteLength);
      const effects = job.effects && resolvePhotoEffects(job.effects, { ...source, samples: new Uint8ClampedArray(data.buffer) }, drawRect, photoWindow);
      if (legacyPng || !canCopyOpaquePhoto(data.buffer, source, drawRect, photoWindow)) {
        raw = new OffscreenCanvas(source.width, source.height);
        const input = raw.getContext('2d', { willReadFrequently: true });
        if (!input) throw new Error('프레임 Worker가 사진 Canvas를 열지 못했습니다.');
        putOwnedPhoto(input, data.buffer, source, 0, 0);
        trace('source-buffer-release', data.buffer.byteLength);
        data.buffer = undefined;
      }
      canvas = new OffscreenCanvas(width, height);
      // The legacy designed Canvas uses default raster settings. The basic Canvas opts into CPU raster.
      const context = canvas.getContext('2d', { willReadFrequently: !(legacyPng && job.highQuality), colorSpace: 'srgb' });
      if (!context)
        throw new Error('프레임 Worker의 sRGB Canvas를 확인하지 못했습니다.');
      if ('getContextAttributes' in context && typeof context.getContextAttributes === 'function') {
        const attributes = context.getContextAttributes();
        if (attributes?.colorSpace !== 'srgb' || ('colorType' in attributes && attributes.colorType !== 'unorm8'))
          throw new Error('프레임 출력은 8비트 sRGB Canvas만 지원합니다.');
      }
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
      paintBackdrop(context, effects?.backdrop);
      paintPhotoBorder(context, effects?.photoBorder);
      if (job.highQuality) context.imageSmoothingQuality = 'high';
      if (!raw) {
        putOwnedPhoto(context, data.buffer, source, drawRect.x, drawRect.y);
        trace('source-buffer-release', data.buffer.byteLength);
        data.buffer = undefined;
      } else if (legacyPng && !job.highQuality) {
        context.drawImage(raw, 0, 0, source.width, source.height, drawRect.x, drawRect.y, drawRect.width, drawRect.height);
      } else {
        context.save();
        context.beginPath();
        context.rect(photoWindow.x, photoWindow.y, photoWindow.width, photoWindow.height);
        context.clip();
        context.drawImage(raw, drawRect.x, drawRect.y, drawRect.width, drawRect.height);
        context.restore();
      }
      if (raw) { raw.width = raw.height = 0; raw = undefined; }
      if (job.coverDecorations) paintFrameCard(context, job.card);
      if (decoration) context.drawImage(decoration, decorationLeft, decorationTop);
      decoration?.close();
      if (legacyPng?.band) await replaceDecorationBand(context, legacyPng.band);
      paintPalette(context, effects?.swatches);
      if (!job.coverDecorations) paintFrameCard(context, job.card);
      trace('encode-start');
      const encoded = await canvas.convertToBlob(quality === undefined ? { type: 'image/png' } : { type: 'image/jpeg', quality: quality / 100 });
      trace('encode-end', encoded.size);
      canvas.width = canvas.height = 0;
      const blob = quality === undefined ? await tagSrgbCanvasPng(encoded, undefined, { width, height })
        : await verifyFrameJpeg(encoded, width, height, new AbortController().signal);
      trace('frame-output-ready', blob.size);
      self.postMessage({ blob, width, height, memoryStages });
    } catch (error) {
      self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (raw) raw.width = raw.height = 0;
      if (canvas) canvas.width = canvas.height = 0;
      job.decoration?.close();
      job.legacyPng?.band?.port.close();
    }
  };
};
