import { basicFooter, basicLogoMark, frameGeometry, paintBasicDecorations, paintFrameText, readyBasicDecorationFonts, snapshotPhotoForRender } from './editor.ts';
import type { CaptureMetadata } from './captureMetadata';
import { detailSize } from './pixelViewport.ts';
import { nativeFrameEdit } from './nativePhoto';
import type { NativePhoto, NativePhotoRenderer } from './nativePhoto';
import { composeDesignedDecorations, paintDesignedFooter, planDesignedFrame } from './frame-ui/renderer.ts';
import type { DesignedFramePlan } from './frame-ui/renderer';
import { activeFrameFooterHeight, frameBackgroundColor, usesFramePlan } from './frame-ui/settings.ts';
import { waitFrame16 } from './frame16Resources.ts';
import { framePhotoEffects } from './frame-ui/photoEffects.ts';
import { alignUnscaledFramePhoto } from './frame-ui/geometry.ts';
import { checkFinishedFrameSize } from './frame-ui/output.ts';
import { maxPhotoEdge } from './photoLimits.ts';
import type { Frame8DecorationBand, Frame8Job } from './frame8Worker';

function frame8Result(worker: Worker, width: number, height: number) {
  return new Promise<{ blob: Blob; width: number; height: number }>((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.error || !(data.blob instanceof Blob) || data.width !== width || data.height !== height)
        reject(new Error(data.error || '프레임 Worker 출력 검증에 실패했습니다.'));
      else resolve(data);
    };
    worker.onerror = () => reject(new Error('프레임 Worker가 중단됐습니다.'));
    worker.onmessageerror = () => reject(new Error('프레임 Worker 결과를 읽지 못했습니다.'));
  });
}

function designedBand({ geometry, solver }: DesignedFramePlan): Frame8DecorationBand | undefined {
  if (geometry.sheet && !geometry.footer.height) {
    const { sheet, drawRect } = geometry;
    const onRight = drawRect.x === sheet.x;
    const left = onRight ? Math.floor(drawRect.x + drawRect.width) : Math.max(0, Math.floor(sheet.x) - 1);
    const top = Math.max(0, Math.floor(sheet.y) - 1);
    const right = Math.min(geometry.width, Math.ceil(onRight ? sheet.x + sheet.width : drawRect.x));
    const bottom = Math.min(geometry.height, Math.ceil(sheet.y + sheet.height) + 1);
    if (right > left && bottom > top) return { left, top, width: right - left, height: bottom - top };
    return;
  }
  const bounds = solver?.decorationBounds ?? geometry.footer;
  const top = Math.max(0, Math.floor(bounds.y) - 1);
  const height = Math.min(geometry.height, Math.ceil(bounds.y + bounds.height) + 1) - top;
  if (height > 0) return { top, height };
}

function checkFullSizeRender(size: { width: number; height: number }, output: { width: number; height: number }, drawRect?: { width: number; height: number }) {
  if ((!drawRect || drawRect.width === size.width && drawRect.height === size.height)
    && (output.width !== size.width || output.height !== size.height))
    throw new Error(`원본 크기 ${size.width}×${size.height}px의 보정 사진을 만들지 못했습니다. 처리 엔진이 ${output.width}×${output.height}px을 반환했습니다.`);
}

function basicBand(layout: ReturnType<typeof frameGeometry>, size: { width: number; height: number },
  edit: ReturnType<typeof nativeFrameEdit>, metadata?: CaptureMetadata): Frame8DecorationBand | undefined {
  if (edit.frame === 'none') return;
  const sample = document.createElement('canvas');
  sample.width = sample.height = 1;
  try {
    const context = sample.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('프레임 문구 Canvas를 열지 못했습니다.');
    const logo = basicLogoMark(layout, edit, metadata);
    let top = logo ? Math.floor(logo.y) - 1 : layout.height;
    let bottom = logo ? Math.ceil(logo.y + logo.height) + 1 : 0;
    if (edit.frameDesign?.captureBlock) {
      const footer = basicFooter(layout);
      top = Math.min(top, Math.floor(footer.y) - 1);
      bottom = Math.max(bottom, Math.ceil(footer.y + footer.height) + 1);
    }
    paintFrameText(context, layout, size.width, size.height, edit, metadata, (text, _x, y) => {
      const ink = context.measureText(text);
      top = Math.min(top, Math.floor(y - ink.actualBoundingBoxAscent) - 1);
      bottom = Math.max(bottom, Math.ceil(y + ink.actualBoundingBoxDescent) + 1);
    });
    top = Math.max(0, top);
    bottom = Math.min(layout.height, bottom);
    if (bottom > top) return { top, height: bottom - top };
  } finally { sample.width = sample.height = 0; }
}

