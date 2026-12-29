import { finishBasicFrame, frameGeometry, initialEdit } from './editor';
import type { FrameSettings } from './editor';
import type { CaptureMetadata } from './captureMetadata';
import { histogram, showClipping } from './histogram';
import { composeDesignedFrame } from './frame-ui/renderer.ts';
import type { DesignedFramePlan } from './frame-ui/renderer';
import { frameBackgroundColor } from './frame-ui/settings.ts';
import { captureFramePhoto } from './frame-ui/previewCapture.ts';
import type { FramePreviewCapture } from './frame-ui/previewCapture.ts';
import { checkFinishedFrameSize } from './frame-ui/output.ts';

/** Rust has already applied color and geometry; only resampling, frame and text remain. */
export async function composeNativeFrame(output: { width: number; height: number; buffer: ArrayBuffer }, frame: FrameSettings, edge: number, metadata?: CaptureMetadata, clipping = false,
  plan?: { geometry: ReturnType<typeof frameGeometry>; width: number; height: number }, previewEdge?: number, collectHistogram = true, capture?: FramePreviewCapture) {
  const started = performance.now(), edit = { ...initialEdit, ...frame };
  const geometry = plan?.geometry ?? frameGeometry(output.width, output.height, edit, edge, metadata);
  checkFinishedFrameSize(geometry.width, geometry.height);
  const raw = document.createElement('canvas'), canvas = document.createElement('canvas');
  raw.width = output.width; raw.height = output.height;
  canvas.width = geometry.width; canvas.height = geometry.height;
  // Keep the source in the same CPU raster path as the previous decoded PNG.
  // A default accelerated source changes Chromium resampling and text antialiasing.
  try {
    const input = raw.getContext('2d', { willReadFrequently: true }), context = canvas.getContext('2d', { willReadFrequently: true });
    if (!input || !context) throw new Error('프레임을 그릴 수 없습니다.');
    input.putImageData(new ImageData(new Uint8ClampedArray(output.buffer), output.width, output.height), 0, 0);
    if (capture) captureFramePhoto(capture, raw);
    context.fillStyle = frameBackgroundColor(edit); context.fillRect(0, 0, canvas.width, canvas.height);
    const { x, y, imageWidth: w, imageHeight: h } = geometry;
    context.drawImage(raw, 0, 0, output.width, output.height, x, y, w, h);
    const pixelX = Math.floor(x), pixelY = Math.floor(y);
    const pixels = collectHistogram || clipping
      ? context.getImageData(pixelX, pixelY, Math.ceil(x + w) - pixelX, Math.ceil(y + h) - pixelY) : undefined;
    const distribution = histogram(pixels?.data ?? new Uint8ClampedArray(0));
    if (clipping && pixels) { showClipping(pixels.data); context.putImageData(pixels, pixelX, pixelY); }
    const framed = await finishBasicFrame(context, geometry, plan?.width ?? output.width, plan?.height ?? output.height, edit, metadata, previewEdge, capture);
    return { canvas: framed, histogram: distribution, backend: 'native' as const, milliseconds: performance.now() - started };
  } catch (error) { canvas.width = canvas.height = 0; throw error; }
  finally { raw.width = raw.height = 0; }
}

/** New designs receive photo-only pixels and keep the full-source output plan. */
export async function composeNativeDesignedFrame(
  output: { width: number; height: number; buffer: ArrayBuffer }, frame: FrameSettings, edge: number,
  metadata: CaptureMetadata | undefined, clipping: boolean, plan: DesignedFramePlan, previewEdge?: number, collectHistogram = true, reducedPreview = false,
  capture?: FramePreviewCapture, cpuPreview = false,
) {
  const started = performance.now(), raw = document.createElement('canvas');
  raw.width = output.width; raw.height = output.height;
  try {
    const input = raw.getContext('2d', { willReadFrequently: true });
    if (!input) throw new Error('프레임을 그릴 수 없습니다.');
    const pixels = new ImageData(new Uint8ClampedArray(output.buffer), output.width, output.height);
    const distribution = histogram(collectHistogram ? pixels.data : new Uint8ClampedArray(0));
    if (clipping) showClipping(pixels.data);
    input.putImageData(pixels, 0, 0);
    if (capture) captureFramePhoto(capture, raw, 0, 0, raw.width, raw.height, frame.frame === 'vertical-band');
    const composed = await composeDesignedFrame(raw, frame, metadata, edge, plan, previewEdge, reducedPreview, capture, cpuPreview);
    return { ...composed, histogram: distribution, backend: 'native' as const, milliseconds: performance.now() - started };
  } finally { raw.width = raw.height = 0; }
}
