import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as libraryApi from '../../src/frame-ui/styleLibrary.ts';
import type { DesignFrameSettings } from '../../src/frame-ui/settings';

const require = createRequire(import.meta.url);
const source = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/StyleLibraryControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const load = new vm.Script(`(function(require, module, exports) { ${source}\n})`).runInThisContext();

function controls(library: Pick<typeof libraryApi.frameStyleLibrary, 'getSnapshot'> & Partial<typeof libraryApi.frameStyleLibrary>) {
  const module = { exports: {} };
  load((id: string) => {
    if (id === './styleLibrary') return { ...libraryApi, frameStyleLibrary: library };
    if (id === 'react') return { ...React, useSyncExternalStore: (_: unknown, read: () => unknown) => read() };
    return require(id);
  }, module, module.exports);
  return (module.exports as typeof import('../../src/frame-ui/StyleLibraryControls')).StyleLibraryControls;
}

type Element = React.ReactElement<Record<string, any>>;
function elements(node: React.ReactNode): Element[] {
  const all: Element[] = [];
  React.Children.forEach(node, child => {
    if (React.isValidElement<Record<string, any>>(child)) all.push(child, ...elements(child.props.children));
  });
  return all;
}
function button(tree: React.ReactNode, label: string) {
  const found = elements(tree).find(node => node.type === 'button' && node.props.children === label);
  assert.ok(found, label);
  return found.props;
}
const sourcePhoto: DesignFrameSettings = { frame: 'gallery', frameWidth: 12, caption: '첫 사진', frameDesign: { author: '첫 작가', fit: 'cover', positionX: .2 } };
const targetPhoto: DesignFrameSettings = { frame: 'white', frameWidth: 3, caption: '둘째 사진', frameDesign: { author: '둘째 작가', positionX: .8 } };

test('session paste survives unmount and remains available when permanent storage is unavailable', () => {
  const StyleLibraryControls = controls({ getSnapshot: () => ({ entries: [], canWrite: false }) });
  function mount(edit: DesignFrameSettings) {
    let tree: React.ReactNode;
    const patches: Partial<DesignFrameSettings>[] = [];
    function Probe() { return tree = StyleLibraryControls({ edit, update: patch => patches.push(patch) }); }
    const html = renderToStaticMarkup(React.createElement(Probe));
    return { tree, html, patches };
  }
  const layout = { positions: { caption: { x: .2, y: .9 } }, styles: { caption: { size: 125 } } };
  const signature: DesignFrameSettings = { ...sourcePhoto, frame: 'split-signature',
    frameDesign: { ...sourcePhoto.frameDesign, footerLayout: layout } };
  const target: DesignFrameSettings = { ...targetPhoto, frameDesign: { ...targetPhoto.frameDesign,
    footerLayout: { positions: { logo: { x: .7, y: .3 } }, styles: { author: { font: 'mono' } } },
    metadataOverrides: { lens: '둘째 렌즈' } } };
  const first = mount(signature);
  assert.ok(first.html.includes('영구 저장할 수 없습니다'));
  assert.ok(first.html.includes('각 사진의 문구와 촬영 정보는 유지됩니다'));
  const [library, management] = elements(first.tree).filter(node => node.type === 'details');
  assert.equal(library.props.open, undefined);
  assert.equal(elements(library.props.children).find(node => node.type === 'summary')?.props.children, '내 프레임 스타일');
  assert.equal(management.props.open, undefined);
  assert.equal(button(first.tree, '현재 스타일 저장').disabled, true);
  assert.equal(button(first.tree, '붙여넣기').disabled, true);
  button(first.tree, '프레임 복사').onClick();
  assert.deepEqual(first.patches, []);
  const second = mount(target);
  assert.equal(button(second.tree, '붙여넣기').disabled, false);
  button(second.tree, '붙여넣기').onClick();
  assert.deepEqual(second.patches, [libraryApi.frameStylePatch(libraryApi.extractFrameStyle(signature), target)]);
  const after = { ...target, ...second.patches[0] };
  assert.equal(after.caption, '둘째 사진');
  assert.equal(after.frameDesign!.author, '둘째 작가');
  assert.equal(after.frameDesign!.positionX, .8);
  assert.equal(after.frameDesign!.fit, 'cover');
  assert.deepEqual(after.frameDesign!.metadataOverrides, { lens: '둘째 렌즈' });
  assert.deepEqual(after.frameDesign!.footerLayout, layout);
  assert.notEqual(after.frameDesign!.footerLayout, layout);
  button(mount({ ...signature, frameDesign: sourcePhoto.frameDesign }).tree, '프레임 복사').onClick();
  const legacyPaste = mount(after);
  button(legacyPaste.tree, '붙여넣기').onClick();
  assert.equal(Object.hasOwn(legacyPaste.patches[0].frameDesign!, 'footerLayout'), false);
});

