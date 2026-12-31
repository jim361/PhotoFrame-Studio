import test from 'node:test';
import { useExportRetry } from '../src/useExportRetry.ts';
import * as editorShortcuts from '../src/editorShortcuts.ts';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as jsxRuntime from 'react/jsx-runtime';
import { createRoot } from 'react-dom/client';
import * as historyApi from '../src/editHistory.ts';
import { applyFilmLookBatch, applyFrameBatch, historyTravelIssue, travelPhotoHistory, restoreBatchParticipant, withoutBatchParticipant } from '../src/batchEdit.ts';
import { coastalBlue, silverNoir } from '../src/filmLook.ts';
import type { FilmLook } from '../src/filmLook.ts';
import * as filmCatalog from '../src/filmCatalog.ts';
import * as lookEdit from '../src/lookEdit.ts';
import type { LookComparison, LookPreview } from '../src/Controls';
import * as externalLut from '../src/externalLut.ts';
import * as nativeSettings from '../src/nativeSettings.ts';
import { useWorkspaceAutosave } from '../src/useWorkspaceAutosave.ts';
import * as pixelViewport from '../src/pixelViewport.ts';
import { usePhotoSources } from '../src/usePhotoSources.ts';
import { createDesktopCloseHandler } from '../src/desktopClose.ts';
import { WorkspaceSaveQueue } from '../src/workspaceSaveQueue.ts';
import { defaultAdjustments } from '../src/adjustments.ts';
import type { Photo, Edit } from '../src/editor';
import type { RestoredPhotos } from '../src/workspaceSession';
import * as brushTools from '../src/brushTool.ts';
import { brushSession } from './helpers/brushSession.ts';
import { NativeBrushGesture } from '../src/nativeBrush.ts';
import { WorkspaceCapacityError, readWorkspaceFile, workspaceLimits, writeWorkspaceFile } from '../src/workspaceDocument.ts';
import { snapshotPhotoForRender } from '../src/editor.ts';
import { fixturePng, fixtureSize, brushFramePhoto } from './fixtures/frameBrushFixture.ts';
import { readPortableWorkspace, writeWorkspacePng } from '../src/workspacePng.ts';
import * as frameInput from '../src/frame-ui/useFrameTextInput.ts';
import * as footerSnap from '../src/frame-ui/footerSnap.ts';
import * as footerLabels from '../src/frame-ui/footerElementLabels.ts';
import * as footerPlacement from '../src/frame-ui/footerPlacement.ts';
import * as frameSettings from '../src/frame-ui/settings.ts';
import * as studio from '../src/frame-ui/studio.ts';
import type { FramePreviewCapture } from '../src/frame-ui/previewCapture.ts';
import type { FooterOverlay } from '../src/frame-ui/FooterOverlay';
import type { FooterStyleControls } from '../src/frame-ui/FooterStyleControls';
import type { CaptureBatchRequest } from '../src/frame-ui/captureValues';
import { metadataInputValue, parseMetadataInput } from '../src/frame-ui/metadataOverrides.ts';

// Keep App's actual handlers and hooks. Only its final DOM tree is replaced with a probe;
// ReactDOM still schedules, commits and replays functional updates (including StrictMode).
const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8').replaceAll('import.meta.hot', 'undefined');
const renderStart = source.indexOf('  return <><div className={`app ');
assert.ok(renderStart > 0);
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const captures: string[] = [];
const childProps = new Map<string, string>();
let toastMarkup: string | undefined, exportMarkup: string | undefined;
function captureShortcut(node: ts.Node) {
  if (ts.isJsxAttribute(node) && node.name.getText(ast) === 'onKeyDownCapture') {
    const expression = node.initializer as ts.JsxExpression;
    captures.push(expression.expression!.getText(ast));
  }
  if (ts.isJsxSelfClosingElement(node)) {
    const key = { Preview: 'paused', ExportDialog: 'busy', Controls: 'lookComparison' }[node.tagName.getText(ast)];
    if (key === 'busy' && ts.isBinaryExpression(node.parent)) exportMarkup = node.parent.getText(ast);
    if (key) {
      const attr = node.attributes.properties.find((prop): prop is ts.JsxAttribute =>
        ts.isJsxAttribute(prop) && prop.name.getText(ast) === key);
      assert.ok(attr?.initializer && ts.isJsxExpression(attr.initializer));
      childProps.set(key, attr.initializer.expression!.getText(ast));
      if (key === 'paused' || key === 'lookComparison') {
        const name = key === 'paused' ? 'footerOverlay' : 'footerEditor';
        const footer = node.attributes.properties.find((prop): prop is ts.JsxAttribute =>
          ts.isJsxAttribute(prop) && prop.name.getText(ast) === name);
        assert.ok(footer?.initializer && ts.isJsxExpression(footer.initializer));
        childProps.set(name, footer.initializer.expression!.getText(ast));
      }
    }
  }
  if (ts.isJsxElement(node) && ts.isBinaryExpression(node.parent) && node.openingElement.attributes.properties.some(prop =>
    ts.isJsxAttribute(prop) && prop.name.getText(ast) === 'className' && prop.initializer?.getText(ast).includes('toast-error'))) {
    toastMarkup = node.parent.getText(ast);
  }
  ts.forEachChild(node, captureShortcut);
}
captureShortcut(ast);
assert.equal(captures.length, 1);
assert.equal(childProps.size, 5);
assert.ok(toastMarkup && exportMarkup);
const compiled = ts.transpileModule(`${source.slice(0, renderStart)}
  return __probe({ previewShortcut, helpOpen, listState, savedWorks, listNotice, loadWorkspaces, closeWorkspaces, fileActionsDisabled, workspaceMenu, actions, photos, setPhotos, updateNative, travel, message, selectedId, ready, safeToSave, importing, projectBusy, importFiles,
    openTool, tab, updateFilmLook, relinkFile, relinkTarget, workspaceAction, update, projectInputRef, openSample,
    startFooterEditing, setFrameSample, footerOverlay: (${childProps.get('footerOverlay')})?.(true), footerEditor: ${childProps.get('footerEditor')},
    updateFrame, showWorkspaces, openExportMenu, select, gesture, runtime, onKeyDownCapture: ${captures[0]},
    setFrameBatchSource, setCaptureBatch, confirmFrameBatch, toast: ${toastMarkup}, exportDialog: ${exportMarkup},
    previewPaused: ${childProps.get('paused')}, exportBusyChanged: ${childProps.get('busy')},
    batchPhotoIds, setBatchPhotoIds, removePhoto, undoPhotoRemoval, previewFilmLook, displayedPhoto, lookComparison: ${childProps.get('lookComparison')} });
}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const initialEdit = { ...defaultAdjustments, frame: 'white' as const, frameWidth: 6, caption: '' };
function photo(id = 'old'): Photo {
  return { id, name: `${id}.jpg`, width: 8, height: 6, src: `blob:https://app.test/${id}`,
    original: { src: `blob:https://app.test/${id}-original`, width: 8, height: 6 }, edit: { ...initialEdit } };
}
type Probe = {
  batchPhotoIds: string[];
  setBatchPhotoIds: (ids: string[]) => void;
  listState: string; savedWorks: {id:string}[]; listNotice: string; loadWorkspaces: () => Promise<void>; closeWorkspaces: () => void;
  fileActionsDisabled: boolean; workspaceMenu: boolean;
  actions: React.ReactElement<{ children: React.ReactElement<{disabled: boolean; title: string; 'aria-label': string}>[] }>;
  openSample: () => void; startFooterEditing: () => void;
  setFrameSample: (sample: { photo: Photo; capture: FramePreviewCapture }) => void;
  footerOverlay?: React.ReactElement<Parameters<typeof FooterOverlay>[0]>;
  footerEditor?: React.ReactElement<Parameters<typeof FooterStyleControls>[0]>;
  openTool: (tool: 'look' | 'frame') => void;
  tab: 'look' | 'frame'; updateFilmLook: (look?: FilmLook | externalLut.ExternalLutReference) => void;
  gesture: { current: string | undefined };
  runtime: 'wasm' | 'native-helper';
  setPhotos: (photos: Photo[]) => void; updateNative: (patch: any, expected?: Photo) => boolean;
  travel: (direction: 'undo' | 'redo') => void; message: { text: string; error?: boolean; removal?: { photo: Photo; index: number; selected: boolean } } | null;
  removePhoto: (id: string) => void; undoPhotoRemoval: (removal: NonNullable<NonNullable<Probe['message']>['removal']>) => void;
  photos: Photo[]; selectedId: string; ready: boolean; safeToSave: boolean; importing: boolean; projectBusy: boolean;
  importFiles: (event: any) => Promise<void>;
  relinkFile: (event: any) => Promise<void>; relinkTarget: { current: string | null };
  update: (patch: Partial<Edit>) => void;
  updateFrame: (patch: Partial<Edit>) => void;
  workspaceAction: (operation: 'file' | 'copy' | 'open' | 'import' | 'continue' | 'new', argument?: string | File | File[]) => Promise<void>;
  select: (id: string) => void;
  openExportMenu: () => void;
  setFrameBatchSource: (id?: string) => void; setCaptureBatch: (request?: CaptureBatchRequest) => void;
  confirmFrameBatch: (ids: string[]) => void;
  toast: React.ReactElement<{ children: React.ReactNode }> | null;
  exportDialog?: React.ReactElement<{ photos:Photo[]; previewLook?:string; retry?: unknown; rememberRetry: (data: unknown) => void; selectedId: string; initialPhotoIds?: readonly string[]; close: () => void }>;
  previewPaused: boolean; exportBusyChanged: (value: boolean) => void;
  previewFilmLook: (candidate?: LookPreview) => void; displayedPhoto: Photo; lookComparison?: LookComparison;
  projectInputRef: { current: { click: () => void } | null };
};

type FrameSaveProbe = {
  render: (app: Probe) => React.ReactNode;
  cover: Blob;
  writes: { blob: Blob; filename: string; kind: string }[];
  saveWorkspace?: typeof import('../src/workspaceStorage').saveWorkspace;
};

