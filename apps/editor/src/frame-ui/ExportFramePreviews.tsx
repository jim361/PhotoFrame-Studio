import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { canvasPrintSourceSize, loadImage, renderPhoto } from '../editor';
import type { Photo } from '../editor';
import type { ExportIssue } from '../frameExportPreflight';
import { NativePhotoRenderer } from '../nativePhoto';
import { PixelClient } from '../pixelClient';

const thumbnailEdge = 224;
const inspectionEdge = 1024;
// Bound the inspection canvas independently of large print jobs.
const fullInspectionLimit = 4096;

type Props = {
  photos: Photo[];
  issues: ReadonlyMap<string, ExportIssue>;
  maxEdge?: number;
  dimensions?: ReadonlyMap<string, { width: number; height: number }>;
  signal: AbortSignal;
  pendingRender: RefObject<Promise<void> | null>;
};

export default function ExportFramePreviews({ photos, issues, dimensions, maxEdge, signal, pendingRender }: Props) {
  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const completed = useRef(new Map<string, string | null>());
  const zoom = useRef<HTMLDialogElement>(null);
  const zoomCanvas = useRef<HTMLCanvasElement>(null);
  const zoomStage = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const [results, setResults] = useState(() => new Map<string, string | null>());
  const [zoomId, setZoomId] = useState<string | null>(null);
  const [zoomResult, setZoomResult] = useState<string | null>();
  const [fullSize, setFullSize] = useState(false);
  const viewable = photos.filter(photo => !issues.has(photo.id));
  const zoomIndex = viewable.findIndex(photo => photo.id === zoomId);
  const zoomPhoto = viewable[zoomIndex];
  const zoomOpen = !!zoomPhoto;
  const expected = zoomPhoto && dimensions?.get(zoomPhoto.id);
  const requestedEdge = expected && Math.max(expected.width, expected.height);
  const fullEdge = requestedEdge ? Math.min(fullInspectionLimit, Math.max(inspectionEdge, requestedEdge)) : inspectionEdge;
  const reduced = requestedEdge && requestedEdge > fullEdge;
  const edge = zoomPhoto ? (fullSize ? fullEdge : inspectionEdge) : thumbnailEdge;
  useLayoutEffect(() => {
    const stage = zoomStage.current;
    if (!stage || !fullSize || zoomResult !== null) return;
    stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2;
    stage.scrollTop = zoomPhoto?.edit.frame === 'split-signature' || zoomPhoto?.edit.frame === 'exif-bar'
      ? stage.scrollHeight : (stage.scrollHeight - stage.clientHeight) / 2;
  }, [zoomPhoto, fullSize, zoomResult]);

  useLayoutEffect(() => {
    if (!zoomOpen) { setZoomId(null); return; }
    const element = zoom.current!;
    element.showModal();
    return () => {
      element.close();
      if (!signal.aborted && returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
    };
  }, [zoomOpen, signal]);

  useLayoutEffect(() => {
    if (signal.aborted) return;
    const thumbnails = Array.from(canvases.current.values());
    const clearThumbnails = () => { for (const canvas of thumbnails) canvas.width = canvas.height = 0; };
    completed.current.clear();
    setResults(new Map());
    signal.addEventListener('abort', clearThumbnails, { once: true });
    return () => { signal.removeEventListener('abort', clearThumbnails); clearThumbnails(); };
  }, [photos, issues, maxEdge, signal]);

  useLayoutEffect(() => {
    if (signal.aborted) return;
    const requested = zoomPhoto ? [zoomPhoto]
      : photos.filter(photo => !issues.has(photo.id) && !completed.current.has(photo.id));
    if (!requested.length) return;
    const zoomTarget = zoomCanvas.current;
    const frameEdge = Math.min(edge, maxEdge ?? Infinity);
    const previewEdge = zoomPhoto ? edge : undefined;
    if (zoomPhoto) {
      setZoomResult(undefined);
      if (zoomStage.current) zoomStage.current.scrollTop = 0;
    }
    let stale = false;
    let native: NativePhotoRenderer | undefined, pixels: PixelClient | undefined;
    function stop() {
      if (stale) return;
      stale = true;
      native?.stop(); pixels?.dispose();
      if (zoomTarget) zoomTarget.width = zoomTarget.height = 0;
    }
    signal.addEventListener('abort', stop, { once: true });

    async function renderPhotos(previous: Promise<void> | null) {
      // Let the previous decode and Canvas cleanup settle before allocating another renderer.
      await previous;
      for (const photo of requested) {
        if (stale) return;
        let canvas: HTMLCanvasElement | undefined, error: string | null = null;
        try {
          if (photo.engine === 'lightcraft') {
            const renderer = (native = new NativePhotoRenderer());
            try { ({ canvas } = await renderer.render(photo, false, false, edge, frameEdge, false, previewEdge)); }
            finally {
              if (!stale) renderer.stop();
              native = undefined;
            }
          } else {
            const image = await loadImage(photo.original?.src ?? photo.src);
            if (stale) return;
            ({ canvas } = await renderPhoto(image, photo.edit, frameEdge, false, photo.metadata, pixels ??= new PixelClient(),
              false, previewEdge, undefined, canvasPrintSourceSize(photo)));
          }
          if (stale) return;
          const target = zoomPhoto ? zoomTarget : canvases.current.get(photo.id);
          if (!target) return;
          target.width = canvas.width; target.height = canvas.height;
          const context = target.getContext('2d');
          if (!context) throw new Error('미리보기 화면을 열 수 없습니다.');
          context.drawImage(canvas, 0, 0);
        } catch (reason) {
          error = reason instanceof Error && reason.message ? reason.message : '프레임 미리보기를 그리지 못했습니다.';
        } finally {
          if (canvas) canvas.width = canvas.height = 0;
        }
        if (stale) return;
        if (zoomPhoto) setZoomResult(error);
        else {
          completed.current.set(photo.id, error);
          setResults(new Map(completed.current));
        }
      }
      pixels?.dispose(); pixels = undefined;
    }
    const settled = renderPhotos(pendingRender.current).then(() => {}, () => {});
    pendingRender.current = settled;
    void settled.then(() => { if (pendingRender.current === settled) pendingRender.current = null; });
    return () => { signal.removeEventListener('abort', stop); stop(); };
  }, [photos, issues, maxEdge, signal, pendingRender, zoomPhoto, edge]);

  function step(offset: number) {
    const photo = viewable[zoomIndex + offset];
    if (photo) setZoomId(photo.id);
  }

  return <><ul className="export-frame-grid" aria-label="선택한 사진 프레임 미리보기" aria-busy={!zoomOpen && results.size + issues.size < photos.length}>
    {photos.map(photo => {
      const issue = issues.get(photo.id);
      const error = issue ? '출력 제한' : results.get(photo.id);
      return <li key={photo.id}>
        <button type="button" className="export-frame-card" disabled={!!issue} data-output-blocked={issue ? true : undefined}
          aria-haspopup={issue ? undefined : 'dialog'} aria-label={`${photo.name} ${issue ? '출력 제한' : '확대 미리보기'}`}
          onClick={event => { returnFocus.current = event.currentTarget; setFullSize(false); setZoomId(photo.id); }}>
          <span className="export-frame-thumbnail">
            <canvas ref={canvas => { if (canvas) canvases.current.set(photo.id, canvas); else canvases.current.delete(photo.id); }}
              hidden={error !== null} aria-hidden="true" />
            {error !== null && <small>{error ?? '미리보기 준비 중…'}</small>}
          </span>
          <span className="export-frame-name">{photo.name}</span>
        </button>
      </li>;
    })}
  </ul>
    {zoomPhoto && <dialog ref={zoom} className="export-frame-zoom" aria-labelledby="export-frame-zoom-title"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); setZoomId(null); }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault(); event.stopPropagation(); step(event.key === 'ArrowLeft' ? -1 : 1);
      }}>
      <header>
        <h3 id="export-frame-zoom-title">{zoomPhoto.name}</h3>
        <div className="export-frame-zoom-actions">
          <button type="button" className="secondary-button" aria-label="미리보기 100%" aria-pressed={fullSize}
            disabled={zoomResult !== null} onClick={() => setFullSize(value => !value)}>{reduced ? '축소본 100%' : '100%'}</button>
          <button type="button" className="secondary-button" aria-label="확대 미리보기 닫기" onClick={() => setZoomId(null)} autoFocus>닫기</button>
        </div>
      </header>
      <div ref={zoomStage} className="export-frame-zoom-stage" data-full-size={fullSize || undefined} tabIndex={0} aria-label="확대된 프레임" aria-busy={zoomResult === undefined}>
        <canvas ref={zoomCanvas} hidden={zoomResult !== null} role="img" aria-label={`${zoomPhoto.name} 완성 프레임`} />
        {zoomResult !== null && <p role="status">{zoomResult ?? '확대 미리보기 준비 중…'}</p>}
      </div>
      <footer>
        <button type="button" className="secondary-button" aria-disabled={zoomIndex === 0} onClick={() => step(-1)}>이전 사진</button>
        <span aria-live="polite">{zoomIndex + 1} / {viewable.length}장
          {fullSize && zoomResult === null && zoomCanvas.current && ' · ' + (reduced ? '축소본 ' : '') +
            zoomCanvas.current.width + ' × ' + zoomCanvas.current.height + ' px'}</span>
        <button type="button" className="secondary-button" aria-disabled={zoomIndex === viewable.length - 1} onClick={() => step(1)}>다음 사진</button>
      </footer>
    </dialog>}
  </>;
}
