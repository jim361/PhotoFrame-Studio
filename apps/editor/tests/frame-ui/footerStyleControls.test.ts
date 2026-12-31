import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { Children, isValidElement } from 'react';
import type { ReactNode, ReactElement } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import * as frameText from '../../src/frameText.ts';
import * as footerLabels from '../../src/frame-ui/footerElementLabels.ts';
import * as previewApi from '../../src/frame-ui/previewCapture.ts';
import * as frameInput from '../../src/frame-ui/useFrameTextInput.ts';
import type { FooterStyleControls } from '../../src/frame-ui/FooterStyleControls.tsx';
import type { FramePercentInput as PercentInput } from '../../src/frame-ui/FramePercentInput.tsx';

const component = { exports: {} as { FooterStyleControls: typeof FooterStyleControls } };
const { outputText } = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/FooterStyleControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
function InstalledCaptionFonts() { return null; }
function FramePercentInput() { return null; }
const modules = {
  'react/jsx-runtime': jsxRuntime, '../frameText.ts': frameText, './footerElementLabels.ts': footerLabels,
  './previewCapture.ts': previewApi,
  './InstalledCaptionFonts': { InstalledCaptionFonts }, './FramePercentInput': { FramePercentInput },
};
compileFunction(outputText, ['require', 'exports'])((id: keyof typeof modules) => modules[id], component.exports);

type Props = Parameters<typeof FooterStyleControls>[0];
const base: Props = {
  custom: false, selected: 'caption', canStyleText: true, showGuides: true, setShowGuides() {},
  moveGroup: [], grouped: false, clearGroup() {}, shortcuts: ['caption', 'logo'], select() {},
  setPosition() {}, defaultColor: '#f4f4f4', logoSize: 100, setLogoSize() {}, restore() {}, applyStyle() {},
};
type Node = ReactElement<Record<string, any>>;
function nodes(root: ReactNode): Node[] {
  return Children.toArray(root).flatMap(node => isValidElement<Record<string, any>>(node) ? [node, ...nodes(node.props.children)] : []);
}
function controls(overrides: Partial<Props> = {}) { return nodes(component.exports.FooterStyleControls({ ...base, ...overrides })); }
function labeled(tree: Node[], label: string) { return tree.find(node => node.props['aria-label'] === label)!; }

test('selecting the palette exposes both axes without text, logo or group controls', () => {
  const positions: unknown[] = [];
  const props = { selected: 'palette', shortcuts: ['palette', 'caption', 'logo'], canStyleText: false,
    custom: true, moveGroup: ['caption', 'logo'], position: { x: .22, y: .91 },
    setPosition: (...change: Parameters<Props['setPosition']>) => positions.push(change) } as const;
  const tree = controls(props);
  assert.equal(tree.find(node => node.type === 'details')?.props.open, true);
  assert.equal(tree.find(node => node.type === 'summary')?.props.children, '팔레트 위치');
  const x = tree.find(node => node.props.label === '팔레트 가로 위치')!;
  const y = tree.find(node => node.props.label === '팔레트 세로 위치')!;
  assert.equal(x.props.value, 22);
  assert.equal(y.props.value, 91);
  x.props.onCommit(0);
  y.props.onCommit(100);
  assert.deepEqual(positions, [['x', 0], ['y', 100]]);
  const pending = controls({ ...props, measuring: true, canMove: { x: false, y: true } });
  assert.equal(pending.find(node => node.props.label === '팔레트 가로 위치')?.props.disabled, true);
  assert.equal(pending.find(node => node.props.label === '팔레트 세로 위치')?.props.readOnly, true);
  assert.ok(tree.some(node => node.type === 'p' && /팔레트.*드래그.*방향키/.test(node.props.children)));
  assert.ok(tree.some(node => node.type === 'p' && /0%.*100%/.test(node.props.children)));
  assert.ok(!tree.some(node => node.props.children === '위치·묶음 초기화'));
  assert.ok(controls({ custom: true }).some(node => node.props.children === '위치·묶음 초기화'));
  for (const label of ['선택한 문구 글꼴', '선택한 로고 크기', '함께 이동할 요소']) assert.equal(labeled(tree, label), undefined);
});

test('the blurred print inspector sets and clears a selected size while inheriting the common font', () => {
  const changes: unknown[] = [];
  const tree = controls({ selected: 'lens', canStyleText: false, canResizeText: true, defaultSize: 110,
    override: { size: 135 }, applyStyle: (key, patch) => changes.push([key, patch]) });
  const range = labeled(tree, '선택한 문구 크기');
  assert.equal(range.props.value, 135);
  range.props.onChange({ target: { value: '170' } });
  tree.find(node => node.props.children === '공통 글자 크기 따르기')!.props.onClick();
  assert.deepEqual(changes, [['lens', { size: 170 }], ['lens', { size: undefined }]]);
  assert.ok(!tree.some(node => node.props['aria-label'] === '선택한 문구 글꼴'));
});

