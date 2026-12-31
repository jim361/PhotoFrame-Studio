import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Check, LoaderCircle, Minus, Move, PanelBottom, PanelsRightBottom, Plus, RotateCcw, SplitSquareHorizontal } from 'lucide-react';
import { canvasPrintSourceSize, frameGeometry, loadImage, renderPhoto, snapshotPhotoForRender } from './editor';
import type { Photo, Edit, NativeEdit } from './editor';
import { LatestTask, Superseded } from './latestTask';
import { panLimit, wheelStep, zoomAround, zoomStep, type PreviewCommand } from './editorShortcuts.ts';
import { PixelClient } from './pixelClient';
import HistogramPanel from './HistogramPanel';
import type { Histogram } from './histogram';
import MaskOverlay from './MaskOverlay';
import { NativePhotoRenderer, copyFrame, nativeFrameEdit } from './nativePhoto';
import NativeMaskOverlay from './NativeMaskOverlay';
import PixelInspector from './PixelInspector';
import { detailSize, detailUnavailable } from './pixelViewport';
import { histogram, showClipping } from './histogram';
import { maskPreviewPhoto } from './previewPhoto.ts';
import { PhotoSourceError, sourceError } from './sourceError.ts';
import NativeBrushOverlay from './NativeBrushOverlay';
import type { BrushTool } from './brushTool';
import type { BrushBinding } from './NativeBrushOverlay';
import { usesSolverLayout } from './frame-ui/settings.ts';
import { framePreviewEdgeLimit } from './frame-ui/geometry.ts';
import type { ProcessingRuntime } from './nativeRuntime.ts';
import type { FooterRect } from './frame-ui/footerSnap.ts';
import type { FramePreviewCapture } from './frame-ui/previewCapture.ts';
import { frameFooterBounds, frameMatteBounds } from './previewFrameInspection.ts';
import { frameOutputPixels, hasFrameOutputColors } from './frame-ui/output.ts';
import PreviewFrameDetail from './PreviewFrameDetail';
import './preview-frame-inspection.css';

type Props = {
  logoRevision?: number;
  photo: Photo; before: boolean; setBefore: (value: boolean) => void;
  zoom: number; setZoom: (value: number) => void;
  shortcutRef?: { current: ((command: PreviewCommand) => void) | null };
  shortcutsDisabled?: boolean;
  toolsHidden: boolean; toggleTools: () => void;
  relink: () => void; relinking: boolean;
  maskOverlay: boolean; update: (patch: Partial<Edit>) => void;
  updateNative: (patch: Partial<NativeEdit>, expected?: Photo) => boolean; nativeMaskId: number | null;
  brush: BrushTool; brushError: (message: string) => void;
  nativeRenderer: NativePhotoRenderer; runtime: ProcessingRuntime; paused: boolean;
  trial?: ReactNode;
  trialBase?: Photo;
  trialName?: string;
  readPreview?: { current: ((photo: Photo) => string | undefined) | null };
  onBrightnessSample?: (photo: Photo, histogram: Histogram) => void;
  onFrameCapture?: (sample: { photo: Photo; capture: FramePreviewCapture }) => void;
  footerEditing?: boolean;
  toggleFooterEditing?: () => void;
  footerOverlay?: (layoutReady: boolean, crop?: FooterRect) => ReactNode;
};

type Job = { image?: HTMLImageElement; photo: Photo; before: boolean; clipping: boolean; detail: boolean; measureBrightness: boolean; previewEdge?: number;
  capture?: FramePreviewCapture; captureFrame: boolean };
type Rendered = { canvas?: HTMLCanvasElement; pixels?: ImageData; histogram: Histogram; preLookHistogram?: Histogram; backend: string; milliseconds: number; warnings?: string[]; geometry?: ReturnType<typeof frameGeometry>; output?: { width: number; height: number } };

async function renderDetailPreview(job: Job, native: NativePhotoRenderer, client: PixelClient): Promise<Rendered> {
  const started = performance.now(), expected = detailSize(job.photo);
  let pixels: ImageData, preLookHistogram: Histogram | undefined;
  if (job.photo.engine === 'lightcraft') {
    const output = await native.detail(job.photo, job.before, job.measureBrightness);
    preLookHistogram = output.preLookHistogram;
    pixels = new ImageData(new Uint8ClampedArray(output.buffer), output.width, output.height);
  } else {
    native.stop();
    const original = await loadImage(job.photo.original?.src ?? job.photo.src).catch(sourceError);
    try {
      const rendered = await renderPhoto(original, { ...job.photo.edit, frame: 'none', frameOutput: undefined }, 8192, job.before, job.photo.metadata, client);
      preLookHistogram = rendered.preLookHistogram;
      try { pixels = rendered.canvas.getContext('2d')!.getImageData(0, 0, rendered.canvas.width, rendered.canvas.height); }
      finally { rendered.canvas.width = rendered.canvas.height = 0; }
    } finally { original.src = ''; }
  }
  if (pixels.width !== expected.width || pixels.height !== expected.height) throw new Error('원배율 크기를 확인하지 못했습니다. 화면 맞춤으로 확인해 주세요.');
  const distribution = histogram(pixels.data);
  if (job.clipping) showClipping(pixels.data);
  return { pixels, histogram: distribution, preLookHistogram, backend: 'detail', milliseconds: performance.now() - started };
}

