import './frame-ui/mockLogos.ts';
import test from 'node:test';
import * as frameText from '../src/frameText.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { basicLogoMark, finishBasicFrame, frameGeometry, initialEdit, paintFrameText, demoPhotos } from '../src/editor.ts';
import { designedGeometry } from '../src/frame-ui/geometry.ts';
import * as frameSettings from '../src/frame-ui/settings.ts';
import { designedFrames, frameMargins, supportsFrameMargins, validFrameMargins } from '../src/frame-ui/settings.ts';
import type { FrameKind } from '../src/frame-ui/settings';
import type { FramePreviewCapture } from '../src/frame-ui/previewCapture';
import { footerPosition } from '../src/frame-ui/footerSnap.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { emptyHistory, recordEdit, travelHistory } from '../src/editHistory.ts';
import * as documents from '../src/workspaceDocument.ts';

const margins = { top: 2, right: 4, bottom: 8, left: 12 };
const edit = { ...initialEdit, frameMargins: margins };

test('independent sides use the cropped short edge once and keep a minimum footer', () => {
  for (const frame of ['white', 'instant', 'gallery'] as const) {
    assert.ok(supportsFrameMargins(frame));
    const settings = { ...edit, frame, frameDesign: { footerHeight: 6 } };
    const g = frameGeometry(1000, 500, settings, Infinity);
    assert.deepEqual([g.width, g.height, g.x, g.y], [1080, frame === 'gallery' ? 575 : 550, 60, 10]);
    assert.deepEqual([g.imageWidth, g.imageHeight], [1000, 500]);
    const cropped = frameGeometry(1000, 500, { ...settings, geometry: { rotation: 90, crop: { x: 0, y: 0, width: .5, height: 1 } } }, Infinity);
    assert.deepEqual(cropped, frameGeometry(500, 500, settings, Infinity));
    const scaled = frameGeometry(1000, 500, settings, 540);
    assert.equal(scaled.width, 540); assert.equal(scaled.x, 30); assert.equal(scaled.y, 5);
  }
  const zero = { ...edit, frameMargins: { top: 0, right: 0, bottom: 0, left: 0 }, caption: '빛' };
  const captioned = frameGeometry(1000, 500, zero, Infinity);
  assert.ok(captioned.height > 500); assert.equal(captioned.x, 0);
  assert.equal(frameGeometry(1000, 500, { ...zero, caption: '' }, Infinity).height, 500);
});

test('basic manual heights use the rotated crop and retain legacy instant height when inactive', () => {
  const geometry = { rotation: 90 as const, crop: { x: 0, y: 0, width: .35, height: 1 } };
  for (const frame of ['white', 'instant'] as const) {
    const settings = { ...edit, frame, geometry, frameDesign: { instantFooterHeight: 30, footerHeights: { [frame]: 0 } } };
    const empty = frameGeometry(1000, 500, settings, Infinity);
    assert.equal(empty.height, empty.y + empty.imageHeight);
    assert.equal(Math.min(empty.imageWidth, empty.imageHeight), 350);
    const tall = frameGeometry(1000, 500, { ...settings, frameDesign: { ...settings.frameDesign, footerHeights: { [frame]: 40 } } }, Infinity);
    assert.equal(tall.height - tall.y - tall.imageHeight, 140);
    const captioned = frameGeometry(1000, 500, { ...settings, caption: '빛' }, Infinity);
    assert.ok(captioned.footerHeight!.minFooterHeightPercent! > 0);
    assert.equal(captioned.footerHeight!.footerHeightPercent, captioned.footerHeight!.minFooterHeightPercent);
    const inactive = frameGeometry(1000, 500, { ...settings, frameDesign: { instantFooterHeight: 30,
      footerHeights: { [frame === 'white' ? 'instant' : 'white']: 0 } } }, Infinity);
    assert.deepEqual(inactive, frameGeometry(1000, 500, { ...settings, frameDesign: { instantFooterHeight: 30 } }, Infinity));
    assert.equal(inactive.height - inactive.y - inactive.imageHeight, frame === 'instant' ? 105 : 28);
  }
});

