import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { previewFrameBatch } from '../batchEdit';
import { canSavePlace, coverText } from './styleLibrary';
import type { Photo } from '../editor';
import { normalizePhotoSearch, selectPhotoResults } from '../photoSearchSelection';
import type { ExportIssue } from '../frameExportPreflight';
import ExportFramePreviews from './ExportFramePreviews';
import '../batch-adjust.css';

const noOutputIssues: ReadonlyMap<string, ExportIssue> = new Map();

export default function FrameBatchDialog({ listImage, source, photos, initialPhotoIds = [], apply, close }: {
  listImage?: (src: string) => string;
  source: Photo; photos: Photo[]; initialPhotoIds?: readonly string[]; apply: (ids: string[], includeRoll: boolean, includePlace: boolean, includeOutput: boolean) => void; close: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const pendingRender = useRef<Promise<void> | null>(null);
  const [previewSignal, setPreviewSignal] = useState<AbortSignal>();
  const candidates = useMemo(() => photos.filter(photo => photo.id !== source.id), [photos, source.id]);
  const [selected, setSelected] = useState<string[]>(() =>
    candidates.filter(photo => initialPhotoIds.includes(photo.id)).map(photo => photo.id));
  const [includeRoll, setIncludeRoll] = useState(false);
  const targets = useMemo(() => candidates.filter(photo => selected.includes(photo.id)), [candidates, selected]);
  const [includeOutput, setIncludeOutput] = useState(false);
  const [copyPlace, setCopyPlace] = useState(false);
  const cover = source.edit.frame === 'magazine';
  const text = cover ? coverText(source.edit) : { caption: canSavePlace(source.edit) ? source.edit.caption : undefined, subtitle: undefined };
  const hasPlace = !!(text.caption || text.subtitle);
  const includePlace = hasPlace && copyPlace;
  const replaced = targets.filter(({ edit }) => {
    const subtitle = edit.frameDesign?.studio?.magazine?.subtitle;
    return (text.caption && edit.caption.trim() && edit.caption !== text.caption)
      || (text.subtitle && subtitle?.trim() && subtitle !== text.subtitle);
  }).length;
  const [query, setQuery] = useState('');
  const search = normalizePhotoSearch(query);
  const shown = search ? candidates.filter(photo => normalizePhotoSearch(photo.name).includes(search)) : candidates;
  const outsideSearch = search ? selected.filter(id => !shown.some(photo => photo.id === id)).length : 0;
  const [error, setError] = useState('');
  const preview = useMemo(() => {
    if (!targets.length) return;
    try {
      return { photos: previewFrameBatch(source, targets, includeRoll, includePlace, includeOutput) };
    } catch (reason) {
      return { error: reason instanceof Error ? reason.message : '적용 전 프레임을 준비하지 못했습니다.' };
    }
  }, [source, targets, includeRoll, includePlace, includeOutput]);

  useEffect(() => {
    const element = dialog.current!;
    const controller = new AbortController();
    element.showModal();
    setPreviewSignal(controller.signal);
    return () => { controller.abort(); element.close(); };
  }, []);

  function submit() {
    try { apply(selected, includeRoll, includePlace, includeOutput); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '프레임을 적용하지 못했습니다.'); }
  }

  return <dialog ref={dialog} className="batch-dialog frame-batch-dialog" aria-labelledby={id}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id={id}>선택한 사진에 프레임 적용</h2><button type="button" onClick={close} aria-label="프레임 적용 취소">닫기</button></header>
    <div className="frame-batch-body">
    <p>기준 사진 <strong>{source.name}</strong></p>
    <p>프레임 모양·위치는 기본으로 복사합니다.</p>
    <label><input type="checkbox" checked={includeOutput} onChange={event => setIncludeOutput(event.target.checked)} /> 비율·인쇄 규격</label>
    <label><input type="checkbox" checked={includeRoll} onChange={event => setIncludeRoll(event.target.checked)} /> 촬영 정보·작가명</label>
    {includeRoll && <p>직접 입력한 카메라·렌즈·원필름·작가명과 표시 설정을 복사합니다.</p>}
    {hasPlace && <label className="frame-batch-place">
      <input type="checkbox" checked={includePlace} onChange={event => setCopyPlace(event.target.checked)} />
      {cover ? [text.caption && '표지 제목', text.subtitle && '부제목'].filter(Boolean).join('·') : '지명·문구'} “{[text.caption, text.subtitle].filter(Boolean).join(' / ')}”
    </label>}
    {includePlace && <p className={replaced ? 'frame-warning' : undefined} role="status">
      선택한 사진 중 {replaced}장의 기존 문구를 바꿉니다. 기준 사진에서 비어 있는 항목은 복사하지 않습니다.
    </p>}
    <fieldset>
      <legend>적용할 사진 · {selected.length}장</legend>
      <div className="batch-choices">
        <input type="search" aria-label="롤 사진 파일명 검색" placeholder="롤 이름 또는 파일명 검색"
          value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" disabled={!shown.length} onClick={() => setSelected(selectPhotoResults('replace', selected, shown.map(photo => photo.id)))}>
          {search ? '검색 결과만 선택' : '전체 선택'}
        </button>
        <button type="button" disabled={!selected.length} onClick={() => setSelected([])}>선택 해제</button>
      </div>
      {search && <p role="status">검색 결과 {shown.length}장{outsideSearch > 0 && ` · 검색 범위 밖 ${outsideSearch}장도 선택됨`}</p>}
      <div className="batch-fields frame-batch-photos">{shown.map(photo => <label key={photo.id}>
        <input type="checkbox" checked={selected.includes(photo.id)} onChange={event => {
          const checked = event.target.checked;
          setSelected(current => checked ? [...current, photo.id] : current.filter(id => id !== photo.id));
        }} />
        <img src={listImage?.(photo.src) ?? photo.src} alt="" loading="lazy" /><span>{photo.name}</span>
      </label>)}</div>
    </fieldset>
    {preview && <section className="frame-batch-preview" aria-label="적용 전 완성 프레임">
      <h3>적용 전 완성 프레임</h3>
      {preview.error ? <p role="status">{preview.error}</p> : previewSignal && preview.photos &&
        <ExportFramePreviews photos={preview.photos} issues={noOutputIssues} signal={previewSignal} pendingRender={pendingRender} />}
    </section>}
    {error && <p role="alert">{error}</p>}
    </div>
    <footer><button type="button" onClick={close}>취소</button>
      <button type="button" className="primary-button" disabled={!preview?.photos} onClick={submit}>{selected.length}장에 적용</button></footer>
  </dialog>;
}
