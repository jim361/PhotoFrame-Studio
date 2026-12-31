import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';
import { initialEdit } from '../src/editor.ts';
import * as look from '../src/filmLook.ts';
import * as externalLut from '../src/externalLut.ts';
import * as catalog from '../src/filmCatalog.ts';
import * as lookFavorites from '../src/lookFavorites.ts';
import * as geometry from '../src/geometry.ts';
import * as dialogHistory from '../src/useDialogHistory.ts';

type Panel = typeof import('../src/Controls').default;
type Props = React.ComponentProps<Panel>;
type Node = React.ReactElement<Record<string, any>>;
const nodes = (value: React.ReactNode): Node[] => Array.isArray(value) ? value.flatMap(nodes)
  : React.isValidElement<Record<string, any>>(value) ? [value, ...nodes(value.props.children)] : [];
const noop = () => {};
function load<T>(file: string, imports: Record<string, unknown>): T {
  const code = ts.transpileModule(readFileSync(new URL(`../src/${file}.tsx`, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mod = { exports: {} as T };
  const deps: Record<string, unknown> = { react: React, 'react/jsx-runtime': jsx, ...imports };
  compileFunction(code, ['require', 'module', 'exports'])(id => {
    assert.ok(Object.hasOwn(deps, id), id); return deps[id];
  }, mod, mod.exports);
  return mod.exports;
}
const { default: Controls, LookControls } = load<typeof import('../src/Controls')>('Controls', {
  'lucide-react': new Proxy({}, { get: () => noop }),
  './LightCraftPanel': { LightCraftPanel: noop, photoToolChanged: (...args: Parameters<typeof photoToolChanged>) => photoToolChanged(...args) },
  './FrameControls': { FrameControls: noop }, './pixelViewport': { detailSize: () => ({ width: 120, height: 80 }) },
  './filmLook.ts': look, './externalLut.ts': externalLut, './filmCatalog.ts': catalog,
  './lookFavorites.ts': lookFavorites,
});
const { ScalarGroups, ScalarControl } = load<typeof import('../src/AdvancedControls')>('AdvancedControls', {
  './geometry': geometry, './advanced-controls.css': {},
});

function mountProbe(t: TestContext, Probe: () => React.ReactElement | null) {
  const doc: any = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null };
  const win = { document: doc, HTMLIFrameElement: class {} };
  const container = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', ownerDocument: doc, dataset: {},
    namespaceURI: 'http://www.w3.org/1999/xhtml', addEventListener() {}, removeEventListener() {} };
  doc.documentElement = doc.body = container; doc.defaultView = win;
  const globals = Object.entries({ window: win, document: doc }).map(([key, value]) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    return () => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key);
  });
  const root = createRoot(container as unknown as Element);
  t.after(async () => {
    root.unmount();
    await new Promise<void>(resolve => setImmediate(resolve));
    globals.forEach(restore => restore());
  });
  const render = () => flushSync(() => root.render(React.createElement(Probe)));
  render();
  return render;
}

import * as native from '../src/nativeSettings.ts';
import * as compose from '../src/nativeComposition.ts';
const { LightCraftPanel, photoToolChanged } = load<typeof import('../src/LightCraftPanel')>('LightCraftPanel', {
  'lucide-react': new Proxy({}, { get: () => noop }),
  './CropTool': { CropTool: noop },
  './DustTool': { DustTool: noop },
  './NativeCompositionControls': { NativeGeometryControls: noop },
  './pixelViewport': { detailSize: () => ({ width: 120, height: 80 }) },
  './nativeSettings': native, './nativeComposition': compose,
});

