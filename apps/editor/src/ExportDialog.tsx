import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Photo } from './editor';
import { beginOutputBatch, endOutputBatch, openOutputFolder, saveBatchOutput, saveOutput } from './desktopIO';
import type { OutputBatch } from './desktopIO';
import { checkExportCancelled, createExportJobs, executeExportQueue, exceedsImportLimits, exportPixelLimit, isFrame16Export, isFrameExport, exportEdgeLimit, usesLookForPhotoJpeg, validateExportSettings } from './exportQueue';
import type { ExportFormat, ExportJob, ExportSettings } from './exportQueue';
import ExportFramePreviews from './frame-ui/ExportFramePreviews';
import { frameOutputAppearance } from './frame-ui/frameOutputAppearance.ts';
import type { FrameOutputAppearance } from './frame-ui/frameOutputAppearance.ts';
import { frameRatios } from './frame-ui/output';
import type { FrameOutput } from './frame-ui/output';
import { useExportPreflight } from './frameExportPreflight';
import { renderExport } from './renderExport';
import type { NativePhotoRenderer } from './nativePhoto';
import ExportPresetControls from './ExportPresetControls';
import type { ExportRetry } from './useExportRetry';
import './export-dialog.css';

export type { ExportRetry } from './useExportRetry';

type Props = {
  listImage?: (src: string) => string;
  photos: Photo[]; selectedId: string; desktop: boolean; close: () => void;
  initialPhotoIds?: readonly string[];
  previewLook?: string;
  proof?: { image: string; lines: string[] };
  retry?: ExportRetry; rememberRetry?: (retry: ExportRetry | null) => void;
  frameSummary?: { sourceId: string; changed: readonly string[] };
  batchPhotoIds?: readonly string[];
  canStart: () => boolean; busy: (value: boolean) => void; pin: (photos: Photo[]) => () => void;
  download: (blob: Blob, name: string) => void;
  takeCompactPreview?: (photo?: Photo) => NativePhotoRenderer | undefined;
};
type PhotoSelection = { scope: 'current' | 'batch' | 'changed' | 'all' | 'custom'; ids: readonly string[] };
type ExportNotice = { text: string; error?: true };
const statusNames: Record<ExportJob['status'], string> = { pending: '대기', rendering: '사진 처리 중', saving: '파일 기록 중', saved: '완료', failed: '실패', cancelled: '취소', held: '보류' };

function initialSelection({ desktop, selectedId, initialPhotoIds, frameSummary }: Props, batch: string[]): PhotoSelection {
  if (!initialPhotoIds) {
    return desktop && batch.length ? { scope: 'batch', ids: batch } : { scope: 'current', ids: [selectedId] };
  }
  const matches = (group: readonly string[]) => group.length === initialPhotoIds.length && group.every(id => initialPhotoIds.includes(id));
  if (frameSummary && matches(frameSummary.changed)) return { scope: 'changed', ids: initialPhotoIds };
  return { scope: matches(batch) ? 'batch' : 'custom', ids: initialPhotoIds };
}

// Keep the frame number and extension visible for scans with a shared prefix.
function photoName(name: string) {
  const parts = /^(.+)(.{6}\.[^.]{1,5})$/u.exec(name);
  return parts ? <><span>{parts[1]}</span>{parts[2]}</> : name;
}

function photoJpegSampling(photos: Photo[]) {
  const eligible = photos.filter(photo => photo.engine === 'lightcraft');
  const withLook = eligible.filter(usesLookForPhotoJpeg).length;
  if (!eligible.length) return '';
  if (!withLook) return '룩이 꺼져 있거나 강도가 0이면 색차를 4:4:4로 저장합니다.';
  const active = '룩을 적용한 사진은 JPEG 품질과 인코더에 따라 색차 샘플링이 달라집니다.';
  return withLook === eligible.length ? active : `룩이 꺼져 있거나 강도가 0인 사진은 4:4:4로 저장합니다. ${active}`;
}