test('name validation surfaces control characters and save uses the finished Korean composition', () => {
  const names: string[] = [];
  const StyleLibraryControls = controls({
    getSnapshot: () => ({ entries: [], canWrite: true }),
    add(name) { names.push(name); return Promise.resolve('new'); },
  });
  const input = (tree: React.ReactNode) => elements(tree).find(node => node.type === 'input' && node.props.type === 'text')!.props;
  let step = 0;
  const steps = [
    (tree: React.ReactNode) => input(tree).onChange({ target: { value: '봄\u200b날' } }),
    (tree: React.ReactNode) => {
      assert.equal(input(tree)['aria-invalid'], true);
      const error = elements(tree).find(node => node.props.id === input(tree)['aria-describedby']);
      assert.match(error?.props.children, /제어 문자/);
      button(tree, '현재 스타일 저장').onClick();
      assert.deepEqual(names, []);
      input(tree).onCompositionStart();
      input(tree).onChange({ target: { value: 'ㅎ' } });
    },
    (tree: React.ReactNode) => {
      assert.equal(button(tree, '현재 스타일 저장').disabled, true);
      button(tree, '현재 스타일 저장').onClick();
      assert.deepEqual(names, []);
      input(tree).onCompositionEnd({ currentTarget: { value: '한글 스타일' } });
    },
    (tree: React.ReactNode) => {
      assert.equal(input(tree).value, '한글 스타일');
      assert.equal(input(tree)['aria-invalid'], undefined);
      button(tree, '현재 스타일 저장').onClick();
      assert.deepEqual(names, ['한글 스타일']);
    },
  ];
  function Probe() {
    const [, refresh] = React.useReducer((n: number) => n + 1, 0);
    const tree = StyleLibraryControls({ edit: sourcePhoto, update: () => assert.fail('saving is not applying') });
    const action = steps[step++];
    if (action) { action(tree); refresh(); }
    return tree;
  }
  renderToStaticMarkup(React.createElement(Probe));
  assert.equal(step, steps.length + 1);
});

test('selecting a stored style and applying it emits one photo patch even without write support', () => {
  const saved = libraryApi.extractFrameStyle(sourcePhoto);
  const StyleLibraryControls = controls({
    getSnapshot: () => ({ entries: [{ id: 'one', name: '전시 스타일', style: saved }], canWrite: false }),
  });
  const patches: Partial<DesignFrameSettings>[] = [];
  let step = 0;
  function Probe() {
    const tree = StyleLibraryControls({ edit: targetPhoto, update: patch => patches.push(patch) });
    if (step++ === 0) elements(tree).find(node => node.type === 'select')!.props.onChange({ target: { value: 'one' } });
    return tree;
  }
  function Apply() {
    const tree = Probe();
    if (step === 2) {
      assert.equal(button(tree, '현재 설정으로 덮어쓰기').disabled, true);
      assert.equal(button(tree, '적용').disabled, false);
      button(tree, '적용').onClick();
    }
    return tree;
  }
  renderToStaticMarkup(React.createElement(Apply));
  assert.deepEqual(patches, [libraryApi.frameStylePatch(saved, targetPhoto)]);
});

test('saving a place requires opt-in and existing combined styles keep the receiving place', () => {
  const sample: DesignFrameSettings = { ...sourcePhoto, frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#000000' }, filmName: '500T' };
  const full = libraryApi.extractRollStyle(sample);
  const entries = [{ id: 'full', name: '한 번에', style: full }, { id: 'old', name: '이전', style: libraryApi.extractFrameStyle(sample) }];
  const patches: Partial<DesignFrameSettings>[] = [], stored: libraryApi.FrameStyle[] = [];
  const StyleLibraryControls = controls({
    getSnapshot: () => ({ entries, canWrite: true }),
    add(_name, value) { stored.push(value); return Promise.resolve('full'); },
  });
  let step = 0;
  function Probe() {
    const tree = StyleLibraryControls({ edit: step < 2 ? sample : targetPhoto, update: patch => patches.push(patch) });
    const select = elements(tree).find(node => node.type === 'select')!.props;
    const roll = elements(tree).find(node => node.type === 'input' && node.props.type === 'checkbox')!.props;
    if (step === 0) {
      assert.equal(roll.checked, true);
      elements(tree).find(node => node.type === 'input' && node.props.type === 'text')!.props.onChange({ target: { value: '한 번에' } });
    } else if (step === 1) {
      button(tree, '현재 스타일 저장').onClick();
      assert.deepEqual(stored, [full]);
      select.onChange({ target: { value: 'full' } });
    } else if (step === 2) {
      button(tree, '적용').onClick();
      assert.deepEqual(patches, [libraryApi.frameStylePatch(full, targetPhoto)]);
      assert.equal('caption' in patches[0], false);
      select.onChange({ target: { value: 'old' } });
    } else if (step === 3) {
      assert.equal(roll.checked, false);
    }
    step++;
    return tree;
  }
  renderToStaticMarkup(React.createElement(Probe));
  assert.equal(step, 4);
});

test('저장한 문구 적용은 대체 수를 알리고 현재 대상에 한해 명시적으로 선택한다', () => {
  const style = libraryApi.extractFrameStyle(sourcePhoto, true);
  const StyleLibraryControls = controls({
    getSnapshot: () => ({ entries: [{ id: 'one', name: '저장본', style }], canWrite: true }),
  });
  const patches: Partial<DesignFrameSettings>[] = [];
  let step = 0;
  function Probe() {
    const tree = StyleLibraryControls({ edit: targetPhoto, update: patch => patches.push(patch) });
    const all = elements(tree);
    const copy = all.find(node => node.type === 'label' && renderToStaticMarkup(node).includes('기존 문구 대체 1장'));
    if (step === 0) all.find(node => node.type === 'select')!.props.onChange({ target: { value: 'one' } });
    else {
      assert.ok(copy);
      const check = elements(copy).find(node => node.type === 'input')!.props;
      assert.equal(check.checked, step === 2);
      if (step === 1) {
        button(tree, '적용').onClick();
        assert.equal(patches[0].caption, undefined);
        check.onChange({ target: { checked: true } });
      } else if (step === 2) {
        button(tree, '적용').onClick();
        assert.equal(patches[1].caption, sourcePhoto.caption);
      }
    }
    step++;
    return tree;
  }
  renderToStaticMarkup(React.createElement(Probe));
  assert.equal(step, 4);
});