async function renderFitPreview(job: Job, native: NativePhotoRenderer, client: PixelClient): Promise<Rendered> {
  if (job.photo.engine === 'lightcraft') return native.render(job.photo, job.before, job.clipping, 1280, 1280, job.measureBrightness, job.previewEdge, false, job.capture);
  native.stop();
  if (!job.image) throw new Error('사진 원본을 준비하지 못했습니다.');
  return renderPhoto(job.image, job.photo.edit, 1280, job.before, job.photo.metadata, client, job.clipping, job.previewEdge,
    job.capture, canvasPrintSourceSize(job.photo));
}

function previewFrameGeometry(photo: Photo, width: number, height: number) {
  const edit = photo.engine === 'lightcraft' ? nativeFrameEdit(photo.edit) : photo.edit;
  return frameGeometry(width, height, edit, 1280, photo.metadata);
}

function previewMatteBounds(geometry: ReturnType<typeof frameGeometry>, input: Job) {
  const output = input.photo.edit.frameOutput;
  if (!output) return;
  if (output.mode === 'matte' && output.inner && !('innerFrame' in geometry) && hasFrameOutputColors(output.inner)) {
    // Basic geometry records the original card, which can be smaller than the sheet inside a second matte.
    const photo = input.photo;
    const edit = photo.engine === 'lightcraft' ? nativeFrameEdit(photo.edit) : photo.edit;
    const size = photo.engine === 'lightcraft' ? detailSize(photo) : canvasPrintSourceSize(photo) ??
      { width: input.image?.naturalWidth || photo.width, height: input.image?.naturalHeight || photo.height };
    try {
      const inner = output.inner.mode === 'print' ? frameOutputPixels(output.inner)
        : frameGeometry(size.width, size.height, { ...edit, frameOutput: output.inner }, Infinity, photo.metadata);
      const scale = Math.min(1, geometry.width / inner.width, geometry.height / inner.height);
      const width = inner.width * scale, height = inner.height * scale;
      return frameMatteBounds(geometry, { x: (geometry.width - width) / 2, y: (geometry.height - height) / 2, width, height });
    } catch { /* The preview still has a painted card if an unrestricted inner sheet exceeds the size limit. */ }
  }
  return frameMatteBounds(geometry);
}

