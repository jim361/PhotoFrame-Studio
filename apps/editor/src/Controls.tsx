import type { CaptureBatchRequest } from './frame-ui/captureValues';
import { Crop, SlidersHorizontal, Aperture, Frame, Type, Move, Proportions, ChevronRight, Eye, Search, Star } from 'lucide-react';
import { createElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode, Ref } from 'react';
import type { FrameSettings, Photo } from './editor';
import { FrameControls } from './FrameControls';
import type { FrameView } from './frame-ui/DesignControls';
import { detailSize } from './pixelViewport';
import { filmLookOptions } from './filmLook.ts';
import type { FilmLook } from './filmLook.ts';
import { availableExternalLut } from './externalLut.ts';
import type { ExternalLutReference } from './externalLut.ts';
import { builtInFilmLooks, bundledFilmFor, creativeLooks, filmCategories, filmLooks, groupFilmLooks, lookSelectionId, noLook, searchFilmLooks } from './filmCatalog.ts';
import type { LookOption, LookSelection } from './filmCatalog.ts';
import { readLookFavorites, writeLookFavorites } from './lookFavorites.ts';
import type { FavoriteLut } from './lookFavorites.ts';
import type { FramePreviewCapture } from './frame-ui/previewCapture.ts';

import { LightCraftPanel, photoToolChanged } from './LightCraftPanel';
import type { NativeSettings } from './nativeSettings';

const sections = [
  { key: 'compose', label: '구도' },
  { key: 'develop', label: '보정' },
  { key: 'look', label: '필름 룩' }, { key: 'frame', label: '프레임' },
  { key: 'display', label: '표시 내용' }, { key: 'placement', label: '배치' }, { key: 'output', label: '출력' },
] as const;
const displaySections = [['capture', '촬영 정보'], ['content', '글·로고']] as const;
type DisplaySection = typeof displaySections[number][0];
type Section = typeof sections[number]['key'];
const railIcons = { compose: Crop, develop: SlidersHorizontal, look: Aperture, frame: Frame, display: Type, placement: Move, output: Proportions };
const railText = { compose: '구도', develop: '보정', look: '룩', frame: '프레임', display: '표시', placement: '배치', output: '출력' };
const panelTitles = { compose: '자르기와 수평', develop: '사진 보정', look: '필름 룩', frame: '프레임', display: '표시 내용', placement: '글·로고 배치', output: '출력 설정' };
export type Tab = 'frame' | 'look' | 'compose' | 'develop';

type SelectedLook = LookSelection;
export type LookPreview = { name: string; look?: SelectedLook };
export type LookComparison = {
  slot?: 'A' | 'B'; first?: LookPreview; second?: LookPreview; strength?: number;
  showApplied: boolean;
  pin: () => void; unpin: () => void; select: (slot: 'A' | 'B') => void;
  changeStrength: (strength: number) => void;
  cancel: () => void; apply: (candidate: LookPreview) => void;
};

function importedLook({ name, sha256 }: FavoriteLut): LookOption {
  return { id: lookSelectionId({ name, sha256, strength: 100 }), name, maker: null, family: name,
    description: '가져온 3D LUT', reference: { name, sha256 } };
}

function needsLutConnection(item: LookOption) {
  const ref = item.reference;
  return ref && 'sha256' in ref && !availableExternalLut({ ...ref, strength: 100 });
}

