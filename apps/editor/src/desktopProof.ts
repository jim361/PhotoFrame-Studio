import { composeNativeFrame } from './nativeFrame';
import { canvasBlob, frameGeometry, loadImage, paintBasicDecorations, renderPhoto } from './editor';
import type { FrameSettings } from './editor';
import { nativeFrameEdit } from './nativePhoto';
import { PixelClient } from './pixelClient';
import type { CaptureMetadata } from './captureMetadata';
import { histogram } from './histogram';
import type { Histogram } from './histogram';
import { frameTextLayout } from './frameText';
import { frameBackgroundColor } from './frame-ui/settings';

if (!import.meta.env.DEV) throw new Error('desktop-proof는 개발 서버에서만 실행합니다.');

const button = document.querySelector<HTMLButtonElement>('#run')!;
const diagnose = document.querySelector<HTMLButtonElement>('#diagnose')!;
const status = document.querySelector<HTMLElement>('#status')!;
const summary = document.querySelector<HTMLElement>('#summary')!;
const result = document.querySelector<HTMLTextAreaElement>('#result')!;
const download = document.querySelector<HTMLAnchorElement>('#download')!;
const metadata: CaptureMetadata = { status: 'present', date: '2026.11.05 14:32', camera: '합성 카메라',
  lens: '검증 렌즈 50mm', settings: 'f/2.8 · 1/125s · ISO 100 · 50mm' };
const sizes = [[96, 64], [1280, 720], [2048, 1536]] as const;
const repeats = 3;
const frames = ['none', 'white', 'instant'] as const;
type Output = { width: number; height: number; buffer: ArrayBuffer };
type Rendered = { canvas: HTMLCanvasElement; histogram: Histogram; backend: string };
type Path = 'old' | 'new';
let downloadUrl: string | undefined;

const hash = async (bytes: Uint8ClampedArray) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new Uint8Array(bytes).buffer)), value => value.toString(16).padStart(2, '0')).join('');
const release = (rendered: Rendered) => { rendered.canvas.width = rendered.canvas.height = 0; };
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
function pattern(width: number, height: number): Output {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 4;
    const band = Math.floor(y * 10 / height);
    data[p] = band === 0 ? 0 : band === 1 ? 255 : (x * 13 + y * 7) % 256;
    data[p + 1] = band === 0 ? 0 : band === 1 ? 255 : (x * 3 + y * 17) % 256;
    data[p + 2] = band === 0 ? 0 : band === 1 ? 255 : (x * 23 + y * 5) % 256;
    data[p + 3] = 255;
  }
  return { width, height, buffer: data.buffer };
}
function pixels(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('QA 결과 Canvas를 읽지 못했습니다.');
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}
function difference(a: Uint8ClampedArray, b: Uint8ClampedArray, width: number, photo?: ReturnType<typeof frameGeometry>) {
  let differingBytes = 0, differingPixels = 0, framePixels = 0, maxDelta = 0, firstDifference: number | null = null;
  for (let p = 0; p < Math.max(a.length, b.length); p += 4) {
    let changed = false;
    for (let c = 0; c < 4; c++) if (a[p + c] !== b[p + c]) {
      if (firstDifference === null) firstDifference = p + c;
      differingBytes++; changed = true; maxDelta = Math.max(maxDelta, Math.abs((a[p + c] ?? 0) - (b[p + c] ?? 0)));
    }
    if (changed) {
      differingPixels++;
      const x = p / 4 % width, y = Math.floor(p / 4 / width);
      if (photo && (x < photo.x || x >= photo.x + photo.imageWidth || y < photo.y || y >= photo.y + photo.imageHeight)) framePixels++;
    }
  }
  return { differingBytes, differingPixels, differingFramePixels: framePixels, maxDelta, firstDifference };
}
function textPixels(data: Uint8ClampedArray, width: number, geometry: ReturnType<typeof frameGeometry>) {
  let count = 0;
  for (let y = geometry.y + geometry.imageHeight; y < data.length / 4 / width; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 4;
    if (data[p] !== 244 || data[p + 1] !== 240 || data[p + 2] !== 230) count++;
  }
  return count;
}
async function oldPath(output: Output, frame: FrameSettings, edge: number, clipping: boolean, client: PixelClient) {
  const raw = document.createElement('canvas'); raw.width = output.width; raw.height = output.height;
  let url: string | undefined, image: HTMLImageElement | undefined;
  try {
    const context = raw.getContext('2d'); if (!context) throw new Error('이전 RGBA Canvas를 만들지 못했습니다.');
    context.putImageData(new ImageData(new Uint8ClampedArray(output.buffer), output.width, output.height), 0, 0);
    url = URL.createObjectURL(await canvasBlob(raw)); image = await loadImage(url);
    return await renderPhoto(image, nativeFrameEdit(frame), edge, false, metadata, client, clipping);
  } finally {
    raw.width = raw.height = 0;
    if (url) URL.revokeObjectURL(url);
    if (image) image.src = '';
  }
}
function sample(canvas: HTMLCanvasElement, id: string) {
  const target = document.querySelector<HTMLCanvasElement>(id)!;
  target.width = canvas.width; target.height = canvas.height;
  target.getContext('2d')!.drawImage(canvas, 0, 0);
}

