import { frameGeometry, initialEdit, snapshotPhotoForRender } from './editor';
import type { FrameSettings, NativeEdit, Photo } from './editor';
import { LightcraftClient } from './lightcraftClient';
export { CompactPreviewUnavailable } from './lightcraftClient';
import type { NativeSource, NativeOutput } from './lightcraftClient';
import { initialNativeSettings, neutralNativeSettings, serializeNativeSettings } from './nativeSettings';
import type { NativeSettings } from './nativeSettings';
import { workspaceSession } from './workspaceSession';
import { Superseded } from './latestTask';
import { composeNativeFrame, composeNativeDesignedFrame } from './nativeFrame';
import { activeFrameFooterHeight, usesFramePlan } from './frame-ui/settings.ts';
import { planDesignedFrame } from './frame-ui/renderer.ts';
import { detailSize } from './pixelViewport.ts';
import type { PhotoEncodingOptions } from './photoEncoding';
import { validatePhotoEncoding } from './photoEncoding';
import { maxPhotoEdge, maxSourceBytes } from './photoLimits.ts';
import { sourceError } from './sourceError.ts';
import { histogram } from './histogram.ts';
import type { Histogram } from './histogram.ts';
import type { FramePreviewCapture } from './frame-ui/previewCapture.ts';

export type NativePhoto = Extract<Photo, { engine: 'lightcraft' }>;
export function copyFrame(edit: FrameSettings): FrameSettings {
  const { frame, frameWidth, caption, captionFont, captionSize, captionAlign, captureFields, filmName } = edit;
  return { frame, frameWidth, caption, captionFont, captionSize, captionAlign, captureFields, filmName,
    ...(edit.frameOutput === undefined ? {} : { frameOutput: { ...edit.frameOutput } }),
    ...(edit.frameMargins === undefined ? {} : { frameMargins: { ...edit.frameMargins } }),
    ...(edit.frameDesign === undefined ? {} : { frameDesign: structuredClone(edit.frameDesign) }) };
}
export const initialNativeEdit = (frame: FrameSettings & Pick<NativeEdit, 'filmLook'> = initialEdit): NativeEdit => ({
  ...copyFrame(frame), ...(frame.filmLook ? { filmLook: { ...frame.filmLook } } : {}), native: initialNativeSettings(),
});
export const nativeFrameEdit = (edit: FrameSettings) => ({ ...initialEdit, ...copyFrame(edit) });
function sourceFromBlob(blob: Blob, key: string): NativeSource {
  if (blob.size > maxSourceBytes) throw new Error('작업실은 128MiB 이하 원본만 지원합니다.');
  return { key, file: blob };
}

/** Decode the original in the same engine before adding or restoring a native photo. */
export async function validateNativeSource(blob: Blob, settings = initialNativeSettings(), verifiedHash?: string) {
  const client = new LightcraftClient();
  try {
    const source = sourceFromBlob(blob, crypto.randomUUID());
    // Only local recovery passes a digest computed from this exact Blob.
    // Validation needs oriented source dimensions, never the display pixels.
    if (verifiedHash) source.hash = verifiedHash;
    return await client.request(source, serializeNativeSettings(settings), 'preview', verifiedHash ? 96 : undefined);
  }
  finally { client.stop(); }
}