export function LookControls({ look, cube, filmName, update, importCube, lookPreview, preview, comparison, searchRef, batchCount = 0, copyLook }: {
  filmName?: string;
  look?: FilmLook;
  cube?: ExternalLutReference;
  update: (look?: SelectedLook) => void;
  importCube?: (file: File) => Promise<void>;
  lookPreview?: LookPreview;
  preview?: (candidate?: LookPreview) => void;
  comparison?: LookComparison;
  searchRef?: Ref<HTMLInputElement>;
  batchCount?: number;
  copyLook?: () => void;
}) {
  const id = useId();
  const library = useRef<HTMLDivElement>(null);
  const favoritesToggle = useRef<HTMLButtonElement>(null);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [favoriteQuery, setFavoriteQuery] = useState('');
  const [category, setCategory] = useState('');
  const [onlyDiscontinued, setOnlyDiscontinued] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favorites, setFavorites] = useState(readLookFavorites);
  const [favoriteSaveFailed, setFavoriteSaveFailed] = useState(false);
  const selected = cube ?? look;
  const currentFilm = bundledFilmFor(cube);
  const appliedId = lookSelectionId(selected);
  const previewId = lookPreview ? lookSelectionId(lookPreview.look) : undefined;
  const appliedName = cube ? currentFilm?.name ?? cube.name : look ? filmLookOptions[look.id].name : noLook.name;
  const missingCube = cube && !availableExternalLut(cube);
  const catalog = importCube ? filmLooks : builtInFilmLooks;
  const catalogOptions = [...catalog, ...creativeLooks, noLook];
  const currentExternal = importCube && cube && !currentFilm ? importedLook(cube) : undefined;
  const favoriteLooks = [...catalogOptions.filter(item => favorites.has(item.id)),
    ...(importCube ? [...favorites.values()].flatMap(ref => ref ? [importedLook(ref)] : []) : [])];
  const searchable = onlyFavorites ? favoriteLooks : currentExternal ? [...catalogOptions, currentExternal] : catalogOptions;
  const query = onlyFavorites ? favoriteQuery : catalogQuery;
  const setQuery = onlyFavorites ? setFavoriteQuery : setCatalogQuery;
  const searchLabel = onlyFavorites ? '즐겨찾기 검색' : '룩 검색';
  const searching = query.trim() !== '';
  const hasFilters = Boolean(!onlyFavorites && importCube && (category || onlyDiscontinued));
  const filtered = hasFilters
    ? searchable.filter(item => (!category || item.category === category) && (!onlyDiscontinued || item.discontinued))
    : searchable;
  const results = searching ? searchFilmLooks(filtered, query) : [];
  const groups = searching || onlyFavorites ? [] : groupFilmLooks(filtered.filter(item => item.category));
  const showingApplied = comparison?.showApplied === true;
  const shownLook = lookPreview && !showingApplied ? lookPreview.look : selected;
  const inspectedLook = catalogOptions.find(item => item.id === (lookPreview && !showingApplied ? previewId : appliedId));

  useLayoutEffect(() => {
    if (library.current) library.current.scrollTop = 0;
  }, [query, category, onlyDiscontinued, onlyFavorites]);

  function toggleFavorite(item: LookOption) {
    const next = new Map(favorites);
    const removed = next.delete(item.id);
    if (!removed) {
      const ref = item.reference;
      next.set(item.id, ref && 'sha256' in ref && !bundledFilmFor(ref) ? ref : null);
    }
    try {
      writeLookFavorites(next);
      setFavorites(next);
      setFavoriteSaveFailed(false);
      if (removed && onlyFavorites) favoritesToggle.current?.focus();
    } catch { setFavoriteSaveFailed(true); }
  }

  function choose(item: LookOption) {
    const strength = comparison?.strength ?? shownLook?.strength ?? selected?.strength ?? 100;
    const candidate = item.reference ? { ...item.reference, strength } : undefined;
    if (!preview) update(candidate);
    else if (comparison?.first) preview({ name: item.name, look: candidate });
    else if (item.id !== appliedId || lookPreview) {
      preview(item.id === appliedId || previewId === item.id ? undefined : { name: item.name, look: candidate });
    }
  }

  function marker(applied: boolean) {
    return applied && <span className="look-applied">적용 중</span>;
  }

  function choice(item: LookOption, text: string, context?: string) {
    const applied = item.id === appliedId;
    const active = !showingApplied && previewId === item.id;
    const favorite = favorites.has(item.id);
    const missing = needsLutConnection(item);
    const details = [context, item.print ? '인화 변형' : '', item.discontinued ? '단종' : '', missing ? '다시 연결 필요' : ''].filter(Boolean).join(' · ');
    const description = [details, applied ? '적용 중' : ''].filter(Boolean).join(' · ');
    const content = <>
      <span className="look-item-name"><strong>{text}</strong>{details && <small>{details}</small>}</span>
      {item.id ? marker(applied) : applied && <span className="look-applied" aria-hidden="true">✓</span>}
    </>;
    return <div key={item.id} className="look-row">
      {preview ? <button type="button" className="look-item" data-look-id={item.id} data-applied={applied}
          aria-label={item.id ? item.name : text} aria-description={description || undefined} aria-pressed={active} title={item.description}
          disabled={missing} onClick={() => choose(item)}>
          {content}{!applied && <Eye size={15} aria-hidden="true" />}
        </button>
      : <label className="look-item" title={item.description}>
          <input type="radio" name={id + '-look'} value={item.id} checked={applied} disabled={missing} onChange={() => choose(item)} />{content}
        </label>}
      {item.reference && <button type="button" className="look-favorite" aria-label={`${item.name} 즐겨찾기`} aria-pressed={favorite}
        title={favorite ? '즐겨찾기에서 제거' : '즐겨찾기에 추가'} onClick={() => toggleFavorite(item)}>
        <Star size={16} aria-hidden="true" />
      </button>}
    </div>;
  }

  const cubeInput = importCube && <label className="look-lut-file" title={missingCube ? '같은 .cube 파일로 다시 연결' : '3D LUT 파일 가져오기 (.cube)'}>
    {missingCube ? '같은 LUT 다시 연결' : 'LUT 가져오기'}
    <input className="sr-only" id={id + '-cube'} type="file" accept=".cube" onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void importCube(file);
    }} />
  </label>;

  return <div className="look-controls">
    <div className="look-inspector" data-preview={Boolean(lookPreview)} hidden={!filmName?.trim() && !selected && !lookPreview}>
      {filmName?.trim() && <div className="recorded-film"><span>촬영 원필름</span><strong>{filmName}</strong></div>}
      <div className="look-current" role="status" hidden={!selected && !lookPreview}>
        <span>적용 룩</span><strong>{appliedName}</strong>{selected && lookPreview && <span>{selected.strength}%</span>}
        {missingCube && <span>연결 필요</span>}
      </div>
      {lookPreview && <div className="look-inspector-title">
        <span>{showingApplied ? '적용 룩 비교 중' : '미리 보기'}</span>
        <strong>{showingApplied ? appliedName : lookPreview.name}</strong>
      </div>}
      {inspectedLook && (selected || lookPreview) && <div className="look-inspector-detail">
        <p>{inspectedLook.description}</p>
        {inspectedLook.swatches && <span className="look-swatches" aria-hidden="true" title="피부색·식생·하늘·회색 표본">
          {inspectedLook.swatches.map((color, index) => <span key={index} style={{ backgroundColor: color }} />)}
        </span>}
      </div>}
      <div className="slider-control look-strength" hidden={!shownLook}>
        <div className="slider-heading">
          <label htmlFor={id + '-strength'}>{showingApplied ? '적용 룩 강도' : lookPreview ? '미리 보기 강도' : '룩 강도'}</label>
          <output htmlFor={id + '-strength'}>{shownLook ? shownLook.strength + '%' : '—'}</output>
        </div>
        <input id={id + '-strength'} type="range" min={0} max={100} step={1} value={shownLook?.strength ?? 0} disabled={!shownLook || showingApplied}
          aria-valuetext={shownLook ? shownLook.strength + '%' : '룩 없음'}
          onChange={event => {
            if (!shownLook || showingApplied) return;
            const strength = Number(event.target.value);
            const candidate = { ...shownLook, strength };
            if (comparison) comparison.changeStrength(strength);
            else if (lookPreview) preview?.({ ...lookPreview, look: candidate });
            else update(candidate);
          }} />
      </div>
      {comparison && <div className="look-comparison">
        <button type="button" className="frame-action look-pin" onClick={comparison.first ? comparison.unpin : comparison.pin}>
          {comparison.first ? 'A 고정 해제' : '후보를 A로 고정'}
        </button>
        {comparison.first && <div className="look-comparison-slots" role="group" aria-label="A/B 룩 비교" onKeyDown={event => {
          if (event.nativeEvent.isComposing || !comparison.second || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const slot = event.key === 'ArrowLeft' ? 'A' : 'B';
          comparison.select(slot);
          event.currentTarget.querySelector<HTMLButtonElement>(`button[data-look-slot="${slot}"]`)?.focus();
        }}>
          {(['A', 'B'] as const).map(slot => {
            const candidate = slot === 'A' ? comparison.first : comparison.second;
            return <button key={slot} type="button" className="frame-action" data-look-slot={slot}
              aria-pressed={comparison.slot === slot} aria-keyshortcuts={slot === 'A' ? 'ArrowLeft' : 'ArrowRight'}
              disabled={!candidate} onClick={() => comparison.select(slot)}>
              <strong>{slot}</strong><span>{candidate?.name ?? '다른 룩 선택'}</span>
            </button>;
          })}
        </div>}
        {comparison.second && <span className="look-comparison-hint">← → 후보 전환</span>}
      </div>}
      {lookPreview && <div className="look-preview-actions">
        <button type="button" onClick={comparison ? comparison.cancel : () => preview?.()}>취소</button>
        <button type="button" onClick={() => comparison ? comparison.apply(lookPreview) : update(lookPreview.look)}>
          {showingApplied ? '후보 적용' : '적용'}
        </button>
      </div>}
      {!lookPreview && selected && !missingCube && batchCount > 0 && copyLook &&
        <button type="button" className="frame-action look-copy-selection" onClick={copyLook}>선택한 {batchCount}장에 룩 복사</button>}
    </div>
    <div className="look-find">
      <div className="look-list-switch" role="group" aria-label="룩 목록 범위">
        <button type="button" aria-pressed={!onlyFavorites} onClick={() => { setOnlyFavorites(false); setFavoriteQuery(''); }}>전체 룩</button>
        <button ref={favoritesToggle} type="button" aria-pressed={onlyFavorites}
          aria-label={favoriteLooks.length ? `즐겨찾기 ${favoriteLooks.length}개` : '즐겨찾기'} onClick={() => setOnlyFavorites(true)}>
          <Star size={16} fill={favoriteLooks.length ? 'currentColor' : 'none'} aria-hidden="true" />
          즐겨찾기{favoriteLooks.length > 0 && <span>{favoriteLooks.length}</span>}
        </button>
      </div>
      <div className="look-search-row">
        <div className="look-search-field">
          <Search size={15} aria-hidden="true" />
          <input ref={searchRef} id={id + '-search'} type="search" value={query} aria-label={searchLabel}
            placeholder={onlyFavorites ? searchLabel : '룩 이름 · 코드 검색'} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                setQuery('');
                return;
              }
              if (event.key !== 'Enter') return;
              const first = results.find(item => !needsLutConnection(item));
              if (!first) return;
              event.preventDefault();
              choose(first);
            }} />
        </div>
        {cubeInput}
      </div>
      {favoriteSaveFailed && <p className="look-empty" role="alert">즐겨찾기를 저장하지 못했습니다.</p>}
      {!importCube && !onlyFavorites && <p className="look-empty">이 사진에서는 기본 룩을 쓸 수 있습니다. 사진 열기에서 JPG·PNG를 가져오면 전체 필름 룩이 표시됩니다.</p>}
      {importCube && <details className="look-filters" hidden={onlyFavorites}>
        <summary>필터{hasFilters && ' 적용 중'}</summary>
        <div className="look-filter-fields">
          <label>분류<select value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">모든 분류</option>
            {Object.entries(filmCategories).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
          </select></label>
          <label><input type="checkbox" checked={onlyDiscontinued} onChange={event => setOnlyDiscontinued(event.currentTarget.checked)} /> 단종만</label>
          {hasFilters && <button type="button" onClick={() => { setCategory(''); setOnlyDiscontinued(false); }}>필터 해제</button>}
        </div>
      </details>}
    </div>
    <div className="look-library" role="group" aria-label="사진 룩" ref={library}>
      {searching ? <>
        <h3 role="status">검색 결과 {results.length}개</h3>
        {results.map(item => choice(item, item.name, item.category ? filmCategories[item.category] : undefined))}
        {!results.length && <p className="look-empty">다른 제품명이나 코드로 검색해 보세요.</p>}
      </> : onlyFavorites ? <>
        {filtered.map(item => choice(item, item.name, item.category ? filmCategories[item.category] : undefined))}
        {!filtered.length && <p className="look-empty">{favorites.size ? '이 사진에 쓸 수 있는 즐겨찾기가 없습니다.' : '전체 룩에서 이름 옆 별을 눌러 추가하세요.'}</p>}
      </> : <>
        {choice(noLook, appliedId ? '룩 해제' : '룩 없음')}
        {currentExternal && !hasFilters && choice(currentExternal, currentExternal.name, '가져온 3D LUT')}
        <h3>필름별 룩</h3>
        {groups.map(({ maker, families }, index) => <details className="look-maker" key={maker ?? 'processing'} open={index === 0}>
          <summary>
            <ChevronRight size={15} aria-hidden="true" /><strong>{maker ?? '현상 효과'}</strong>
            {marker(families.some(family => family.variants.some(item => item.id === appliedId)))}
          </summary>
          <div className="look-maker-items">
            {families.map(({ name, variants }) => variants.length === 1
              ? choice(variants[0], [name, variants[0].variant].filter(Boolean).join(' '))
              : <details className="look-family" key={name}>
                  <summary>
                    <ChevronRight size={15} aria-hidden="true" /><strong>{name}</strong>
                    <span className="look-variant-count">{variants.length}종</span>
                    {marker(variants.some(item => item.id === appliedId))}
                  </summary>
                  <div className="look-family-items">{variants.map(item => choice(item, item.variant ?? item.name))}</div>
                </details>)}
          </div>
        </details>)}
        {!groups.length && <p className="look-empty">조건에 맞는 필름이 없습니다.</p>}
        {!hasFilters && <details className="look-maker">
          <summary>
            <ChevronRight size={15} aria-hidden="true" /><strong>창작 룩</strong>
            {marker(creativeLooks.some(item => item.id === appliedId))}
          </summary>
          <div className="look-maker-items">{creativeLooks.map(item => choice(item, item.name))}</div>
        </details>}
      </>}
    </div>
  </div>;
}

