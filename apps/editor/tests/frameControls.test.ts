import './frame-ui/mockLogos.ts';
import * as captureValuesApi from '../src/frame-ui/captureValues.ts';
import * as rendererApi from '../src/frame-ui/renderer.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as editorApi from '../src/editor.ts';
import { readWorkspaceFile, writeWorkspaceFile } from '../src/workspaceDocument.ts';
import * as textApi from '../src/frameText.ts';
import * as designApi from '../src/frame-ui/settings.ts';
import * as outputApi from '../src/frame-ui/output.ts';
import { createFrameOutputAppearance } from '../src/frame-ui/frameOutputAppearance.ts';
import * as photoLimits from '../src/photoLimits.ts';
import * as contentApi from '../src/frame-ui/content.ts';
import * as brandApi from '../src/frame-ui/brandCatalog.ts';
import * as captureApi from '../src/frame-ui/captureDetails.ts';
import * as layoutApi from '../src/frame-ui/layoutControls.ts';
import * as textInputApi from '../src/frame-ui/useFrameTextInput.ts';
import * as metadataApi from '../src/frame-ui/metadataOverrides.ts';
import * as styleLibraryApi from '../src/frame-ui/styleLibrary.ts';
import * as thumbnails from '../src/frame-ui/thumbnailRender.ts';
import * as footerLabels from '../src/frame-ui/footerElementLabels.ts';
import * as previewApi from '../src/frame-ui/previewCapture.ts';
import * as frameMenu from '../src/frame-ui/frameMenu.ts';
import * as studioApi from '../src/frame-ui/studio.ts';
import type { FramePreviewCapture } from '../src/frame-ui/previewCapture.ts';
import type { DesignFrameSettings as FrameSettings, DesignMetadata as CaptureMetadata } from '../src/frame-ui/settings';