/** Keep the new large-image Canvas and its full-size photo off the main thread. */
export async function renderLargeFrame8(native: NativePhotoRenderer, photo: NativePhoto, edge: number,
  quality: number | undefined, signal: AbortSignal, photoOnly = false) {
  const snapshot = snapshotPhotoForRender(photo);
  const size = detailSize(snapshot), edit = nativeFrameEdit(snapshot.edit);
  if (photoOnly) {
    edit.frame = 'none';
    delete edit.frameOutput;
  }
  const designed = usesFramePlan(edit);
  const plan = designed ? await planDesignedFrame(size.width, size.height, edit, snapshot.metadata, edge, signal) : undefined;
  const basic = plan ? undefined : frameGeometry(size.width, size.height, edit, edge, snapshot.metadata);
  const layout = plan?.geometry ?? basic!;
  const { width, height } = layout;
  checkFinishedFrameSize(width, height);
  const draw = plan?.geometry.drawRect ?? { x: basic!.x, y: basic!.y, width: basic!.imageWidth, height: basic!.imageHeight };
  const clip = plan?.geometry.photoWindow ?? draw;
  const { drawRect, photoWindow } = edit.frameOutput ? { drawRect: draw, photoWindow: clip }
    : alignUnscaledFramePhoto(draw, clip, size.width, size.height);
  const photoEdge = Math.ceil(Math.max(drawRect.width, drawRect.height));
  if (photoEdge > maxPhotoEdge) throw new Error(`프레임 안 사진 영역의 긴 변을 ${maxPhotoEdge}px 이하로 줄여 주세요.`);
  const background = plan?.solver?.background ?? frameBackgroundColor(edit);
  const channel = new MessageChannel();
  let worker: Worker | undefined, decoration: ImageBitmap | undefined;
  try {
    signal.throwIfAborted();
    // The port queues the RGBA until composition starts, after the producer has been stopped.
    const output = await native.output(snapshot, snapshot.edit.native, 'preview', photoEdge, undefined, false, false, channel.port1)
      .finally(() => native.stop());
    signal.throwIfAborted();
    checkFullSizeRender(size, output, drawRect);
    if (!plan) await readyBasicDecorationFonts(edit, size.width, size.height, snapshot.metadata, signal);
    const band = plan ? designedBand(plan) : basicBand(basic!, size, edit, snapshot.metadata);
    if (band) {
      let canvas: HTMLCanvasElement | undefined;
      try {
        if (plan) ({ canvas } = await composeDesignedDecorations(size.width, size.height, edit, snapshot.metadata, edge, plan, signal, band));
        else {
          canvas = document.createElement('canvas');
          canvas.width = width; canvas.height = band.height;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          if (!context) throw new Error('프레임 문구 Canvas를 열지 못했습니다.');
          context.translate(0, -band.top);
          await paintBasicDecorations(context, basic!, size.width, size.height, edit, snapshot.metadata, undefined, signal);
        }
        decoration = await createImageBitmap(canvas);
      } finally { if (canvas) canvas.width = canvas.height = 0; }
    }
    signal.throwIfAborted();
    worker = new Worker(new URL('./frame8Worker.ts', import.meta.url), { type: 'module' });
    const result = frame8Result(worker, width, height);
    const job: Frame8Job = { port: channel.port2, width, height, drawRect, photoWindow, background, decoration,
      decorationTop: band?.top, decorationLeft: band?.left, quality, highQuality: !!plan, ...(layout.card ? { card: layout.card } : {}),
      effects: framePhotoEffects(edit, layout), coverDecorations: edit.frame === 'magazine' };
    worker.postMessage(job, [channel.port2, ...(decoration ? [decoration] : [])]);
    return { ...await waitFrame16(result, signal), kind: quality === undefined ? 'png' as const : 'jpeg' as const };
  } finally {
    decoration?.close();
    channel.port1.close(); channel.port2.close(); worker?.terminate();
  }
}