type PanelProps = {
  changeNative?: (native: NativeSettings) => void;
  photo: Photo; updateFrame: (patch: Partial<FrameSettings>) => void;
  frameSample?: FramePreviewCapture;
  openExport?: () => void;
  footerEditor?: ReactNode;
  openFrameBatch?: () => void;
  openCaptureBatch?: (request: CaptureBatchRequest) => void;
  updateFilmLook: (look?: SelectedLook) => void;
  lookPreview?: LookPreview;
  previewFilmLook?: (candidate?: LookPreview) => void;
  lookComparison?: LookComparison;
  lookSearchRef?: Ref<HTMLInputElement>;
  lookBatchCount?: number;
  copyLook?: () => void;
  importCube: (file: File) => Promise<void>;
  tab: Tab; setTab: (tab: Tab) => void; frameView: FrameView; setFrameView: (view: FrameView) => void;
};

export default function Controls({ photo, changeNative, frameSample, openExport, footerEditor, openFrameBatch, openCaptureBatch, updateFrame, updateFilmLook, lookPreview, previewFilmLook, lookComparison, lookSearchRef, lookBatchCount, copyLook, importCube, tab, setTab, frameView, setFrameView }: PanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<Section, HTMLButtonElement>>>({});
  const canAdjust = photo.engine === 'lightcraft' && !!changeNative;
  const modified = (key: Section) => (key === 'compose' || key === 'develop')
    && photo.engine === 'lightcraft' && !!photo.edit.native && photoToolChanged(photo.edit.native, key);
  const tabs = canAdjust ? sections : sections.filter(t => t.key !== 'compose' && t.key !== 'develop');
  const primary = tab === 'develop' || tab === 'compose' ? (canAdjust ? tab : 'look') : tab;
  const active: Section = primary !== 'frame' ? primary : frameView === 'shape' ? 'frame'
    : frameView === 'capture' || frameView === 'content' ? 'display' : frameView;
  const lastDisplay = useRef<DisplaySection>('capture');
  useLayoutEffect(() => {
    if (frameView === 'capture' || frameView === 'content') lastDisplay.current = frameView;
  }, [frameView]);
  const cube = photo.engine === 'lightcraft' ? photo.edit.cubeLook : undefined;
  const look = photo.edit.filmLook;
  const applied = cube ? bundledFilmFor(cube)?.name ?? cube.name : look ? filmLookOptions[look.id].name : undefined;
  useEffect(() => {
    if (panelRef.current) panelRef.current.scrollTop = 0;
  }, [active]);

  function selectTab(section: Section | DisplaySection) {
    const next = section === 'display' ? lastDisplay.current : section;
    if (next === 'compose' || next === 'develop') { setTab(next); return; }
    if (next !== 'look') setFrameView(next === 'frame' ? 'shape' : next);
    setTab(next === 'look' ? 'look' : 'frame');
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
      case 'ArrowDown':
      case 'ArrowRight': next = (index + 1) % tabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    const key = tabs[next].key;
    selectTab(key);
    tabRefs.current[key]?.focus();
  }

  return <aside className={`controls-panel lc-panel tab-${primary}`} aria-label="사진 편집">
    <div className="editor-tabs" role="tablist" aria-label="편집 도구" aria-orientation="vertical"
      style={{ '--tab-count': tabs.length, '--tab-index': tabs.findIndex(({ key }) => key === active) } as CSSProperties}>
      {tabs.map(({ key, label }, index) =>
        <button type="button" key={key} ref={element => { tabRefs.current[key] = element ?? undefined; }} id={`tab-${key}`} role="tab" aria-label={modified(key) ? label + ' · 변경됨' : label} data-modified={modified(key) || undefined}
          aria-selected={active === key} tabIndex={active === key ? 0 : -1} aria-controls="editor-panel"
          onKeyDown={event => handleTabKey(event, index)} onClick={() => selectTab(key)} title={panelTitles[key]}>
          {createElement(railIcons[key], { size: 18, strokeWidth: 1.7, 'aria-hidden': true })}<span>{railText[key]}</span></button>)}
    </div>
    <div className="lc-panel-heading"><strong>{panelTitles[active]}</strong></div>
    <div ref={panelRef} className="panel-content" role="tabpanel" tabIndex={0} id="editor-panel" aria-labelledby={`tab-${active}`}>
      {active === 'output' && <p className="control-note">완성본의 비율과 여백을 정한 뒤 내보내기에서 파일을 저장합니다.</p>}
      {active === 'display' && <div className="display-sections" role="group" aria-label="표시 내용 편집">
        {displaySections.map(([key, label]) =>
          <button key={key} type="button" id={`tab-${key}`} aria-pressed={frameView === key}
            onClick={() => selectTab(key)}>{label}</button>)}
      </div>}
      {(active === 'compose' || active === 'develop') && photo.engine === 'lightcraft' && changeNative
        ? <LightCraftPanel key={active + photo.id} tool={active} photo={photo} onChange={changeNative} />
        : active === 'look' ? <LookControls look={look} cube={cube} filmName={photo.edit.filmName}
        update={updateFilmLook} importCube={photo.engine === 'lightcraft' ? importCube : undefined}
        lookPreview={lookPreview} preview={previewFilmLook} comparison={lookComparison} searchRef={lookSearchRef} batchCount={lookBatchCount} copyLook={copyLook} />
        : <FrameControls key={photo.id} edit={photo.edit} update={updateFrame} metadata={photo.metadata} photoSize={detailSize(photo)}
          navigation={{ view: frameView, setView: setFrameView }} appliedLook={applied}
          preview={frameSample} openExport={openExport} footerEditor={footerEditor}
          openCompose={canAdjust ? () => selectTab('compose') : undefined}
          openFrameBatch={openFrameBatch} openCaptureBatch={openCaptureBatch} />}
    </div>
  </aside>;
}
