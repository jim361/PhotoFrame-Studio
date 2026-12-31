import './mockLogos.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as textApi from '../../src/frameText.ts';
import * as settingsApi from '../../src/frame-ui/settings.ts';
import * as contentApi from '../../src/frame-ui/content.ts';
import * as brandApi from '../../src/frame-ui/brandCatalog.ts';
import * as captureApi from '../../src/frame-ui/captureDetails.ts';
import * as captureValuesApi from '../../src/frame-ui/captureValues.ts';
import * as textInputApi from '../../src/frame-ui/useFrameTextInput.ts';
import * as metadataApi from '../../src/frame-ui/metadataOverrides.ts';
import * as layoutApi from '../../src/frame-ui/layoutControls.ts';
import * as footerLabels from '../../src/frame-ui/footerElementLabels.ts';
import * as previewApi from '../../src/frame-ui/previewCapture.ts';
import * as rendererApi from '../../src/frame-ui/renderer.ts';
import * as studioApi from '../../src/frame-ui/studio.ts';
import type { FrameView } from '../../src/frame-ui/DesignControls';
import type { DesignFrameSettings, DesignMetadata, FrameDesign } from '../../src/frame-ui/settings';

const compiled = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/DesignControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const require = createRequire(import.meta.url), loaded = { exports: {} };
const metadataLoaded = { exports: {} };
const metadataCompiled = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/MetadataInput.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const modules: Record<string, unknown> = { './LocalLogoLibrary': { LocalLogoLibrary: () => null }, '../frameText': textApi, './settings': settingsApi, './content': contentApi, './brandCatalog': brandApi, './captureDetails': captureApi, './useFrameTextInput': textInputApi, './layoutControls': layoutApi, './metadataOverrides': metadataApi };
modules['./renderer'] = rendererApi;
modules['./captureValues'] = captureValuesApi;
modules['./footerElementLabels'] = footerLabels;
modules['./previewCapture'] = previewApi;
const PaletteControls = () => null;
modules['./PaletteControls'] = { PaletteControls };
modules['./studio'] = studioApi;
new vm.Script(`(function(require, module, exports) { ${metadataCompiled}\n})`).runInThisContext()((id: string) => modules[id.replace(/\.ts$/, '')] ?? require(id), metadataLoaded, metadataLoaded.exports);
modules['./MetadataInput'] = metadataLoaded.exports;
const percentLoaded = { exports: {} };
const percentCompiled = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/FramePercentInput.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
vm.compileFunction(percentCompiled, ['require', 'exports'])((id: string) => id === './useFrameTextInput.ts' ? textInputApi : require(id), percentLoaded.exports);
modules['./FramePercentInput'] = percentLoaded.exports;
new vm.Script(`(function(require, module, exports) { ${compiled}\n})`, { filename: 'DesignControls.test.cjs' })
  .runInThisContext()((id: string) => modules[id.replace(/\.ts$/, '')] ?? require(id), loaded, loaded.exports);
const { DesignControls } = loaded.exports as { DesignControls: typeof import('../../src/frame-ui/DesignControls').DesignControls };

type Element = React.ReactElement<Record<string, any>>;
function elements(node: React.ReactNode): Element[] {
  const result: Element[] = [];
  React.Children.forEach(node, child => {
    if (React.isValidElement<Record<string, any>>(child)) result.push(child, ...elements(child.props.children));
  });
  return result;
}
function textOf(node: React.ReactNode): string {
  return React.Children.toArray(node).map(child => React.isValidElement<Record<string, any>>(child)
    ? textOf(child.props.children) : typeof child === 'string' || typeof child === 'number' ? String(child) : '').join('');
}
const edit: DesignFrameSettings = { frame: 'split-signature', frameWidth: 6, caption: '빛이 머문 오후', captionFont: 'mono',
  captionAlign: 'right', captionSize: 150, filmName: 'Portra 400', captureFields: ['camera'],
  frameDesign: { author: '김사진', logo: 'auto', fields: ['lens', 'iso', 'camera'], positionX: .2 } };
const metadata: DesignMetadata = { status: 'present', camera: 'FUJIFILM X-T50', lens: 'XF33mmF1.4 R LM WR',
  date: '2024.09.07 14:39', settings: 'f/16 · 1/100s · ISO 125 · 33mm',
  details: { make: 'FUJIFILM', model: 'X-T50', iso: 125, focalLength: 33, focalLength35mm: 50,
    fNumber: 16, exposureTime: .01, dateTime: '2024:09:07 14:39:51' } };
function render(value: DesignFrameSettings = structuredClone(edit), ...sources: [DesignMetadata?, { width: number; height: number }?, FrameView?]) {
  const info = sources.length ? sources[0] : metadata;
  const patches: Partial<DesignFrameSettings>[] = [];
  let tree: React.ReactNode;
  function Probe() {
    tree = DesignControls({ edit: value, metadata: info, photoSize: sources[1], view: sources[2] ?? 'content', viewId: 'frame',
      update: patch => patches.push(patch) });
    return tree;
  }
  const html = renderToStaticMarkup(React.createElement(Probe));
  return { elements: elements(tree), patches, html };
}
type Rendered = ReturnType<typeof render>;
function control(ui: Rendered, name: string): Element {
  const matches = ui.elements.filter(node => node.props['aria-label'] === name);
  assert.equal(matches.length, 1, `expected one ${name}`);
  return matches[0];
}
function button(ui: Rendered, name: string): Element {
  const matches = ui.elements.filter(node => node.type === 'button' && (node.props['aria-label'] ?? textOf(node.props.children)) === name);
  assert.equal(matches.length, 1, `expected one ${name}`);
  return matches[0];
}
function apply(ui: Rendered, before: DesignFrameSettings = edit) { return { ...before, ...ui.patches.at(-1) }; }

