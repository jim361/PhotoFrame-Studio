import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { Children, isValidElement } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import * as footerLabels from '../../src/frame-ui/footerElementLabels.ts';
import * as footerSnap from '../../src/frame-ui/footerSnap.ts';
import type { FooterOverlay } from '../../src/frame-ui/FooterOverlay.tsx';
import type { FooterPositions } from '../../src/frame-ui/footerPlacement.ts';

const component = { exports: {} as { FooterOverlay: typeof FooterOverlay } };
const { outputText } = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/FooterOverlay.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const modules = {
  react: { useLayoutEffect() {}, useRef: (current: unknown) => ({ current }), useState: () => [undefined, () => {}] },
  'react/jsx-runtime': jsxRuntime, './footerSnap.ts': footerSnap, './footerElementLabels.ts': footerLabels,
};
const load = compileFunction(outputText, ['require', 'exports']);
load((id: keyof typeof modules) => modules[id], component.exports);

test('initial and empty solver layouts draw only the whole area reference, even when no role is selected', () => {
  const bounds = { x: 0, y: 0, width: 1, height: 1 }, slot = { x: .1, y: .1, width: .8, height: .15 };
  const caption = { id: 'caption', block: 'caption', text: '표지', box: slot, slot } as const;
  const props = { showGuides: true, moveGroup: [], select() {}, move() {} };
  for (const elements of [[], [caption]]) {
    const tree = component.exports.FooterOverlay({ ...props, preview: { bounds: slot, region: { bounds }, elements } });
    const children = Children.toArray(tree?.props.children);
    assert.equal(children.length, elements.length + 1);
    const [reference] = children;
    assert.ok(isValidElement<{ className: string; style: Record<string, string> }>(reference));
    assert.equal(reference.props.className, 'frame-footer-reference');
    assert.deepEqual(reference.props.style, { left: '0%', top: '0%', width: '100%', height: '100%' });
  }
  const hidden = component.exports.FooterOverlay({ ...props, showGuides: false, preview: { bounds, region: { bounds }, elements: [] } });
  assert.equal(hidden, null);
});

test('palette selection shows only its reference and does not highlight a saved text and logo group', () => {
  const bounds = { x: 0, y: 0, width: 1, height: 1 };
  const photoBounds = { x: .25, y: 0, width: .75, height: 1 };
  const slot = { x: 0, y: .25, width: .25, height: .5 };
  const palette = { id: 'palette', block: 'palette', text: '', box: { x: .05, y: .4, width: .1, height: .05 }, slot } as const;
  const caption = { id: 'caption', block: 'caption', text: '표지', box: slot, slot } as const;
  const logo = { id: 'logo', block: 'logo', text: '로고', box: { ...slot, height: .15 }, slot } as const;
  const tree = component.exports.FooterOverlay({
    preview: { bounds, photoBounds, region: { bounds }, elements: [caption, logo, palette] },
    selected: 'palette', showGuides: true, moveGroup: ['caption', 'logo'], select() {}, move() {},
  });
  const nodes = Children.toArray(tree?.props.children);
  const [reference, ...handles] = nodes;
  assert.ok(isValidElement<{ className: string; style: Record<string, string>; 'data-guide'?: string }>(reference));
  assert.equal(reference.props.className, 'frame-footer-reference');
  assert.equal(reference.props['data-guide'], undefined);
  assert.deepEqual(reference.props.style, { left: '0%', top: '25%', width: '25%', height: '50%' });
  assert.deepEqual(handles.map(node => isValidElement<{ 'aria-pressed': boolean }>(node) && node.props['aria-pressed']),
    [false, false, true]);
});