// Exercise the production workspace PNG exporter with a synthetic cover in place of the pixel renderer.
function workspaceExporter(session: ReturnType<typeof brushSession>, cover: Blob) {
  const code = ts.transpileModule(readFileSync(new URL('../src/workspacePngExport.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const modules: Record<string, unknown> = { './editor': { snapshotPhotoForRender }, './workspaceSession': { workspaceSession: session },
    './workspaceDocument': { writeWorkspaceFile }, './workspacePng': { writeWorkspacePng },
    './renderExport': { renderExport: async () => ({ blob: cover }) } };
  const module = { exports: {} as typeof import('../src/workspacePngExport') };
  vm.compileFunction(code, ['require', 'module', 'exports'])((id: string) => {
    assert.ok(Object.hasOwn(modules, id), id); return modules[id];
  }, module, module.exports);
  return module.exports;
}

class WorkspaceImageLimitError extends Error {}

async function appHarness(t: TestContext, strict: boolean, bootFailed = false, desktop = true, startsEmpty = false,
  frameSave?: FrameSaveProbe) {
  let root: ReturnType<typeof createRoot> | undefined;
  const restoreGlobals: (() => void)[] = [];
  t.after(async () => { root?.unmount(); await tick(); await tick(); restoreGlobals.forEach(restore => restore()); });
  const doc: any = { nodeType: 9, addEventListener() {}, removeEventListener() {}, querySelector: () => null, activeElement: null };
  const events = new EventTarget(), keyListeners = new Set<unknown>();
  const win: any = { document: doc, HTMLIFrameElement: class {}, event: undefined,
    addEventListener(type: string, callback: EventListener) { if (type === 'keydown') keyListeners.add(callback); events.addEventListener(type, callback); },
    removeEventListener(type: string, callback: EventListener) { if (type === 'keydown') keyListeners.delete(callback); events.removeEventListener(type, callback); },
  };
  const container: any = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc, addEventListener() {}, removeEventListener() {}, textContent: '' };
  doc.documentElement = container; doc.body = container; doc.defaultView = win;
  for (const [key, value] of Object.entries({ window: win, document: doc })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restoreGlobals.push(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  const gate = deferred(), entered = deferred();
  let current!: Probe, close!: (destroy: () => Promise<void>) => Promise<void>;
  let destroyed = 0, confirmed = 0, blobIndex = 0, prepareError: Error | undefined;
  const saved: { id: string; photos: Photo[]; selectedId: string }[] = [];
  const savedFiles: { photos: Photo[]; selectedId: string }[] = [];
  const workspaceSaved: { photos: Photo[]; selectedId: string }[] = [];
  const copied: { photos: Photo[]; selectedId: string }[] = [];
  const revoked: string[] = [];
  const forgotten: string[] = [];
  const previewCalls: string[] = [];
  let drainError: Error | undefined;
  let drainGate: Promise<void> = Promise.resolve();
  const restored: RestoredPhotos = { photos: [photo('restored'), photo('second')], selectedId: 'second', urls: [], assets: new Map() };
  const wait = async () => { entered.resolve(); await gate.promise; };
  const prepared = async () => {
    await wait(); if (prepareError) throw prepareError;
    return { blob: new Blob(['working']), width: 8, height: 6, originalWidth: 8, originalHeight: 6 };
  };
  let persisted = !startsEmpty && !bootFailed;
  const queue = new WorkspaceSaveQueue<{ photos: Photo[]; selectedId: string }>(async snapshot => {
    if (!snapshot.photos.length && !persisted) return;
    persisted = true;
    saved.push(structuredClone({ id: session.id, ...snapshot }));
  });
  const realSession = brushSession({ saveWorkspace: frameSave?.saveWorkspace });
  t.mock.method(realSession, 'sourceBlob', async () => new Blob(['photo']));
  const session = {
    sameOriginal: realSession.sameOriginal.bind(realSession),
    preflightEdits: realSession.preflightEdits.bind(realSession),
    id: 'original-work', setNativeSourceValidator() {}, register() {}, forget(src: string) { forgotten.push(src); },
    preflightSources: async (_photos: Photo[]) => {},
    startNew: async (photos: Photo[]) => {
      session.id = 'next-work';
      return { photos, selectedId: photos[0].id, urls: [], assets: new Map() };
    },
    boot: async () => {
      if (bootFailed) throw new Error('restore failed');
      return startsEmpty ? null : { photos: [photo()], selectedId: 'old', urls: [], assets: new Map() };
    },
    save: async (photos: Photo[], selectedId: string) => {
      if (!photos.length && !persisted) return;
      persisted = true;
      workspaceSaved.push(structuredClone({ photos, selectedId }));
    },
    file: async (photos: Photo[], selectedId: string) => { savedFiles.push(structuredClone({ photos, selectedId })); return new Blob(['workspace']); },
    flush: (photos: Photo[], selectedId: string) => queue.flush({ photos, selectedId }),
    copy: async (photos: Photo[], selectedId: string) => { copied.push(structuredClone({ photos, selectedId })); await wait(); session.id = 'copied-work'; },
    open: async () => { await wait(); session.id = 'opened-work'; return restored; },
    import: async () => { await wait(); session.id = 'imported-work'; return restored; },
  };
  class URLs extends URL {
    static createObjectURL() { return `blob:https://app.test/added-${++blobIndex}`; }
    static revokeObjectURL(url: string) { revoked.push(url); }
  }
  const noopComponent = () => null;
  const storage = { listWorkspaces: async (): Promise<{ id: string }[]> => [] };
  const dependencies: Record<string, unknown> = {
    './editorShortcuts.ts': editorShortcuts,
    './useExportRetry': { useExportRetry },
    './frame-ui/useFrameTextInput': frameInput,
    './frame-ui/footerSnap': footerSnap,
    './frame-ui/footerPlacement': footerPlacement,
    './frame-ui/settings.ts': frameSettings,
    './frame-ui/studio.ts': studio, './frame-ui/PaletteControls': { PaletteControls: noopComponent },
    './frame-ui/FrameArrangeControls': { FrameArrangeControls: noopComponent },
    './frame-ui/FooterOverlay': { FooterOverlay: noopComponent }, './frame-ui/FooterStyleControls': { FooterStyleControls: noopComponent },
    './externalLut.ts': externalLut,
    './filmCatalog.ts': filmCatalog,
    './lookEdit': lookEdit, './PhotoGallery': { default: noopComponent },
    react: React, 'react-dom': ReactDOM, 'react/jsx-runtime': jsxRuntime, './brushTool': brushTools,
    'lucide-react': new Proxy({}, { get: () => noopComponent }),
    './StudioLoading': { default: noopComponent }, './Controls': { default: noopComponent }, './Preview': { default: noopComponent }, './WorkspaceMenu': { default: noopComponent },
    './frame-ui/FrameBatchDialog': { default: noopComponent }, './ExportDialog': { default: noopComponent },
    './editor': { demoPhotos: [photo('mountains')], initialEdit, prepareImport: prepared },
    './pngColor': await import('../src/pngColor.ts'),
    './editHistory': historyApi, './batchEdit': { applyFilmLookBatch, applyFrameBatch, historyTravelIssue, travelPhotoHistory, restoreBatchParticipant, withoutBatchParticipant }, './editing-workspace.css': {}, './usePhotoSources': { usePhotoSources },
    './workspaceSession': { workspaceSession: session, WorkspaceImageLimitError }, './workspaceStorage': storage, './workspaceDocument': { WorkspaceCapacityError, workspaceLimits },
    './workspacePng': { readPortableWorkspace: async () => ({ document: {}, luts: [] }) },
    './workspacePngExport': frameSave ? workspaceExporter(realSession, frameSave.cover) : { createWorkspacePng: async (photos: Photo[], selected: string) =>
      ({ blob: await session.file(photos, selected), filename: 'chosen.png' }) }, './useWorkspaceAutosave': { useWorkspaceAutosave },
    './pixelViewport': pixelViewport,
    './nativePhoto': { NativePhotoRenderer: class {
      stop() { previewCalls.push('stop'); }
      suspend() { previewCalls.push('suspend'); }
      resume() { previewCalls.push('resume'); }
    },
      initialNativeEdit: ({ frame, frameWidth, caption, frameDesign }: Photo['edit'] = initialEdit) =>
        ({ frame, frameWidth, caption, frameDesign, native: nativeSettings.initialNativeSettings() }),
      validateNativeSource: async () => {} },
    './precisionImport': { preparePrecisionImport: prepared },
    './nativeSettings': nativeSettings, './imageFormat': { isTiffFile: async () => false },
    './desktopIO': { resumeNativeProcessing: async () => { previewCalls.push('native-resume'); }, drainNativeProcessing: async () => { previewCalls.push('drain'); await drainGate; if (drainError) throw drainError; }, isDesktop: () => desktop, confirmDesktopDiscard: async () => { confirmed++; return false; },
      saveOutput: async (blob: Blob, filename: string, kind: string) => {
        frameSave?.writes.push({ blob, filename, kind }); return { name: 'chosen.png' };
      },
      listenForDesktopClose: (callback: typeof close) => { close = callback; return () => {}; } },
    './desktopClose': { createDesktopCloseHandler },
  };
  const module = { exports: {} as { default: React.ComponentType } };
  vm.compileFunction(compiled, ['require', 'module', 'exports', '__probe', 'URL', 'HTMLInputElement'])((name: string) => {
    assert.ok(name in dependencies, `unexpected dependency ${name}`); return dependencies[name];
  }, module, module.exports, (value: Probe) => { current = value; return frameSave?.render(value) ?? null; }, URLs, InputTarget);
  root = createRoot(container);
  const element = React.createElement(module.exports.default);
  ReactDOM.flushSync(() => root!.render(strict ? React.createElement(React.StrictMode, null, element) : element));
  await tick(); await tick();
  assert.equal(current.ready, true);
  if (bootFailed && !startsEmpty) ReactDOM.flushSync(() => {
    current.setPhotos([photo()]);
    current.select('old');
  });
  previewCalls.length = 0;
  return {
    failDrain(error?: Error) { drainError = error; }, blockDrain(promise: Promise<void>) { drainGate = promise; },
    get current() { return current; }, storage, session, realSession, saved, savedFiles, workspaceSaved, copied, revoked, forgotten, previewCalls, entered: entered.promise, release: gate.resolve,
    failPrepare(error: Error) { prepareError = error; },
    async close(destroy = async () => { destroyed++; }) { await close(destroy); },
    key(options: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean }, handled = false) {
      const event = new Event('keydown', { cancelable: true });
      Object.assign(event, { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...options });
      if (handled) event.preventDefault(); events.dispatchEvent(event); return event;
    },
    get keyListeners() { return keyListeners.size; },
    unmount() { root?.unmount(); root = undefined; },
    get destroyed() { return destroyed; }, get confirmed() { return confirmed; },
  };
}

test('기존 사진은 복원한 배치를 유지하고 가져온 사진과 샘플만 새 배치로 시작한다', async t => {
  const h = await appHarness(t, true);
  const restored = h.current.photos[0];
  const importing = start(h, 'import');
  h.release();
  await importing;
  assert.equal(h.current.photos[0], restored);
  assert.equal(restored.edit.frameDesign, undefined);
  assert.deepEqual(h.current.photos[1].edit.frameDesign, { layoutRevision: 1 });
  ReactDOM.flushSync(() => h.current.setPhotos([]));
  ReactDOM.flushSync(h.current.openSample);
  assert.equal(h.current.photos[0].id, 'mountains');
  assert.deepEqual(h.current.photos[0].edit.frameDesign, { layoutRevision: 1 });
});

test('다섯 프레임에서 핸들로 선택한 요소의 서식과 위치가 저장되고 기본 글자 크기는 유지된다', async t => {
  const h = await appHarness(t, true);
  for (const frame of ['white', 'instant', 'gallery', 'split-signature', 'exif-bar'] as const) {
    const filmCode = { stock_code: 'K', frame_number: '007', user_override_visible: true };
    ReactDOM.flushSync(() => h.current.updateFrame({ frame, captionSize: 125, frameDesign: { layoutRevision: 1, filmCode } }));
    ReactDOM.flushSync(h.current.startFooterEditing);
    const slot = { x: .25, y: .75, width: .25, height: .125 };
    const box = { x: .3125, y: .78125, width: .125, height: .0625 };
    const sample = () => ReactDOM.flushSync(() => h.current.setFrameSample({ photo: h.current.photos[0], capture: {
      lines: [], footerLayout: { bounds: slot, region: { bounds: { ...slot, x: 0, width: 1 } }, elements: [
        { id: 'camera', block: 'camera', text: 'M6', slot, box }, { id: 'film', block: 'film', text: 'Gold', slot, box },
        { id: 'lens', block: 'captureDetails', text: '50 mm', slot, box }, { id: 'filmCode', block: 'captureDetails', text: 'K · 007', slot, box },
      ] },
    } }));
    sample();
    if (frame === 'split-signature') {
      for (const member of ['camera', 'film'] as const) {
        ReactDOM.flushSync(() => h.current.footerOverlay!.props.select(member));
        ReactDOM.flushSync(h.current.footerEditor!.props.toggleGroupMember!);
        sample();
      }
      assert.deepEqual(h.current.footerOverlay!.props.moveGroup, ['camera', 'film']);
    }
    for (const id of ['lens', 'film', 'filmCode'] as const) {
      ReactDOM.flushSync(() => h.current.footerOverlay!.props.select(id));
      const panel = h.current.footerEditor!.props;
      assert.equal(panel.selected, id);
      ReactDOM.flushSync(() => panel.applyStyle(id, { size: 90, font: 'mono', weight: 700 }));
      const measuring = h.current.footerEditor!.props;
      assert.equal(measuring.measuring, true);
      assert.deepEqual(measuring.shortcuts, panel.shortcuts);
      assert.deepEqual(measuring.position, panel.position);
      const pendingDesign = h.current.photos[0].edit.frameDesign;
      ReactDOM.flushSync(() => measuring.setPosition('x', 100));
      assert.equal(h.current.photos[0].edit.frameDesign, pendingDesign);
      sample();
      assert.deepEqual(h.current.footerEditor!.props.override, { size: 90, font: 'mono', weight: 700 });
      ReactDOM.flushSync(() => h.current.footerEditor!.props.setPosition('x', 100));
      sample();
      const role = id === 'film' ? 'filmName' : id;
      const design = h.current.photos[0].edit.frameDesign!;
      assert.deepEqual(design.regionPositions?.[frame]?.[role], { x: 1, y: .5 });
      assert.deepEqual(design.slotStyles?.[role], { size: 90, font: 'mono', weight: 700 });
      assert.deepEqual(design.filmCode, filmCode);
      assert.equal(h.current.photos[0].edit.captionSize, 125);
      ReactDOM.flushSync(() => h.current.footerEditor!.props.applyStyle(id, { weight: undefined }));
      assert.deepEqual(h.current.photos[0].edit.frameDesign!.slotStyles?.[role], { size: 90, font: 'mono' });
      ReactDOM.flushSync(() => h.current.footerEditor!.props.applyStyle(id, { size: undefined, font: undefined, weight: undefined }));
      const cleared = h.current.photos[0].edit.frameDesign!;
      assert.equal(cleared.slotStyles?.[role], undefined);
      assert.deepEqual(cleared.regionPositions, design.regionPositions);
      assert.deepEqual(cleared.moveGroups, design.moveGroups);
      sample();
    }
  }
});

test('구형 서명에서 카메라만 굵게 해도 함께 움직이는 원필름의 서식과 위치는 보존된다', async t => {
  const h = await appHarness(t, true);
  const positions = { camera: { x: .25, y: .75 } };
  ReactDOM.flushSync(() => h.current.updateFrame({ frame: 'split-signature', frameDesign: { footerLayout: {
    base: 'template', cameraFilmLinked: true, positions, styles: { film: { font: 'serif' }, camera: { size: 118 } },
  } } }));
  ReactDOM.flushSync(h.current.startFooterEditing);
  const apply = (weight: 400 | 700 | undefined) => ReactDOM.flushSync(() => h.current.footerEditor!.props.applyStyle('camera', { weight }));
  for (const weight of [700, 400, undefined] as const) {
    apply(weight);
    assert.deepEqual(h.current.photos[0].edit.frameDesign?.footerLayout, {
      base: 'template', cameraFilmLinked: true, positions,
      styles: { film: { font: 'serif' }, camera: { size: 118, ...(weight && { weight }) } },
    });
  }
});

test('구형 배치의 요소 서식은 묶음이나 휴면 상태의 새 배치 서식을 바꾸지 않고 한 번에 실행 취소된다', async t => {
  const h = await appHarness(t, true);
  const previous = { slotStyles: { camera: { size: 85 } }, decorationPositions: { camera: { x: .2, y: .8 } } };
  for (const frame of ['white', 'instant', 'gallery', 'exif-bar', 'instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const) {
    ReactDOM.flushSync(() => h.current.updateFrame({ frame, frameDesign: previous }));
    ReactDOM.flushSync(h.current.startFooterEditing);
    ReactDOM.flushSync(() => h.current.footerEditor!.props.select('camera'));
    const panel = h.current.footerEditor!.props;
    assert.equal(panel.canStyleText, true);
    assert.equal(panel.override, undefined);
    const setting = { size: 200, weight: 700, font: 'sans' } as const;
    ReactDOM.flushSync(() => panel.applyStyle('camera', setting));
    assert.deepEqual(h.current.photos[0].edit.frameDesign, { ...previous, decorationStyles: { camera: setting } });
    assert.deepEqual(h.current.footerEditor!.props.override, setting);
    ReactDOM.flushSync(() => h.current.travel('undo'));
    assert.deepEqual(h.current.photos[0].edit.frameDesign, previous);
    ReactDOM.flushSync(() => h.current.travel('redo'));
    ReactDOM.flushSync(() => h.current.footerEditor!.props.applyStyle('camera', { size: undefined, font: undefined, weight: undefined }));
    assert.deepEqual(h.current.photos[0].edit.frameDesign, previous);
  }
});

test('기존 즉석사진의 이름·카메라·원필름을 개별 이동하고 선택한 두 항목만 묶는다', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => h.current.updateFrame({ frame: 'instant', frameDesign: { basicCapture: true } }));
  ReactDOM.flushSync(h.current.startFooterEditing);
  const fields = ['author', 'camera', 'film'] as const;
  const bounds = { x: 0, y: .75, width: 1, height: .25 };
  const sample = () => ReactDOM.flushSync(() => h.current.setFrameSample({ photo: h.current.photos[0], capture: {
    lines: [], footerLayout: { bounds, elements: fields.map((id, i) => ({ id, block: id, text: id,
      box: { x: .1, y: .76 + i * .05, width: .25, height: .04 } })) },
  } }));
  const select = (id: typeof fields[number]) => ReactDOM.flushSync(() => h.current.footerOverlay!.props.select(id));
  const design = () => h.current.photos[0].edit.frameDesign!;
  sample();
  for (const id of fields) {
    select(id);
    ReactDOM.flushSync(() => h.current.footerEditor!.props.setPosition('x', 25));
    sample();
    assert.ok(Math.abs(design().decorationPositions![id]!.x - .25) < 1e-8, id);
  }
  const stationary = structuredClone(design().decorationPositions);
  for (const id of ['author', 'camera'] as const) {
    select(id);
    ReactDOM.flushSync(() => h.current.footerEditor!.props.toggleGroupMember!());
    sample();
  }
  assert.deepEqual(design().moveGroups?.instant, ['author', 'camera']);
  assert.deepEqual(design().decorationPositions, stationary);
  ReactDOM.flushSync(() => h.current.footerEditor!.props.setPosition('x', 75));
  sample();
  assert.ok(Math.abs(design().decorationPositions!.author!.x - .75) < 1e-8);
  assert.ok(Math.abs(design().decorationPositions!.camera!.x - .75) < 1e-8);
  assert.deepEqual(design().decorationPositions!.film, stationary!.film);
  select('author');
  const grouped = structuredClone(design().decorationPositions);
  ReactDOM.flushSync(() => h.current.footerEditor!.props.toggleGroupMember!());
  assert.deepEqual(design().moveGroups?.instant, ['camera']);
  assert.deepEqual(design().decorationPositions, grouped);
});

for (const version of [1, 2] as const) {
  for (const action of ['배치 초기화', '묶음 해제'] as const) test(`v${version} 즉석사진의 ${action} 후 작업 PNG를 다시 연다`, async t => {
    const cover = fixturePng(), writes: FrameSaveProbe['writes'] = [];
    const autosaves: import('../src/workspaceDocument').WorkspaceSnapshot[] = [];
    const h = await appHarness(t, true, false, true, false, { cover, writes, render: () => null,
      saveWorkspace: async (_id, revision, snapshot) => { autosaves.push(snapshot); return revision + 1; } });
    t.mock.method(h.session, 'save', h.realSession.save.bind(h.realSession));
    const original = { id: 'old', name: '기존 사진.png', src: 'preview', ...fixtureSize,
      original: { src: 'original', ...fixtureSize } };
    const frame = { frame: 'instant', frameWidth: 6, caption: '원래 문구' } as const;
    const item: Photo = version === 1 ? { ...original, edit: { ...defaultAdjustments, ...frame } }
      : { ...original, engine: 'lightcraft', edit: { ...frame, native: nativeSettings.initialNativeSettings() } };
    for (const src of [item.src, item.original!.src]) h.realSession.register(src, cover);
    ReactDOM.flushSync(() => h.current.setPhotos([item]));
    const capture = () => h.realSession.capture(h.current.photos, item.id);
    const before = await capture();
    assert.equal(before.snapshot.version, version);

    ReactDOM.flushSync(h.current.startFooterEditing);
    ReactDOM.flushSync(() => h.current.setFrameSample({ photo: item, capture: { lines: [], footerLayout: {
      bounds: { x: 0, y: .75, width: 1, height: .25 }, elements: [
        { id: 'caption', block: 'caption', text: '원래 문구', box: { x: .25, y: .8, width: .25, height: .1 } },
      ],
    } } }));
    if (action === '묶음 해제') {
      ReactDOM.flushSync(() => h.current.footerOverlay!.props.select('caption'));
      ReactDOM.flushSync(h.current.footerEditor!.props.toggleGroupMember!);
      await t.waitFor(() => assert.equal(autosaves.at(-1)?.version, 24), { timeout: 4000 });
      ReactDOM.flushSync(h.current.footerEditor!.props.clearGroup);
    } else {
      ReactDOM.flushSync(() => h.current.footerOverlay!.props.move({ caption: { x: .25, y: .5 } }));
      await t.waitFor(() => assert.equal(autosaves.at(-1)?.version, 20), { timeout: 4000 });
      ReactDOM.flushSync(h.current.footerEditor!.props.restore);
    }

    await t.waitFor(() => assert.deepEqual(autosaves.at(-1), before.snapshot), { timeout: 4000 });
    await h.current.workspaceAction('file');
    assert.equal(writes.length, 1);
    const { document } = await readPortableWorkspace(writes[0].blob);
    assert.deepEqual(document.snapshot, before.snapshot);
    for (const key of before.assets.keys()) {
      assert.deepEqual(await document.assets.get(key)!.arrayBuffer(), await cover.arrayBuffer());
    }
  });
}

test('기본 프레임 로고는 첫 이동 때에만 원래 예약 공간을 기억한다', async t => {
  const h = await appHarness(t, true);
  for (const frame of ['instant', 'white'] as const) {
    for (const previous of [undefined, { x: .7, y: .8 }]) {
      ReactDOM.flushSync(() => h.current.updateFrame({ frame, frameDesign: previous ? { decorationPositions: { logo: previous } } : {} }));
      ReactDOM.flushSync(h.current.startFooterEditing);
      for (const x of [.3, .6]) {
        const box = { x: .4, y: .82, width: .1, height: .08 };
        ReactDOM.flushSync(() => h.current.setFrameSample({ photo: h.current.photos[0], capture: {
          lines: [], footerLayout: { bounds: { x: 0, y: .75, width: 1, height: .25 },
            elements: [{ id: 'logo', block: 'logo', text: 'Nikon', box }] },
        } }));
        ReactDOM.flushSync(() => h.current.footerOverlay!.props.move({ logo: { x, y: .2 } }));
        assert.deepEqual(h.current.photos[0].edit.frameDesign?.decorationPositions?.logo,
          { x, y: .2, ...(previous ? {} : { keepReserve: true }) });
      }
    }
  }
});

test('빈 작업실은 자동 저장하거나 작업 파일을 만들지 않고 닫을 수 있다', async t => {
  const h = await appHarness(t, false, false, true, true);
  assert.deepEqual(h.current.photos, []);
  await h.current.workspaceAction('file');
  await h.current.workspaceAction('copy');
  await h.close();
  assert.equal(h.destroyed, 1);
  assert.equal(h.confirmed, 0);
  assert.deepEqual([h.saved, h.savedFiles, h.copied, h.workspaceSaved], [[], [], [], []]);
});

test('빈 작업실에서 기존 작업을 열 때 덮어쓰는 선행 저장 없이 복원한다', async t => {
  const h = await appHarness(t, false, false, true, true);
  const opening = h.current.workspaceAction('open', 'stored-work');
  await h.entered;
  h.release();
  await opening;
  assert.equal(h.current.selectedId, 'second');
  assert.deepEqual(h.current.photos.map(photo => photo.id), ['restored', 'second']);
  assert.deepEqual(h.workspaceSaved, []);
});

test('모아보기 선택 복원은 복구한 사진만 되살리고 나머지 선택 변경은 보존한다', async t => {
  const h = await appHarness(t, false);
  const [first] = h.current.photos;
  ReactDOM.flushSync(() => {
    h.current.setPhotos([first, photo('b'), photo('c')]);
    h.current.setBatchPhotoIds([first.id, 'b']);
  });
  h.current.removePhoto('b');
  assert.deepEqual(h.current.batchPhotoIds, [first.id]);
  ReactDOM.flushSync(() => h.current.setBatchPhotoIds(['c']));
  h.current.undoPhotoRemoval(h.current.message!.removal!);
  assert.deepEqual(h.current.batchPhotoIds, ['b','c']);
  h.current.removePhoto(first.id);
  h.current.undoPhotoRemoval(h.current.message!.removal!);
  assert.deepEqual(h.current.batchPhotoIds, ['b','c']);
});

test('사진을 작업에서 제거하고 되돌리면 순서와 선택, 편집값이 복구된다', async t => {
  const h = await appHarness(t, false);
  const original = { ...h.current.photos[0], edit: { ...initialEdit, caption: '보존할 문구' } };
  const following = photo('next');
  ReactDOM.flushSync(() => h.current.setPhotos([original, following]));
  h.current.removePhoto(original.id);
  assert.deepEqual(h.current.photos, [following]);
  assert.equal(h.current.selectedId, following.id);
  assert.deepEqual(h.revoked, []);
  h.current.undoPhotoRemoval(h.current.message!.removal!);
  assert.deepEqual(h.current.photos, [original, following]);
  assert.equal(h.current.selectedId, original.id);
  h.current.removePhoto(following.id);
  assert.equal(h.current.selectedId, original.id);
  h.current.undoPhotoRemoval(h.current.message!.removal!);
  assert.deepEqual(h.current.photos, [original, following]);
  assert.equal(h.current.selectedId, original.id);
});

test('외부 LUT는 실행 취소·다시 실행 기록과 사진 제거 복원에 필요한 동안 연결을 유지한다', async t => {
  const h = await appHarness(t, false);
  const native = brushFramePhoto(), next = photo('next');
  const look = { name: 'history.cube', sha256: 'a'.repeat(64), strength: 56 };
  const file = new File(['LUT fixture'], look.name);
  ReactDOM.flushSync(() => { h.current.setPhotos([native, next]); h.current.select(native.id); });
  externalLut.registerPortableLuts([{ sha256: look.sha256, file }]);
  h.current.updateFilmLook(look);
  await tick();
  assert.equal(externalLut.linkedExternalLut(look), file);
  h.current.travel('undo');
  await tick();
  assert.equal((h.current.photos[0].edit as typeof native.edit).cubeLook, undefined);
  assert.equal(externalLut.linkedExternalLut(look), file, 'redo can still use the bytes');
  h.current.travel('redo');
  await tick();
  assert.deepEqual((h.current.photos[0].edit as typeof native.edit).cubeLook, look);
  h.current.updateFilmLook();
  await tick();
  assert.equal(externalLut.linkedExternalLut(look), file, 'undo can still use the bytes');
  h.current.travel('undo');
  await tick();
  h.current.removePhoto(native.id);
  await tick();
  assert.equal(externalLut.linkedExternalLut(look), file);
  h.current.undoPhotoRemoval(h.current.message!.removal!);
  await tick();
  assert.deepEqual((h.current.photos[0].edit as typeof native.edit).cubeLook, look);
  h.current.removePhoto(native.id);
  h.current.removePhoto(next.id);
  await tick();
  assert.equal(externalLut.linkedExternalLut(look), file);
  h.current.undoPhotoRemoval(h.current.message!.removal!);
  const undo = () => h.current.actions.props.children.find(child => child?.props?.['aria-label'] === '실행 취소')!.props;
  assert.match(undo().title, /다시 넣기/);
  (undo() as unknown as { onClick(): void }).onClick();
  assert.deepEqual(h.current.photos.map(p => p.id), [native.id, next.id]);
  assert.equal(externalLut.linkedExternalLut(look), file);
});

test('마지막 사진을 뺀 직후 다른 작업을 열거나 종료해도 0장을 저장한다', async t => {
  const h = await appHarness(t, false);
  h.current.removePhoto(h.current.selectedId);
  assert.equal(h.current.selectedId, '');
  assert.deepEqual(h.current.photos, []);
  const opening = h.current.workspaceAction('open', 'stored-work');
  await h.entered;
  h.release();
  await opening;
  assert.deepEqual(h.workspaceSaved.at(-1), { photos: [], selectedId: '' });
  for (const item of [...h.current.photos]) h.current.removePhoto(item.id);
  await h.close();
  assert.equal(h.destroyed, 1);
  assert.deepEqual(h.saved.at(-1), { id: 'opened-work', photos: [], selectedId: '' });
});

test('이전 제거를 확정할 때 다른 사진이 공유하는 URL을 유지한다', async t => {
  const h = await appHarness(t, false);
  const a = h.current.photos[0];
  const b = { ...photo('second'), src: a.src };
  const c = { ...photo('third'), src: a.src };
  const tail = Array.from({ length: 19 }, (_, i) => photo('tail' + i));
  ReactDOM.flushSync(() => h.current.setPhotos([a, b, c, ...tail]));
  h.current.removePhoto(a.id);
  h.current.removePhoto(b.id);
  assert.ok(!h.forgotten.includes(a.original!.src));
  for (const item of tail) h.current.removePhoto(item.id);
  assert.ok(h.forgotten.includes(a.original!.src));
  assert.ok(h.revoked.includes(a.original!.src));
  assert.ok(!h.forgotten.includes(a.src));
  assert.ok(!h.revoked.includes(a.src));
});

type Scenario = 'import' | 'relink' | 'workspace-open' | 'workspace-import' | 'workspace-copy';

function framePreviewAction(app: Probe) {
  type ToastChild = React.ReactElement<{ className?: string; children: React.ReactNode; onClick: () => void }>;
  return React.Children.toArray(app.toast?.props.children).find((child): child is ToastChild =>
    React.isValidElement<ToastChild['props']>(child) && child.props.className?.includes('toast-action') === true);
}

function prepareFrameBatch(h: Awaited<ReturnType<typeof appHarness>>) {
  const source = photo('source');
  source.edit.frameWidth = 10;
  const same = { ...photo('same'), edit: { ...source.edit } };
  ReactDOM.flushSync(() => {
    h.current.setPhotos([source, photo('restored'), same, photo('second')]);
    h.current.select(source.id);
    h.current.setFrameBatchSource(source.id);
  });
}

test('룩 비교를 유지한 채 적용본만 내보내기에 전달한다', async t => {
  const h = await appHarness(t,true);
  h.release();
  const photo=h.current.photos[0];
  ReactDOM.flushSync(()=>h.current.previewFilmLook({name:'Silver Noir',look:{id:silverNoir,strength:73}}));
  ReactDOM.flushSync(()=>h.current.lookComparison!.pin());
  ReactDOM.flushSync(()=>h.current.previewFilmLook({name:'Coastal Blue',look:{id:coastalBlue,strength:73}}));
  for(const shortcut of [true,false]){
    ReactDOM.flushSync(()=>{ if(shortcut) h.key({key:'E',ctrlKey:true,shiftKey:true}); else h.current.openExportMenu(); });
    const dialog=h.current.exportDialog!.props;
    assert.equal(dialog.photos[0],photo);
    assert.equal(dialog.previewLook,'Coastal Blue');
    assert.equal(h.current.lookComparison,undefined);
    ReactDOM.flushSync(dialog.close);
    assert.equal(h.current.lookComparison?.slot,'B');
    assert.deepEqual(h.current.displayedPhoto.edit.filmLook,{id:coastalBlue,strength:73});
    assert.deepEqual(h.current.lookComparison?.first?.look,{id:silverNoir,strength:73});
    assert.equal(h.current.photos[0],photo);
  }
});

test('내보내기 실패 목록에서 변경한 사진만 제외하고 파일 번호와 설정을 유지한다',async t=>{
  const h=await appHarness(t,true);h.release();
  prepareFrameBatch(h);
  ReactDOM.flushSync(()=>h.current.setFrameBatchSource(undefined));
  const open=()=>{
    ReactDOM.flushSync(()=>h.current.openExportMenu());
    return h.current.exportDialog!.props;
  };
  const data={jobs:[{id:'restored',status:'saved',filename:'01-a.jpg'},
    {id:'same',status:'failed',filename:'02-b.jpg'},{id:'second',status:'cancelled',filename:'03-c.jpg'}],
    settings:{format:'jpeg',quality:90},outerRatio:'4:5'};
  const first=open();first.rememberRetry(data);ReactDOM.flushSync(first.close);
  ReactDOM.flushSync(()=>h.current.update({exposure:1}));
  const second=open();assert.equal(second.retry,data);ReactDOM.flushSync(second.close);
  ReactDOM.flushSync(()=>h.current.select('same'));
  ReactDOM.flushSync(()=>h.current.update({exposure:1}));
  const third=open();
  assert.deepEqual(third.retry,{...data,jobs:[data.jobs[0],data.jobs[2]],excluded:1});
  ReactDOM.flushSync(third.close);
  ReactDOM.flushSync(()=>h.current.removePhoto('second'));
  const last=open();assert.equal(last.retry,undefined);ReactDOM.flushSync(last.close);
});

test('unfinished exports survive selection changes but not editing, copying or opening a workspace', async t => {
  const h = await appHarness(t, true);
  h.release();
  prepareFrameBatch(h);
  ReactDOM.flushSync(() => h.current.setFrameBatchSource(undefined));
  const open = () => {
    ReactDOM.flushSync(() => h.current.openExportMenu());
    return h.current.exportDialog!.props;
  };
  const partial = { jobs: [{ id: 'same', status: 'failed' }] };
  const remember = () => {
    const dialog = open();
    dialog.rememberRetry(partial);
    ReactDOM.flushSync(dialog.close);
  };
  remember();
  ReactDOM.flushSync(() => h.current.select('same'));
  const dialog = open();
  assert.equal(dialog.retry, partial);
  ReactDOM.flushSync(dialog.close);
  ReactDOM.flushSync(() => h.current.update({ exposure: 1.1 }));
  const changed = open();
  assert.equal(changed.retry, undefined);
  ReactDOM.flushSync(changed.close);
  for (const op of ['copy', 'open'] as const) {
    remember();
    await h.current.workspaceAction(op, op === 'open' ? 'another' : undefined);
    await tick(); await tick();
    const switched = open();
    assert.equal(switched.retry, undefined);
    ReactDOM.flushSync(switched.close);
  }
});

test('프레임 적용 토스트를 눌렀을 때만 실제로 변경한 사진을 내보내기 미리보기로 전달한다', async t => {
  const h = await appHarness(t, true);
  prepareFrameBatch(h);
  ReactDOM.flushSync(() => h.current.confirmFrameBatch(['second', 'same', 'restored']));
  assert.equal(h.current.selectedId, 'restored');
  assert.equal(h.current.exportDialog, undefined);
  const action = framePreviewAction(h.current);
  assert.ok(action);
  assert.equal(React.Children.toArray(action.props.children).join(''), '적용한 2장 미리보기');
  ReactDOM.flushSync(() => h.current.select('same'));
  ReactDOM.flushSync(action.props.onClick);
  assert.deepEqual(h.current.exportDialog?.props.initialPhotoIds, ['restored', 'second']);
  assert.equal(h.current.exportDialog?.props.selectedId, 'same');

  ReactDOM.flushSync(() => h.current.exportDialog!.props.close());
  ReactDOM.flushSync(() => h.current.openExportMenu());
  assert.equal(h.current.exportDialog?.props.initialPhotoIds, undefined);
  assert.equal(h.current.exportDialog?.props.selectedId, 'same');
  ReactDOM.flushSync(() => h.current.exportDialog!.props.close());

  ReactDOM.flushSync(() => { h.current.select('source'); h.current.setFrameBatchSource('source'); });
  ReactDOM.flushSync(() => h.current.confirmFrameBatch(['same', 'restored', 'second']));
  assert.equal(framePreviewAction(h.current), undefined);
  assert.match(h.current.message!.text, /이미 같은 프레임 모양/);
});

for (const stale of ['대상 누락', '묶음 실행 취소']) test(`${stale} 후에는 토스트에서 내보내기를 열지 않는다`, async t => {
  const h = await appHarness(t, true);
  prepareFrameBatch(h);
  ReactDOM.flushSync(() => h.current.confirmFrameBatch(['restored', 'second']));
  const action = framePreviewAction(h.current);
  assert.ok(action);
  if (stale === '대상 누락') {
    ReactDOM.flushSync(() => h.current.setPhotos(h.current.photos.filter(item => item.id !== 'second')));
  } else {
    ReactDOM.flushSync(() => h.current.travel('undo'));
    assert.deepEqual(h.current.photos.map(item => item.edit.frameWidth), [10, 6, 10, 6]);
  }
  ReactDOM.flushSync(action.props.onClick);
  assert.equal(h.current.exportDialog, undefined);
  assert.equal(framePreviewAction(h.current), undefined);
});

test('사진 ID가 겹치는 작업을 복원해도 이전 프레임 적용 미리보기와 선택을 폐기한다', async t => {
  const h = await appHarness(t, true);
  prepareFrameBatch(h);
  ReactDOM.flushSync(() => h.current.confirmFrameBatch(['restored', 'second']));
  const action = framePreviewAction(h.current);
  assert.ok(action);
  ReactDOM.flushSync(action.props.onClick);
  assert.ok(h.current.exportDialog);
  const opening = h.current.workspaceAction('open', 'stored-work');
  h.release(); await opening; await tick();
  assert.equal(framePreviewAction(h.current), undefined);
  assert.equal(h.current.exportDialog, undefined);
  ReactDOM.flushSync(action.props.onClick);
  assert.equal(h.current.exportDialog, undefined);

  ReactDOM.flushSync(() => h.current.openExportMenu());
  assert.equal(h.current.exportDialog?.props.initialPhotoIds, undefined);
  assert.equal(h.current.exportDialog?.props.selectedId, 'second');
});

test('데스크톱 밖에서는 프레임 적용 완료 메시지만 표시한다', async t => {
  const h = await appHarness(t, true, false, false);
  prepareFrameBatch(h);
  ReactDOM.flushSync(() => h.current.confirmFrameBatch(['restored', 'second']));
  assert.match(h.current.message!.text, /2장 적용 완료 · 프레임 모양/);
  assert.equal(framePreviewAction(h.current), undefined);
});

test('룩은 사진별로 보관되고 이전 보정과 프레임을 유지한다', async t => {
  const h = await appHarness(t, true);
  assert.equal(h.current.tab, 'look');
  const edit = { ...initialEdit, exposure: 1.2, caption: '이전 문구', filmName: 'Kodak Gold 200' };
  const other = photo('second');
  ReactDOM.flushSync(() => h.current.setPhotos([{ ...photo(), edit }, other]));
  const look = { id: silverNoir, strength: 0 };
  h.current.updateFilmLook(look);
  assert.deepEqual(h.current.photos[0].edit, { ...edit, filmLook: look });
  assert.equal(h.current.photos[1], other);
  ReactDOM.flushSync(() => h.current.select('second'));
  assert.equal(h.current.photos[1].edit.filmLook, undefined);
  ReactDOM.flushSync(() => h.current.select('old'));
  await h.current.workspaceAction('file');
  assert.deepEqual(h.savedFiles.at(-1)!.photos[0].edit, { ...edit, filmLook: look });
  h.current.updateFilmLook();
  assert.deepEqual(h.current.photos[0].edit, edit);
  h.current.travel('undo');
  assert.deepEqual(h.current.photos[0].edit, { ...edit, filmLook: look });
});

test('A/B 후보는 같은 강도로 비교하며 적용 전에는 사진과 실행 취소 기록을 건드리지 않는다', async t => {
  const h = await appHarness(t, true);
  const original = h.current.photos[0];
  const first = { name: 'Silver Noir', look: { id: silverNoir, strength: 100 } };
  const second = { name: 'Coastal Blue', look: { id: coastalBlue, strength: 100 } };
  const trial = () => h.current.lookComparison!;
  ReactDOM.flushSync(() => h.current.previewFilmLook(first));
  ReactDOM.flushSync(() => trial().pin());
  assert.equal(trial().second, undefined);
  ReactDOM.flushSync(() => h.current.previewFilmLook(second));
  assert.equal(trial().slot, 'B');
  ReactDOM.flushSync(() => trial().changeStrength(37));
  ReactDOM.flushSync(() => trial().select('A'));
  assert.deepEqual(h.current.displayedPhoto.edit.filmLook, { id: silverNoir, strength: 37 });
  assert.deepEqual(trial().second?.look, { id: coastalBlue, strength: 37 });
  assert.equal(h.current.photos[0], original);
  ReactDOM.flushSync(() => h.current.openTool('frame'));
  assert.equal(h.current.displayedPhoto, original);
  ReactDOM.flushSync(() => h.current.openTool('look'));
  assert.equal(trial().slot, 'A');
  assert.equal(trial().first?.look?.strength, 37);
  assert.equal(trial().second?.look?.strength, 37);
  ReactDOM.flushSync(() => h.key({ key: 'Escape' }));
  assert.equal(h.current.lookComparison, undefined);
  assert.equal(h.current.displayedPhoto, original);
});

test('Windows keeps native Rust after restoring a project; browser keeps WASM', async t => {
  const desktop = await appHarness(t, true);
  assert.equal(desktop.current.runtime, 'native-helper');
  const opening = desktop.current.workspaceAction('open', 'saved-work');
  desktop.release();
  await opening;
  assert.equal(desktop.current.runtime, 'native-helper');
});

function brushPhoto(id: string, points = 1): Photo {
  return { ...photo(id), engine: 'lightcraft', edit: { frame: 'gallery', frameWidth: 6, caption: '네 변 여백과 브러시',
    frameMargins: { top: 5, right: 10, bottom: 30, left: 20 },
    native: { ...nativeSettings.initialNativeSettings(), version: 4, masks: [{ id: 1, enabled: true, invert: false,
      adjust: { exposure: 1, contrast: 0, saturation: 0, amount: 100 }, shape: { kind: 'brush', strokes: [{
        size: .125, feather: 0, flow: 100, density: 100, erase: false, points: Array.from({ length: points }, () => ({ x: .5, y: .5 })) }] } }] } } };
}
function strokeOn(input: Photo, length = 2) {
  assert.equal(input.engine, 'lightcraft'); if (input.engine !== 'lightcraft') throw new Error();
  const rect = { left: 0, top: 0, width: 160, height: 120 }, down = { pointerId: 1, isPrimary: true, button: 0, clientX: 30, clientY: 60 };
  const gesture = new NativeBrushGesture(input.edit.native, input.original!.src, 8, 6, { photo: rect, clip: rect }, 1,
    { size: .125, feather: 0, flow: 100, density: 100, erase: false }, down);
  for (let i = 1; i < length; i++) gesture.move({ ...down, clientX: 30 + i / 10 });
  return gesture.finish(input.edit.native, input.original!.src);
}
test('brush App commit with workspace v6 margins creates one history step; stale source and late events cannot commit', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => { h.current.setPhotos([brushPhoto('old')]); h.current.select('old'); });
  const original = h.current.photos[0], next = strokeOn(original);
  assert.equal(h.current.updateNative({ native: next }, original), true);
  assert.equal(h.current.photos[0].history!.past.length, 1);
  assert.deepEqual(h.current.photos[0].edit.frameMargins, original.edit.frameMargins);
  assert.equal(h.current.updateNative({ native: next }, original), false);
  ReactDOM.flushSync(() => h.current.travel('undo')); assert.deepEqual(h.current.photos[0].edit, original.edit);
  ReactDOM.flushSync(() => h.current.travel('redo')); assert.deepEqual(h.current.photos[0].edit.native, next);
  const beforeRelink = h.current.photos[0];
  ReactDOM.flushSync(() => h.current.setPhotos([{ ...beforeRelink, original: { ...beforeRelink.original!, src: 'blob:https://app.test/relinked' } }]));
  assert.equal(h.current.updateNative({ native: strokeOn(beforeRelink) }, beforeRelink), false);
  assert.equal(h.current.photos[0].original!.src, 'blob:https://app.test/relinked');
});
test('cross-photo redo rejects an unsavable combined workspace without consuming either history', async t => {
  const h = await appHarness(t, true), original = fixturePng();
  const photos = Array.from({ length: 12 }, (_, i) => brushPhoto(`p-${i}`, 534));
  for (const photo of photos) {
    if (photo.engine !== 'lightcraft') throw new Error();
    const shape = photo.edit.native.masks![0].shape;
    if (shape.kind !== 'brush') throw new Error();
    shape.strokes[0].points = Array.from({ length: 534 }, (_, j) => ({ x: .2 + j / (534 * 2), y: .5 }));
    for (const src of [photo.src, photo.original!.src]) h.realSession.sources.set(src, { key: crypto.randomUUID(), blob: Promise.resolve(original) });
  }
  ReactDOM.flushSync(() => { h.current.setPhotos(photos); h.current.select('p-0'); });
  assert.equal(h.current.updateNative({ native: strokeOn(h.current.photos[0], 24) }, h.current.photos[0]), true);
  ReactDOM.flushSync(() => h.current.travel('undo'));
  ReactDOM.flushSync(() => h.current.select('p-1'));
  assert.equal(h.current.updateNative({ native: strokeOn(h.current.photos[1], 24) }, h.current.photos[1]), true);
  ReactDOM.flushSync(() => h.current.select('p-0'));
  const before = h.current.photos, selected = h.current.selectedId;
  const file = await h.realSession.file(before, selected);
  await readWorkspaceFile(file);
  ReactDOM.flushSync(() => h.current.travel('redo'));
  assert.equal(h.current.photos, before);
  assert.equal(h.current.selectedId, selected);
  assert.equal(h.current.photos[0].history!.future.length, 1);
  assert.match(h.current.message!.text, /저장 한도/);
  const retained = await h.realSession.file(h.current.photos, h.current.selectedId);
  assert.deepEqual(await retained.arrayBuffer(), await file.arrayBuffer());
  await readWorkspaceFile(retained);
  // Free B's nodes, then the same previously refused redo on A can succeed.
  ReactDOM.flushSync(() => h.current.select('p-1'));
  ReactDOM.flushSync(() => h.current.travel('undo'));
  ReactDOM.flushSync(() => h.current.select('p-0'));
  ReactDOM.flushSync(() => h.current.travel('redo'));
  assert.equal(h.current.photos[0].history!.future.length, 0);
  await readWorkspaceFile(await h.realSession.file(h.current.photos, h.current.selectedId));
  assert.deepEqual(await original.arrayBuffer(), await fixturePng().arrayBuffer());
});

