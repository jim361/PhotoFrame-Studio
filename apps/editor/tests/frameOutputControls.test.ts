import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import ts from 'typescript';
import * as outputApi from '../src/frame-ui/output.ts';
import * as photoLimits from '../src/photoLimits.ts';
import { createFrameOutputAppearance } from '../src/frame-ui/frameOutputAppearance.ts';
import type { StoredFrameOutput } from '../src/frame-ui/output.ts';
import type { OutputControls } from '../src/frame-ui/OutputControls';

const storageKey = 'photoframe-frame-output-appearance';
const ratio = { mode: 'ratio', width: 4, height: 5 } as const;
const print = { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300 } as const;
const black = { color: '#000000' };
const styled = { color: '#24578a', borderColor: '#aabbcc' };
const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../src/frame-ui/OutputControls.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const load = compileFunction(outputText, ['require', 'exports']);

function memoryStorage(raw: string | null = null) {
  return {
    getItem(key: string) { assert.equal(key, storageKey); return raw; },
    setItem(key: string, next: string) { assert.equal(key, storageKey); raw = next; },
    read() { return JSON.parse(raw ?? 'null'); },
  };
}

type Element = React.ReactElement<Record<string, any>>;
function elements(tree: React.ReactNode): Element[] {
  return React.Children.toArray(tree).flatMap(node => React.isValidElement<Record<string, any>>(node)
    ? [node, ...elements(node.props.children)] : []);
}

function app(storage?: Pick<Storage, 'getItem' | 'setItem'>) {
  let state: unknown;
  let afterRender: (() => void) | undefined;
  const hooks = { ...React, useId: () => 'output',
    useState: () => [state, (next: unknown) => { state = next; }],
    useLayoutEffect(effect: () => void) { afterRender = effect; },
  };
  const exports = {} as { OutputControls: typeof OutputControls };
  const frameOutputAppearance = createFrameOutputAppearance(() => {
    if (!storage) throw new Error('unavailable');
    return storage;
  });
  const dependencies: Record<string, unknown> = {
    react: hooks, './output.ts': outputApi, './frameOutputAppearance.ts': { frameOutputAppearance }, '../photoLimits.ts': photoLimits,
  };
  load((id: string) => dependencies[id] ?? require(id), exports);

  return function openPhoto(initial?: StoredFrameOutput, accept = true) {
    state = undefined;
    let value = initial;
    const applied: (StoredFrameOutput | undefined)[] = [];
    const onApply: Parameters<typeof OutputControls>[0]['onApply'] = next => {
      assert.ok(next === undefined || outputApi.validFrameOutput(next, false));
      applied.push(next);
      if (accept) value = next;
    };
    function paint() {
      for (let render = 0; render < 4; render++) {
        const before = state;
        const tree = exports.OutputControls({ value, onApply });
        if (before !== state) continue;
        afterRender?.();
        if (before === state) return elements(tree);
      }
      assert.fail('output controls did not settle');
    }
    const button = (name: string) => paint().find(el => el.type === 'button' && el.props.children === name);
    const input = (name: string) => {
      const label = paint().find(el => el.type === 'label' && el.props.children[0] === name);
      const field = label && elements(label.props.children).find(el => el.type === 'input');
      assert.ok(field, name);
      return field;
    };
    const border = () => {
      const toggle = paint().find(el => el.type === 'input' && el.props.type === 'checkbox');
      assert.ok(toggle);
      return toggle.props;
    };
    return { applied, button, input, border, current: () => value,
      dirty: () => paint()[0].props['data-output-pending'],
      toggleBorder() {
        const toggle = border();
        toggle.onChange({ target: { checked: !toggle.checked } });
        paint();
      },
      restore(next?: StoredFrameOutput) { value = next; paint(); },
      click(name: string) {
        const item = button(name);
        assert.ok(item, name);
        item.props.onClick();
        paint();
      },
      enter(name: string, text: string) { input(name).props.onChange({ target: { value: text } }); paint(); },
      select(mode: string) {
        const select = paint().find(el => el.type === 'select');
        assert.ok(select);
        select.props.onChange({ target: { value: mode } });
        paint();
      },
    };
  };
}