test('LightCraft 도구 일곱 개에서 구도와 보정을 방향키로 열고 프레임으로 복귀한다', t => {
  const props: Props = {
    photo: { id: 'p', name: 'p', src: 'p', width: 120, height: 80, engine: 'lightcraft',
      edit: { ...initialEdit, native: native.initialNativeSettings() } },
    tab: 'look', frameView: 'shape', setFrameView: value => { props.frameView = value; }, changeNative: noop,
    setTab: value => { props.tab = value; redraw(); }, updateFrame: noop, updateFilmLook: noop, importCube: async () => {},
  };
  let tree: Node[] = [];
  const redraw = mountProbe(t, () => { tree = nodes(Controls(props)); return null; });
  const tabs = () => tree.filter(node => node.props.role === 'tab');
  assert.deepEqual(tabs().map(node => node.props.id), ['tab-compose', 'tab-develop', 'tab-look', 'tab-frame', 'tab-display', 'tab-placement', 'tab-output']);
  const step = (key: string) => tabs().find(n => n.props['aria-selected'])!.props.onKeyDown({ key, preventDefault: noop, stopPropagation: noop });
  step('ArrowUp');
  assert.equal(tree.find(n => n.props.tool)?.props.tool, 'develop');
  step('ArrowUp');
  assert.equal(tree.find(n => n.props.tool)?.props.tool, 'compose');
  tabs()[3].props.onClick();
  assert.equal(props.tab, 'frame');
  assert.equal(props.frameView, 'shape');
});

test('보정 초기화는 흑백과 슬라이더만 지우고 구도·먼지·패널 밖의 설정은 유지한다', () => {
  let value = compose.cropToRatio(native.initialNativeSettings(), 120, 80, 1);
  const crop = value.composition;
  const dust = [{ x: .25, y: .5, radius: .002 }];
  assert.equal(photoToolChanged(value, 'compose'), true);
  assert.equal(photoToolChanged(compose.cropToRatio(value, 120, 80, null), 'compose'), false);
  value = native.setNativeControl(value, 'detail.sharpenRadius', 1.4);
  assert.equal(photoToolChanged(value, 'develop'), false);
  value = native.withDust(value, dust);
  assert.equal(photoToolChanged(value, 'develop'), true);
  const render = () => nodes(LightCraftPanel({ tool: 'develop', onChange: v => { native.serializeNativeSettings(v); value = v; },
    photo: { id: 'p', name: 'p', src: 'p', width: 120, height: 80, engine: 'lightcraft', edit: { ...initialEdit, native: value } } }));
  const sliders = render().filter(n => n.props.type === 'range');
  assert.equal(sliders.length, 20);
  const reset = () => render().find(n => n.props.children === '색·밝기 등 보정값 초기화')!;
  assert.equal(reset().props.disabled, true);
  assert.match(render().find(n => n.props.id === reset().props['aria-describedby'])!.props.children, /구도와 먼지·흠집 제거는 유지/);
  render().find(n => n.props.children === '흑백')!.props.onClick();
  assert.equal(value.treatment, 'bw');
  assert.equal(reset().props.disabled, false);
  for (const slider of sliders) {
    const spec = native.nativeSchema.controls.find(s => 'lc-' + s.id === slider.props.id)!;
    const next = spec.default === spec.max ? spec.min : spec.max;
    render().find(n => n.props.id === slider.props.id)!.props.onChange({target:{value:String(next)}});
    assert.equal(value.controls[spec.id], next);
  }
  assert.equal(render().filter(n => n.props['aria-label'] === '변경됨').length, 4);
  reset().props.onClick();
  assert.equal(value.treatment, undefined);
  assert.equal(reset().props.disabled, true);
  assert.deepEqual(value.dust, dust);
  assert.deepEqual(value.controls, {'detail.sharpenRadius': 1.4});
  assert.deepEqual(value.composition, crop);
});