test('history travel commits pending selection and edits before choosing its target', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => { h.current.setPhotos([brushPhoto('a'), brushPhoto('b')]); h.current.select('a'); });
  h.current.updateNative({ caption: 'A pending edit' });
  h.current.select('b');
  h.current.travel('undo');
  await tick();
  assert.equal(h.current.selectedId, 'b');
  assert.equal(h.current.photos[0].edit.caption, 'A pending edit');
  assert.equal(h.current.photos[0].history!.past.length, 1);
  assert.equal(h.current.photos[1].edit.caption, '네 변 여백과 브러시');
});

test('aggregate workspace limit rejects a valid per-photo stroke before state or history changes', async t => {
  const h = await appHarness(t, true);
  let lo = 1, hi = 800;
  while (lo + 1 < hi) {
    const n = Math.floor((lo + hi) / 2), photos = Array.from({ length: 12 }, (_, i) => brushPhoto(`p-${i}`, n));
    try { h.session.preflightEdits(photos, 'p-0'); lo = n; } catch { hi = n; }
  }
  const photos = Array.from({ length: 12 }, (_, i) => brushPhoto(`p-${i}`, lo));
  h.session.preflightEdits(photos, 'p-0');
  ReactDOM.flushSync(() => { h.current.setPhotos(photos); h.current.select('p-0'); });
  const old = h.current.photos, target = old[0], next = strokeOn(target, 250);
  nativeSettings.serializeNativeSettings(next);
  assert.equal(h.current.updateNative({ native: next }, target), false);
  await tick(); assert.equal(h.current.photos, old); assert.equal(h.current.photos[0].history, undefined);
  assert.match(h.current.message!.text, /기존 편집은 유지/);
  h.session.preflightEdits(h.current.photos, 'p-0');
});