async function run() {
  button.disabled = diagnose.disabled = true; download.hidden = true; result.value = ''; summary.textContent = '';
  const started = new Date().toISOString(), rows: unknown[] = [], sources: unknown[] = [];
  const client = new PixelClient();
  const originalToBlob = HTMLCanvasElement.prototype.toBlob;
  let pngEncodes = 0, completed = 0, failures = 0;
  HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
    if (type === undefined || type === 'image/png') pngEncodes++;
    return originalToBlob.call(this, callback, type, quality);
  };
  const measured = async (path: Path, output: Output, frame: FrameSettings, edge: number, clipping: boolean) => {
    const count = pngEncodes, time = performance.now();
    const rendered = path === 'old' ? await oldPath(output, frame, edge, clipping, client)
      : await composeNativeFrame(output, frame, edge, metadata, clipping);
    return { rendered, milliseconds: performance.now() - time, pngEncodes: pngEncodes - count };
  };
  try {
    await document.fonts.load('16px system-ui', '한글 촬영 정보'); await document.fonts.ready;
    for (const [width, height] of sizes) {
      const output = pattern(width, height), sourceHash = await hash(new Uint8ClampedArray(output.buffer));
      for (const frame of frames) for (const edge of [2048, 1280]) {
        const settings: FrameSettings = { frame, frameWidth: 6, caption: '한글 문구 · 빛과 그림자의 기록', captionFont: 'sans',
          captionSize: 100, captionAlign: 'center', captureFields: ['date', 'camera', 'lens', 'settings'], filmName: '합성 검증' };
        const geometry = frameGeometry(width, height, nativeFrameEdit(settings), edge, metadata);
        let unclipped: Uint8ClampedArray | undefined, unclippedHistogram: string | undefined;
        for (const clipping of [false, true]) {
          status.textContent = `실행 중 ${completed + 1}/36 · ${width}×${height} · ${frame} · ${edge}px · clipping=${clipping}`;
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          const warmup: Record<string, unknown> = {};
          for (const path of ['old', 'new'] as const) {
            const warm = await measured(path, output, settings, edge, clipping);
            warmup[path] = { milliseconds: warm.milliseconds, pngEncodes: warm.pngEncodes, backend: warm.rendered.backend };
            release(warm.rendered);
          }
          const times: Record<Path, number[]> = { old: [], new: [] }, counts: Record<Path, number[]> = { old: [], new: [] };
          const comparisons: unknown[] = [];
          let priorOldHash: string | undefined, finalHistogram: Histogram | undefined, changedClippingPixels = 0, bottomTextPixels = 0;
          for (let repetition = 0; repetition < repeats; repetition++) {
            const order: Path[] = repetition % 2 ? ['new', 'old'] : ['old', 'new'];
            const pair: Partial<Record<Path, Awaited<ReturnType<typeof measured>>>> = {};
            try {
              for (const path of order) {
                const value = await measured(path, output, settings, edge, clipping); pair[path] = value;
                times[path].push(value.milliseconds); counts[path].push(value.pngEncodes);
              }
              const old = pair.old!.rendered, next = pair.new!.rendered;
              const a = pixels(old.canvas), b = pixels(next.canvas), oldHash = await hash(a), newHash = await hash(b);
              const diff = difference(a, b, old.canvas.width, geometry);
              const dimensionsEqual = old.canvas.width === next.canvas.width && old.canvas.height === next.canvas.height;
              const histogramEqual = JSON.stringify(old.histogram) === JSON.stringify(next.histogram);
              const stable = priorOldHash === undefined || priorOldHash === oldHash; priorOldHash = oldHash;
              const passed = dimensionsEqual && histogramEqual && stable && diff.differingBytes === 0
                && pair.old!.pngEncodes === 1 && pair.new!.pngEncodes === 0;
              if (!passed) failures++;
              comparisons.push({ repetition, passed, dimensionsEqual, width: old.canvas.width, height: old.canvas.height,
                histogramEqual, repeatStable: stable, oldSha256: oldHash, newSha256: newHash, ...diff });
              finalHistogram = old.histogram;
              bottomTextPixels = textPixels(b, next.canvas.width, geometry);
              if (!clipping && repetition === repeats - 1) { unclipped = b; unclippedHistogram = JSON.stringify(old.histogram); }
              if (clipping && unclipped) changedClippingPixels = difference(unclipped, b, next.canvas.width).differingPixels;
              if (completed === 35 && repetition === repeats - 1) { sample(old.canvas, '#old-sample'); sample(next.canvas, '#new-sample'); }
            } finally { for (const value of Object.values(pair)) if (value) release(value.rendered); }
          }
          const histogramUnaffectedByClipping = !clipping || unclippedHistogram === JSON.stringify(finalHistogram);
          const textPresent = frame === 'none' || bottomTextPixels > 0;
          const clippingEffective = !clipping || changedClippingPixels > 0;
          if (!histogramUnaffectedByClipping || !textPresent || !clippingEffective) failures++;
          rows.push({ input: { width, height, pattern: 'opaque RGB arithmetic pattern with black/white clipping bands' },
            frame: settings, edge, clipping, geometry, warmup, repetitions: repeats,
            old: { milliseconds: times.old, medianMs: median(times.old), nativePNGencodeCounts: counts.old },
            new: { milliseconds: times.new, medianMs: median(times.new), nativePNGencodeCounts: counts.new },
            medianSpeedup: median(times.old) / median(times.new), comparisons,
            histogram: finalHistogram, histogramUnaffectedByClipping, changedClippingPixels, bottomTextPixels, textPresent, clippingEffective,
            textLines: frame === 'none' ? [] : frameTextLayout(settings, metadata, Math.min(width, height)).lines });
          completed++;
        }
      }
      const sourceUnchanged = sourceHash === await hash(new Uint8ClampedArray(output.buffer));
      if (!sourceUnchanged) failures++;
      sources.push({ width, height, originalSha256: sourceHash, sourceUnchanged });
    }
    publish({ status: failures ? 'FAIL' : 'PASS', started, finished: new Date().toISOString(), completedConditions: completed,
      failedChecks: failures, actualCanvas: true, userAgent: navigator.userAgent, devicePixelRatio, visibility: document.visibilityState,
      environment: { colorGamutP3: matchMedia('(color-gamut: p3)').matches, language: navigator.language, hardwareConcurrency: navigator.hardwareConcurrency },
      method: { inputs: 'synthetic opaque RGBA; no WASM rebuild or decoding included', warmupsPerConditionPerPath: 1, repeats,
        order: 'old/new, new/old, old/new', pixelClient: 'one real worker-backed client reused and warmed; startup excluded from timed repeats',
        nativePNGencodeCount: 'actual HTMLCanvasElement.prototype.toBlob calls of image/png, recorded around each path',
        timing: 'wall time includes composition and old PNG encode/decode + neutral PixelClient; excludes evidence readback/hash/JSON',
        equality: 'all output RGBA bytes including frame/text, full histogram bins, repeated stability; no tolerance',
        limitation: 'single browser run; not WebView2, representative-photo color quality, RSS or WASM rendering benchmark' },
      sources, metadata, rows });
  } catch (error) {
    publish({ status: 'ERROR', started, finished: new Date().toISOString(), completedConditions: completed,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error), sources, rows });
  } finally { HTMLCanvasElement.prototype.toBlob = originalToBlob; client.dispose(); button.disabled = diagnose.disabled = false; }
}
function publish(report: { status: string; completedConditions: number; [key: string]: unknown }) {
  const json = JSON.stringify(report, null, 2); result.value = json;
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  download.href = downloadUrl; download.download = `desktop-preview-proof-${Date.now()}.json`; download.hidden = false;
  status.textContent = `${report.status} · ${report.completedConditions}/${report.mode === 'diagnostic' ? 3 : 36} 조건 완료`;
  summary.textContent = JSON.stringify({ status: report.status, completedConditions: report.completedConditions,
    failedChecks: report.failedChecks, actualCanvas: report.actualCanvas, userAgent: report.userAgent,
    error: report.error, downloadFilename: download.download }, null, 2);
}
button.addEventListener('click', () => { void run(); });
status.textContent = '준비됨 · 전체 검사 실행 버튼을 누르세요.';


