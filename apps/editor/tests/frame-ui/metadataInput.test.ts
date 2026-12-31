import * as captureValuesApi from '../../src/frame-ui/captureValues.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as inputApi from '../../src/frame-ui/useFrameTextInput.ts';
import * as metadataApi from '../../src/frame-ui/metadataOverrides.ts';
import * as settingsApi from '../../src/frame-ui/settings.ts';
import type { DesignFrameSettings, DesignMetadata } from '../../src/frame-ui/settings';

const compiled = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/MetadataInput.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const require = createRequire(import.meta.url), loaded = { exports: {} };
const modules: Record<string, unknown> = { './captureValues': captureValuesApi, './useFrameTextInput': inputApi, './metadataOverrides': metadataApi, './settings': settingsApi };
new vm.Script(`(function(require, module, exports) { ${compiled}\n})`).runInThisContext()(
  (id: string) => modules[id.replace(/\.ts$/, '')] ?? require(id), loaded, loaded.exports);
const api = loaded.exports as typeof import('../../src/frame-ui/MetadataInput');

type Element = React.ReactElement<Record<string, any>>;
function nodes(node: React.ReactNode): Element[] {
  return React.Children.toArray(node).flatMap(child => React.isValidElement<Record<string, any>>(child)
    ? [child, ...nodes(child.props.children)] : []);
}
const edit: DesignFrameSettings = { frame: 'instax-mini', frameWidth: 6, caption: '그대로', filmName: 'Portra 400',
  frameDesign: { fields: [], author: '작가', positionX: .2, cameraLabel: 'Legacy camera' } };
const metadata: DesignMetadata = { status: 'present', camera: 'Original camera', lens: 'Original lens', details: {
  iso: 125, fNumber: 16, exposureTime: .01, focalLength: 33, focalLength35mm: 50, dateTime: '2024:09:07 14:39:51',
} };

test('all metadata fields show actual source input values, with manual origins and explicit restoration', () => {
  const before = structuredClone(metadata);
  for (const field of metadataApi.metadataOverrideKeys) {
    let tree: React.ReactNode;
    const patches: Partial<DesignFrameSettings>[] = [];
    const html = renderToStaticMarkup(React.createElement(function Probe() {
      tree = api.MetadataInput({ edit, metadata, field, update: patch => patches.push(patch) }); return tree;
    }));
    const input = nodes(tree).find(node => node.type === 'input')!;
    assert.equal(input.props.value, metadataApi.metadataInputValue(field, metadataApi.frameMetadataState(edit, metadata)[field].value));
    assert.ok(html.includes(field === 'camera' ? '직접 입력' : 'EXIF 자동 입력'));
    assert.deepEqual(patches, []);
  }
  const edited = { ...edit, ...api.metadataEditPatch(edit, 'lens', 'Summicron 50mm') };
  assert.equal(edited.frameDesign!.metadataOverrides!.lens, 'Summicron 50mm');
  assert.deepEqual(edited.frameDesign!.fields, []);
  assert.equal(edited.filmName, edit.filmName);
  const restored = { ...edited, ...api.metadataRestorePatch(edited, 'lens') };
  assert.equal(metadataApi.frameMetadataState(restored, metadata).lens.value, 'Original lens');
  assert.equal(restored.frameDesign!.metadataOverrides, undefined);
  assert.equal(metadataApi.frameMetadataState({ ...edit, ...api.metadataRestorePatch(edit, 'camera') }, metadata).camera.value, 'Original camera');
  assert.deepEqual(metadata, before);
});

test('미설정 상태의 첫 입력만 자동 표시하고, 전체 해제와 일부 선택은 보존한다', () => {
  for (const frame of ['white', 'instant', 'instax-mini', 'split-signature'] as const) {
    const blank = { frame, frameWidth: 6, caption: '' };
    for (const [field, value] of [['camera', 'F3'], ['lens', '50mm'], ['date', '2026-12-31'],
      ['time', '08:00'], ['iso', '100'], ['focalLength35mm', '50']] as const) {
      const patch = api.metadataEditPatch(blank, field, value);
      const visible = field === 'focalLength35mm' ? 'focalLength' : field;
      assert.ok(settingsApi.designOptions({ ...blank, ...patch }).fields.includes(visible));
      for (const fields of [[], ['aperture']] as const) {
        const before = { ...blank, frameDesign: { basicCapture: true as const, fields: [...fields] } };
        const after = api.metadataEditPatch(before, field, value);
        assert.deepEqual(after.frameDesign?.fields, fields);
        assert.ok(after.frameDesign?.metadataOverrides?.[field]);
      }
    }
  }
  const legacy = { frame: 'white' as const, frameWidth: 6, caption: '', captureFields: [] };
  assert.deepEqual(api.metadataEditPatch(legacy, 'camera', 'F3').frameDesign?.fields, []);
});