test('range edit cannot cross the aggregate save limit or change selection, source and history', async t => {
  const h = await appHarness(t, true);
  const make = (points: number) => Array.from({ length: 12 }, (_, i) => brushPhoto(`p-${i}`,
    Math.floor(points / 12) + (i < points % 12 ? 1 : 0)));
  let lo = 6000, hi = 7000;
  h.session.preflightEdits(make(lo), 'p-0');
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    try { h.session.preflightEdits(make(mid), 'p-0'); lo = mid; } catch { hi = mid; }
  }
  ReactDOM.flushSync(() => { h.current.setPhotos(make(lo)); h.current.select('p-0'); });
  const before = h.current.photos, target = before[0], bytes = JSON.stringify(before);
  if (target.engine !== 'lightcraft') throw new Error('fixture');
  const next = nativeSettings.setNativeMaskRange(target.edit.native, 1, { kind: 'color', sample: { r: 1, g: 0, b: 0 }, tolerance: 50 });
  assert.equal(h.current.updateNative({ native: next }), false);
  await tick();
  assert.equal(h.current.photos, before); assert.equal(JSON.stringify(h.current.photos), bytes);
  assert.equal(h.current.selectedId, 'p-0'); assert.equal(h.current.photos[0].history, undefined);
  assert.match(h.current.message!.text, /기존 편집은 유지/);
  h.session.preflightEdits(h.current.photos, 'p-0');
});

