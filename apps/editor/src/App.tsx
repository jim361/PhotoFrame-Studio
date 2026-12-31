import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDownToLine, Check, CircleAlert, CircleHelp, FilePlus2, Film, FolderOpen, ImagePlus, Images, LayoutGrid, LoaderCircle, Plus, Redo2, Square, Undo2, X } from 'lucide-react';
import Controls from './Controls';
import type { LookPreview, Tab } from './Controls';
import type { FrameView } from './frame-ui/DesignControls';
import Preview from './Preview';
import { demoPhotos, initialEdit, prepareImport } from './editor';
import type { Edit, FrameSettings, NativeEdit, Photo } from './editor';
import { emptyHistory, historyBatchHead, recordEdit } from './editHistory';
import type { BatchTransaction } from './editHistory';
import { applyCaptureBatch, applyFilmLookBatch, applyFrameBatch, historyTravelIssue, travelPhotoHistory, restoreBatchParticipant, withoutBatchParticipant } from './batchEdit';
import './editing-workspace.css';
import { usePhotoSources } from './usePhotoSources';
import { useWorkspaceAutosave } from './useWorkspaceAutosave';
import WorkspaceMenu, { BackupLutNotice } from './WorkspaceMenu';
import { WorkspaceImageLimitError, workspaceSession } from './workspaceSession';
import type { PhotoProgress, RestoredPhotos } from './workspaceSession';
import StudioLoading from './StudioLoading';
import { listWorkspaces } from './workspaceStorage';
import { WorkspaceCapacityError, workspaceLimits } from './workspaceDocument';
import type { WorkspaceUsage, WorkspaceSummary } from './workspaceStorage';
import { readPortableWorkspace } from './workspacePng';
import { createWorkspacePng } from './workspacePngExport';
import { initialNativeEdit, NativePhotoRenderer, validateNativeSource } from './nativePhoto';
import { preparePrecisionImport } from './precisionImport';
import { serializeNativeSettings } from './nativeSettings';
import { isTiffFile } from './imageFormat';
import { resumeNativeProcessing, drainNativeProcessing, confirmDesktopDiscard, isDesktop, listenForDesktopClose, saveOutput } from './desktopIO';
import type { SaveKind } from './desktopIO';
import { createDesktopCloseHandler } from './desktopClose';
import ExportDialog from './ExportDialog';
import { useExportRetry, type ExportRetry } from './useExportRetry';
import HelpDialog from './HelpDialog';
import { editorCommand, workspaceCommand, photoListWheelDelta, type EditorCommand, type PreviewCommand } from './editorShortcuts.ts';
import PhotoGallery from './PhotoGallery';
import { initialBrushTool } from './brushTool';
import type { FilmLook } from './filmLook.ts';
import { lookSelectionId } from './filmCatalog.ts';
import { replaceFilmLook, sameFilmLook } from './lookEdit';
import { availableExternalLut, registerPortableLuts, retainWorkspaceLuts, validateExternalLutFile } from './externalLut.ts';
import type { ExternalLutReference } from './externalLut.ts';
import type { FramePreviewCapture } from './frame-ui/previewCapture.ts';
import type { FooterElement } from './frame-ui/previewCapture.ts';
import { frameLogoSize, inheritedFrameTextColor, isEditableDecorationText, isFrameTextHexColor, isSocialFrame, isSolverFrame, setFrameMoveGroup, solverTemplate, withFrameLogoSize } from './frame-ui/settings.ts';
import type { SlotStyle } from './frame-ui/settings.ts';
import { resetFooterPlacement, withFooterPositions, withSignatureFooterLayout } from './frame-ui/footerPlacement';
import type { FooterPositions } from './frame-ui/footerPlacement';
import { FrameArrangeControls } from './frame-ui/FrameArrangeControls';
import { FooterStyleControls } from './frame-ui/FooterStyleControls';
import { PaletteControls } from './frame-ui/PaletteControls';
import { studioOptions, studioPatch } from './frame-ui/studio.ts';
import { FooterOverlay } from './frame-ui/FooterOverlay';
import { footerSelectionGroup, slotRole } from './frame-ui/footerSnap';
import { finishFrameInputForSave } from './frame-ui/useFrameTextInput';
import FrameBatchDialog from './frame-ui/FrameBatchDialog';
import CaptureBatchDialog from './frame-ui/CaptureBatchDialog';
import type { CaptureBatchRequest, CaptureValues, CaptureVisibility } from './frame-ui/captureValues';
const photoTypes = '.jpg,.jpeg,.png,.tif,.tiff,image/jpeg,image/png,image/tiff,image/x-tiff';
workspaceSession.setNativeSourceValidator((blob, settings, verifiedHash) => validateNativeSource(blob, settings, verifiedHash));

const inactiveBrush = initialBrushTool();

type MobileTool = Tab | 'photos';
type LookTrial = {
  photo: Photo; candidate: LookPreview; pinned?: LookPreview; slot: 'A' | 'B'; showApplied: boolean;
};
type BatchUndo = { photoId: string; batch: BatchTransaction; label: '촬영 정보' | '룩' };
const removalLimit = 20;
type PhotoRemoval = { photo: Photo; index: number; selected: boolean; marked: boolean };
const listImage = (src: string) => workspaceSession.listImage?.(src) ?? src;
type LibraryProps = {
  photos: Photo[]; selected: string; select: (id: string) => void; openImport: () => void; importing: boolean;
  remove: (id: string) => void; removeDisabled: boolean;
  batchPhotoIds: readonly string[]; openGallery?: () => void;
};