test('초과한 인쇄 초안은 색 변경 뒤에도 적용되지 않고 추천 DPI는 초안만 수정한다', () => {
  const storage = memoryStorage(JSON.stringify(styled));
  const photo = app(storage)({ ...ratio, ...styled });
  photo.select('print');
  photo.enter('가로 (mm)', '1600');
  photo.enter('세로 (mm)', '800');
  photo.enter('DPI', '254');
  assert.equal(photo.button('출력 규격 적용')?.props.disabled, false);
  photo.enter('세로 (mm)', '800.1');
  photo.click('흰색');
  photo.toggleBorder();
  assert.equal(photo.dirty(), true);
  assert.equal(photo.input('DPI').props['aria-invalid'], true);
  assert.equal(photo.button('출력 규격 적용')?.props.disabled, true);
  photo.click('출력 규격 적용');
  assert.deepEqual(photo.applied, []);
  assert.deepEqual(storage.read(), styled);
  photo.click('추천값 253 DPI로 변경');
  assert.equal(photo.input('DPI').props.value, '253');
  assert.equal(photo.input('세로 (mm)').props.value, '800.1');
  assert.equal(photo.input('DPI').props['aria-invalid'], undefined);
  assert.equal(photo.dirty(), true);
  assert.deepEqual(photo.applied, []);
  photo.click('출력 규격 적용');
  assert.equal(photo.dirty(), undefined);
  assert.deepEqual(photo.current(), { mode: 'print', widthMm: 1600, heightMm: 800.1, dpi: 253, color: '#ffffff' });
  assert.deepEqual(storage.read(), { color: '#ffffff' });
});

test('불러온 초과 규격은 색만 바꿔도 즉시 적용하지 않고 취소·빠른 비율·외부 규격 변경 시 초안을 비운다', () => {
  const saved = Object.freeze({ ...print, widthMm: 2000, ...styled });
  const photo = app()(saved);
  photo.click('흰색');
  assert.deepEqual(photo.applied, []);
  assert.equal(photo.button('출력 규격 적용')?.props.disabled, true);
  photo.click('변경 취소');
  assert.equal(photo.current(), saved);
  assert.equal(photo.dirty(), undefined);
  photo.enter('DPI', '2500');
  photo.click('4:5');
  assert.deepEqual(photo.current(), { ...ratio, ...styled });
  assert.equal(photo.dirty(), undefined);
  photo.enter('가로 비율', '2');
  assert.equal(photo.dirty(), true);
  photo.restore(print);
  assert.equal(photo.dirty(), undefined);
  assert.equal(photo.button('출력 규격 적용'), undefined);
  assert.equal(photo.input('DPI').props.value, '300');
});

test('new ratios default to black without a border and the margin presets apply immediately', () => {
  const storage = memoryStorage();
  const photo = app(storage)();
  assert.equal(photo.button('검정'), undefined);
  photo.click('4:5');
  assert.deepEqual(photo.current(), { ...ratio, ...black });
  assert.equal(photo.button('검정')?.props['aria-pressed'], true);
  assert.equal(photo.border().checked, false);
  photo.click('흰색');
  assert.deepEqual(photo.current(), { ...ratio, color: '#ffffff' });
  assert.deepEqual(storage.read(), { color: '#ffffff' });
  photo.click('검정');
  assert.deepEqual(photo.current(), { ...ratio, ...black });
  assert.deepEqual(storage.read(), black);
  assert.equal(photo.button('출력 규격 적용'), undefined);
});

test('custom color and border are remembered after apply and restored on new photos after restart', () => {
  const storage = memoryStorage(JSON.stringify(black));
  const photo = app(storage)();
  photo.click('4:5');
  photo.enter('사용자 색', styled.color);
  photo.toggleBorder();
  photo.enter('경계선 색', styled.borderColor);
  assert.deepEqual(photo.current(), { ...ratio, ...black });
  assert.deepEqual(storage.read(), black);
  photo.click('변경 취소');
  assert.equal(photo.input('사용자 색').props.value, black.color);
  assert.equal(photo.border().checked, false);

  photo.enter('사용자 색', styled.color);
  photo.toggleBorder();
  photo.enter('경계선 색', styled.borderColor);
  photo.click('출력 규격 적용');
  assert.deepEqual(photo.current(), { ...ratio, ...styled });
  assert.deepEqual(storage.read(), styled);

  const reopen = app(storage);
  const next = reopen();
  next.select('print');
  assert.equal(next.input('경계선 색').props.value, styled.borderColor);
  next.click('출력 규격 적용');
  assert.deepEqual(next.current(), { ...print, ...styled });
  next.toggleBorder();
  assert.deepEqual(next.current(), { ...print, color: styled.color });
  assert.deepEqual(storage.read(), { color: styled.color });
  const another = app(storage)();
  another.click('4:5');
  assert.deepEqual(another.current(), { ...ratio, color: styled.color });
});