test('valid range slider edits retain a single gesture history; no-op preserves identity and undo restores the prior version', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => { h.current.setPhotos([brushPhoto('range')]); h.current.select('range'); });
  const before = h.current.photos[0];
  h.current.gesture.current = 'range-drag';
  for (const min of [.1, .2, .3]) {
    const current = h.current.photos[0]; if (current.engine !== 'lightcraft') throw new Error('fixture');
    const native = nativeSettings.setNativeMaskRange(current.edit.native, 1, { kind: 'luminance', min, max: .8, feather: .1 });
    assert.equal(h.current.updateNative({ native }), true);
  }
  const items = h.current.photos, after = items[0];
  if (after.engine !== 'lightcraft') throw new Error('fixture');
  assert.equal(after.history!.past.length, 1);
  assert.equal(after.edit.native.version, 6); assert.equal(h.current.gesture.current, 'range-drag');
  const same = nativeSettings.setNativeMaskRange(after.edit.native, 1, { kind: 'luminance', min: .3, max: .8, feather: .1 });
  assert.equal(h.current.updateNative({ native: same }), true);
  assert.equal(h.current.photos, items);
  ReactDOM.flushSync(() => h.current.travel('undo')); assert.deepEqual(h.current.photos[0].edit, before.edit);
  ReactDOM.flushSync(() => h.current.travel('redo')); assert.deepEqual(h.current.photos[0].edit, after.edit);
  assert.equal(h.current.photos[0].original!.src, before.original!.src);
});

test('range callback from the previous photo is rejected after pending selection is flushed', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => { h.current.setPhotos([brushPhoto('a'), brushPhoto('b')]); h.current.select('a'); });
  const before = h.current.photos, target = before[0]; if (target.engine !== 'lightcraft') throw new Error('fixture');
  const apply = h.current.updateNative;
  const next = nativeSettings.setNativeMaskRange(target.edit.native, 1, { kind: 'luminance', min: .2, max: .8, feather: .1 });
  h.current.select('b');
  assert.equal(apply({ native: next }), false);
  await tick(); assert.equal(h.current.selectedId, 'b'); assert.equal(h.current.photos, before);
  assert.equal(h.current.photos[0].history, undefined); assert.equal(h.current.photos[1].history, undefined);
});

for (const guard of ['workspace-menu', 'export-menu', 'workspace-save']) test('late brush commit is refused during ' + guard, async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => { h.current.setPhotos([brushPhoto('old')]); h.current.select('old'); });
  const target = h.current.photos[0], next = strokeOn(target);
  let operation: Promise<void> | undefined;
  if (guard === 'workspace-menu') await ReactDOM.flushSync(() => h.current.showWorkspaces());
  else if (guard === 'export-menu') ReactDOM.flushSync(() => h.current.openExportMenu());
  else { operation = h.current.workspaceAction('copy'); await h.entered; }
  try { assert.equal(h.current.updateNative({ native: next }, target), false); assert.equal(h.current.photos[0], target); }
  finally { h.release(); await operation; }
});
function start(harness: Awaited<ReturnType<typeof appHarness>>, scenario: Scenario) {
  const app = harness.current;
  const file = new File(['photo'], 'new.jpg', { type: 'image/jpeg' });
  if (scenario === 'import') return app.importFiles({ target: { files: [file], value: 'selected' } });
  if (scenario === 'relink') { app.relinkTarget.current = 'old'; return app.relinkFile({ target: { files: [file], value: 'selected' } }); }
  if (scenario === 'workspace-copy') return app.workspaceAction('copy');
  return app.workspaceAction(scenario === 'workspace-open' ? 'open' : 'import', scenario === 'workspace-open' ? 'stored-work' : file);
}