test('changing a single side preserves the other photo coordinates and minimums', () => {
  for (const frame of ['white', 'instant', 'gallery'] as const) {
    const settings = { ...edit, frame, frameMargins: { ...margins, bottom: 40 } };
    const base = frameGeometry(1000, 500, settings, Infinity);
    for (const side of ['top', 'right', 'left', 'bottom'] as const) {
      const next = frameGeometry(1000, 500, { ...settings, frameMargins: { ...settings.frameMargins, [side]: settings.frameMargins[side] - 1 } }, Infinity);
      assert.equal(next.x, base.x - (side === 'left' ? 5 : 0));
      assert.equal(next.y, base.y - (side === 'top' ? 5 : 0));
      assert.equal(next.width, base.width - (side === 'left' || side === 'right' ? 5 : 0));
      assert.equal(next.height, base.height - (side === 'top' || side === 'bottom' ? 5 : 0));
    }
  }
});

test('fixed templates and none preserve their original geometry with stored independent sides', () => {
  for (const frame of ['none', ...designedFrames.filter(frame => frame !== 'gallery')] as FrameKind[]) {
    assert.equal(supportsFrameMargins(frame), false);
    for (const edge of [128, 1280, Infinity]) {
      const value = { ...initialEdit, frame };
      assert.deepEqual(frameGeometry(600, 400, { ...value, frameMargins: margins }, edge), frameGeometry(600, 400, value, edge));
    }
  }
  const gallery = { ...edit, frame: 'gallery' as const };
  assert.ok(designedGeometry(8192, 3000, gallery, Infinity).width > 8192);
  assert.throws(() => designedGeometry(16384, 3000, gallery, Infinity), /16384/);
});

test('centered legacy caption follows the photo with asymmetric sides', () => {
  const settings = { ...edit, caption: '작품명' };
  const g = frameGeometry(1000, 500, settings, Infinity), calls: any[][] = [];
  const context = { canvas: { width: g.width, height: g.height }, measureText: () => ({ width: 20 }), fillText: (...args: any[]) => calls.push(args) };
  paintFrameText(context as any, g, 1000, 500, settings);
  assert.equal(calls[0][1], g.x + g.imageWidth / 2);
  assert.notEqual(calls[0][1], g.width / 2);
});

test('basic frame preview repaints visible captions and manual capture text at display density', async t => {
  const calls: unknown[][] = [];
  const target = { width: 0, height: 0, getContext: () => ({ measureText: () => ({ width: 20 }),
    drawImage: (...args: unknown[]) => calls.push(['photo', ...args]), scale: (...args: number[]) => calls.push(['scale', ...args]),
    fillText: (...args: unknown[]) => calls.push(['caption', ...args]) }) };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => target } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document'); });
  const manual = { ...initialEdit, frameDesign: { basicCapture: true as const, fields: ['camera' as const], metadataOverrides: { camera: '서울 A7' } } };
  for (const [settings, expected] of [[{ ...edit, caption: '작품명' }, '작품명'], [manual, '서울 A7']] as const) {
    calls.length = 0;
    const g = frameGeometry(640, 400, settings, 1280);
    const source = { width: g.width, height: g.height };
    const context = { canvas: source, measureText: () => ({ width: 20 }), fillText: () => {} };
    assert.equal(await finishBasicFrame(context as any, g, 640, 400, settings, undefined, 1664), target);
    const density = 1664 / g.width;
    assert.deepEqual([target.width, target.height, source.width, source.height], [1664, Math.round(g.height * density), 0, 0]);
    assert.deepEqual(calls.map(args => args[0]), ['photo', 'scale', 'caption']);
    assert.deepEqual(calls[1], ['scale', density, density]);
    assert.equal(calls[2][1], expected);
    assert.equal(calls[2][2], g.x + g.imageWidth / 2);
  }
  const hidden = { ...manual, frameDesign: { ...manual.frameDesign, fields: [] } };
  const g = frameGeometry(640, 400, hidden, 1280);
  const source = { width: g.width, height: g.height };
  assert.equal(await finishBasicFrame({ canvas: source } as any, g, 640, 400, hidden, undefined, 1664), source);
});

