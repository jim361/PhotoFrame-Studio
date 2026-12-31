import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import * as queue from '../src/exportQueue.ts';
import * as frameOutput from '../src/frame-ui/output.ts';
import * as latestTask from '../src/latestTask.ts';
import type { ExportSettings } from '../src/exportQueue';

const compiled = ts.transpileModule(readFileSync(new URL('../src/ExportDialog.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const FramePreviews = () => null;
const noPreflightIssues = { useExportPreflight: () => ({ pending: false, issues: new Map(), dimensions: new Map() }) };
const appearanceModule = { frameOutputAppearance: { read: () => ({ color: '#000000' }) } };

test('dialog keeps default PNG, distinguishes JPEG quality, and retries partial failure before showing all saved', async () => {
  // Execute actual component handlers and queue; adapt hook scheduling/dialog effects, rendering and file I/O.
  const slots: any[] = [], rendered: string[] = [], saved: string[] = [], batches: number[] = [];
  let retry: any;
  let cursor = 0, tree: any, fail = true, canStart = true, done = () => {}, ended = 0;
  const deps: Record<string, unknown> = {
    react: {
      useState(value: any) {
        const slot = slots[cursor++] ??= { value };
        return [slot.value, (next: any) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
      },
      useRef(current: any) { return slots[cursor++] ??= { current }; },
      useEffect() {},
      useMemo<T>(create: () => T) { return create(); },
    },
    'react/jsx-runtime': jsx, 'lucide-react': { X: () => null }, './export-dialog.css': {}, './ExportPresetControls': { default: () => null },
    './exportQueue': queue,
    './frame-ui/ExportFramePreviews': { default: FramePreviews }, './frame-ui/output': frameOutput,
    './frame-ui/frameOutputAppearance.ts': appearanceModule,
    './frameExportPreflight': noPreflightIssues,
    './renderExport': { renderExport: async (photo: { id: string }, settings: ExportSettings) => {
      rendered.push(photo.id); assert.deepEqual(settings, { format: 'frame-jpeg', quality: 100, maxEdge: 2048 });
      if (fail && photo.id === 'canvas') throw new Error('인코딩 실패');
      return { blob: new Blob(['mock encoded output']), width: 2, height: 1, kind: 'jpeg' };
    } },
    './desktopIO': {
      beginOutputBatch: async (count: number) => {
        batches.push(count);
        return batches.length === 1 ? null : { id: 'batch', name: 'output' };
      },
      endOutputBatch: async () => { ended++; },
      saveBatchOutput: async (_batch: unknown, _blob: Blob, filename: string, kind: string) => {
        assert.equal(kind, 'jpeg'); saved.push(filename); return { name: filename.replace(/\.jpg$/, ' (2).jpg') };
      },
    },
  };
  const api: any = {};
  vm.compileFunction(compiled, ['require','exports'])((id: string) => { assert.ok(id in deps, id); return deps[id]; }, api);
  function draw() {
    cursor = 0; tree = api.default({
      photos: ['lightcraft','canvas'].map(engine => ({ id: engine, src: engine, engine, name: engine + '.png', edit: { frame: 'white' } })),
      listImage: (src: string) => 'thumb:' + src,
      retry, rememberRetry: (data: unknown) => { retry = data; },
      selectedId: 'lightcraft', desktop: true, close() {}, download() {}, canStart: () => canStart, pin: () => () => {},
      proof: { image: 'data:image/jpeg;base64,AAAA', lines: ['Nikon F5', '500T'] },
      busy: (value: boolean) => { if (!value) done(); },
    });
  }
  const nodes = (node: any): any[] => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : typeof node === 'string' ? node : '';
  const find = (type: string, predicate: (props: any) => boolean = () => true) => {
    const node = nodes(tree).find(node => node.type === type && predicate(node.props)); assert.ok(node, type); return node.props;
  };
  const primary = () => find('button', props => props.className === 'primary-button');
  const status = () => find('p', props => props.role === 'status').children;
  const select = (value: string) => { find('select').onChange({ target: { value } }); draw(); };
  async function start() {
    await new Promise<void>(resolve => { done = resolve; primary().onClick(); }); draw();
  }
  draw(); assert.equal(find('select').value, 'frame-png');
  const count = () => find('span', props => props.className === 'export-total').children[0];
  assert.equal(count(), 1);
  assert.equal(text(find('strong', props => props.className === 'export-photo-name').children), 'lightcraft.png');
  assert.equal(nodes(tree).some(node => node.props.className === 'export-selection-preview'), false);
  const thumbs = nodes(find('div', props => props.className === 'export-photo-list').children)
    .filter(node => node.type === 'img').map(node => node.props);
  assert.deepEqual(thumbs.map(t => t.src), ['thumb:lightcraft', 'thumb:canvas']);
  assert.ok(thumbs.every(t => t.alt === '' && t.loading === 'lazy' && t.decoding === 'async'));
  const previewButton = () => find('button', props => props.children === '프레임 미리보기');
  const previewNode = () => nodes(tree).find(node => node.type === FramePreviews);
  assert.equal(previewButton()['aria-expanded'], false);
  assert.match(text(tree), /Nikon F5 · 500T/);
  assert.equal(previewNode(), undefined);
  previewButton().onClick(); draw();
  const firstPreview = previewNode().props;
  assert.doesNotMatch(text(tree), /Nikon F5/);
  assert.deepEqual(firstPreview.photos.map((photo: { id: string }) => photo.id), ['lightcraft']);
  assert.equal(firstPreview.maxEdge, 2048);
  assert.equal(previewButton()['aria-expanded'], true);
  previewButton().onClick(); draw();
  assert.equal(firstPreview.signal.aborted, true);
  assert.equal(previewNode(), undefined);
  const staleStart = primary().onClick;
  canStart = false; draw();
  assert.equal(primary().disabled, true);
  staleStart();
  assert.deepEqual(batches, []);
  canStart = true; draw();
  const setSize = (value: string) => {
    find('select', props => props.id === 'export-long-edge').onChange({ target: { value } }); draw();
  };
  setSize('custom');
  const custom = find('input', props => props.type === 'number');
  assert.deepEqual([custom.value, custom.min, custom.max], ['3000', 1, 16384]);
  custom.onChange({ target: { value: '16385' } }); draw();
  assert.equal(primary().disabled, true);
  primary().onClick();
  assert.match(text(tree), /출력 긴 변은 1~16384px의 정수로 입력/);
  assert.deepEqual(batches, []);
  assert.equal(find('fieldset').disabled, false);
  setSize('2048');
  await start();
  assert.match(text(tree), /폴더 선택을 취소했습니다/);
  assert.deepEqual(batches, [1]);
  assert.deepEqual(rendered, []);
  assert.equal(ended, 0);
  assert.equal(find('fieldset').disabled, false);
  assert.equal(primary().children, '1장 · 폴더에 저장');
  select('jpeg'); assert.match(text(tree), /4:4:4/);
  assert.doesNotMatch(text(tree), /Nikon F5/);
  assert.equal(nodes(tree).filter(node => node.type === 'input' && node.props.name === 'export-photos')[1].props.checked, false);
  select('frame-jpeg');
  assert.doesNotMatch(text(tree), /4:4:4/); assert.match(text(tree), /품질 100을 선택/);
  const quality = find('input', props => props.type === 'range');
  assert.deepEqual([quality.value, quality.min, quality.max], [95,1,100]);
  assert.equal(find('output').htmlFor, quality.id);
  quality.onChange({ target: { value: '100' } }); draw();
  find('button', props => props.children === '전체 선택').onClick(); draw();
  assert.equal(count(), 2);
  assert.doesNotMatch(text(tree), /Nikon F5/);
  const selection = find('figure', props => props.className === 'export-selection-preview');
  assert.match(text(selection.children), /프레임 적용 전/);
  assert.deepEqual(nodes(selection.children).filter(node => node.type === 'img').map(node => node.props.src),
    ['thumb:lightcraft', 'thumb:canvas']);
  previewButton().onClick(); draw();
  assert.equal(nodes(tree).some(node => node.props.className === 'export-selection-preview'), false);
  let batchPreview = previewNode().props;
  assert.deepEqual(batchPreview.photos.map((photo: { id: string }) => photo.id), ['lightcraft', 'canvas']);
  let previewSettled!: () => void;
  batchPreview.pendingRender.current = new Promise<void>(resolve => { previewSettled = resolve; });
  const cancelledSave = start(); draw();
  assert.equal(batchPreview.signal.aborted, true);
  find('button', props => props.children === '출력 취소').onClick();
  batchPreview.pendingRender.current = null;
  previewSettled(); await cancelledSave;
  assert.match(status(), /출력을 취소했습니다/);
  assert.deepEqual(batches, [1]);

  previewButton().onClick(); draw();
  batchPreview = previewNode().props;
  batchPreview.pendingRender.current = new Promise<void>(resolve => { previewSettled = resolve; });
  const batchSave = start();
  assert.equal(batchPreview.signal.aborted, true);
  assert.deepEqual(batches, [1]);
  batchPreview.pendingRender.current = null;
  previewSettled(); await batchSave;
  assert.equal(previewNode(), undefined);
  assert.deepEqual(nodes(tree).filter(node => node.type === 'li').map(node => node.props['data-status']), ['saved','failed']);
  assert.match(status(), /^출력 실패 · 1\/2장 저장 · 1장 실패/);
  assert.match(text(find('footer').children), /1장 실패.*다시 시도/);
  assert.equal(find('small', props => props.className === 'export-job-error').children, '인코딩 실패');
  assert.equal(primary().children, '미완료 1장 다시 시도'); assert.equal(primary().disabled, false);
  assert.ok(find('button', props => props.children === '미완료만 설정 변경'));
  assert.equal(retry.jobs[1].filename, '02-canvas-웜 화이트.jpg');
  find('button', p => p.children === '닫기').onClick();
  slots.length = 0; draw();
  assert.equal(primary().disabled, true);
  assert.equal(find('fieldset').disabled, false);
  assert.match(text(tree), /이번 파일에만 바깥 여백 추가/);
  find('button', p => p.children === '전체 선택').onClick(); draw();
  nodes(tree).filter(node => node.type === 'input' && node.props.name === 'export-photos')[0].props.onChange({ target: { checked: false } });
  draw(); previewButton().onClick(); draw();
  assert.match(text(tree), /현재 사진 lightcraft.png · 내보낼 사진에서 제외/);
  assert.deepEqual(previewNode().props.photos.map((photo: { id: string }) => photo.id), ['canvas']);
  const signal = previewNode().props.signal;
  primary().onClick();
  assert.deepEqual(batches, [1, 2]);
  assert.equal(retry.jobs[1].status, 'failed');
  find('button', p => p.children === '미완료 목록 열기').onClick(); draw();
  assert.equal(signal.aborted, true);
  assert.equal(primary().children, '미완료 1장 다시 시도');
  assert.equal(find('select').value, 'frame-jpeg');
  fail = false; await start();
  assert.equal(retry, null);
  assert.match(status(), /^출력 완료 · 2\/2장 저장$/);
  assert.equal(primary().children, '모두 저장됨'); assert.equal(primary().disabled, true);
  assert.deepEqual(rendered, ['lightcraft','canvas','canvas']);
  assert.deepEqual(saved, ['01-lightcraft-웜 화이트.jpg','02-canvas-웜 화이트.jpg']);
  assert.deepEqual(nodes(tree).filter(node => node.type === 'li' && node.props['data-status'] === 'saved')
    .map(row => nodes(row).find(node => node.type === 'strong').props.children),
    ['01-lightcraft-웜 화이트 (2).jpg', '02-canvas-웜 화이트 (2).jpg']);
  assert.deepEqual(batches, [1,2,1]); assert.equal(ended, 2);
});

test('3장 중 미완료 1장만 재검사하고 폴더 취소 뒤 다른 형식·크기로 원래 번호와 저장 위치를 유지한다', async () => {
  const photos = ['a', 'b', 'c'].map(id => ({ id, src: id, engine: 'lightcraft', name: id + '.png',
    edit: { frame: 'white', frameOutput: { mode: 'ratio', width: 3, height: 2 } } }));
  const before = structuredClone(photos);
  const slots: any[] = [], requested: number[] = [], calls: any[] = [], commits: string[] = [];
  let tree: any, cursor = 0, retry: any, done!: () => void, checking = false;
  let checked: string[] = [];
  const deps: Record<string, unknown> = {
    react: {
      useState(value: any) {
        const slot = slots[cursor++] ??= { value };
        return [slot.value, (next: any) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
      },
      useRef(current: any) { return slots[cursor++] ??= { current }; },
      useEffect() {}, useMemo<T>(create: () => T) { return create(); },
    },
    'react/jsx-runtime': jsx, 'lucide-react': {}, './export-dialog.css': {}, './ExportPresetControls': { default: () => null },
    './exportQueue': queue, './frame-ui/ExportFramePreviews': { default: FramePreviews }, './frame-ui/output': frameOutput,
    './frame-ui/frameOutputAppearance.ts': appearanceModule,
    './frameExportPreflight': { useExportPreflight(selected: typeof photos, _format: string, edge: number, enabled: boolean) {
      checked = enabled ? selected.map(photo => photo.id) : [];
      const issues = new Map(enabled && edge === 4096 ? [['b', { reason: '크기 제한', example: '크기를 줄이세요.' }]] : []);
      const warnings = new Map(enabled && edge === 1024 ? [['b', '로고 파일 없음']] : []);
      return { pending: enabled && checking, issues, warnings, dimensions: new Map() };
    } },
    './renderExport': { renderExport: async (photo: typeof photos[number], settings: ExportSettings) => {
      calls.push([photo.id, settings.format, settings.maxEdge, photo.edit.frameOutput.mode]);
      if (photo.id === 'b' && settings.format === 'frame-png') throw new Error('첫 출력 실패');
      return { blob: new Blob(['ok']), width: settings.maxEdge, height: 512, kind: settings.format === 'frame-png' ? 'png' : 'jpeg' };
    } },
    './desktopIO': {
      beginOutputBatch: async (count: number) => {
        requested.push(count);
        return requested.length === 2 ? null : { id: 'private-' + requested.length, name: requested.length === 1 ? '처음' : '나중' };
      },
      endOutputBatch: async () => true,
      saveBatchOutput: async (_batch: unknown, _blob: Blob, filename: string) => {
        commits.push(filename); return { name: filename.replace('.png', ' (2).png') };
      },
    },
  };
  const api: any = {};
  vm.compileFunction(compiled, ['require', 'exports'])((id: string) => { assert.ok(id in deps, id); return deps[id]; }, api);
  function draw() {
    cursor = 0;
    tree = api.default({ photos, desktop: true, selectedId: 'a', batchPhotoIds: ['a','b','c'],
      canStart: () => true, pin: () => () => {}, busy: (value: boolean) => { if (!value) done(); },
      retry, rememberRetry: (data: unknown) => { retry = data; } });
  }
  const nodes = (node: any): any[] => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : String(node ?? '');
  const find = (type: string, predicate: (props: any) => boolean) => {
    const node = nodes(tree).find(node => node.type === type && predicate(node.props)); assert.ok(node, type); return node.props;
  };
  const change = (id: string | undefined, value: string) => { find('select', p => p.id === id).onChange({ target: { value } }); draw(); };
  const primary = () => find('button', p => p.className === 'primary-button');
  async function start() {
    assert.equal(primary().disabled, false);
    await new Promise<void>(resolve => { done = resolve; primary().onClick(); }); draw();
  }
  draw(); change('export-outer-ratio', '4:5'); await start();
  const originalRetry = retry;
  assert.deepEqual(checked, ['b']);
  assert.deepEqual(retry.jobs.map((j: queue.ExportJob) => j.status), ['saved', 'failed', 'saved']);
  assert.doesNotMatch(JSON.stringify(retry), /private-/);
  find('button', p => p.children === '목록 유지하고 다른 사진 미리보기').onClick(); draw();
  assert.equal(retry, originalRetry);
  assert.equal(primary().disabled, true);
  assert.deepEqual(nodes(tree).find(n => n.type === FramePreviews).props.photos, [photos[0]]);
  find('button', p => p.children === '미완료 목록 열기').onClick(); draw();
  assert.equal(find('select', p => p.id === 'export-outer-ratio').value, '4:5');
  assert.deepEqual(checked, ['b']);
  slots.length = 0; draw();
  find('button', p => p.children === '미완료 목록 열기').onClick(); draw();
  find('button', p => p.children === '미완료만 설정 변경').onClick(); draw();
  assert.deepEqual(checked, ['b']);
  assert.deepEqual(nodes(tree).filter(n => n.type === 'fieldset').map(n => n.props.disabled), [true, false, true]);
  change(undefined, 'frame-jpeg'); change('export-outer-ratio', ''); change('export-long-edge', '4096');
  assert.match(text(tree), /b.png크기 제한/);
  assert.equal(primary().disabled, true); primary().onClick();
  checking = true; change('export-long-edge', 'custom');
  find('input', p => p.type === 'number').onChange({ target: { value: '1024' } }); draw();
  assert.equal(primary().disabled, true); primary().onClick();
  assert.deepEqual(requested, [3]);
  checking = false; draw();
  assert.match(text(tree), /b.png로고 파일 없음/);
  await start();
  assert.equal(retry, originalRetry);
  assert.match(text(tree), /폴더 선택을 취소/);
  await start();
  assert.equal(retry, null);
  assert.deepEqual(requested, [3, 1, 1]);
  assert.equal(nodes(tree).some(node => node.props.className === 'export-options'), false);
  assert.deepEqual(calls, [...['a', 'b', 'c'].map(id => [id, 'frame-png', 2048, 'matte']), ['b', 'frame-jpeg', 1024, 'ratio']]);
  assert.deepEqual(commits, ['01-a-웜 화이트.png', '03-c-웜 화이트.png', '02-b-웜 화이트.jpg']);
  const results = nodes(tree).filter(n => n.type === 'li').map(text);
  assert.match(results[0], /01-a-웜 화이트 \(2\).png.*1차 저장 폴더 · 처음/);
  assert.match(results[1], /02-b-웜 화이트.jpg.*2차 저장 폴더 · 나중.*1024/);
  assert.match(results[2], /03-c-웜 화이트 \(2\).png.*1차 저장 폴더 · 처음/);
  assert.deepEqual(photos, before);
});

for (const stage of ['render', 'native-render', 'native-cancelled', 'native-timeout', 'native-reap', 'native-unknown', 'commit', 'cleanup'] as const) {
  test(`dialog cancellation at ${stage} holds its busy lock until cleanup and retains committed files`, async () => {
    const native = stage.startsWith('native-');
    const nativeError = stage === 'native-reap' ? Object.assign(new Error('helper 회수 실패'), { code: 'cleanup', fatal: true })
      : stage === 'native-timeout' ? Object.assign(new Error('helper 시간 초과'), { code: 'timeout', fatal: false })
      : stage === 'native-unknown' ? new Error('예상하지 못한 처리 오류')
      : stage === 'native-cancelled' ? new latestTask.Superseded() : undefined;
    const slots: any[] = [], effects: (() => () => void)[] = [], calls: string[] = [];
    let cursor = 0, tree: any, signal!: AbortSignal, unmount!: () => void;
    let enter!: () => void, finish!: () => void, done!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const completed = new Promise<void>(resolve => { done = resolve; });
    const pause = async (at: typeof stage) => { if (stage === at) { enter(); await gate; } };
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
      './frame-ui/ExportFramePreviews': { default: FramePreviews }, './frame-ui/output': frameOutput,
      './frame-ui/frameOutputAppearance.ts': appearanceModule,
      './frameExportPreflight': noPreflightIssues,
      './renderExport': { renderExport: async (_photo: unknown, _options: unknown, abort: AbortSignal) => {
        signal = abort; calls.push('render'); await pause('render');
        return { blob: new Blob(['output']), width: 2, height: 1, kind: 'png' };
      } },
      './desktopIO': {
        beginOutputBatch: async () => { calls.push('begin'); return { id: 'batch', name: 'output' }; },
        saveBatchOutput: async () => { calls.push('commit'); await pause('commit'); return { name: 'saved.png' }; },
        endOutputBatch: async () => {
          calls.push('cleanup'); await pause('cleanup');
          if (stage === 'cleanup') throw new Error('cleanup failed');
        },
      },
    };
    if (native) {
      const renderSource = readFileSync(new URL('../src/renderExport.ts', import.meta.url), 'utf8');
      const renderCode = ts.transpileModule(renderSource, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText;
      const nativeDeps: Record<string, unknown> = {
        './frameExportPreflight': { checkExportPhoto: () => {} }, './editor': {}, './pixelClient': {}, './pixelViewport': {}, './pngColor': {}, './frameJpeg': {}, './frame16Export': {}, './exportQueue': queue, './latestTask': latestTask,
        './nativePhoto': { NativePhotoRenderer: class {
          async encode() {
            calls.push('native:encode'); await pause(stage);
            if (nativeError) throw nativeError;
            return { buffer: Uint8Array.of(1, 2, 3).buffer, width: 2, height: 1 };
          }
          stop() { calls.push('native:stop'); }
        } },
      };
      const actual: Record<string, unknown> = {};
      vm.compileFunction(renderCode, ['require', 'exports'])((id: string) => {
        assert.ok(id in nativeDeps, id); return nativeDeps[id];
      }, actual);
      deps['./renderExport'] = { renderExport: (photo: unknown, options: unknown, abort: AbortSignal) => {
        signal = abort;
        return (actual.renderExport as Function)(photo, options, abort);
      } };
    }
    const api: any = {};
    vm.compileFunction(compiled, ['require', 'exports'])((id: string) => { assert.ok(id in deps, id); return deps[id]; }, api);
    function draw() {
      cursor = 0; tree = api.default({
        photos: native
          ? ['photo', 'next'].map(id => ({ id, name: id + '.png', engine: 'lightcraft', edit: {} }))
          : [{ id: 'photo', name: 'photo.png', edit: {} }],
        selectedId: 'photo', desktop: true,
        close() {}, download() {}, canStart: () => true,
        pin: () => { calls.push('pin'); return () => { calls.push('release'); }; },
        busy: (value: boolean) => { calls.push(`busy:${value}`); if (!value) done(); },
      });
    }
    const nodes = (node: any): any[] => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
    const button = (label: string) => {
      const node = nodes(tree).find(node => node.type === 'button' && node.props.children === label);
      assert.ok(node, label); return node.props;
    };
    draw();
    tree.props.ref.current = { showModal() {}, close() { calls.push('dialog:close'); } };
    unmount = effects[0]();
    const start = () => nodes(tree).find(node => node.type === 'button' && node.props.className === 'primary-button').props.onClick();
    if (native) {
      nodes(tree).find(node => node.type === 'select').props.onChange({ target: { value: 'png16' } });
      draw();
      if (stage !== 'native-render') { button('전체 선택').onClick(); draw(); }
    }
    start();
    await entered; draw();
    const footer = nodes(tree).find(node => node.type === 'footer');
    const progress = nodes(footer).find(node => node.type === 'progress').props;
    assert.equal(progress.value, stage === 'cleanup' ? 1 : 0);
    const status = () => nodes(tree).find(node => node.props.role === 'status').props.children;
    assert.match(status(), stage === 'cleanup' ? /^출력 마무리 중/ : stage === 'commit' ? /^파일 기록 중/ : /^사진 처리 중/);
    button('출력 취소').onClick();
    draw();
    assert.equal(button('취소 중…').disabled, true);
    assert.match(status(), /^취소 중.*저장된 파일은 유지/);
    assert.equal(signal.aborted, true);
    assert.equal(calls.includes('busy:false'), false);
    assert.equal(calls.includes('release'), false);
    if (stage === 'render') unmount();
    if (native) assert.equal(calls.at(-1), 'native:stop', 'abort stops the renderer before the late result arrives');
    finish(); await completed; draw();
    assert.equal(calls.filter(call => call === 'cleanup').length, 1);
    assert.equal(calls.filter(call => call === 'busy:false').length, 1);
    assert.ok(calls.indexOf('cleanup') < calls.indexOf('busy:false'));
    if (stage === 'render') {
      assert.equal(calls.includes('commit'), false);
      assert.equal(calls.filter(call => call === 'release').length, 1);
    } else if (stage === 'native-render') {
      const status = () => nodes(tree).find(node => node.type === 'li').props['data-status'];
      assert.equal(status(), 'cancelled');
      assert.match(nodes(tree).find(node => node.props.role === 'status').props.children, /^출력 취소됨 · 0\/1장 저장/);
      assert.equal(calls.includes('commit'), false);
      await new Promise<void>(resolve => { done = resolve; start(); }); draw();
      assert.equal(status(), 'saved');
      assert.equal(calls.filter(call => call === 'native:encode').length, 2);
      assert.equal(calls.filter(call => call === 'commit').length, 1);
      unmount();
    } else if (native) {
      const rows = nodes(tree).filter(node => node.type === 'li');
      const expected = stage === 'native-reap' ? ['failed', 'held']
        : stage === 'native-cancelled' ? ['cancelled', 'cancelled'] : ['failed', 'cancelled'];
      assert.deepEqual(rows.map(row => row.props['data-status']), expected);
      if (expected[0] === 'failed') assert.ok(nodes(rows[0]).some(node => node.props.children === nativeError!.message));
      assert.equal(calls.includes('commit'), false);
      assert.equal(calls.filter(call => call === 'native:encode').length, 1);
      unmount();
    } else {
      assert.equal(nodes(tree).find(node => node.type === 'li').props['data-status'], 'saved');
      if (stage === 'cleanup') assert.match(nodes(tree).find(node => node.props.role === 'status').props.children, /cleanup failed/);
      assert.equal(calls.includes('release'), false);
      unmount();
      assert.equal(calls.filter(call => call === 'release').length, 1);
    }
  });
}