test('palette is optional on existing and new frames and does not change the selected shooting fields', () => {
  for (const frame of ['white', 'split-signature', 'magazine', ...settingsApi.socialFrames] as const) {
    const before = { ...edit, frame };
    const ui = render(before);
    const palette = control(ui, '컬러 팔레트');
    assert.equal(palette.props.value, 'off');
    for (const value of ['chips', 'strip']) {
      palette.props.onChange({ target: { value } });
      const next = apply(ui, before);
      assert.deepEqual(next, { ...before, frameDesign: { ...before.frameDesign, palette: value } });
      const enabled = render(next);
      control(enabled, '컬러 팔레트').props.onChange({ target: { value: 'off' } });
      assert.deepEqual(apply(enabled, next), before);
    }
  }
});

test('palette options mount only for an enabled palette in the text and logo tab', () => {
  const areas = [
    ['white', '하단 촬영 정보 여백 안의 팔레트 위치'],
    ['vertical-band', '띠지 안의 팔레트 위치'],
    ['magazine', '팔레트를 켜면 표지 하단에 여백이 생깁니다. 배치 탭에서'],
  ] as const;
  for (const [frame, area] of areas) {
    const before = { ...edit, frame };
    const off = render(before);
    assert.ok(!off.html.includes(area));
    assert.ok(!off.elements.some(node => node.type === PaletteControls));
    const enabled = { ...before, frameDesign: { ...before.frameDesign, palette: 'chips' as const } };
    const on = render(enabled);
    assert.ok(on.html.includes(area));
    assert.doesNotMatch(on.html, /사진마다 대표색 5개/);
    const palette = on.elements.find(node => node.type === PaletteControls)!;
    assert.equal(palette.props.edit, enabled);
    const content = on.elements.find(node => node.props['data-frame-view'] === 'content')!;
    assert.ok(elements(content.props.children).includes(palette));
    for (const view of ['shape', 'output'] as const) {
      assert.ok(!render(enabled, metadata, undefined, view).elements.some(node => node.type === PaletteControls));
    }
  }
});

test('a background preset replaces the current custom paper color and keeps other studio options', () => {
  for (const frame of ['white', 'gallery'] as const) {
    const before: DesignFrameSettings = { ...edit, frame, frameDesign: { ...edit.frameDesign, studio: {
      [frame]: { paperColor: '#aabbcc', divider: true }, 'vertical-band': { bandWidth: 21 },
    } } };
    const ui = render(before);
    for (const color of ['화이트', '블랙', '아이보리']) assert.equal(control(ui, `프레임 색 ${color}`).props.checked, false);
    control(ui, '프레임 색 블랙').props.onChange();
    const after = apply(ui, before);
    assert.equal(settingsApi.frameBackgroundColor(after), settingsApi.frameBackgrounds.black);
    assert.deepEqual(after.frameDesign?.studio, { [frame]: { divider: true }, 'vertical-band': { bandWidth: 21 } });
    assert.equal(before.frameDesign?.studio?.[frame]?.paperColor, '#aabbcc');
    assert.equal(control(render(after), '프레임 색 블랙').props.checked, true);
  }
});

test('palette reset only removes the active frame position, while switching it off retains that position', () => {
  const point = { x: .3, y: .6 };
  const before = { ...edit, frame: 'vertical-band' as const, frameDesign: { palette: 'chips' as const,
    palettePositions: { 'vertical-band': point, white: point }, socialPositions: { 'vertical-band': { logo: point } } } };
  const ui = render(before);
  control(ui, '컬러 팔레트').props.onChange({ target: { value: 'off' } });
  assert.deepEqual(apply(ui, before).frameDesign?.palettePositions, before.frameDesign.palettePositions);
  button(ui, '팔레트 위치 초기화').props.onClick();
  assert.deepEqual(apply(ui, before).frameDesign, { ...before.frameDesign, palettePositions: { white: point } });
});

test('the logo picker and position editor use the same percentage without changing other frame settings', () => {
  for (const frame of ['white', 'instant', 'split-signature', 'gallery', 'magazine', ...settingsApi.socialFrames] as const) {
    for (const layoutRevision of [undefined, 1] as const) {
      const before = { ...edit, frame, frameDesign: { layoutRevision, whiteLogo: 'nikon' as const, instantLogo: 'nikon' as const,
        logo: 'nikon' as const, captureBlock: true as const, captureBlockHeights: { white: 45 }, palette: 'strip' as const } };
      const ui = render(before);
      const slider = control(ui, '로고 크기');
      assert.deepEqual([slider.props.min, slider.props.max, slider.props.step], [10, 400, 1]);
      slider.props.onChange({ target: { value: '217' } });
      const result = apply(ui, before);
      assert.equal(settingsApi.frameLogoSize(result), 217);
      assert.equal(result.frameDesign?.captureBlockHeights?.white, 45);
      assert.equal(result.frameDesign?.palette, 'strip');
      assert.equal(control(render(result), '로고 크기').props.value, 217);
      if (settingsApi.isSocialFrame(frame)) assert.ok(!ui.elements.some(node => node.props['data-frame-layout'] !== undefined));
    }
  }
});

test('effective layout hides only inactive photo axes', () => {
  const value: DesignFrameSettings = { ...edit, frame: 'instax-square', frameDesign: { ...edit.frameDesign, fit: 'cover', positionY: .8 } };
  const horizontal = render(value, undefined, { width: 1200, height: 600 });
  assert.equal(control(horizontal, '사진 가로 위치').props.value, .2);
  assert.ok(!horizontal.elements.some(node => node.props['aria-label'] === '사진 세로 위치'));
  assert.ok(horizontal.html.includes('사진이 잘리는 가로 방향'));
  const vertical = render(value, undefined, { width: 600, height: 1200 });
  assert.equal(control(vertical, '사진 세로 위치').props.value, .8);
  assert.ok(!vertical.elements.some(node => node.props['aria-label'] === '사진 가로 위치'));
  const square = render(value, undefined, { width: 600, height: 600 });
  assert.ok(square.html.includes('사진과 창의 비율이 같아'));
  assert.ok(!square.elements.some(node => /사진 [가세]로 위치/.test(node.props['aria-label'] ?? '')));
  assert.deepEqual([horizontal.patches, vertical.patches, square.patches], [[], [], []]);
  assert.equal(value.frameDesign!.positionY, .8);
});