test('편집 창에서 실제 변경만 확인하고 계속 편집·버리기·적용과 Esc를 구분한다', t => {
  const { useDraftClose } = load<typeof import('../src/DraftCloseDialog')>('DraftCloseDialog', {
    react: { ...React, useLayoutEffect: noop, useRef: () => ({current:null}) },
    './useDialogHistory': dialogHistory, './draft-close.css': {},
  });
  let result!: ReturnType<typeof useDraftClose>, history!: ReturnType<typeof dialogHistory.useDialogHistory<number>>;
  let busy = false;
  const actions: string[] = [];
  const redraw = mountProbe(t, () => {
    history = dialogHistory.useDialogHistory(0);
    result = useDraftClose(history.current !== 0, {
      title: '변경 적용', description: '구도', busy,
      close() { actions.push('닫기'); }, apply() { actions.push('적용'); },
    });
    return null;
  });
  const request = () => flushSync(result.requestClose);
  const tree = () => {
    const confirmation = result.confirmation as Node;
    return nodes((confirmation.type as React.FunctionComponent<any>)(confirmation.props) as React.ReactNode);
  };
  const press = (label: string) => click(tree().find(n => n.props.children === label)!);
  request();
  assert.equal(result.confirmation, false);
  flushSync(() => history.change(1));
  request();
  press('계속 편집');
  assert.equal(result.confirmation, false);
  assert.equal(history.current, 1);
  request();
  let stopped = false;
  flushSync(() => tree()[0].props.onCancel({ preventDefault: noop, stopPropagation() { stopped = true; } }));
  assert.equal(stopped, true);
  assert.equal(result.confirmation, false);
  flushSync(() => history.move('undo'));
  request();
  assert.deepEqual(actions, ['닫기', '닫기']);
  flushSync(() => history.move('redo'));
  busy = true;
  redraw();
  request();
  assert.equal(tree().find(n => n.props.children === '적용')!.props.disabled, true);
  busy = false;
  redraw();
  press('적용');
  assert.equal(result.confirmation, false);
  assert.equal(history.current, 1, '적용 실패로 창이 남아도 기록을 유지한다');
  request();
  press('버리기');
  assert.deepEqual(actions, ['닫기', '닫기', '적용', '닫기']);
});

test('후보 목록이 비면 반대쪽 목록의 이름과 남은 수를 안내하고 전환을 허용한다', () => {
  const { CandidateReview } = load<typeof import('../src/DustCandidates')>('DustCandidates', {
    'lucide-react': new Proxy({}, { get: () => noop }),
  });
  for (const held of [true, false]) {
    let target = held;
    const tree = nodes(CandidateReview({ list: [], total: 7, held, sourceLong: 2000, block: '', disabled: false,
      choose: noop, finish: noop, approve: noop, reject: noop, filter: next => { target = next; } }));
    assert.match(tree.find(n => n.props.role === 'status')!.props.children,
      held ? /보류 후보가 없습니다.*일반 목록.*7곳/ : /일반 후보가 없습니다.*보류 목록.*7곳/);
    const other = tree.find(n => n.props['aria-pressed'] === false)!;
    assert.equal(other.props.disabled, false);
    other.props.onClick();
    assert.equal(target, !held);
  }
});

test('편집 탭을 방향키로 순회하며 각 탭이 공통 편집 패널을 가리킨다', t => {
  const props: Props = {
    photo: { id: 'p', name: 'p', src: 'p', width: 120, height: 80, edit: initialEdit },
    tab: 'look', frameView: 'shape', setFrameView: value => { props.frameView = value; },
    setTab: value => { props.tab = value; redraw(); }, updateFrame: noop, updateFilmLook: noop, importCube: async () => {},
  };
  let tree: Node[] = [];
  const redraw = mountProbe(t, () => { tree = nodes(Controls(props)); return null; });
  const tabs = () => tree.filter(node => node.props.role === 'tab');
  const indicator = () => tree.find(node => node.props.role === 'tablist')!.props.style;
  assert.equal(indicator()['--tab-count'], tabs().length);
  assert.deepEqual(tabs().map(node => node.props['aria-label']), ['필름 룩', '프레임', '표시 내용', '배치', '출력']);
  for (const index of [0, 1, 2, 3, 4, 0]) {
    const panel = tree.find(node => node.props.role === 'tabpanel')!;
    assert.deepEqual(tabs().map(node => node.props.tabIndex), tabs().map((_, i) => i === index ? 0 : -1));
    assert.equal(indicator()['--tab-index'], index);
    assert.equal(panel.props.id, tabs()[index].props['aria-controls']);
    assert.equal(panel.props['aria-labelledby'], tabs()[index].props.id);
    tabs()[index].props.onKeyDown({ key: 'ArrowRight', preventDefault: noop, stopPropagation: noop });
  }
  const section = (key: string) => tree.find(node => node.props.id === 'tab-' + key);
  assert.equal(section('capture'), undefined);
  section('display')!.props.onClick();
  assert.equal(section('capture')!.props['aria-pressed'], true);
  section('content')!.props.onClick();
  assert.equal(section('display')!.props['aria-selected'], true);
  assert.equal(section('content')!.props['aria-pressed'], true);
  assert.equal(indicator()['--tab-index'], 2);
  section('placement')!.props.onClick();
  assert.equal(section('content'), undefined);
  assert.equal(indicator()['--tab-index'], 3);
  assert.equal(props.frameView, 'placement');
  section('output')!.props.onClick();
  assert.equal(indicator()['--tab-index'], 4);
  section('display')!.props.onClick();
  assert.equal(section('content')!.props['aria-pressed'], true);
  assert.equal(indicator()['--tab-index'], 2);
  for (const [key, index] of [['End', 4], ['Home', 0], ['ArrowLeft', 4]] as const) {
    tree.find(node => node.props['aria-selected'] === true)!.props.onKeyDown({ key, preventDefault: noop, stopPropagation: noop });
    assert.equal(indicator()['--tab-index'], index);
  }
});