/** The pre-24MP PNG path uses the producer's actual dimensions for unplanned basic frames. */
export async function renderLegacyFrame8Png(native: NativePhotoRenderer, photo: NativePhoto, photoEdge: number, frameEdge: number, signal: AbortSignal) {
  const snapshot = snapshotPhotoForRender(photo), edit = nativeFrameEdit(snapshot.edit), metadata = snapshot.metadata;
  const size = detailSize(snapshot);
  const plan = usesFramePlan(edit) ? await planDesignedFrame(size.width, size.height, edit, metadata, frameEdge, signal) : undefined;
  const basic = !plan && (edit.frameOutput !== undefined || activeFrameFooterHeight(edit) !== undefined)
    ? frameGeometry(size.width, size.height, edit, frameEdge, metadata) : undefined;
  const planned = plan?.geometry ?? basic;
  const edge = planned ? Math.ceil(Math.max(planned.imageWidth, planned.imageHeight)) : photoEdge;
  if (planned && edge > maxPhotoEdge) throw new Error(`프레임 사진 영역의 긴 변이 ${maxPhotoEdge}px를 초과합니다. 사진을 자르거나 출력 크기를 줄여 주세요.`);

  const source = new MessageChannel();
  let worker: Worker | undefined, decorations: MessageChannel | undefined;
  try {
    signal.throwIfAborted();
    const output = await native.output(snapshot, snapshot.edit.native, 'preview', edge, undefined, false, false, source.port1)
      .finally(() => native.stop());
    signal.throwIfAborted();
    const layout = plan?.geometry ?? basic ?? frameGeometry(output.width, output.height, edit, frameEdge, metadata);
    const { width, height } = layout;
    checkFinishedFrameSize(width, height);
    const draw = plan?.geometry.drawRect ?? { x: layout.x, y: layout.y, width: layout.imageWidth, height: layout.imageHeight };
    const clip = plan?.geometry.photoWindow ?? draw;
    if (planned) checkFullSizeRender(size, output, draw);
    else if (frameEdge === Infinity) checkFullSizeRender(size, output);
    const { drawRect, photoWindow } = edit.frameOutput ? { drawRect: draw, photoWindow: clip }
      : alignUnscaledFramePhoto(draw, clip, size.width, size.height);
    const background = plan?.solver?.background ?? frameBackgroundColor(edit);
    const textSize = basic ? size : output;
    if (!plan) await readyBasicDecorationFonts(edit, textSize.width, textSize.height, metadata, signal);
    const band = plan ? designedBand(plan) : basicBand(layout, textSize, edit, metadata);

    worker = new Worker(new URL('./frame8Worker.ts', import.meta.url), { type: 'module' });
    const result = frame8Result(worker, width, height);
    let paint: Promise<void> | undefined;
    if (band) {
      const { top, height: bandHeight, width: bandWidth = width, left = 0 } = band;
      decorations = new MessageChannel();
      const port = decorations.port1;
      paint = new Promise((resolve, reject) => {
        port.onmessageerror = () => reject(new Error('프레임 장식의 바탕을 읽지 못했습니다.'));
        port.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
          let canvas: HTMLCanvasElement | undefined, bitmap: ImageBitmap | undefined;
          try {
            signal.throwIfAborted();
            if (!(data instanceof ArrayBuffer) || data.byteLength !== bandWidth * bandHeight * 4)
              throw new Error('프레임 장식의 바탕 크기가 올바르지 않습니다.');
            const pixels = new ImageData(new Uint8ClampedArray(data), bandWidth, bandHeight);
            if (plan) ({ canvas } = await paintDesignedFooter(output.width, output.height, edit, metadata, frameEdge, plan, signal, top, pixels, left));
            else {
              canvas = document.createElement('canvas');
              canvas.width = width; canvas.height = bandHeight;
              const context = canvas.getContext('2d', { willReadFrequently: true });
              if (!context) throw new Error('프레임 문구 Canvas를 열지 못했습니다.');
              context.putImageData(pixels, 0, 0);
              context.translate(0, -top);
              await paintBasicDecorations(context, layout, textSize.width, textSize.height, edit, metadata, undefined, signal);
            }
            bitmap = await createImageBitmap(canvas);
            signal.throwIfAborted();
            port.postMessage(bitmap, [bitmap]);
            resolve();
          } catch (error) { reject(error); }
          finally {
            if (canvas) canvas.width = canvas.height = 0;
            bitmap?.close();
          }
        };
      });
    }
    const job: Frame8Job = { port: source.port2, width, height, drawRect, photoWindow,
      background, highQuality: !!plan, ...(layout.card ? { card: layout.card } : {}),
      effects: framePhotoEffects(edit, layout), coverDecorations: edit.frame === 'magazine',
      legacyPng: { band: band && decorations ? { ...band, port: decorations.port2 } : undefined } };
    worker.postMessage(job, [source.port2, ...(decorations ? [decorations.port2] : [])]);
    const [outputPng] = await waitFrame16(Promise.all([result, paint]), signal);
    return { ...outputPng, kind: 'png' as const };
  } finally {
    source.port1.close(); source.port2.close(); decorations?.port1.close(); decorations?.port2.close(); worker?.terminate();
  }
}
