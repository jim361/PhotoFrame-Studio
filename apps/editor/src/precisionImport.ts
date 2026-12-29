import { canvasBlob, libraryThumbnail } from './editor.ts';
import { LightcraftClient } from './lightcraftClient.ts';
import { initialNativeSettings, serializeNativeSettings } from './nativeSettings.ts';
import type { NativeSettings } from './nativeSettings';
import { rasterFormat } from './imageFormat.ts';
import { readCaptureMetadata } from './captureMetadata.ts';
import { encodedDimensions, maxLegacySourceBytes } from './imagePreflight.ts';
import { processingRuntime } from './nativeRuntime.ts';
import { maxSourceBytes } from './photoLimits.ts';

const unsupportedOriginal = () => new Error('JPG·불투명 PNG·Classic RGB16 TIFF 원본만 지원합니다. BigTIFF·RAW는 아직 지원하지 않습니다.');

/** The PNG is disposable; callers retain the unchanged original for edits and exports. */
export async function preparePrecisionImport(file: File, settings?: NativeSettings) {
  const native = processingRuntime() === 'native-helper', limit = native ? maxSourceBytes : maxLegacySourceBytes;
  if (!file.size || file.size > limit) {
    throw new Error(`사진 원본은 비어 있지 않은 ${limit / 1024 ** 2}MiB 이하 파일만 지원합니다.`);
  }
  if (file.size > maxLegacySourceBytes) {
    const format = rasterFormat(new Uint8Array(await file.slice(0, 8).arrayBuffer()));
    if (format === 'tiff') throw new Error('RGB16 TIFF 원본은 20MiB 이하 파일만 지원합니다.');
    if (!format) throw unsupportedOriginal();
  }
  const original = await file.arrayBuffer();
  const bytes = new Uint8Array(original), format = rasterFormat(bytes);
  if (!format) throw unsupportedOriginal();
  if (native && format !== 'tiff') encodedDimensions(bytes, 'expanded');
  const client = new LightcraftClient();
  try {
    // EXIF and format checks borrow the one read before it is transferred.
    const metadata = await readCaptureMetadata(file, original);
    const source = { key: crypto.randomUUID(), file };
    const output = await client.request(source, serializeNativeSettings(initialNativeSettings()), 'preview', 2048, undefined, { original });
    // Validate retained crop/masks against the new original, but keep the working PNG neutral.
    if (settings !== undefined) await client.request(source, serializeNativeSettings(settings), 'preview');
    const canvas = document.createElement('canvas');
    canvas.width = output.width; canvas.height = output.height;
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('정밀 보정 작업 이미지를 준비하지 못했습니다.');
      context.putImageData(new ImageData(new Uint8ClampedArray(output.buffer), output.width, output.height), 0, 0);
      const thumbnail = native ? libraryThumbnail(canvas) : undefined;
      return { blob: await canvasBlob(canvas), width: output.width, height: output.height,
        originalWidth: output.orientedWidth, originalHeight: output.orientedHeight,
        metadata, colorOrigin: output.colorOrigin, ...(thumbnail ? { thumbnail } : {}) };
    } finally { canvas.width = canvas.height = 0; }
  } finally { client.stop(); }
}