test('세부 도구 그룹은 키보드로 전환되고 원래 슬라이더 범위와 미세 조절을 유지한다', t => {
  let tree: Node[] = [], slider: Node[] = [];
  const focus: string[] = [], changes: number[] = [];
  const groups = [
    { key: 'light', label: '빛', controls: [{ key: 'exposure', label: '노출', value: .5, min: -5, max: 5,
      step: .01, unit: ' EV', onChange: (n: number) => changes.push(n) }] },
    { key: 'color', label: '색상', controls: [{ key: 'temperature', label: '색온도', value: 7100, min: 2000, max: 50000,
      step: 50, defaultValue: 6500, unit: ' K', onChange: (n: number) => changes.push(n) }] },
  ];
  function Probe() {
    tree = nodes(ScalarGroups({ label: '보정 도구', groups, compactMobile: true }));
    const control = tree.find(node => node.type === ScalarControl)!;
    slider = nodes(ScalarControl(control.props as React.ComponentProps<typeof ScalarControl>));
    tree.filter(node => node.props.role === 'tab').forEach(node => node.props.ref({ focus: () => focus.push(node.props.children) }));
    return null;
  }
  mountProbe(t, Probe);
  const tabs = () => tree.filter(node => node.props.role === 'tab');
  const section = () => tree.find(node => node.props.role === 'tabpanel')!;
  assert.equal(tabs()[0].props.tabIndex, 0);
  assert.equal(section().props['aria-labelledby'], tabs()[0].props.id);
  assert.deepEqual(slider.filter(node => node.type === 'output').map(node => node.props.children), ['+0.5 EV']);
  flushSync(() => tabs()[0].props.onKeyDown({ key: 'ArrowRight', preventDefault: noop, stopPropagation: noop }));
  assert.equal(focus.at(-1), '색상');
  assert.equal(tabs()[1].props['aria-selected'], true);
  assert.equal(tabs()[0].props.tabIndex, -1);
  assert.equal(section().props['aria-labelledby'], tabs()[1].props.id);
  const input = slider.find(node => node.props.type === 'range')!;
  assert.deepEqual([input.props.min, input.props.max, input.props.step, input.props.value], [2000, 50000, 50, 7100]);
  slider.find(node => node.props['aria-label'] === '색온도 50 K 늘리기')!.props.onClick();
  slider.find(node => node.props['aria-label'] === '색온도 초기화')!.props.onClick();
  assert.deepEqual(changes, [7150, 6500]);
  flushSync(() => tree.find(node => node.type === 'select' && node.props['aria-label'] === '보정 도구')!.props.onChange({ target: { value: 'light' } }));
  assert.equal(tabs()[0].props['aria-selected'], true);
});

