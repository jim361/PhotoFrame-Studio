import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ChangeEvent } from 'react';
import { presetLibrary, presetLibraryPatch, XMP_BYTE_LIMIT } from './presetLibrary.ts';
import type { PresetEntry, PresetLibrary } from './presetLibrary.ts';
import { canPreviewXmp, XmpCompatibilityReport } from './XmpPresetControls';
import './xmp-preset.css';

export type PresetLibraryControlsProps = {
  library?: PresetLibrary;
  onSelect: (entry: PresetEntry) => void;
  onBatch?: (entry: PresetEntry, intensity: number, acknowledged: boolean) => void;
  close: () => void;
  disabled?: boolean;
};

export default function PresetLibraryControls({ library = presetLibrary, onSelect, onBatch, close, disabled = false }: PresetLibraryControlsProps) {
  const { entries, canWrite, error } = useSyncExternalStore(library.subscribe, library.getSnapshot, library.getSnapshot);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [acknowledged, setAcknowledged] = useState(false);
  const [operationError, setOperationError] = useState('');
  const [pending, setPending] = useState(false);
  const mounted = useRef(false);
  const writing = useRef(false);
  const request = useRef(0);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++request.current; };
  }, []);

  const selected = entries.find(entry => entry.id === selectedId);
  const report = selected?.report;
  const selectedXmp = selected?.source === 'xmp' ? selected.xmp : undefined;
  useLayoutEffect(() => {
    ++request.current;
    setAcknowledged(false);
  }, [selected?.id, selected?.source, selectedXmp]);
  useLayoutEffect(() => { if (disabled) ++request.current; }, [disabled]);
  const visible = favoritesOnly ? entries.filter(entry => entry.favorite) : entries;
  const canBatch = selected?.source === 'builtin' || (!!report && canPreviewXmp(report) && acknowledged);
  const cannotWrite = disabled || !canWrite || pending;

  function select(entry: PresetEntry) {
    ++request.current;
    setSelectedId(entry.id);
    setAcknowledged(false);
  }
  function closeList() {
    ++request.current;
    close();
  }
  async function write(action: () => Promise<void>) {
    if (cannotWrite || writing.current) return;
    writing.current = true;
    setPending(true);
    setOperationError('');
    try { await action(); }
    catch (reason) {
      if (mounted.current) setOperationError(reason instanceof Error ? reason.message : '프리셋을 저장하지 못했습니다.');
    } finally {
      writing.current = false;
      if (mounted.current) setPending(false);
    }
  }
  function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
    if (!file) return;
    void write(async () => {
      if (!/\.xmp$/i.test(file.name)) throw new Error('.xmp 파일을 선택해 주세요.');
      if (file.size > XMP_BYTE_LIMIT) throw new Error('XMP 파일은 100KB 이하만 지원합니다.');
      const importing = ++request.current;
      const current = () => mounted.current && request.current === importing;
      const text = await file.text();
      if (!current()) return;
      const id = await library.addXmp(file.name, text);
      if (!current()) return;
      const entry = library.getSnapshot().entries.find(item => item.id === id);
      if (entry) select(entry);
    });
  }
  function batch() {
    if (!onBatch || !selected || disabled) return;
    setOperationError('');
    try {
      presetLibraryPatch(selected, acknowledged);
      onBatch(selected, 100, acknowledged);
    } catch (reason) {
      setOperationError(reason instanceof Error ? reason.message : '프리셋을 확인하지 못했습니다.');
    }
  }

  return <section className="xmp-controls preset-library" aria-label="프리셋 라이브러리">
    <h2>프리셋 라이브러리</h2>
    <label className="xmp-ack"><input type="checkbox" checked={favoritesOnly}
      onChange={event => setFavoritesOnly(event.currentTarget.checked)} />즐겨찾기만 보기</label>
    <label className="preset-import">로컬 XMP 보관
      <input type="file" accept=".xmp" aria-label="라이브러리에 보관할 XMP 파일" disabled={cannotWrite} onChange={importFile} />
    </label>
    {pending && <p role="status">프리셋 라이브러리를 갱신하는 중입니다.</p>}
    {error ? <p role="alert">{error}</p> : !canWrite && <p role="status">프리셋 라이브러리는 현재 읽기 전용입니다.</p>}
    {operationError && <p role="alert">{operationError}</p>}
    {(['builtin', 'xmp'] as const).map(source => {
      const group = visible.filter(entry => entry.source === source);
      return <div key={source}>
        <h3>{source === 'builtin' ? '기본 프리셋' : '사용자 XMP'}</h3>
        {group.length ? <ul>{group.map(entry => <li key={entry.id}>
          <button type="button" className="secondary-button preset-select" disabled={disabled}
            aria-pressed={entry.id === selectedId} onClick={() => select(entry)}>{entry.name}
            {entry.source === 'xmp' && <small>{entry.fileName}</small>}
          </button>
          <button type="button" className="secondary-button" disabled={cannotWrite} aria-label={`${entry.name} 즐겨찾기`}
            aria-pressed={entry.favorite} onClick={() => void write(() => library.setFavorite(entry.id, !entry.favorite))}>
            {entry.favorite ? '★' : '☆'}
          </button>
          {entry.source === 'xmp' && <button type="button" className="secondary-button" disabled={cannotWrite}
            aria-label={`${entry.name} 삭제`} onClick={() => void write(() => library.remove(entry.id))}>삭제</button>}
        </li>)}</ul> : <p>{favoritesOnly ? '즐겨찾기가 없습니다.' : '보관한 XMP가 없습니다.'}</p>}
      </div>;
    })}
    {onBatch && selected && <>
      {report && <XmpCompatibilityReport report={report} />}
      {report && canPreviewXmp(report) && <label className="xmp-ack">
        <input type="checkbox" checked={acknowledged} disabled={disabled}
          onChange={event => setAcknowledged(event.currentTarget.checked)} />미검증 부분 적용 확인
      </label>}
      <button type="button" className="primary-button" disabled={disabled || !canBatch} onClick={batch}>여러 사진에 적용</button>
    </>}
    <div className="xmp-buttons">
      {selected && <button type="button" className="secondary-button" disabled={disabled}
        aria-label="선택 프리셋 미리보기" onClick={() => { if (!disabled) { ++request.current; onSelect(selected); } }}>미리보기</button>}
      <button type="button" className="secondary-button" onClick={closeList}>닫기</button>
    </div>
  </section>;
}