for (const strict of [false, true]) {
  test(`desktop edits autosave the latest synchronous change without waiting for a timer (StrictMode=${strict})`, async t => {
    const h = await appHarness(t, strict);
    await tick();
    const before = h.workspaceSaved.length;
    h.current.update({ exposure: .75 }); h.current.update({ contrast: 12 });
    await Promise.resolve();
    assert.equal(h.workspaceSaved.length, before + 1);
    const saved = h.workspaceSaved.at(-1)!;
    assert.equal(saved.photos[0].edit.exposure, .75);
    assert.equal(saved.photos[0].edit.contrast, 12);
    assert.equal(saved.photos[0].history?.past.length, 2);
  });
  for (const action of ['file', 'copy', 'open', 'import'] as const) {
    test(`workspace ${action} captures pending edits before saving (StrictMode=${strict})`, async t => {
      const h = await appHarness(t, strict);
      h.current.update({ exposure: .75 }); h.current.update({ contrast: 12 });
      const operation = h.current.workspaceAction(action, action === 'open' ? 'stored-work' : new File(['workspace'], 'work.photoframe'));
      h.release(); await operation;
      const snapshots = action === 'file' ? h.savedFiles : action === 'copy' ? h.copied : h.workspaceSaved;
      assert.equal(snapshots.length, 1);
      assert.equal(snapshots[0].photos[0].edit.exposure, .75);
      assert.equal(snapshots[0].photos[0].edit.contrast, 12);
      assert.equal(snapshots[0].photos[0].history?.past.length, 2);
    });
  }
  test(`workspace file captures a pending photo selection (StrictMode=${strict})`, async t => {
    const h = await appHarness(t, strict);
    const opening = start(h, 'workspace-open'); h.release(); await opening;
    h.current.select('restored');
    await h.current.workspaceAction('file');
    assert.equal(h.savedFiles[0].selectedId, 'restored');
  });
  for (const scenario of ['import', 'relink', 'workspace-open', 'workspace-import', 'workspace-copy'] as const) {
    test(`${scenario} commits the current snapshot before queued close (StrictMode=${strict})`, async t => {
      const h = await appHarness(t, strict, scenario === 'workspace-copy');
      const operation = start(h, scenario).then(() => {
        // This check runs before the queued close, so close's own commit cannot hide
        // an operation that releases its busy lock before committing its result.
        if (scenario === 'import') {
          assert.equal(h.current.photos.length, 2);
          assert.equal(h.current.selectedId, h.current.photos[1].id);
          assert.equal(h.current.photos[1].engine, 'lightcraft');
          assert.equal(h.current.photos[0].engine, undefined);
        }
        if (scenario === 'relink') assert.equal(h.current.photos[0].name, 'new.jpg');
        if (scenario === 'workspace-copy') assert.equal(h.current.safeToSave, true);
        if (scenario === 'workspace-open' || scenario === 'workspace-import') assert.equal(h.current.selectedId, 'second');
      });
      await h.entered; await tick(); await tick();
      const closing = new Promise<void>((resolve, reject) => setImmediate(() => { void h.close().then(resolve, reject); }));
      // Two real functional edits remain pending while the async file operation completes.
      if (scenario === 'import' || scenario === 'relink') {
        h.current.update({ exposure: .75 }); h.current.update({ contrast: 12 });
      }
      h.release(); await Promise.all([operation, closing]); await tick();
      assert.equal(h.destroyed, 1); assert.equal(h.confirmed, 0);
      assert.deepEqual(h.saved, [{ id: h.session.id, photos: h.current.photos, selectedId: h.current.selectedId }]);
      if (scenario === 'import') {
        assert.equal(h.current.photos.length, 2);
        assert.equal(h.current.selectedId, h.current.photos[1].id);
      }
      if (scenario === 'import' || scenario === 'relink') {
        const original = h.current.photos[0];
        assert.equal(original.edit.exposure, .75); assert.equal(original.edit.contrast, 12);
        assert.equal(original.history?.past.length, 2);
      }
      if (scenario === 'relink') assert.equal(h.saved[0].photos[0].name, 'new.jpg');
      if (scenario.startsWith('workspace-') && scenario !== 'workspace-copy') assert.equal(h.saved[0].selectedId, 'second');
    });
  }
  test(`close commits pending functional edits before reading its snapshot (StrictMode=${strict})`, async t => {
    const h = await appHarness(t, strict);
    h.current.update({ exposure: .5 }); h.current.update({ contrast: 9 });
    await h.close();
    assert.equal(h.destroyed, 1); assert.equal(h.confirmed, 0);
    assert.deepEqual(h.saved, [{ id: h.session.id, photos: h.current.photos, selectedId: h.current.selectedId }]);
    assert.equal(h.saved[0].photos[0].edit.exposure, .5);
    assert.equal(h.saved[0].photos[0].edit.contrast, 9);
    assert.equal(h.saved[0].photos[0].history?.past.length, 2);
  });
}

test('selecting a different photo stops native preview before the selection commit; reselecting does not', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => h.current.setPhotos([brushPhoto('old'), brushPhoto('next')]));
  ReactDOM.flushSync(() => h.current.select('old'));
  assert.deepEqual(h.previewCalls, []);
  ReactDOM.flushSync(() => {
    h.current.select('next');
    assert.equal(h.current.selectedId, 'old', 'stop precedes the React commit');
    assert.deepEqual(h.previewCalls, ['stop']);
  });
  assert.equal(h.current.selectedId, 'next');
  ReactDOM.flushSync(() => h.current.select('next'));
  assert.deepEqual(h.previewCalls, ['stop']);
});

test('24MP Windows 미리보기 Worker는 출력 창을 열 때 닫히고 창을 닫으면 재개된다', async t => {
  const h = await appHarness(t, true);
  const original = brushPhoto('old');
  ReactDOM.flushSync(() => h.current.setPhotos([
    { ...original, original: { ...original.original!, width: 6000, height: 4000 } },
  ]));
  ReactDOM.flushSync(() => h.current.openExportMenu());
  assert.equal(h.current.previewPaused, true);
  assert.deepEqual(h.previewCalls, ['suspend']);
  ReactDOM.flushSync(() => h.current.exportBusyChanged(true));
  ReactDOM.flushSync(() => h.current.exportBusyChanged(false));
  assert.equal(h.current.previewPaused, true);
  assert.deepEqual(h.previewCalls, ['suspend']);
  ReactDOM.flushSync(() => h.current.exportDialog!.props.close());
  assert.equal(h.current.previewPaused, false);
  assert.deepEqual(h.previewCalls, ['suspend', 'resume']);
});

test('failed window destruction resumes preview without losing the saved selection', async t => {
  const h = await appHarness(t, true);
  h.current.update({ exposure: .5 });
  const atDestroy: unknown[] = [];
  await h.close(async () => {
    atDestroy.push(h.current.previewPaused, ...h.previewCalls);
    throw new Error('destroy failed');
  });
  assert.deepEqual(atDestroy, [true, 'suspend', 'drain']);
  assert.equal(h.current.previewPaused, false);
  assert.deepEqual(h.previewCalls, ['suspend', 'drain', 'native-resume', 'resume']);
  assert.equal(h.saved[0].photos[0].edit.exposure, .5);
  assert.equal(h.saved[0].selectedId, 'old');
  h.current.update({ exposure: .75 });
  await h.close();
  assert.equal(h.destroyed, 1);
  assert.equal(h.saved[1].photos[0].edit.exposure, .75);
});

test('accepted close stops preview before flush, defers while exporting, and restores preview and work saving after decline', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => h.current.exportBusyChanged(true));
  await h.close();
  assert.equal(h.destroyed, 0);
  assert.deepEqual(h.saved, []);
  assert.deepEqual(h.previewCalls, ['suspend'], 'deferred close does not resume or interrupt export');
  ReactDOM.flushSync(() => h.current.exportBusyChanged(false));
  h.previewCalls.length = 0;

  const entered = deferred(), release = deferred(), flush = h.session.flush;
  h.session.flush = async () => {
    entered.resolve(); await release.promise;
    throw new Error('flush failed');
  };
  h.current.update({ exposure: .5 }); h.current.update({ contrast: 9 });
  const closing = h.close();
  try {
    await entered.promise;
    assert.deepEqual([h.current.previewPaused, ...h.previewCalls], [true, 'suspend']);
    assert.equal(h.destroyed, 0);
  } finally { release.resolve(); await closing; }
  assert.equal(h.confirmed, 1); assert.equal(h.destroyed, 0);
  assert.equal(h.current.previewPaused, false);
  assert.deepEqual(h.previewCalls, ['suspend', 'resume']);

  await h.current.workspaceAction('file');
  assert.equal(h.savedFiles[0].photos[0].edit.exposure, .5);
  assert.equal(h.savedFiles[0].photos[0].edit.contrast, 9);
  const flushStates: boolean[] = [];
  h.session.flush = (...args) => { flushStates.push(h.current.previewPaused); return flush(...args); };
  await h.close();
  assert.deepEqual(flushStates, [true]);
  assert.equal(h.destroyed, 1);
  assert.deepEqual(h.saved[0].photos, h.savedFiles[0].photos);
  assert.equal(h.saved[0].selectedId, h.savedFiles[0].selectedId);
});

test('two rolls stay separate after cancelling selection and failing the second workspace write', async t => {
  const h = await appHarness(t, true, false, true, true);
  h.release();
  const roll = (name: string) => Array.from({ length: 36 }, (_, i) => new File(['image'], name + i + '.jpg'));
  const first = roll('A'), second = roll('B');
  await h.current.importFiles({ target: { files: first, value: 'selected' } });
  await tick();
  const initial = h.current.photos, selected = h.current.selectedId;
  assert.deepEqual(initial.map(p => p.name), first.map(f => f.name));
  await h.current.workspaceAction('new', []);
  assert.equal(h.current.photos, initial);
  const start = h.session.startNew;
  h.session.startNew = async () => { throw new Error('disk full'); };
  await h.current.workspaceAction('new', second);
  await tick(); await tick();
  assert.equal(h.session.id, 'original-work');
  assert.equal(h.current.photos, initial);
  assert.equal(h.current.selectedId, selected);
  assert.match(h.current.message!.text, /disk full/);
  h.session.startNew = start;
  await h.current.workspaceAction('new', second);
  await tick(); await tick();
  assert.equal(h.session.id, 'next-work');
  assert.deepEqual(h.current.photos.map(p => p.name), second.map(f => f.name));
  assert.deepEqual(h.saved.at(-1)!.photos.map(p => p.name), first.map(f => f.name));
});

test('overflow flushes current edits and retries the same files in order after a failed new workspace save', async t => {
  const h = await appHarness(t, true);
  h.current.update({ exposure: 1.25 });
  h.session.preflightSources = async photos => { if (photos.length > 2) throw new WorkspaceImageLimitError('4GiB'); };
  const files = ['first.jpg', 'next.jpg', 'last.jpg'].map(name => new File(['image'], name));
  h.release();
  await h.current.importFiles({ target: { files, value: 'selected' } });
  await tick(); await tick();
  assert.equal(h.current.importing, false);
  assert.equal(h.current.photos.length, 2);
  assert.equal(h.current.photos[1].name, 'first.jpg');
  const startNew = h.session.startNew;
  h.session.startNew = async () => { throw new Error('disk full'); };
  await h.current.workspaceAction('continue');
  assert.equal(h.session.id, 'original-work');
  assert.equal(h.current.photos.length, 2);
  assert.equal(h.saved[0].photos[0].edit.exposure, 1.25);
  assert.equal(h.saved[0].photos[1].name, 'first.jpg');
  h.session.startNew = startNew;
  await h.current.workspaceAction('continue');
  assert.equal(h.session.id, 'next-work');
  assert.deepEqual(Array.from(h.current.photos, p => p.name), ['next.jpg', 'last.jpg']);
  assert.equal(h.current.selectedId, h.current.photos[0].id);
});

test('failed import retains the current snapshot and releases the busy lock', async t => {
  const h = await appHarness(t, true); h.failPrepare(new Error('invalid image'));
  const operation = start(h, 'import'); await h.entered;
  await h.close(); assert.equal(h.destroyed, 0); assert.deepEqual(h.saved, []);
  h.release(); await operation; await h.close();
  assert.equal(h.destroyed, 1); assert.equal(h.saved[0].photos.length, 1);
  assert.equal(h.saved[0].photos[0].id, 'old');
});

for (const action of ['copy', 'open', 'import'] as const) {
  test(`failed workspace ${action} preserves pending edits and allows file backup and close`, async t => {
    const h = await appHarness(t, true);
    h.session[action] = async () => { throw new Error('workspace operation failed'); };
    h.current.update({ exposure: 1.25 });
    await h.current.workspaceAction(action, action === 'open' ? 'missing-work' : new File(['bad'], 'bad.photoframe'));
    assert.equal(h.session.id, 'original-work');
    assert.equal(h.current.photos[0].id, 'old');
    assert.equal(h.current.photos[0].edit.exposure, 1.25);
    assert.deepEqual(h.revoked, []);
    await h.current.workspaceAction('file');
    assert.equal(h.savedFiles[0].photos[0].edit.exposure, 1.25);
    await h.close();
    assert.equal(h.destroyed, 1); assert.equal(h.confirmed, 0);
    assert.equal(h.saved[0].photos[0].edit.exposure, 1.25);
  });
}

test('failed pre-switch save keeps the current workspace and permits backup', async t => {
  const h = await appHarness(t, true);
  h.session.save = async () => { throw new Error('save failed'); };
  h.session.open = async () => assert.fail('must not replace a workspace after save failure');
  h.current.update({ contrast: 9 });
  await h.current.workspaceAction('open', 'next');
  assert.equal(h.session.id, 'original-work');
  assert.equal(h.current.photos[0].id, 'old');
  assert.deepEqual(h.revoked, []);
  await h.current.workspaceAction('file');
  assert.equal(h.savedFiles[0].photos[0].edit.contrast, 9);
});

test('editor commands route through current locks, suppress toggle repeats and only open export settings', async t => {
  const h = await appHarness(t, true);
  const commands: string[] = [];
  h.current.previewShortcut.current = (command: string) => commands.push(command);
  h.key({ key: '=', ctrlKey: true, repeat: true });
  h.key({ key: 'f', repeat: true });
  h.key({ key: 'f' });
  h.key({ key: '1', ctrlKey: true }, true);
  assert.deepEqual(commands, ['larger', 'tools']);
  ReactDOM.flushSync(() => h.key({ key: 'E', ctrlKey: true, shiftKey: true }));
  assert.ok(h.current.exportDialog);
  h.key({ key: 'f' });
  h.key({ key: 'F1' });
  await tick();
  assert.deepEqual(commands, ['larger', 'tools']);
  assert.equal(h.current.helpOpen, false);
  assert.deepEqual(h.savedFiles, []);
});

test('desktop body shortcuts use the current workspace and clean up in StrictMode', async t => {
  const h = await appHarness(t, true);
  assert.equal(h.keyListeners, 1);
  const operation = start(h, 'workspace-open'); await h.entered; h.release(); await operation;
  assert.equal(h.key({ key: 's', ctrlKey: true }).defaultPrevented, true);
  await tick();
  assert.deepEqual(h.savedFiles, [{ photos: h.current.photos, selectedId: 'second' }]);
  let opened = 0; h.current.projectInputRef.current = { click() { opened++; } };
  h.key({ key: 'o', ctrlKey: true });
  h.key({ key: 'o', ctrlKey: true, repeat: true });
  h.key({ key: 's', ctrlKey: true }, true);
  h.key({ key: 'o', ctrlKey: true }, true);
  await tick();
  assert.equal(opened, 1); assert.equal(h.savedFiles.length, 1);
  assert.equal(h.key({ key: 'z', ctrlKey: true }).defaultPrevented, false);
  assert.equal(h.key({ key: 's', ctrlKey: true, shiftKey: true }).defaultPrevented, false);
  h.unmount(); assert.equal(h.keyListeners, 0);
  assert.equal(h.key({ key: 's', ctrlKey: true }).defaultPrevented, false);
});

