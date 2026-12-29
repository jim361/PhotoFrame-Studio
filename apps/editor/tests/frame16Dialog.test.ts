import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import * as queue from '../src/exportQueue.ts';
import * as frameOutput from '../src/frame-ui/output.ts';
import { createFrameOutputAppearance } from '../src/frame-ui/frameOutputAppearance.ts';
import { frameGeometry, initialEdit } from '../src/editor.ts';
import type { ExportSettings } from '../src/exportQueue';
import type { FrameOutput } from '../src/frame-ui/output';
import type { FrameOutputAppearance } from '../src/frame-ui/frameOutputAppearance.ts';

const compiled = ts.transpileModule(readFileSync(new URL('../src/ExportDialog.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function mount(initialPhotoIds?: readonly string[], failFirstSave = false, appearance?: FrameOutputAppearance) {
  const precise = { id: 'precise', engine: 'lightcraft', name: 'original.jpg',
    metadata: { status: 'present', camera: '원본 카메라' }, edit: { frame: 'white', caption: '편집 문구' } as { frame: string; caption: string; frameOutput?: FrameOutput } };
  const photos = [precise, { id: 'canvas', engine: 'canvas', name: 'old.png', edit: {} }];
  const slots: any[] = [], commits: { name: string; kind: string }[] = [];
  const renders: { photo: typeof precise; settings: ExportSettings; signal: AbortSignal }[] = [];
  const folders: string[] = [], releases: number[] = [], effects: (() => () => void)[] = [];
  const preview = () => null;
  const appearanceWrites: string[] = [];
  const frameOutputAppearance = createFrameOutputAppearance(() => ({
    getItem: () => JSON.stringify(appearance ?? null),
    setItem: (_key, value) => { appearanceWrites.push(value); },
  }));
  let cursor = 0, tree: any, checking = false, pause: Promise<void> | undefined, done: () => void;
  const deps: Record<string, unknown> = {
    react: {
      useState(value: any) {
        const slot = slots[cursor++] ??= { value };
        return [slot.value, (next: any) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
      },
      useRef(current: any) { return slots[cursor++] ??= { current }; },
      useEffect(effect: () => () => void) { effects.push(effect); },
      useMemo<T>(create: () => T) { return create(); },
    },
    'react/jsx-runtime': jsx, 'lucide-react': { X: () => null }, './export-dialog.css': {}, './ExportPresetControls': { default: () => null },
    './exportQueue': queue,
    './frame-ui/ExportFramePreviews': { default: preview }, './frame-ui/output': frameOutput,
    './frame-ui/frameOutputAppearance.ts': { frameOutputAppearance },
    './frameExportPreflight': { useExportPreflight: (chosen: typeof photos, format: ExportSettings['format'], _edge: number, enabled: boolean) => ({
      dimensions: new Map(),
      pending: enabled && checking, issues: new Map(enabled && (queue.isFrame16Export(format) || !queue.isFrameExport(format))
        ? chosen.filter(photo => photo.engine === 'canvas').map(photo => [photo.id,
          { reason: '16비트 프레임 출력은 정밀 사진에서 사용할 수 있습니다.', example: '예: 프레임 포함 8비트 PNG를 선택하세요.' }]) : []),
    }) },
    './renderExport': { renderExport: async (photo: typeof precise, settings: ExportSettings, signal: AbortSignal) => {
      renders.push({ photo, settings, signal });
      await pause;
      return { blob: new Blob(['output']), width: 2, height: 1,
        kind: settings.format === 'frame-tiff16' ? 'tiff' : settings.format === 'frame-jpeg' ? 'jpeg' : 'png' };
    } },
    './desktopIO': {
      beginOutputBatch: async () => {
        const name = `output-${folders.length + 1}`;
        folders.push(name);
        return { id: name, name };
      },
      endOutputBatch: async () => {},
      saveBatchOutput: async (_batch: unknown, _blob: Blob, name: string, kind: string) => {
        if (failFirstSave && folders.length === 1) throw new Error('파일 쓰기에 실패했습니다.');
        commits.push({ name, kind }); return { name };
      },
    },
  };
  const api: any = {};
  vm.compileFunction(compiled, ['require', 'exports'])((id: string) => { assert.ok(id in deps, id); return deps[id]; }, api);
  function draw() {
    cursor = 0; tree = api.default({
      photos, selectedId: 'canvas', initialPhotoIds, desktop: true,
      close() {}, download() {}, canStart: () => true, pin: () => () => { releases.push(1); },
      busy: (value: boolean) => { if (!value) done(); },
    });
  }
  const nodes = (node: any): any[] => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : typeof node === 'string' ? node : '';
  const find = (type: string, predicate: (props: any) => boolean = () => true) => nodes(tree).find(node => node.type === type && predicate(node.props))?.props;
  const primary = () => find('button', props => props.className === 'primary-button');
  const metadata = () => find('input', props => props.type === 'checkbox' && props.name !== 'export-photos');
  const select = (value: string, id?: string) => {
    find('select', props => id === undefined || props.id === id).onChange({ target: { value } });
    draw();
  };
  const start = async (wait?: Promise<void>) => {
    pause = wait;
    await new Promise<void>(resolve => { done = resolve; primary().onClick(); });
    draw();
  };
  draw();
  tree.props.ref.current = { showModal() {}, close() {} };
  effects[0](); draw();
  const checkboxes = () => nodes(tree).filter(node => node.type === 'input' && node.props.name === 'export-photos').map(node => node.props);
  const previewPhotos = () => nodes(tree).find(node => node.type === preview)?.props.photos;
  const uncheckCanvas = () => { checkboxes()[1].onChange({ target: { checked: false } }); draw(); };
  return { photos, precise, renders, commits, folders, releases, appearanceWrites, draw, find, primary, metadata, select, start,
    checkboxes, previewPhotos, uncheckCanvas, setChecking(value: boolean) { checking = value; draw(); }, text: () => text(tree) };
}

test('photo JPEG help follows the look of each selected photo and the output format', () => {
  const ui = mount(['precise']);
  ui.select('jpeg');
  assert.match(ui.text(), /12288px, 사진 6,400만 화소/);
  assert.match(ui.text(), /공간 보정은 1,200만 화소/);
  const sampling = /JPEG 품질과 인코더에 따라/;
  for (const key of ['filmLook', 'cubeLook']) {
    const look = { strength: 0 };
    Object.assign(ui.precise.edit, { [key]: look });
    ui.draw();
    assert.match(ui.text(), /4:4:4/);
    assert.doesNotMatch(ui.text(), sampling);
    look.strength = 1;
    ui.draw();
    assert.match(ui.text(), sampling);
    assert.doesNotMatch(ui.text(), /4:4:4/);
    look.strength = 0;
  }
  ui.photos.push({ ...ui.precise, id: 'gold', edit: { filmLook: { strength: 100 } } });
  ui.find('button', props => props.children === '전체 선택').onClick();
  ui.draw();
  assert.match(ui.text(), /강도가 0인 사진은 4:4:4/);
  assert.match(ui.text(), sampling);
  for (const format of ['png16', 'tiff16']) {
    ui.select(format);
    assert.match(ui.text(), /12288px, 사진 6,400만 화소/);
    assert.doesNotMatch(ui.text(), /4:4:4/);
  }
});

test('dialog keeps the default format and offers two opt-in precision-only 16-bit frames', async () => {
  const ui = mount();
  assert.equal(ui.find('select').value, 'frame-png');
  assert.equal(ui.metadata(), undefined);
  for (const [format, compression] of [['frame-png16', /PNG.*무손실 압축/], ['frame-tiff16', /TIFF.*무압축/]] as const) {
    assert.match(ui.find('option', props => props.value === format)?.children ?? '', /시범/);
    ui.select(format);
    assert.equal(ui.metadata()?.checked, false);
    assert.match(ui.text(), /원본 촬영 정보 포함/);
    assert.match(ui.text(), /사진 16비트.*글자·로고 8비트 알파.*sRGB/);
    assert.match(ui.text(), /16384px.*프레임 포함 12,800만/);
    assert.match(ui.text(), compression);
    assert.equal(ui.checkboxes()[1].checked, true);
    assert.equal(ui.primary().disabled, true);
  }
  ui.select('png16');
  assert.equal(ui.metadata(), undefined);
  ui.select('frame-tiff16');
  ui.find('button', props => props.children === '전체 선택').onClick(); ui.draw();
  assert.deepEqual(ui.checkboxes().map(box => box.checked), [true, true]);
  assert.equal(ui.primary().disabled, true);
  assert.match(ui.text(), /old\.png.*프레임 포함 8비트 PNG/);
  ui.primary().onClick();
  assert.deepEqual(ui.folders, []);
  ui.uncheckCanvas();
  await ui.start();
  assert.deepEqual(ui.renders.map(render => render.settings), [{ format: 'frame-tiff16', quality: 95, maxEdge: 2048 }]);
  assert.equal(ui.renders[0].photo.metadata.camera, '원본 카메라');
  assert.deepEqual(ui.commits, [{ name: '01-original-웜 화이트-16bit.tif', kind: 'tiff' }]);
});

test('outer ratio uses remembered appearance only for photos without a saved output rule', async () => {
  for (const appearance of [undefined, { color: '#345678', borderColor: '#abcdef' }]) {
    const ui = mount(['precise', 'canvas'], false, appearance);
    const square = { mode: 'ratio', width: 1, height: 1 } as const;
    ui.precise.edit.frameOutput = square;
    ui.draw();
    const outputSettings = () => ui.previewPhotos().map(photo => photo.edit.frameOutput);
    assert.deepEqual(outputSettings(), [square, undefined]);
    ui.select('9:16', 'export-outer-ratio');
    ui.select('jpeg');
    assert.equal(ui.find('select', props => props.id === 'export-outer-ratio'), undefined);
    ui.select('frame-png');
    ui.find('button', props => props.children === '프레임 미리보기').onClick(); ui.draw();
    const matte = { mode: 'matte', width: 9, height: 16 };
    const expected = [{ ...matte, inner: square }, { ...matte, ...(appearance ?? { color: '#000000' }) }];
    assert.deepEqual(outputSettings(), expected);
    assert.ok(expected.every(output => frameOutput.validFrameOutput(output)));
    await ui.start();
    assert.deepEqual(ui.renders.map(({ photo }) => photo.edit.frameOutput), expected);
    assert.equal(ui.precise.edit.frameOutput, square);
    assert.equal(Object.hasOwn(ui.photos[1].edit, 'frameOutput'), false);
    assert.deepEqual(ui.appearanceWrites, []);
  }
});

test('one-off output ratios keep saved appearance and the explicit print size without changing the photo', () => {
  const ui = mount(['precise'], false, { color: '#112233', borderColor: '#abcdef' });
  const savedRatio = { mode: 'ratio', width: 4, height: 5, color: '#e8e8e8' } as const;
  ui.precise.edit.frameOutput = savedRatio;
  ui.select('3:4', 'export-outer-ratio');
  const output = { mode: 'matte', width: 3, height: 4, color: savedRatio.color } as const;
  assert.deepEqual(ui.previewPhotos()[0].edit.frameOutput, output);
  assert.equal(ui.precise.edit.frameOutput, savedRatio);

  const print = { mode: 'print', widthMm: 28.8, heightMm: 16, dpi: 254 } as const;
  const styledPrint = { ...print, color: '#e8e8e8', borderColor: '#354060' };
  ui.precise.edit.frameOutput = styledPrint;
  ui.draw();
  const padded = ui.previewPhotos()[0].edit.frameOutput;
  assert.deepEqual(padded, { ...output, borderColor: '#354060', inner: print });
  assert.equal(frameOutput.validFrameOutput(padded), true);
  const layout = frameGeometry(120, 80, { ...initialEdit, frame: 'none', frameOutput: padded }, Infinity);
  assert.deepEqual([layout.width, layout.height], [288, 384]);
  assert.deepEqual([layout.card?.rect.width, layout.card?.rect.height], [288, 160]);
  assert.deepEqual([layout.imageWidth, layout.imageHeight], [120, 80]);
  assert.equal(layout.card?.borderColor, '#354060');
  ui.select('', 'export-outer-ratio');
  assert.equal(ui.previewPhotos()[0].edit.frameOutput, styledPrint);
  assert.equal(ui.precise.edit.frameOutput, styledPrint);
});

test('an extra matte wraps a saved magazine cover with its existing placement basis and border', async () => {
  const ui = mount(['precise']);
  ui.precise.edit.frame = 'magazine';
  const stored = { mode: 'ratio', width: 1, height: 1, color: '#102030', borderColor: '#304050' } as const;
  for (const saved of [stored, { ...stored, coverAnchor: 'photo' as const }]) {
    ui.precise.edit.frameOutput = saved;
    ui.select('4:5', 'export-outer-ratio');
    const { frameOutput } = ui.previewPhotos()[0].edit;
    assert.equal(frameOutput.inner, saved);
    assert.equal(frameOutput.coverAnchor, 'coverAnchor' in saved ? 'photo' : undefined);
    const layout = frameGeometry(60, 100, { ...initialEdit, frame: 'magazine', frameOutput }, Infinity);
    assert.deepEqual(layout.innerFrame, { x: 0, y: 12.5, width: 100, height: 100 });
    assert.deepEqual(layout.card?.rect, { x: 20, y: 12.5, width: 60, height: 100 });
    assert.equal(layout.card?.borderColor, stored.borderColor);
    assert.equal(ui.precise.edit.frameOutput, saved);
  }
  const previewOutput = ui.previewPhotos()[0].edit.frameOutput;
  await ui.start();
  assert.deepEqual(ui.renders[0].photo.edit.frameOutput, previewOutput);
});

test('cancelled 16-bit frame retries the original size, metadata policy and photo snapshot without committing the cancelled output', async () => {
  const ui = mount();
  ui.select('frame-png16'); ui.select('original', 'export-long-edge');
  ui.metadata()?.onChange({ target: { checked: true } }); ui.draw();
  assert.equal(ui.metadata()?.checked, true);
  ui.find('button', props => props.children === '전체 선택').onClick(); ui.draw();
  ui.uncheckCanvas();
  let finish!: () => void;
  const first = ui.start(new Promise<void>(resolve => { finish = resolve; }));
  await Promise.resolve();
  ui.draw();
  ui.find('button', props => props.children === '출력 취소').onClick();
  assert.equal(ui.renders[0].signal.aborted, true);
  finish(); await first;
  assert.equal(ui.find('li')['data-status'], 'cancelled');
  assert.deepEqual(ui.commits, []);
  assert.equal(ui.find('fieldset').disabled, true);
  ui.precise.edit.caption = '바뀐 문구';
  ui.precise.metadata.camera = '바뀐 카메라';
  await ui.start();
  assert.equal(ui.find('li')['data-status'], 'saved');
  assert.deepEqual(ui.commits, [{ name: '01-original-웜 화이트-16bit.png', kind: 'png' }]);
  assert.deepEqual(ui.renders.map(render => render.settings), Array.from({ length: 2 }, () => ({
    format: 'frame-png16', quality: 95, metadataPolicy: 'original-capture',
  })));
  assert.equal(ui.renders[1].settings, ui.renders[0].settings);
  assert.deepEqual(ui.renders.map(({ photo }) => [photo.edit.caption, photo.metadata.camera]),
    [['편집 문구', '원본 카메라'], ['편집 문구', '원본 카메라']]);
});

test('explicit initial IDs open the gallery and zero saved files allows new output settings and a new folder', async () => {
  const ui = mount(['precise'], true);
  assert.deepEqual(ui.checkboxes().map(box => box.checked), [true, false]);
  assert.deepEqual(ui.previewPhotos()?.map((photo: { id: string }) => photo.id), ['precise']);
  ui.setChecking(true);
  assert.equal(ui.primary().disabled, true);
  assert.match(ui.text(), /사진별 출력 조건 확인 중/);
  assert.doesNotMatch(ui.text(), /출력 긴 변은 1~16384px의 정수로 입력/);
  assert.equal(ui.previewPhotos(), undefined);
  ui.primary().onClick();
  assert.deepEqual(ui.folders, []);
  ui.setChecking(false);
  await ui.start();
  assert.equal(ui.find('li')['data-status'], 'failed');
  assert.deepEqual(ui.commits, []);
  assert.deepEqual(ui.folders, ['output-1']);
  assert.equal(ui.find('fieldset').disabled, true);
  ui.find('button', props => props.children === '출력 설정 변경').onClick(); ui.draw();
  assert.deepEqual(ui.releases, [1]);
  assert.equal(ui.find('fieldset').disabled, false);
  ui.select('frame-jpeg'); ui.select('4096', 'export-long-edge');
  await ui.start();
  assert.deepEqual(ui.folders, ['output-1', 'output-2']);
  assert.deepEqual(ui.commits, [{ name: '01-original-웜 화이트.jpg', kind: 'jpeg' }]);
  assert.deepEqual(ui.renders[1].settings, { format: 'frame-jpeg', maxEdge: 4096, quality: 95 });
});

test('첫 사진 처리 중 취소하면 저장 없이 설정을 변경하고 새 폴더에서 출력한다', async () => {
  const ui = mount(['precise']);
  ui.select('frame-png16');
  let finish!: () => void;
  const first = ui.start(new Promise<void>(resolve => { finish = resolve; }));
  await Promise.resolve();
  ui.draw();
  ui.find('button', props => props.children === '출력 취소').onClick();
  finish(); await first;
  assert.equal(ui.find('li')['data-status'], 'cancelled');
  ui.find('button', props => props.children === '출력 설정 변경').onClick(); ui.draw();
  assert.deepEqual(ui.commits, []);
  assert.equal(ui.find('fieldset').disabled, false);
  ui.select('frame-jpeg'); await ui.start();
  assert.equal(ui.commits.length, 1);
  assert.equal(ui.commits[0].kind, 'jpeg');
  assert.deepEqual(ui.folders, ['output-1', 'output-2']);
});