// Load the TSX with real React/hooks and domain modules; CSS has no Node runtime.
const source = readFileSync(new URL('../src/FrameControls.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const require = createRequire(import.meta.url);
const percentLoaded = { exports: {} };
const percentSource = ts.transpileModule(readFileSync(new URL('../src/frame-ui/FramePercentInput.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
vm.compileFunction(percentSource, ['require', 'exports'])(id => id === './useFrameTextInput.ts' ? textInputApi : require(id), percentLoaded.exports);
const designSource = ts.transpileModule(readFileSync(new URL('../src/frame-ui/DesignControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const designLoaded = { exports: {} };
const designModules: Record<string, unknown> = { './LocalLogoLibrary': { LocalLogoLibrary: () => null }, './renderer': rendererApi, './captureValues': captureValuesApi, '../frameText': textApi, './settings': designApi, './content': contentApi, './brandCatalog': brandApi, './captureDetails': captureApi, './layoutControls': layoutApi, './useFrameTextInput': textInputApi, './metadataOverrides': metadataApi };
designModules['./footerElementLabels'] = footerLabels;
designModules['./previewCapture'] = previewApi;
designModules['./FramePercentInput'] = percentLoaded.exports;
const PaletteControls = () => React.createElement('div', { 'data-palette-controls': true });
designModules['./PaletteControls'] = { PaletteControls };
designModules['./studio'] = studioApi;
const metadataLoaded = { exports: {} };
const metadataSource = ts.transpileModule(readFileSync(new URL('../src/frame-ui/MetadataInput.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
new vm.Script(`(function(require, module, exports) { ${metadataSource}\n})`).runInThisContext()((id: string) => designModules[id.replace(/\.ts$/, '')] ?? require(id), metadataLoaded, metadataLoaded.exports);
designModules['./MetadataInput'] = metadataLoaded.exports;
new vm.Script(`(function(require, module, exports) { ${designSource}\n})`, { filename: 'DesignControls.test.cjs' })
  .runInThisContext()((id: string) => designModules[id.replace(/\.ts$/, '')] ?? require(id), designLoaded, designLoaded.exports);
const { DesignControls } = designLoaded.exports as typeof import('../src/frame-ui/DesignControls');
const librarySource = ts.transpileModule(readFileSync(new URL('../src/frame-ui/StyleLibraryControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const libraryLoaded = { exports: {} };
new vm.Script(`(function(require, module, exports) { ${librarySource}\n})`, { filename: 'StyleLibraryControls.test.cjs' })
  .runInThisContext()((id: string) => id === './styleLibrary' ? styleLibraryApi : require(id), libraryLoaded, libraryLoaded.exports);
const outputSource = ts.transpileModule(readFileSync(new URL('../src/frame-ui/OutputControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function loadOutput(react: object = React) {
  const loaded = { exports: {} };
  let appearance: string | null = null;
  const frameOutputAppearance = createFrameOutputAppearance(() => ({
    getItem: () => appearance,
    setItem: (_key, value) => { appearance = value; },
  }));
  const dependencies: Record<string, unknown> = {
    react, './output.ts': outputApi, './frameOutputAppearance.ts': { frameOutputAppearance }, '../photoLimits.ts': photoLimits,
  };
  vm.compileFunction(outputSource, ['require', 'module', 'exports'], { filename: 'OutputControls.test.cjs' })(
    (id: string) => dependencies[id] ?? require(id), loaded, loaded.exports);
  return (loaded.exports as typeof import('../src/frame-ui/OutputControls')).OutputControls;
}
const OutputControls = loadOutput();
const InstalledCaptionFonts = () => null;
const StudioControls = () => null;
const domainModules: Record<string, unknown> = {
  './editor': editorApi, './frameText': textApi, './frame-ui/frameMenu': frameMenu,
  './frame-ui/settings': designApi, './frame-ui/useFrameTextInput': textInputApi, './frame-ui/DesignControls': designLoaded.exports,
  './frame-ui/StyleLibraryControls': libraryLoaded.exports,
  './frame-ui/CapturePresetControls': { CapturePresetControls: () => null },
  './frame-ui/OutputControls': { OutputControls },
  './frame-ui/InstalledCaptionFonts': { InstalledCaptionFonts },
  './frame-ui/FramePercentInput': percentLoaded.exports,
  './frame-ui/thumbnailRender': thumbnails,
  './frame-ui/StudioControls': { StudioControls }, './frame-ui/studio': studioApi,
  './frame-ui/brandCatalog': brandApi,
  './frame-ui/captureValues': captureValuesApi, './frame-ui/content': contentApi, './frame-ui/metadataOverrides': metadataApi,
};
function loadFrameControls(react: object = React, scheduleFrame = (callback: FrameRequestCallback) => requestAnimationFrame(callback)) {
  const loaded = { exports: {} };
  vm.compileFunction(compiled, ['require', 'exports', 'requestAnimationFrame'], { filename: 'FrameControls.test.cjs' })(id => {
    if (id.endsWith('.css')) return {};
    if (id === 'react') return react;
    return domainModules[id.endsWith('.ts') ? id.slice(0, -3) : id] ?? require(id);
  }, loaded.exports, scheduleFrame);
  return (loaded.exports as typeof import('../src/FrameControls')).FrameControls;
}
const FrameControls = loadFrameControls();

type Element = React.ReactElement<Record<string, any>>;
function elements(node: React.ReactNode, expandDesign = false): Element[] {
  const result: Element[] = [];
  React.Children.forEach(node, child => {
    if (!React.isValidElement<Record<string, any>>(child)) return;
    result.push(child, ...elements(child.props.children, expandDesign));
    if (expandDesign && child.type === DesignControls) {
      result.push(...elements(DesignControls(child.props as Parameters<typeof DesignControls>[0]), true));
    }
  });
  return result;
}
function textOf(node: React.ReactNode): string {
  return React.Children.toArray(node).map(child => React.isValidElement<Record<string, any>>(child)
    ? textOf(child.props.children) : typeof child === 'string' || typeof child === 'number' ? String(child) : '').join('');
}
const edit: FrameSettings = {
  frame: 'white', frameWidth: 6, caption: '빛이 머문 오후', captionFont: 'mono', captionSize: 150,
  captionAlign: 'right', filmName: 'Portra 400', captureFields: ['lens', 'camera'],
};
const metadata: CaptureMetadata = { status: 'present', date: '2026.11.05', camera: 'Test Camera' };
type FrameOptions = Pick<Parameters<typeof FrameControls>[0], 'footerEditor' | 'navigation' | 'openFrameBatch' | 'openCaptureBatch' | 'openExport' | 'openCompose' | 'photoSize'>;
function render(value: FrameSettings = structuredClone(edit), { metadata: info, preview, update, ...options }: FrameOptions & {
  metadata?: CaptureMetadata; preview?: FramePreviewCapture; update?: Parameters<typeof FrameControls>[0]['update'];
} = { metadata }, renderControls = FrameControls) {
  const patches: Partial<FrameSettings>[] = [];
  let tree: React.ReactNode;
  let controls: Element[] = [];
  function Probe() {
    tree = renderControls({ edit: value, metadata: info, preview, update: patch => { patches.push(patch); return update?.(patch); }, ...options,
      openFrameBatch: options.openFrameBatch ?? (options.openCaptureBatch ? () => {} : undefined) });
    controls = elements(tree, true);
    return tree;
  }
  const html = renderToStaticMarkup(React.createElement(Probe));
  return { elements: controls, patches, html };
}
type Rendered = ReturnType<typeof render>;
function one(ui: Rendered, predicate: (element: Element) => boolean): Element {
  const matches = ui.elements.filter(predicate);
  assert.equal(matches.length, 1, 'expected one matching rendered control');
  return matches[0];
}
const control = (ui: Rendered, name: string) => one(ui, node => node.props['aria-label'] === name);
const button = (ui: Rendered, name: string) => one(ui, node => node.type === 'button'
  && (node.props['aria-label'] ?? textOf(node.props.children)) === name);
const viewPanel = (ui: Rendered, view: string) => one(ui, node => node.props['data-frame-view'] === view);
const disclosure = (ui: Rendered, title: string) => one(ui, node => node.type === 'details'
  && textOf(elements(node.props.children).find(child => child.type === 'summary')?.props.children) === title);
const resetButton = (ui: Rendered) => button(ui, '프레임 배치·서식 초기화');
const stylePanel = (ui: Rendered) => one(ui, node => node.type === 'section' && node.props.className === 'frame-style-picker');
const styleButtons = (ui: Rendered) => elements(control(ui, '프레임 종류').props.children).filter(n => n.type === 'button');
const stylePicker = (ui: Rendered) => one(ui, node => node.props['aria-pressed'] === true && styleButtons(ui).includes(node));
const chooseStyle = (ui: Rendered, frame: string) => styleButtons(ui).find(node => node.props.value === frame)!.props.onClick();

function outputEvents(ui: Rendered) {
  const child = one(ui, node => node.type === OutputControls);
  let value = child.props.value, state: unknown, tree: React.ReactNode;
  let afterRender: (() => void) | undefined;
  // SSR provides the actual control tree; the fixture keeps the local draft between event probes.
  const ProbeControls = loadOutput({ ...React, useState: () => [state, (next: unknown) => { state = next; }],
    useLayoutEffect(effect: () => void) { afterRender = effect; },
  });
  function Probe() {
    tree = ProbeControls({ value, openExport: child.props.openExport,
      onApply: output => { child.props.onApply(output); value = ui.patches.at(-1)?.frameOutput; } });
    return tree;
  }
  return () => {
    const html = renderToStaticMarkup(React.createElement(Probe));
    afterRender?.();
    const rendered = { html, elements: elements(tree), patches: ui.patches };
    return { ...rendered, select: one(rendered, node => node.type === 'select'),
      input: (name: string) => elements(one(rendered, node => node.type === 'label' && textOf(node.props.children) === name).props.children)
        .find(node => node.type === 'input')!,
      action: (name: string) => button(rendered, name) };
  };
}
const enter = (node: Element, value: string) => node.props.onChange({ target: { value } });

test('output controls default to automatic and display the stored print calculation without applying it again', () => {
  const automatic = render();
  assert.match(automatic.html, /<details class="frame-output-advanced frame-design-section"><summary>직접 비율·인쇄 크기<\/summary>/);
  assert.match(automatic.html, /<option value="auto" selected="">자동<\/option>/);
  assert.doesNotMatch(automatic.html, /출력 규격 적용|계산 크기/);
  const frameOutput = { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300 } as const;
  const print = render({ ...edit, frameOutput });
  assert.match(print.html, /1800 × 1200 px/);
  assert.match(print.html, /DPI는 픽셀 크기를 계산하는 데만 사용합니다.*DPI 태그.*인쇄하지 않습니다/);
  assert.deepEqual(print.patches, []);
});

test('output shortcut uses the applied size and stays disabled during draft changes or a file lock', () => {
  let opens = 0;
  const ui = render(edit, { openExport: () => { opens++; } });
  const get = outputEvents(ui);
  const shortcut = (view: Rendered) => button(view, '내보내기 설정 열기');
  assert.equal(shortcut(outputEvents(render())()).props.disabled, true);
  assert.equal(shortcut(get()).props.disabled, false);
  enter(get().select, 'ratio');
  assert.equal(shortcut(get()).props.disabled, true);
  enter(get().input('가로 비율'), '');
  assert.equal(shortcut(get()).props.disabled, true);
  get().action('변경 취소').props.onClick();
  assert.equal(shortcut(get()).props.disabled, false);
  assert.deepEqual(ui.patches, []);
  enter(get().select, 'ratio');
  get().action('출력 규격 적용').props.onClick();
  assert.equal(shortcut(get()).props.disabled, false);
  shortcut(get()).props.onClick();
  assert.equal(opens, 1);
  assert.equal(ui.patches.length, 1);
});

test('common ratios apply directly and a pending custom input never replaces the applied quick choice', () => {
  const ui = render(), get = outputEvents(ui);
  assert.equal(get().action('자동').props['aria-pressed'], true);
  enter(get().select, 'print');
  enter(get().input('DPI'), '300.5');
  assert.equal(get().action('자동').props['aria-pressed'], true);
  get().action('4:5').props.onClick();
  assert.deepEqual(ui.patches, [{ frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#000000' } }]);
  assert.equal(get().action('4:5').props['aria-pressed'], true);
  assert.doesNotMatch(get().html, /출력 규격 적용|1 px 이상/);
  get().action('4:5').props.onClick();
  assert.equal(ui.patches.length, 1);
  get().action('자동').props.onClick();
  assert.deepEqual(ui.patches[1], { frameOutput: undefined });
});

test('ratio drafts reject invalid numbers and only the explicit apply sends the exact setting', () => {
  const ui = render(), get = outputEvents(ui);
  enter(get().select, 'ratio');
  assert.equal(get().input('가로 비율').props.value, '3');
  assert.equal(get().input('세로 비율').props.value, '2');
  for (const bad of ['', '0.001', '101', 'Infinity']) {
    enter(get().input('가로 비율'), bad);
    const view = get(), apply = view.action('출력 규격 적용');
    assert.equal(view.input('가로 비율').props.value, bad);
    assert.equal(view.input('가로 비율').props['aria-invalid'], true);
    assert.match(view.html, /0.01~100.*기존 규격은 그대로 유지/);
    assert.equal(apply.props.disabled, true);
    apply.props.onClick();
  }
  assert.deepEqual(ui.patches, []);
  enter(get().input('가로 비율'), '0.0125');
  get().action('출력 규격 적용').props.onClick();
  assert.deepEqual(ui.patches, [{ frameOutput: { mode: 'ratio', width: .0125, height: 2, color: '#000000' } }]);
  enter(get().select, 'auto');
  get().action('출력 규격 적용').props.onClick();
  assert.deepEqual(ui.patches[1], { frameOutput: undefined });
});

test('print drafts reject fractional DPI and subpixel dimensions; cancel keeps the previous rule', () => {
  const frameOutput = { mode: 'ratio', width: 4, height: 5 } as const;
  const ui = render({ ...edit, frame: 'none', frameOutput }), get = outputEvents(ui);
  enter(get().select, 'print');
  assert.match(get().html, /1800 × 1200 px/);
  enter(get().input('DPI'), '299.5');
  assert.equal(get().input('DPI').props['aria-invalid'], true);
  assert.equal(get().action('출력 규격 적용').props.disabled, true);
  enter(get().input('가로 (mm)'), '0.1');
  enter(get().input('DPI'), '1');
  assert.doesNotMatch(get().html, /계산 크기/);
  assert.match(get().html, /1 px 이상/);
  assert.equal(get().action('출력 규격 적용').props.disabled, true);
  get().action('변경 취소').props.onClick();
  assert.equal(get().select.props.value, 'ratio');
  assert.deepEqual(ui.patches, []);
  enter(get().select, 'print');
  get().action('출력 규격 적용').props.onClick();
  assert.deepEqual(ui.patches, [{ frameOutput: { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300 } }]);
});

test('matte presets and custom appearance are available outside the custom-size disclosure', () => {
  const ui = render(), get = outputEvents(ui);
  get().action('4:5').props.onClick();
  assert.equal(get().input('사용자 색').props.value, '#000000');
  assert.equal(get().action('검정').props['aria-pressed'], true);
  assert.equal(get().input('프레임 경계선').props.checked, false);
  assert.equal(get().elements.filter(node => node.type === 'input' && node.props.type === 'color').length, 1);
  get().action('흰색').props.onClick();
  assert.deepEqual(ui.patches.at(-1), { frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#ffffff' } });
  assert.equal(get().action('흰색').props['aria-pressed'], true);
  enter(get().input('사용자 색'), '#254069');
  get().input('프레임 경계선').props.onChange({ target: { checked: true } });
  assert.equal(get().input('경계선 색').props.value, '#000000');
  enter(get().input('경계선 색'), '#d9e2fa');
  assert.equal(ui.patches.length, 2);
  const pending = get(), disclosureEnd = pending.html.indexOf('</details>');
  assert.ok(pending.html.indexOf('바깥 여백 색') > disclosureEnd);
  assert.ok(pending.html.indexOf('출력 규격 적용') > disclosureEnd);
  assert.equal(pending.html.match(/바깥 여백 색/g)?.length, 1);
  pending.action('변경 취소').props.onClick();
  assert.equal(get().input('사용자 색').props.value, '#ffffff');
  assert.equal(get().input('프레임 경계선').props.checked, false);
  enter(get().input('사용자 색'), '#254069');
  get().input('프레임 경계선').props.onChange({ target: { checked: true } });
  enter(get().input('경계선 색'), '#d9e2fa');
  get().action('출력 규격 적용').props.onClick();
  get().action('9:16').props.onClick();
  assert.deepEqual(ui.patches.at(-1), { frameOutput: { mode: 'ratio', width: 9, height: 16, color: '#254069', borderColor: '#d9e2fa' } });
  get().input('프레임 경계선').props.onChange({ target: { checked: false } });
  assert.deepEqual(ui.patches.at(-1), { frameOutput: { mode: 'ratio', width: 9, height: 16, color: '#254069' } });
  assert.doesNotMatch(get().html, /출력 규격 적용|경계선 색/);
  enter(get().select, 'print');
  get().action('출력 규격 적용').props.onClick();
  assert.deepEqual(ui.patches.at(-1), { frameOutput: { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300, color: '#254069' } });
});

test('opening and cancelling the output controls preserves a colorless legacy rule; automatic clears it', () => {
  for (const frameOutput of [{ mode: 'ratio', width: 4, height: 5 }, { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300 }] as const) {
    const before = structuredClone(frameOutput);
    const ui = render({ ...edit, frameOutput }), get = outputEvents(ui);
    assert.equal(get().input('프레임 경계선').props.checked, false);
    assert.equal(get().action('검정').props['aria-pressed'], false);
    if (frameOutput.mode === 'ratio') get().action('4:5').props.onClick();
    enter(get().select, frameOutput.mode === 'ratio' ? 'print' : 'ratio');
    get().action('변경 취소').props.onClick();
    assert.equal(get().select.props.value, frameOutput.mode);
    assert.equal(get().input('프레임 경계선').props.checked, false);
    assert.deepEqual(ui.patches, []);
    get().action('자동').props.onClick();
    assert.deepEqual(ui.patches, [{ frameOutput: undefined }]);
    assert.deepEqual(frameOutput, before);
  }
});

test('a reopened magazine gains photo anchoring only when a different output size is applied', async () => {
  const ratio = { mode: 'ratio', width: 4, height: 5, color: '#e8e8e8', borderColor: '#000000' } as const;
  const { snapshot } = await readWorkspaceFile(await writeWorkspaceFile({
    format: 'photoframe-workspace', version: 27, selectedId: 'cover', photos: [
      { id: 'cover', name: 'Cover', engine: 'canvas', demoId: 'mountains', width: 12, height: 10,
        edit: { ...editorApi.initialEdit, ...edit, frame: 'magazine', frameOutput: ratio } },
      { id: 'auto', name: 'Auto cover', engine: 'canvas', demoId: 'dunes', width: 12, height: 10,
        edit: { ...editorApi.initialEdit, ...edit, frame: 'magazine' } },
    ],
  }, new Map()));
  const legacy = snapshot.photos[0].edit;
  const ui = render(legacy), get = outputEvents(ui);
  get().action('4:5').props.onClick();
  assert.deepEqual(ui.patches, []);
  enter(get().input('사용자 색'), '#123456');
  get().input('프레임 경계선').props.onChange({ target: { checked: false } });
  get().action('출력 규격 적용').props.onClick();
  assert.deepEqual(ui.patches, [{ frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#123456' } }]);

  enter(get().input('가로 비율'), '0.4');
  enter(get().input('세로 비율'), '0.5');
  get().action('출력 규격 적용').props.onClick();
  assert.equal(Object.hasOwn(ui.patches.at(-1)!.frameOutput!, 'coverAnchor'), false);
  enter(get().input('세로 비율'), '0.6');
  get().action('출력 규격 적용').props.onClick();
  assert.equal(ui.patches.at(-1)!.frameOutput?.coverAnchor, 'photo');

  const automatic = render(snapshot.photos[1].edit);
  outputEvents(automatic)().action('4:5').props.onClick();
  assert.deepEqual(automatic.patches, [{ frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#000000', coverAnchor: 'photo' } }]);
});

test('print dimensions activate photo anchoring on a magazine while appearance changes retain the current anchor', () => {
  const print = { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300, color: '#aabbcc' } as const;
  for (const coverAnchor of [undefined, 'photo'] as const) {
    const frameOutput = coverAnchor ? { ...print, coverAnchor } : print;
    const ui = render({ ...edit, frame: 'magazine', frameOutput }), get = outputEvents(ui);
    enter(get().input('사용자 색'), '#abcdef');
    get().action('출력 규격 적용').props.onClick();
    assert.deepEqual(ui.patches, [{ frameOutput: { ...frameOutput, color: '#abcdef' } }]);
    enter(get().input('DPI'), '254');
    get().action('출력 규격 적용').props.onClick();
    assert.deepEqual(ui.patches.at(-1), { frameOutput: { ...print, dpi: 254, color: '#abcdef', coverAnchor: 'photo' } });
  }
  const cover = render({ ...edit, frame: 'magazine' }), get = outputEvents(cover);
  enter(get().select, 'print');
  assert.deepEqual(cover.patches, []);
  get().action('출력 규격 적용').props.onClick();
  assert.equal(cover.patches[0].frameOutput?.coverAnchor, 'photo');

  const otherFrame = render({ ...edit, frameOutput: { ...print, coverAnchor: 'photo' } });
  outputEvents(otherFrame)().action('4:5').props.onClick();
  assert.deepEqual(otherFrame.patches, [{ frameOutput: { mode: 'ratio', width: 4, height: 5, color: print.color } }]);
});

test('remounting the output controls on photo changes discards a draft even when both photos are automatic', () => {
  const first = render({ ...edit, caption: '첫 번째 사진' });
  const second = render({ ...edit, caption: '두 번째 사진' });
  let get = outputEvents(first);
  enter(get().select, 'print');
  enter(get().input('DPI'), '300.5');
  assert.equal(get().action('출력 규격 적용').props.disabled, true);

  // Controls keys FrameControls by the selected photo ID, so both switches mount a fresh panel.
  for (const selected of [second, first]) {
    get = outputEvents(selected);
    assert.equal(get().select.props.value, 'auto');
    assert.doesNotMatch(get().html, /출력 규격 적용|1 px 이상/);
    assert.deepEqual(selected.patches, []);
  }
});

test('side margins keep the saved bottom when adjusted and reset through width and layout', () => {
  const margins = { top: 0, right: 4, bottom: 8, left: 12 };
  for (const frame of ['white', 'instant', 'gallery'] as const) {
    const settings = { ...edit, frame, frameMargins: margins };
    const ui = render(settings);
    for (const [side, label] of [['top', '위'], ['right', '오른쪽'], ['left', '왼쪽']] as const) {
      const slider = control(ui, `${label} 여백`);
      assert.equal(slider.props.min, 0); assert.equal(slider.props.max, 40);
      slider.props.onChange({ target: { value: '17' } });
      assert.deepEqual(ui.patches.at(-1), { frameMargins: { ...margins, [side]: 17 } });
    }
    button(ui, '위·좌우 여백 연결').props.onClick();
    assert.deepEqual(ui.patches.at(-1), { frameMargins: { top: 0, left: 0, right: 0, bottom: 8 } });
    resetButton(ui).props.onClick();
    assert.ok(Object.hasOwn(ui.patches.at(-1)!, 'frameMargins'));
    assert.equal(ui.patches.at(-1)!.frameMargins, undefined);
    assert.equal(ui.patches.at(-1)!.caption, undefined);
    assert.deepEqual(settings.frameMargins, margins);
  }
  for (const frame of ['exif-bar', 'split-signature', 'instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const) {
    const ui = render({ ...edit, frame, frameMargins: margins });
    assert.equal(ui.elements.filter(node => node.props['aria-label'] === '위 여백').length, 0);
    assert.match(ui.html, /네 변 여백 설정은 보관/);
  }
});

test('five legacy frames opt in explicitly and edit only this photo’s film tokens and visibility', () => {
  for (const frame of ['white', 'instant', 'exif-bar', 'split-signature', 'gallery'] as const) {
    const legacy = { ...edit, frame, frameDesign: { author: '기존 작가', metadataOverrides: { lens: '기존 렌즈' } } };
    const old = render(legacy);
    assert.doesNotMatch(old.html, /aria-label="필름 코드 표시"/);
    const migrate = button(old, '새 배치 사용');
    assert.ok(elements(viewPanel(old, 'placement').props.children).includes(migrate));
    assert.ok(elements(control(old, '위치 편집').props.children).includes(migrate));
    migrate.props.onClick();
    const converted: FrameSettings = { ...legacy, ...old.patches[0] };
    assert.deepEqual(converted, { ...legacy, frameDesign: { ...legacy.frameDesign, layoutRevision: 1 } });
    let ui = render(converted);
    const send = (label: string, value: string) => {
      enter(control(ui, label), value);
      Object.assign(converted, ui.patches.at(-1));
      ui = render(converted);
    };
    send('필름 종목 코드', 'KODAK');
    send('프레임 번호', '007');
    for (const [choice, expected] of [['false', false], ['true', true], ['default', null]] as const) {
      send('필름 코드 표시', choice);
      assert.deepEqual(converted.frameDesign?.filmCode, { stock_code: 'KODAK', frame_number: '007', user_override_visible: expected });
      assert.equal(converted.frameDesign?.basicCapture, undefined);
      assert.deepEqual(converted.captureFields, edit.captureFields);
    }
    send('필름 종목 코드', '');
    assert.equal(converted.frameDesign?.filmCode?.stock_code, null);
    assert.equal(converted.filmName, edit.filmName);
    assert.doesNotMatch(ui.html, /aria-label="(?:정보 배치|좌우 교환|구분선 표시|글자 묶음 가로 위치)"/);
  }
});

test('빠른 출력 비율의 색과 경계선은 실제 작업과 프레임 스타일에 보관된다', async () => {
  const asset = new Blob([readFileSync(new URL('./fixtures/base.png', import.meta.url))], { type: 'image/png' });
  for (const ratio of ['1:1', '4:5', '9:16']) {
    const ui = render();
    const get = outputEvents(ui);
    get().action(ratio).props.onClick();
    for (const borderColor of [undefined, '#123456']) {
      if (borderColor) {
        get().input('프레임 경계선').props.onChange({ target: { checked: true } });
        enter(get().input('경계선 색'), borderColor);
        get().action('출력 규격 적용').props.onClick();
      }
      const selected = { ...editorApi.initialEdit, ...edit, ...ui.patches.at(-1) };
      const file = await writeWorkspaceFile({
        format: 'photoframe-workspace', version: 27, selectedId: 'photo', photos: [{
          id: 'photo', engine: 'canvas', name: 'photo.png', width: 1, height: 1, assetKey: 'working', edit: selected,
        }],
      }, new Map([['working', asset]]));
      const { snapshot } = await readWorkspaceFile(file);
      assert.deepEqual(snapshot.photos[0].edit.frameOutput, selected.frameOutput);
      const restored = outputEvents(render(snapshot.photos[0].edit))();
      assert.equal(restored.action(ratio).props['aria-pressed'], true);
      assert.equal(restored.input('프레임 경계선').props.checked, !!borderColor);
      if (borderColor) assert.equal(restored.input('경계선 색').props.value, borderColor);
      const style = styleLibraryApi.extractFrameStyle(snapshot.photos[0].edit);
      assert.deepEqual(style.frameOutputColors, { color: '#000000', ...(borderColor && { borderColor }) });
    }
  }
});

test('frame picker has six categories without a second level of presets', () => {
  const categories = ['없음', '테두리', '정보 바', '흐린 배경', '세로 띠지', '잡지 표지'];
  for (const frame of ['none','white','gallery','instant','exif-bar','split-signature','blurred-print','vertical-band','magazine'] as const) {
    const state = { ...edit, frame };
    const ui = render(state), picker = stylePanel(ui);
    const nodes = elements(picker.props.children);
    assert.ok(nodes.every(node => !node.props.hidden && node.type !== 'details'));
    assert.deepEqual(styleButtons(ui).map(node => node.props['aria-label']), categories);
    assert.equal(stylePicker(ui).props.value, frame);
    assert.equal(nodes.filter(node => node.type === 'canvas').length, 0);
    assert.equal(nodes.filter(node => node.type === 'button').length, 8); // 6 frames and 2 preview modes
    assert.doesNotMatch(ui.html, /균일형|즉석사진형|한 줄형|좌우형|중앙형|2단형|정보 바 배열|테두리 모양/);
    const direct = frameMenu.isBorder(frame) || frameMenu.isInfoBar(frame);
    assert.equal(ui.elements.some(node => node.props['aria-label'] === '프레임 글자 정렬'), direct);
    if (direct) assert.equal(picker.props['aria-description'], frameMenu.isBorder(frame) ? '테두리' : '정보 바');
    assert.deepEqual(ui.patches, [], 'rendering must not rewrite saved settings');
    for (const node of styleButtons(ui)) node.props.onClick();
    assert.deepEqual(ui.patches, styleButtons(ui).filter(n => n.props.value !== frame)
      .map(n => captureValuesApi.frameSelectionPatch(state, n.props.value)));
  }
  const ui = render();
  assert.equal(stylePanel(ui).props['aria-description'], '테두리');
  assert.doesNotMatch(ui.html, /instax|Polaroid/);
  assert.ok(ui.elements.indexOf(stylePanel(ui)) < ui.elements.indexOf(control(ui, '프레임 문구')));
  assert.ok(ui.elements.indexOf(control(ui, '프레임 여백')) < ui.elements.indexOf(control(ui, '프레임 문구')));
});

test('direct alignment preserves existing frame geometry, content and other styles', () => {
  for (const frame of ['white', 'gallery', 'instant', 'exif-bar', 'split-signature'] as const) {
    for (const signature of [undefined, 'line', 'split', 'center', 'double', 'free'] as const) {
      if (signature && !frameMenu.isInfoBar(frame)) continue;
      const options = { logoGap: 12, ...(signature && { signature }) };
      const state: FrameSettings = { ...edit, frame, frameDesign: { fields: ['film', 'camera'], author: 'QA',
        ...(signature && { layoutRevision: 1 }), palette: 'chips', textPositionY: .3,
        studio: { [frame]: options, magazine: { coverMargin: 6 } } } };
      const original = structuredClone(state);
      const ui = render(state);
      for (const [key, label] of [['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽']] as const) {
        button(ui, '프레임 ' + label + ' 정렬').props.onClick();
        const next = { ...state, ...ui.patches.at(-1) };
        assert.deepEqual(next, { ...state, captionAlign: undefined, frameDesign: { ...state.frameDesign,
          studio: { ...state.frameDesign!.studio, [frame]: { ...options, printAlign: key } } } });
        const revised = render(next);
        assert.equal(button(revised, '프레임 ' + label + ' 정렬').props['aria-pressed'], true);
        button(revised, '프레임 기본 정렬 복원').props.onClick();
        assert.deepEqual(revised.patches[0].frameDesign, state.frameDesign);
      }
      assert.deepEqual(state, original);
    }
  }
});

test('linked width accepts decimal and zero values and preserves a manually sized footer', () => {
  for (const value of [0, .4, 15.5, 40]) {
    const state: FrameSettings = { ...edit, frameDesign: { footerHeights: { white: 23 } } };
    const ui = render(state);
    one(ui, node => node.props.label === '프레임 여백 직접 입력').props.onCommit(value);
    const next = { ...state, ...ui.patches[0] };
    assert.deepEqual(designApi.frameMargins(next), { top: value, right: value, bottom: value, left: value });
    assert.equal(designApi.activeFrameFooterHeight(next), 23);
  }
});

test('returning to a category recalls saved per-frame changes even without frame memory', () => {
  const state: FrameSettings = { ...edit, frame: 'none', frameDesign: {
    studio: { 'exif-bar': { printAlign: 'left' } }, footerHeights: { instant: 21 },
  } };
  const ui = render(state);
  button(ui, '테두리').props.onClick();
  button(ui, '정보 바').props.onClick();
  assert.deepEqual(ui.patches, [{ frame: 'instant' }, { frame: 'exif-bar' }]);
  const next = render({ ...state, frame: 'instant' });
  assert.equal(button(next, '프레임 기본 정렬 복원').props['aria-pressed'], true);
});

test('saved information bars can be reached through one category and both original configurations survive a round trip', () => {
  const original: FrameSettings = {
    ...edit, frame: 'exif-bar', frameDesign: { palette: 'chips', fields: ['film', 'lens'], author: 'QA' },
  };
  const border = { ...original, ...captureValuesApi.frameSelectionPatch(original, 'white') };
  const controls = render(border);
  button(controls, '정보 바').props.onClick();
  assert.deepEqual({ ...border, ...controls.patches[0] }, { ...original, frameDesign: { ...original.frameDesign,
    frameMemory: { white: { design: { basicCapture: true, fields: ['film', 'lens'] } } } } });
  const split = { ...original, ...captureValuesApi.frameSelectionPatch(original, 'split-signature') };
  const both = { ...split, frameDesign: { ...split.frameDesign, fields: ['camera' as const] } };
  const active = render(both);
  button(active, '이전 정보 바 설정 불러오기').props.onClick();
  const restored = { ...both, ...active.patches[0] };
  assert.equal(restored.frame, 'exif-bar');
  assert.deepEqual(restored.frameDesign?.fields, original.frameDesign?.fields);
  assert.equal(restored.frameDesign?.palette, 'chips');
  const previous = render(restored);
  button(previous, '이전 정보 바 설정 불러오기').props.onClick();
  assert.deepEqual({ ...restored, ...previous.patches[0] }, both);
});

test('photo examples render one preview per visible category with a frame', () => {
  const Menu = loadFrameControls({ ...React, useState(initial: unknown) {
    return React.useState(initial === false ? true : initial);
  } });
  for (const frame of ['white','instant','gallery','exif-bar','split-signature'] as const) {
    const ui = render({ ...edit, frame }, {}, Menu);
    const cards = elements(stylePanel(ui).props.children).filter(n => n.type === 'canvas');
    assert.deepEqual(cards.map(n => n.props['data-frame']), styleButtons(ui).slice(1).map(n => n.props.value));
    assert.equal(cards.length, 5);
    assert.ok(cards.every(n => n.props['aria-hidden'] === 'true'));
  }
});

test('표시·배치·출력은 선택 항목 대신 실제 배치 요소와 적용 규격을 한 번만 보여 준다', () => {
  const box = { x: 0, y: 0, width: 1, height: 1 };
  const preview: FramePreviewCapture = { lines: [], footerLayout: { bounds: box, elements: [
    { id: 'logo', block: 'logo', text: '', box }, { id: 'caption', block: 'caption', text: '글', box },
  ] } };
  for (const view of ['capture', 'content', 'placement', 'output'] as const) {
    const ui = render({ ...edit, frameOutput: { mode: 'ratio', width: 4, height: 5 } },
      { preview, navigation: { view, setView() {} } });
    assert.equal(textOf(one(ui, node => node.props.className === 'frame-overview')), '테두리표시 2개4:5');
    assert.deepEqual(ui.patches, []);
  }
  const legacy = render(edit, { preview: { lines: [{ text: '글', align: 'left' }], logo: 'Nikon' },
    navigation: { view: 'content', setView() {} } });
  assert.match(legacy.html, /표시 2개/);
});

test('넓은 여백 비교는 직접 선택해야 적용하고 출력 초안과 구도를 보호한다', () => {
  const value: FrameSettings = { ...edit, frameOutput: { mode: 'print', widthMm: 100, heightMm: 125, dpi: 300 } };
  const before = structuredClone(value);
  let moved = 0;
  const ui = render(value, { navigation: { view: 'output', setView() {} }, photoSize: { width: 1280, height: 575 },
    openCompose: () => moved++, preview: { lines: [], image: 'local' } });
  const blur = button(ui, '흐린 배경으로 변경');
  blur.props.onMouseEnter();
  blur.props.onFocus();
  blur.props.onKeyDown({ key: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.doesNotMatch(ui.html, /사진 전체 유지/);
  const panel = viewPanel(ui, 'output').props.ref;
  panel.current = { querySelector: (selector: string) => selector === '[data-output-pending]' };
  blur.props.onClick();
  button(ui, '구도').props.onClick();
  assert.equal(moved, 0);
  assert.deepEqual(ui.patches, []);
  panel.current = null;
  button(ui, '구도').props.onClick();
  assert.equal(moved, 1);
  blur.props.onClick();
  assert.deepEqual(ui.patches, [captureValuesApi.frameSelectionPatch(value, 'blurred-print')]);
  assert.equal(Object.hasOwn(ui.patches[0], 'frameOutput'), false);
  assert.deepEqual(value, before);
  const narrow = render(value, { navigation: { view: 'output', setView() {} }, photoSize: { width: 800, height: 1000 } });
  assert.doesNotMatch(narrow.html, /넓은 여백 비교/);
});

test('사진 비교는 프레임 카드 안에서만 제공한다', () => {
  const Menu = loadFrameControls({ ...React, useState(initial: unknown) {
    return React.useState(initial === false ? true : initial);
  } });
  for (const author of ['  ', '김하늘']) {
    const ui = render({ ...edit, frameDesign: { author } }, {}, Menu);
    assert.doesNotMatch(ui.html, /작가 서명|촬영 기록|여행 연작/);
    button(ui, '정보 바').props.onFocus();
    assert.deepEqual(ui.patches, []);
  }
});

test('one margin control changes the width without changing the frame or its content', () => {
  for (const value of [3, 6, 8, 12]) {
    const ui = render();
    assert.doesNotMatch(ui.html, /여백 프리셋|얇은 여백/);
    control(ui, '프레임 여백').props.onChange({ target: { value: String(value) } });
    assert.deepEqual(ui.patches, [{ frameWidth: value }]);
    const next = render({ ...edit, ...ui.patches[0] });
    assert.equal(stylePicker(next).props.value, edit.frame);
    assert.equal(control(next, '프레임 문구').props.value, edit.caption);
  }
});

test('each direct style button applies its selection patch and capture stays available without a frame', () => {
  for (const frame of ['none', 'white', 'instant'] as const) {
    const ui = render({ ...edit, frame });
    assert.equal(stylePicker(ui).props.value, frame);
    const candidates = frame === 'none' ? ['none', 'white'] as const : ['none', frame] as const;
    for (const candidate of candidates) chooseStyle(ui, candidate);
    assert.deepEqual(ui.patches, candidates.filter(candidate => candidate !== frame)
      .map(candidate => captureValuesApi.frameSelectionPatch({ ...edit, frame }, candidate)));
    for (const name of ['프레임 문구', '프레임 여백', '이미지에 표시']) {
      assert.equal(ui.elements.some(node => node.props['aria-label'] === name), frame !== 'none');
    }
    if (frame === 'none') {
      assert.equal(control(ui, '원필름 이름').props.value, edit.filmName);
      chooseStyle(ui, 'white');
      const restored = render({ ...edit, frame, ...ui.patches.at(-1) });
      assert.equal(control(restored, '프레임 문구').props.value, edit.caption);
      assert.equal(control(restored, '렌즈 표시').props.checked, true);
    }
  }
});

test('caption, font, alignment, size and film-name handlers retain their existing patches', () => {
  const ui = render();
  assert.equal(control(ui, '프레임 문구').props.value, edit.caption);
  assert.equal(one(ui, node => node.type === InstalledCaptionFonts).props.caption, edit.caption);
  assert.equal(control(ui, '프레임 문구').props.maxLength, 40);
  assert.equal(control(ui, '타자기').props.checked, true);
  assert.equal(control(ui, '명조').props.checked, false);
  const size = control(ui, '문구 크기');
  assert.deepEqual([size.props.value, size.props.min, size.props.max, size.props.step], [150, 10, 400, 1]);
  assert.equal(control(ui, '원필름 이름').props.maxLength, 40);
  control(ui, '프레임 문구').props.onChange({ target: { value: '새 문구' } });
  control(ui, '명조').props.onChange();
  for (const value of ['10', '237', '400']) enter(size, value);
  control(ui, '원필름 이름').props.onChange({ target: { value: 'Ektar 100' } });
  for (const [align, label] of [['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽']] as const) {
    const alignment = button(ui, `문구 ${label} 정렬`);
    assert.equal(alignment.props['aria-pressed'], align === edit.captionAlign);
    alignment.props.onClick();
  }
  assert.deepEqual(ui.patches, [
    { caption: '새 문구' }, { captionFont: 'serif' }, { captionSize: 10 }, { captionSize: 237 }, { captionSize: 400 },
    { filmName: 'Ektar 100', frameDesign: { basicCapture: true, dateStyle: 'dots', fields: ['lens', 'camera', 'film'] } },
    { captionAlign: 'left' }, { captionAlign: 'center' }, { captionAlign: 'right' },
  ]);
});

test('legacy optional text settings display defaults without rewriting the edit', () => {
  const ui = render({ frame: 'white', frameWidth: 6, caption: '' });
  assert.equal(control(ui, '고딕').props.checked, true);
  assert.equal(control(ui, '문구 크기').props.value, 100);
  assert.equal(button(ui, '문구 가운데 정렬').props['aria-pressed'], true);
  assert.equal(control(ui, '원필름 이름').props.value, '');
  assert.ok(textApi.captureFields.filter(({key}) => key !== 'settings').every(({ label }) => control(ui, `${label} 표시`).props.checked === false));
  assert.deepEqual(ui.patches, []);
});

test('template default alignment is distinct from a whole-frame override and can be restored alone', () => {
  for (const frame of designApi.designedFrames) {
    const before = { ...structuredClone(edit), frame, captionAlign: undefined };
    const automatic = render(before);
    assert.equal(button(automatic, '프레임 기본 정렬').props['aria-pressed'], true);
    for (const label of ['왼쪽', '가운데', '오른쪽']) {
      assert.equal(button(automatic, `문구 ${label} 정렬`).props['aria-pressed'], false);
    }
    button(automatic, '문구 가운데 정렬').props.onClick();
    const centered = { ...before, ...automatic.patches[0] }, manual = render(centered);
    assert.equal(button(manual, '문구 가운데 정렬').props['aria-pressed'], true);
    assert.equal(button(manual, '프레임 기본 정렬').props['aria-pressed'], false);
    button(manual, '프레임 기본 정렬').props.onClick();
    assert.deepEqual(manual.patches, [{ captionAlign: undefined }]);
    assert.deepEqual({ ...centered, ...manual.patches[0] }, before);
    assert.deepEqual(render(before).patches, []);
  }
});

test('select all appends only available unselected fields, preserving missing selections and their order', () => {
  const before = structuredClone(edit), ui = render(before);
  assert.equal(button(ui, '있는 정보 모두 선택').props.disabled, false);
  button(ui, '있는 정보 모두 선택').props.onClick();
  assert.deepEqual(ui.patches, [{ frameDesign: { basicCapture: true, dateStyle: 'dots', fields: ['lens', 'camera', 'film', 'date'] } }]);
  assert.deepEqual(before, edit);
  const next = render({ ...before, ...ui.patches[0] });
  assert.equal(button(next, '있는 정보 모두 선택').props.disabled, true);
  assert.equal(control(next, '렌즈 표시').props.checked, true);
  assert.equal(control(next, 'ISO 표시').props.checked, false);
  assert.equal(control(next, 'ISO 표시').props.disabled, true);
});

test('clear selection clears available and missing fields together without changing other frame settings', () => {
  const ui = render();
  assert.equal(button(ui, '촬영 정보 선택 해제').props.disabled, false);
  button(ui, '촬영 정보 선택 해제').props.onClick();
  assert.deepEqual(ui.patches, [{ frameDesign: { basicCapture: true, dateStyle: 'dots', fields: [] } }]);
  const next = render({ ...edit, ...ui.patches[0] });
  assert.equal(button(next, '촬영 정보 선택 해제').props.disabled, true);
  assert.ok(textApi.captureFields.filter(({key}) => key !== 'settings').every(({ label }) => control(next, `${label} 표시`).props.checked === false));
  assert.equal(control(next, '프레임 문구').props.value, edit.caption);
});

test('selected missing fields stay checked and removable; unselected missing fields are disabled', () => {
  const ui = render(), lens = control(ui, '렌즈 표시'), settings = control(ui, 'ISO 표시');
  assert.equal(lens.props.checked, true);
  assert.equal(lens.props.disabled, false);
  assert.equal(settings.props.checked, false);
  assert.equal(settings.props.disabled, true);
  const description = one(ui, node => node.props.id === lens.props['aria-describedby']);
  assert.ok(textOf(description.props.children).includes('정보 없음'));
  lens.props.onChange({ target: { checked: false } });
  assert.deepEqual(ui.patches, [{ frameDesign: { basicCapture: true, dateStyle: 'dots', fields: ['camera', 'film'] } }]);
  const next = render({ ...edit, ...ui.patches[0] });
  assert.equal(control(next, '렌즈 표시').props.checked, false);
  assert.equal(control(next, '렌즈 표시').props.disabled, true);
  control(next, '촬영 날짜 표시').props.onChange({ target: { checked: true } });
  assert.deepEqual(next.patches, [{ frameDesign: { basicCapture: true, dateStyle: 'dots', fields: ['camera', 'film', 'date'] } }]);
});

test('absent, missing and unreadable metadata preserve saved selections without inventing frame text', () => {
  for (const info of [undefined, { status: 'missing' as const }, { status: 'unreadable' as const }]) {
    const ui = render(edit, { metadata: info });
    assert.equal(control(ui, '렌즈 표시').props.checked, true);
    assert.equal(control(ui, '카메라 표시').props.checked, true);
    assert.equal(button(ui, '있는 정보 모두 선택').props.disabled, true);
    assert.deepEqual(textApi.frameTextLayout(edit, info, 1000).lines.map(line => line.text), [edit.caption, edit.filmName]);
    assert.deepEqual(ui.patches, []);
  }
});

test('visible output summary shows only the lines and logo the preview painter reports', () => {
  const value: FrameSettings = { ...edit, captureFields: ['date', 'camera', 'lens', 'settings'] };
  const lines = textApi.frameTextLayout(value, metadata, 1000).lines.map(line => ({ text: line.text, align: 'right' }));
  const ui = render(value, { metadata, preview: { lines, logo: 'Nikon' } });
  const output = control(ui, '이미지에 표시');
  assert.deepEqual(elements(output.props.children).filter(node => node.type === 'p').map(node => textOf(node.props.children)),
    [edit.caption, '2026.11.05 · Test Camera', 'Portra 400', 'Nikon 로고']);
  assert.ok(elements(viewPanel(ui, 'content').props.children).includes(output));
  assert.equal(ui.html.includes('정보 없음 · 선택은 보관 중'), true);
});

test('the capture height control explains the current fit limit and names only reduced block elements', () => {
  const settings: FrameSettings = { ...edit, frame: 'magazine', frameDesign: { captureBlock: true,
    captureBlockHeights: { magazine: 90.5 } } };
  const area = { x: 0, y: 0, width: 1, height: 1 };
  const footerLayout: NonNullable<FramePreviewCapture['footerLayout']> = {
    bounds: area, captureBlock: true, captureBlockArea: area, captureBlockBounds: { ...area, height: .905 },
    elements: [
      { id: 'film', block: 'film', box: area, text: 'Film', sizeFitted: true, fittedSize: 69.95 },
      { id: 'caption', block: 'caption', box: area, text: 'Title', sizeFitted: true, fittedSize: 20 },
      { id: 'camera', block: 'camera', box: area, text: 'Camera' },
    ],
  };
  const message = (capture: typeof footerLayout) => {
    const ui = render(settings, { preview: { lines: [], footerLayout: capture } });
    assert.deepEqual(ui.patches, []);
    return elements(viewPanel(ui, 'shape').props.children).filter(node => node.props.className === 'frame-warning')
      .map(node => textOf(node.props.children)).join('');
  };
  assert.match(message({ ...footerLayout, captureBlockFitLimit: 'width' }), /원필름 70%\. 카메라·렌즈·원필름 중 긴 이름/);
  assert.match(message({ ...footerLayout, captureBlockFitLimit: 'height' }), /블록 높이를 늘리거나/);
  assert.match(message({ ...footerLayout, captureBlockFitLimit: 'neighbors' }), /주변 문구를 옮기거나/);
  assert.equal(message({ ...footerLayout, captureBlockFitLimit: 'width', captureBlockBounds: { ...area, height: .85 } }), '');
  assert.equal(message(footerLayout), '');
});

test('frames with a footer expose independent heights and preserve the other saved frame values', () => {
  for (const frame of ['white', 'instant', ...designApi.designedFrames.filter(frame => frame !== 'magazine' && !designApi.isSocialFrame(frame))] as const) {
    const other = frame === 'white' ? 'instant' : 'white';
    const design = { footerHeight: 8, footerHeights: { [other]: 31 } };
    const ui = render({ ...edit, frame, frameDesign: design }, { preview: { lines: [], footerHeightPercent: 16.2 } });
    const height = one(ui, node => node.props['data-frame-control'] === 'footer-height');
    assert.equal(height.props.value, 16.2);
    assert.equal(height.props.max, 100);
    height.props.onChange({ target: { value: '19.5' } });
    assert.deepEqual(ui.patches, [{ frameDesign: { ...design, footerHeights: { [other]: 31, [frame]: 19.5 } } }]);
  }
  const noFrame = render({ ...edit, frame: 'none' });
  assert.ok(noFrame.elements.every(node => node.props['data-frame-control'] !== 'footer-height'));
});

test('잡지 표지는 사진 위에 놓을 제목과 작가명을 편집하고 하단 높이를 숨긴다', () => {
  const ui = render({ ...edit, frame: 'magazine', caption: '' }, { metadata });
  assert.equal(control(ui, '표지 제목').props.value, '');
  assert.equal(control(ui, '작가명').props.value, '');
  assert.ok(button(ui, '표지 제목 입력'));
  assert.ok(ui.elements.every(node => node.props['data-frame-control'] !== 'footer-height'));
  assert.ok(ui.elements.every(node => node.props['aria-label'] !== '프레임 여백'));
  assert.match(ui.html, /표지 기본색 · 흰색/);
  assert.deepEqual(ui.patches, []);
});

test('saved branded layouts remain active and editable until deliberately replaced', () => {
  const ui = render({ ...edit, frame: 'instax-wide', frameDesign: { positionY: .25 } });
  assert.match(ui.html, /<h3>instax WIDE<\/h3>/);
  assert.deepEqual(ui.patches, []);
  const fit = control(ui, '사진 배치');
  assert.equal(fit.props.value, 'contain');
  fit.props.onChange({ target: { value: 'photo' } });
  assert.deepEqual(ui.patches.pop(), { frameDesign: { positionY: .25, fit: 'photo' } });
  fit.props.onChange({ target: { value: 'cover' } });
  assert.deepEqual(ui.patches, [{ frameDesign: { positionY: .25, fit: 'cover' } }]);
  chooseStyle(ui, 'white');
  const paper = render({ ...edit, ...ui.patches.at(-1) });
  control(paper, '프레임 여백').props.onChange({ target: { value: '8' } });
  assert.deepEqual(paper.patches, [{ frameWidth: 8 }]);
});

test('the summary distinguishes missing, intentionally cleared and hidden capture values', () => {
  const ui = render({ ...edit, frame: 'exif-bar', frameDesign: { fields: ['lens', 'camera'], metadataOverrides: { camera: '' } } },
    { metadata, preview: { lines: [] } });
  assert.ok(button(ui, '촬영 날짜 숨김 · 표시'));
  assert.ok(button(ui, '카메라 · 직접 비움 · 확인'));
  assert.ok(button(ui, '렌즈 · 정보 없음 · 직접 입력'));
  button(ui, '촬영 날짜 숨김 · 표시').props.onClick();
  assert.deepEqual(ui.patches, [{ frameDesign: { fields: ['lens', 'camera', 'date'], metadataOverrides: { camera: '' } } }]);
});

test('an empty frame offers caption entry and keeps missing EXIF in a collapsed disclosure', () => {
  const ui = render({ ...editorApi.initialEdit, frame: 'exif-bar' }, { metadata: { status: 'missing' }, preview: { lines: [] } });
  const summary = control(ui, '이미지에 표시');
  const nodes = elements(summary.props.children);
  const details = nodes.find(node => node.props.className === 'frame-information-more')!;
  assert.equal(details.props.open, undefined);
  const caption = control(ui, '프레임 문구');
  const content = one(ui, node => node.props['data-frame-view'] === 'content');
  assert.ok(ui.elements.indexOf(caption) < ui.elements.indexOf(summary));
  assert.ok(elements(content.props.children).includes(caption));
  assert.match(ui.html, /0 \/ 40/);
  assert.ok(elements(details.props.children).includes(button(ui, '카메라 · 정보 없음 · 직접 입력')));
  assert.equal(summary.type, 'details');
  assert.equal(summary.props.open, undefined);
  assert.equal(nodes[0].type, 'summary');
  assert.equal(textOf(nodes[0].props.children), '표시할 내용');
});

test('recoverable footer overflow points to the height control and split text explains the real alignment', () => {
  const settings = { ...edit, frame: 'split-signature' as const };
  const ui = render(settings, { preview: { lines: [], error: '하단 띠가 좁습니다.', footerOverflow: true } });
  assert.equal(control(ui, '이미지에 표시').props.open, true);
  assert.ok(button(ui, '하단 높이 조절'));
  assert.match(ui.html, /제목과 촬영값 묶음에 적용됩니다.*카메라·렌즈·작가명은 프레임의 좌우 배치를 따릅니다/);
  const other = render(settings, { preview: { lines: [], error: '로고를 읽지 못했습니다.' } });
  assert.doesNotMatch(other.html, /하단 높이 조절/);
});

test('choosing styles across groups preserves the photo and shared content', () => {
  const original = {
    ...structuredClone(edit), exposure: 1.3, crop: { x: .1, y: .2 },
    frameDesign: { author: '사진가', cameraLabel: '나의 카메라', logo: 'nikon' as const, fields: ['lens', 'iso'] as const },
  };
  const before = { ...original, frameDesign: { ...original.frameDesign, fields: [...original.frameDesign.fields] } };
  const saved = structuredClone(before);
  for (const frame of ['split-signature', 'vertical-band'] as const) {
    const ui = render(before);
    chooseStyle(ui, frame);
    assert.deepEqual(ui.patches, [captureValuesApi.frameSelectionPatch(before, frame)]);
    assert.deepEqual(before, saved);
    const next = { ...before, ...ui.patches[0] }, selected = render(next);
    assert.equal(stylePicker(selected).props.value, frame);
    assert.equal(control(selected, frame === 'vertical-band' ? '지역·문구' : '프레임 문구').props.value, edit.caption);
    assert.equal(next.frameDesign?.author, before.frameDesign.author);
    assert.equal(next.frameDesign?.cameraLabel, before.frameDesign.cameraLabel);
    assert.equal(next.exposure, before.exposure);
    assert.equal(next.crop, before.crop);
    assert.ok(selected.html.includes('촬영에 사용한 필름 이름입니다. 선택한 룩과 별도로 기록합니다.'));
    assert.deepEqual(selected.patches, []);
    chooseStyle(selected, 'white');
    assert.deepEqual({ ...next, ...selected.patches[0] }, before);
  }
});

test('switching from gallery to either basic frame keeps direct text and hidden capture choices', () => {
  const original = { ...editorApi.initialEdit, frame: 'gallery' as const, captureFields: ['camera' as const] };
  const metadata: CaptureMetadata = { status: 'present', camera: 'Original QA Camera' };
  let gallery: FrameSettings = original;
  for (const [field, value] of [['작가명', '작가 QA'], ['카메라 표시 이름', '수동 QA'], ['원필름 이름', 'Hidden QA Film']]) {
    const ui = render(gallery, { metadata });
    enter(control(ui, field), value);
    gallery = { ...gallery, ...ui.patches[0] };
  }
  const ui = render(gallery, { metadata });
  control(ui, '필름명 표시').props.onChange({ target: { checked: false } });
  gallery = { ...gallery, ...ui.patches[0] };
  const preserved = structuredClone(gallery);
  const authorOnly = render(original, { metadata });
  enter(control(authorOnly, '작가명'), '작가 QA');
  const authored = { ...original, ...authorOnly.patches[0] };
  assert.deepEqual(painted({ ...authored, ...captureValuesApi.frameSelectionPatch(authored, 'white') }), ['작가 QA', 'Original QA Camera']);

  function painted(value: FrameSettings) {
    const edit = { ...editorApi.initialEdit, ...value };
    const geometry = editorApi.frameGeometry(800, 600, edit, Infinity, metadata);
    const lines: string[] = [];
    const context = { measureText: (text: string) => ({ width: text.length * 10 }) } as CanvasRenderingContext2D;
    editorApi.paintFrameText(context, geometry, 800, 600, edit, metadata, line => lines.push(line));
    return lines;
  }
  for (const frame of ['white', 'instant'] as const) {
    const changed = { ...gallery, ...captureValuesApi.frameSelectionPatch(gallery, frame) };
    assert.deepEqual(painted(changed), ['작가 QA', '수동 QA']);
    const next = render(changed, { metadata });
    assert.equal(control(next, '필름명 표시').props.checked, false);
    assert.equal(control(next, '원필름 이름').props.value, 'Hidden QA Film');

    const clear = render(gallery, { metadata });
    enter(control(clear, '카메라 표시 이름'), '');
    const cleared = { ...gallery, ...clear.patches[0] };
    const result = { ...cleared, ...captureValuesApi.frameSelectionPatch(cleared, frame) };
    assert.deepEqual(painted(result), ['작가 QA']);
    assert.equal(control(render(result, { metadata }), '카메라 표시 이름').props.value, '');
  }
  assert.deepEqual(gallery, preserved);

  const unedited = { ...original, frameDesign: { textPositionX: .2 } };
  const white = { ...unedited, ...captureValuesApi.frameSelectionPatch(unedited, 'white') };
  assert.deepEqual(painted(white), []);
  const returnToGallery = render(white, { metadata });
  button(returnToGallery, '테두리').props.onClick();
  assert.deepEqual(returnToGallery.patches, []);
  assert.deepEqual({ ...white, ...captureValuesApi.frameSelectionPatch(white, 'gallery') }, unedited);
});

test('switching to none retains new options so returning to a new frame restores them', () => {
  const before: FrameSettings = { ...edit, frame: 'split-signature', frameDesign: {
    background: 'black', author: '사진가', logo: 'canon', fields: ['iso', 'camera'], fit: 'cover', positionX: .2,
  } };
  const ui = render(before);
  chooseStyle(ui, 'none');
  const none = { ...before, ...ui.patches[0] }, hidden = render(none);
  assert.deepEqual(none.frameDesign?.frameMemory?.['split-signature']?.design?.fields, before.frameDesign?.fields);
  assert.ok(hidden.html.includes('문구와 촬영 정보 설정은 보관 중'));
  chooseStyle(hidden, 'split-signature');
  const restored = { ...none, ...hidden.patches[0] };
  assert.deepEqual(restored, before);
});

test('new gallery retains margin while information bars and fixed instant frames hide irrelevant legacy width', () => {
  for (const frame of designApi.designedFrames) {
    const ui = render({ ...edit, frame });
    assert.equal(ui.elements.some(node => node.props['aria-label'] === '프레임 여백'), frame === 'gallery');
    assert.equal(control(ui, '타자기').props.value, edit.captionFont);
    assert.equal(control(ui, '타자기').props.checked, true);
    assert.equal(control(ui, '문구 크기').props.value, edit.captionSize);
  }
});


test('resetting a signature clears its movement group and inherited pair while preserving groups for other frames', () => {
  const ui = render({ ...edit, frame: 'split-signature', frameDesign: {
    layoutRevision: 1, footerLayout: { cameraFilmLinked: true },
    moveGroups: { instant: ['logo', 'caption'], 'split-signature': ['author', 'camera'] },
  } });
  resetButton(ui).props.onClick();
  assert.deepEqual(ui.patches[0].frameDesign?.moveGroups, { instant: ['logo', 'caption'] });
  assert.equal(ui.patches[0].frameDesign?.footerLayout?.cameraFilmLinked, undefined);
});

test('표지 초기화 뒤에도 다른 프레임의 옛 칸과 자유 배치 좌표 및 여백이 남는다', () => {
  const saved = { slotPositions: { caption: { x: .12, y: .34 } }, regionPositions: { gallery: { camera: { x: .8, y: 1 } } },
    footerHeights: { gallery: 22 }, layoutRevision: 1 as const };
  const ui = render({ ...edit, frame: 'magazine', frameMargins: { top: 2, left: 4, bottom: 8, right: 4 },
    frameDesign: { ...saved, regionPositions: { ...saved.regionPositions, magazine: { caption: { x: .8, y: .3 } } } } });
  resetButton(ui).props.onClick();
  assert.deepEqual(ui.patches[0], { captionAlign: undefined, captionSize: undefined, frameDesign: saved });
});

test('layout reset keeps the style, source, correction, text, colors, logo and all information choices', () => {
  const before: FrameSettings & { crop: object; native: object } = {
    ...edit, frame: 'gallery', frameWidth: 12, crop: { x: .2 }, native: { exposure: 1 },
    frameDesign: {
      author: '사진가', cameraLabel: '카메라', logo: 'canon', fields: ['camera', 'date'],
      background: 'ivory', textColor: '#222222', focalLength: 'equivalent', dateStyle: 'dots',
      layout: 'compact', separator: false, swapSides: true, footerHeight: 24,
      decorationStyles: { caption: { size: 200, weight: 700 } },
      fit: 'cover', positionX: .2, positionY: .8, logoSize: 150,
    },
  };
  const saved = structuredClone(before), source = structuredClone(metadata), ui = render(before, { metadata: source });
  const reset = resetButton(ui);
  const resetScope = one(ui, node => node.props.id === reset.props['aria-describedby']);
  assert.match(textOf(resetScope.props.children), /위치, 정렬, 크기와 프레임별 세부 옵션/);
  reset.props.onClick();
  const after = { ...before, ...ui.patches[0] };
  const { frameDesign, ...rest } = after;
  assert.deepEqual(rest, { ...edit, frame: 'gallery', crop: before.crop, native: before.native, captionAlign: undefined, captionSize: undefined });
  assert.deepEqual(frameDesign, { author: '사진가', cameraLabel: '카메라', logo: 'canon', fields: ['camera', 'date'],
    background: 'ivory', textColor: '#222222', focalLength: 'equivalent', dateStyle: 'dots' });
  assert.notEqual(frameDesign!.fields, before.frameDesign!.fields);
  assert.equal(after.native, before.native);
  assert.equal(after.crop, before.crop);
  assert.deepEqual(before, saved);
  assert.deepEqual(source, metadata);
  assert.ok(designApi.validFrameDesign(frameDesign));
  const legacy = render({ ...before, frame: 'white' });
  resetButton(legacy).props.onClick();
  assert.equal(legacy.patches[0].frameDesign?.textPositionX, undefined);
  assert.equal(legacy.patches[0].frameDesign?.author, '사진가');
});

test('studio controls receive the preview and reset clears only the current frame studio options', () => {
  const preview: FramePreviewCapture = { lines: [] };
  const frameDesign: FrameSettings['frameDesign'] = { author: '사진가', studio: {
    white: { paperColor: '#c1bbaa' }, 'blurred-print': { blur: 50, blurBlock: true },
  }, socialPositions: { 'blurred-print': { logo: { x: .2, y: .3 } }, 'vertical-band': { logo: { x: .8, y: .1 } } } };
  const blurred: FrameSettings = { ...edit, frame: 'blurred-print', frameDesign };
  const ui = render(blurred, { preview });
  const studio = one(ui, node => node.type === StudioControls);
  assert.ok(elements(viewPanel(ui, 'shape').props.children).includes(studio));
  assert.equal(studio.key, blurred.frame);
  assert.equal(studio.props.edit, blurred);
  assert.equal(studio.props.preview, preview);
  resetButton(ui).props.onClick();
  assert.deepEqual(ui.patches[0], { captionAlign: undefined, captionSize: undefined, frameDesign: { author: '사진가',
    studio: { white: { paperColor: '#c1bbaa' } }, socialPositions: { 'vertical-band': { logo: { x: .8, y: .1 } } } } });
  assert.deepEqual(frameDesign.studio?.['blurred-print'], { blur: 50, blurBlock: true });

  const paper = render({ ...blurred, frame: 'white' });
  assert.equal(one(paper, node => node.type === StudioControls).key, 'white');
  assert.equal(one(paper, node => node.type === StudioControls).props.preview, undefined);
});

test('instant keeps the existing fixed ratio migration available in paper settings', () => {
  const before: FrameSettings = { ...edit, frame: 'instant', frameDesign: { instantLogo: 'canon' } };
  const ui = render(before);
  const migrate = button(ui, '고정 54:86 배치 사용');
  assert.ok(elements(disclosure(ui, '사용자 설정').props.children).includes(migrate));
  assert.equal(designApi.solverTemplate(before), undefined);
  migrate.props.onClick();
  assert.deepEqual(ui.patches, [{ frameDesign: { ...before.frameDesign, layoutRevision: 1 } }]);
  const after = { ...before, ...ui.patches[0] };
  assert.deepEqual(designApi.solverTemplate(after)?.canvas, { mode: 'fixed', aspect: [54, 86], shortSideS: 1.12 });
  assert.equal(designApi.solverTemplate(after)?.photo.fit, 'contain');
  const fixed = render(after);
  assert.equal(stylePicker(fixed).props['aria-label'], '테두리');
  assert.match(button(fixed, '사진 비율 배치 사용').props.title, /고정 54:86/);
  button(fixed, '사진 비율 배치 사용').props.onClick();
  assert.equal(fixed.patches.length, 1);
  assert.equal(fixed.patches[0].frameDesign?.layoutRevision, undefined);
});

test('frame opens on the Frame tab and gives all five tabs their associated panels', () => {
  const ui = render();
  const switcher = control(ui, '프레임 설정 구역');
  const buttons = elements(switcher.props.children).filter(node => node.type === 'button');
  assert.equal(switcher.props.role, 'tablist');
  assert.deepEqual(buttons.map(node => [node.props.children, node.props['aria-selected'], node.props.tabIndex]),
    [['프레임', true, 0], ['촬영 정보', false, -1], ['글·로고', false, -1], ['배치', false, -1], ['출력 설정', false, -1]]);
  assert.equal(ui.elements.filter(node => node.props.role === 'tabpanel').length, 5);
  for (const [index, view] of ['shape', 'capture', 'content', 'placement', 'output'].entries()) {
    const panel = viewPanel(ui, view);
    const tab = buttons[index];
    assert.equal(tab.props.role, 'tab');
    assert.equal(panel.props.role, 'tabpanel');
    assert.equal(panel.props.id, tab.props['aria-controls']);
    assert.equal(panel.props['aria-labelledby'], tab.props.id);
    assert.equal(panel.props.hidden, index !== 0);
  }

  const frame = elements(viewPanel(ui, 'shape').props.children);
  const advanced = disclosure(ui, '사용자 설정');
  assert.ok(frame.includes(advanced));
  const custom = elements(advanced.props.children);
  for (const name of ['프레임 여백', '하단 높이', '위·좌우 여백 연결', '프레임 글자 정렬']) {
    assert.ok(frame.includes(control(ui, name)));
    assert.ok(!custom.includes(control(ui, name)));
  }
  assert.ok(elements(viewPanel(ui, 'output').props.children).some(node => node.type === OutputControls));
  assert.match(ui.html, /<details[^>]*aria-label="프레임 스타일 재사용"><summary>내 프레임 스타일<\/summary>/);
  assert.ok(disclosure(ui, '공통 글자 서식').props.open);
  assert.ok(!advanced.props.open);
});

test('placement is separate from text entry for every editable frame family', () => {
  const inspector = React.createElement('div', { 'aria-label': 'Inspector fixture' });
  for (const frame of ['white', 'vertical-band', 'blurred-print', 'magazine', 'split-signature'] as const) {
    const ui = render({ ...edit, frame }, { footerEditor: inspector });
    const placement = viewPanel(ui, 'placement');
    assert.equal(placement.props.hidden, false);
    assert.ok(elements(placement.props.children).includes(inspector));
    assert.ok(elements(control(ui, '위치 편집').props.children).includes(inspector));
    for (const view of ['shape', 'capture', 'content', 'output']) {
      assert.equal(viewPanel(ui, view).props.hidden, true);
      assert.ok(!elements(viewPanel(ui, view).props.children).includes(inspector));
    }
    assert.ok(elements(viewPanel(ui, 'content').props.children).includes(disclosure(ui, '공통 글자 서식')));
    if (frame === 'blurred-print') assert.doesNotMatch(ui.html, /네 변 여백 설정은 보관/);
  }
});

test('empty placement links lead to the right controls without applying a frame or editing the photo', () => {
  const views: string[] = [];
  const navigation = { view: 'placement' as const, setView: (view: string) => views.push(view) };
  const empty = render({ ...edit, frame: 'none' }, { navigation });
  button(empty, '프레임 선택').props.onClick();
  const blank = render(edit, { navigation, preview: { lines: [] } });
  button(blank, '촬영 정보 입력').props.onClick();
  button(blank, '글·로고 추가').props.onClick();
  const blocked = render(edit, { navigation, preview: { lines: [], error: '하단 띠가 좁습니다.' } });
  button(blocked, '프레임 설정').props.onClick();
  assert.deepEqual(views, ['shape', 'capture', 'content', 'shape']);
  assert.deepEqual([...empty.patches, ...blank.patches, ...blocked.patches], []);
});

test('standalone keyboard navigation includes placement and wraps at the ends', () => {
  const focus: string[] = [];
  const ui = render();
  for (const [label, key] of [['글·로고', 'ArrowRight'], ['배치', 'ArrowRight'], ['출력 설정', 'Home'],
    ['프레임', 'ArrowLeft'], ['출력 설정', 'ArrowRight'], ['배치', 'End']]) {
    button(ui, label).props.onKeyDown({ key, preventDefault: () => {}, currentTarget: {
      parentElement: { querySelector: (selector: string) => ({ focus: () => focus.push(selector) }) },
    } });
  }
  assert.deepEqual(focus, ['placement','output','shape','output','shape','output'].map(key => 'button[value="' + key + '"]'));
});

test('selecting the palette shows its controls once in the inspector and keeps the display selector', () => {
  const Inspector = ({ paletteEditor }: { selected: string; paletteEditor?: React.ReactNode }) => paletteEditor;
  const settings = { ...edit, frameDesign: { palette: 'strip' as const } };
  for (const selected of ['palette', 'caption']) {
    const paletteEditor = selected === 'palette' ? React.createElement(PaletteControls) : undefined;
    const ui = render(settings, { footerEditor: React.createElement(Inspector, { selected, paletteEditor }) });
    assert.equal(control(ui, '컬러 팔레트').props.value, 'strip');
    assert.equal(ui.html.match(/data-palette-controls/g)?.length ?? 0, selected === 'palette' ? 1 : 0);
    const display = render(settings, { navigation: { view: 'content', setView() {} } });
    assert.equal(display.html.match(/data-palette-controls/g)?.length, 1);
    const inspector = control(ui, '위치 편집');
    const content = viewPanel(ui, 'content');
    assert.equal(elements(content.props.children).some(node => node.type === PaletteControls), false);
    assert.equal(one(ui, node => node.type === Inspector).props.paletteEditor, paletteEditor);
    assert.ok(elements(inspector.props.children).some(node => node.type === Inspector));
  }
});

test('the tool rail routes placement, keyboard navigation and content to the same controlled view', () => {
  const panelSource = readFileSync(new URL('../src/Controls.tsx', import.meta.url), 'utf8');
  const panel = ts.transpileModule(panelSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const loaded = { exports: {} };
  vm.compileFunction(panel, ['require', 'exports'])(id => {
    if (id === './FrameControls') return { FrameControls };
    if (id === './pixelViewport') return { detailSize: () => ({ width: 800, height: 600 }) };
    return id.startsWith('./') ? {} : require(id);
  }, loaded.exports);
  const Controls = (loaded.exports as typeof import('../src/Controls')).default;
  const calls: string[] = [];
  const props: Parameters<typeof Controls>[0] = {
    photo: { id: 'photo', name: 'Photo', width: 800, height: 600, src: 'photo', edit: { ...editorApi.initialEdit, ...edit } },
    tab: 'frame', setTab: tab => calls.push(tab), frameView: 'shape', setFrameView: view => calls.push(view), updateFrame: () => {}, updateFilmLook: () => {}, importCube: async () => {},
    footerEditor: React.createElement('div'),
  };
  let tree: React.ReactNode;
  function Probe() { tree = Controls(props); return null; }
  renderToStaticMarkup(React.createElement(Probe));
  const nodes = elements(tree);
  const menu = nodes.find(node => node.type === FrameControls)!;
  assert.equal(menu.key, props.photo.id);
  assert.equal(menu.props.navigation.setView, props.setFrameView);
  nodes.find(node => node.props.id === 'tab-placement')!.props.onClick();
  assert.deepEqual(calls, ['placement', 'frame']);
  nodes.find(node => node.props.id === 'tab-look')!.props.onClick();
  nodes.find(node => node.props.id === 'tab-frame')!.props.onKeyDown({ key: 'ArrowLeft', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, ['placement', 'frame', 'look', 'look']);
  nodes.find(node => node.props.id === 'tab-display')!.props.onClick();
  assert.deepEqual(calls.slice(-2), ['capture', 'frame']);
});

test('applying a stored style ends active placement even when the frame ID stays the same', () => {
  const { StyleLibraryControls } = libraryLoaded.exports as typeof import('../src/frame-ui/StyleLibraryControls');
  const patch = { frame: 'white', frameWidth: 7 } as const;
  let closed = 0;
  for (const accepted of [false, true]) {
    const ui = render(edit, { footerEditor: React.createElement('div'), update: () => accepted,
      navigation: { view: 'placement', setView: view => { assert.equal(view, 'shape'); closed++; } } });
    const library = one(ui, node => node.type === StyleLibraryControls);
    assert.equal(library.props.update(patch), accepted);
    assert.deepEqual(ui.patches, [patch]);
    assert.equal(closed, Number(accepted));
  }
  const applied = render({ ...edit, ...patch });
  assert.equal(viewPanel(applied, 'shape').props.hidden, false);
  assert.equal(viewPanel(applied, 'content').props.hidden, true);
});

test('missing capture and footer overflow actions still focus their actual controls', () => {
  const Menu = loadFrameControls(React, callback => { callback(0); return 1; });
  const requested: string[] = [];
  const focused: string[] = [];
  const drawer = { open: false, parentElement: null };
  function bindOptions(ui: Rendered, view: string, targetDisclosure: typeof drawer | null) {
    const ref = one(ui, node => node.props.className === 'frame-edit-sections').props.ref;
    ref.current = {
      closest: () => null,
      contains: (candidate: unknown) => candidate === targetDisclosure,
      querySelector(selector: string) {
        requested.push(selector);
        return {
          closest: (name: string) => name === 'details' ? targetDisclosure : { dataset: { frameView: view } },
          focus: () => focused.push('focus'),
          scrollIntoView: () => focused.push('scroll'),
        };
      },
    };
  }
  const active = React.createElement('div');
  const missing = render({ ...edit, frame: 'gallery', frameDesign: { fields: ['date'] } }, {
    metadata: { status: 'missing' }, preview: { lines: [] }, footerEditor: active,
  }, Menu);
  bindOptions(missing, 'content', drawer);
  button(missing, '촬영 날짜 · 정보 없음 · 직접 입력').props.onClick();
  assert.equal(drawer.open, true);

  let closed = false;
  const overflow = render(edit, {
    preview: { lines: [], error: '하단 띠가 좁습니다.', footerOverflow: true }, footerEditor: active,
    navigation: { view: 'placement', setView: view => { closed = view === 'shape'; } },
  }, Menu);
  const paperSettings = { open: false, parentElement: null };
  bindOptions(overflow, 'shape', paperSettings);
  button(overflow, '하단 높이 조절').props.onClick();
  assert.equal(closed, true);
  assert.equal(paperSettings.open, true);
  assert.deepEqual(requested, ['[data-frame-input="date"]', '[data-frame-control="footer-height"]']);
  assert.deepEqual(focused, ['focus', 'scroll', 'focus', 'scroll']);
});

test('capture block toggles only the display flag across frames', () => {
  const design = { author: '사진가', layoutRevision: 1 as const, slotStyles: { author: { color: '#123456' } },
    regionPositions: { magazine: { author: { x: .4, y: .8 } } } };
  for (const frame of ['split-signature', 'white', 'instax-mini', 'magazine'] as const) {
    const original = { ...edit, frame, frameDesign: design };
    const ui = render(original);
    const toggle = control(ui, '촬영 정보 블록');
    assert.ok(elements(viewPanel(ui, 'shape').props.children).includes(toggle));
    assert.equal(toggle.props.checked, false);
    toggle.props.onChange({ target: { checked: true } });
    assert.deepEqual(ui.patches[0], { frameDesign: { ...design, captureBlock: true } });
    const enabled = render({ ...original, ...ui.patches[0] });
    control(enabled, '촬영 정보 블록').props.onChange({ target: { checked: false } });
    assert.deepEqual(enabled.patches[0], { frameDesign: design });
  }
  assert.doesNotMatch(render({ ...edit, frame: 'none' }).html, /aria-label="촬영 정보 블록"/);
});

test('divider height changes only the current block and restores its automatic length', () => {
  const frameDesign = { captureBlock: true as const, captureBlockHeights: { gallery: 72 },
    slotStyles: { camera: { size: 200 }, filmName: { size: 100 } } };
  const initial = { ...edit, frame: 'split-signature' as const, frameDesign };
  const ui = render(initial);
  control(ui, '촬영 정보 블록 구분선 길이').props.onChange({ target: { value: '90' } });
  const sized = { ...initial, ...ui.patches[0] };
  assert.deepEqual(sized.frameDesign, { ...frameDesign, captureBlockHeights: { gallery: 72, 'split-signature': 90 } });
  const next = render(sized);
  assert.equal(control(next, '촬영 정보 블록 구분선 길이').props.value, 90);
  next.elements.find(node => node.type === 'button' && node.props.children === '자동 길이로 복원')!.props.onClick();
  assert.deepEqual(next.patches[0].frameDesign, frameDesign);
});

test('basic frame colors are visible on the frame tab and change only the basic background', () => {
  for (const frame of ['white', 'instant'] as const) {
    const ui = render({ ...edit, frame, frameDesign: { background: 'white', author: '이름' } });
    assert.equal(control(ui, '프레임 색 아이보리').props.checked, true);
    const black = control(ui, '프레임 색 블랙');
    assert.ok(elements(viewPanel(ui, 'shape').props.children).includes(black));
    assert.ok(!elements(disclosure(ui, '사용자 설정').props.children).includes(black));
    black.props.onChange();
    assert.deepEqual(ui.patches, [{ frameDesign: { background: 'white', author: '이름', basicBackground: 'black' } }]);
    const changed = render({ ...edit, frame, ...ui.patches[0] });
    assert.equal(control(changed, '프레임 색 블랙').props.checked, true);
  }
});

test('text and logo keep capture inputs and one common formatting disclosure for legacy and designed styles', () => {
  for (const frame of ['white', 'gallery', 'instax-square'] as const) {
    const ui = render({ ...edit, frame, frameDesign: { author: '김하늘', background: 'ivory', fields: ['camera'] } });
    const content = elements(viewPanel(ui, 'content').props.children);
    for (const field of ['프레임 문구', '작가명', '표시할 로고', '이미지에 표시']) assert.ok(content.includes(control(ui, field)));
    const formatting = disclosure(ui, '공통 글자 서식');
    assert.ok(content.includes(formatting));
    assert.ok(content.indexOf(control(ui, '작가명')) < content.indexOf(formatting));
    assert.ok(content.indexOf(formatting) < content.indexOf(control(ui, '표시할 로고')));
    assert.equal(formatting.props.open, true);
    assert.ok(elements(formatting.props.children).includes(control(ui, '프레임 문구 편집')));
    assert.equal(control(ui, '문구 크기').props.value, edit.captionSize);
    assert.ok(elements(formatting.props.children).some(node => node.type === 'input' && node.props.value === edit.captionFont && node.props.checked));

    const capture = elements(control(ui, '촬영 정보').props.children);
    const roll = one(ui, node => node.props['data-frame-roll']);
    assert.ok(capture.includes(roll));
    assert.ok(elements(roll.props.children).includes(control(ui, '원필름 이름')));
    assert.ok(elements(roll.props.children).includes(control(ui, '카메라 표시 이름')));
    assert.ok(!elements(control(ui, '촬영 정보·이름').props.children).includes(control(ui, '원필름 이름')));
    if (frame === 'gallery') {
      assert.ok(elements(viewPanel(ui, 'shape').props.children).includes(control(ui, '프레임 색 아이보리')));
      assert.ok(control(ui, '프레임 색 아이보리').props.checked);
      assert.match(ui.html, /카메라 · EXIF 자동 입력/);
    }
    if (frame === 'instax-square') {
      assert.match(textOf(formatting.props.children), /공통 글꼴과 크기/);
      assert.doesNotMatch(ui.html, /새 배치 사용/);
    }
    assert.deepEqual(ui.patches, []);
  }
});

test('the direct film information section sends only the known roll fields for batch selection', () => {
  const request: unknown[] = [];
  const value: FrameSettings = { ...edit, frame: 'instant', frameDesign: {
    author: '작가', metadataOverrides: { camera: 'Rollei 35', lens: '   ', iso: 200, shutter: .008 },
  } };
  const ui = render(value, { openCaptureBatch: result => request.push(result) });
  const quick = one(ui, node => node.props['data-frame-roll'] === true);
  assert.equal(quick.type, 'section');
  assert.ok(elements(quick.props.children).includes(control(ui, '원필름 이름')));
  const menu = disclosure(ui, '다른 사진에 적용');
  const choices = elements(menu.props.children).filter(node => node.type === 'button');
  assert.equal(choices.length, 2);
  const [apply, selection] = choices;
  assert.match(textOf(apply.props.children), /같은 롤의 사진/);
  assert.match(textOf(selection.props.children), /선택한 사진/);
  apply.props.onClick({ currentTarget: { closest: () => null } });
  assert.deepEqual(request, [{ label: '현재 사진의 필름 정보', scope: 'roll', values: { camera: 'Rollei 35', filmName: 'Portra 400' } }]);
  selection.props.onClick({ currentTarget: { closest: () => null } });
  assert.deepEqual(request[1], { label: '현재 사진', scope: 'selected', values: captureValuesApi.captureValues(value) });
  let focused = false;
  selection.props.onClick({ currentTarget: { closest: () => ({ querySelector: () => ({ focus() { focused = true; } }) }) } });
  assert.equal(focused, true);
  assert.equal(request.length, 2);
  assert.deepEqual(ui.patches, []);
});