test('design defaults come from designOptions without writing or flattening legacy text choices', () => {
  for (const frame of settingsApi.designedFrames) {
    const value: DesignFrameSettings = { ...edit, frame, frameDesign: undefined }, ui = render(value), defaults = settingsApi.designOptions(value);
    assert.equal(control(ui, '표시할 로고').props.value, defaults.logo);
    for (const field of settingsApi.informationFields) assert.equal(control(ui, `${settingsApi.informationLabels[field]} 표시`).props.checked, defaults.fields.includes(field));
    assert.equal(control(ui, '카메라 표시 이름').props.value, metadata.camera);
    assert.deepEqual(ui.patches, []);
  }
});

test('logo offers auto, none and all thirteen catalog brands; every handler keeps source metadata and other edits', () => {
  const before = structuredClone(edit), source = structuredClone(metadata), ui = render(before, source);
  const selector = control(ui, '표시할 로고'), choices = elements(selector.props.children).filter(node => node.type === 'option');
  assert.deepEqual(choices.map(node => node.props.value), ['auto', 'none', ...brandApi.brandCatalog.map(brand => brand.id)]);
  assert.equal(choices.length, 15);
  assert.equal(choices[0].props.children.join(''), '자동 · FUJIFILM');
  for (const choice of choices) {
    selector.props.onChange({ target: { value: choice.props.value } });
    const patch = ui.patches.at(-1)!;
    assert.deepEqual(patch, { frameDesign: { ...before.frameDesign, logo: choice.props.value } });
    assert.notEqual(patch.frameDesign, before.frameDesign);
    assert.notEqual(patch.frameDesign!.fields, before.frameDesign!.fields);
    assert.equal(apply(ui, before).caption, edit.caption);
    assert.deepEqual(source, metadata);
    assert.deepEqual(before, edit);
  }
  assert.ok(ui.html.includes('원본 정보의 자동 대응: FUJIFILM'));
  assert.ok(render(edit, { status: 'missing' }).html.includes('대응하는 브랜드 없음'));
});

test('all design option handlers emit one immutable nested patch and retain saved arrays', () => {
  const cases: [string, string | number | boolean, Partial<FrameDesign>][] = [
    ['프레임 색 화이트', '', { background: 'white' }], ['프레임 색 블랙', '', { background: 'black' }],
    ['프레임 색 아이보리', '', { background: 'ivory' }], ['글자 색 방식', 'custom', { textColor: '#202020' }],
    ['작가명', '새 작가', { author: '새 작가' }],
    ['카메라 표시 이름', '나의 카메라', { metadataOverrides: { camera: '나의 카메라' } }],
    ['정보 배치', 'compact', { layout: 'compact' }], ['좌우 교환', true, { swapSides: true }],
    ['구분선 표시', false, { separator: false }],
    ['초점거리 기준', 'equivalent', { focalLength: 'equivalent' }], ['날짜 구분자', 'dots', { dateStyle: 'dots' }],
  ];
  for (const [name, value, expected] of cases) {
    const before = structuredClone(edit), ui = render(before);
    control(ui, name).props.onChange({ target: { value, checked: value } });
    assert.deepEqual(ui.patches, [{ frameDesign: { ...edit.frameDesign, ...expected } }], name);
    assert.notEqual(ui.patches[0].frameDesign!.fields, before.frameDesign!.fields);
    ui.patches[0].frameDesign!.fields!.push('date');
    assert.deepEqual(before, edit, `${name} must not mutate the source`);
  }
  const color = render({ ...edit, frameDesign: { ...edit.frameDesign, textColor: '#aabbcc' } });
  control(color, '글자 색').props.onChange({ target: { value: '#112233' } });
  assert.equal(color.patches[0].frameDesign!.textColor, '#112233');
  control(color, '글자 색 방식').props.onChange({ target: { value: 'auto' } });
  assert.equal(color.patches[1].frameDesign!.textColor, 'auto');
});

test('text and logo anchor controls only write the adjusted axis and retain a saved logo size', () => {
  const before = { ...edit, frameDesign: { ...edit.frameDesign, logoSize: 125 } };
  const ui = render(before);
  assert.equal(control(ui, '로고 크기').props.value, 125);
  assert.ok(ui.elements.some(node => Object.hasOwn(node.props, 'data-frame-layout')));
  for (const [label, key] of [
    ['글자 묶음 가로 위치', 'textPositionX'], ['글자 묶음 세로 위치', 'textPositionY'],
    ['로고 가로 위치', 'logoPositionX'], ['로고 세로 위치', 'logoPositionY'],
  ] as const) {
    const slider = control(ui, label);
    assert.equal(slider.props['aria-valuetext'], '프레임 기본 위치');
    slider.props.onChange({ target: { value: '.8' } });
    const adjusted = apply(ui, before);
    assert.deepEqual(adjusted.frameDesign, { ...before.frameDesign, [key]: .8 });
    assert.equal(control(render(adjusted), label).props.value, .8);
  }
});

test('option ranges, direct-input limits and automatic source labels are explicit', () => {
  const ui = render();
  assert.equal(control(ui, '작가명').props.maxLength, 60);
  assert.equal(control(ui, '카메라 표시 이름').props.maxLength, 100);
  assert.equal(control(ui, '카메라 표시 이름').props.value, metadata.camera);
  assert.ok(ui.html.includes('EXIF 자동 입력'));
  assert.equal(control(ui, '작가명').props.placeholder, '예: 김하늘');
  const customFooter = render({ ...edit, frameDesign: { ...edit.frameDesign, footerLayout: {} } });
  assert.equal(control(customFooter, '아이디').props.placeholder, '예: photo_id');
  assert.equal(control(customFooter, '아이디').props.value, edit.frameDesign!.author);
  assert.equal(control(render({ ...edit, frameDesign: { logo: 'none' } }), '표시할 로고').props.value, 'none');
  assert.equal(render({ ...edit, frameDesign: { logo: 'none' } }).elements.some(node => node.props['aria-label'] === '로고 크기'), false);
});