test('instant logo stays in the footer below text and ignores an inherited designed-frame brand', () => {
  const plain = { ...initialEdit, frame: 'instant' as const, frameDesign: { logo: 'nikon' as const },
    caption: 'Tokyo', frameMargins: { top: 3, right: 3, bottom: 0, left: 3 } };
  const old = frameGeometry(800, 500, plain, 800);
  assert.equal(basicLogoMark(old, plain), undefined);
  const withLogo = { ...plain, frameDesign: { ...plain.frameDesign, instantLogo: 'nikon' as const } };
  const geometry = frameGeometry(800, 500, withLogo, 800);
  const mark = basicLogoMark(geometry, withLogo)!;
  const calls: any[][] = [];
  const context = { canvas: geometry, measureText: () => ({ width: 20 }), fillText: (...args: any[]) => calls.push(args) };
  paintFrameText(context as any, geometry, 800, 500, withLogo);
  assert.equal(mark.brand.id, 'nikon');
  assert.ok(geometry.y + geometry.imageHeight < calls[0][2] && calls[0][2] < mark.y);
  assert.ok(mark.y + mark.height < geometry.height);
});

test('basic caption and logo can move independently while film and footer dimensions stay in place', () => {
  const legacy = { ...initialEdit, frame: 'instant' as const, caption: 'TOKYO', filmName: 'Film',
    frameDesign: { instantLogo: 'nikon' as const, logoSizePercent: 150, logoPositionX: 0 } };
  const basic = frameGeometry(800, 500, legacy, 800);
  const oldLogo = basicLogoMark(basic, legacy)!;
  assert.equal(oldLogo.x + oldLogo.width / 2, basic.x + basic.imageWidth / 2);
  const moved = { ...legacy, frameDesign: { ...legacy.frameDesign,
    decorationPositions: { caption: { x: 0, y: 1 }, logo: { x: 1, y: 0 } } } };
  assert.deepEqual(frameGeometry(800, 500, moved, 800), basic);
  const nextLogo = basicLogoMark(basic, moved)!;
  assert.ok(nextLogo.x > oldLogo.x && nextLogo.y < oldLogo.y);
  assert.equal(nextLogo.width, oldLogo.width);
  const lines = (edit: typeof legacy) => {
    const calls: any[][] = [];
    const context = { canvas: basic, save() {}, restore() {}, measureText: () => ({ width: 32 }) };
    paintFrameText(context as any, basic, 800, 500, edit, undefined, (...args) => calls.push(args));
    return calls;
  };
  const previous = lines(legacy), next = lines(moved);
  assert.ok(next[0][1] < previous[0][1] && next[0][2] > previous[0][2]);
  assert.deepEqual(previous[1], next[1]);
});

