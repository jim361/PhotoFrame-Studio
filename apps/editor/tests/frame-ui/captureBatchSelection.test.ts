import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { Children, isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';
import ts from 'typescript';
import { applyCaptureBatch } from '../../src/batchEdit.ts';
import { initialEdit } from '../../src/editor.ts';
import type { Photo } from '../../src/editor';
import * as selection from '../../src/frame-ui/captureBatchSelection.ts';
import * as capture from '../../src/frame-ui/captureValues.ts';
import type CaptureBatchDialog from '../../src/frame-ui/CaptureBatchDialog';

function photo(id: string, filmName?: string): Photo {
  return { id, name: id + '.jpg', src: id, width: 640, height: 480, edit: { ...initialEdit, filmName } };
}

test('only stored film names match, with explicit protection for cleared films', () => {
  const same = photo('a', ' 500T ');
  const different = [photo('b', '250D'), photo('c', '250D AHU'), photo('d', 'Double-X'), photo('e', '500t')];
  const unrecorded = photo('500T-scan');
  const cleared = photo('f', '');
  const photos = [same, ...different, unrecorded, cleared];
  assert.deepEqual(selection.groupCaptureBatchPhotos(photos, ' 500T '), {
    same: [same], unrecorded: [unrecorded], different, cleared: [cleared],
  });
  assert.deepEqual(selection.groupCaptureBatchPhotos(photos, ''), {
    same: [], unrecorded: [unrecorded], different: [same, ...different], cleared: [cleared],
  });
});

test('the preview agrees with the batch transaction and protects accepted EXIF, legacy settings and intentional blanks', () => {
  const photos: Photo[] = [
    { ...photo('same', '500T'), metadata: { status: 'present', camera: 'Nikon F5', settings: 'ISO 250 f/4' } },
    { ...photo('cleared', ''), edit: { ...initialEdit, filmName: '', frameDesign: { metadataOverrides: { camera: '' } } },
      metadata: { status: 'present', details: { iso: 250 } } },
    photo('unrecorded'),
  ];
  const values = { camera: 'Nikon F5', filmName: '500T', iso: 500 };
  const ids = photos.map(({ id }) => id);
  const fill = applyCaptureBatch(photos, ids, values, false, () => {}, true);
  assert.equal(selection.captureBatchChangeCount(photos, values, false, true), 1);
  assert.deepEqual(fill.map((item, i) => item === photos[i]), [true, true, false]);
  assert.deepEqual(fill[2].edit.frameDesign?.metadataOverrides, { camera: 'Nikon F5', iso: 500 });
  const replace = applyCaptureBatch(photos, ids, values, false, () => {}, false);
  assert.equal(selection.captureBatchChangeCount(photos, values, false, false), 3);
  assert.deepEqual(replace.map(item => item.edit.filmName), ['500T', '500T', '500T']);
});

const dialogSource = ts.transpileModule(readFileSync(new URL('../../src/frame-ui/CaptureBatchDialog.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const require = createRequire(import.meta.url);

function renderDialog(props: Parameters<typeof CaptureBatchDialog>[0]) {
  const state: unknown[] = [];
  let slot = 0;
  const react = {
    useId: () => 'capture-batch',
    useRef: () => ({ current: null }),
    useEffect: () => {},
    useState: (initial: unknown) => {
      const index = slot++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], (next: unknown) => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
    },
  };
  const modules = {
    react, './captureBatchSelection.ts': selection, './captureValues': capture,
    './MetadataInput': { metadataInputLabels: { camera: '카메라' } }, './capture-batch-dialog.css': {},
  };
  const exports = {} as { default: typeof CaptureBatchDialog };
  compileFunction(dialogSource, ['require', 'exports'])((id: keyof typeof modules) => modules[id] ?? require(id), exports);
  return (attributes: Record<string, unknown>) => {
    slot = 0;
    function find(node: ReactNode): ReactElement<Record<string, unknown>> | undefined {
      for (const child of Children.toArray(node)) {
        if (!isValidElement<Record<string, unknown>>(child)) continue;
        if (Object.entries(attributes).every(([key, value]) => child.props[key] === value)) return child;
        const match = find(child.props.children as ReactNode);
        if (match) return match;
      }
    }
    const element = find(exports.default(props));
    assert.ok(element, JSON.stringify(attributes));
    return element.props;
  };
}

test('roll copy sends explicit selections once and drops protected exceptions when permission is revoked', () => {
  const photos = [photo('source', '500T'), photo('same-a', '500T'), photo('same-b', '500T'),
    photo('250D'), photo('other', '250D AHU'), photo('cleared', '')];
  const calls: unknown[] = [];
  const find = renderDialog({
    photos, request: { scope: 'roll', label: '현재 사진', values: { camera: 'Nikon F5', filmName: '500T' } },
    currentId: 'source', initialPhotoIds: photos.map(item => item.id),
    apply: (...args) => calls.push(args), close: () => {},
  });
  const target = (value: string) => find({ name: 'capture-batch-photo', value });
  const toggle = (node: ReturnType<typeof find>, checked: boolean) =>
    (node.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked } });
  const submit = () => find({ className: 'primary-button' });
  const click = (node: ReturnType<typeof find>) => (node.onClick as () => void)();
  const permission = () => find({ name: 'capture-batch-allow-protected' });

  assert.equal(submit().disabled, true);
  assert.equal(target('other').disabled, true);
  assert.equal(target('cleared').disabled, true);
  click(find({ 'data-capture-batch-select': 'same' }));
  assert.equal(target('same-a').checked, true);
  assert.equal(target('250D').checked, false);
  toggle(target('250D'), true);
  toggle(permission(), true);
  toggle(target('other'), true);
  toggle(permission(), false);
  toggle(permission(), true);
  assert.equal(target('other').checked, false);
  click(submit());
  assert.deepEqual(calls, [[['same-a', 'same-b', '250D'], { camera: 'Nikon F5', filmName: '500T' }, 'keep', true]]);

  toggle(target('other'), true);
  toggle(find({ name: 'capture-batch-overwrite' }), true);
  click(submit());
  assert.deepEqual(calls[1], [['same-a', 'same-b', '250D', 'other'], { camera: 'Nikon F5', filmName: '500T' }, 'keep', false]);
});

test('a camera-only preset protects known films in a batch and still applies directly to the current photo', () => {
  const known = photo('known', '250D');
  known.metadata = { status: 'present', camera: 'Old camera' };
  const calls: unknown[] = [];
  const props: Parameters<typeof CaptureBatchDialog>[0] = {
    photos: [known, photo('unknown')], currentId: 'known', initialPhotoIds: ['known', 'unknown'],
    request: { scope: 'selected', label: '카메라 프리셋', values: { camera: 'New camera' } },
    apply: (...args) => calls.push(args), close: () => {},
  };
  const batch = renderDialog(props);
  assert.equal(batch({ 'data-capture-batch-select': 'same' }).disabled, true);
  assert.equal(batch({ name: 'capture-batch-photo', value: 'known' }).disabled, true);
  // Preserve an explicitly selected, unrecorded target in general copy.
  assert.equal(batch({ name: 'capture-batch-photo', value: 'unknown' }).checked, true);
  assert.equal(batch({ name: 'capture-batch-photo', value: 'known' }).checked, false);
  const current = renderDialog({ ...props, request: { ...props.request, scope: 'current' } });
  const submit = current({ className: 'primary-button' });
  assert.equal(submit.disabled, false);
  (submit.onClick as () => void)();
  assert.deepEqual(calls, [[['known'], { camera: 'New camera' }, 'keep', false]]);
});

test('단일 사진의 기존 프리셋도 날짜·시간을 명시적으로 선택하고 표시 방식을 전달한다', () => {
  const calls: unknown[] = [];
  const values = { camera: 'F3', lens: '50mm', filmName: '400', date: '2026-12-31', time: '11:20', iso: 400, author: '작가' };
  const find = renderDialog({
    photos: [photo('a')], currentId: 'a', request: { scope: 'current', label: '구형 롤', values },
    apply: (...args) => calls.push(args), close: () => {},
  });
  const field = (value: string) => find({ name: 'capture-batch-field', value });
  const select = (value: string) => (field(value).onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
  const mode = (value: string) => (find({ name: 'capture-batch-visibility', value }).onChange as () => void)();
  const submit = () => (find({ className: 'primary-button' }).onClick as () => void)();
  for (const key of Object.keys(values)) assert.equal(field(key).checked, ['camera', 'lens', 'filmName'].includes(key));
  select('date');
  select('author');
  mode('hide');
  assert.equal(field('author').checked, false);
  assert.equal(field('author').disabled, true);
  submit();
  mode('show');
  submit();
  const applied = { camera: 'F3', lens: '50mm', filmName: '400', date: '2026-12-31' };
  assert.deepEqual(calls, [[['a'], applied, 'hide', false], [['a'], applied, 'show', false]]);
});

test('값이 같고 표시만 달라지는 경우에도 변경 장수와 실제 적용 결과가 일치한다', () => {
  const visible = photo('visible'), hidden = photo('hidden');
  const values = { camera: 'F3' };
  visible.edit.frameDesign = { basicCapture: true, fields: ['camera'], metadataOverrides: values };
  hidden.edit.frameDesign = { basicCapture: true, fields: [], metadataOverrides: values };
  const photos = [visible, hidden];
  for (const mode of ['keep', 'show', 'hide'] as const) {
    const count = selection.captureBatchChangeCount(photos, values, mode, false);
    assert.equal(count, mode === 'keep' ? 0 : 1);
    if (!count) continue;
    const result = applyCaptureBatch(photos, photos.map(item => item.id), values, mode, () => {});
    assert.equal(result.filter((item, index) => item !== photos[index]).length, count);
    for (const item of result) {
      assert.deepEqual(item.edit.frameDesign?.fields, mode === 'hide' ? [] : ['camera']);
      assert.deepEqual(item.edit.frameDesign?.metadataOverrides, values);
    }
  }
});