test('instant photo fitting explains cover cropping and fixed proportions and preserves the correction crop', () => {
  for (const frame of settingsApi.designedFrames.filter(settingsApi.isInstantFrame)) {
    const before = { ...edit, frame, crop: { x: .2, y: .1 }, frameDesign: { ...edit.frameDesign, fit: 'contain' as const } };
    const saved = structuredClone(before), ui = render(before);
    assert.ok(ui.html.includes('사진 창 비율은 고정됩니다'));
    assert.ok(ui.html.includes('영역 채우기 · 사진 일부 잘림'));
    assert.equal(ui.elements.some(node => node.props['aria-label'] === '사진 가로 위치'), false);
    control(ui, '사진 배치').props.onChange({ target: { value: 'cover' } });
    assert.deepEqual(ui.patches.at(-1), { frameDesign: { ...before.frameDesign, fit: 'cover' } });
    const covering = apply(ui, before), coverUi = render(covering);
    for (const [name, value, expected] of [['사진 가로 위치', '0', { positionX: 0 }], ['사진 세로 위치', '1', { positionY: 1 }]] as const) {
      control(coverUi, name).props.onChange({ target: { value } });
      assert.deepEqual(coverUi.patches.at(-1), { frameDesign: { ...covering.frameDesign, ...expected } });
      assert.equal(({ ...before, ...coverUi.patches.at(-1) }).crop, before.crop);
    }
    for (const name of ['사진 가로 위치', '사진 세로 위치']) {
      const position = control(coverUi, name);
      assert.equal(position.props.min, 0); assert.equal(position.props.max, 1); assert.equal(position.props.step, .01);
    }
    assert.deepEqual(before, saved);
    assert.ok(render({ ...before, frameDesign: { ...before.frameDesign, fit: 'cover' } }).html.includes('창 밖으로 나간 사진은 잘립니다'));
  }
  for (const frame of ['exif-bar', 'split-signature', 'gallery'] as const) {
    const ui = render({ ...edit, frame });
    assert.equal(ui.elements.some(node => node.props['aria-label'] === '사진 배치'), false);
    assert.equal(ui.elements.some(node => node.props['aria-label'] === '정보 배치'), frame === 'split-signature');
  }
});

test('nine independent information fields append, remove and clear without changing legacy selections', () => {
  const before = structuredClone(edit), ui = render(before);
  const informationLabels = settingsApi.informationFields.map(field => `${settingsApi.informationLabels[field]} 표시`);
  assert.equal(ui.elements.filter(node => node.type === 'input' && node.props.type === 'checkbox'
    && informationLabels.includes(node.props['aria-label'])).length, 9);
  button(ui, '있는 정보 모두 선택').props.onClick();
  const expected = ['lens', 'iso', 'camera', ...settingsApi.informationFields.filter(field => !edit.frameDesign!.fields!.includes(field))];
  assert.deepEqual(ui.patches[0].frameDesign!.fields, expected);
  const all = render(apply(ui));
  assert.equal(button(all, '있는 정보 모두 선택').props.disabled, true);
  button(all, '촬영 정보 선택 해제').props.onClick();
  assert.deepEqual(all.patches[0].frameDesign!.fields, []);
  const emptyValue = apply(all, apply(ui)), empty = render(emptyValue);
  assert.equal(button(empty, '촬영 정보 선택 해제').props.disabled, true);
  for (const field of settingsApi.informationFields) {
    const single = render(emptyValue);
    control(single, `${settingsApi.informationLabels[field]} 표시`).props.onChange({ target: { checked: true } });
    assert.deepEqual(single.patches[0].frameDesign!.fields, [field]);
    const selected = render(apply(single, emptyValue));
    control(selected, `${settingsApi.informationLabels[field]} 표시`).props.onChange({ target: { checked: false } });
    assert.deepEqual(selected.patches[0].frameDesign!.fields, []);
  }
  assert.deepEqual(before, edit);
  assert.deepEqual(emptyValue.captureFields, edit.captureFields);
});

test('missing, unreadable and absent metadata keep saved fields removable and suppress unselected missing fields', () => {
  for (const status of ['absent', 'missing', 'unreadable'] as const) {
    const value = { ...edit, filmName: '', frameDesign: { fields: ['lens', 'iso'] as FrameDesign['fields'] } };
    const info: DesignMetadata | undefined = status === 'absent' ? undefined : { status };
    const ui = render(value, info);
    assert.equal(button(ui, '있는 정보 모두 선택').props.disabled, true);
    for (const field of settingsApi.informationFields) {
      const item = control(ui, `${settingsApi.informationLabels[field]} 표시`), selected = value.frameDesign.fields!.includes(field);
      assert.equal(item.props.checked, selected); assert.equal(item.props.disabled, !selected);
    }
    assert.ok(ui.html.includes('정보 없음 · 선택은 보관 중'));
    control(ui, '렌즈 표시').props.onChange({ target: { checked: false } });
    assert.deepEqual(ui.patches[0].frameDesign!.fields, ['iso']);
    assert.equal(contentApi.frameContent(value, info).settings, '');
  }
});

test('legacy one-line settings and missing equivalent focal length expose content warnings', () => {
  const { details: _, ...legacy } = metadata;
  const value = { ...edit, frameDesign: undefined }, ui = render(value, legacy), content = contentApi.frameContent(value, legacy);
  for (const warning of content.warnings) assert.ok(ui.html.includes(warning));
  assert.ok(ui.html.includes(legacy.settings!));
  assert.equal(control(ui, 'ISO 표시').props.checked, true);
  assert.equal(control(ui, 'ISO 표시').props.disabled, false);
  const equivalent = { ...edit, frameDesign: { fields: ['focalLength'] as FrameDesign['fields'], focalLength: 'equivalent' as const } };
  const missing = render(equivalent, { ...metadata, details: { focalLength: 33 } });
  assert.ok(missing.html.includes('확인된 35mm 환산 초점거리가 없어'));
  assert.equal(contentApi.frameContent(equivalent, { ...metadata, details: { focalLength: 33 } }).settings, '');
});