test('an instant footer can share its height with a manually placed logo and preserves the photo geometry', () => {
  const edit = { ...initialEdit, frame: 'instant' as const, frameWidth: 2, caption: 'TOKYO', captionSize: 120, filmName: 'Kodak Vision3 500T',
    frameDesign: { basicCapture: true as const, author: 'Writer', fields: ['camera', 'film'] as ('camera' | 'film')[],
      metadataOverrides: { camera: 'Nikon F5' }, instantLogo: 'nikon' as const,
      decorationPositions: { logo: { x: .25, y: .1 } } } };
  const original = frameGeometry(1500, 1000, edit, Infinity);
  const compact = { ...edit, frameDesign: { ...edit.frameDesign, instantFooterHeight: 0 } };
  const shorter = frameGeometry(1500, 1000, compact, Infinity);
  assert.equal(original.height - shorter.height, 160);
  assert.deepEqual([shorter.width, shorter.x, shorter.y, shorter.imageWidth, shorter.imageHeight],
    [original.width, original.x, original.y, original.imageWidth, original.imageHeight]);
  const bigger = frameGeometry(1500, 1000, { ...compact, frameDesign: { ...compact.frameDesign, instantFooterHeight: 30 } }, Infinity);
  assert.equal(bigger.height - bigger.y - bigger.imageHeight, 300);
  const stacked = { ...compact, frameDesign: { ...compact.frameDesign, decorationPositions: undefined } };
  assert.equal(frameGeometry(1500, 1000, stacked, Infinity).height, original.height);
  const mark = basicLogoMark(shorter, compact)!;
  assert.equal(mark.height, 100);
  assert.ok(mark.y >= shorter.y + shorter.imageHeight && mark.y + mark.height <= shorter.height);
});

test('basic legacy roles keep untouched rows intact and detach only the selected field from a mixed row', () => {
  const metadata = { status: 'present' as const, date: '2026.11.05', lens: 'Nikon F5', settings: 'F2 · ISO100' };
  for (const frame of ['white', 'instant'] as const) {
    const settings = { ...initialEdit, frame, caption: 'TOKYO', filmName: 'Kodak Vision3 500T',
      frameDesign: { basicCapture: true as const, author: 'y_stone02', dateStyle: 'dots' as const, metadataOverrides: { camera: 'Nikon F5' },
        fields: ['camera', 'film', 'date', 'lens', 'iso', 'aperture', 'shutter', 'focalLength'] as const,
        whiteLogo: 'nikon' as const, instantLogo: 'nikon' as const, footerHeights: { [frame]: 60 },
        decorationPositions: { logo: { x: .25, y: .1 } } } };
    const edit = { ...settings, frameDesign: { ...settings.frameDesign, fields: [...settings.frameDesign.fields] } };
    const geometry = frameGeometry(800, 500, edit, Infinity, metadata);
    const paint = (value: typeof edit, capture?: FramePreviewCapture, band = false) => {
      const calls: [string, number, number][] = [];
      const record = (text: string, x: number, y: number) => { calls.push([text, x, y]); };
      const context = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
        measureText: (text: string) => ({ width: text.length * 5 }), fillText: record };
      paintFrameText(context as any, geometry, 800, 500, value, metadata, band ? record : undefined, capture);
      return calls;
    };
    const before: FramePreviewCapture = { lines: [] };
    const original = paint(edit, before);
    const [caption, author, camera, film] = original;
    assert.deepEqual(original.map(([text]) => text), ['TOKYO', 'y_stone02', '2026.11.05 · Nikon F5', 'Nikon F5 · F2 · ISO100 · Kodak Vision3 500T']);
    assert.deepEqual(paint(edit), original);
    assert.deepEqual(before.footerLayout?.elements.map(({ id, block, text }) => [id, block, text]), [
      ['caption', 'caption', 'TOKYO'], ['author', 'author', 'y_stone02'], ['camera', 'camera', 'Nikon F5'], ['film', 'film', 'Kodak Vision3 500T'],
    ]);
    const { bounds, elements } = before.footerLayout!;
    const unchanged = Object.fromEntries(elements.map(e => [e.id, footerPosition(bounds, e.box)]));
    assert.deepEqual(paint({ ...edit, frameDesign: { ...edit.frameDesign,
      decorationPositions: { ...edit.frameDesign.decorationPositions, ...unchanged } } }), original);
    for (const role of ['author', 'camera', 'film'] as const) {
      const moved = { ...edit, frameDesign: { ...edit.frameDesign,
        decorationPositions: { ...edit.frameDesign.decorationPositions, [role]: { x: 1, y: 0 } } } };
      const after: FramePreviewCapture = { lines: [] };
      const output = paint(moved, after);
      assert.deepEqual(paint(moved, undefined, true), output, 'band measurement follows the actual paint');
      assert.deepEqual(frameGeometry(800, 500, moved, Infinity, metadata), geometry);
      assert.deepEqual(basicLogoMark(geometry, moved), basicLogoMark(geometry, edit));
      const { elements, bounds } = after.footerLayout!;
      const handle = elements.find(element => element.id === role)!;
      assert.ok(Math.abs(handle.box.y - bounds.y) < 1e-10 && Math.abs(handle.box.x + handle.box.width - bounds.x - bounds.width) < 1e-10);
      assert.deepEqual(elements.filter(e => e.id !== role), before.footerLayout!.elements.filter(e => e.id !== role));
      assert.deepEqual(output[0], caption);
      assert.deepEqual(output.map(([text]) => text), ['TOKYO', author[0], ...(role === 'camera' ? ['2026.11.05', 'Nikon F5'] : [camera[0]]),
        ...(role === 'film' ? ['Nikon F5 · F2 · ISO100', 'Kodak Vision3 500T'] : [film[0]])]);
      if (role !== 'author') assert.deepEqual(output[1], author);
      for (const [row, prefix] of [[camera, '2026.11.05'], [film, 'Nikon F5 · F2 · ISO100']] as const) {
        const rest = output.find(([text]) => text === prefix);
        if (rest) assert.deepEqual(rest.slice(1), [row[1] - (row[0].length - prefix.length) * 2.5, row[2]]);
        else assert.deepEqual(output.find(([text]) => text === row[0]), row);
      }
    }
  }
});