test('the photo snap guide spans the image and footer, and pointer-up saves the snapped position once', () => {
  const geometry = { width: 1000, height: 800 };
  const bounds = { x: .05, y: .72, width: .9, height: .22 };
  const photoBounds = { x: .19, y: .05, width: .54, height: .6 };
  const box = { x: .32, y: .78, width: .12, height: .06 };
  const item = { id: 'caption', block: 'caption', text: '표지', box, slot: box } as const;
  const changes: FooterPositions[] = [];
  const props: Omit<Parameters<typeof FooterOverlay>[0], 'showGuides'> = {
    preview: { bounds, photoBounds, region: { bounds }, elements: [item] },
    selected: 'caption', moveGroup: [], select() {}, move: positions => changes.push(positions),
  };
  const refs: { current: unknown }[] = [];
  let refIndex = 0;
  let mark: unknown;
  const react = { ...modules.react,
    useRef: (current: unknown) => {
      const index = refIndex++;
      return refs[index] ??= { current };
    },
    useState: () => [mark, (next: unknown) => { mark = next; }],
  };
  const overlay = { exports: {} as { FooterOverlay: typeof FooterOverlay } };
  load((id: keyof typeof modules) => id === 'react' ? react : modules[id], overlay.exports);
  function render(showGuides = true) {
    refIndex = 0;
    return overlay.exports.FooterOverlay({ ...props, showGuides })!;
  }
  const tree = render();
  tree.props.ref.current = { getBoundingClientRect: () => geometry };
  const hit = Children.toArray(tree.props.children).find(child => isValidElement(child) && child.type === 'button');
  assert.ok(isValidElement<{ onPointerDown(event: object): void; onPointerMove(event: object): void;
    onPointerUp(event: object): void }>(hit));
  const down = { pointerId: 1, clientX: 330, clientY: 630, isPrimary: true, button: 0,
    stopPropagation() {}, currentTarget: { setPointerCapture() {} } };
  hit.props.onPointerDown(down);
  hit.props.onPointerMove({ ...down, clientX: 205 });
  function guides(showGuides: boolean) {
    const nodes = Children.toArray(render(showGuides).props.children);
    return nodes.flatMap(node => isValidElement<{ children?: React.ReactNode }>(node) && typeof node.type === 'symbol'
      ? Children.toArray(node.props.children) : [node]);
  }
  const active = guides(true).find(node => isValidElement<{ className: string }>(node) && node.props.className === 'frame-footer-guide vertical');
  assert.ok(isValidElement<{ 'data-guide': string; style: Record<string, string> }>(active));
  assert.equal(active.props['data-guide'], 'photo');
  assert.equal(active.props.style.left, '19%');
  assert.equal(active.props.style.top, '5%');
  assert.ok(Math.abs(Number.parseFloat(active.props.style.height) - 89) < 1e-8);
  assert.equal(guides(false).some(node => isValidElement<{ 'data-guide'?: string }>(node) && node.props['data-guide'] === 'photo'), false);
  assert.deepEqual(changes, []);
  hit.props.onPointerUp({ ...down, type: 'pointerup' });
  assert.equal(changes.length, 1);
  const x = bounds.x + (bounds.width - box.width) * changes[0].caption!.x;
  assert.ok(Math.abs(x * geometry.width - 190) < 1e-8);
});

test('the footer crop projects the full frame and limits pointer targets without shrinking movement bounds', () => {
  const crop = { x: .125, y: .75, width: .75, height: .125 };
  const box = { x: .25, y: .78, width: .1, height: .04 };
  const preview = { bounds: crop, elements: [
    { id: 'caption', block: 'caption', text: 'Seoul', box },
    { id: 'logo', block: 'logo', text: '', box: { ...box, y: .2 } },
  ] } as const;
  const changes: FooterPositions[] = [];
  const tree = component.exports.FooterOverlay({
    crop, preview: { ...preview, elements: [...preview.elements] }, showGuides: false, moveGroup: [],
    selected: 'caption', select() {}, move: positions => changes.push(positions),
  })!;
  const { left, top, width, height } = tree.props.style;
  assert.ok(Math.abs(parseFloat(left) + 100 / 6) < 1e-6);
  assert.equal(top, '-600%');
  assert.ok(Math.abs(parseFloat(width) - 400 / 3) < 1e-6);
  assert.equal(height, '800%');
  const targets = Children.toArray(tree.props.children).filter(node => isValidElement(node) && node.type === 'button');
  assert.equal(targets.length, 1);
  const hit = targets[0];
  assert.ok(isValidElement<{ 'data-frame-element': string; tabIndex: number; onPointerDown(event: object): void;
    onPointerMove(event: object): void; onPointerUp(event: object): void; onPointerCancel(event: object): void }>(hit));
  assert.equal(hit.props['data-frame-element'], 'caption');
  assert.equal(hit.props.tabIndex, -1);
  tree.props.ref.current = { getBoundingClientRect: () => ({ width: 1000, height: 800 }) };
  const down = { pointerId: 1, isPrimary: true, button: 0, clientX: 136, clientY: 27,
    stopPropagation() {}, currentTarget: { setPointerCapture() {} } };
  const drag = { ...down, clientX: 192, clientY: 39 };
  hit.props.onPointerDown(down);
  hit.props.onPointerMove(drag);
  hit.props.onPointerCancel({ ...drag, type: 'pointercancel' });
  assert.deepEqual(changes, []);
  hit.props.onPointerDown(down);
  hit.props.onPointerMove(drag);
  hit.props.onPointerUp({ ...drag, type: 'pointerup' });
  assert.equal(changes.length, 1);
  const expected = footerSnap.footerSelectionGroup({ ...preview, elements: [...preview.elements] }, 'caption', [])!
    .move({ x: 56 / 1000, y: 12 / 800 }, { x: 8 / 1000, y: 8 / 800 });
  assert.deepEqual(changes[0], expected.positions);
});