test('legacy summary can be shown, hidden and restored across all seven frames without parsing or changing saved edits', () => {
  const numeric = ['iso', 'focalLength', 'aperture', 'shutter'] as const;
  const source: DesignMetadata = { status: 'present', settings: '기존 그대로 · ISO? 125 / 33mm / f16 / 1/100s' };
  const sourceBefore = structuredClone(source);
  for (const frame of settingsApi.designedFrames) {
    const before: DesignFrameSettings = { ...structuredClone(edit), frame };
    const saved = structuredClone(before), ui = render(before, source);
    const toggle = control(ui, '이전 촬영값 요약 표시');
    assert.equal(toggle.props.checked, false, 'partial selections must not claim a visible summary');
    assert.ok(ui.html.includes('개별 값으로 나누어 선택할 수 없습니다'));
    assert.ok(ui.html.includes('한 줄 요약으로만 보관'));
    assert.ok(ui.html.includes('선택한 3개 중 0개'));
    assert.equal(settingsApi.designOptions(before).fields.includes('iso'), true);
    assert.deepEqual(contentApi.availableInformation(before, source), ['film']);
    toggle.props.onChange({ target: { checked: true } });
    const shownValue = apply(ui, before), shown = render(shownValue, source);
    assert.deepEqual(ui.patches, [{ frameDesign: { ...before.frameDesign,
      fields: ['lens', 'iso', 'camera', 'focalLength', 'aperture', 'shutter'], focalLength: 'actual' } }]);
    assert.notEqual(shownValue.frameDesign!.fields, before.frameDesign!.fields);
    assert.equal(control(shown, '이전 촬영값 요약 표시').props.checked, true);
    assert.equal(contentApi.frameContent(shownValue, source).settings, source.settings);
    assert.ok(shown.html.includes('표시 중'));
    assert.deepEqual(contentApi.availableInformation(shownValue, source), ['film'], 'summary is never individual EXIF');
    for (const field of numeric) {
      const checkbox = control(shown, `${settingsApi.informationLabels[field]} 표시`);
      assert.equal(checkbox.props.checked, true);
      assert.equal(checkbox.props.disabled, false, 'saved unknown selections remain removable');
      const description = shown.elements.find(node => node.props.id === checkbox.props['aria-describedby'])!;
      assert.ok(textOf(description.props.children).includes('개별 값 없음'));
    }
    control(shown, 'ISO 표시').props.onChange({ target: { checked: false } });
    const partialValue = apply(shown, shownValue), partial = render(partialValue, source);
    assert.equal(control(partial, '이전 촬영값 요약 표시').props.checked, false);
    assert.equal(control(partial, 'ISO 표시').props.disabled, true);
    assert.equal(contentApi.frameContent(partialValue, source).settings, '');
    const missing = control(partial, 'ISO 표시');
    const reason = partial.elements.find(node => node.props.id === missing.props['aria-describedby'])!;
    assert.ok(textOf(reason.props.children).includes('요약 스위치로 함께 표시'));
    control(partial, '이전 촬영값 요약 표시').props.onChange({ target: { checked: true } });
    const restoredValue = apply(partial, partialValue), restored = render(restoredValue, source);
    assert.equal(contentApi.frameContent(restoredValue, source).settings, source.settings);
    assert.equal(new Set(restoredValue.frameDesign!.fields).size, restoredValue.frameDesign!.fields!.length);
    control(restored, '이전 촬영값 요약 표시').props.onChange({ target: { checked: false } });
    const hiddenValue = apply(restored, restoredValue), hidden = render(hiddenValue, source);
    assert.deepEqual(hiddenValue.frameDesign!.fields, ['lens', 'camera']);
    assert.equal(contentApi.frameContent(hiddenValue, source).settings, '');
    assert.equal(control(hidden, '이전 촬영값 요약 표시').props.checked, false);
    control(hidden, '이전 촬영값 요약 표시').props.onChange({ target: { checked: true } });
    assert.equal(contentApi.frameContent(apply(hidden, hiddenValue), source).settings, source.settings);
    assert.deepEqual(before, saved);
    assert.deepEqual(source, sourceBefore);
    assert.equal(hiddenValue.caption, before.caption);
    assert.equal(hiddenValue.filmName, before.filmName);
    assert.equal(hiddenValue.frameDesign!.author, before.frameDesign!.author);
    assert.equal(hiddenValue.frameDesign!.logo, before.frameDesign!.logo);
    assert.deepEqual(hiddenValue.captureFields, before.captureFields);
  }
});

test('legacy summary recovers from empty or equivalent selections and stays independent of select-all and clear', () => {
  const source: DesignMetadata = { status: 'present', settings: metadata.settings, camera: metadata.camera };
  for (const fields of [[], ['iso'], ['shutter', 'camera', 'iso', 'aperture', 'focalLength']] as FrameDesign['fields'][]) {
    const before: DesignFrameSettings = { ...edit, frameDesign: { ...edit.frameDesign, fields, focalLength: 'equivalent' } };
    const ui = render(before, source);
    assert.equal(control(ui, '이전 촬영값 요약 표시').props.checked, false);
    assert.ok(ui.html.includes('초점거리 기준은 실제 값으로 돌아가며'));
    control(ui, '이전 촬영값 요약 표시').props.onChange({ target: { checked: true } });
    const shownValue = apply(ui, before), shown = render(shownValue, source);
    assert.equal(shownValue.frameDesign!.focalLength, 'actual');
    assert.equal(control(shown, '이전 촬영값 요약 표시').props.checked, true);
    assert.equal(contentApi.frameContent(shownValue, source).settings, source.settings);
    button(shown, '촬영 정보 선택 해제').props.onClick();
    const clearedValue = apply(shown, shownValue), cleared = render(clearedValue, source);
    assert.deepEqual(clearedValue.frameDesign!.fields, []);
    assert.equal(control(cleared, '이전 촬영값 요약 표시').props.checked, false);
    button(cleared, '있는 정보 모두 선택').props.onClick();
    assert.deepEqual(cleared.patches[0].frameDesign!.fields, ['camera', 'film'], 'select-all never fabricates numeric values');
    control(cleared, '이전 촬영값 요약 표시').props.onChange({ target: { checked: true } });
    assert.equal(contentApi.frameContent(apply(cleared, clearedValue), source).settings, source.settings);
  }
});