test('color selection and inheritance affect only the selected text element', () => {
  const writes: unknown[] = [];
  const applyStyle: Props['applyStyle'] = (...patch) => writes.push(patch);
  const caption = controls({ applyStyle });
  const mode = labeled(caption, '선택 요소 글자색 방식');
  assert.equal(mode.props.value, 'inherit');
  assert.deepEqual(nodes(mode.props.children).map(option => [option.props.value, option.props.children]),
    [['inherit', '공통 글자색 따르기'], ['custom', '직접 선택']]);
  assert.equal(labeled(caption, '선택 요소 글자색'), undefined);
  mode.props.onChange({ target: { value: 'custom' } });
  const camera = controls({ selected: 'camera', override: { color: '#AABBCC' }, applyStyle });
  const picker = labeled(camera, '선택 요소 글자색');
  assert.equal(picker.props.type, 'color');
  assert.equal(picker.props.value, '#aabbcc');
  picker.props.onChange({ target: { value: '#332211' } });
  const cameraMode = labeled(camera, '선택 요소 글자색 방식');
  assert.equal(cameraMode.props.value, 'custom');
  cameraMode.props.onChange({ target: { value: 'inherit' } });
  const reset = camera.find(node => node.props.children === '이 요소 서식 초기화')!;
  assert.equal(reset.props.disabled, false);
  reset.props.onClick();
  assert.deepEqual(writes, [['caption', { color: '#f4f4f4' }], ['camera', { color: '#332211' }],
    ['camera', { color: undefined }], ['camera', { font: undefined, size: undefined, weight: undefined, color: undefined }]]);
  assert.equal(labeled(controls({ selected: 'logo' }), '선택 요소 글자색 방식'), undefined);
});

test('only an eligible fitted logo offers to apply its configured size', () => {
  let applied = 0;
  const onApplyLogoSize = () => { applied++; };
  const action = (props: Partial<Props>) => controls(props).find(node => node.props.children === '설정한 로고 크기 적용');
  assert.equal(action({ selected: 'logo', sizeFitted: false, onApplyLogoSize }), undefined);
  assert.equal(action({ selected: 'logo', sizeFitted: true }), undefined);
  assert.equal(action({ selected: 'caption', sizeFitted: true, onApplyLogoSize }), undefined);
  const props = { selected: 'logo', sizeFitted: true, onApplyLogoSize } as const;
  const sliderLabel = controls(props).find(node => node.type === 'label' && nodes(node.props.children).some(node => node.type === FramePercentInput))!;
  assert.ok(!nodes(sliderLabel.props.children).some(node => node.type === 'button'));
  action(props)!.props.onClick();
  assert.equal(applied, 1);
});

test('cover contrast applies the recommendation only to the selected title or author on click', () => {
  const writes: unknown[] = [];
  for (const [selected, color] of [['caption', '#000000'], ['author', '#ffffff']] as const) {
    const props: Partial<Props> = { selected, renderedStyle: { weight: 400,
      coverContrast: { currentRatio: 2, recommendation: { color, ratio: 8 } } },
      applyStyle: (...patch) => writes.push(patch) };
    const tree = controls(props);
    assert.equal(tree.find(node => node.props['data-cover-contrast'] === selected)?.props.children, '배경 대비 약 2.0:1 · 낮음');
    const apply = tree.find(node => node.props['data-cover-contrast-apply'] === selected);
    assert.ok(apply);
    assert.equal(writes.length, 0);
    apply.props.onClick();
    assert.deepEqual(writes.splice(0), [[selected, { color }]]);
    for (const changed of [{ measuring: true }, { selected: 'camera' as const }, { renderedStyle: undefined },
      { renderedStyle: { weight: 400, coverContrast: null } }]) {
      assert.ok(!controls({ ...props, ...changed }).some(node => node.props['data-cover-contrast-apply']));
    }
  }
});

test('capture elements distinguish their requested and fitted sizes when a current preview shrinks them', () => {
  const props = { selected: 'film', autoPlaced: true, defaultSize: 125, sizeFitted: true, fittedSize: 0.02 } as const;
  const tree = controls(props);
  assert.ok(tree.some(node => node.type === 'small' && node.props.children === '설정 125% · 실제 <0.1%'));
  assert.ok(tree.some(node => node.type === 'p' && node.props.className === 'control-note' && /촬영 항목을 줄여/.test(node.props.children)));
  const logo = controls({ ...props, selected: 'logo', logoSize: 150, fittedSize: 109.47 });
  assert.ok(logo.some(node => node.type === 'small' && node.props.children === '설정 150% · 실제 109.5%'));
  assert.ok(logo.some(node => node.type === 'p' && node.props.className === 'control-note' && /로고 공간/.test(node.props.children)));
  for (const other of [{ ...props, sizeFitted: false }, { ...props, measuring: true }]) {
    assert.ok(!controls(other).some(node => node.props.role === 'status'));
  }
});