test('pending direct size edits keep appearance across modes and neither invalid nor cancelled drafts are saved', () => {
  const storage = memoryStorage(JSON.stringify(styled));
  const photo = app(storage)({ ...ratio, ...styled });
  photo.select('print');
  photo.enter('DPI', '1.5');
  photo.click('흰색');
  photo.toggleBorder();
  assert.equal(photo.button('출력 규격 적용')?.props.disabled, true);
  photo.click('출력 규격 적용');
  assert.deepEqual(photo.applied, []);
  assert.deepEqual(storage.read(), styled);
  photo.select('ratio');
  assert.equal(photo.input('가로 비율').props.value, '4');
  assert.equal(photo.button('흰색')?.props['aria-pressed'], true);
  assert.equal(photo.border().checked, false);
  photo.click('변경 취소');
  assert.equal(photo.input('경계선 색').props.value, styled.borderColor);

  photo.select('print');
  photo.click('흰색');
  photo.click('9:16');
  assert.deepEqual(photo.current(), { ...ratio, width: 9, height: 16, ...styled, color: '#ffffff' });
  assert.deepEqual(storage.read(), { ...styled, color: '#ffffff' });
});

test('automatic and a photo edit restored from elsewhere leave the last applied appearance available', () => {
  const storage = memoryStorage(JSON.stringify(styled));
  const photo = app(storage)({ ...ratio, ...styled });
  photo.select('auto');
  photo.click('변경 취소');
  assert.equal(photo.input('경계선 색').props.value, styled.borderColor);
  photo.select('auto');
  photo.click('출력 규격 적용');
  assert.equal(photo.current(), undefined);
  photo.select('ratio');
  assert.equal(photo.input('사용자 색').props.value, styled.color);
  const restored = { ...ratio, color: '#ffffff' };
  photo.restore(restored);
  assert.equal(photo.button('출력 규격 적용'), undefined);
  assert.equal(photo.input('사용자 색').props.value, restored.color);
  photo.click('자동');
  assert.deepEqual(storage.read(), styled);
  photo.click('4:5');
  assert.deepEqual(photo.current(), { ...ratio, ...styled });
});

test('existing photo and style colors, including absent colors, survive size changes without replacing the preference', () => {
  const storage = memoryStorage(JSON.stringify(styled));
  const openPhoto = app(storage);
  for (const appearance of [{}, { color: '#FFFFFF' }, { borderColor: '#AA0000' }]) {
    const saved = Object.freeze({ ...ratio, ...appearance, coverAnchor: 'photo' as const });
    const photo = openPhoto(saved);
    photo.click('4:5');
    assert.deepEqual(photo.applied, []);
    photo.select('print');
    photo.click('출력 규격 적용');
    assert.deepEqual(photo.current(), { ...print, ...appearance });
    photo.click('9:16');
    assert.deepEqual(photo.current(), { mode: 'ratio', width: 9, height: 16, ...appearance });
    assert.deepEqual(storage.read(), styled);
    assert.deepEqual(saved, { ...ratio, ...appearance, coverAnchor: 'photo' });
  }
  const borderOnly = openPhoto({ ...ratio, borderColor: '#aa0000' });
  borderOnly.toggleBorder();
  assert.deepEqual(borderOnly.current(), { ...ratio, ...black });
  assert.deepEqual(storage.read(), black);
});

test('invalid storage falls back to black and storage failures keep the last appearance for this session', () => {
  for (const raw of ['bad json', 'null', '[]', '{}', '{"color":"red"}', '{"color":"#ffffff","borderColor":null}']) {
    const photo = app(memoryStorage(raw))();
    photo.click('4:5');
    assert.deepEqual(photo.current(), { ...ratio, ...black });
  }
  const harmlessExtra = app(memoryStorage('{"color":"#ABCDEF","borderColor":"#DDDddd","mode":"bad","width":0}'))();
  harmlessExtra.click('4:5');
  assert.deepEqual(harmlessExtra.current(), { ...ratio, color: '#abcdef', borderColor: '#dddddd' });

  const denied = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  const openPhoto = app(denied);
  const first = openPhoto();
  first.click('4:5');
  assert.deepEqual(first.current(), { ...ratio, ...black });
  first.click('흰색');
  const second = openPhoto();
  second.select('print');
  second.click('출력 규격 적용');
  assert.deepEqual(second.current(), { ...print, color: '#ffffff' });
});

test('a rejected photo edit does not replace the remembered appearance', () => {
  const storage = memoryStorage(JSON.stringify(styled));
  const photo = app(storage)({ ...ratio, ...styled }, false);
  photo.click('흰색');
  assert.deepEqual(photo.applied, [{ ...ratio, ...styled, color: '#ffffff' }]);
  assert.deepEqual(photo.current(), { ...ratio, ...styled });
  assert.deepEqual(storage.read(), styled);
});