test('structured numeric data never gets the legacy-only summary control even when the chosen focal basis is missing', () => {
  for (const details of [{ iso: 125 }, { fNumber: 16 }, { exposureTime: .01 }, { focalLength: 33 }, { focalLength35mm: 50 }]) {
    for (const focalLength of ['actual', 'equivalent'] as const) {
      const value = { ...edit, frameDesign: { ...edit.frameDesign, focalLength } };
      const ui = render(value, { status: 'present', settings: metadata.settings, details });
      assert.equal(ui.elements.some(node => node.props['aria-label'] === '이전 촬영값 요약 표시'), false);
      assert.equal(ui.html.includes('한 줄 요약으로만 보관'), false);
    }
  }
});

test('genuinely empty metadata has no summary toggle or invented camera and numeric values', () => {
  const before: DesignFrameSettings = { frame: 'split-signature', frameWidth: 6, caption: '', frameDesign: { logo: 'auto' } };
  for (const source of [undefined, { status: 'missing' }, { status: 'unreadable' }, { status: 'present' }, { status: 'present', settings: '' },
    { status: 'present', settings: '   ' }] as (DesignMetadata | undefined)[]) {
    const ui = render(before, source);
    assert.equal(ui.elements.some(node => node.props['aria-label'] === '이전 촬영값 요약 표시'), false);
    assert.deepEqual(contentApi.availableInformation(before, source), []);
    assert.ok(ui.html.includes('선택한 8개 중 0개'));
    assert.ok(ui.html.includes('카메라 정보 없음'));
    assert.ok(ui.html.includes('대응하는 브랜드 없음'));
    assert.equal(button(ui, '있는 정보 모두 선택').props.disabled, true);
    for (const field of settingsApi.informationFields) {
      const checkbox = control(ui, `${settingsApi.informationLabels[field]} 표시`);
      assert.equal(checkbox.props.checked, field !== 'film');
      assert.equal(checkbox.props.disabled, field === 'film');
    }
    button(ui, '촬영 정보 선택 해제').props.onClick();
    const cleared = render(apply(ui, before), source);
    assert.ok(settingsApi.informationFields.every(field => control(cleared, `${settingsApi.informationLabels[field]} 표시`).props.disabled));
    assert.equal(button(cleared, '촬영 정보 선택 해제').props.disabled, true);
    if (!source) assert.ok(ui.html.includes('이 작업에 보관된 촬영 정보가 없습니다'));
    if (source?.status === 'missing') assert.ok(ui.html.includes('이 파일에는 표시할 촬영 정보가 없습니다'));
    if (source?.status === 'unreadable') assert.ok(ui.html.includes('이 파일의 촬영 정보를 읽지 못했습니다'));
  }
});

test('manual camera and author resolve to frame content without rewriting metadata', () => {
  const ui = render(), source = structuredClone(metadata);
  control(ui, '카메라 표시 이름').props.onChange({ target: { value: '나의 카메라' } });
  const manual = render(apply(ui), source);
  assert.ok(manual.html.includes('나의 카메라'));
  const camera = control(manual, '카메라 표시');
  const description = manual.elements.find(node => node.props.id === camera.props['aria-describedby'])!;
  assert.equal(textOf(description.props.children), '직접 입력');
  assert.deepEqual(source, metadata);
  const author = { ...edit, caption: '', filmName: '', frameDesign: { author: '김사진', fields: [], logo: 'none' as const } };
  assert.equal(control(render(author), '작가명').props.value, '김사진');
  assert.equal(contentApi.frameContent(author, metadata).author, '김사진');
  assert.equal(apply(ui).filmName, edit.filmName);
});

test('name shortcuts change only information and logo, and promise name-only output only when possible', () => {
  const before = { ...edit, frameDesign: { ...edit.frameDesign, cameraLabel: '내 카메라' }, exposure: 1 };
  const source = structuredClone(metadata), saved = structuredClone(before), ui = render(before, source);
  button(ui, '작가명과 문구').props.onClick();
  assert.deepEqual(ui.patches.at(-1), { frameDesign: { ...before.frameDesign, fields: [], logo: 'none' } });
  button(ui, '카메라명과 기존 문구').props.onClick();
  assert.deepEqual(ui.patches.at(-1), { frameDesign: { ...before.frameDesign, fields: ['camera'], logo: 'none' } });
  assert.equal(contentApi.frameContent(apply(ui, before), source).caption, edit.caption);
  assert.equal(contentApi.frameContent(apply(ui, before), source).author, before.frameDesign.author);
  assert.deepEqual(before, saved);
  assert.deepEqual(source, metadata);

  const authorOnly = { ...before, caption: '' };
  const author = render(authorOnly, undefined);
  button(author, '작가명만').props.onClick();
  const cameraOnly = { ...authorOnly, frameDesign: { ...authorOnly.frameDesign, author: '' } };
  const camera = render(cameraOnly, undefined);
  button(camera, '카메라명만').props.onClick();
  for (const [current, after, expected] of [[authorOnly, apply(author, authorOnly), '김사진'],
    [cameraOnly, apply(camera, cameraOnly), '내 카메라']] as const) {
    const { caption, author, camera, lens, settings, dateTime } = contentApi.frameContent(after);
    assert.deepEqual([caption, author, camera, lens, settings, dateTime].filter(Boolean), [expected]);
    assert.equal(after.frameDesign!.logo, 'none');
    assert.equal(after.frameDesign!.cameraLabel, current.frameDesign.cameraLabel);
  }
});

test('manual camera without EXIF stays hidden until shown without losing its value', () => {
  const before: DesignFrameSettings = { frame: 'instax-square', frameWidth: 6, caption: '', frameDesign: { fields: ['date'], logo: 'auto' } };
  const ui = render(before, undefined);
  control(ui, '카메라 표시 이름').props.onChange({ target: { value: '손으로 적은 카메라' } });
  const entered = apply(ui, before);
  assert.equal(contentApi.frameContent(entered).camera, '');
  assert.equal(entered.frameDesign?.metadataOverrides?.camera, '손으로 적은 카메라');
  assert.deepEqual(entered.frameDesign!.fields, ['date']);
  const typed = { ...entered, frameDesign: { ...entered.frameDesign, fields: ['date'] as FrameDesign['fields'] } };
  const hidden = render(typed, undefined);
  assert.ok(hidden.html.includes('입력한 이름은 현재 숨겨져 있습니다'));
  const input = control(hidden, '카메라 표시 이름');
  let focused = false;
  input.props.ref.current = { focus: () => { focused = true; } };
  button(hidden, '카메라명 표시').props.onClick();
  assert.equal(focused, true);
  const shown = apply(hidden, typed);
  assert.deepEqual(shown.frameDesign, { ...typed.frameDesign, fields: ['date', 'camera'] });
  assert.equal(contentApi.frameContent(shown).camera, '손으로 적은 카메라');
  assert.ok(!render(shown, undefined).html.includes('입력한 이름은 현재 숨겨져 있습니다'));
});