export class NativePhotoRenderer {
  private client = new LightcraftClient('session');
  private generation = 0;
  private suspended = false;
  private renderVersion = 0;
  private requireCompact = false;
  private source?: { key: string; value: Promise<NativeSource> };
  private fit?: { key: string; output: NativeOutput & { preLookHistogram?: Histogram } };
  stop() { ++this.generation; this.client.stop(new Superseded()); this.source = undefined; this.fit = undefined; }
  suspend() { this.suspended = true; this.stop(); }
  resume() { this.suspended = false; }
  hasIdleCompact(photo: NativePhoto) {
    const key = photo.original?.src ?? photo.src;
    return !this.suspended && this.source?.key === key && this.client.hasIdleCompact(key);
  }
  takeCompactPreview(photo: NativePhoto): NativePhotoRenderer | undefined {
    if (!this.hasIdleCompact(photo)) return;
    const detached = new NativePhotoRenderer();
    detached.client = this.client;
    detached.source = this.source;
    detached.requireCompact = true;
    // Preview cleanup still owns this renderer. It must stop only the replacement client.
    ++this.generation;
    this.client = new LightcraftClient('session');
    this.source = undefined;
    return detached;
  }
  private original(photo: NativePhoto) {
    const key = photo.original?.src ?? photo.src;
    if (this.source?.key !== key) this.source = { key, value: workspaceSession.sourceBlob(key).catch(sourceError).then(blob => sourceFromBlob(blob, key)) };
    return this.source.value;
  }
  async output(photo: NativePhoto, settings: NativeSettings, kind: NativeOutput['kind'], maxEdge = 1280, encoding?: PhotoEncodingOptions, before = false,
    measureBrightness = false, outputPort?: MessagePort, reuseFit = false): Promise<NativeOutput & { preLookHistogram?: Histogram }> {
    if (this.suspended) throw new Superseded();
    const key = photo.original?.src ?? photo.src;
    // A new source must not inherit the previous photo's WASM high-water allocation.
    if (this.source && this.source.key !== key) this.stop();
    const generation = this.generation;
    const source = await this.original(photo);
    if (generation !== this.generation) throw new Superseded();
    const look = !before && photo.edit.filmLook?.strength ? photo.edit.filmLook : undefined;
    const cubeLook = !before && photo.edit.cubeLook?.strength ? photo.edit.cubeLook : undefined;
    const recipe = serializeNativeSettings(settings);
    // Only the photo under a frame is reusable. A frame change still needs fresh layout,
    // text, palette and histogram. Never cache mutable clipping pixels or external LUTs.
    const fitKey = reuseFit && kind === 'preview' && !cubeLook && !outputPort && !this.requireCompact
      ? JSON.stringify([key, recipe, look, before, maxEdge, measureBrightness]) : undefined;
    if (fitKey && this.fit?.key === fitKey) return this.fit.output;
    this.fit = undefined;
    const output = await this.client.request(source, recipe, kind,
      kind === 'preview' || kind === 'rgb16' ? maxEdge : undefined, encoding,
      { look, cubeLook, measureBrightness: kind === 'preview' && !before && measureBrightness, outputPort, requireCompact: this.requireCompact });
    if (generation !== this.generation) throw new Superseded();
    const sample = output.preLookRgba;
    const pixels = sample ? new Uint8ClampedArray(sample.buffer, sample.byteOffset, sample.byteLength)
      : measureBrightness && !before && !look && !cubeLook && kind === 'preview' ? new Uint8ClampedArray(output.buffer) : undefined;
    const preLookHistogram = pixels ? histogram(pixels, 16_384) : undefined;
    const result = preLookHistogram ? { ...output, preLookHistogram } : output;
    if (fitKey && output.runtime === 'native-helper' && output.buffer.byteLength <= 1280 * 1280 * 4) {
      this.fit = { key: fitKey, output: result };
    }
    return result;
  }
  async encode(photo: NativePhoto, settings: NativeSettings, options: PhotoEncodingOptions): Promise<NativeOutput> {
    return this.output(photo, settings, 'encoded', undefined, validatePhotoEncoding(options, maxPhotoEdge));
  }
  async rgb16(photo: NativePhoto, outputPort: MessagePort): Promise<NativeOutput> {
    const { width, height } = detailSize(photo);
    return this.output(photo, photo.edit.native, 'rgb16', Math.max(width, height) > 8192 ? maxPhotoEdge : 8192,
      undefined, false, false, outputPort);
  }
  async render(photo: NativePhoto, before: boolean, clipping: boolean, maxEdge: number, frameEdge = maxEdge, measureBrightness = false, previewEdge?: number, forExport = false,
    capture?: FramePreviewCapture) {
    if (this.suspended) throw new Superseded();
    const version = ++this.renderVersion;
    const planningGeneration = this.generation;
    const snapshot = snapshotPhotoForRender(photo), frame = copyFrame(snapshot.edit);
    const settings = before ? neutralNativeSettings(snapshot.edit.native) : snapshot.edit.native;
    const size = detailSize(snapshot);
    const plan = usesFramePlan(frame) ? await planDesignedFrame(size.width, size.height, frame, snapshot.metadata, frameEdge) : undefined;
    if (planningGeneration !== this.generation || version !== this.renderVersion || this.suspended) throw new Superseded();
    const basic = !plan && (frame.frameOutput !== undefined || activeFrameFooterHeight(frame) !== undefined)
      ? frameGeometry(size.width, size.height, { ...initialEdit, ...frame }, frameEdge, snapshot.metadata) : undefined;
    const geometry = plan?.geometry ?? basic;
    const photoEdge = geometry ? Math.ceil(Math.max(geometry.imageWidth, geometry.imageHeight)) : maxEdge;
    if (geometry && photoEdge > maxPhotoEdge) throw new Error(`프레임 사진 영역의 긴 변이 ${maxPhotoEdge}px를 초과합니다. 사진을 자르거나 프레임의 전체 보기(contain)를 선택해 주세요.`);
    const edge = forExport ? photoEdge : Math.min(photoEdge, Math.max(maxEdge, 2048));
    const pending = this.output(snapshot, settings, 'preview', edge, undefined, before, measureBrightness, undefined, !forExport && !clipping);
    // output can synchronously stop the old source before its first await.
    const generation = this.generation;
    const output = await pending;
    if (generation !== this.generation || version !== this.renderVersion || this.suspended) throw new Superseded();
    const original = snapshot.original ?? snapshot;
    const cpuPreview = !forExport && frame.frame === 'exif-bar' && original.width * original.height > 12_000_000;
    const rendered = plan
      ? await composeNativeDesignedFrame(output, frame, frameEdge, snapshot.metadata, clipping, plan, previewEdge, !forExport, edge < photoEdge, capture, cpuPreview)
      : await composeNativeFrame(output, frame, frameEdge, snapshot.metadata, clipping, basic ? { geometry: basic, ...size } : undefined, previewEdge, !forExport, capture);
    if (generation !== this.generation || version !== this.renderVersion || this.suspended) {
      rendered.canvas.width = rendered.canvas.height = 0;
      throw new Superseded();
    }
    const { buffer: _buffer, preLookHistogram, ...info } = output;
    return { ...rendered, geometry, preLookHistogram, milliseconds: rendered.milliseconds + output.decodeMs + output.renderMs, output: info };
  }
  async detail(photo: NativePhoto, before: boolean, measureBrightness = false) {
    const pending = this.output(photo, before ? neutralNativeSettings(photo.edit.native) : photo.edit.native, 'preview', 8192, undefined, before, measureBrightness);
    // output may synchronously release a different source before its first await.
    const generation = this.generation;
    try { return await pending; }
    // Full-size caches and the WASM high-water allocation are not kept while inspecting pixels.
    finally { if (generation === this.generation) this.stop(); }
  }
}