// Isolate the browser source type, transform and pixel writeback without changing production code.
async function diagnoseStages() {
  button.disabled = diagnose.disabled = true;
  const client = new PixelClient(), rows: unknown[] = [];
  try {
    await document.fonts.ready;
    for (const [width, height, edge] of [[96, 64, 2048], [1280, 720, 1280], [2048, 1536, 1280]]) {
      const output = pattern(width, height), settings: FrameSettings = { frame: 'white', frameWidth: 6,
        caption: '한글 문구 · 빛과 그림자의 기록', captionFont: 'sans', captionSize: 100, captionAlign: 'center',
        captureFields: ['date', 'camera', 'lens', 'settings'], filmName: '합성 검증' };
      const edit = nativeFrameEdit(settings), geometry = frameGeometry(width, height, edit, edge, metadata);
      const baseline = await oldPath(output, settings, edge, false, client), expected = pixels(baseline.canvas);
      release(baseline);
      const raw = document.createElement('canvas'), software = document.createElement('canvas');
      raw.width = software.width = width; raw.height = software.height = height;
      raw.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(output.buffer), width, height), 0, 0);
      software.getContext('2d', { willReadFrequently: true })!.putImageData(new ImageData(new Uint8ClampedArray(output.buffer), width, height), 0, 0);
      const url = URL.createObjectURL(await canvasBlob(raw)), image = await loadImage(url);
      const variants: unknown[] = [];
      try {
        const variantsToRun = [
          { name: 'canvas-direct-conditionalPut', source: raw, transform: false, put: false },
          { name: 'canvas-direct-alwaysPut', source: raw, transform: false, put: true },
          { name: 'canvas-transformed-alwaysPut', source: raw, transform: true, put: true },
          { name: 'softwareCanvas-transformed-alwaysPut', source: software, transform: true, put: true },
          { name: 'softwareCanvas-direct-conditionalPut', source: software, transform: false, put: false },
          { name: 'image-direct-alwaysPut', source: image, transform: false, put: true },
          { name: 'image-transformed-alwaysPut', source: image, transform: true, put: true },
        ];
        for (const variant of variantsToRun) {
          const canvas = document.createElement('canvas'); canvas.width = geometry.width; canvas.height = geometry.height;
          const context = canvas.getContext('2d', { willReadFrequently: true })!;
          try {
            context.fillStyle = frameBackgroundColor(edit); context.fillRect(0, 0, canvas.width, canvas.height);
            const { x, y, imageWidth: w, imageHeight: h } = geometry;
            if (variant.transform) {
              context.save(); context.translate(x + w / 2, y + h / 2); context.scale(1, 1); context.rotate(0);
              context.drawImage(variant.source, 0, 0, width, height, -w / 2, -h / 2, w, h); context.restore();
            } else context.drawImage(variant.source, 0, 0, width, height, x, y, w, h);
            const photo = context.getImageData(x, y, w, h); histogram(photo.data);
            if (variant.put) context.putImageData(photo, x, y);
            await paintBasicDecorations(context, geometry, width, height, edit, metadata);
            const actual = pixels(canvas);
            variants.push({ name: variant.name, ...difference(expected, actual, canvas.width, geometry), sha256: await hash(actual) });
          } finally { canvas.width = canvas.height = 0; }
        }
        rows.push({ width, height, edge, geometry, baselineSha256: await hash(expected), variants });
      } finally { URL.revokeObjectURL(url); image.src = ''; raw.width = raw.height = software.width = software.height = 0; }
    }
    publish({ status: 'DIAGNOSTIC', mode: 'diagnostic', completedConditions: rows.length, actualCanvas: true,
      userAgent: navigator.userAgent, finished: new Date().toISOString(), method: 'All variants use actual Canvas and the same production paintBasicDecorations; no clipping; unchanged production files', rows });
  } catch (error) { publish({ status: 'ERROR', mode: 'diagnostic', completedConditions: rows.length, error: String(error), rows }); }
  finally { client.dispose(); button.disabled = diagnose.disabled = false; }
}
diagnose.addEventListener('click', () => { void diagnoseStages(); });