test('old basic captureFields expose only painted camera and film, including equal labels', () => {
  const settings = { ...initialEdit, caption: '', filmName: 'Same', captureFields: ['camera' as const],
    frameDesign: { author: 'hidden', decorationPositions: { camera: { x: 0, y: 0 }, film: { x: 1, y: 1 } } } };
  const metadata = { status: 'present' as const, camera: 'Same' };
  const capture: FramePreviewCapture = { lines: [] };
  const ctx = { save() {}, restore() {}, measureText: (text: string) => ({ width: text.length * 5 }) };
  const geometry = frameGeometry(800, 500, settings, Infinity, metadata);
  paintFrameText(ctx as any, geometry, 800, 500, settings, metadata, () => {}, capture);
  const { elements, bounds } = capture.footerLayout!;
  assert.deepEqual(elements.map(e => [e.id, e.block, e.text]), [['camera', 'camera', 'Same'], ['film', 'film', 'Same']]);
  assert.equal(elements[0].box.x, bounds.x);
  assert.ok(elements[0].box.y < elements[1].box.y);
  const hidden: FramePreviewCapture = { lines: [] };
  paintFrameText(ctx as any, geometry, 800, 500, { ...settings, captureFields: [], filmName: '' }, metadata, () => {}, hidden);
  assert.deepEqual(hidden.lines, []);
  assert.equal(hidden.footerLayout, undefined);
});