export default function Preview({ logoRevision, photo, before, setBefore, zoom, setZoom, shortcutRef, shortcutsDisabled, toolsHidden, toggleTools, relink, relinking, maskOverlay, update, updateNative, nativeMaskId, nativeRenderer, runtime, paused, brush, brushError, trial, trialBase, trialName, readPreview, onBrightnessSample, onFrameCapture, footerEditing, toggleFooterEditing, footerOverlay }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const photoArea = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const footerDetailId = useId();
  const [footerExpanded, setFooterExpanded] = useState(() => {
    try { return localStorage.getItem('photoframe-footer-expanded') === 'on'; }
    catch { return false; }
  });
  function toggleFooter() {
    setFooterExpanded(!footerExpanded);
    try { localStorage.setItem('photoframe-footer-expanded', footerExpanded ? 'off' : 'on'); }
    catch { /* The current session still keeps the user's choice. */ }
  }
  const [insideOnly, setInsideOnly] = useState(false);
  const [area, setArea] = useState(() => ({ width: 700, height: 500, ratio: globalThis.devicePixelRatio || 1 }));
  const [source, setSource] = useState<{ src: string; image?: HTMLImageElement } | null>(null);
  const [renderLayout, setRenderLayout] = useState<{ view: string; layout: string; geometry: ReturnType<typeof frameGeometry>;
    raster: { width: number; height: number }; matte: ReturnType<typeof frameMatteBounds> } | null>(null);
  const [renderError, setError] = useState<Error | null>(null);
  const [fatalRenderError, setFatalRenderError] = useState<Error | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [distribution, setDistribution] = useState<Histogram | null>(null);
  const [clipping, setClipping] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [renderInfo, setRenderInfo] = useState('');
  const [frameWarnings, setFrameWarnings] = useState<string[]>([]);
  const [detail, setDetail] = useState(false);
  useEffect(() => {
    if (footerEditing) { setDetail(false); setClipping(false); }
  }, [footerEditing]);
  const [detailResult, setDetailPixels] = useState<{ id: string; src: string; pixels: ImageData } | null>(null);
  const detailPixels = detailResult?.id === photo.id && detailResult.src === (photo.original?.src ?? photo.src) ? detailResult.pixels : null;
  const detailReason = detailUnavailable(photo), detailActive = detail && !detailReason;
  const previewPhoto = useMemo(() => maskPreviewPhoto(photo, maskOverlay || brush.active, before, detailActive), [photo, maskOverlay, brush.active, before, detailActive]);
  const fullPhotoMask = previewPhoto !== photo;
  const renderer = useRef<LatestTask<Job, Rendered> | null>(null);
  const paintedFit = useRef<{ input: Job; canvas: HTMLCanvasElement } | null>(null);
  // A small, on-demand proof does not start a second decode or retain the original pixels.
  useLayoutEffect(() => {
    if (!readPreview) return;
    readPreview.current = requested => {
      const painted = paintedFit.current;
      if (!painted || painted.input.photo !== requested || painted.input.before || painted.input.clipping || painted.input.detail) return;
      const { canvas } = painted;
      if (!canvas.width || !canvas.height) return;
      const proof = document.createElement('canvas');
      try {
        const scale = Math.min(1, 448 / Math.max(canvas.width, canvas.height));
        proof.width = Math.max(1, Math.round(canvas.width * scale));
        proof.height = Math.max(1, Math.round(canvas.height * scale));
        const ctx = proof.getContext('2d');
        if (!ctx) return;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(canvas, 0, 0, proof.width, proof.height);
        return proof.toDataURL('image/jpeg', .92);
      } catch { return; }
      finally { proof.width = proof.height = 0; }
    };
    return () => { readPreview.current = null; };
  }, [readPreview]);
  const reference = useRef<HTMLCanvasElement>(null);
  const [referencePhoto, setReferencePhoto] = useState<Photo>();
  const [compareBoth, setCompareBoth] = useState(true);
  // Hold one fitted, already painted result for the duration of this look trial.
  // A stale preview must never be presented as the current photo.
  useLayoutEffect(() => {
    const previous = paintedFit.current;
    const target = reference.current;
    if (!trialBase || !target || !previous || previous.input.photo !== trialBase ||
      previous.input.before || previous.input.clipping || previous.input.detail) {
      setReferencePhoto(undefined);
      return;
    }
    const ctx = target.getContext('2d');
    if (!ctx || !previous.canvas.width || !previous.canvas.height) return;
    const scale = Math.min(1, 1280 / Math.max(previous.canvas.width, previous.canvas.height));
    target.width = Math.round(previous.canvas.width * scale);
    target.height = Math.round(previous.canvas.height * scale);
    ctx.drawImage(previous.canvas, 0, 0, target.width, target.height);
    setReferencePhoto(trialBase);
    return () => { target.width = target.height = 0; };
  }, [trialBase]);
  const sourceKey = photo.engine === 'lightcraft' ? photo.original?.src ?? photo.src : photo.src;
  useLayoutEffect(() => {
    if (paused) { setRendering(false); return; }
    const client = new PixelClient();
    const native = nativeRenderer;
    const queue = new LatestTask<Job, Rendered>(
      job => job.detail ? renderDetailPreview(job, native, client) : renderFitPreview(job, native, client),
      result => { if (result.canvas) result.canvas.width = result.canvas.height = 0; },
    );
    renderer.current = queue;
    return () => { queue.dispose(); client.dispose(); native.stop(); renderer.current = null; };
  }, [nativeRenderer, paused, detailActive, photo.id, sourceKey]);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef({ distance: 0, zoom: 1 });
  const viewKey = JSON.stringify([photo.id, photo.src, photo.original?.src, photo.engine, runtime,
    photo.edit.frame, previewPhoto.edit.frame, before, clipping, detailActive, maskOverlay, brush.active]);
  const layoutKey = JSON.stringify([copyFrame(previewPhoto.edit), previewPhoto.metadata,
    previewPhoto.engine === 'lightcraft' ? previewPhoto.edit.native.composition : previewPhoto.edit.geometry]);
  const paintedLayout = source?.src === sourceKey && renderLayout?.view === viewKey ? renderLayout : null;
  const layoutReady = paintedLayout?.layout === layoutKey;
  let estimatedGeometry: ReturnType<typeof frameGeometry> | undefined;
  let geometryError: Error | undefined;
  if (!detailActive && !layoutReady && !usesSolverLayout(previewPhoto.edit)) {
    try {
      const size = previewPhoto.engine === 'lightcraft' ? previewPhoto : canvasPrintSourceSize(previewPhoto) ?? previewPhoto;
      estimatedGeometry = previewFrameGeometry(previewPhoto, size.width, size.height);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '프레임 크기를 계산할 수 없습니다.';
      geometryError = new Error(message + ' 프레임 설정을 확인해 주세요.', { cause: reason });
    }
  }
  const error = (photo.engine === 'lightcraft' ? fatalRenderError : null) ?? geometryError ?? renderError;
  const geometryFailed = !!geometryError;
  const visibleLayout = !error && !detailActive ? paintedLayout : null;
  const geometry = visibleLayout?.geometry ?? estimatedGeometry;
  const output = previewPhoto.edit.frameOutput;
  const matte = visibleLayout ? visibleLayout.matte : estimatedGeometry && output && !error && !detailActive
    ? frameMatteBounds(estimatedGeometry) : undefined;
  const outputRatio = output && output.mode !== 'print' ? `${output.width}:${output.height}` : undefined;
  const matteLabel = matte && geometry
    ? `출력 여백 합계 · 가로 ${(100 * (1 - matte.width / geometry.width)).toFixed(1)}% · 세로 ${(100 * (1 - matte.height / geometry.height)).toFixed(1)}%`
    : undefined;
  const margin = matte && geometry && (geometry.width - matte.width > geometry.height - matte.height
    ? `좌우 여백 ${Math.round(100 * (1 - matte.width / geometry.width))}%`
    : `상하 여백 ${Math.round(100 * (1 - matte.height / geometry.height))}%`);
  const zoomLabel = detailActive || zoom === 1 ? '맞춤' : `×${Number(zoom.toFixed(2))}`;
  const inside = insideOnly ? matte : undefined;
  const footer = useMemo(() => visibleLayout && frameFooterBounds(visibleLayout.geometry), [visibleLayout]);
  const canExpandFooter = !error && !detailActive && previewPhoto.edit.frame !== 'none' &&
    previewPhoto.edit.frame !== 'vertical-band' && (!visibleLayout || !!footer);
  const showFooter = canExpandFooter && footerExpanded;
  const showHandles = !error && !before && !clipping && !paused && !detailActive;
  const brushBinding: BrushBinding | undefined = photo.engine === 'lightcraft' && !before && !error && !paused
    && (brush.active || maskOverlay && photo.edit.native.masks?.some(m => m.id === nativeMaskId && m.shape.kind === 'brush'))
    ? { photo, tool: brush, selected: nativeMaskId, showMask: maskOverlay, commit: updateNative, error: brushError } : undefined;
  const stagePadding = Math.min(40, Math.max(16, Math.min(area.width, area.height) * 0.1));
  const fitBounds = inside ?? geometry;
  const canCompare = !!trialBase && trialBase === referencePhoto && !error && !detailActive && !inside && !clipping && zoom === 1;
  const paired = canCompare && compareBoth;
  const availableWidth = paired ? (area.width - 16) / 2 : area.width;
  const fit = fitBounds ? Math.max(0.01, Math.min((availableWidth - stagePadding) / fitBounds.width, (area.height - stagePadding) / fitBounds.height)) : 1;
  const width = (geometry?.width ?? 0) * fit, height = (geometry?.height ?? 0) * fit;
  const innerOffsetX = inside ? (width / 2 - (inside.x + inside.width / 2) * fit) * zoom : 0;
  const innerOffsetY = inside ? (height / 2 - (inside.y + inside.height / 2) * fit) * zoom : 0;
  const clipPath = inside ? `inset(${inside.y * fit}px ${width - (inside.x + inside.width) * fit}px ${height - (inside.y + inside.height) * fit}px ${inside.x * fit}px)` : undefined;
  // Round to 128px steps so resizing or a pinch does not request a new buffer for every pixel.
  const displayEdge = Math.min(framePreviewEdgeLimit, Math.ceil(Math.max(width, height) * zoom * area.ratio / 128) * 128);
  const previewEdge = geometry && previewPhoto.edit.frame !== 'none' && displayEdge > Math.max(geometry.width, geometry.height) ? displayEdge : undefined;
  const captureFrame = !!onFrameCapture && !before && !clipping && !detailActive;
  const input: Job = useMemo(() => ({ image: source?.image, photo: previewPhoto, before, clipping,
    detail: detailActive, measureBrightness: !!onBrightnessSample, previewEdge, captureFrame }),
  [source, previewPhoto, before, clipping, detailActive, logoRevision, onBrightnessSample, previewEdge, nativeRenderer, runtime, captureFrame]);
  const maskStyle = geometry && { left: geometry.x * fit, top: geometry.y * fit, width: geometry.imageWidth * fit, height: geometry.imageHeight * fit };
  const fittedWidth = (fitBounds?.width ?? 0) * fit, fittedHeight = (fitBounds?.height ?? 0) * fit;
  const maxPanX = panLimit(fittedWidth, area.width, zoom);
  const maxPanY = panLimit(fittedHeight, area.height, zoom);

  useEffect(() => {
    setPan(current => {
      const x = Math.max(-maxPanX, Math.min(maxPanX, current.x));
      const y = Math.max(-maxPanY, Math.min(maxPanY, current.y));
      return x === current.x && y === current.y ? current : { x, y };
    });
  }, [maxPanX, maxPanY]);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setArea({ width: entry.contentRect.width, height: entry.contentRect.height, ratio: globalThis.devicePixelRatio || 1 }));
    if (stageRef.current) observer.observe(stageRef.current);
    let media: MediaQueryList | undefined;
    const watchDpi = () => {
      const ratio = globalThis.devicePixelRatio || 1;
      setArea(current => current.ratio === ratio ? current : { ...current, ratio });
      media?.removeEventListener('change', watchDpi);
      media = globalThis.matchMedia?.(`(resolution: ${ratio}dppx)`);
      media?.addEventListener('change', watchDpi);
    };
    watchDpi();
    return () => { observer.disconnect(); media?.removeEventListener('change', watchDpi); };
  }, []);

  useEffect(() => {
    let canceled = false;
    setError(null);
    setSource(null);
    setDistribution(null);
    setFrameWarnings([]);
    setRenderLayout(null);
    setDetailPixels(null);
    if (photo.engine === 'lightcraft') { setSource({ src: sourceKey }); return; }
    loadImage(photo.src).catch(sourceError).then(image => {
      if (!canceled) setSource({ src: photo.src, image });
    }).catch((reason: Error) => { if (!canceled && !(reason instanceof Superseded)) setError(reason); });
    return () => { canceled = true; };
  }, [photo.id, photo.src, photo.original?.src, photo.engine, sourceKey]);

  useLayoutEffect(() => {
    paintedFit.current = null;
    setRenderLayout(null);
  }, [viewKey, geometryFailed, nativeRenderer]);

  useLayoutEffect(() => {
    if (geometryFailed) { setRendering(false); return; }
    if (paused || !source || source.src !== sourceKey) return;
    // Export releases the preview worker. A fit already painted for this input needs no decode on resume.
    if (paintedFit.current?.input === input && paintedFit.current.canvas === canvasRef.current) return;
    let canceled = false;
    const request = requestAnimationFrame(() => {
      if (!stageRef.current) return;
      setRendering(true);
      if (detailActive) {
        setDetailPixels(null);
        if (canvasRef.current) canvasRef.current.width = canvasRef.current.height = 0;
      }
      const capture: FramePreviewCapture | undefined = input.captureFrame ? { lines: [] } : undefined;
      renderer.current?.request({ ...input, photo: snapshotPhotoForRender(input.photo), capture }).then(result => {
        if (canceled || !stageRef.current) { if (result.canvas) result.canvas.width = result.canvas.height = 0; return; }
        const rendered = result.canvas;
        try {
          const nextGeometry = result.geometry ?? (rendered && !usesSolverLayout(previewPhoto.edit)
            ? previewFrameGeometry(previewPhoto, result.output?.width ?? (input.image?.naturalWidth || previewPhoto.width),
              result.output?.height ?? (input.image?.naturalHeight || previewPhoto.height))
            : undefined);
          // Publish the new pixels, fitted dimensions and measured handles before the same paint.
          flushSync(() => {
            if (rendered) {
              const canvas = canvasRef.current;
              const context = canvas?.getContext('2d', { willReadFrequently: true });
              if (!canvas || !context || !nextGeometry || !rendered.width || !rendered.height) throw new Error('미리보기를 그리지 못했습니다.');
              const sameSize = canvas.width === rendered.width && canvas.height === rendered.height;
              if (canvas.width !== rendered.width) canvas.width = rendered.width;
              if (canvas.height !== rendered.height) canvas.height = rendered.height;
              if (sameSize) context.clearRect(0, 0, canvas.width, canvas.height);
              context.drawImage(rendered, 0, 0);
              if (input.photo.engine === 'lightcraft') paintedFit.current = { input, canvas };
              setRenderLayout({ view: viewKey, layout: layoutKey, geometry: nextGeometry,
                raster: { width: canvas.width, height: canvas.height }, matte: previewMatteBounds(nextGeometry, input) });
            }
            setDetailPixels(result.pixels ? { id: photo.id, src: photo.original?.src ?? photo.src, pixels: result.pixels } : null);
            setError(null);
            setDistribution(result.histogram);
            if (!before && result.preLookHistogram) onBrightnessSample?.(photo, result.preLookHistogram);
            if (capture) {
              const grouped = photo.edit.frame === 'blurred-print'
                ? photo.edit.frameDesign?.studio?.['blurred-print']?.blurBlock
                : photo.edit.frameDesign?.captureBlock;
              if (grouped && capture.footerLayout) capture.footerLayout.captureBlock = true;
              onFrameCapture?.({ photo, capture });
            }
            setFrameWarnings(result.warnings ?? []);
            setRenderInfo(`${result.pixels ? '원배율' : result.output ? '정밀' : result.backend === 'worker' ? '백그라운드' : '기본'} 처리 · ${Math.round(result.milliseconds)}ms`);
            setRendering(false);
          });
        } finally {
          if (rendered) rendered.width = rendered.height = 0;
        }
      }).catch(reason => {
        if (!stageRef.current || reason instanceof Superseded) return;
        // A native session failure outlives the photo and the effect that requested it.
        const fatal = reason instanceof Error && 'fatal' in reason && reason.fatal === true;
        if (fatal) setFatalRenderError(reason);
        if (canceled) return;
        paintedFit.current = null;
        setRenderLayout(null);
        if (!fatal) setError(reason instanceof Error ? reason : new Error('미리보기를 그리지 못했습니다.'));
        if (capture) {
          const error = reason instanceof Error ? reason.message : '미리보기를 그리지 못했습니다.';
          const sample: FramePreviewCapture = { image: capture.image, lines: [], error };
          if (reason instanceof Error && 'footerOverflow' in reason && reason.footerOverflow === true) sample.footerOverflow = true;
          onFrameCapture?.({ photo, capture: sample });
        }
        setDistribution(null);
        setFrameWarnings([]);
        setRendering(false);
      });
    });
    return () => { canceled = true; cancelAnimationFrame(request); };
  }, [source, sourceKey, viewKey, layoutKey, input, photo, before, paused, detailActive, geometryFailed, onBrightnessSample, onFrameCapture]);

  useEffect(() => { if (!detailActive || paused) setDetailPixels(null); }, [detailActive, paused]);

  useEffect(() => {
    setPan({ x: 0, y: 0 });
    pointers.current.clear();
    pinch.current.distance = 0;
  }, [photo.id]);

  const latestZoom = useRef(zoom);
  useLayoutEffect(() => { latestZoom.current = zoom; }, [zoom]);

  function fitPhoto() {
    setDetail(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function changeZoom(step: number, anchor = { x: 0, y: 0 }) {
    if (detailActive || paused || !step) return;
    // Multiple wheel events can arrive before React commits the new scale.
    const from = latestZoom.current;
    const to = Math.max(1, Math.min(4, Math.round((from + step) * 10000) / 10000));
    if (from === to) return;
    latestZoom.current = to;
    const limits = { x: panLimit(fittedWidth, area.width, to), y: panLimit(fittedHeight, area.height, to) };
    setPan(current => zoomAround(current, anchor, from, to, limits));
    setZoom(to);
  }

  function togglePixels() {
    if (detailReason) { brushError(detailReason); return; }
    setDetail(value => !value);
    setError(null);
  }

  useLayoutEffect(() => {
    const stage = stageRef.current!;
    const blocked = () => paused || shortcutsDisabled || pointers.current.size > 0;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.defaultPrevented) return;
      event.preventDefault();
      if (blocked() || event.buttons || detailActive || !visibleLayout) return;
      const bounds = stage.getBoundingClientRect();
      changeZoom(wheelStep(event.deltaY, event.deltaMode), {
        x: event.clientX - bounds.left - bounds.width / 2,
        y: event.clientY - bounds.top - bounds.height / 2,
      });
    };
    stage.addEventListener('wheel', wheel, { passive: false });
    if (shortcutRef) shortcutRef.current = command => {
      if (blocked()) return;
      switch (command) {
        case 'larger': changeZoom(zoomStep); break;
        case 'smaller': changeZoom(-zoomStep); break;
        case 'fit': fitPhoto(); break;
        case 'pixels': togglePixels(); break;
        case 'compare': setBefore(!before); break;
        case 'tools': toggleTools(); break;
      }
    };
    return () => {
      stage.removeEventListener('wheel', wheel);
      if (shortcutRef) shortcutRef.current = null;
    };
  });

  function down(event: PointerEvent<HTMLDivElement>) {
    if (detailActive) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom };
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (pinch.current.distance > 0) setZoom(Math.max(1, Math.min(4, pinch.current.zoom * Math.hypot(a.x - b.x, a.y - b.y) / pinch.current.distance)));
    } else if (zoom > 1) {
      setPan(current => ({
        x: Math.max(-maxPanX, Math.min(maxPanX, current.x + event.clientX - previous.x)),
        y: Math.max(-maxPanY, Math.min(maxPanY, current.y + event.clientY - previous.y)),
      }));
    }
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current.distance = 0;
  }

  return <section className="preview" aria-label="사진 미리보기">
    <div className="preview-meta">
      <span title={photo.name}>{photo.name}</span>
      {trial}
      {margin && <span className="matte-size" title={'현재 구도를 유지하고 바깥 여백으로 비율을 맞춥니다. ' + matteLabel}>{outputRatio && `${outputRatio} · `}{margin}</span>}
      <span title={renderInfo}>{paused ? '파일 처리 중 · 미리보기 대기' : rendering ? '보정 중…'
        : `${photo.original?.width ?? photo.width} × ${photo.original?.height ?? photo.height} px`}</span>
    </div>
    {!geometryFailed && frameWarnings.length > 0 && <p role="status" style={{ margin: '0 16px', color: '#e9c58e', fontSize: 12 }}>{frameWarnings.join(' ')}</p>}
    {fullPhotoMask && <p role="status" style={{ margin: '0 16px', fontSize: 12 }}>마스크 표시 중에는 사진 전체를 표시합니다.</p>}
    {!geometryFailed && <HistogramPanel value={distribution} clipping={clipping} toggle={() => setClipping(value => !value)} />}
    <div className={`photo-stage ${zoom > 1 ? 'is-zoomed' : ''}`} ref={stageRef}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
      onDoubleClick={fitPhoto}>
      {error && <div className="preview-error" role="alert" onPointerDown={event => event.stopPropagation()}>
        <p>{error.message}</p>{error instanceof PhotoSourceError && <>
          <p>같은 사진을 다시 선택하면 보정값과 프레임 설정을 유지합니다.</p>
          <button className="secondary-button" disabled={relinking} onClick={relink}>{relinking ? '연결 중' : '사진 다시 연결'}</button>
        </>}
      </div>}
      <>
        {detailActive && <PixelInspector key={photo.id} pixels={detailPixels} brush={brushBinding} exit={fitPhoto} />}
        {trialBase && <div className="look-reference" hidden={!paired} style={{ width, height }}>
          <canvas ref={reference} role="img" aria-label="현재 적용한 색감" style={{ width: '100%', height: '100%' }} />
          <span className="pair-label">현재 적용</span>
        </div>}
        <div className={`canvas-wrap ${error ? 'canvas-loading' : ''}`} style={{ display: detailActive ? 'none' : undefined, width, height, clipPath,
          transform: `translate(${pan.x + innerOffsetX}px, ${pan.y + innerOffsetY}px) scale(${zoom})` }}>
          <canvas ref={canvasRef} role="img" aria-label={`${photo.name}, ${before ? '보정 전' : '보정 후'} 미리보기`} className={visibleLayout ? '' : 'canvas-loading'} style={{ width: '100%', height: '100%' }} />
          {paired && <span className="pair-label">{rendering ? '보정 중…' : trialName}</span>}
          {showHandles && (zoom <= 1 || footerEditing) && footerOverlay?.(layoutReady)}
          {photo.engine !== 'lightcraft' && maskStyle && !error && !before && maskOverlay && layoutReady && <div className="mask-photo-area" style={maskStyle}><MaskOverlay edit={photo.edit} update={update} /></div>}
          {photo.engine === 'lightcraft' && maskStyle && !error && !before && (maskOverlay || brush.active) && layoutReady && <div ref={photoArea} className="mask-photo-area" style={maskStyle}>
            {!brush.active && <NativeMaskOverlay value={photo.edit.native} onChange={native => updateNative({ native })} width={photo.original?.width ?? photo.width} height={photo.original?.height ?? photo.height} selected={nativeMaskId} />}
          </div>}
        </div>
        {!detailActive && layoutReady && brushBinding && <NativeBrushOverlay {...brushBinding}
          viewKey={JSON.stringify([layoutKey, zoom, pan, area, inside])} viewport={element => {
            const image = photoArea.current!.getBoundingClientRect(), clip = element.getBoundingClientRect();
            return { photo: { left: image.left, top: image.top, width: image.width, height: image.height },
              clip: { left: clip.left, top: clip.top, width: clip.width, height: clip.height } };
          }} />}
        {!error && (detailActive ? !detailPixels : !visibleLayout) && <span className="preview-loading"><LoaderCircle className="spin" size={20} /> {detailActive ? '원배율 계산 중' : '사진 준비 중'}</span>}
        {before && <span className="before-label">보정 전{detailActive ? '' : ' · 프레임 유지'}</span>}
      </>
      {(zoom > 1 || detailActive) && <span className="stage-corner">{brushBinding?.tool.active ? '브러시로 그리기 · 사진 이동은 부분 보정 패널에서 선택' : detailActive ? '원배율 고정 · 드래그·방향키로 이동 · Esc 맞춤' : '드래그로 이동 · 두 번 클릭해 맞춤'}</span>}
      {photo.credit && <a className="sample-credit" href={photo.credit.url} target="_blank" rel="noreferrer" title={photo.credit.label} onPointerDown={event => event.stopPropagation()}>샘플 출처 ↗</a>}
    </div>
    {showFooter && <PreviewFrameDetail id={footerDetailId} source={canvasRef} frame={visibleLayout?.geometry}
      footer={footer ?? undefined} raster={visibleLayout?.raster} display={{ width: width * zoom, height: height * zoom }}
      overlay={showHandles && footerEditing && footerOverlay ? crop => footerOverlay(layoutReady, crop) : undefined} />}
    <div className="preview-toolbar">
      <button className={`compare-button ${before ? 'active' : ''}`} aria-label="보정 전·후 전환" title={'보정 전·후 전환 (₩ 또는 \\)'} aria-keyshortcuts={'\\'} aria-pressed={before} onClick={() => setBefore(!before)}><SplitSquareHorizontal size={16} /><span>{before ? '보정 전' : '비교'}</span></button>
      {canCompare && <button type="button" className="preview-frame-detail-toggle preview-pair-toggle" aria-pressed={paired}
        onClick={() => setCompareBoth(value => !value)}>나란히 보기</button>}
      {toggleFooterEditing && <button type="button" className="preview-footer-toggle" aria-pressed={!!footerEditing}
        title="글자·로고·컬러 팔레트 위치 편집" disabled={paused} onClick={toggleFooterEditing}>
        {footerEditing ? <Check size={16} aria-hidden="true" /> : <Move size={16} aria-hidden="true" />}
        {footerEditing ? '배치 완료' : '글·로고 배치'}
      </button>}
      {canExpandFooter && <button type="button" className="preview-frame-detail-toggle"
        aria-pressed={showFooter} aria-controls={showFooter ? footerDetailId : undefined} onClick={toggleFooter}>
        <PanelBottom size={16} aria-hidden="true" />{showFooter ? '하단 닫기' : '하단 확대'}
      </button>}
      {matte && <div className="preview-frame-views" role="group" aria-label="출력 매트 미리보기">
        <button type="button" title={matteLabel} aria-pressed={!insideOnly} onClick={() => setInsideOnly(false)}>전체 보기</button>
        <button type="button" aria-pressed={insideOnly} onClick={() => setInsideOnly(true)}>인화 영역</button>
      </div>}
      <div className="zoom-controls" role="group" aria-label="미리보기 배율" title="Ctrl + 휠로 확대·축소">
        <button aria-label="축소" aria-keyshortcuts="Control+-" title="축소 (Ctrl+−)" disabled={paused || detailActive || zoom <= 1} onClick={() => changeZoom(-zoomStep)}><Minus size={16} /></button>
        <button type="button" className="zoom-fit" aria-label="화면에 맞추기" aria-keyshortcuts="Control+0"
          aria-description={detailActive ? '사진 원배율' : zoomLabel} title="화면에 맞추기 (Ctrl+0)" onClick={fitPhoto}>
          {zoomLabel}{!detailActive && zoom > 1 && <RotateCcw size={13} aria-hidden="true" />}
        </button>
        <button aria-label="확대" aria-keyshortcuts="Control+Plus Control+=" title="확대 (Ctrl++)" disabled={paused || detailActive || zoom >= 4} onClick={() => changeZoom(zoomStep)}><Plus size={16} /></button>
        <button className="zoom-pixels" aria-label="원배율 1:1" aria-keyshortcuts="Control+1" aria-pressed={detailActive} disabled={!!detailReason || paused}
          title={detailReason || '원배율로 사진만 보기 (Ctrl+1)'} onClick={togglePixels}><span>사진</span>1:1</button>
      </div>
      <button className="preview-toggle" aria-keyshortcuts="F" title={toolsHidden ? '편집 도구 다시 보기 (F)' : '도구 접고 사진 크게 보기 (F)'} aria-label={toolsHidden ? '편집 도구 다시 보기' : '도구 접고 사진 크게 보기'} aria-pressed={toolsHidden} onClick={toggleTools}>
        <PanelsRightBottom size={17} aria-hidden="true" /><span>{toolsHidden ? '도구 표시' : '도구 숨김'}</span>
      </button>
    </div>
  </section>;
}