test('필름 룩과 창작 룩을 비교할 때 강도를 이어가고 0%와 없음을 구별한다', t => {
  let selected: look.FilmLook | undefined;
  let tree: Node[] = [];
  const redraw = mountProbe(t, () => {
    tree = nodes(LookControls({ look: selected, update: value => { selected = value; redraw(); } }));
    return null;
  });
  const options = () => tree.filter(node => node.props.type === 'radio');
  const slider = () => tree.find(node => node.props.type === 'range')!;
  const choose = (id: string) => options().find(node => node.props.value === id)!.props.onChange();
  assert.equal(options().length, 7);
  assert.equal(tree.find(node => node.props.className === 'look-maker')?.props.open, true);
  assert.match(tree.find(node => node.props.className === 'look-empty')?.props.children, /사진 열기/);
  assert.equal(options()[0].props.checked, true);
  assert.equal(slider().props.disabled, true);
  choose(look.gold200);
  assert.equal(slider().props.value, 100);
  slider().props.onChange({ target: { value: '37' } });
  choose(look.coastalBlue);
  assert.deepEqual(selected, { id: look.coastalBlue, strength: 37 });
  slider().props.onChange({ target: { value: '0' } });
  assert.equal(slider().props.disabled, false);
  assert.deepEqual(selected, { id: look.coastalBlue, strength: 0 });
  choose('');
  assert.equal(selected, undefined);
  assert.equal(slider().props.disabled, true);
});

test('기존 방식 사진으로 바꾸면 화면에 없는 분류 필터가 기본 룩을 가리지 않는다', t => {
  const importCube = async () => {};
  let precision = true;
  let tree: Node[] = [];
  const redraw = mountProbe(t, () => {
    tree = nodes(LookControls({ update: noop, importCube: precision ? importCube : undefined }));
    return null;
  });
  const summary = () => tree.filter(node => node.type === 'summary').map(node => nodes(node.props.children).find(child => child.type === 'strong')?.props.children);
  flushSync(() => tree.find(node => node.type === 'select')!.props.onChange({ target: { value: 'cinema' } }));
  assert.equal(summary().includes('창작 룩'), false);
  precision = false;
  redraw();
  assert.deepEqual(summary().filter(Boolean), ['Kodak', '창작 룩']);
  assert.equal(tree.filter(node => node.props.type === 'radio').length, 7);
});

test('적용 룩 비교 중에는 후보 강도를 조정하지 않고 검색 Escape는 검색어만 지운다', t => {
  let tree: Node[] = [];
  const candidate = { name: '코스탈 블루', look: { id: look.coastalBlue, strength: 37 } };
  const applied = { id: look.silverNoir, strength: 60 };
  mountProbe(t, () => {
    tree = nodes(LookControls({
      look: applied, lookPreview: candidate, update: noop,
      comparison: { first: candidate, showApplied: true, pin: noop, unpin: noop, select: noop,
        cancel: noop, apply: noop, changeStrength: () => assert.fail('changed candidate while viewing applied look') },
    }));
    return null;
  });
  const inspector = () => tree.find(node => node.props.className === 'look-inspector-title')!;
  assert.equal(inspector().props.role, undefined);
  assert.deepEqual(nodes(inspector().props.children).map(node => node.props.children), ['적용 룩 비교 중', '실버 누아르']);
  const slider = tree.find(node => node.props.type === 'range')!;
  assert.equal(slider.props.disabled, true);
  assert.equal(slider.props.value, 60);
  const search = () => tree.find(node => node.props.type === 'search')!;
  flushSync(() => search().props.onChange({ target: { value: '실버' } }));
  let prevented = false;
  flushSync(() => search().props.onKeyDown({ key: 'Escape', nativeEvent: {}, preventDefault: () => { prevented = true; } }));
  assert.equal(prevented, true);
  assert.equal(search().props.value, '');
  assert.ok(inspector());
});

function favoriteStorage(t: TestContext, initial = '[]') {
  let saved = initial;
  const storage = { blocked: false, saved: () => JSON.parse(saved) };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => { assert.equal(key, 'photoframe-look-favorites'); return saved; },
    setItem: (key: string, value: string) => {
      assert.equal(key, 'photoframe-look-favorites');
      if (storage.blocked) throw new Error('Storage blocked');
      saved = value;
    },
  } });
  t.after(() => descriptor ? Object.defineProperty(globalThis, 'localStorage', descriptor) : Reflect.deleteProperty(globalThis, 'localStorage'));
  return storage;
}