function withOuterMatte(photo: Photo, ratio: typeof frameRatios[number], appearance: FrameOutputAppearance): Photo {
  const saved = photo.edit.frameOutput;
  const { color, borderColor } = saved ?? appearance;
  const inner = saved?.mode === 'matte' ? saved.inner
    : photo.edit.frame === 'magazine' ? saved
    : saved?.mode === 'print' ? { mode: saved.mode, widthMm: saved.widthMm, heightMm: saved.heightMm, dpi: saved.dpi }
    : color === undefined && borderColor === undefined ? saved : undefined;
  const frameOutput: FrameOutput = { mode: 'matte', width: ratio.width, height: ratio.height,
    ...(inner && { inner }), ...(saved?.coverAnchor && { coverAnchor: saved.coverAnchor }),
    ...(color !== undefined && { color }), ...(borderColor !== undefined && { borderColor }) };
  const result = { ...photo };
  result.edit = { ...photo.edit, frameOutput };
  return result;
}

function exportProgress(jobs: readonly ExportJob[], running: boolean, cancelling: boolean, notice?: ExportNotice) {
  const remaining = jobs.filter(job => job.status !== 'saved').length;
  const saved = jobs.length - remaining;
  const failed = jobs.filter(job => job.status === 'failed').length;
  const currentJob = jobs.find(job => job.status === 'rendering' || job.status === 'saving');
  const cancelled = jobs.some(job => job.status === 'cancelled');
  const status = cancelling ? '취소 중'
    : notice ? `${notice.error ? '출력 오류: ' : ''}${notice.text}`
    : running ? currentJob ? statusNames[currentJob.status] : jobs.length ? '출력 마무리 중' : '출력 준비 중'
    : cancelled ? '출력 취소됨'
    : failed ? '출력 실패'
    : jobs.length ? '출력 완료' : '';
  const progress = jobs.length ? ` · ${saved}/${jobs.length}장 저장${failed ? ` · ${failed}장 실패` : ''}` : '';
  const retained = cancelling || (!running && remaining > 0) ? ' · 저장된 파일은 유지됩니다.' : '';
  return { remaining, saved, failed, message: status + progress + retained };
}

