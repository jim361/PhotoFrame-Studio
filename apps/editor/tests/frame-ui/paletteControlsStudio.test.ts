import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { Children, isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import * as photoEffects from '../../src/frame-ui/photoEffects.ts';
import * as studio from '../../src/frame-ui/studio.ts';
import type { PaletteControls } from '../../src/frame-ui/PaletteControls.tsx';
import type { DesignFrameSettings } from '../../src/frame-ui/settings';

const FramePercentInput = () => null;
const { outputText } = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/PaletteControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const modules = { react: { useId: () => 'palette' }, 'react/jsx-runtime': jsxRuntime,
  './FramePercentInput.tsx': { FramePercentInput }, './photoEffects.ts': photoEffects, './studio.ts': studio };
const component = { exports: {} as { PaletteControls: typeof PaletteControls } };
compileFunction(outputText, ['require', 'exports'])((id: keyof typeof modules) => modules[id], component.exports);

type Props = { children?: ReactNode; id?: string; min?: number; max?: number; value?: number | string; disabled?: boolean;
  onChange?: (event: { currentTarget: { value?: string; valueAsNumber?: number } }) => void;
  onClick?: () => void; onCommit?: (value: number) => void };
function elements(node: ReactNode): ReactElement<Props>[] {
  return Children.toArray(node).flatMap(child => isValidElement<Props>(child) ? [child, ...elements(child.props.children)] : []);
}

const base: DesignFrameSettings = { frame: 'white', caption: '', frameWidth: 6, frameDesign: { palette: 'chips' } };

test('additional controls show defaults and belong to the active palette only', () => {
  const render = component.exports.PaletteControls;
  const update = () => assert.fail('Rendering must not commit options');
  assert.equal(render({ edit: { ...base, frameDesign: undefined }, update }), null);
  assert.equal(render({ edit: { ...base, frame: 'none' }, update }), null);
  const tree = elements(render({ edit: base, update }));
  const size = tree.find(item => item.props.id === 'palette-size')!.props;
  const direct = tree.find(item => item.type === FramePercentInput)!.props;
  assert.deepEqual([size.min, size.max, size.value], [10, 400, 100]);
  assert.deepEqual([direct.min, direct.max, direct.value], [10, 400, 100]);
  assert.deepEqual(tree.filter(item => item.type === 'select').map(item => item.props.value), [5, '', '']);
  assert.ok(tree.find(item => item.type === 'button')?.props.disabled);
  assert.ok(tree.some(item => item.props.id === 'palette-space'));
});

test('slider, entry and select events patch the current frame and size reset removes only that setting', () => {
  let edit: DesignFrameSettings = { ...base, frameDesign: {
    ...base.frameDesign, studio: { white: { paletteSize: 125, paletteGap: 34, paletteCount: 7 }, gallery: { paletteSize: 200 } },
  } };
  const controls = () => elements(component.exports.PaletteControls({
    edit, update: patch => { edit = { ...edit, ...patch }; },
  }));
  const size = controls().find(item => item.props.id === 'palette-size')!;
  size.props.onChange?.({ currentTarget: { valueAsNumber: 250 } });
  assert.equal(studio.studioOptions(edit).paletteSize, 250);
  controls().find(item => item.type === FramePercentInput)!.props.onCommit?.(400);
  assert.equal(studio.studioOptions(edit).paletteSize, 400);
  const select = (index: number) => controls().filter(item => item.type === 'select')[index].props;
  select(0).onChange?.({ currentTarget: { value: '3' } });
  select(1).onChange?.({ currentTarget: { value: 'vertical' } });
  select(2).onChange?.({ currentTarget: { value: 'circle' } });
  controls().find(item => item.type === 'button' && item.props.children === '팔레트 크기 초기화')!.props.onClick?.();
  assert.deepEqual(edit.frameDesign?.studio, {
    white: { paletteCount: 3, paletteGap: 34, paletteDirection: 'vertical', paletteShape: 'circle' }, gallery: { paletteSize: 200 },
  });
  assert.equal(edit.frameDesign?.palette, 'chips');
  const gap = controls().find(item => item.props.id === 'palette-gap' && item.type === 'input')!;
  gap.props.onChange?.({ currentTarget: { valueAsNumber: 0 } });
  assert.equal(studio.studioOptions(edit).paletteGap, 0);
  controls().find(item => item.type === 'button' && item.props.children === '자동 간격으로 복원')!.props.onClick?.();
  assert.equal(studio.studioOptions(edit).paletteGap, undefined);
});