test('color contrast compares displayed text with the actual frame background and recovery is opt-in', () => {
  for (const [background, color] of Object.entries(settingsApi.frameBackgrounds)) {
    const before: DesignFrameSettings = { ...edit, frameDesign: { ...edit.frameDesign,
      background: background as FrameDesign['background'], textColor: color } };
    const ui = render(before);
    assert.ok(ui.html.includes('읽기 어려울 수 있습니다'));
    assert.deepEqual(ui.patches, []);
    assert.equal(control(ui, '글자 색').props.value, color);
    let focused = false;
    control(ui, '글자 색 방식').props.ref.current = { focus: () => { focused = true; } };
    button(ui, '글자 색 자동으로 복구').props.onClick();
    assert.equal(focused, true);
    assert.deepEqual(ui.patches.at(-1), { frameDesign: { ...before.frameDesign, textColor: 'auto' } });
    assert.ok(!render(apply(ui, before)).html.includes('읽기 어려울 수 있습니다'));
    const empty = render({ ...before, caption: ' ', frameDesign: { ...before.frameDesign, author: '', fields: [] } });
    assert.ok(!empty.html.includes('읽기 어려울 수 있습니다'));
  }
});

test('the capture tab exposes all three roll inputs without opening advanced controls', () => {
  const before = { ...edit, frameDesign: { ...edit.frameDesign, fields: ['date', 'focalLength'] as FrameDesign['fields'] } };
  const ui = render(before, undefined, undefined, 'capture');
  const roll = ui.elements.find(node => node.type === 'section' && node.props['data-frame-roll'])!;
  const content = ui.elements.find(node => node.props['data-frame-view'] === 'capture')!;
  assert.equal(ui.elements.find(node => node.props['data-frame-view'] === 'content')!.props.hidden, true);
  const capture = elements(content.props.children).find(node => node.props['aria-label'] === '촬영 정보')!;
  const captureDetails = elements(capture.props.children).find(node => node.type === 'details'
    && elements(node.props.children).some(child => child.type === 'summary' && child.props.children === '촬영 정보 세부 설정'))!;
  assert.equal(content.props.hidden, false);
  assert.ok(elements(capture.props.children).includes(roll));
  assert.equal(captureDetails.props.open, undefined);
  assert.ok(!elements(captureDetails.props.children).includes(roll));
  for (const name of ['카메라 표시 이름', '원필름 이름'])
    assert.ok(elements(roll.props.children).includes(control(ui, name)));
  assert.ok(elements(roll.props.children).some(node => node.type === metadataLoaded.exports.MetadataInput && node.props.field === 'lens'));
  assert.ok(!elements(roll.props.children).includes(control(ui, '작가명')));
  assert.match(ui.html, /aria-label="촬영 날짜"/);
  assert.equal(ui.elements.some(node => node.props['aria-label'] === '로고 크기'), false);
  assert.ok(ui.html.includes('로고가 표시되지 않아 크기를 조절할 수 없습니다'));
  assert.equal(control(ui, '날짜 구분자').props.disabled, true);
  assert.equal(control(ui, '초점거리 기준').props.disabled, true);
  const actualCanRestore = render({ ...before, frameDesign: { ...before.frameDesign, focalLength: 'equivalent' } },
    { status: 'present', date: '2024.09.07 14:39', details: { focalLength: 33 } });
  assert.equal(control(actualCanRestore, '초점거리 기준').props.disabled, false);
  assert.equal(control(actualCanRestore, '날짜 구분자').props.disabled, false);
  control(actualCanRestore, '초점거리 기준').props.onChange({ target: { value: 'actual' } });
  assert.equal(contentApi.frameContent(apply(actualCanRestore, before), { status: 'present', details: { focalLength: 33 } }).settings, '33mm');
});

function exerciseDraft(initial: DesignFrameSettings, steps: Array<(ui: Rendered, replace: (edit: DesignFrameSettings) => void) => void>) {
  const patches: Partial<DesignFrameSettings>[] = [];
  let value = initial, step = 0;
  function Probe() {
    const [, refresh] = React.useReducer((count: number) => count + 1, 0);
    const tree = DesignControls({ edit: value, metadata, view: 'content', viewId: 'frame', update: patch => patches.push(patch) });
    const action = steps[step++];
    if (action) {
      action({ elements: elements(tree), patches, html: '' }, next => { value = next; });
      refresh();
    }
    return tree;
  }
  renderToStaticMarkup(React.createElement(Probe));
  assert.equal(step, steps.length + 1);
}

test('forbidden pasted characters remain editable, with a linked error and explicit recovery', () => {
  for (const [label, field, recovery] of [['작가명', 'author', '작가명의 제어 문자 제거'],
    ['카메라 표시 이름', 'cameraLabel', '카메라명의 제어 문자 제거']] as const) {
    const before = structuredClone(edit);
    const invalid = '김\u200B사진\u0007';
    exerciseDraft(before, [
      ui => control(ui, label).props.onChange({ target: { value: invalid } }),
      ui => {
        const { props } = control(ui, label);
        assert.equal(props.value, invalid);
        assert.equal(props['aria-invalid'], true);
        const description = ui.elements.find(node => node.props.role === 'status'
          && props['aria-describedby'].split(' ').includes(node.props.id))!;
        assert.ok(textOf(description.props.children).includes('보이지 않는 제어 문자'));
        assert.deepEqual(ui.patches, []);
        let focused = false;
        props.ref.current = { focus: () => { focused = true; } };
        button(ui, recovery).props.onClick();
        assert.equal(focused, true);
        assert.deepEqual(ui.patches, field === 'author' ? [] : [{ frameDesign: { ...before.frameDesign, metadataOverrides: { camera: '김사진' } } }]);
      },
      (ui, replace) => {
        const after = apply(ui, before);
        assert.equal(settingsApi.validFrameDesign(after.frameDesign), true);
        replace(after);
      },
      ui => {
        assert.equal(control(ui, label).props.value, '김사진');
        assert.equal(control(ui, label).props['aria-invalid'], undefined);
      },
    ]);
    assert.deepEqual(before, edit);
  }
});