export default function ExportDialog(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef(true), runningRef = useRef(false), controller = useRef<AbortController | null>(null);
  const release = useRef<(() => void) | null>(null);
  const previewController = useRef<AbortController | null>(null);
  const openInitialPreview = useRef(props.initialPhotoIds !== undefined);
  const pendingFramePreview = useRef<Promise<void> | null>(null);
  const [offer, setOffer] = useState(props.retry);
  const [editingRetry, setEditingRetry] = useState(false);
  const excluded = useRef<number | undefined>(undefined);
  const snapshots = useRef<ExportJob[]>([]), fixedSettings = useRef<ExportSettings | null>(null);
  const batchIds = props.photos.filter(photo => props.batchPhotoIds?.includes(photo.id)).map(photo => photo.id);
  const summary = props.frameSummary;
  const sourceCount = summary && batchIds.includes(summary.sourceId) ? 1 : 0;
  const [{ scope, ids }, setSelection] = useState<PhotoSelection>(initialSelection(props, batchIds));
  const [format, setFormat] = useState<ExportFormat>('frame-png');
  const [includeCapture, setIncludeCapture] = useState(false);
  const [outerRatio, setOuterRatio] = useState('');
  const [size, setSize] = useState('2048'), [custom, setCustom] = useState('3000'), [quality, setQuality] = useState(95);
  const [jobs, setJobs] = useState<ExportJob[]>([]), [running, setRunning] = useState(false), [cancelling, setCancelling] = useState(false);
  const [notice, setNotice] = useState<ExportNotice>();
  const [lastSavedBatch, setLastSavedBatch] = useState<OutputBatch>();
  const [folderError, setFolderError] = useState<{ batchId: string; text: string }>();
  const [previewSignal, setPreviewSignal] = useState<AbortSignal>();
  const framed = isFrameExport(format), frame16 = isFrame16Export(format), frameJpeg = format === 'frame-jpeg';
  const currentPhoto = props.photos.find(photo => photo.id === props.selectedId);
  const reviewingRetry = !running && !editingRetry && jobs.some(job => job.status !== 'saved');
  const chosen = useMemo<Photo[]>(() => {
    // Direct retry renders the pinned snapshot. An edited retry starts from the
    // original workspace values so an export-only matte can be removed again.
    if (reviewingRetry) return jobs.filter(job => job.status !== 'saved').map(job => job.photo);
    const photos = props.photos.filter(photo => ids.includes(photo.id));
    const ratio = framed ? frameRatios.find(option => option.label === outerRatio) : undefined;
    if (!ratio) return photos;
    const appearance = frameOutputAppearance.read();
    return photos.map(photo => withOuterMatte(photo, ratio, appearance));
  }, [props.photos, ids, framed, outerRatio, reviewingRetry, jobs]);
  const maxExportEdge = exportEdgeLimit(format);
  const maxEdge = size === 'original' ? undefined : Number(size === 'custom' ? custom : size);
  const validPreviewEdge = maxEdge === undefined || (Number.isInteger(maxEdge) && maxEdge >= 1 && maxEdge <= maxExportEdge);
  const selectionLocked = running || jobs.length > 0;
  const locked = running || (jobs.length > 0 && !editingRetry);
  const { issues, dimensions, warnings, pending: checking } = useExportPreflight(chosen, format, maxEdge, validPreviewEdge && (!locked || reviewingRetry));
  const blocked = !validPreviewEdge || checking || issues.size > 0;
  const { listImage } = props;
  const proof = !outerRatio && chosen.length === 1 && chosen[0].id === props.selectedId && !previewSignal && !blocked
    ? props.proof : undefined;
  useEffect(() => {
    active.current = true; const element = dialog.current!; element.showModal();
    if (openInitialPreview.current) {
      previewController.current = new AbortController();
      setPreviewSignal(previewController.current.signal);
    }
    return () => {
      active.current = false; previewController.current?.abort(); controller.current?.abort(); element.close();
      // Do not revoke snapshot URLs until an in-flight renderer has settled.
      if (!runningRef.current) { release.current?.(); release.current = null; }
    };
  }, []);
  function hideFramePreviews() {
    if (!previewController.current) return;
    previewController.current.abort(); previewController.current = null;
    setPreviewSignal(undefined);
  }
  function toggleFramePreviews() {
    if (previewController.current) { hideFramePreviews(); return; }
    props.takeCompactPreview?.();
    previewController.current = new AbortController();
    setPreviewSignal(previewController.current.signal);
  }
  function close() { hideFramePreviews(); props.close(); }
  function changePhotoSelection(id: string, checked: boolean) {
    setSelection(current => ({
      scope: 'custom',
      ids: props.desktop ? current.ids.filter(selected => selected !== id).concat(checked ? [id] : []) : [id],
    }));
  }
  async function openSavedFolder() {
    if (!lastSavedBatch || runningRef.current) return;
    setFolderError(undefined);
    try { await openOutputFolder(lastSavedBatch); }
    catch (error) {
      if (active.current) setFolderError({ batchId: lastSavedBatch.id, text: error instanceof Error ? error.message : String(error) });
    }
  }
  const publish = (next: ExportJob[]) => { snapshots.current = next; if (active.current) setJobs(next); };
  function configure(settings: ExportSettings, ratio: string) {
    if (!isFrameExport(settings.format)) hideFramePreviews();
    setFormat(settings.format); setOuterRatio(ratio); setQuality(settings.quality);
    setIncludeCapture(settings.metadataPolicy === 'original-capture');
    const edge = settings.maxEdge;
    setSize(edge === undefined ? 'original' : edge === 2048 || edge === 4096 ? String(edge) : 'custom');
    if (edge !== undefined) setCustom(String(edge));
  }
  function resume() {
    if (!offer || runningRef.current || snapshots.current.length) return;
    hideFramePreviews();
    const unfinished = offer.jobs.filter(job => job.status !== 'saved');
    release.current = props.pin(unfinished.map(job => job.photo));
    excluded.current = offer.excluded;
    fixedSettings.current = offer.settings;
    configure(offer.settings, offer.outerRatio);
    setSelection({ scope: 'custom', ids: unfinished.map(job => job.id) });
    publish(offer.jobs);
    setOffer(undefined);
  }
  function previewOthers() {
    if (runningRef.current || editingRetry || !fixedSettings.current) return;
    setOffer({ jobs: snapshots.current, settings: fixedSettings.current, outerRatio, excluded: excluded.current });
    release.current?.(); release.current = null;
    fixedSettings.current = null;
    publish([]); setNotice(undefined);
    setSelection({ scope: 'current', ids: [props.selectedId] });
    configure({ format: 'frame-png', maxEdge: 2048, quality: 95 }, '');
    toggleFramePreviews();
  }
  async function start() {
    if (offer || runningRef.current || !props.canStart() || blocked || !chosen.length) return;
    const previewSettled = pendingFramePreview.current;
    hideFramePreviews();
    runningRef.current = true; setRunning(true); setCancelling(false); setNotice(undefined); props.busy(true);
    const abort = new AbortController(); controller.current = abort;
    let batch: OutputBatch | null = null;
    let savedInBatch = false;
    try {
      if (previewSettled) {
        await previewSettled;
        if (abort.signal.aborted) {
          if (active.current) setNotice({ text: '출력을 취소했습니다.' });
          return;
        }
      }
      const options = (editingRetry ? null : fixedSettings.current) ?? validateExportSettings({
        format, quality, ...(maxEdge === undefined ? {} : { maxEdge }),
        ...(frame16 && includeCapture ? { metadataPolicy: 'original-capture' } : {}),
      });
      const current = snapshots.current.length && !editingRetry ? snapshots.current : createExportJobs(chosen, options, snapshots.current);
      const pending = current.filter(job => job.status !== 'saved');
      if (!pending.length) return;
      const round = 1 + Math.max(0, ...current.map(job => job.result?.folder?.round ?? 0));
      const reusePreview = !snapshots.current.length && current.length === 1;
      if (!reusePreview) props.takeCompactPreview?.();
      if (props.desktop) {
        setNotice({ text: '출력 폴더를 선택해 주세요.' });
        batch = await beginOutputBatch(pending.length);
        if (!batch) {
          if (active.current) setNotice({ text: '폴더 선택을 취소했습니다.' });
          return;
        }
      } else if (pending.length !== 1) throw new Error('여러 사진의 폴더 출력은 Windows 앱에서 사용할 수 있습니다.');
      if (active.current) setNotice(undefined);
      if (!snapshots.current.length) release.current = props.pin(current.map(job => job.photo));
      fixedSettings.current = options;
      if (active.current) setEditingRetry(false);
      const finished = await executeExportQueue(current, abort.signal, async (job, saving) => {
        const output = await renderExport(job.photo, options, abort.signal, undefined, reusePreview ? props.takeCompactPreview : undefined);
        checkExportCancelled(abort.signal); saving();
        const saved = batch
          ? await saveBatchOutput(batch, output.blob, job.filename, output.kind, abort.signal)
          : await saveOutput(output.blob, job.filename, output.kind, props.download);
        if (!saved) throw new DOMException('저장을 취소했습니다.', 'AbortError');
        if (batch) savedInBatch = true;
        return { name: saved.name, width: output.width, height: output.height, bytes: output.blob.size,
          ...(batch && { folder: { name: batch.name, round } }) };
      }, publish);
      const unfinished = finished.filter(job => job.status !== 'saved');
      if (active.current && unfinished.length) setSelection({ scope: 'custom', ids: unfinished.map(job => job.id) });
      props.rememberRetry?.(!unfinished.length ? null
        : { jobs: finished, settings: options, outerRatio, ...(excluded.current && { excluded: excluded.current }) });
    } catch (error) {
      if (active.current) setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      props.takeCompactPreview?.();
      if (batch) {
        if (savedInBatch && active.current) setLastSavedBatch(undefined);
        try {
          const canOpen = await endOutputBatch(batch);
          if (canOpen && active.current) setLastSavedBatch(batch);
        }
        catch (error) { if (active.current) setNotice({ error: true, text: `출력 폴더 세션을 정리하지 못했습니다: ${error instanceof Error ? error.message : String(error)} 앱을 다시 시작하기 전에 완료 파일을 확인해 주세요.` }); }
      }
      controller.current = null; runningRef.current = false; props.busy(false);
      if (active.current) { setRunning(false); setCancelling(false); }
      else { release.current?.(); release.current = null; }
    }
  }
  function cancel() { setCancelling(true); controller.current?.abort(); }
  function canResetSettings(queue: readonly ExportJob[]) {
    return queue.some(job => job.status === 'failed' || job.status === 'cancelled' || job.status === 'held');
  }
  function changeSettings() {
    const current = snapshots.current;
    if (runningRef.current || !canResetSettings(current)) return;
    if (current.some(job => job.status === 'saved') || excluded.current) {
      setEditingRetry(true);
      setNotice(undefined);
      return;
    }
    release.current?.(); release.current = null;
    fixedSettings.current = null;
    props.rememberRetry?.(null);
    publish([]); setNotice(undefined);
  }
  const { remaining, saved, failed, message } = exportProgress(jobs, running, cancelling, notice);
  const canChangeSettings = !running && !editingRetry && canResetSettings(jobs);
  const complete = !running && jobs.length > 0 && !remaining;
  return <dialog ref={dialog} className="export-dialog" aria-labelledby="export-title" onCancel={event => { event.preventDefault(); if (!runningRef.current) close(); }}>
    <header><h2 id="export-title">사진 내보내기</h2><button className="icon-button" aria-label="출력 창 닫기" disabled={running} onClick={close}><X size={20} /></button></header>
    <div className="export-body">
      {!jobs.length && props.previewLook && ids.includes(props.selectedId) &&
        <p className="export-note" role="status">미리 본 ‘{props.previewLook}’은 적용 전입니다. 현재 적용된 설정으로 저장합니다.</p>}
      {offer && <section className="retry-offer" aria-label="지난 출력">
        <strong>지난 출력에서 {offer.jobs.filter(job => job.status !== 'saved').length}장이 남았습니다.</strong>
        {!!offer.excluded && <p className="export-note">편집하거나 삭제한 사진 {offer.excluded}장은 제외했습니다.</p>}
        <p className="export-note">다른 사진도 아래에서 미리 볼 수 있습니다. 이어서 저장할 때는 기존 파일과 번호를 유지하며 폴더를 다시 선택합니다.</p>
        <button type="button" className="secondary-button" onClick={resume}>미완료 목록 열기</button>
        <button type="button" className="secondary-button" onClick={() => {
          props.rememberRetry?.(null); setOffer(undefined); excluded.current = undefined; setLastSavedBatch(undefined);
        }}>목록 지우고 새로 시작</button>
      </section>}
      {!running && lastSavedBatch && <p className="export-folder">마지막 저장 폴더 · {lastSavedBatch.name}</p>}
      {!!jobs.length && <section className="export-results" aria-labelledby="export-results-title">
        <h3 id="export-results-title">{editingRetry ? '지난 출력 결과' : '사진별 출력 상태'}</h3>
        <ol className="export-job-list" aria-labelledby="export-results-title">{jobs.map(job => <li key={job.id} data-status={job.status}>
          <div><strong>{job.result?.name ?? job.filename}</strong><span>{statusNames[job.status]}</span></div>
          {job.result?.folder && <small className="export-job-folder">{job.result.folder.round}차 저장 폴더 · {job.result.folder.name}</small>}
          {job.result && <small>{job.result.width} × {job.result.height}px · {(job.result.bytes / 1024 / 1024).toFixed(2)}MiB{exceedsImportLimits(job.result) ? ' · 다시 열 수 있는 크기를 넘었습니다. 편집을 이어가려면 작업 파일을 보관하세요.' : ''}</small>}
          {job.error && <small className="export-job-error">{job.error}</small>}
        </li>)}</ol>
        {canChangeSettings && props.rememberRetry &&
          <button type="button" className="secondary-button" onClick={previewOthers}>목록 유지하고 다른 사진 미리보기</button>}
      </section>}
      {editingRetry && <p className="export-note export-retry-note">미완료 {remaining}장만 새 설정으로 검사합니다. 완료한 파일과 각 사진의 번호는 그대로 유지됩니다.</p>}
      {!complete && <fieldset className="export-scope" disabled={selectionLocked}><legend className="sr-only">내보낼 사진 · {chosen.length}장</legend>
        <div className="export-scopes">
          <div>
            <button type="button" aria-pressed={scope === 'current'} aria-describedby="export-current-count" data-count={currentPhoto ? 1 : 0} disabled={!currentPhoto}
              onClick={() => setSelection({ scope: 'current', ids: [props.selectedId] })}>현재 사진</button>
            <strong id="export-current-count">{currentPhoto ? 1 : 0}장</strong>
          </div>
          {props.desktop && <>
            {batchIds.length > 0 && <div>
              <button type="button" aria-pressed={scope === 'batch'} data-count={batchIds.length} aria-describedby="export-batch-count"
                onClick={() => setSelection({ scope: 'batch', ids: batchIds })}>모아보기 선택</button>
              <strong id="export-batch-count">{batchIds.length}장</strong>
            </div>}
            {summary && <div>
              <button type="button" aria-pressed={scope === 'changed'} data-count={summary.changed.length} aria-describedby="export-changed-count" disabled={!summary.changed.length}
                onClick={() => setSelection({ scope: 'changed', ids: summary.changed })}>프레임 변경만</button>
              <strong id="export-changed-count">{summary.changed.length}장</strong>
            </div>}
            <div className="export-selection">
              <button type="button" aria-pressed={scope === 'all'} data-count={props.photos.length} aria-describedby="export-all-count" disabled={!props.photos.length}
                onClick={() => setSelection({ scope: 'all', ids: props.photos.map(photo => photo.id) })}>전체 선택</button>
              <button type="button" className="export-clear-selection" onClick={() => setSelection({ scope: 'custom', ids: [] })}>선택 해제</button>
              <strong id="export-all-count">{props.photos.length}장</strong>
            </div>
          </>}
        </div>
        {summary && <p className="workspace-storage-note">선택 {batchIds.length}장 · 기준 {sourceCount}장 · 이미 동일 {batchIds.length - sourceCount - summary.changed.length}장 · 변경 {summary.changed.length}장</p>}
        {currentPhoto && <p className="export-current">
          현재 사진 <bdi>{currentPhoto.name}</bdi> · {ids.includes(currentPhoto.id) ? '내보낼 사진에 포함' : '내보낼 사진에서 제외'}
        </p>}
      </fieldset>}
      {!complete && <div className="export-options">
        <fieldset disabled={locked}><legend>파일 설정</legend>
          <label>파일 형식<select value={format} onChange={event => {
            const next = event.target.value as ExportFormat;
            if (!isFrameExport(next)) hideFramePreviews();
            setFormat(next);
          }}>
            <option value="frame-png">PNG · 프레임 포함</option><option value="frame-jpeg">JPEG · 프레임 포함</option><option value="jpeg">JPEG · 사진만</option><option value="png16">16비트 PNG · 사진만</option><option value="tiff16">16비트 TIFF · 사진만</option>
            <option value="frame-png16">16비트 PNG · 프레임 포함 (시범)</option><option value="frame-tiff16">16비트 TIFF · 프레임 포함 (시범)</option>
          </select></label>
          {framed && <label>이번 파일에만 바깥 여백 추가<select id="export-outer-ratio" aria-describedby="export-outer-help" value={outerRatio} onChange={event => setOuterRatio(event.target.value)}>
            <option value="">현재 프레임 비율</option>
            {frameRatios.map(({ label }) => <option key={label} value={label}>{label}</option>)}
          </select></label>}
          {framed && <p className="export-note" id="export-outer-help">사진별 출력 설정은 바뀌지 않습니다.{outerRatio && ' 완성된 프레임을 가운데에 놓고 여백으로 비율을 맞춥니다. 사진에 저장된 색과 경계선이 없으면 마지막으로 적용한 값을 사용합니다.'}</p>}
          <div className="export-size-fields">
            <label>긴 변 최대 크기 <span className="export-field-context">({framed ? '프레임 포함' : '사진'})</span><select id="export-long-edge" value={size} onChange={event => setSize(event.target.value)}>
              <option value="2048">2048px</option><option value="4096">4096px</option><option value="original">원본 크기</option><option value="custom">직접 입력</option>
            </select></label>
            {size === 'custom' && <label>긴 변 (px)<input type="number" min={1} max={maxExportEdge} step={1} value={custom} onChange={event => setCustom(event.target.value)}
              aria-invalid={!validPreviewEdge || undefined} aria-describedby={!validPreviewEdge ? 'export-invalid-edge' : undefined} /></label>}
          </div>
          {!validPreviewEdge && <p id="export-invalid-edge" className="export-field-error">{`출력 긴 변은 1~${maxExportEdge}px의 정수로 입력해 주세요.`}</p>}
          {(format === 'jpeg' || frameJpeg) && <div className="export-quality">
            <div className="slider-heading"><label htmlFor="export-quality">JPEG 품질</label><output htmlFor="export-quality">{quality}</output></div>
            <input id="export-quality" aria-label="JPEG 품질" type="range" min={1} max={100} value={quality} onChange={event => setQuality(Number(event.target.value))} />
          </div>}
          {frame16 && <label><input type="checkbox" checked={includeCapture} onChange={event => setIncludeCapture(event.target.checked)} /> 원본 촬영 정보 포함</label>}
          <p className="export-note">{framed ? '프레임과 문구가 함께 저장됩니다.' : '프레임·문구·EXIF는 제외합니다.'} 작은 사진은 확대하지 않습니다.</p>
          {props.desktop && <ExportPresetControls settings={{ format, quality, maxEdge, outerRatio }}
            apply={preset => configure(preset, preset.outerRatio)} />}
          <details className="context-help"><summary>형식과 크기 안내</summary>
            <p>{frame16 ? `사진 16비트, 글자·로고 8비트 알파, sRGB. ${format === 'frame-tiff16' ? 'TIFF는 무압축' : 'PNG는 무손실 압축'}입니다.` : frameJpeg ? '8비트 sRGB JPEG이며 투명 영역은 흰색으로 채웁니다. 글자와 로고를 더 선명하게 남기려면 품질 100을 선택하세요.' : format === 'frame-png' ? '8비트 sRGB PNG입니다.' : format === 'jpeg' ? `8비트 sRGB JPEG로 손실 압축합니다. ${photoJpegSampling(chosen)}` : '16비트 sRGB · 무손실 압축입니다.'}</p>
            <p>{`긴 변 ${maxExportEdge}px, ${framed ? '프레임 포함' : '사진'} ${(exportPixelLimit(format) / 10_000).toLocaleString('ko-KR')}만 화소까지 지원합니다. `}
              노이즈 감소 등 공간 보정은 1,200만 화소까지 지원합니다. 원본 크기를 선택하면 자동 여백은 사진 바깥에 더해집니다. 고정 출력 규격이나 자르기 설정은 그대로 적용됩니다. 편집을 이어가려면 작업 파일을 보관하세요.</p>
          </details>
        </fieldset>
        <fieldset disabled={selectionLocked}><legend>내보낼 사진 <span className="export-total" aria-live="polite">{chosen.length} / {props.photos.length}<span className="sr-only">장 선택</span></span></legend>
          <div className="export-photo-list">{props.photos.map(photo => {
            const size = dimensions.get(photo.id);
            return <label key={photo.id} title={photo.name} aria-current={photo.id === props.selectedId || undefined}>
              <input type={props.desktop ? 'checkbox' : 'radio'} name="export-photos" checked={ids.includes(photo.id)} onChange={event => changePhotoSelection(photo.id, event.target.checked)} />
              {listImage && <img alt="" src={listImage(photo.src)} loading="lazy" decoding="async" />}
              <span className="export-photo-info">
                <span className="export-photo-name">{photoName(photo.name)}</span>
                {size && !(proof && framed) && <small className="export-photo-dimensions">
                  <span className="sr-only">예상 저장 크기 </span>{size.width} × {size.height} px
                </small>}
              </span>
            </label>;
          })}</div>
        </fieldset>
      </div>}
      {framed && !locked && <section className="export-frame-previews" data-initial={!!props.initialPhotoIds}>
        {!previewSignal && <h3>{proof ? '저장 미리보기' : '선택한 사진'}</h3>}
        {!previewSignal && !proof && <figure className="export-selection-preview">
          <div>
            {chosen.length && listImage ? chosen.slice(0, 4).map(photo =>
              <img key={photo.id} src={listImage(photo.src)} alt={photo.name} decoding="async" />)
              : <span>{chosen.length ? `${chosen.length}장 선택` : '저장할 사진을 선택하세요.'}</span>}
          </div>
          {!!chosen.length && listImage && <figcaption>
            {chosen.length > 4 ? `선택한 ${chosen.length}장 중 앞 4장 · ` : ''}프레임 적용 전
          </figcaption>}
        </figure>}
        {proof && <figure className="export-proof">
          <img src={proof.image} alt="현재 편집 화면의 프레임" />
          <figcaption>
            <strong className="export-photo-name" title={chosen[0].name}>{photoName(chosen[0].name)}</strong>
            {dimensions.has(props.selectedId) && <span>예상 저장 크기　{dimensions.get(props.selectedId)!.width} × {dimensions.get(props.selectedId)!.height} px</span>}
            {!!proof.lines.length && <p title={proof.lines.join(' · ')}>{proof.lines.join(' · ')}</p>}
          </figcaption>
        </figure>}
        <button type="button" className="secondary-button" aria-expanded={!!previewSignal} aria-controls="export-frame-previews"
          disabled={!previewSignal && (!chosen.length || !validPreviewEdge)} onClick={toggleFramePreviews}>프레임 미리보기</button>
        <div id="export-frame-previews" hidden={!previewSignal}>
          {previewSignal && !checking && validPreviewEdge && (chosen.length
            ? <ExportFramePreviews photos={chosen} issues={issues} dimensions={dimensions} maxEdge={maxEdge} signal={previewSignal} pendingRender={pendingFramePreview} />
            : <p className="export-note">미리 볼 사진을 선택해 주세요.</p>)}
        </div>
      </section>}
      {checking && <p className="export-note" role="status">사진별 출력 조건 확인 중…</p>}
      {!!issues.size && <section className="export-preflight" aria-label="사진별 출력 제한" aria-live="polite">
        <p>{jobs.length ? '아래 조건을 해결한 뒤 미완료 사진을 다시 저장하세요.' : '선택한 사진을 모두 저장하려면 아래 조건을 해결하거나 해당 사진의 선택을 해제하세요.'}</p>
        <ul>{chosen.map(photo => {
          const issue = issues.get(photo.id);
          return issue && <li key={photo.id}><strong>{photo.name}</strong><small>{issue.reason} {issue.example}</small></li>;
        })}</ul>
      </section>}
      {!!warnings?.size && <section className="export-preflight export-warnings" aria-label="저장 전 확인" aria-live="polite">
        <p>저장 전에 프레임 설정을 확인하세요.</p>
        <ul>{chosen.map(photo => {
          const warning = warnings.get(photo.id);
          return warning && <li key={photo.id}><strong>{photo.name}</strong><small>{warning}</small></li>;
        })}</ul>
      </section>}
      <p className="export-note">원본은 유지됩니다. {props.desktop ? '같은 이름의 파일에는 번호를 붙여 저장합니다.' : '한 장씩 다운로드합니다. 저장 위치는 브라우저에서 확인하세요.'}</p>
      {!running && !!jobs.length && remaining > 0 && <p className="export-note">{props.rememberRetry ? '미완료 사진을 편집하거나 삭제하면 재시도에서 제외됩니다. 작업을 전환하거나 앱을 닫으면 목록이 사라집니다.' : '창을 닫으면 미완료 목록은 사라집니다.'}</p>}
    </div>
    <footer>
      <div className="export-feedback" data-error={notice?.error || (!running && failed > 0) || undefined}>
        <p className="export-progress" role="status" aria-live="polite">{message}</p>
        {!!warnings?.size && <p className="export-warning-count">저장 전 확인 · {warnings.size}장</p>}
        {running && !!jobs.length && <progress aria-label="저장 완료한 사진 수" max={jobs.length} value={saved} />}
        {!running && folderError && folderError.batchId === lastSavedBatch?.id && <p className="export-field-error" role="alert">출력 폴더를 열지 못했습니다. {folderError.text}</p>}
      </div>
      <div className="export-actions">
        {!running && <button className="secondary-button" onClick={close}>닫기</button>}
        {!running && lastSavedBatch && <button type="button" className="secondary-button" onClick={() => void openSavedFolder()}>출력 폴더 열기</button>}
        {canChangeSettings && <button type="button" className="secondary-button" onClick={changeSettings}>{saved ? '미완료만 설정 변경' : '출력 설정 변경'}</button>}
        <button className={running ? 'secondary-button' : 'primary-button'}
          disabled={running ? cancelling : !!offer || !props.canStart() || !chosen.length || blocked || (!!jobs.length && remaining === 0)}
          onClick={running ? cancel : () => void start()}>{running ? cancelling ? '취소 중…' : '출력 취소'
            : offer ? '지난 출력 확인 필요'
            : jobs.length ? remaining === 0 ? '모두 저장됨' : `미완료 ${remaining}장 다시 시도`
            : props.desktop ? `${chosen.length}장 · 폴더에 저장` : '사진 다운로드'}</button>
      </div>
    </footer>
  </dialog>;
}