test('the first basic logo move preserves the reserved stack while existing unmarked logo positions keep the shared footer', () => {
  for (const frame of ['instant', 'white'] as const) {
    const heights = [{}, { footerHeights: { [frame]: 0 } }, { footerHeights: { [frame]: 60 } },
      ...(frame === 'instant' ? [{ instantFooterHeight: 0 }, { instantFooterHeight: 60 }] : [])];
    for (const height of heights) for (const edge of [Infinity, 800]) {
      const settings = { ...initialEdit, frame, caption: 'TOKYO', filmName: 'Kodak Vision3 500T',
        frameDesign: { ...height, basicCapture: true as const, author: 'y_stone02', whiteLogo: 'nikon' as const,
          instantLogo: 'nikon' as const, fields: ['camera', 'film'] as ('camera' | 'film')[], metadataOverrides: { camera: 'Nikon F5' } } };
      const render = (edit: typeof settings) => {
        const geometry = frameGeometry(1500, 1000, edit, edge);
        const calls: [string, number, number][] = [];
        const ctx = { measureText: (s: string) => ({ width: s.length * 8 }) };
        paintFrameText(ctx as any, geometry, 1500, 1000, edit, undefined, (...args) => calls.push(args));
        return { geometry, calls, mark: basicLogoMark(geometry, edit)! };
      };
      const move = (logo: { x: number; y: number; keepReserve?: true }) =>
        render({ ...settings, frameDesign: { ...settings.frameDesign, decorationPositions: { logo } } } as typeof settings);
      const original = render(settings), legacy = move({ x: .25, y: .1 });
      for (const position of [{ x: .25, y: .1 }, { x: 1, y: 0 }]) {
        const next = move({ ...position, keepReserve: true });
        assert.deepEqual(next.geometry, original.geometry);
        assert.deepEqual(next.calls, original.calls);
        assert.ok(next.mark.y < original.mark.y);
        assert.equal(next.mark.height, original.mark.height);
      }
      if (edge === Infinity && 'footerHeights' in height) {
        if (height.footerHeights![frame] === 0) assert.equal(original.geometry.height - legacy.geometry.height, 150);
        else assert.equal(legacy.calls[1][2] - original.calls[1][2], 75);
      }
    }
  }
});

test('instant frame keeps its asymmetric default margins', () => {
  assert.deepEqual(frameMargins({ ...initialEdit, frame: 'instant' }), { top: 6, right: 6, bottom: 16.8, left: 6 });
});

test('independent margin edits and reset travel through existing undo/redo without sharing nested values', () => {
  const original = { ...edit, caption: '보존할 문구', frameMargins: { ...margins } };
  const changed = { ...original, frameMargins: { ...margins, left: 23 } };
  const history = recordEdit(emptyHistory<typeof changed>(), original, changed);
  const undo = travelHistory(history, changed, 'undo');
  assert.deepEqual(undo.value, original);
  changed.frameMargins.left = 40;
  const redo = travelHistory(undo.history, undo.value, 'redo');
  assert.equal(redo.value.frameMargins.left, 23);
  assert.equal(redo.value.caption, original.caption);
});

test('margin validation rejects partial, inherited, accessor, hidden and nonfinite values without reading getters', () => {
  for (const value of [null, [], { top: 1 }, { ...margins, right: 41 }, { ...margins, bottom: -1 }, { ...margins, top: NaN },
    { ...margins, left: Infinity }, { ...margins, top: '2' }, { ...margins, extra: 1 }, Object.create(margins),
    { ...margins, [Symbol()]: 1 }, Object.defineProperty({ ...margins }, 'left', { enumerable: false }),
    Object.defineProperty({ ...margins }, 'left', { get() { assert.fail('getter invoked'); } })]) {
    assert.equal(validFrameMargins(value), false);
  }
  assert.ok(validFrameMargins({ top: 0, right: 40, bottom: .1, left: 12 }));
});

test('v6 workspace validates all four sides before saving and old versions reject even undefined new keys', () => {
  const base = { format: 'photoframe-workspace', version: 6, selectedId: 'one', photos: [{
    id: 'one', name: 'source', demoId: 'mountains', engine: 'canvas', width: 640, height: 480, edit: { ...initialEdit },
  }] };
  for (const value of [null, {}, { ...margins, top: -1 }, { ...margins, right: 40.1 }, { ...margins, bottom: NaN },
    { ...margins, extra: 1 }, Object.defineProperty({ ...margins }, 'left', { get() { assert.fail('getter invoked'); } })]) {
    assert.throws(() => documents.validateWorkspaceSnapshot({ ...base, photos: [{ ...base.photos[0], edit: { ...initialEdit, frameMargins: value } }] }));
  }
  for (const version of [2, 3, 4, 5]) {
    assert.throws(() => documents.validateWorkspaceSnapshot({ ...base, version, photos: [{ ...base.photos[0], edit: { ...initialEdit, frameMargins: undefined } }] }));
  }
});