test('font selection exposes the inherited family and only two explicit weights', () => {
  for (const weight of [400, 500, 600, 700]) {
    const writes: unknown[] = [];
    const tree = controls({ renderedStyle: { font: 'windows:맑은 고딕', weight }, applyStyle: (...patch) => writes.push(patch) });
    const font = labeled(tree, '선택한 문구 글꼴');
    assert.equal(font.props.value, 'windows:맑은 고딕');
    const options = nodes(font.props.children);
    assert.deepEqual(options.map(node => node.props.children), ['고딕', '명조', '타자기', '맑은 고딕']);
    assert.equal(labeled(controls(), '선택한 문구 글꼴').props.value, 'sans');
    assert.equal(labeled(controls({ defaultFont: 'serif' }), '선택한 문구 글꼴').props.value, 'serif');
    const weightGroup = labeled(tree, '선택한 요소 굵기');
    const buttons = nodes(weightGroup.props.children).filter(node => node.type === 'button');
    assert.deepEqual(buttons.map(button => button.props.children), ['보통', '굵게']);
    assert.deepEqual(buttons.map(button => button.props['aria-pressed']), [weight === 400, weight === 700]);
    assert.equal(writes.length, 0);
    for (const button of buttons) button.props.onClick();
    assert.deepEqual(writes, [['caption', { weight: 400 }], ['caption', { weight: 700 }]]);
  }
});

test('caption and logo controls expose and clamp the endpoints, and arrange commands preserve general grouping', () => {
  const writes: unknown[] = [];
  const arrange = jsxRuntime.jsx('button', { children: '사진 가운데 정렬' });
  const text = controls({ override: { size: 400 }, sizeFitted: true, fittedSize: 132.25, arrangeTools: arrange,
    toggleGroupMember() {}, applyStyle: (...patch) => writes.push(patch) });
  const [direct, slider] = [text.find(node => node.type === FramePercentInput), labeled(text, '선택한 문구 크기')];
  for (const input of [direct!, slider]) assert.deepEqual([input.props.min, input.props.max, input.props.step, input.props.value], [10, 400, 1, 400]);
  assert.ok(text.some(node => node.type === 'small' && node.props.children === '설정 400% · 실제 132.3%'));
  slider.props.onChange({ target: { value: '405' } });
  direct!.props.onCommit(11);
  assert.equal(labeled(controls({ defaultSize: 327 }), '선택한 문구 크기').props.value, 327);
  const logo = controls({ selected: 'logo', logoSize: 400, setLogoSize: size => writes.push(size) });
  const logoSlider = labeled(logo, '선택한 로고 크기');
  const logoDirect = logo.find(node => node.type === FramePercentInput)!;
  for (const input of [logoDirect, logoSlider]) assert.deepEqual([input.props.min, input.props.max, input.props.step, input.props.value], [10, 400, 1, 400]);
  logoSlider.props.onChange({ target: { value: '4' } });
  logoSlider.props.onChange({ target: { value: 'not a number' } });
  logoDirect.props.onCommit(379.7);
  assert.deepEqual(writes, [['caption', { size: 400 }], ['caption', { size: 11 }], 10, 380]);
  const details = nodes(text.find(node => node.type === 'details')!.props.children);
  assert.ok(details.some(node => node.props.children === '사진 가운데 정렬'));
  assert.ok(details.some(node => node.props.children === '함께 이동할 묶음에 추가'));
  assert.ok(details.every(node => node.props['aria-label'] !== '카메라·필름 함께 이동'));
});

test('direct size drafts commit whole percents on blur or save and reject an empty value', () => {
  const compiled = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/FramePercentInput.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const target = { valueAsNumber: NaN } as HTMLInputElement;
  const loaded = { exports: {} as { FramePercentInput: typeof PercentInput } };
  let draft: string | undefined;
  let cleanup: (() => void) | undefined;
  const modules = {
    'react/jsx-runtime': jsxRuntime, './useFrameTextInput.ts': frameInput,
    react: {
      useState: () => [draft, (value: string | undefined) => { draft = value; }],
      useRef: () => ({ current: target }),
      useLayoutEffect: (effect: () => (() => void) | undefined) => { cleanup?.(); cleanup = effect(); },
    },
    'react-dom': { flushSync: (commit: () => void) => commit() },
  };
  compileFunction(compiled, ['require', 'exports'])((id: keyof typeof modules) => modules[id], loaded.exports);
  const writes: number[] = [];
  const input = () => loaded.exports.FramePercentInput({
    label: '크기', min: 10, max: 400, step: 1, value: 125.25, onCommit: value => writes.push(value),
  }).props;
  const type = (value: string, number: number) => {
    target.valueAsNumber = number;
    input().onChange({ target: { value } });
    return input();
  };
  assert.equal(input().value, 125.25);
  type('', NaN);
  assert.equal(frameInput.finishFrameInputForSave(target), 'invalid');
  assert.deepEqual(writes, []);
  type('390.6', 390.6);
  assert.equal(frameInput.finishFrameInputForSave(target), 'ready');
  type('2', 2).onBlur({ target });
  type('500', 500).onBlur({ target });
  assert.deepEqual(writes, [391, 10, 400]);
});