test('desktop body shortcuts defer while a file operation is busy', async t => {
  const h = await appHarness(t, false);
  let opened = 0; h.current.projectInputRef.current = { click() { opened++; } };
  const operation = start(h, 'import'); await h.entered;
  assert.equal(h.key({ key: 's', ctrlKey: true }).defaultPrevented, true);
  assert.equal(h.key({ key: 'o', ctrlKey: true }).defaultPrevented, true);
  assert.deepEqual(h.savedFiles, []); assert.equal(opened, 0);
  h.release(); await operation;
  h.key({ key: 's', ctrlKey: true }); await tick();
  assert.equal(h.savedFiles[0].photos.length, 2);
});

test('file shortcuts resume only after the frame or capture batch dialog closes', async t => {
  const h = await appHarness(t, true);
  const input = new InputTarget('search');
  let opened = 0;
  h.current.projectInputRef.current = { click() { opened++; } };
  const dialogs = [
    (open: boolean) => h.current.setFrameBatchSource(open ? h.current.selectedId : undefined),
    (open: boolean) => h.current.setCaptureBatch(open ? { scope: 'roll', label: '롤', values: { camera: 'A' } } : undefined),
  ];
  for (const setOpen of dialogs) {
    ReactDOM.flushSync(() => setOpen(true));
    for (const key of ['o', 's']) {
      assert.ok(h.key({ key, ctrlKey: true }).defaultPrevented);
      assert.ok(keyOn(h, input, key, { ctrlKey: true }));
    }
    await tick();
    assert.equal(opened, 0);
    assert.equal(h.savedFiles.length, 0);
    ReactDOM.flushSync(() => setOpen(false));
    h.key({ key: 'o', ctrlKey: true });
    assert.equal(opened, 1);
    opened = 0;
  }
  h.release();
  h.key({ key: 's', ctrlKey: true });
  await tick();
  assert.equal(h.savedFiles.length, 1);
});

test('browser body shortcuts retain the browser default behavior', async t => {
  const h = await appHarness(t, false, false, false);
  assert.equal(h.keyListeners, 0);
  assert.equal(h.key({ key: 's', ctrlKey: true }).defaultPrevented, false);
  assert.equal(h.key({ key: 'o', ctrlKey: true }).defaultPrevented, false);
  assert.deepEqual(h.savedFiles, []);
});

class InputTarget {
  constructor(type, readOnly = false) { this.type = type; this.readOnly = readOnly; }
  matches(selector) {
    if (selector === 'textarea, input:not([type=range])') return this.type !== 'range';
    if (selector === 'input[type=range]') return this.type === 'range';
    if (selector === 'textarea:not([readonly])') return false;
    throw new Error('Unsupported simulated selector: ' + selector);
  }
}

function keyOn(h, target, key, modifiers = {}) {
  const event = {
    target, key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false,
    nativeEvent: {}, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...modifiers,
  };
  ReactDOM.flushSync(() => h.current.onKeyDownCapture(event));
  return event.defaultPrevented;
}