const lookRows = (tree: Node[]) => tree.filter(node => node.props.className === 'look-item');
const starButton = (tree: Node[], name: string) => tree.find(node => node.props['aria-label'] === `${name} 즐겨찾기`)!;
const favoritesButton = (tree: Node[]) => tree.find(node => node.type === 'button' && node.props['aria-label']?.startsWith('즐겨찾기'))!;
const click = (node: Node) => flushSync(() => node.props.onClick());

test('즐겨찾기 별은 룩 선택과 A/B 버튼에서 독립되어 있고 다시 열어도 저장된다', t => {
  const storage = favoriteStorage(t);
  const gold = catalog.builtInFilmLooks.find(item => item.id === look.gold200)!;
  const creative = catalog.creativeLooks.find(item => item.id === look.coastalBlue)!;
  const bundled = catalog.filmLooks.find(item => item.reference && 'sha256' in item.reference)!;
  const first = { name: gold.name, look: { id: look.gold200, strength: 37 } };
  const isolated = () => assert.fail('별 클릭이 룩 적용 또는 A/B 변경을 호출했습니다.');
  const previews: unknown[] = [];
  let mounted = true;
  let tree: Node[] = [];
  function Probe() {
    tree = nodes(LookControls({ look: first.look, lookPreview: first, update: isolated, importCube: async () => {},
      preview: value => previews.push(value), comparison: { first, slot: 'A', showApplied: false, strength: 37,
        pin: isolated, unpin: isolated, select: isolated, changeStrength: isolated, cancel: isolated, apply: isolated },
    }));
    return null;
  }
  const redraw = mountProbe(t, () => mounted ? React.createElement(Probe) : null);
  const goldRow = tree.find(node => node.props.className === 'look-row'
    && nodes(node.props.children).some(child => child.props['data-look-id'] === gold.id))!;
  const siblings = (goldRow.props.children as Node[]).filter(React.isValidElement);
  assert.deepEqual(siblings.map(node => node.type), ['button', 'button']);
  assert.equal(siblings[1].props.type, 'button');
  assert.equal(siblings[1].props['aria-pressed'], false);
  assert.equal(starButton(tree, '없음'), undefined);
  for (const item of [gold, creative, bundled]) click(starButton(tree, item.name));
  assert.deepEqual(previews, []);
  assert.deepEqual(storage.saved(), [gold.id, creative.id, bundled.id]);
  assert.equal(tree.find(node => node.props['data-look-slot'] === 'A')?.props['aria-pressed'], true);

  mounted = false;
  redraw();
  mounted = true;
  redraw();
  assert.equal(starButton(tree, gold.name).props['aria-pressed'], true);
  const category = () => tree.find(node => node.type === 'select')!;
  const search = () => tree.find(node => node.props.type === 'search')!;
  flushSync(() => category().props.onChange({ target: { value: 'negative' } }));
  flushSync(() => search().props.onChange({ target: { value: gold.name } }));
  click(favoritesButton(tree));
  assert.equal(favoritesButton(tree).props['aria-pressed'], true);
  const lutInput = () => tree.filter(node => node.props.accept === '.cube');
  assert.equal(lutInput().length, 1);
  assert.ok(tree.indexOf(lutInput()[0]) < tree.findIndex(node => node.props.className === 'look-library'));
  assert.equal(favoritesButton(tree).props['aria-label'], '즐겨찾기 3개');
  assert.equal(search().props.value, '');
  assert.equal(tree.find(node => node.props.className === 'look-filters')?.props.hidden, true);
  assert.deepEqual(new Set(lookRows(tree).map(node => node.props['data-look-id'])), new Set(storage.saved()));

  flushSync(() => search().props.onChange({ target: { value: creative.name } }));
  assert.equal(lutInput().length, 1, 'LUT import stays available while searching favorites');
  assert.deepEqual(lookRows(tree).map(node => node.props['data-look-id']), [creative.id]);
  search().props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault: noop });
  assert.deepEqual(previews, [{ name: creative.name, look: { id: look.coastalBlue, strength: 37 } }]);
  click(starButton(tree, creative.name));
  assert.deepEqual(storage.saved(), [gold.id, bundled.id]);
  assert.equal(previews.length, 1);
  assert.equal(lookRows(tree).length, 0);
  click(tree.find(node => node.type === 'button' && node.props.children === '전체 룩')!);
  assert.equal(search().props.value, gold.name);
  assert.equal(category().props.value, 'negative');
  click(favoritesButton(tree));
  assert.equal(search().props.value, '');
  assert.deepEqual(new Set(lookRows(tree).map(node => node.props['data-look-id'])), new Set(storage.saved()));
});

