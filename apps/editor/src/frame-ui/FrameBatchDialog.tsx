import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { previewFrameBatch } from '../batchEdit';
import { canSavePlace } from './styleLibrary';
import type { Photo } from '../editor';
import { normalizePhotoSearch, selectPhotoResults } from '../photoSearchSelection';
import type { ExportIssue } from '../frameExportPreflight';
import ExportFramePreviews from './ExportFramePreviews';
import '../batch-adjust.css';

const noOutputIssues: ReadonlyMap<string, ExportIssue> = new Map();

export default function FrameBatchDialog({ listImage, source, photos, initialPhotoIds = [], apply, close }: {
  listImage?: (src: string) => string;
  source: Photo; photos: Photo[]; initialPhotoIds?: readonly string[]; apply: (ids: string[], includeRoll: boolean, includePlace: boolean) => void; close: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const pendingRender = useRef<Promise<void> | null>(null);
  const [previewSignal, setPreviewSignal] = useState<AbortSignal>();
  const candidates = useMemo(() => photos.filter(photo => photo.id !== source.id), [photos, source.id]);
  const [selected, setSelected] = useState<string[]>(() =>
    candidates.filter(photo => initialPhotoIds.includes(photo.id)).map(photo => photo.id));
  const [includeRoll, setIncludeRoll] = useState(false);
  const hasPlace = canSavePlace(source.edit);
  const replacesPlace = (photo: Photo) => !!photo.edit.caption.trim() && photo.edit.caption !== source.edit.caption;
  const [copyPlace, setCopyPlace] = useState(() => hasPlace && !candidates.some(replacesPlace));
  const includePlace = hasPlace && copyPlace;
  const replaced = includePlace ? candidates.filter(photo => selected.includes(photo.id) && replacesPlace(photo)).length : 0;
  const [query, setQuery] = useState('');
  const search = normalizePhotoSearch(query);
  const shown = search ? candidates.filter(photo => normalizePhotoSearch(photo.name).includes(search)) : candidates;
  const outsideSearch = search ? selected.filter(id => !shown.some(photo => photo.id === id)).length : 0;
  const [error, setError] = useState('');
  const preview = useMemo(() => {
    if (!selected.length) return;
    try {
      return { photos: previewFrameBatch(source, candidates.filter(photo => selected.includes(photo.id)), includeRoll, includePlace) };
    } catch (reason) {
      return { error: reason instanceof Error ? reason.message : '적용 전 프레임을 준비하지 못했습니다.' };
    }
  }, [source, candidates, selected, includeRoll, includePlace]);

  useEffect(() => {
    const element = dialog.current!;
    const controller = new AbortController();
    element.showModal();
    setPreviewSignal(controller.signal);
    return () => { controller.abort(); element.close(); };
  }, []);

  function submit() {
    try { apply(selected, includeRoll, includePlace); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '프레임을 적용하지 못했습니다.'); }
  }

  return <dialog ref={dialog} className="batch-dialog frame-batch-dialog" aria-labelledby={id}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id={id}>선택한 사진에 프레임 적용</h2><button type="button" onClick={close} aria-label="프레임 적용 취소">닫기</button></header>
    <div className="frame-batch-body">
    <p>기준 사진 <strong>{source.name}</strong></p>
    <label><input type="checkbox" checked={includeRoll} onChange={event => setIncludeRoll(event.target.checked)} /> 출력 규격과 촬영 정보도 함께 적용</label>
    {hasPlace && <label className="frame-batch-place">
      <input type="checkbox" checked={includePlace} onChange={event => setCopyPlace(event.target.checked)} />
      지명·문구 “{source.edit.caption}” 함께 적용
    </label>}
    <p>{includeRoll ? '카메라·렌즈·필름·작가명과 출력 규격을 복사합니다.' : '각 사진의 촬영 정보와 출력 규격을 유지합니다.'}
      {' '}{includePlace ? '적용 후 사진별로 지명을 바꿀 수 있습니다.' : '사진별 문구는 유지합니다.'}</p>
    {replaced > 0 && <p className="frame-warning" role="status">선택한 사진 중 {replaced}장의 기존 문구를 바꿉니다.</p>}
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
      <button type="button" className="primary-button" disabled={!selected.length} onClick={submit}>{selected.length}장에 적용</button></footer>
  </dialog>;
}
