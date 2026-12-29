import { useEffect, useId, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { frameNames, type Photo } from './editor';
import { frameTitle } from './frame-ui/frameMenu';
import { filmLookOptions } from './filmLook';
import { normalizePhotoSearch, selectPhotoResults } from './photoSearchSelection';

function appliedSettings(photo: Photo) {
  const film = photo.edit.filmLook;
  const cube = photo.engine === 'lightcraft' ? photo.edit.cubeLook : undefined;
  const look = cube?.strength ? cube.name : film?.strength ? filmLookOptions[film.id].name : '없음';
  return `룩 ${look} · 프레임 ${frameTitle(photo.edit, frameNames[photo.edit.frame])}`;
}

export default function PhotoGallery({ listImage, photos, currentId, selectedIds, changeSelection, editPhoto, previewSelection, close }: {
  listImage?: (src: string) => string;
  photos: Photo[];
  currentId: string;
  selectedIds: readonly string[];
  changeSelection: (ids: string[]) => void;
  editPhoto: (id: string) => void;
  previewSelection: () => void;
  close: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const anchor = useRef<string | undefined>(undefined);
  const [query, setQuery] = useState('');
  const search = normalizePhotoSearch(query);
  const shown = photos.map((photo, index) => ({ photo, index }))
    .filter(({ photo }) => normalizePhotoSearch(photo.name).includes(search));

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function toggle(id: string, checked: boolean, range: boolean) {
    const start = range ? shown.findIndex(({ photo }) => photo.id === anchor.current) : -1;
    const end = shown.findIndex(({ photo }) => photo.id === id);
    const ids = start < 0 ? [id] : shown.slice(Math.min(start, end), Math.max(start, end) + 1).map(({ photo }) => photo.id);
    const next = new Set(selectedIds);
    ids.forEach(value => { if (checked) next.add(value); else next.delete(value); });
    anchor.current = id;
    changeSelection([...next]);
  }

  return <dialog className="photo-gallery" ref={dialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id={title}>사진 모아보기</h2>
      <button type="button" className="icon-button" onClick={close} aria-label="사진 모아보기 닫기"><X size={20} /></button>
    </header>
    <div className="photo-gallery-tools">
      <label><Search size={16} aria-hidden="true" /><input type="search" autoFocus aria-label="사진 파일명 검색"
        placeholder="사진 파일명 검색" value={query} onChange={event => {
          anchor.current = undefined;
          setQuery(event.target.value);
        }} /></label>
      <button type="button" className="secondary-button" disabled={!shown.length} onClick={() => {
        changeSelection(selectPhotoResults('add', selectedIds, shown.map(({ photo }) => photo.id)));
      }}>{search ? '검색 결과 선택' : '모두 선택'}</button>
      {search && <button type="button" className="secondary-button" disabled={!shown.some(({ photo }) => selectedIds.includes(photo.id))}
        onClick={() => {
          anchor.current = undefined;
          changeSelection(selectPhotoResults('remove', selectedIds, shown.map(({ photo }) => photo.id)));
        }}>검색 결과 해제</button>}
      <button type="button" className="secondary-button" disabled={!selectedIds.length} onClick={() => {
        anchor.current = undefined;
        changeSelection([]);
      }}>전체 선택 해제</button>
    </div>
    <div className="photo-gallery-body">
      {shown.length ? <ul className="photo-gallery-grid">{shown.map(({ photo, index }) =>
        <li key={photo.id} data-checked={selectedIds.includes(photo.id)} data-current={photo.id === currentId}>
          <button type="button" aria-label={`${photo.name} 편집`} onClick={() => editPhoto(photo.id)}>
            <img src={listImage?.(photo.src) ?? photo.src} alt="" loading="lazy" decoding="async" />
          </button>
          <label title={photo.name}>
            <input type="checkbox" checked={selectedIds.includes(photo.id)}
              onChange={event => toggle(photo.id, event.currentTarget.checked, (event.nativeEvent as MouseEvent).shiftKey === true)} />
            <span><small>{String(index + 1).padStart(2, '0')}</small> {photo.name}</span>
          </label>
          <p className="cut-settings" title={appliedSettings(photo)}>{appliedSettings(photo)}</p>
        </li>)}</ul> : <p>파일명과 일치하는 사진이 없습니다.</p>}
    </div>
    <footer><span role="status">{selectedIds.length}장 선택{search && ` · 검색 결과 ${shown.length}장`}</span>
      <button type="button" className="secondary-button" disabled={!selectedIds.length} onClick={previewSelection}>선택한 완성본 모아보기</button>
      <button type="button" className="primary-button" onClick={close}>완료</button>
    </footer>
  </dialog>;
}
