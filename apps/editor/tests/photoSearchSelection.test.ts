import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { frameNames } from '../src/editor.ts';
import { frameTitle } from '../src/frame-ui/frameMenu.ts';
import { filmLookOptions } from '../src/filmLook.ts';
import * as jsx from 'react/jsx-runtime';
import * as searchSelection from '../src/photoSearchSelection.ts';
import { canSavePlace } from '../src/frame-ui/styleLibrary.ts';

const photos = [
  { id: 'source', name: 'CAFE\u0301 source.jpg', src: '', edit: { frame: 'white', caption: '' } },
  { id: 'a', name: 'other.jpg', src: '' },
  { id: 'b', name: ' CAFE\u0301 one.jpg ', src: '' },
  { id: 'c', name: 'café two.jpg', src: '' },
  { id: 'd', name: 'café three.jpg', src: '' },
].map(photo => ({ edit: { frame: 'none' }, ...photo }));

function harness(kind: 'gallery' | 'batch') {
  const path = kind === 'gallery' ? '../src/PhotoGallery.tsx' : '../src/frame-ui/FrameBatchDialog.tsx';
  const compiled = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const slots: any[] = []; let cursor = 0, tree: any, selected = ['a'], applied: string[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': jsx, 'lucide-react': { Search() {}, X() {} },
    './editor': { frameNames }, './frame-ui/frameMenu': { frameTitle }, './filmLook': { filmLookOptions },
    './photoSearchSelection': searchSelection, '../photoSearchSelection': searchSelection,
    '../batchEdit': { previewFrameBatch: () => [] }, './ExportFramePreviews': { default() {} }, '../batch-adjust.css': {},
    './styleLibrary': { canSavePlace },
    react: {
      useId: () => 'title', useEffect() {}, useMemo: (fn: () => unknown) => fn(),
      useRef(value: unknown) { return slots[cursor++] ??= { current: value }; },
      useState(initial: any) { const slot = slots[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial }; return [slot.value, (next: any) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }]; },
    },
  };
  const api: any = {};
  vm.compileFunction(compiled, ['require', 'exports'])((key: string) => { assert.ok(key in deps, key); return deps[key]; }, api);
  const draw = () => {
    cursor = 0;
    tree = kind === 'gallery'
      ? api.default({ photos, currentId: 'source', selectedIds: selected, changeSelection: (ids: string[]) => { selected = ids; }, editPhoto() {}, previewSelection() { applied = [...selected]; }, close() {} })
      : api.default({ photos, source: photos[0], initialPhotoIds: ['a', 'source'], apply: (ids: string[]) => { applied = ids; }, close() {} });
  };
  const nodes = (node: any): any[] => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const find = (type: string, match: (props: any) => boolean) => { const n = nodes(tree).find(n => n.type === type && match(n.props)); assert.ok(n, type); return n.props; };
  draw();
  return { draw, find, nodes: () => nodes(tree), get selected() { return selected; }, get applied() { return applied; },
    search(value: string) { find('input', p => p.type === 'search').onChange({ target: { value } }); draw(); },
    click(label: string) { const button = find('button', p => p.children === label); assert.equal(button.disabled, false); button.onClick(); draw(); },
  };
}

test('gallery identifies frame settings and previews only explicitly selected cuts', () => {
  const h = harness('gallery');
  assert.match(h.find('p', p => p.className === 'cut-settings').children, /룩 없음 · 프레임 테두리/);
  h.click('선택한 완성본 모아보기');
  assert.deepEqual(h.applied, ['a']);
  h.click('전체 선택 해제');
  assert.equal(h.find('button', p => p.children === '선택한 완성본 모아보기').disabled, true);
});

test('gallery search adds results, preserves outside selection, original numbers and shift range', () => {
  const h = harness('gallery'); h.search('  CAFÉ  ');
  assert.deepEqual(h.nodes().filter(n => n.type === 'small').map(n => n.props.children), ['01', '03', '04', '05']);
  h.click('검색 결과 선택'); assert.deepEqual(h.selected, ['a', 'source', 'b', 'c', 'd']);
  h.click('검색 결과 선택'); assert.deepEqual(h.selected, ['a', 'source', 'b', 'c', 'd']);
  h.click('검색 결과 해제');
  assert.deepEqual(h.selected, ['a']);
  assert.equal(h.find('button', props => props.children === '검색 결과 해제').disabled, true);
  h.click('검색 결과 선택');
  h.click('전체 선택 해제');
  assert.deepEqual(h.selected, []);
  const checks = () => h.nodes().filter(n => n.type === 'input' && n.props.type === 'checkbox');
  checks()[1].props.onChange({ currentTarget: { checked: true }, nativeEvent: { shiftKey: false } }); h.draw();
  checks()[3].props.onChange({ currentTarget: { checked: true }, nativeEvent: { shiftKey: true } }); h.draw();
  assert.deepEqual(h.selected, ['b', 'c', 'd']);
  h.search('missing'); assert.equal(h.find('button', p => p.children === '검색 결과 선택').disabled, true);
});

test('frame batch search replaces results and excludes the source photo', () => {
  const h = harness('batch'); h.search('  CAFÉ  ');
  assert.ok(h.nodes().some(n => n.type === 'p' && n.props.role === 'status' && JSON.stringify(n.props.children).includes('검색 범위 밖')));
  h.click('검색 결과만 선택'); h.find('button', p => p.className === 'primary-button').onClick();
  assert.deepEqual(h.applied, ['b', 'c', 'd']);
  h.search('missing'); assert.equal(h.find('button', p => p.children === '검색 결과만 선택').disabled, true);
  h.search(''); h.click('전체 선택'); h.find('button', p => p.className === 'primary-button').onClick();
  assert.deepEqual(h.applied, ['a', 'b', 'c', 'd']);
});

test('20장 중 검색된 세 장만 해제해도 나머지 순서가 유지된다', () => {
  const ids = Array.from({ length: 20 }, (_, i) => String(i + 1));
  assert.deepEqual(searchSelection.selectPhotoResults('remove', ids, ['2', '3', '19']), ids.filter(id => !['2','3','19'].includes(id)));
  assert.equal(ids.length, 20);
});
