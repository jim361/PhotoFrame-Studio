import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { Children, isValidElement } from 'react';
import type { ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import * as footerSnap from '../../src/frame-ui/footerSnap.ts';
import type { FrameArrangeControls } from '../../src/frame-ui/FrameArrangeControls.tsx';
import type { FooterPositions } from '../../src/frame-ui/footerPlacement.ts';
import type { FooterPreview } from '../../src/frame-ui/previewCapture.ts';

const { outputText } = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/FrameArrangeControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const load = compileFunction(outputText, ['require', 'exports']);

function setup() {
  let reference = 'photo';
  const previous = { current: undefined };
  const modules = {
    react: { useState: () => [reference, (value: string) => { reference = value; }],
      useRef: () => previous, useLayoutEffect: (effect: () => void) => effect() },
    'react/jsx-runtime': jsxRuntime, './footerSnap.ts': footerSnap, './frame-arrange.css': {},
  };
  const component = { exports: {} as { FrameArrangeControls: typeof FrameArrangeControls } };
  load((id: keyof typeof modules) => modules[id], component.exports);

  function render(props: Parameters<typeof FrameArrangeControls>[0]) {
    const tree = component.exports.FrameArrangeControls(props);
    if (!tree) return null;
    function find(node: ReactNode, type: string): ReactNode[] {
      return Children.toArray(node).flatMap(child => {
        if (!isValidElement<{ children: ReactNode }>(child)) return [];
        return child.type === type ? [child] : find(child.props.children, type);
      });
    }
    function button(label: string) {
      const element = find(tree, 'button').find(child => isValidElement<{ children: ReactNode }>(child) && child.props.children === label);
      return isValidElement<{ disabled: boolean; onClick(): void }>(element) ? element.props : undefined;
    }
    const [select] = find(tree, 'select');
    const [condition] = find(tree, 'p');
    return { button, count: find(tree, 'button').length, busy: tree.props['aria-busy'],
      basis: isValidElement<{ value: string; onChange(event: object): void; disabled: boolean }>(select) ? select.props : undefined,
      basisLabel: find(tree, 'strong').map(node => isValidElement<{ children: ReactNode }>(node) && node.props.children),
      condition: isValidElement<{ children: ReactNode }>(condition) ? condition.props.children : undefined };
  }
  return render;
}

test('the widget disables unreachable commands and commits each available alignment once', () => {
  const bounds = { x: 0, y: .7, width: 1, height: .3 };
  const photoBounds = { x: .2, y: .1, width: .6, height: .5 };
  const preview: FooterPreview = { bounds, photoBounds, region: { bounds }, elements: [
    { id: 'caption', block: 'caption', text: '제목', slot: bounds, box: { x: .1, y: .75, width: .1, height: .06 } },
    { id: 'author', block: 'author', text: '작가', slot: bounds, box: { x: .38, y: .81, width: .1, height: .06 } },
    { id: 'camera', block: 'camera', text: 'M6', slot: bounds, box: { x: .7, y: .85, width: .2, height: .06 } },
  ] };
  const moves: FooterPositions[] = [];
  const props = { preview, selected: 'caption', moveGroup: ['caption', 'author', 'camera'],
    move: (positions: FooterPositions) => moves.push(positions) } as const;
  const render = setup();
  assert.equal(render({ ...props, selected: undefined }), null);
  const photo = render(props)!;
  assert.equal(photo.basis?.value, 'photo');
  assert.equal(photo.button('위')!.disabled, true);
  photo.button('위')!.onClick();
  assert.deepEqual(moves, []);
  assert.equal(photo.button('왼쪽')!.disabled, false);
  photo.button('왼쪽')!.onClick();
  assert.equal(moves.length, 1);
  assert.deepEqual(Object.keys(moves[0]), props.moveGroup);

  photo.basis!.onChange({ target: { value: 'selection' } });
  const selected = render(props)!;
  assert.equal(selected.basis?.value, 'selection');
  assert.equal(selected.button('위')!.disabled, false);
  selected.button('위')!.onClick();
  assert.equal(moves.length, 2);
  assert.deepEqual(Object.keys(moves[1]), ['author', 'camera']);
  assert.equal(selected.button('가로 간격 동일')!.disabled, false);

  const pending = render({ ...props, preview: undefined })!;
  assert.equal(pending.busy, true);
  assert.equal(pending.basis?.value, 'selection');
  assert.equal(pending.basis?.disabled, true);
  assert.equal(pending.count, selected.count);
  assert.equal(pending.button('가로 간격 동일')!.disabled, true);
  assert.equal(pending.button('왼쪽')!.disabled, true);

  const pair = render({ ...props, moveGroup: ['caption', 'camera'] })!;
  assert.equal(pair.basis?.value, 'selection');
  assert.equal(pair.button('가로 간격 동일'), undefined);
  assert.match(String(pair.condition), /3개/);
  const single = render({ ...props, moveGroup: [] })!;
  assert.equal(single.basis, undefined);
  assert.deepEqual(single.basisLabel, ['사진']);
  assert.equal(single.button('가로 간격 동일'), undefined);
  assert.match(String(single.condition), /3개/);
});

test('the palette aligns only to its shooting information area, even without photo bounds', () => {
  const bounds = { x: 0, y: 0, width: 1, height: 1 };
  const slot = { x: .125, y: .75, width: .5, height: .25 };
  const box = { x: .25, y: .8125, width: .125, height: .0625 };
  const preview: FooterPreview = { bounds, region: { bounds }, elements: [
    { id: 'palette', block: 'palette', text: '', slot, box },
    { id: 'caption', block: 'caption', text: '표지', slot: bounds, box: bounds },
  ] };
  const moves: FooterPositions[] = [];
  const props = { preview, selected: 'palette', moveGroup: ['caption', 'palette'],
    move: (positions: FooterPositions) => moves.push(positions) } as const;
  const render = setup();
  const controls = render(props)!;
  assert.deepEqual(controls.basisLabel, ['촬영 정보 영역']);
  assert.equal(controls.basis, undefined);
  assert.equal(controls.condition, undefined);
  assert.equal(controls.button('오른쪽')!.disabled, false);
  controls.button('오른쪽')!.onClick();
  assert.equal(controls.button('위')!.disabled, false);
  controls.button('위')!.onClick();
  assert.deepEqual(moves, [{ palette: { x: 1, y: 1 / 3 } }, { palette: { x: 1 / 3, y: 0 } }]);
  const pending = render({ ...props, preview: undefined })!;
  assert.deepEqual(pending.basisLabel, ['촬영 정보 영역']);
  assert.equal(pending.button('오른쪽')!.disabled, true);
});