test('가져온 LUT는 다른 사진에서도 선택할 수 있고 미연결 즐겨찾기는 다시 연결을 표시한다', t => {
  const offline = { name: '휴면.cube', sha256: 'a'.repeat(64) };
  const reference = { name: '현상.cube', sha256: 'b'.repeat(64) };
  const storage = favoriteStorage(t, JSON.stringify([offline, { name: '잘못된.cube', sha256: 'bad' }]));
  externalLut.registerPortableLuts([{ sha256: reference.sha256, file: new File(['test fixture'], reference.name) }]);
  let cube: externalLut.ExternalLutReference | undefined = { ...reference, strength: 42 };
  let precision = true;
  let tree: Node[] = [];
  const previews: unknown[] = [];
  const redraw = mountProbe(t, () => {
    tree = nodes(LookControls({ cube, importCube: precision ? async () => {} : undefined, update: noop, preview: value => previews.push(value) }));
    return null;
  });
  click(starButton(tree, reference.name));
  assert.deepEqual(storage.saved(), [offline, reference]);
  assert.deepEqual(previews, []);
  cube = undefined;
  redraw();
  click(favoritesButton(tree));
  const row = (name: string) => lookRows(tree).find(node => node.props['aria-label'] === name)!;
  assert.equal(starButton(tree, reference.name).props['aria-pressed'], true);
  assert.equal(row(offline.name).props.disabled, true);
  assert.match(row(offline.name).props['aria-description'], /다시 연결 필요/);
  const search = () => tree.find(node => node.props.type === 'search')!;
  flushSync(() => search().props.onChange({ target: { value: offline.name } }));
  search().props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault: noop });
  assert.deepEqual(previews, []);
  assert.ok(tree.find(node => node.props.type === 'file'));
  externalLut.registerPortableLuts([{ sha256: offline.sha256, file: new File(['test fixture'], offline.name) }]);
  redraw();
  search().props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault: noop });
  assert.deepEqual(previews, [{ name: offline.name, look: { ...offline, strength: 100 } }]);
  flushSync(() => search().props.onChange({ target: { value: '' } }));
  click(row(reference.name));
  assert.deepEqual(previews.at(-1), { name: reference.name, look: { ...reference, strength: 100 } });
  precision = false;
  redraw();
  assert.equal(lookRows(tree).length, 0);
  assert.deepEqual(storage.saved(), [offline, reference]);
});

test('즐겨찾기 저장에 실패하면 기존 별 상태를 유지하고 오류를 표시한다', t => {
  const storage = favoriteStorage(t, '{');
  const gold = catalog.builtInFilmLooks.find(item => item.id === look.gold200)!;
  let tree: Node[] = [];
  mountProbe(t, () => { tree = nodes(LookControls({ update: noop })); return null; });
  storage.blocked = true;
  click(starButton(tree, gold.name));
  assert.equal(starButton(tree, gold.name).props['aria-pressed'], false);
  assert.match(tree.find(node => node.props.role === 'alert')!.props.children, /저장하지 못했습니다/);
  storage.blocked = false;
  click(starButton(tree, gold.name));
  assert.equal(starButton(tree, gold.name).props['aria-pressed'], true);
  assert.equal(tree.find(node => node.props.role === 'alert'), undefined);
  assert.deepEqual(storage.saved(), [gold.id]);
});