test('v6 Canvas and LightCraft files round-trip original bytes, metadata and independent sides', async () => {
  const bytes = readFileSync(new URL('./fixtures/base.png', import.meta.url));
  const assets = new Map([['photo', new Blob([bytes], { type: 'image/png' })]]);
  for (const native of [false, true]) {
    const source: any = { format: 'photoframe-workspace', version: 6, selectedId: 'one', photos: [{
      id: 'one', engine: native ? 'lightcraft' : 'canvas', name: '한글.png', width: 1, height: 1, assetKey: 'photo',
      ...(native ? { original: { assetKey: 'photo', width: 1, height: 1 } } : {}),
      edit: { ...(native ? { native: initialNativeSettings() } : initialEdit), frame: 'gallery', frameWidth: 6, caption: '빛',
        frameMargins: { ...margins }, frameDesign: { logo: 'canon', metadataOverrides: { camera: '직접 이름', iso: null }, fields: ['camera', 'film'] }, filmName: 'Portra' },
      metadata: { status: 'present', camera: '원본 카메라', details: { iso: 100, make: 'Canon' } },
    }] };
    const before = structuredClone(source);
    const file = await documents.writeWorkspaceFile(source, assets);
    const reopened = await documents.readWorkspaceFile(file);
    assert.deepEqual(reopened.snapshot, before);
    assert.deepEqual(await reopened.assets.get('photo')!.arrayBuffer(), await assets.get('photo')!.arrayBuffer());
    assert.deepEqual(await (await documents.writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
    for (const version of [1, 2, 3, 4, 5]) assert.throws(() => documents.validateWorkspaceSnapshot({ ...source, version }));
    source.photos[0].edit.frameMargins.left = 40;
    assert.deepEqual(reopened.snapshot.photos[0].edit.frameMargins, margins);
  }
});

test('session capture selects v6 only for stored margins and clears back to legacy versions', async () => {
  const code = ts.transpileModule(readFileSync(new URL('../src/workspaceSession.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const deps: Record<string, unknown> = {
    './editor': { demoPhotos }, './desktopIO': { isDesktop: () => false },
    './workspaceSaveQueue': { WorkspaceSaveQueue: class {} }, './workspaceStorage': {}, './externalLut.ts': {},
    './frame-ui/settings.ts': frameSettings,
    './workspaceDocument': documents, './imagePreflight': {}, './imageFormat.ts': {}, './frameText.ts': frameText, './nativeSettings': { initialNativeSettings },
  };
  const module = { exports: {} as any };
  vm.compileFunction(code, ['require', 'module', 'exports', 'location'])((key: string) => {
    assert.ok(key in deps, key); return deps[key];
  }, module, module.exports, { search: '' });
  for (const frame of ['white', 'gallery'] as const) {
    const photo = structuredClone(demoPhotos[0]);
    photo.edit = { ...photo.edit, frame, frameMargins: { ...margins } };
    const saved = await module.exports.workspaceSession.capture([photo], photo.id);
    assert.equal(saved.snapshot.version, 6);
    photo.edit.frameMargins.left = 40;
    assert.equal(saved.snapshot.photos[0].edit.frameMargins.left, 12);
    photo.edit.frameMargins = undefined;
    const legacy = await module.exports.workspaceSession.capture([photo], photo.id);
    assert.equal(legacy.snapshot.version, frame === 'white' ? 1 : 4);
    assert.equal(Object.hasOwn(legacy.snapshot.photos[0].edit, 'frameMargins'), false);
  }
});