test('manual numeric values preserve independent actual/equivalent lengths and distinguish clear from reset', () => {
  let value = { ...edit, ...api.metadataEditPatch(edit, 'focalLength', '35mm') };
  value = { ...value, ...api.metadataEditPatch(value, 'focalLength35mm', '52.5') };
  assert.equal(value.frameDesign!.focalLength, 'equivalent');
  assert.deepEqual(value.frameDesign!.metadataOverrides, { focalLength: 35, focalLength35mm: 52.5 });
  value = { ...value, ...api.metadataEditPatch(value, 'iso', '') };
  assert.equal(metadataApi.frameMetadataState(value, metadata).iso.value, null);
  const cleared = structuredClone(value);
  value = { ...value, ...api.metadataRestorePatch(value, 'iso') };
  assert.equal(metadataApi.frameMetadataState(value, metadata).iso.value, 125);
  assert.equal(cleared.frameDesign!.metadataOverrides!.iso, null);
  assert.throws(() => api.metadataEditPatch(value, 'shutter', '1/0'));
  assert.throws(() => api.metadataEditPatch(value, 'date', '2026-02-30'));
});

test('incomplete shutter input remains a draft and never commits invalid capture data', () => {
  let step = 0;
  const patches: Partial<DesignFrameSettings>[] = [];
  renderToStaticMarkup(React.createElement(function Probe() {
    const [, refresh] = React.useReducer((value: number) => value + 1, 0);
    const tree = api.MetadataInput({ edit, metadata, field: 'shutter', update: patch => patches.push(patch) });
    const input = nodes(tree).find(node => node.type === 'input')!.props;
    if (step === 0) { input.onChange({ target: { value: '1/' } }); step++; refresh(); }
    else if (step === 1) {
      assert.equal(input.value, '1/'); assert.equal(input['aria-invalid'], true); assert.deepEqual(patches, []);
      input.onChange({ target: { value: '1/250' } }); step++; refresh();
    } else if (step === 2) {
      assert.equal(input.value, '1/250'); assert.deepEqual(patches, []);
      step++;
      input.onBlur({ currentTarget: { value: input.value } });
      assert.equal(patches[0].frameDesign!.metadataOverrides!.shutter, .004);
    }
    return tree;
  }));
  assert.equal(step, 3);
});

test('typing valid fraction and decimal prefixes preserves the raw draft until Enter', () => {
  for (const [field, texts, expected] of [
    ['shutter', ['1', '1/', '1/1', '1/12', '1/125'], .008],
    ['aperture', ['2', '2.', '2.0', '2.01'], 2.01],
  ] as const) {
    let step = 0;
    const patches: Partial<DesignFrameSettings>[] = [];
    renderToStaticMarkup(React.createElement(function Probe() {
      const [, refresh] = React.useReducer((value: number) => value + 1, 0);
      const tree = api.MetadataInput({ edit, metadata, field, update: patch => patches.push(patch) });
      const input = nodes(tree).find(node => node.type === 'input')!.props;
      if (step && step <= texts.length) assert.equal(input.value, texts[step - 1]);
      if (step <= texts.length) assert.deepEqual(patches, []);
      if (step < texts.length) { input.onChange({ target: { value: texts[step++] } }); refresh(); }
      else if (step === texts.length) { step++; input.onKeyDown({ key: 'Enter', nativeEvent: {}, currentTarget: { value: input.value }, preventDefault() {} }); }
      return tree;
    }));
    assert.equal(patches[0].frameDesign!.metadataOverrides![field], expected);
  }
});

test('Korean lens composition commits once, and unfinished text cannot cross photos', () => {
  let value = edit, step = 0;
  const patches: Partial<DesignFrameSettings>[] = [];
  renderToStaticMarkup(React.createElement(function Probe() {
    const [, refresh] = React.useReducer((count: number) => count + 1, 0);
    const tree = api.MetadataInput({ edit: value, metadata, field: 'lens', update: patch => patches.push(patch) });
    const input = nodes(tree).find(node => node.type === 'input')!.props;
    if (step === 0) { input.onCompositionStart(); input.onChange({ target: { value: 'ㄹ' }, nativeEvent: { isComposing: true } }); step++; refresh(); }
    else if (step === 1) {
      assert.equal(input.value, 'ㄹ'); assert.deepEqual(patches, []);
      input.onCompositionEnd({ currentTarget: { value: '렌즈' } }); input.onChange({ target: { value: '렌즈' } });
      assert.equal(patches.length, 1); step++; refresh();
    } else if (step === 2) {
      input.onCompositionStart(); input.onChange({ target: { value: 'ㅎ' }, nativeEvent: { isComposing: true } });
      value = { ...edit, frameDesign: { metadataOverrides: { lens: '다른 사진' } } }; step++; refresh();
    } else if (step === 3) {
      assert.equal(input.value, '다른 사진'); input.onCompositionEnd({ currentTarget: { value: '흔적' } });
      assert.equal(patches.length, 1); step++;
    }
    return tree;
  }));
  assert.equal(step, 4);
});