for (const field of ['position', 'size'] as const) test(`Ctrl+S writes the focused frame ${field} to the workspace PNG before blur`, async t => {
  const compiled = ts.transpileModule(readFileSync(new URL('../src/frame-ui/FramePercentInput.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const modules = { react: React, 'react-dom': ReactDOM, 'react/jsx-runtime': jsxRuntime, './useFrameTextInput.ts': frameInput };
  const component = { exports: {} as typeof import('../src/frame-ui/FramePercentInput') };
  vm.compileFunction(compiled, ['require', 'exports'])(id => modules[id], component.exports);
  const node = Object.assign(new InputTarget('number'), { dataset: {}, valueAsNumber: NaN, getAttribute: () => '가로 위치' });
  let change: (event: { target: { value: string } }) => void;
  function Field({ app }: { app: Probe }) {
    const input = component.exports.FramePercentInput(field === 'position' ? { label: '가로 위치', value: 25,
      onCommit: value => app.updateFrame({ frameDesign: { decorationPositions: { caption: { x: value / 100, y: .5 } } } }) } :
      { label: '작가명 크기', value: 100, min: 75, max: 175,
        onCommit: value => app.updateFrame({ frameDesign: { layoutRevision: 1, slotStyles: { author: { size: value } } } }) }).props;
    if (input.ref) input.ref.current = node;
    change = input.onChange;
    return null;
  }
  const writes: FrameSaveProbe['writes'] = [], cover = fixturePng();
  const h = await appHarness(t, true, false, true, false, { cover, writes, render: app => React.createElement(Field, { app }) });
  const item = photo();
  Object.assign(item, fixtureSize);
  Object.assign(item.original!, fixtureSize);
  item.edit.frameDesign = { decorationPositions: { caption: { x: .25, y: .5 } } };
  for (const src of [item.src, item.original!.src]) h.realSession.sources.set(src, { key: crypto.randomUUID(), blob: Promise.resolve(cover) });
  ReactDOM.flushSync(() => { h.current.setPhotos([item]); h.current.select(item.id); });
  (document as any).activeElement = node;
  ReactDOM.flushSync(() => change({ target: { value: '' } }));
  assert.ok(keyOn(h, node, 's', { ctrlKey: true }));
  assert.match(h.current.message!.text, /다시 저장/);
  assert.equal(writes.length, 0);
  node.valueAsNumber = field === 'position' ? 75 : 130;
  ReactDOM.flushSync(() => change({ target: { value: String(node.valueAsNumber) } }));
  assert.ok(keyOn(h, node, 's', { ctrlKey: true }));
  await t.waitFor(() => assert.equal(writes.length, 1));
  const restored = await readPortableWorkspace(writes[0].blob);
  const design = restored.document.snapshot.photos[0].edit.frameDesign;
  if (field === 'position') assert.deepEqual(design?.decorationPositions?.caption, { x: .75, y: .5 });
  else assert.deepEqual(design?.slotStyles, { author: { size: 130 } });
});

test('the same keyboard handle accepts a second arrow and a reversal while its preview is rendering', async t => {
  const code = ts.transpileModule(readFileSync(new URL('../src/frame-ui/FooterOverlay.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const modules = { react: React, 'react/jsx-runtime': jsxRuntime, './footerSnap.ts': footerSnap, './footerElementLabels.ts': footerLabels };
  const component = { exports: {} as { FooterOverlay: typeof FooterOverlay } };
  vm.compileFunction(code, ['require', 'exports'])(id => modules[id], component.exports);
  let handle: React.ReactElement<any> | undefined;
  function Overlay(props: Parameters<typeof FooterOverlay>[0]) {
    const tree = component.exports.FooterOverlay(props);
    handle = tree?.props.children.flat().find(child => child?.props?.['data-frame-element'] === 'caption');
    if (tree) tree.props.ref.current = { getBoundingClientRect: () => ({ width: 100, height: 100 }) };
    return null;
  }
  const h = await appHarness(t, true, false, true, false, { cover: fixturePng(), writes: [],
    render: app => {
      if (app.footerOverlay) return React.createElement(Overlay, app.footerOverlay.props);
      handle = undefined;
      return null;
    } });
  ReactDOM.flushSync(h.current.startFooterEditing);
  ReactDOM.flushSync(() => h.current.setFrameSample({ photo: h.current.photos[0], capture: { lines: [], footerLayout: {
    bounds: { x: 0, y: 0, width: 1, height: 1 }, elements: [{ id: 'caption', block: 'caption', text: '사진',
      box: { x: .32, y: .4, width: .2, height: .2 } }],
  } } }));
  for (const [key, expected] of [['ArrowRight', .5], ['ArrowRight', .6], ['ArrowLeft', .5]] as const) {
    assert.equal(handle?.key, 'caption');
    ReactDOM.flushSync(() => handle!.props.onKeyDown({ key, shiftKey: true, preventDefault() {}, stopPropagation() {} }));
    const saved = h.current.photos[0].edit.frameDesign?.decorationPositions?.caption;
    assert.ok(saved && Math.abs(saved.x - expected) < 1e-10);
  }
});

for (const scenario of ['focused ISO', 'end before blur', 'blur before end', 'stale IME key', 'IME cancellation', 'missing end', 'invalid ISO', 'photo change'] as const) {
  test('one Ctrl+S from a frame field: ' + scenario, async t => {
    const field = scenario.includes('ISO') ? 'iso' : 'camera';
    const node = Object.assign(new InputTarget('text'), {
      dataset: { frameDraft: '' }, value: '', getAttribute: () => field,
      ownerDocument: null as Document | null, blur() {},
    });
    let input!: ReturnType<typeof frameInput.useFrameTextInput>['input'];
    function Field({ app }: { app: Probe }) {
      const edit = app.photos.find(p => p.id === app.selectedId)!.edit;
      input = frameInput.useFrameTextInput(edit, 'metadata', metadataInputValue(field, edit.frameDesign?.metadataOverrides?.[field]), text => {
        const parsed = parseMetadataInput(field, text);
        assert.ok('value' in parsed);
        app.updateFrame({ frameDesign: { ...edit.frameDesign, metadataOverrides: { ...edit.frameDesign?.metadataOverrides, [field]: parsed.value } } });
      }, { maxLength: 100, commitOnBlur: field === 'iso', error: text => {
        const parsed = parseMetadataInput(field, text); return 'error' in parsed ? parsed.error : '';
      } }).input;
      // Supply the host input ref as ReactDOM would before layout effects run.
      input.ref.current = node as unknown as HTMLInputElement;
      node.dataset.frameDraft = input['data-frame-draft'];
      node.value = input.value;
      return null;
    }
    const writes: FrameSaveProbe['writes'] = [], cover = fixturePng();
    const h = await appHarness(t, true, false, true, false, { cover, writes, render: app =>
      app.photos.length ? React.createElement(Field, { app, key: app.selectedId }) : null });
    const original = brushFramePhoto();
    original.edit.frameDesign!.textPositionX = 0.5;
    original.edit.frameDesign!.metadataOverrides = { camera: '한글카메라' };
    const photos = [original, photo('second')];
    for (const item of photos) for (const src of [item.src, item.original!.src]) {
      h.realSession.sources.set(src, { key: crypto.randomUUID(), blob: Promise.resolve(cover) });
    }
    ReactDOM.flushSync(() => { h.current.setPhotos(photos); h.current.select(original.id); });
    const doc = document as any;
    node.ownerDocument = doc;
    doc.activeElement = node;
    doc.querySelector = (selector: string) => selector.includes('[data-frame-draft="' + node.dataset.frameDraft + '"]') ? node : null;
    const composing = field === 'camera';
    const next = composing ? '한글카메라끝' : scenario === 'invalid ISO' ? '6x' : '640';
    const change = (value: string, isComposing: boolean) => {
      node.value = value;
      input.onChange({ target: node, nativeEvent: { isComposing } } as any);
    };
    if (composing) ReactDOM.flushSync(() => input.onCompositionStart());
    ReactDOM.flushSync(() => change(next, composing));
    const end = (data: string) => input.onCompositionEnd({ currentTarget: node, data } as any);
    node.blur = () => {
      if (scenario === 'end before blur') end('끝');
      doc.activeElement = null;
      input.onBlur({ currentTarget: node } as any);
    };
    if (scenario === 'stale IME key') ReactDOM.flushSync(() => end('끝'));
    const processKey = scenario === 'stale IME key';
    assert.equal(keyOn(h, node, processKey ? 'Process' : 's', {
      ctrlKey: true, code: 'KeyS', nativeEvent: { isComposing: composing, keyCode: processKey ? 229 : 83 },
    }), true);
    if (scenario === 'blur before end' || scenario === 'IME cancellation' || scenario === 'photo change') {
      await tick();
      assert.equal(writes.length, 0);
      if (scenario === 'blur before end') {
        await h.close();
        await tick();
        assert.equal(h.destroyed, 0);
        assert.deepEqual(h.saved, []);
        assert.match(h.current.message!.text, /종료를 보류/);
      }
      if (scenario === 'photo change') {
        const oldInput = input;
        ReactDOM.flushSync(() => h.current.select('second'));
        oldInput.onCompositionEnd({ currentTarget: node, data: '끝' } as any);
      } else {
        if (scenario === 'IME cancellation') node.value = '한글카메라';
        ReactDOM.flushSync(() => end(scenario === 'IME cancellation' ? '' : '끝'));
      }
    }
    if (scenario === 'missing end') {
      await t.waitFor(() => assert.match(h.current.message?.text ?? '', /확인할 수 없습니다/), { timeout: 4000 });
      assert.equal(writes.length, 0);
      doc.activeElement = node;
      ReactDOM.flushSync(() => change('다시 입력', false));
      assert.equal(h.current.photos[0].edit.frameDesign?.metadataOverrides?.camera, '다시 입력');
      node.value = next;
      ReactDOM.flushSync(() => { end('끝'); change(next, false); });
      assert.equal(h.current.photos[0].edit.frameDesign?.metadataOverrides?.camera, '다시 입력');
      assert.equal(keyOn(h, node, 's', { ctrlKey: true }), true);
    }
    if (scenario === 'end before blur' || scenario === 'blur before end') ReactDOM.flushSync(() => change(next, false));
    await tick(); await tick();
    if (scenario === 'photo change' || scenario === 'IME cancellation' || scenario === 'invalid ISO') {
      assert.equal(h.current.projectBusy, false);
      assert.equal(writes.length, 0);
      assert.equal(h.current.photos[0].edit.frameDesign?.metadataOverrides?.camera, '한글카메라');
      assert.equal(h.current.photos[1].edit.frameDesign, undefined);
      if (scenario !== 'photo change') assert.match(h.current.message!.text, /다시 저장|취소/);
      return;
    }
    await t.waitFor(() => assert.match(h.current.message?.text ?? '', /선택 위치 저장 완료/), { timeout: 3000 });
    assert.equal(writes.length, 1);
    const [{ blob, filename, kind }] = writes;
    assert.equal(kind, 'workspace-png');
    assert.equal(filename, '작업-한글 브러시 원본.png');
    assert.equal(h.current.photos[0].history?.past.length, 1);
    const { document: restored } = await readPortableWorkspace(blob);
    const expected = scenario === 'missing end' ? '다시 입력' : composing ? '한글카메라끝' : 640;
    assert.equal(restored.snapshot.selectedId, original.id);
    assert.equal(restored.snapshot.version, 13);
    assert.equal(restored.snapshot.photos[0].edit.frameDesign?.metadataOverrides?.[field], expected);
    assert.equal(restored.snapshot.photos[1].edit.frameDesign, undefined);
    if (processKey || scenario === 'missing end') {
      const opening = h.current.workspaceAction('open', 'stored-work');
      await h.entered; h.release(); await opening;
      assert.equal(h.current.selectedId, 'second');
    }
  });
}

for (const [type, initial, changed] of [
  ['radio', { frame: 'split-signature' }, { frame: 'gallery' }],
  ['checkbox', { frame: 'split-signature', frameDesign: { swapSides: false } }, { frameDesign: { swapSides: true } }],
]) {
  test('shared App: ' + type + ' focus uses real history undo/redo after a frame edit', async t => {
    const h = await appHarness(t, true);
    ReactDOM.flushSync(() => h.current.updateFrame(initial));
    ReactDOM.flushSync(() => h.current.updateFrame(changed));
    const target = new InputTarget(type);
    const state = () => h.current.photos[0];
    const field = type === 'radio' ? 'frame' : 'frameDesign';
    assert.deepEqual(state().edit[field], changed[field]);
    assert.equal(keyOn(h, target, 'z', { ctrlKey: true }), true);
    assert.deepEqual(state().edit[field], initial[field]);
    assert.equal(state().history.future.length, 1);
    assert.equal(keyOn(h, target, 'Z', { ctrlKey: true, shiftKey: true }), true);
    assert.deepEqual(state().edit[field], changed[field]);
    assert.equal(state().history.future.length, 0);
  });
}

test('shared App: editable targets keep native undo; readonly and other controls use App history', async t => {
  const h = await appHarness(t, true);
  const textarea = { matches: query => query.includes('textarea') };
  const editableDescendant = { isContentEditable: true, matches: () => false };
  ReactDOM.flushSync(() => h.current.updateFrame({ frame: 'gallery' }));
  for (const target of [
    ...['text', 'search', 'url', 'tel', 'email', 'password', 'number'].map(type => new InputTarget(type)),
    textarea, editableDescendant,
  ]) {
    for (const shiftKey of [false, true]) {
      assert.equal(keyOn(h, target, 'z', { ctrlKey: true, shiftKey }), false);
      assert.equal(h.current.photos[0].edit.frame, 'gallery');
    }
  }
  for (const target of [new InputTarget('text', true), new InputTarget('color'), new InputTarget('file'), new InputTarget('range')]) {
    assert.equal(keyOn(h, target, 'z', { ctrlKey: true }), true);
    assert.equal(h.current.photos[0].edit.frame, 'white');
    assert.equal(keyOn(h, target, 'y', { ctrlKey: true }), true);
    assert.equal(h.current.photos[0].edit.frame, 'gallery');
  }
  const target = new InputTarget('range');
  assert.equal(keyOn(h, target, 'ArrowRight'), false);
  const group = h.current.gesture.current;
  assert.ok(group);
  assert.equal(keyOn(h, target, 'ArrowRight', { repeat: true }), false);
  assert.equal(h.current.gesture.current, group);
});

for (const guard of ['import', 'workspace-save', 'workspace-menu', 'export-menu']) {
  test('shared App: history shortcut stays inactive during ' + guard, async t => {
    const h = await appHarness(t, true);
    ReactDOM.flushSync(() => h.current.updateFrame({ frame: 'gallery' }));
    const target = new InputTarget('range');
    const verify = () => {
      assert.equal(keyOn(h, target, 'z', { ctrlKey: true }), false);
      assert.equal(h.current.photos[0].edit.frame, 'gallery');
    };
    if (guard === 'import' || guard === 'workspace-save') {
      const operation = guard === 'import' ? start(h, 'import') : start(h, 'workspace-copy');
      try { await h.entered; verify(); }
      finally { h.release(); await operation; }
    } else {
      if (guard === 'workspace-menu') await ReactDOM.flushSync(() => h.current.showWorkspaces());
      else ReactDOM.flushSync(() => h.current.openExportMenu());
      verify();
    }
  });
}


test('App waits for native drain before destroy and preserves photos after failure', async t => {
  const h = await appHarness(t, true), before = structuredClone(h.current.photos);
  const pending = deferred(); h.blockDrain(pending.promise);
  h.failDrain(new Error('native cleanup failed'));
  const closing = h.close(); await tick(); await tick();
  assert.equal(h.destroyed, 0);
  assert.equal(h.current.previewPaused, true);
  pending.resolve(); await closing; await tick();
  assert.equal(h.destroyed, 0);
  assert.deepEqual(h.current.photos, before);
  assert.match(h.current.message!.text, /native cleanup failed/);
  assert.equal(h.current.previewPaused, false);
  h.failDrain(); await h.close(); await tick();
  assert.equal(h.destroyed, 1);
});

test('range callback cannot edit a replacement photo with the same ID', async t => {
  const h = await appHarness(t, true);
  ReactDOM.flushSync(() => { h.current.setPhotos([brushPhoto('same')]); h.current.select('same'); });
  const previous = h.current.photos[0]; if (previous.engine !== 'lightcraft') throw new Error('fixture');
  const apply = h.current.updateNative;
  const next = nativeSettings.setNativeMaskRange(previous.edit.native, 1, { kind: 'luminance', min: .2, max: .8, feather: .1 });
  const replacement = { ...previous, name: 'replacement', edit: { ...previous.edit, native: nativeSettings.setNativeControl(previous.edit.native, 'light.exposure', .5) } };
  ReactDOM.flushSync(() => h.current.setPhotos([replacement]));
  const current = h.current.photos;
  assert.equal(apply({ native: next }), false);
  assert.equal(h.current.photos, current); assert.equal(h.current.photos[0], replacement);
  assert.equal(h.current.photos[0].history, undefined);
});

test('촬영 정보 블록 편집은 작업 봉투가 넘치면 사진과 기존 기록을 함께 보존한다', async t => {
  const h = await appHarness(t, true);
  const make = (n: number) => Array.from({ length: 7 }, (_, i) => brushPhoto('b-' + i,
    Math.floor(n / 7) + Number(i < n % 7)));
  let lo = 6000, hi = 7000;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    try { h.session.preflightEdits(make(mid), 'b-0'); lo = mid; } catch { hi = mid; }
  }
  const before = make(lo);
  h.session.preflightEdits(before, 'b-0');
  ReactDOM.flushSync(() => { h.current.setPhotos(before); h.current.select('b-0'); });
  const patch = { frameDesign: { layoutRevision: 1, captureBlock: true, captureBlockHeights: { gallery: 90 } } } as const;
  h.current.updateFrame(patch);
  await tick();
  assert.equal(h.current.photos, before);
  assert.match(h.current.message!.text, /저장 한도.*줄인 뒤.*기존 편집은 유지/);
  ReactDOM.flushSync(() => h.current.setPhotos(before.slice(0, 1)));
  h.current.updateFrame(patch);
  assert.deepEqual(h.current.photos[0].edit.frameDesign, patch.frameDesign);
  assert.equal(h.current.photos[0].history!.past.length, 1);
});

for (const moved of [false, true]) test('뺀 사진 복원 시 일괄 기록을 ' + (moved ? '분리한다' : '다시 연결한다'), async t => {
  const h = await appHarness(t, true);
  prepareFrameBatch(h);
  ReactDOM.flushSync(() => h.current.confirmFrameBatch(['restored', 'second']));
  h.current.removePhoto('second');
  const removed = h.current.message!.removal!;
  if (moved) ReactDOM.flushSync(() => h.current.travel('undo'));
  h.current.undoPhotoRemoval(removed);
  assert.deepEqual(h.current.photos.map(p => p.id), ['source', 'restored', 'same', 'second']);
  if (moved) ReactDOM.flushSync(() => h.current.select('second'));
  ReactDOM.flushSync(() => h.current.travel('undo'));
  assert.deepEqual(h.current.photos.map(p => p.edit.frameWidth), [10, 6, 10, 6]);
  ReactDOM.flushSync(() => h.current.travel('redo'));
  assert.deepEqual(h.current.photos.map(p => p.edit.frameWidth), [10, moved ? 6 : 10, 10, 10]);
});

test('일괄 편집 기록의 단절을 실행 취소 버튼과 단축키에서 같은 이유로 알린다', async t => {
  const h = await appHarness(t, true);
  prepareFrameBatch(h);
  ReactDOM.flushSync(() => h.current.confirmFrameBatch(['restored', 'second']));
  const undo = () => h.current.actions.props.children.find(item => item?.props?.['aria-label'] === '실행 취소')!.props;
  assert.equal(undo().disabled, false);
  ReactDOM.flushSync(() => h.current.setPhotos(h.current.photos.filter(item => item.id !== 'second')));
  assert.equal(undo().disabled, true);
  assert.match(undo().title, /사라졌습니다/);
  ReactDOM.flushSync(() => h.current.travel('undo'));
  assert.ok(h.current.message!.text.startsWith(undo().title));
});

for (const accept of [true, false]) test('크기가 같은 다른 파일의 재연결 확인 ' + (accept ? '수락' : '취소'), async t => {
  const h = await appHarness(t, true);
  const before = h.current.photos[0];
  let question = '';
  window.confirm = text => { question = text ?? ''; return accept; };
  h.current.relinkTarget.current = before.id;
  h.release();
  await h.current.relinkFile({ target: { files: [new File(['other'], 'other.jpg')], value: 'selected' } });
  await tick();
  assert.match(question, /내용이 다릅니다.*old.jpg.*other.jpg/s);
  if (accept) {
    assert.equal(h.current.photos[0].name, 'other.jpg');
    assert.deepEqual(h.current.photos[0].edit, before.edit);
  } else {
    assert.equal(h.current.photos[0], before);
    assert.equal(h.revoked.length, 0);
  }
});

test('원본을 확인할 수 없으면 명시적 동의 없이 교체하지 않는다', async t => {
  const h = await appHarness(t, false);
  const before = h.current.photos[0];
  let question = '';
  window.confirm = text => { question = text ?? ''; return false; };
  t.mock.method(h.realSession, 'sourceBlob', async () => { throw new Error('unavailable'); });
  h.release();
  await start(h, 'relink');
  assert.match(question, /확인할 수 없/);
  assert.equal(h.current.photos[0], before);
});

test('가져오는 동안 저장 상태와 작업 메뉴, 출력은 함께 대기하고 완료 후 다시 열린다', async t => {
  const h = await appHarness(t, true);
  const operation = start(h, 'import');
  await h.entered;
  await tick();
  try {
    assert.equal(h.current.fileActionsDisabled, true);
    await h.current.showWorkspaces();
    ReactDOM.flushSync(() => h.current.openExportMenu());
    assert.equal(h.current.workspaceMenu, false);
    assert.ok(!h.current.exportDialog);
  } finally { h.release(); await operation; }
  await tick();
  assert.equal(h.current.fileActionsDisabled, false);
  await ReactDOM.flushSync(() => h.current.showWorkspaces());
  assert.equal(h.current.workspaceMenu, true);
});

test('목록 재조회는 지연된 이전 응답을 무시하고 오류 후 빈 목록으로 복구한다', async t => {
  const h = await appHarness(t, true);
  const old = deferred();
  h.storage.listWorkspaces = async () => { await old.promise; return [{id: 'old'}]; };
  const pending = ReactDOM.flushSync(() => h.current.showWorkspaces());
  assert.equal(h.current.listState, 'loading');
  ReactDOM.flushSync(() => h.current.closeWorkspaces());
  h.storage.listWorkspaces = async () => { throw new Error('읽기 실패'); };
  await ReactDOM.flushSync(() => h.current.showWorkspaces()); await tick();
  assert.equal(h.current.listState, 'failed');
  assert.equal(h.current.listNotice, '읽기 실패');
  h.storage.listWorkspaces = async () => [];
  await h.current.loadWorkspaces(); await tick();
  old.resolve(); await pending; await tick();
  assert.equal(h.current.listState, 'ready');
  assert.deepEqual(h.current.savedWorks, []);
  assert.equal(h.current.listNotice, '');
});