function Library({ photos, selected, select, openImport, importing, remove, removeDisabled, batchPhotoIds, openGallery }: LibraryProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const selectedEntry = useRef<HTMLDivElement>(null);
  const selectedIndex = photos.findIndex(photo => photo.id === selected);
  const chosenNames = photos.filter(photo => batchPhotoIds.includes(photo.id)).map(photo => photo.name);
  const selectionLabel = chosenNames.length ? '현재 ' + photos[selectedIndex]?.name + ' · 저장 대상 ' +
    chosenNames.slice(0, 4).join(', ') + (chosenNames.length > 4 ? ' 외 ' + (chosenNames.length - 4) + '장' : '') : undefined;
  useEffect(() => {
    const list = listRef.current!;
    const wheel = (event: WheelEvent) => {
      const delta = photoListWheelDelta(event, list);
      if (!delta) return;
      event.preventDefault();
      list.scrollLeft += delta;
    };
    list.addEventListener('wheel', wheel, { passive: false });
    return () => list.removeEventListener('wheel', wheel);
  }, []);
  useLayoutEffect(() => {
    selectedEntry.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [selected, selectedIndex, photos.length]);
  return <section className="library" aria-label="사진 라이브러리">
    <div className="library-heading" title={selectionLabel}>
      {openGallery && <button type="button" className="library-gallery" data-has-selection={!!batchPhotoIds.length}
        aria-label={batchPhotoIds.length ? `사진 모아보기 · ${batchPhotoIds.length}장 선택` : '사진 모아보기'}
        onClick={openGallery}><LayoutGrid size={16} aria-hidden="true" />모아보기</button>}
      <span className="library-local">{String(selectedIndex + 1).padStart(2, '0')} / {photos.length}</span>
      {batchPhotoIds.length > 0 && <button type="button" className="library-selection" disabled={!openGallery} onClick={openGallery}
        aria-description={selectionLabel}>{batchPhotoIds.length}장 선택
        <span>현재 {batchPhotoIds.includes(selected) ? '포함' : '제외'}</span></button>}
    </div>
    <div className="photo-list" ref={listRef}>{photos.map((photo, index) => <div className="photo-entry" key={photo.id} ref={selected === photo.id ? selectedEntry : undefined}
      data-batch-selected={batchPhotoIds.includes(photo.id)}>
      <button type="button" className={`photo-item ${selected === photo.id ? 'selected' : ''}`} onClick={() => select(photo.id)} title={photo.name} aria-pressed={selected === photo.id} aria-label={`${photo.name} 선택`}>
        <img src={listImage(photo.src)} alt="" loading="lazy" decoding="async" draggable={false} />
        <span className="photo-index">
          {batchPhotoIds.includes(photo.id) && <Check size={12} aria-hidden="true" />}
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="photo-item-name">{photo.name}</span>
      </button>
      <button type="button" className="photo-remove" onClick={() => remove(photo.id)} disabled={removeDisabled}
        aria-label={`${photo.name} 작업에서 제거`} title="작업에서 제거"><X size={14} aria-hidden="true" /></button>
    </div>)}</div>
    <button className="add-photo" aria-label="사진 추가" title="현재 작업에 사진 추가" onClick={openImport} disabled={importing}>
      <Plus size={20} aria-hidden="true" />
    </button>
  </section>;
}

type RemainingFiles = { files: File[]; reason: string };

function WorkspaceCapacity({ photos }: { photos: Photo[] }) {
  const [bytes, setBytes] = useState<number>();
  const sources = JSON.stringify(photos.map(photo => [photo.src, photo.original?.src]));
  useEffect(() => {
    let active = true;
    workspaceSession.imageBytes(photos).then(value => { if (active) setBytes(value); },
      () => { if (active) setBytes(undefined); });
    return () => { active = false; };
  }, [sources]);
  const size = (n: number) => n < 1024 ? n + 'B' : n < 1024 ** 2 ? (n / 1024).toFixed(1) + 'KiB'
    : n < 1024 ** 3 ? (n / 1024 ** 2).toFixed(1) + 'MiB' : (n / 1024 ** 3).toFixed(2) + 'GiB';
  return <span className="workspace-capacity" title="현재 작업에 포함된 원본과 작업용 이미지의 합계">
    {bytes === undefined ? '용량 확인 중' : `${size(bytes)} 사용 · ${size(workspaceLimits.totalBytes - bytes)} 남음`}
  </span>;
}

function ContinueImport({ remaining, notice, busy, close, proceed }: {
  remaining: RemainingFiles; notice?: string; busy: boolean; close: () => void; proceed: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className="workspace-menu continue-import" aria-labelledby="continue-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="continue-title">남은 사진 {remaining.files.length}장</h2>
    <p>{remaining.reason} 현재 작업을 저장한 뒤 남은 사진을 별도 작업으로 열 수 있습니다.</p>
    {notice && <p role="status">{notice}</p>}
    <footer>
      <button className="secondary-button" disabled={busy} onClick={close}>현재 작업에 머물기</button>
      <button className="primary-button" disabled={busy} onClick={proceed}>{busy ? '저장하고 여는 중…' : '새 작업에 이어 열기'}</button>
    </footer>
  </dialog>;
}

export default function App({ logoRevision = 0 }: { logoRevision?: number } = {}) {
  const desktop = isDesktop();
  const [photos, setPhotos] = useState<Photo[]>(() => import.meta.hot?.data.photos ?? []);
  const [selectedId, setSelectedId] = useState<string>(import.meta.hot?.data.selectedId ?? '');
  const [tab, setTab] = useState<Tab>('look');
  const [frameView, setFrameView] = useState<FrameView>('shape');
  const beforePlacement = useRef<FrameView>('content');
  useLayoutEffect(() => {
    if (frameView !== 'placement') beforePlacement.current = frameView;
  }, [frameView]);
  const [lookPreview, setLookPreview] = useState<LookTrial>();
  const [frameSample, setFrameSample] = useState<{ photo: Photo; capture: FramePreviewCapture }>();
  const [placementTarget, setPlacementTarget] = useState<FooterElement>();
  const [footerGuides, setFooterGuides] = useState(() => {
    try { return localStorage.getItem('photoframe-footer-guides') !== 'off'; }
    catch { return true; }
  });
  const [frameBatchSource, setFrameBatchSource] = useState<string>();
  const [captureBatch, setCaptureBatch] = useState<CaptureBatchRequest>();
  const [batchPhotoIds, setBatchPhotoIds] = useState<string[]>([]);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [mobileTool, setMobileTool] = useState<MobileTool>('look');
  const [toolsHidden, setToolsHidden] = useState(false);
  const [before, setBefore] = useState(false);
  const [zoom, setZoom] = useState(1);
  const backupDialog = useRef<HTMLDialogElement>(null);
  const frameSummary = useRef<{ photos: Photo[]; sourceId: string; targets: string[]; changed: string[] } | null>(null);
  useLayoutEffect(() => {
    if (frameSummary.current?.photos !== photos) frameSummary.current = null;
  }, [photos]);
  const summary = frameSummary.current;
  const matchingSummary = summary && summary.photos === photos && summary.targets.every(id => batchPhotoIds.includes(id))
    && batchPhotoIds.every(id => id === summary.sourceId || summary.targets.includes(id)) ? summary : undefined;
  const newWorkInput = useRef<HTMLInputElement>(null);
  const [fileProgress, setFileProgress] = useState('');
  const [initialImport, setInitialImport] = useState<PhotoProgress>();
  const [importing, setImporting] = useState(false);
  const [remaining, setRemaining] = useState<RemainingFiles>();
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean; framePreview?: BatchTransaction; removal?: PhotoRemoval; batchUndo?: BatchUndo } | null>(null);
  const removals = useRef<PhotoRemoval[]>([]);
  const afterRemoval = useRef<Photo[] | undefined>(undefined);
  const [helpOpen, setHelpOpen] = useState(false);
  const [exportMenu, setExportMenu] = useState<{ retry?: ExportRetry; previewLook?: string; initialPhotoIds?: readonly string[]; holdPreview: boolean;
    proof?: { image: string; lines: string[] } }>();
  const readPreview = useRef<((photo: Photo) => string | undefined) | null>(null);
  const retry = useExportRetry(workspaceSession.id, photos);
  const exportMenuOpen = useRef(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const runtime = desktop ? 'native-helper' : 'wasm';
  const projectLock = useRef(false);
  const waitingForFrameInput = useRef(false);
  const closing = useRef(false);
  const [isClosing, setIsClosing] = useState(false);
  const [usage, setUsage] = useState<WorkspaceUsage>();
  const [workspaceMenu, setWorkspaceMenu] = useState(false);
  const [savedWorks, setSavedWorks] = useState<WorkspaceSummary[]>([]);
  const [listError, setListError] = useState('');
  const [listState, setListState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [listNotice, setListNotice] = useState('');
  const listRequest = useRef(0);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const lookSearchRef = useRef<HTMLInputElement>(null);
  const previewShortcut = useRef<((command: PreviewCommand) => void) | null>(null);
  const runShortcut = useRef<(command: EditorCommand, previewSelection?: boolean) => void>(() => {});
  const fileShortcut = useRef<(key: string) => void>(() => {});
  const gesture = useRef<string | undefined>(undefined);
  const selectedRef = useRef(selectedId);
  const inputRef = useRef<HTMLInputElement>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const libraryRef = useRef<HTMLDivElement>(null);
  const relinkInputRef = useRef<HTMLInputElement>(null);
  const relinkTarget = useRef<string | null>(null);
  const cubeImport = useRef(0);
  const importBusy = useRef(false);
  const exportBusy = useRef(false);
  const holdExportPreview = useRef(false);
  const exportPreview = useRef<{ photoId: string; renderer: NativePhotoRenderer } | undefined>(undefined);
  const nativePreview = useRef<NativePhotoRenderer | null>(null);
  if (!nativePreview.current) nativePreview.current = new NativePhotoRenderer();
  const alive = useRef(true);
  const photoListRef = useRef(photos);
  const { adopt, dispose, downloadBlob, pin, registerSources, releasePhotoSources, retire, withSources } = usePhotoSources(workspaceSession, URL);
  const { ready, restoreProgress, safeToSave, setSafeToSave, saveStatus, setSaveStatus, unsaved, setUnsaved, saveError, setSaveError } =
    useWorkspaceAutosave({ workspaceSession, restoreWorkspace, withSources, photos, selectedId, desktop, closing, isClosing, projectBusy });
  const closeState = useRef({ ready, safeToSave });
  useLayoutEffect(() => {
    if (afterRemoval.current !== photos) afterRemoval.current = undefined;
    photoListRef.current = photos; selectedRef.current = selectedId; closeState.current = { ready, safeToSave };
  }, [photos, selectedId, ready, safeToSave]);
  const photo: Photo | undefined = photos.find(item => item.id === selectedId) ?? photos.at(0);
  const frameBatchOpen = !!photo && frameBatchSource === photo.id;
  const fileBusy = !ready || importing || exporting || projectBusy || isClosing;
  const modalOpen = workspaceMenu || !!remaining || frameBatchOpen || !!captureBatch || galleryOpen || helpOpen;
  const fileActionsDisabled = fileBusy || !!exportMenu || modalOpen;
  // DOM state can lag a completed save by one render. Synchronous events use the live locks.
  const canStartFileAction = () => ready && !modalOpen && !closing.current && !projectLock.current && !importBusy.current
    && !exportBusy.current && !exportMenuOpen.current && !waitingForFrameInput.current;
  useLayoutEffect(() => {
    runShortcut.current = (command, previewSelection) => {
      if (!canStartFileAction() || document.querySelector?.('dialog[open]')) return;
      if (command === 'help') setHelpOpen(true);
      else if (command === 'export') openExportMenu(undefined, previewSelection);
      else if (photo) previewShortcut.current?.(command);
    };
    fileShortcut.current = key => {
      if (!canStartFileAction() || backupDialog.current?.open || document.querySelector?.('dialog[open]')) return;
      if (key === 's') void workspaceAction('file');
      else projectInputRef.current?.click();
    };
  });
  const signatureFooter = photo?.edit.frame === 'split-signature';
  const solverLayout = photo && solverTemplate(photo.edit);
  const supportsFooterEditing = !!photo && photo.edit.frame !== 'none';
  const social = photo && isSocialFrame(photo.edit.frame);
  const overlayMoved = photo && photo.edit.frame !== 'none' && (!!photo.edit.frameDesign?.palettePositions?.[photo.edit.frame]
    || (photo.edit.frame === 'blurred-print' && !!photo.edit.frameDesign?.captureBlockPositions?.['blurred-print'])
    || (isSocialFrame(photo.edit.frame) && !!photo.edit.frameDesign?.socialPositions?.[photo.edit.frame]));
  const canEditFooter = tab === 'frame' && supportsFooterEditing;
  const footerLayout = signatureFooter ? photo.edit.frameDesign?.footerLayout : undefined;
  const decorationPositions = signatureFooter ? undefined : photo?.edit.frameDesign?.decorationPositions;
  const footerActive = canEditFooter && frameView === 'placement';
  const frameCapture = frameSample?.photo === photo ? frameSample?.capture : undefined;
  const displayCapture = tab === 'frame' && !before && frameSample && photo
    && frameSample.photo.id === photo.id && frameSample.photo.src === photo.src
    && frameSample.photo.original?.src === photo.original?.src && frameSample.photo.edit.frame === photo.edit.frame
    && frameSample.photo.edit.frameDesign?.layoutRevision === photo.edit.frameDesign?.layoutRevision
    && frameSample.photo.edit.frameDesign?.captureBlock === photo.edit.frameDesign?.captureBlock
    && studioOptions(frameSample.photo.edit).blurBlock === studioOptions(photo.edit).blurBlock
    ? frameSample.capture : undefined;
  const supportsLink = solverLayout ? solverLayout.moveGroups?.some(group => group.includes('camera') && group.includes('filmName')) : signatureFooter;
  const storedGroup = photo && photo.edit.frame !== 'none' ? photo.edit.frameDesign?.moveGroups?.[photo.edit.frame] : undefined;
  const legacyLinked = !!supportsLink && footerLayout?.cameraFilmLinked === true;
  const hasCustomPlacement = !!overlayMoved || storedGroup !== undefined || (!!photo && !social && (
    (photo.edit.frame !== 'none' && !!photo.edit.frameDesign?.captureBlockPositions?.[photo.edit.frame])
    || (solverLayout
      ? (photo.edit.frame !== 'magazine' && !!photo.edit.frameDesign?.slotPositions)
        || (isSolverFrame(photo.edit.frame) && !!photo.edit.frameDesign?.regionPositions?.[photo.edit.frame])
      : !!(footerLayout?.positions || legacyLinked || decorationPositions))));
  const moveGroup: FooterElement[] = storedGroup ?? (legacyLinked ? ['camera', 'film'] : []);
  const placementPreview = displayCapture?.footerLayout;
  const footerSelection = footerActive && (!frameCapture || placementPreview?.elements.some(e => e.id === placementTarget))
    ? placementTarget : undefined;
  const selectedElement = placementPreview?.elements.find(element => element.id === footerSelection);
  const selectedTextStyle = !footerSelection || footerSelection === 'logo' || footerSelection === 'palette' ? undefined
    : photo?.edit.frame === 'blurred-print' && footerSelection !== 'filmCode'
      ? { size: studioOptions(photo.edit).blurTextSizes?.[footerSelection] }
    : social ? undefined
    : solverLayout ? photo?.edit.frameDesign?.slotStyles?.[slotRole(footerSelection)]
    : signatureFooter && footerSelection !== 'filmCode' ? footerLayout?.styles?.[footerSelection]
    : isEditableDecorationText(footerSelection, photo?.edit.frameDesign?.captureBlock) ? photo?.edit.frameDesign?.decorationStyles?.[footerSelection] : undefined;
  const selectedPlacement = footerSelection && placementPreview
    ? footerSelectionGroup(placementPreview, footerSelection, moveGroup) : undefined;
  const selectedUnit = footerSelection && footerSelection !== 'palette' && placementPreview
    ? footerSelectionGroup(placementPreview, footerSelection, [])?.members.map(item => item.id) : undefined;
  const trial = tab === 'look' && lookPreview?.photo === photo && !before && !importing && !exporting
    && !projectBusy && !workspaceMenu && !exportMenu && !isClosing ? lookPreview : undefined;
  const inspected = trial?.slot === 'A' ? trial.pinned : trial?.candidate;
  const secondLook = trial?.pinned && lookSelectionId(trial.pinned.look) !== lookSelectionId(trial.candidate.look)
    ? trial.candidate : undefined;
  const shownLook = trial?.showApplied ? undefined : inspected;
  const displayedPhoto = useMemo(() => {
    if (!photo || !shownLook) return photo;
    return photo.engine === 'lightcraft'
      ? { ...photo, edit: replaceFilmLook(photo.edit, shownLook.look) }
      : { ...photo, edit: replaceFilmLook(photo.edit, shownLook.look) };
  }, [photo, shownLook]);
  useEffect(() => {
    if (!displayCapture && frameSample) setFrameSample(current => current === frameSample ? undefined : current);
  }, [displayCapture, frameSample]);
  useEffect(() => {
    if (!footerActive) setPlacementTarget(undefined);
  }, [footerActive]);
  useEffect(() => {
    // A frame or crop edit replaces the photo object, without changing the look being compared.
    setLookPreview(candidate => {
      if (!candidate || candidate.photo === photo) return candidate;
      if (!photo || candidate.photo.id !== photo.id || candidate.photo.src !== photo.src ||
        candidate.photo.edit.filmLook !== photo.edit.filmLook || candidate.photo.engine !== photo.engine ||
        (candidate.photo.engine === 'lightcraft' && photo.engine === 'lightcraft' && candidate.photo.edit.cubeLook !== photo.edit.cubeLook)) return;
      return { ...candidate, photo };
    });
  }, [photo]);
  useEffect(() => {
    if (!trial) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      dismissLookPreview();
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [trial]);
  // Keep the open workspace through development updates, including hook-layout changes.
  if (import.meta.hot) {
    import.meta.hot.data.photos = photos;
    import.meta.hot.data.selectedId = selectedId;
  }

  function pendingOutput() {
    if (!document.querySelector?.('.frame-output-controls[data-output-pending]')) return false;
    setFrameView('output');
    setToolsHidden(false);
    setMessage({ text: '출력 규격을 적용하거나 변경을 취소하세요.' });
    return true;
  }
  function openTool(tool: MobileTool) {
    if (tool !== 'frame' && pendingOutput()) return;
    setMobileTool(tool);
    if (tool !== 'photos') setTab(tool);
    setToolsHidden(false);
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Let Fast Refresh and StrictMode reconnect effects before disposing photo URLs.
      queueMicrotask(() => {
        if (alive.current || import.meta.hot?.data.photos?.length) return;
        takeExportPreview();
        dispose();
        retainWorkspaceLuts([]);
      });
    };
  }, []);

  function finishRemoval() {
    afterRemoval.current = undefined;
    for (const { photo } of removals.current.splice(0)) releasePhotoSources(photo, photoListRef.current);
  }

  useEffect(() => {
    // Activation installs the new LUT files before the restored photos commit.
    if (ready && !projectBusy && !projectLock.current) retainWorkspaceLuts([...photoListRef.current, ...removals.current.map(item => item.photo)]);
  }, [photos, message, ready, projectBusy]);

  function restoreWorkspace(restored: RestoredPhotos) {
    setLookPreview(undefined);
    setFrameBatchSource(undefined);
    setCaptureBatch(undefined);
    setGalleryOpen(false);
    setBatchPhotoIds([]);
    openTool('look');
    adopt(restored.urls);
    finishRemoval();
    const oldPhotos = photoListRef.current;
    takeExportPreview();
    holdExportPreview.current = false;
    // Commit file-operation results before releasing their synchronous busy locks.
    flushSync(() => {
      exportMenuOpen.current = false;
      setExportMenu(undefined);
      setMessage(current => current?.framePreview || current?.removal || current?.batchUndo ? null : current);
      setPhotos(restored.photos);
      select(restored.selectedId);
    });
    retire(oldPhotos);
  }
  useEffect(() => {
    if (!desktop) return;
    const keydown = (event: KeyboardEvent) => {
      const command = editorCommand(event);
      if (command) {
        event.preventDefault();
        if (!event.repeat || command === 'larger' || command === 'smaller') runShortcut.current(command);
        return;
      }
      const key = event.key.toLowerCase();
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !['s', 'o'].includes(key)) return;
      event.preventDefault();
      if (!event.repeat) fileShortcut.current(key);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [desktop]);
  useEffect(() => {
    if (!desktop) return;
    const failed = (error: unknown) => {
      const text = `종료하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;
      setSaveError(true); setUnsaved(true); setSaveStatus(text); setMessage({ text, error: true });
    };
    const requestClose = createDesktopCloseHandler({
      state: () => ({ ...closeState.current, busy: waitingForFrameInput.current || projectLock.current || importBusy.current || exportBusy.current }),
      setClosing: value => {
        closing.current = value;
        if (value) { takeExportPreview(); nativePreview.current!.suspend(); }
        else if (!holdExportPreview.current) nativePreview.current!.resume();
        flushSync(() => setIsClosing(value));
      },
      flush: async () => {
        const items = photoListRef.current;
        await withSources(items, () => workspaceSession.flush(items, selectedRef.current));
        setSaveStatus('이 앱에 자동 저장됨'); setSaveError(false); setUnsaved(false);
      },
      prepareClose: drainNativeProcessing,
      resume: resumeNativeProcessing,
      confirmDiscard: confirmDesktopDiscard,
      deferred: () => setMessage({ text: '작업 준비 또는 파일 처리가 끝날 때까지 종료를 보류합니다. 완료 후 다시 닫아 주세요.' }),
      failed,
    });
    return listenForDesktopClose(requestClose, failed);
  }, [desktop]);

  async function inspectStorage(approved?: WorkspaceUsage) {
    if (!safeToSave || !workspaceMenu || projectLock.current || closing.current || importBusy.current || exportBusy.current) return;
    projectLock.current = true;
    flushSync(() => { setProjectBusy(true); setUsage(undefined); setListError(''); });
    try {
      const items = photoListRef.current;
      await withSources(items, () => workspaceSession.flush(items, selectedRef.current));
      const result = approved
        ? await workspaceSession.cleanImages(approved, removals.current.map(item => item.photo))
        : await workspaceSession.usage(removals.current.map(item => item.photo));
      if (alive.current) setUsage(result);
    } catch (error) {
      if (alive.current) setListError(error instanceof Error ? error.message : '저장 공간을 확인하지 못했습니다.');
    } finally {
      projectLock.current = false;
      if (alive.current) setProjectBusy(false);
    }
  }
  async function loadWorkspaces() {
    const request = ++listRequest.current;
    setListState('loading'); setListNotice(''); setSavedWorks([]);
    try {
      let skipped = 0;
      const works = await listWorkspaces(count => { skipped = count; });
      if (!alive.current || request !== listRequest.current) return;
      setSavedWorks(works);
      if (skipped) setListNotice(`형식을 읽지 못한 작업 ${skipped}개를 목록에서 제외했습니다. 저장된 데이터는 유지됩니다.`);
      setListState('ready');
    } catch (error) {
      if (!alive.current || request !== listRequest.current) return;
      setListNotice(error instanceof Error ? error.message : '저장 목록을 읽지 못했습니다.');
      setListState('failed');
    }
  }
  function closeWorkspaces() {
    listRequest.current++;
    setWorkspaceMenu(false);
  }
  async function showWorkspaces() {
    if (!canStartFileAction() || pendingOutput()) return;
    setUsage(undefined); setLookPreview(undefined);
    setWorkspaceMenu(true); setListError('');
    await loadWorkspaces();
  }

  async function workspaceAction(operation: 'file' | 'copy' | 'open' | 'import' | 'continue' | 'new', argument?: string | File | File[], confirmed = false) {
    if (pendingOutput()) return;
    const busy = () => closing.current || projectLock.current || importBusy.current || exportBusy.current;
    if (busy() || waitingForFrameInput.current) return;
    if (operation === 'file' || operation === 'copy' || operation === 'continue' || operation === 'new') {
      if (operation === 'new' && (!Array.isArray(argument) || !argument.length)) return;
      if (!photoListRef.current.length && operation !== 'new') return;
      const field = document.querySelector('.app input[data-frame-draft="invalid"], .app input[data-frame-draft="composing"]') ?? document.activeElement;
      const owner = selectedRef.current;
      let result = finishFrameInputForSave(field);
      if (typeof result !== 'string') {
        waitingForFrameInput.current = true;
        try { result = await result; }
        finally { waitingForFrameInput.current = false; }
        if (!alive.current || busy() || selectedRef.current !== owner) return;
      }
      if (result !== 'ready') {
        const text = result === 'cancelled' ? '글자 조합이 취소되어 저장을 보류했습니다.'
          : result === 'unconfirmed' ? '글자 조합이 끝났는지 확인할 수 없습니다. 입력을 확인한 뒤 다시 저장해 주세요.'
          : `${field?.getAttribute('aria-label') ?? '프레임 입력'} 값을 확인한 뒤 다시 저장해 주세요.`;
        setMessage({ text, error: true }); setListError(text);
        return;
      }
    }
    if (operation === 'file' && !confirmed && backupDialog.current) {
      backupDialog.current.showModal();
      return;
    }
    projectLock.current = true;
    // Commit pending edits and photo selection before capturing the save snapshot.
    flushSync(() => { setLookPreview(undefined); setProjectBusy(true); });
    nativePreview.current!.suspend();
    const items = photoListRef.current, selected = selectedRef.current;
    try {
      await withSources(items, async () => {
        if (operation === 'file') {
          const disconnected = items.flatMap(item => {
            const lut = item.engine === 'lightcraft' && item.edit.cubeLook;
            return lut && !availableExternalLut(lut) ? [item.name + ' · ' + lut.name] : [];
          });
          if (disconnected.length) throw new Error('작업 PNG에 필요한 LUT를 룩 탭에서 다시 연결해 주세요. ' +
            disconnected.length + '장 · ' + disconnected.join(' / '));
          setFileProgress('작업 이미지와 편집값을 준비하는 중…');
          const { blob, filename } = await createWorkspacePng(items, selected, percent => setFileProgress(`작업 PNG 만들기 · ${percent}%`));
          setFileProgress('저장 위치를 선택해 주세요.');
          const saved = await saveBlob(blob, filename, 'workspace-png');
          if (saved) setMessage({ text: desktop ? `${saved.name} · 선택 위치 저장 완료` : '원본과 전체 편집을 작업 파일로 만들었어요. 저장 위치는 브라우저에서 확인해 주세요.' });
          else setMessage({ text: '작업 파일 저장을 취소했습니다.' });
        } else if (operation === 'copy') {
          // A new ID preserves both versions when another tab has saved this workspace.
          await workspaceSession.copy(items, selected);
          finishRemoval();
          flushSync(() => { setSafeToSave(true); setSaveError(false); setUnsaved(false); });
          setMessage({ text: '현재 편집을 별도 작업으로 저장했습니다.' });
        } else {
          // Preserve the current workspace before replacing any photo URLs or editor state.
          if (!safeToSave && items.length) throw new Error('현재 화면을 복사본으로 저장한 뒤 다른 작업을 열어 주세요.');
          if (operation === 'continue' || operation === 'new') {
            const files = operation === 'continue' ? remaining?.files : argument as File[];
            if (!files?.length) return;
            setFileProgress('현재 작업을 저장하는 중…');
            await workspaceSession.flush(items, selected);
            const { added, report } = await preparePhotos(files, []);
            if (!alive.current) return;
            if (added.length) {
              setFileProgress(`새 작업 ${added.length}장 저장 중…`);
              let restored: RestoredPhotos;
              try { restored = await workspaceSession.startNew(added); }
              catch (error) {
                for (const item of added) releasePhotoSources(item, items);
                throw error;
              }
              restoreWorkspace(restored);
              setSafeToSave(true); setSaveError(false); setUnsaved(false);
            }
            report(items.length ? '기존 작업을 저장하고 새 작업에 ' : '새 작업에 ');
            return;
          }
          setFileProgress('기존 작업을 저장하는 중…');
          if (safeToSave) await workspaceSession.save(items, selected);
          setFileProgress('작업 파일과 사진을 확인하는 중…');
          const portable = operation === 'import' ? await readPortableWorkspace(argument as File) : undefined;
          const restored = portable ? await workspaceSession.import(portable.document, portable.luts) : await workspaceSession.open(argument as string, setFileProgress);
          restoreWorkspace(restored); setSafeToSave(true); setSaveError(false); setUnsaved(false);
          setMessage({ text: '원본·보정·프레임을 복원했습니다. 실행 취소 기록은 새로 시작합니다.' });
        }
      });
      closeWorkspaces();
    } catch (error) {
      const text = error instanceof Error ? error.message : '작업을 저장하거나 열지 못했습니다.';
      setListError(text); setMessage({ text, error: true });
    }
    finally { projectLock.current = false; nativePreview.current!.resume(); setFileProgress(''); setProjectBusy(false); }
  }

  function commitPhotoEdit(patch: Partial<NativeEdit> | Partial<Edit>, native: boolean, brushPhoto?: Photo): boolean {
    if (!ready || closing.current || projectLock.current || exportBusy.current || exportMenuOpen.current) return false;
    if ((brushPhoto || 'native' in patch) && (importBusy.current || workspaceMenu)) return false;
    flushSync(() => setPhotos(current => current));
    const current = photoListRef.current, target = current.find(item => item.id === selectedRef.current);
    if (!target || target.id !== photo?.id || (target.engine === 'lightcraft') !== native) return false;
    if (brushPhoto && target !== brushPhoto) return false;
    if ('native' in patch && target.engine === 'lightcraft') {
      if (!brushPhoto && target !== photo) return false;
      if (!brushPhoto && patch.native === target.edit.native && Object.keys(patch).length === 1) return true;
    }
    const group = brushPhoto ? undefined : gesture.current;
    const proposed = current.map(item => {
      if (item !== target) return item;
      if (item.engine === 'lightcraft') {
        const edit = { ...item.edit, ...patch };
        return { ...item, edit, history: recordEdit<NativeEdit>(item.history ?? emptyHistory(), item.edit, edit, group) };
      }
      const edit = { ...item.edit, ...patch };
      return { ...item, edit, history: recordEdit<Edit>(item.history ?? emptyHistory(), item.edit, edit, group) };
    });
    try { workspaceSession.preflightEdits(proposed, target.id); }
    catch (cause) {
      const reason = cause instanceof WorkspaceCapacityError ? cause.message : '편집 설정을 저장할 수 없습니다. 입력값을 확인해 주세요.';
      setMessage({ text: reason + ' 기존 편집은 유지했습니다.', error: true });
      return false;
    }
    if (brushPhoto) gesture.current = undefined;
    flushSync(() => setPhotos(proposed));
    setBefore(false);
    return true;
  }

  function update(patch: Partial<Edit>) { commitPhotoEdit(patch, false); }
  function updateNative(patch: Partial<NativeEdit>, brushPhoto?: Photo) {
    return commitPhotoEdit(patch, true, brushPhoto);
  }
  function setLogoSize(size: number) {
    if (!photo) return;
    updateFrame({ frameDesign: withFrameLogoSize(photo.edit, size) });
  }

  function updateFrame(patch: Partial<FrameSettings>) {
    return commitPhotoEdit(patch, photo?.engine === 'lightcraft');
  }

  function startFooterEditing() {
    if (!photo || !supportsFooterEditing || !canRemovePhoto()) return;
    openTool('frame');
    setBefore(false);
    setFrameView('placement');
    setPlacementTarget(undefined);
  }

  function selectFooterElement(selected: FooterElement) {
    if (photo && canEditFooter && (footerActive || canRemovePhoto())) {
      setFrameView('placement');
      setPlacementTarget(selected);
    }
  }

  function focusFooterElement(selected: FooterElement) {
    selectFooterElement(selected);
    document.querySelector<HTMLButtonElement>(`.frame-footer-hit[data-frame-element="${selected}"]`)?.focus({ preventScroll: true });
  }

  function showFooterGuides(visible: boolean) {
    setFooterGuides(visible);
    try { localStorage.setItem('photoframe-footer-guides', visible ? 'on' : 'off'); }
    catch { /* Keep the preference for this session. */ }
  }

  function moveFooterBlocks(positions: FooterPositions) {
    if (!photo || !canEditFooter || (!footerActive && !canRemovePhoto()) || selectedRef.current !== photo.id) return;
    updateFrame({ frameDesign: withFooterPositions(photo.edit, positions) });
  }

  function restoreFooterPlacement() {
    if (!photo || !footerActive || selectedRef.current !== photo.id) return;
    updateFrame({ frameDesign: resetFooterPlacement(photo.edit) });
  }

  function changeMoveGroup(members: FooterElement[]) {
    if (!photo || !footerActive || selectedRef.current !== photo.id) return;
    const next = members.length || legacyLinked ? members : undefined;
    const design = setFrameMoveGroup({ ...photo.edit.frameDesign }, photo.edit.frame, next);
    updateFrame({ frameDesign: Object.keys(design).length ? design : undefined });
  }

  function toggleGroupMember() {
    if (!selectedUnit?.length) return;
    const retained = moveGroup.filter(id => !selectedUnit.includes(id));
    changeMoveGroup(retained.length < moveGroup.length ? retained : [...retained, ...selectedUnit]);
  }

  function styleFooterText(id: Exclude<FooterElement, 'logo' | 'palette'>, patch: SlotStyle) {
    if (!photo || !footerActive || selectedRef.current !== photo.id
      || (patch.color !== undefined && !isFrameTextHexColor(patch.color))) return;
    function applyToRole<K extends string>(current: Partial<Record<K, SlotStyle>> | undefined, key: K) {
      const styles: Partial<Record<K, SlotStyle>> = { ...current };
      const override = { ...styles[key], ...patch };
      if (override.font === undefined) delete override.font;
      if (override.size === undefined) delete override.size;
      if (override.weight === undefined) delete override.weight;
      if (override.color === undefined) delete override.color;
      if (Object.keys(override).length) styles[key] = override;
      else delete styles[key];
      return Object.keys(styles).length ? styles : undefined;
    }
    if (photo.edit.frame === 'blurred-print' && id !== 'filmCode') {
      const sizes = { ...studioOptions(photo.edit).blurTextSizes };
      if (patch.size === undefined) delete sizes[id];
      else sizes[id] = patch.size;
      updateFrame(studioPatch(photo.edit, { blurTextSizes: Object.keys(sizes).length ? sizes : undefined }));
      return;
    }
    if (solverLayout) {
      const role = slotRole(id), design = { ...photo.edit.frameDesign };
      const styles = applyToRole(design.slotStyles, role);
      if (styles) design.slotStyles = styles;
      else delete design.slotStyles;
      if (photo.edit.frame === 'magazine' && id === 'caption' && Object.hasOwn(patch, 'size')
        && studioOptions(photo.edit).headingSize !== undefined) {
        updateFrame(studioPatch({ frame: photo.edit.frame, frameDesign: design }, { headingSize: undefined }));
      } else updateFrame({ frameDesign: design });
      return;
    }
    if (signatureFooter && id !== 'filmCode') {
      const next = { ...footerLayout };
      const styles = applyToRole(next.styles, id);
      if (styles) next.styles = styles;
      else delete next.styles;
      if (footerLayout || styles) updateFrame({ frameDesign: withSignatureFooterLayout(photo.edit.frameDesign, next) });
      return;
    }
    if (isEditableDecorationText(id, photo.edit.frameDesign?.captureBlock)) {
      const design = { ...photo.edit.frameDesign };
      const styles = applyToRole(design.decorationStyles, id);
      if (styles) design.decorationStyles = styles;
      else delete design.decorationStyles;
      updateFrame({ frameDesign: Object.keys(design).length ? design : undefined });
    }
  }

  function rememberBatchPhotos(ids: string[], excludedId?: string) {
    setBatchPhotoIds(previous => excludedId && previous.includes(excludedId) ? [excludedId, ...ids] : ids);
  }

  function confirmFrameBatch(ids: string[], includeRoll: boolean, includePlace: boolean, includeOutput = includeRoll) {
    if (!frameBatchSource || !ready || closing.current || projectLock.current || importBusy.current || exportBusy.current
      || workspaceMenu || exportMenuOpen.current) throw new Error('다른 작업이 끝난 뒤 프레임을 적용해 주세요.');
    flushSync(() => setPhotos(current => current));
    const current = photoListRef.current;
    if (frameBatchSource !== selectedRef.current) throw new Error('기준 사진이 바뀌었습니다. 현재 사진에서 다시 시작해 주세요.');
    const next = applyFrameBatch(current, frameBatchSource, ids, proposed => workspaceSession.preflightEdits(proposed, frameBatchSource), includeRoll, includePlace, includeOutput);
    const changed = next.filter((item, index) => item !== current[index]);
    frameSummary.current = { photos: changed.length ? next : current, sourceId: frameBatchSource, targets: ids, changed: changed.map(item => item.id) };
    if (changed.length) rememberBatchPhotos(ids, frameBatchSource);
    const applied = ['프레임 모양', includeOutput && '출력 규격', includeRoll && '촬영 정보', includePlace && '문구'].filter(Boolean).join(' · ');
    if (changed.length) {
      flushSync(() => { setPhotos(next); select(changed[0].id); });
      setMessage({ text: `${changed.length}장 적용 완료 · ${applied}`,
        framePreview: desktop ? historyBatchHead(changed[0].history, 'undo') ?? undefined : undefined });
    } else setMessage({ text: includeRoll || includePlace || includeOutput ? '선택한 사진에 이미 같은 설정이 적용되어 있습니다.' : '선택한 사진에 이미 같은 프레임 모양이 적용되어 있습니다.' });
    setFrameBatchSource(undefined);
  }

  function confirmCaptureBatch(ids: string[], values: CaptureValues, show: boolean | CaptureVisibility, fillMissing: boolean) {
    if (!captureBatch || !ready || closing.current || projectLock.current || importBusy.current || exportBusy.current
      || workspaceMenu || exportMenuOpen.current) throw new Error('다른 작업이 끝난 뒤 촬영 정보를 적용해 주세요.');
    flushSync(() => setPhotos(current => current));
    const current = photoListRef.current, selected = selectedRef.current;
    const next = applyCaptureBatch(current, ids, values, show, proposed => workspaceSession.preflightEdits(proposed, selected), fillMissing);
    const changed = next.filter((item, index) => item !== current[index]);
    if (changed.length && captureBatch.scope !== 'current') rememberBatchPhotos(ids, captureBatch.scope === 'roll' ? selected : undefined);
    if (changed.length) {
      const batch = historyBatchHead(changed[0].history, 'undo');
      flushSync(() => setPhotos(next));
      setBefore(false);
      setMessage({ text: changed.length + '장에 촬영 정보를 적용했습니다.',
        batchUndo: batch ? { photoId: changed[0].id, batch, label: '촬영 정보' } : undefined });
    } else setMessage({ text: fillMissing ? '선택한 사진에 채울 수 있는 빈 항목이 없습니다.' : '선택한 사진에 이미 같은 촬영 정보가 적용되어 있습니다.' });
    setCaptureBatch(undefined);
  }

  function updateFilmLook(look?: FilmLook | ExternalLutReference, linkedFile?: File) {
    if (!ready || closing.current || projectLock.current || importBusy.current || exportBusy.current
      || workspaceMenu || exportMenuOpen.current) return;
    setLookPreview(undefined);
    flushSync(() => setPhotos(current => current));
    const current = photoListRef.current, target = current.find(p => p.id === selectedRef.current);
    if (!target || target.id !== photo?.id) return;
    if (look && 'sha256' in look && target.engine !== 'lightcraft') return;
    if (!linkedFile && sameFilmLook(target, look)) return;
    const group = gesture.current;
    const proposed = current.map(p => {
      if (p !== target) return p;
      if (p.engine === 'lightcraft') {
        const edit = replaceFilmLook(p.edit, look);
        return { ...p, edit, history: recordEdit(p.history ?? emptyHistory<NativeEdit>(), p.edit, edit, group) };
      }
      const edit = replaceFilmLook(p.edit, look);
      return { ...p, edit, history: recordEdit(p.history ?? emptyHistory<Edit>(), p.edit, edit, group) };
    });
    try { workspaceSession.preflightEdits(proposed, target.id); }
    catch {
      setMessage({ text: '룩을 저장할 수 없어 기존 편집을 유지했습니다.', error: true });
      return;
    }
    if (linkedFile && look && 'sha256' in look) registerPortableLuts([{ sha256: look.sha256, file: linkedFile }]);
    flushSync(() => setPhotos(proposed));
    setBefore(false);
  }
  function previewFilmLook(candidate?: LookPreview) {
    if (!candidate || !photo) {
      setLookPreview(undefined);
      return;
    }
    setLookPreview(current => {
      if (current?.photo !== photo || !current.pinned) return { photo, candidate, slot: 'B', showApplied: false };
      if (lookSelectionId(candidate.look) === lookSelectionId(current.pinned.look)) {
        return { ...current, slot: 'A', showApplied: false };
      }
      return { ...current, candidate, slot: 'B', showApplied: false };
    });
    setBefore(false);
  }
  function copyFilmLookToSelection() {
    if (!photo || !ready || closing.current || projectLock.current || importBusy.current || exportBusy.current ||
      exportMenuOpen.current || workspaceMenu || lookPreview) return;
    const sourceId = photo.id;
    flushSync(() => setPhotos(current => current));
    if (sourceId !== selectedRef.current) return;
    const current = photoListRef.current;
    const targets = batchPhotoIds.filter(id => id !== sourceId);
    if (!targets.length) return;
    try {
      const next = applyFilmLookBatch(current, sourceId, targets, proposed => workspaceSession.preflightEdits(proposed, sourceId));
      const changed = next.filter((item, index) => item !== current[index]);
      if (!changed.length) {
        setMessage({ text: '선택한 사진에 이미 같은 룩과 강도가 적용되어 있습니다.' });
        return;
      }
      const batch = historyBatchHead(changed[0].history, 'undo');
      flushSync(() => setPhotos(next));
      setBefore(false);
      setMessage({ text: `${changed.length}장에 룩과 강도를 복사했습니다.`,
        batchUndo: batch ? { photoId: changed[0].id, batch, label: '룩' } : undefined });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '룩을 복사하지 못했습니다.', error: true });
    }
  }
  function dismissLookPreview() {
    setLookPreview(undefined);
    lookSearchRef.current?.focus();
  }
  function applyLookPreview(candidate: LookPreview) {
    updateFilmLook(candidate.look);
    lookSearchRef.current?.focus();
  }
  function changePreviewStrength(strength: number) {
    const change = (preview: LookPreview): LookPreview => preview.look
      ? { ...preview, look: { ...preview.look, strength } } : preview;
    setLookPreview(current => current && current.photo === photo ? {
      ...current,
      candidate: change(current.candidate),
      pinned: current.pinned && change(current.pinned),
      showApplied: false,
    } : current);
  }
  async function importCube(file: File) {
    if (photo?.engine !== 'lightcraft') return;
    const request = ++cubeImport.current;
    const workspaceId = workspaceSession.id;
    const pending = photo.edit.cubeLook;
    const missing = pending && !availableExternalLut(pending) ? pending : undefined;
    try {
      const linked = await validateExternalLutFile(file, missing);
      // A later selection/edit takes priority over the completed file check.
      if (alive.current && request === cubeImport.current && workspaceSession.id === workspaceId && selectedRef.current === photo.id
        && photoListRef.current.find(item => item.id === photo.id) === photo) {
        updateFilmLook(linked, file);
      }
    } catch (reason) {
      if (alive.current && request === cubeImport.current && workspaceSession.id === workspaceId && selectedRef.current === photo.id) {
        setMessage({ text: reason instanceof Error ? reason.message : String(reason), error: true });
      }
    }
  }

  function select(id: string) {
    if (id !== selectedRef.current) nativePreview.current!.stop();
    setPlacementTarget(undefined);
    setLookPreview(undefined);
    gesture.current = undefined; setSelectedId(id); setBefore(false); setZoom(1);
  }
  function travel(direction: 'undo' | 'redo', batchUndo?: BatchUndo) {
    if (!ready || closing.current || projectLock.current || importBusy.current || exportBusy.current || workspaceMenu || exportMenuOpen.current) return;
    if (pendingOutput()) return;
    setLookPreview(undefined);
    flushSync(() => setPhotos(current => current));
    const current = photoListRef.current, selected = selectedRef.current;
    let proposed: Photo[];
    const target = batchUndo?.photoId ?? selected;
    if (batchUndo && historyBatchHead(current.find(item => item.id === target)?.history, 'undo')?.id !== batchUndo.batch.id) {
      setMessage({ text: `${batchUndo.label} 적용 뒤 편집 기록이 변경되었습니다. 사진별 편집 기록에서 확인해 주세요.` });
      return;
    }
    try { proposed = travelPhotoHistory(current, target, direction, next => {
      try { workspaceSession.preflightEdits(next, selected); }
      catch (cause) { throw new Error('이 편집 기록을 적용하면 작업 저장 한도를 넘거나 저장할 수 없는 설정이 됩니다.', { cause }); }
    }); }
    catch (error) {
      setMessage({ text: `${error instanceof Error ? error.message : '편집 기록을 적용하지 못했습니다.'} 현재 편집과 실행 취소 기록을 유지했습니다.`, error: true });
      return;
    }
    gesture.current = undefined;
    flushSync(() => setPhotos(proposed));
    setBefore(false);
    if (batchUndo) setMessage({ text: `${batchUndo.label} 일괄 적용을 되돌렸습니다.` });
  }
  async function saveBlob(blob: Blob, filename: string, kind: SaveKind) {
    return saveOutput(blob, filename, kind, downloadBlob, percent => setFileProgress(`파일 기록 중 · ${percent}%`));
  }
  function takeExportPreview(target?: Photo) {
    const saved = exportPreview.current;
    exportPreview.current = undefined;
    if (saved && target?.engine === 'lightcraft' && saved.photoId === target.id && saved.renderer.hasIdleCompact(target)) {
      return saved.renderer;
    }
    saved?.renderer.stop();
  }
  function shareFinishedPhotos() {
    backupDialog.current?.close();
    if (workspaceMenu) flushSync(closeWorkspaces);
    runShortcut.current('export');
  }
  function openExportMenu(framePreview?: BatchTransaction, previewSelection = false) {
    if (!photo || !canStartFileAction()) return;
    if (pendingOutput()) return;
    if (framePreview) {
      const current = new Map(photoListRef.current.map(item => [item.id, item]));
      const stillApplied = framePreview.members.every(id =>
        current.get(id)?.history?.batches?.past.some(batch => batch?.id === framePreview.id));
      if (!stillApplied) {
        setMessage({ text: '프레임 적용 대상이나 편집 기록이 바뀌었습니다. 현재 사진은 내보내기에서 확인할 수 있습니다.' });
        return;
      }
    }
    const original = photo.original ?? photo;
    const holdPreview = desktop && photo.engine === 'lightcraft' && original.width * original.height > 12_000_000;
    exportMenuOpen.current = true;
    holdExportPreview.current = holdPreview;
    if (holdPreview && photo.engine === 'lightcraft' && photo.edit.frame === 'exif-bar' && !framePreview) {
      const renderer = nativePreview.current!.takeCompactPreview(photo);
      if (renderer) exportPreview.current = { photoId: photo.id, renderer };
    }
    if (holdPreview) nativePreview.current!.suspend();
    // Hide the trial while exporting. The dialog only receives committed photos.
    const image = desktop && !shownLook && !framePreview && !previewSelection && !batchPhotoIds.length ? readPreview.current?.(photo) : undefined;
    const proof = image ? { image, lines: frameCapture?.lines.map(line => line.text) ?? [] } : undefined;
    setExportMenu({ retry:retry.read(), previewLook:shownLook?.name,
      initialPhotoIds: previewSelection ? batchPhotoIds : framePreview?.members, holdPreview, proof });
  }
  function canRemovePhoto() {
    return ready && !closing.current && !projectLock.current && !importBusy.current && !exportBusy.current &&
      !exportMenuOpen.current && !workspaceMenu && !frameBatchSource && !captureBatch && !galleryOpen;
  }

  function focusSelectedPhoto() {
    (libraryRef.current?.querySelector<HTMLButtonElement>('.photo-item.selected') ?? importButtonRef.current)?.focus();
  }

  function removePhoto(id: string) {
    if (!canRemovePhoto() || pendingOutput()) return;
    flushSync(() => setPhotos(current => current));
    const current = photoListRef.current;
    const index = current.findIndex(item => item.id === id);
    if (index < 0) return;
    const removed = { photo: current[index], index, selected: selectedRef.current === id, marked: batchPhotoIds.includes(id) };
    const next = withoutBatchParticipant(current, id);
    removals.current.push(removed);
    afterRemoval.current = next;
    const expired = removals.current.length > removalLimit ? removals.current.shift() : undefined;
    if (relinkTarget.current === id) relinkTarget.current = null;
    gesture.current = undefined;
    flushSync(() => {
      setPhotos(next);
      setBatchPhotoIds(ids => ids.filter(value => value !== id));
      if (removed.selected) select((next[index] ?? next[index - 1])?.id ?? '');
      setMessage({ text: removed.photo.name + ' 사진을 작업에서 뺐습니다.', removal: removed });
    });
    if (expired) releasePhotoSources(expired.photo, [...next, ...removals.current.map(item => item.photo)]);
    focusSelectedPhoto();
  }

  function undoPhotoRemoval(removed: PhotoRemoval) {
    if (!canRemovePhoto() || removals.current.at(-1) !== removed || pendingOutput()) return;
    const current = photoListRef.current;
    if (current.some(item => item.id === removed.photo.id)) return;
    const next = restoreBatchParticipant(current, removed.photo, removed.index);
    const selected = removed.selected || !current.length ? removed.photo.id : selectedRef.current;
    try { workspaceSession.preflightEdits(next, selected); }
    catch { setMessage({ text: '작업 한도 안에서 사진을 되돌릴 수 있습니다.', error: true, removal: removed }); return; }
    removals.current.pop();
    afterRemoval.current = removals.current.length ? next : undefined;
    flushSync(() => {
      setPhotos(next);
      if (removed.marked) setBatchPhotoIds(ids => next.filter(item =>
        item.id === removed.photo.id || ids.includes(item.id)).map(item => item.id));
      if (selected !== selectedRef.current) select(selected);
      setMessage({ text: removed.photo.name + ' 사진을 다시 넣었습니다.' });
    });
    focusSelectedPhoto();
  }

  function openSample() {
    if (!ready || closing.current || projectLock.current || importBusy.current || exportBusy.current || photoListRef.current.length) return;
    const sample = demoPhotos.find(item => item.id === 'mountains');
    if (!sample) return;
    finishRemoval();
    setMessage(null);
    setPhotos([{ ...sample, engine: 'lightcraft', edit: initialNativeEdit({ ...initialEdit, frameDesign: { layoutRevision: 1 } }), history: undefined }]);
    select(sample.id);
    openTool('look');
  }
  async function preparePhotos(files: File[], current: Photo[], onProgress?: (progress: PhotoProgress) => void) {
    const errors: string[] = [];
    const added: Photo[] = [];
    let remaining: RemainingFiles | undefined;
    let untagged = false;
    for (const [index, file] of files.entries()) {
      if (current.length + added.length >= workspaceLimits.photos) {
        remaining = { files: files.slice(index), reason: `한 작업에 최대 ${workspaceLimits.photos}장까지 열 수 있습니다.` };
        break;
      }
      try {
        if (onProgress) onProgress({ completed: index, total: files.length, failed: errors.length });
        else setFileProgress(`사진 여는 중 · ${index}/${files.length}장 확인 · ${added.length}장 열림 · ${errors.length}장 실패`);
        const prepared = await preparePrecisionImport(file);
        if (!alive.current) break;
        const { src, originalSrc } = registerSources(prepared.blob, file, prepared.thumbnail);
        const candidate: Photo = { id: crypto.randomUUID(), name: file.name, src, width: prepared.width, height: prepared.height,
          original: { src: originalSrc, width: prepared.originalWidth, height: prepared.originalHeight }, metadata: prepared.metadata,
          engine: 'lightcraft', edit: initialNativeEdit({ ...initialEdit, frameDesign: { layoutRevision: 1 } }) };
        try { await workspaceSession.preflightSources([...current, ...added, candidate], added[0]?.id ?? candidate.id); }
        catch (error) { releasePhotoSources(candidate, []); throw error; }
        if (!alive.current) { releasePhotoSources(candidate, []); break; }
        added.push(candidate);
        if (prepared.colorOrigin === 'Untagged') untagged = true;
      } catch (reason) {
        if (reason instanceof WorkspaceImageLimitError || reason instanceof WorkspaceCapacityError) {
          remaining = { files: files.slice(index), reason: reason.message };
          break;
        }
        errors.push(`${file.name}: ${reason instanceof Error ? reason.message : '사진을 열지 못했습니다.'}`);
      }
    }
    if (!alive.current) for (const item of added) releasePhotoSources(item, []);
    const report = (prefix = '') => {
      setRemaining(remaining);
      setListError('');
      const text = [errors.length ? `${prefix}${added.length + errors.length}장 확인 · ${added.length}장 열림 · ${errors.length}장 실패`
        : added.length ? `${prefix}${added.length}장을 열었습니다.` : '',
        untagged ? '색상 프로파일이 없는 RGB 원본은 sRGB로 해석했습니다.' : '', ...errors].filter(Boolean).join(' ');
      setMessage(text ? { text, error: errors.length > 0 } : null);
    };
    return { added, report };
  }
  async function importFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length || closing.current || importBusy.current || exportBusy.current || projectLock.current || pendingOutput()) return;
    importBusy.current = true;
    nativePreview.current!.suspend();
    setImporting(true);
    const current = photoListRef.current;
    try {
      const { added, report } = await preparePhotos(files, current, current.length ? undefined : setInitialImport);
      if (!alive.current) return;
      if (added.length) {
        // A pending edit may have committed while the new sources were being decoded.
        if (photoListRef.current !== current) {
          try { workspaceSession.preflightEdits([...photoListRef.current, ...added], added[0].id); }
          catch {
            for (const candidate of added) releasePhotoSources(candidate, photoListRef.current);
            setMessage({ text: '편집 후 작업 한도를 넘어 사진을 추가하지 못했습니다. 현재 편집은 유지했습니다.', error: true });
            return;
          }
        }
        flushSync(() => { setPhotos(current => [...current, ...added]); select(added[0].id); openTool('look'); });
      }
      report();
    } finally {
      importBusy.current = false;
      nativePreview.current!.resume();
      if (alive.current) { setImporting(false); setInitialImport(undefined); setFileProgress(''); }
    }
  }

  async function relinkFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const targetId = relinkTarget.current;
    event.target.value = '';
    if (!file || !targetId || closing.current || importBusy.current || exportBusy.current || projectLock.current) return;
    importBusy.current = true;
    nativePreview.current!.suspend();
    setImporting(true);
    try {
      const previous = photoListRef.current.find(item => item.id === targetId);
      if (!previous) throw new Error('다시 연결할 사진이 없습니다.');
      const same = await workspaceSession.sameOriginal(previous, file);
      if (!alive.current || closing.current) return;
      if (same !== true) {
        const reason = same === false ? '기존 원본과 내용이 다릅니다.' : '기존 원본과 같은 파일인지 확인할 수 없습니다.';
        if (!window.confirm(`${reason}\n${previous.name} → ${file.name}\n보정과 프레임은 유지하고 이 작업의 사진을 교체할까요? 디스크 원본은 바뀌지 않습니다.`)) {
          setMessage({ text: '사진 교체를 취소했습니다. 기존 편집을 유지합니다.' });
          return;
        }
      }
      const tiff = await isTiffFile(file);
      if (tiff && previous.engine !== 'lightcraft') throw new Error('TIFF는 정밀 보정 사진으로 새로 열어 주세요. 기존 일반 보정값은 자동 변환하지 않습니다.');
      const prepared = previous.engine === 'lightcraft' ? await preparePrecisionImport(file, previous.edit.native) : await prepareImport(file);
      if (previous.engine === 'lightcraft') {
        const current = photoListRef.current.find(item => item.id === targetId);
        if (!current || current.engine !== 'lightcraft') throw new Error('다시 연결할 정밀 보정 사진이 없습니다.');
        const latest = serializeNativeSettings(current.edit.native);
        if (latest !== serializeNativeSettings(previous.edit.native)) {
          await validateNativeSource(file, current.edit.native);
          const after = photoListRef.current.find(item => item.id === targetId);
          if (after?.engine !== 'lightcraft' || serializeNativeSettings(after.edit.native) !== latest) throw new Error('사진을 연결하는 동안 보정값이 바뀌었습니다. 현재 편집을 유지했으니 다시 연결해 주세요.');
        }
      }
      if (!alive.current) return;
      const { src, originalSrc } = registerSources(prepared.blob, file, prepared.thumbnail);
      const replacement = { name: file.name, src, width: prepared.width, height: prepared.height,
        original: { src: originalSrc, width: prepared.originalWidth, height: prepared.originalHeight }, metadata: prepared.metadata, credit: undefined };
      const replaceSource = (item: Photo): Photo => {
        if (item.id !== targetId) return item;
        if (!item.edit.frameDesign?.acceptScannerExif) return { ...item, ...replacement };
        const { acceptScannerExif, ...frameDesign } = item.edit.frameDesign;
        if (item.engine === 'lightcraft') return { ...item, ...replacement, edit: { ...item.edit, frameDesign } };
        return { ...item, ...replacement, edit: { ...item.edit, frameDesign } };
      };
      const candidate = replaceSource(previous);
      const checked = photoListRef.current;
      try {
        await workspaceSession.preflightSources(checked.map(replaceSource), selectedRef.current);
        if (photoListRef.current !== checked) workspaceSession.preflightEdits(photoListRef.current.map(replaceSource), selectedRef.current);
      }
      catch (error) { releasePhotoSources(candidate, []); throw error; }
      if (!alive.current) { releasePhotoSources(candidate, []); return; }
      flushSync(() => setPhotos(current => current.map(replaceSource)));
      releasePhotoSources(previous, [...photoListRef.current, ...removals.current.map(item => item.photo)]);
      setMessage({ text: '사진을 다시 연결했습니다. 보정값과 프레임 설정은 유지됩니다.' });
    } catch (reason) {
      if (alive.current) setMessage({ text: reason instanceof Error ? reason.message : '사진을 다시 연결하지 못했습니다.', error: true });
    } finally {
      importBusy.current = false;
      nativePreview.current!.resume();
      if (alive.current) setImporting(false);
    }
  }

  const pendingRemoval = removals.current.at(-1);
  const undoRemoved = pendingRemoval && afterRemoval.current === photos;
  function undoLast() {
    if (pendingRemoval && undoRemoved) undoPhotoRemoval(pendingRemoval);
    else travel('undo');
  }
  const libraryProps: LibraryProps = {
    photos, selected: selectedId, select: id => { if (!pendingOutput()) select(id); }, remove: removePhoto, removeDisabled: !canRemovePhoto(),
    openImport: () => { if (canStartFileAction() && !pendingOutput()) inputRef.current?.click(); }, importing: fileActionsDisabled,
    batchPhotoIds,
    openGallery: desktop && photos.length > 1 && !fileActionsDisabled ? () => { if (!pendingOutput()) setGalleryOpen(true); } : undefined,
  };
  const historyBusy = !ready || importing || exporting || projectBusy || isClosing || workspaceMenu || !!exportMenu;
  const undoIssue = undoRemoved ? undefined : historyTravelIssue(photos, selectedId, 'undo');
  const redoIssue = historyTravelIssue(photos, selectedId, 'redo');
  const needsSaveCheck = !safeToSave || !!saveError;
  const actions = <div className="edit-actions" role="group" aria-label="편집 기록">
    {!message && pendingRemoval && <button type="button" disabled={!canRemovePhoto()} aria-label="뺀 사진 복구"
      title={pendingRemoval.photo.name + ' 다시 넣기'} onClick={() => undoPhotoRemoval(pendingRemoval)}>복구</button>}
    <button aria-label="실행 취소" title={undoRemoved ? pendingRemoval.photo.name + ' 다시 넣기 (Ctrl+Z)' : undoIssue ?? '실행 취소 (Ctrl+Z)'} disabled={historyBusy || !!undoIssue} onClick={undoLast}><Undo2 size={17} /></button>
    <button aria-label="다시 실행" title={redoIssue ?? '다시 실행 (Ctrl+Shift+Z)'} disabled={historyBusy || !!redoIssue} onClick={() => travel('redo')}><Redo2 size={17} /></button>
  </div>;
  return <><div className={`app ${toolsHidden ? 'preview-expanded' : ''}`} data-tool={mobileTool} data-look-trial={trial ? true : undefined} inert={!ready || initialImport || projectBusy || isClosing ? true : undefined}
    onPointerDownCapture={event => { const target = event.target as Element; gesture.current = !target.closest('dialog') && target.closest('input[type=range], .curve-point, .mask-handle') ? crypto.randomUUID() : undefined; }}
    onPointerUpCapture={() => { gesture.current = undefined; }} onPointerCancelCapture={() => { gesture.current = undefined; }}
    onKeyDownCapture={event => {
      const command = workspaceCommand(event, !!document.querySelector?.('dialog[open]'));
      if (command === 's' || command === 'o' || command === 'block') {
        event.preventDefault();
        if (command !== 'block' && !event.repeat) fileShortcut.current(command);
      } else if (command === 'undo' || command === 'redo') {
        if (!ready || closing.current || projectLock.current || importBusy.current || exportBusy.current || workspaceMenu || exportMenuOpen.current) return;
        event.preventDefault();
        if (command === 'undo') undoLast(); else travel(command);
      } else if (command === 'slider') gesture.current = crypto.randomUUID();
    }} onKeyUpCapture={() => { gesture.current = undefined; }}>
    <header className="app-header">
      <div className="brand">
        <span className="brand-mark"><span /></span>
        <span>PhotoFrame<span className="brand-studio">Studio</span></span>
      </div>
      <div className="header-files" role="group" aria-label="작업과 사진">
        <button className="secondary-button" aria-label="작업 관리 · 저장·열기" aria-haspopup="dialog"
          title="작업 저장·열기" onClick={showWorkspaces} disabled={fileActionsDisabled}>
          <FolderOpen size={17} aria-hidden="true" /><span>작업 관리</span>
        </button>
        {desktop && !!photos.length && <button className="secondary-button new-work-button" disabled={fileActionsDisabled}
          aria-label="새 작업으로 열기" title="열린 작업을 저장하고 다른 사진으로 시작합니다" onClick={() => { if (!pendingOutput()) newWorkInput.current?.click(); }}>
          <FilePlus2 size={16} aria-hidden="true" /><span>새 작업</span>
        </button>}
        <button ref={importButtonRef} className="secondary-button import-button" aria-label={importing ? '사진 여는 중' : photos.length ? '사진 추가 · 현재 작업에 추가' : '사진 열기'}
          title={photos.length ? '현재 작업에 사진 추가' : '사진 열기'} onClick={libraryProps.openImport} disabled={fileActionsDisabled}>
          {importing ? <LoaderCircle size={17} className="spin" /> : <ImagePlus size={17} aria-hidden="true" />}
          <span>{importing ? '여는 중' : photos.length ? '사진 추가' : '사진 열기'}</span>
        </button>
      </div>
      {!!photo && actions}
      <div className="header-actions">
        <button className="workspace-status" data-alert={needsSaveCheck || undefined} disabled={fileActionsDisabled}
          onClick={showWorkspaces} aria-haspopup="dialog" aria-label={`작업 저장 상태: ${saveStatus}`} aria-describedby="save-detail">
          {needsSaveCheck ? <CircleAlert size={15} aria-hidden="true" /> : unsaved
            ? <span className="status-dot" /> : <Check size={15} aria-hidden="true" />}
          {needsSaveCheck ? '저장 확인 필요' : unsaved ? '저장 중…' : '자동 저장됨'}
          <span className="save-detail" id="save-detail" role="tooltip"><WorkspaceCapacity photos={photos} /></span>
        </button>
        <button className="icon-button help-trigger" aria-label="작업실 도움말" title={desktop ? '도움말과 단축키 (F1)' : '작업실 도움말'}
          aria-keyshortcuts={desktop ? 'F1' : undefined} onClick={() => setHelpOpen(true)}>
          <CircleHelp size={17} />{desktop && <span>F1</span>}
        </button>
        <button className="primary-button export-button" title={desktop ? '내보내기 설정 열기 (Ctrl+Shift+E)' : undefined}
          aria-keyshortcuts={desktop ? 'Control+Shift+E' : undefined} onClick={() => openExportMenu()} disabled={!photo || fileActionsDisabled} aria-label="사진 내보내기">
          {exporting ? <LoaderCircle size={17} className="spin" /> : <ArrowDownToLine size={17} />}<span>{exporting ? '내보내는 중' : desktop && batchPhotoIds.length ? `선택 ${batchPhotoIds.length}장 내보내기` : '내보내기'}</span>
        </button>
      </div>
      <input ref={newWorkInput} className="sr-only" tabIndex={-1} type="file" multiple accept={photoTypes} aria-label="새 작업에 넣을 사진 선택"
        onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void workspaceAction('new', files); }} />
      <input ref={inputRef} className="sr-only" tabIndex={-1} type="file" multiple accept={photoTypes} aria-label="JPG·PNG·16비트 TIFF 사진 가져오기" onChange={importFiles} />
      <input ref={relinkInputRef} className="sr-only" tabIndex={-1} type="file" accept={photoTypes} aria-label="연결이 끊긴 사진 다시 선택" onChange={relinkFile} />
    </header>
    {saveError && <div className="workspace-save-error" role="alert"><button disabled={fileActionsDisabled} onClick={showWorkspaces}>저장되지 않은 변경이 있습니다 · 작업 보관하기</button></div>}
    {photo && displayedPhoto ? <>
    <main className="workspace editor-workspace">
      <div className="preview-slot">
        <Preview key={runtime} logoRevision={logoRevision}
          shortcutRef={previewShortcut} shortcutsDisabled={fileActionsDisabled} photo={displayedPhoto} before={before} setBefore={value => { setLookPreview(undefined); setBefore(value); }} zoom={zoom} setZoom={setZoom}
          brush={inactiveBrush} brushError={text => setMessage({ text, error: true })}
          maskOverlay={false} update={update} updateNative={updateNative} nativeMaskId={null} nativeRenderer={nativePreview.current} runtime={runtime} paused={!ready || exporting || importing || projectBusy || isClosing || !!exportMenu?.holdPreview}
          onFrameCapture={tab === 'frame' ? setFrameSample : undefined}
          footerEditing={footerActive}
          toggleFooterEditing={supportsFooterEditing
            ? footerActive ? () => setFrameView(beforePlacement.current) : startFooterEditing
            : undefined}
          footerOverlay={canEditFooter && !shownLook ? (layoutReady, crop) => <FooterOverlay key={JSON.stringify([photo.id, photo.edit.frame])}
            crop={crop} preview={layoutReady ? frameCapture?.footerLayout : undefined}
            editing={footerActive} showGuides={footerActive && footerGuides} moveGroup={moveGroup} selected={footerSelection}
            select={selectFooterElement} move={moveFooterBlocks} /> : undefined}
          trialBase={shownLook ? photo : undefined} trialName={shownLook?.name} readPreview={readPreview}
          trial={trial && inspected && <span className="look-test-status">
            <span role="status">{trial.showApplied ? '적용 중인 룩 표시 · 후보 ' : '룩 미리 보기 · '}
              {trial.pinned ? trial.slot + ' · ' : ''}{inspected.name}</span>
            <button type="button" className="frame-action" aria-pressed={trial.showApplied}
              onClick={() => setLookPreview({ ...trial, showApplied: !trial.showApplied })}>현재 룩과 비교</button>
            <button type="button" className="frame-action" onClick={() => applyLookPreview(inspected)}>후보 적용</button>
            <button type="button" className="frame-action" onClick={dismissLookPreview}>미리 보기 닫기</button>
          </span>}
          toolsHidden={toolsHidden} toggleTools={() => setToolsHidden(value => !value)} relinking={importing}
          relink={() => { relinkTarget.current = photo.id; relinkInputRef.current?.click(); }} />
      </div>
      <Controls photo={photo} changeNative={native => updateNative({ native })} frameSample={displayCapture}
        openExport={fileActionsDisabled ? undefined : () => openExportMenu()}
        footerEditor={footerActive && <FooterStyleControls custom={hasCustomPlacement}
          showGuides={footerGuides} setShowGuides={showFooterGuides}
          shortcuts={placementPreview?.elements.map(({ id }) => id) ?? []}
          measuring={!!placementPreview && !frameCapture}
          select={focusFooterElement} position={selectedPlacement?.position} canMove={selectedPlacement?.canMove}
          setPosition={(axis, value) => {
            if (!frameCapture) return;
            const placement = selectedPlacement?.place(axis, value / 100);
            if (placement?.moved) moveFooterBlocks(placement.positions);
          }}
          autoPlaced={selectedPlacement?.isCaptureBlock}
          moveGroup={moveGroup} grouped={!!selectedUnit?.some(id => moveGroup.includes(id))}
          toggleGroupMember={selectedUnit?.length ? toggleGroupMember : undefined}
          clearGroup={() => changeMoveGroup([])}
          arrangeTools={<FrameArrangeControls preview={frameCapture?.footerLayout} selected={footerSelection} moveGroup={moveGroup}
            withinSlot={social && footerSelection !== 'palette'} move={moveFooterBlocks} />}
          canResizeText={photo.edit.frame === 'blurred-print'}
          canStyleText={!social && footerSelection !== 'palette' && (!!solverLayout || signatureFooter || isEditableDecorationText(footerSelection, photo?.edit.frameDesign?.captureBlock))}
          selected={footerSelection} text={selectedElement?.text} sizeFitted={selectedElement?.sizeFitted}
          renderedStyle={selectedElement?.textStyle} fittedSize={selectedElement?.fittedSize}
          override={footerSelection === 'caption' && photo.edit.frame === 'magazine' && studioOptions(photo.edit).headingSize !== undefined
            ? { ...selectedTextStyle, size: studioOptions(photo.edit).headingSize } : selectedTextStyle}
          defaultFont={photo.edit.captionFont} defaultSize={photo.edit.captionSize} defaultColor={inheritedFrameTextColor(photo.edit)}
          logoSize={frameLogoSize(photo.edit)} setLogoSize={setLogoSize}
          onApplyLogoSize={solverLayout && isSolverFrame(photo.edit.frame) && photo.edit.frameDesign?.explicitLogoSizePercent?.[photo.edit.frame] === undefined
            ? () => setLogoSize(frameLogoSize(photo.edit)) : undefined}
          paletteEditor={footerSelection === 'palette' && <PaletteControls edit={photo.edit} update={updateFrame} />}
          restore={restoreFooterPlacement} applyStyle={styleFooterText} />}
        updateFrame={updateFrame} openFrameBatch={photos.length > 1 && !importing && !exporting && !projectBusy
          ? () => { if (!pendingOutput()) setFrameBatchSource(photo.id); } : undefined}
        openCaptureBatch={!importing && !exporting && !projectBusy ? request => { if (!pendingOutput()) setCaptureBatch(request); } : undefined}
        updateFilmLook={updateFilmLook} importCube={importCube} tab={tab} setTab={openTool} frameView={frameView} setFrameView={view => {
          if (view === 'placement') setBefore(false);
          setFrameView(view);
        }}
        lookPreview={inspected} previewFilmLook={previewFilmLook} lookSearchRef={lookSearchRef}
        lookBatchCount={batchPhotoIds.filter(id => id !== selectedId).length} copyLook={copyFilmLookToSelection}
        lookComparison={trial && inspected && {
          slot: trial.showApplied ? undefined : trial.slot, first: trial.pinned, second: secondLook,
          showApplied: trial.showApplied,
          strength: trial.candidate.look?.strength ?? trial.pinned?.look?.strength,
          pin: () => setLookPreview({ ...trial, pinned: inspected, slot: 'A', showApplied: false }),
          unpin: () => setLookPreview({ ...trial, candidate: inspected, pinned: undefined, slot: 'B', showApplied: false }),
          select: slot => setLookPreview({ ...trial, slot, showApplied: false }),
          changeStrength: changePreviewStrength,
          cancel: dismissLookPreview, apply: applyLookPreview,
        }} />
      <div className="library-slot" ref={libraryRef}><Library {...libraryProps} /></div>
    </main>
    <nav className="mobile-dock" aria-label="모바일 편집 도구">
      {([
        { key: 'photos', label: '사진', Icon: Images },
        { key: 'look', label: '룩', Icon: Film },
        { key: 'frame', label: '프레임', Icon: Square },
      ] as const).map(({ key, label, Icon }) => <button key={key} aria-label={`${label} 도구`} aria-pressed={mobileTool === key && !toolsHidden} onClick={() => openTool(key)}><Icon size={20} /><span>{label}</span></button>)}
    </nav>
    </> : <main className="workspace empty-workspace" aria-label="빈 작업실">
      <section aria-labelledby="empty-workspace-title">
        <ImagePlus size={30} aria-hidden="true" />
        <h1 id="empty-workspace-title">사진을 열어 시작하세요</h1>
        <div className="empty-workspace-actions">
          <button className="primary-button" disabled={fileActionsDisabled} onClick={libraryProps.openImport}>사진 열기</button>
          <button className="secondary-button" disabled={fileActionsDisabled} onClick={openSample}>샘플 열기</button>
        </div>
      </section>
    </main>}
    {message && <div className={`toast ${message.error ? 'toast-error' : ''}`}>
      <span role={message.error ? 'alert' : 'status'}>{message.text}</span>
      {message.framePreview && <button type="button" className="secondary-button toast-action" disabled={fileActionsDisabled} onClick={() => openExportMenu(message.framePreview)}>
        적용한 {message.framePreview.members.length}장 미리보기
      </button>}
      {message.batchUndo && <button type="button" className="secondary-button toast-action" disabled={historyBusy} onClick={() => travel('undo', message.batchUndo)}>
        적용 되돌리기
      </button>}
      {pendingRemoval && <button type="button" className="secondary-button toast-action" disabled={!canRemovePhoto()}
        title={pendingRemoval.photo.name + ' 다시 넣기'} onClick={() => undoPhotoRemoval(pendingRemoval)}>
        {message.removal ? '되돌리기' : '뺀 사진 복구'}{removals.current.length > 1 && ' · ' + removals.current.length + '장'}
      </button>}
      <button className="icon-button" aria-label="알림 닫기" onClick={() => setMessage(null)}><X size={16} /></button>
    </div>}
  </div>
    {fileProgress && !workspaceMenu && !remaining && <div className="file-progress" role="status"><LoaderCircle size={16} className="spin" />{fileProgress}</div>}
    <StudioLoading restoring={!ready} progress={ready ? initialImport : restoreProgress} opened={photos.length} />
    <input ref={projectInputRef} className="sr-only" tabIndex={-1} type="file" accept=".png,.photoframe" aria-label="PhotoFrame 작업 파일" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void workspaceAction('import', file); }} />
    <dialog ref={backupDialog} className="workspace-menu continue-import" aria-labelledby="backup-title" aria-describedby="backup-info">
      <h2 id="backup-title">작업 전체를 백업할까요?</h2>
      <p id="backup-info">작업 PNG는 한 장처럼 보이지만 <strong>원본 {photos.length}장 전체와 편집값</strong>을 담습니다. 공유할 사진만 저장하려면 완성 사진을 내보내세요.</p>
      <BackupLutNotice photos={photos} />
      <footer>
        <button className="secondary-button" onClick={() => backupDialog.current?.close()}>취소</button>
        <button className="secondary-button" onClick={shareFinishedPhotos}>완성 사진 내보내기</button>
        <button className="primary-button" onClick={() => { backupDialog.current?.close(); void workspaceAction('file', undefined, true); }}>전체 백업</button>
      </footer>
    </dialog>
    {remaining && <ContinueImport remaining={remaining} notice={fileProgress || listError || message?.text} busy={fileBusy}
      close={() => setRemaining(undefined)} proceed={() => void workspaceAction('continue')} />}
    {helpOpen && <HelpDialog close={() => setHelpOpen(false)} desktop={desktop} />}
    {galleryOpen && <PhotoGallery listImage={listImage} photos={photos} currentId={selectedId} selectedIds={batchPhotoIds}
      previewSelection={() => { flushSync(() => setGalleryOpen(false)); runShortcut.current('export', true); }}
      changeSelection={setBatchPhotoIds} editPhoto={id => { select(id); setGalleryOpen(false); }} close={() => setGalleryOpen(false)} />}
    {frameBatchOpen && <FrameBatchDialog listImage={listImage} source={photo} photos={photos}
      initialPhotoIds={batchPhotoIds} apply={confirmFrameBatch} close={() => setFrameBatchSource(undefined)} />}
    {captureBatch && <CaptureBatchDialog listImage={listImage} request={captureBatch} photos={photos} currentId={selectedId}
      initialPhotoIds={batchPhotoIds} apply={confirmCaptureBatch} close={() => setCaptureBatch(undefined)} />}
    {workspaceMenu && <WorkspaceMenu photos={photos} photoCount={photos.length} share={shareFinishedPhotos} hasPhotos={photos.length > 0} status={fileProgress || saveStatus} busy={fileBusy} listState={listState} listNotice={listNotice} retry={() => void loadWorkspaces()} currentId={workspaceSession.id} works={savedWorks} listError={listError}
      capacity={<WorkspaceCapacity photos={photos} />} usage={usage} cleanImages={usage ? () => void inspectStorage(usage) : undefined} inspectStorage={safeToSave ? () => void inspectStorage() : undefined}
      close={closeWorkspaces} saveFile={() => void workspaceAction('file')} copy={() => void workspaceAction('copy')}
      importFile={() => projectInputRef.current?.click()} open={id => void workspaceAction('open', id)} />}
    {exportMenu && <ExportDialog listImage={listImage} photos={photos} selectedId={selectedId} batchPhotoIds={batchPhotoIds} proof={exportMenu.proof}
      retry={exportMenu.retry} rememberRetry={desktop ? retry.remember : undefined} previewLook={exportMenu.previewLook}
      frameSummary={matchingSummary} initialPhotoIds={exportMenu.initialPhotoIds} desktop={desktop} download={downloadBlob}
      canStart={() => !closing.current && !projectLock.current && !importBusy.current && !exportBusy.current}
      takeCompactPreview={takeExportPreview}
      close={() => {
        exportMenuOpen.current = false;
        holdExportPreview.current = false;
        takeExportPreview();
        if (exportMenu.holdPreview && !exportBusy.current) nativePreview.current!.resume();
        setExportMenu(undefined);
      }}
      busy={value => {
        exportBusy.current = value;
        if (!holdExportPreview.current) {
          if (value) nativePreview.current!.suspend(); else nativePreview.current!.resume();
        }
        if (alive.current) setExporting(value);
      }}
      pin={pin} />}
  </>;
}