test('Korean IME commits the final value once and an old draft cannot overwrite a replacement edit', () => {
  const label = '작가명';
  const before = structuredClone(edit);
  const undo = { ...before, frameDesign: { ...before.frameDesign, author: '이전 작가' } };
  const nextPhoto = structuredClone(undo);
  const change = (ui: Rendered, value: string) => control(ui, label).props.onChange({ target: { value } });
  const end = (ui: Rendered, value: string) => control(ui, label).props.onCompositionEnd({ currentTarget: { value } });
  exerciseDraft(before, [
    ui => {
      control(ui, label).props.onCompositionStart();
      change(ui, 'ㅎ');
    },
    ui => {
      assert.equal(control(ui, label).props.value, 'ㅎ');
      assert.equal(control(ui, label).props['aria-invalid'], undefined);
      assert.deepEqual(ui.patches, []);
      end(ui, '한글');
      change(ui, '한글');
      assert.deepEqual(ui.patches, [{ frameDesign: { ...before.frameDesign, author: '한글' } }]);
    },
    (ui, replace) => replace(apply(ui, before)),
    ui => {
      assert.equal(control(ui, label).props.value, '한글');
      change(ui, '한\u200B글');
    },
    (ui, replace) => {
      assert.equal(control(ui, label).props['aria-invalid'], true);
      replace(undo);
    },
    (ui, replace) => {
      assert.equal(control(ui, label).props.value, '이전 작가');
      assert.equal(control(ui, label).props['aria-invalid'], undefined);
      control(ui, label).props.onCompositionStart();
      change(ui, '가');
      replace(nextPhoto);
    },
    ui => {
      assert.equal(control(ui, label).props.value, '이전 작가');
      end(ui, '가나다');
      change(ui, '가나다');
      assert.equal(ui.patches.length, 1);
    },
  ]);
});

test('a replacement edit accepts normal typing even when the previous composition never ends', () => {
  const label = '작가명';
  const nextPhoto = { ...edit, frameDesign: { ...edit.frameDesign, author: 'New photo' } };
  exerciseDraft(edit, [
    (ui, replace) => {
      const input = control(ui, label).props;
      input.onCompositionStart();
      input.onChange({ target: { value: 'ㅎ' }, nativeEvent: { isComposing: true } });
      replace(nextPhoto);
    },
    ui => {
      const input = control(ui, label).props;
      assert.equal(input.value, 'New photo');
      input.onChange({ target: { value: 'New photo A' }, nativeEvent: { inputType: 'insertText', isComposing: false } });
      assert.deepEqual(ui.patches, [{ frameDesign: { ...nextPhoto.frameDesign, author: 'New photo A' } }]);
    },
    (ui, replace) => replace(apply(ui, nextPhoto)),
    ui => assert.equal(control(ui, label).props.value, 'New photo A'),
  ]);
});

test('late composition changes and end cannot overwrite ordinary text committed on a replacement edit', () => {
  const label = '카메라 표시 이름';
  const nextPhoto = { ...edit, frameDesign: { ...edit.frameDesign, cameraLabel: 'New photo' } };
  exerciseDraft(edit, [
    (ui, replace) => {
      const input = control(ui, label).props;
      input.onCompositionStart();
      input.onChange({ target: { value: 'ㅇ' }, nativeEvent: { isComposing: true } });
      replace(nextPhoto);
    },
    ui => {
      const input = control(ui, label).props;
      input.onChange({ target: { value: '옛날' }, nativeEvent: { inputType: 'insertCompositionText', isComposing: false } });
      assert.deepEqual(ui.patches, []);
      input.onChange({ target: { value: 'New camera' }, nativeEvent: { inputType: 'insertText', isComposing: false } });
      assert.deepEqual(ui.patches, [{ frameDesign: { ...nextPhoto.frameDesign, metadataOverrides: { camera: 'New camera' } } }]);
    },
    (ui, replace) => replace(apply(ui, nextPhoto)),
    ui => {
      const input = control(ui, label).props;
      assert.equal(input.value, 'New camera');
      input.onChange({ target: { value: '옛날 카메라' }, nativeEvent: { isComposing: true } });
      input.onCompositionEnd({ currentTarget: { value: '옛날 카메라' } });
      input.onChange({ target: { value: '옛날 카메라' }, nativeEvent: { isComposing: false } });
      assert.equal(ui.patches.length, 1);
      input.onCompositionStart();
      input.onChange({ target: { value: 'ㅅ' }, nativeEvent: { isComposing: true } });
      input.onCompositionEnd({ currentTarget: { value: '새 카메라' } });
      input.onChange({ target: { value: '새 카메라' }, nativeEvent: { isComposing: false } });
      assert.equal(ui.patches.length, 2);
      assert.equal(ui.patches[1].frameDesign!.metadataOverrides!.camera, '새 카메라');
    },
  ]);
});

test('multiline paste warns before the browser can silently strip newlines', () => {
  const label = '작가명';
  exerciseDraft(edit, [
    ui => {
      let prevented = false;
      control(ui, label).props.onPaste({ clipboardData: { getData: () => '하늘\r\n빛' },
        currentTarget: { value: '김사진', selectionStart: 1, selectionEnd: 3 }, preventDefault: () => { prevented = true; } });
      assert.equal(prevented, true);
    },
    ui => {
      const input = control(ui, label);
      assert.equal(input.props.value, '김하늘\r\n빛');
      assert.equal(input.props['aria-invalid'], true);
      assert.deepEqual(ui.patches, []);
      button(ui, '작가명의 제어 문자 제거').props.onClick();
      assert.equal(ui.patches[0].frameDesign!.author, '김하늘빛');
    },
  ]);
});
