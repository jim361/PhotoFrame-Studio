import { canvasBlob, canvasPrintSourceSize, loadImage, renderPhoto } from './editor';
import type { Photo } from './editor';
import { CompactPreviewUnavailable, NativePhotoRenderer } from './nativePhoto';
import { PixelClient } from './pixelClient';
import { detailSize } from './pixelViewport';
import { checkExportCancelled, exportCancelled, isFrameExport, isFrame16Export, usesLookForPhotoJpeg, validateExportSettings } from './exportQueue';
import type { ExportSettings } from './exportQueue';
import { assertSrgbCanvas, tagSrgbCanvasPng } from './pngColor';
import { encodeFrameJpeg, verifyFrameJpeg } from './frameJpeg';
import { Superseded } from './latestTask';
import { renderRawFrame16 } from './frame16Export';
import type { Frame16BufferObserver } from './frame16Resources';
import { checkExportPhoto } from './frameExportPreflight';

export async function renderExport(photo: Photo, settings: ExportSettings, signal: AbortSignal, observe?: Frame16BufferObserver,
  takeCompactPreview?: (photo?: Photo) => NativePhotoRenderer | undefined, workspaceCover = false) {
  settings = validateExportSettings(settings); checkExportCancelled(signal);
  if (isFrame16Export(settings.format)) photo = structuredClone(photo);
  await checkExportPhoto(photo, settings, signal, workspaceCover);
  checkExportCancelled(signal);
  const original = photo.original ?? photo;
  const large = original.width * original.height > 12_000_000;
  const lookJpeg = settings.format === 'jpeg' && usesLookForPhotoJpeg(photo);
  const edge = settings.maxEdge ?? Infinity;
  const reuse = photo.engine === 'lightcraft' && large && photo.edit.frame === 'exif-bar' &&
    (settings.format === 'frame-png' || settings.format === 'frame-jpeg') &&
    edge < Math.max(original.width, original.height);
  const compactPreview = takeCompactPreview?.(reuse ? photo : undefined);
  const native = photo.engine === 'lightcraft' ? new NativePhotoRenderer() : undefined;
  let producer = compactPreview ?? native;
  const pixels = native ? undefined : new PixelClient();
  const cancel = () => { producer?.stop(); pixels?.dispose(exportCancelled()); };
  signal.addEventListener('abort', cancel, { once: true });
  let canvas: HTMLCanvasElement | undefined;
  try {
    if (isFrame16Export(settings.format)) {
      if (photo.engine !== 'lightcraft') throw new Error('16비트 프레임 출력은 정밀 사진에서 사용할 수 있습니다.');
      const snapshot = photo;
      const output = await renderRawFrame16(async port => {
        // Keep full U16 geometry; maxEdge applies once to the composed frame, not the producer.
        const raw = await native!.rgb16(snapshot, port);
        native!.stop();
        return raw;
      }, detailSize(snapshot), snapshot.edit, snapshot.metadata,
      { format: settings.format, maxEdge: settings.maxEdge, metadataPolicy: settings.metadataPolicy }, signal, observe);
      checkExportCancelled(signal);
      return { blob: output.blob, width: output.width, height: output.height, kind: settings.format === 'frame-tiff16' ? 'tiff' as const : 'png' as const };
    }
    if (photo.engine === 'lightcraft' && large) {
      if (settings.format === 'frame-png' || settings.format === 'frame-jpeg') {
        const { renderLargeFrame8 } = await import('./largeFrameExport');
        const quality = settings.format === 'frame-jpeg' ? settings.quality : undefined;
        try {
          return await renderLargeFrame8(producer!, photo, edge, quality, signal);
        } catch (error) {
          if (!compactPreview || !(error instanceof CompactPreviewUnavailable)) throw error;
          checkExportCancelled(signal);
          producer = native;
          return await renderLargeFrame8(native!, photo, edge, quality, signal);
        }
      }
      if (lookJpeg) {
        const { renderLargeFrame8 } = await import('./largeFrameExport');
        return await renderLargeFrame8(native!, photo, settings.maxEdge ?? Infinity, settings.quality, signal, true);
      }
    }
    if (!isFrameExport(settings.format)) {
      if (photo.engine !== 'lightcraft') throw new Error('사진 전용 JPEG·16비트 출력은 정밀 사진에서 사용할 수 있습니다.');
      if (lookJpeg) {
        const snapshot = structuredClone(photo), maxEdge = settings.maxEdge;
        const size = detailSize(snapshot);
        snapshot.edit.frame = 'none';
        delete snapshot.edit.frameOutput;
        const edge = maxEdge ?? Math.max(size.width, size.height);
        ({ canvas } = await native!.render(snapshot, false, false, edge, edge, false, undefined, true));
        native!.stop();
        const { width, height } = canvas;
        const raw = await encodeFrameJpeg(canvas, settings.quality, signal);
        return { blob: await verifyFrameJpeg(raw, width, height, signal), width, height, kind: 'jpeg' as const };
      }
      const output = await native!.encode(photo, photo.edit.native, {
        format: settings.format, ...(settings.maxEdge === undefined ? {} : { maxEdge: settings.maxEdge }),
        ...(settings.format === 'jpeg' ? { quality: settings.quality } : {}),
      });
      checkExportCancelled(signal);
      const kind = settings.format === 'tiff16' ? 'tiff' : settings.format === 'png16' ? 'png' : 'jpeg';
      return { blob: new Blob([output.buffer], { type: `image/${kind}` }), width: output.width, height: output.height, kind } as const;
    }
    if (photo.engine === 'lightcraft') {
      const size = detailSize(photo);
      // Preserve the legacy render request. Larger print bounds apply only to the finished frame.
      const photoEdge = edge <= 8192 ? edge : Math.min(edge, Math.max(size.width, size.height));
      if (settings.format === 'frame-png' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function') {
        const { renderLegacyFrame8Png } = await import('./largeFrameExport');
        const output = await renderLegacyFrame8Png(native!, photo, photoEdge, edge, signal);
        checkExportCancelled(signal);
        return output;
      }
      ({ canvas } = await native!.render(photo, false, false, photoEdge, edge,
        false, undefined, true));
    } else {
      const image = await loadImage(photo.original?.src ?? photo.src);
      checkExportCancelled(signal);
      ({ canvas } = await renderPhoto(image, photo.edit, edge, false, photo.metadata, pixels, false, undefined, undefined,
        canvasPrintSourceSize(photo)));
    }
    checkExportCancelled(signal);
    if (settings.format === 'frame-jpeg') {
      const width = canvas.width, height = canvas.height;
      const raw = await encodeFrameJpeg(canvas, settings.quality, signal);
      canvas.width = canvas.height = 0;
      const blob = await verifyFrameJpeg(raw, width, height, signal);
      checkExportCancelled(signal);
      return { blob, width, height, kind: 'jpeg' as const };
    }
    assertSrgbCanvas(canvas);
    const width = canvas.width, height = canvas.height, raw = await canvasBlob(canvas);
    canvas.width = canvas.height = 0;
    const blob = await tagSrgbCanvasPng(raw, signal);
    checkExportCancelled(signal);
    return { blob, width, height, kind: 'png' as const };
  } catch (error) {
    if (error instanceof Superseded) throw exportCancelled();
    throw error;
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
    signal.removeEventListener('abort', cancel); producer?.stop(); pixels?.dispose();
  }
}
