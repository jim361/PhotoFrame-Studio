import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { footerSelectionGroup } from '../../src/frame-ui/footerSnap.ts';
import { paintSocialFrame } from '../../src/frame-ui/socialFrame.ts';
import { studioPatch } from '../../src/frame-ui/studio.ts';
import type { FrameOutputLayout } from '../../src/frame-ui/output';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture';
import type { DesignFrameSettings } from '../../src/frame-ui/settings';
import type { StudioOptions } from '../../src/frame-ui/studio';
import { Canvas } from '../fixtures/frame16Canvas.mjs';

type Rect = FrameOutputLayout['drawRect'];
const content = { caption: '서울', author: 'Photographer', camera: 'Nikon F5', lens: '50mm', film: 'Ektar 100',
  settings: 'ISO400 F4', dateTime: '2026/12/14', missingFields: [], warnings: [] };

function geometry(frame: DesignFrameSettings['frame'], right = false): FrameOutputLayout {
  const vertical = frame === 'vertical-band';
  const sheet = { x: 12, y: 17, width: vertical ? 174 : 214, height: vertical ? 192 : 244 };
  const drawRect = { x: vertical ? right ? sheet.x : sheet.x + 30 : sheet.x + 35, y: sheet.y + (vertical ? 0 : 14),
    width: 144, height: 192 };
  const footer = { ...drawRect, y: drawRect.y + drawRect.height, height: vertical ? 0 : 38 };
  return { width: 240, height: 280, scale: 1, x: drawRect.x, y: drawRect.y, imageWidth: drawRect.width,
    imageHeight: drawRect.height, photoWindow: drawRect, drawRect, sheet, footer };
}

function render(edit: DesignFrameSettings, layout = geometry(edit.frame), values = content, withLogo = true, preview = true) {
  const canvas = new Canvas();
  canvas.width = layout.width;
  canvas.height = layout.height;
  const context = canvas.getContext();
  const operations: { kind: string; args: (string | number)[]; color?: string; font?: string; shadow?: string }[] = [];
  const fillRect = context.fillRect.bind(context);
  context.fillRect = (x: number, y: number, width: number, height: number) => {
    operations.push({ kind: 'rect', args: [x, y, width, height], color: context.fillStyle });
    fillRect(x, y, width, height);
  };
  const ctx = context as unknown as CanvasRenderingContext2D;
  context.fillText = (text: string, x: number, y: number, width: number) => {
    operations.push({ kind: 'text', args: [text, x, y, width], color: context.fillStyle, font: context.font, shadow: ctx.shadowColor });
  };
  context.rotate = (angle: number) => { operations.push({ kind: 'rotate', args: [angle] }); };
  const translate = context.translate.bind(context);
  context.translate = (x: number, y: number) => { operations.push({ kind: 'translate', args: [x, y] }); translate(x, y); };
  const capture: FramePreviewCapture = { lines: [] };
  const logo = Object.assign(({ x, y, width, height }: Rect) => {
    operations.push({ kind: 'logo', args: [x, y, width, height] });
    capture.logo = 'Nikon';
  }, { measure: ({ x, y, width, height }: Rect) => ({ x: x + width * .1, y: y + height * .3, width: width * .8, height: height * .4 }) });
  const warnings = paintSocialFrame(ctx, layout, edit, values, 'sans-serif', withLogo ? logo : undefined, preview ? capture : undefined);
  return { operations, pixels: canvas.data, capture, warnings, layout };
}

test('unconfigured social frames repeat the 0.1.64 source paint commands, raster and preview placements', () => {
  const hashes = {
    'vertical-band': '8b3e18f784bda7ed9065666e4a5736d423afefddd4ec5212af78d95a8c50ab13',
    'blurred-print': 'cff0cfcdc7422483b7ca3a104e59a0815eca6e5fcb0904a59f7a7b98803a426e',
  };
  for (const frame of ['vertical-band', 'blurred-print'] as const) {
    const edit: DesignFrameSettings = { frame, frameWidth: 6, caption: content.caption, captionSize: 153,
      frameDesign: { socialPositions: { [frame]: { filmName: { x: .7, y: .3 }, caption: { x: .5, y: .2 } } } } };
    const { operations, pixels, capture, warnings } = render(edit);
    const hash = createHash('sha256').update(JSON.stringify({ operations, capture, warnings })).update(pixels).digest('hex');
    assert.equal(hash, hashes[frame]);
    const inactive = frame === 'vertical-band' ? 'blurred-print' : 'vertical-band';
    const parked = { ...edit, frameDesign: { ...edit.frameDesign, studio: { [inactive]: { showAccent: true, blurBlock: true } } } };
    assert.deepEqual(render(parked), render(edit));
  }
});

const vertical: DesignFrameSettings = { frame: 'vertical-band', frameWidth: 6, caption: content.caption };
const blur: DesignFrameSettings = { ...vertical, frame: 'blurred-print' };
const configure = (edit: DesignFrameSettings, options: StudioOptions) => ({ ...edit, ...studioPatch(edit, options) });
const element = (capture: FramePreviewCapture, id: string) => {
  const entry = capture.footerLayout?.elements.find(item => item.id === id);
  assert.ok(entry);
  return entry;
};
function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
}

test('blurred prints size each field independently, including inside the capture block', () => {
  const values = { ...content, author: 'Lee', caption: 'SEOUL', camera: 'F5', film: 'T', lens: '50',
    dateTime: '10:01', settings: 'ISO 50' };
  const layout = geometry('blurred-print');
  layout.footer.height = 65;
  for (const blurBlock of [false, true]) {
    const edit = configure({ ...blur, captionSize: 80 }, {
      blurBlock, blurTextSizes: { camera: 150, film: 60, caption: 120, dateTime: 40 },
    });
    const { capture, operations } = render(edit, layout, values);
    assert.equal(!!capture.footerLayout?.captureBlock, blurBlock);
    assert.deepEqual(render(edit, layout, values, true, false).operations, operations);
    for (const [name, percent] of Object.entries({ camera: 150, lens: 80, film: 60, author: 80, caption: 120, dateTime: 40, settings: 80 })) {
      const base = 144 * (name === 'caption' || name === 'author' ? .052 : .038);
      const entry = element(capture, name);
      close(entry.box.height * layout.height, base * percent / 100);
    }
    const long = configure(edit, { blurTextSizes: { camera: 400 } });
    const limited = render(long, layout, { ...values, camera: 'A very long camera name for a small frame' });
    const camera = element(limited.capture, 'camera');
    assert.ok(camera.sizeFitted && camera.fittedSize! < 400);
  }
});

test('previously inactive solver text sizes cannot change a blurred print', () => {
  const legacy = { ...blur, frameDesign: { slotStyles: { camera: { size: 380 }, caption: { size: 10 } } } };
  assert.deepEqual(render(legacy), render(blur));
  const restored = configure(configure(legacy, { blurTextSizes: { film: 60 } }), { blurTextSizes: undefined });
  assert.deepEqual(render(restored), render(blur));
});

test('a one-pixel-wide default band keeps the 0.1.64 logo inset', () => {
  const drawRect = { x: 1, y: 0, width: 1, height: 1 };
  const layout = { ...geometry(vertical.frame), width: 2, height: 1, x: 1, y: 0, imageWidth: 1, imageHeight: 1,
    drawRect, photoWindow: drawRect, sheet: { x: 0, y: 0, width: 2, height: 1 } };
  const { operations } = render(vertical, layout);
  const mark = operations.find(({ kind }) => kind === 'logo')!;
  close(Number(mark.args[1]), 1 - .23 - .089);
});

test('right band uses the sheet edge, centers a middle accent and shares the lower information area', () => {
  const edit = configure(vertical, { bandSide: 'right', accentPosition: 'middle', accentHeight: 40, accentWidth: 60,
    accentColor: '#123456', accentTextColor: '#abcdef', bandLine: 'vertical', bandLogo: 'top' });
  const layout = geometry(edit.frame, true);
  const bandX = layout.drawRect.x + layout.drawRect.width;
  const { operations, pixels, capture } = render(edit, layout);
  const [accent, line] = operations.filter(({ kind }) => kind === 'rect');
  assert.equal(accent.color, '#123456');
  [bandX + 6, 74.6, 18, 76.8].forEach((value, index) => close(Number(accent.args[index]), value));
  assert.deepEqual([...pixels.subarray((100 * layout.width + 164) * 4, (100 * layout.width + 164) * 4 + 4)], [18, 52, 86, 255]);
  assert.equal(line.args[0], bandX);
  assert.equal(operations.find(({ kind }) => kind === 'text')?.color, '#abcdef');
  const info = element(capture, 'camera').slot!;
  for (const id of ['author', 'film', 'lens', 'settings', 'dateTime']) assert.deepEqual(element(capture, id).slot, info);
  close(info.x * layout.width, bandX);
  close(info.y * layout.height, 151.4);
  close(info.height * layout.height, 57.6);
  const preview = capture.footerLayout!;
  assert.deepEqual(footerSelectionGroup(preview, 'logo', [])?.canMove, { x: false, y: false });
  assert.ok(element(capture, 'logo').box.y < element(capture, 'camera').box.y);
  assert.deepEqual(render(edit, layout, content, true, false).operations, operations);
});

test('hidden accent leaves the title visible and an empty title can explicitly show the accent', () => {
  const edit = configure({ ...vertical, frameDesign: { textColor: '#213456' } }, { showAccent: false, accentPosition: 'bottom',
    accentHeight: 20, titleDirection: 'clockwise', bandLine: 'horizontal' });
  const { capture, operations, layout } = render(edit);
  const title = element(capture, 'caption'), camera = element(capture, 'camera');
  assert.equal(operations.filter(({ kind }) => kind === 'rect').length, 1);
  assert.equal(operations.find(({ kind }) => kind === 'text')?.color, '#213456');
  close(title.slot!.y, camera.slot!.y + camera.slot!.height);
  close(Number(operations.find(({ kind }) => kind === 'rect')?.args[1]), title.slot!.y * layout.height - 1);
  assert.deepEqual(operations.filter(({ kind }) => kind === 'rotate').map(({ args }) => args[0]), [Math.PI / 2, Math.PI / 2]);

  const empty = { ...content, caption: '' };
  assert.equal(render(vertical, undefined, empty).operations.some(({ kind }) => kind === 'rect'), false);
  const shown = render(configure(vertical, { showAccent: true }), undefined, empty);
  assert.equal(shown.operations.find(({ kind }) => kind === 'rect')?.color, '#a53221');
  assert.equal(shown.capture.footerLayout?.elements.some(({ id }) => id === 'caption'), false);
  const zero = render(configure(vertical, { accentHeight: 0 }));
  assert.equal(zero.operations.some(({ kind }) => kind === 'rect'), false);
  assert.deepEqual(element(zero.capture, 'camera').slot, zero.capture.footerLayout?.bounds);
});

test('counterclockwise field handles round-trip temporary positions and free logos move in output coordinates', () => {
  const edit = configure(vertical, { titleDirection: 'counterclockwise', infoDirection: 'up', bandLogo: 'free' });
  const first = render(edit);
  const preview = first.capture.footerLayout!;
  assert.deepEqual(first.operations.filter(({ kind }) => kind === 'rotate').map(({ args }) => args[0]), [-Math.PI / 2, -Math.PI / 2]);
  const ids = ['caption', 'camera', 'logo'] as const;
  const socialPositions = Object.fromEntries(ids.map(id => {
    const selection = footerSelectionGroup(preview, id, [])!;
    const target = id === 'logo' ? selection.place('y', 0) : selection.place('x', 1);
    assert.ok(target.moved);
    return [id, target.position];
  }));
  const moved = render({ ...edit, frameDesign: { ...edit.frameDesign, socialPositions: { 'vertical-band': socialPositions } } });
  for (const id of ids) {
    const expected = socialPositions[id];
    const actual = footerSelectionGroup(moved.capture.footerLayout!, id, [])!.position;
    close(actual.x, expected.x);
    close(actual.y, expected.y);
  }
  const pinned = render(configure({ ...edit, frameDesign: { ...edit.frameDesign,
    socialPositions: { 'vertical-band': socialPositions } } }, { bandLogo: 'bottom' }));
  assert.equal(footerSelectionGroup(pinned.capture.footerLayout!, 'logo', [])?.canMove.y, false);
  assert.ok(element(pinned.capture, 'logo').box.y > element(moved.capture, 'logo').box.y);
});

test('blurred print moves the measured capture block and leaves other fields freely placed', () => {
  const edit = configure(blur, { blurBlock: true });
  const first = render(edit).capture.footerLayout!;
  assert.equal(first.captureBlock, true);
  assert.deepEqual(first.captureBlockArea, first.bounds);
  const selection = footerSelectionGroup(first, 'camera', [])!;
  assert.equal(selection.isCaptureBlock, true);
  assert.deepEqual(selection.members.map(({ id }) => id).sort(), ['camera', 'film', 'lens', 'logo']);
  const target = selection.place('x', 1);
  assert.ok(target.moved);
  const movedEdit = { ...edit, frameDesign: { ...edit.frameDesign, captureBlockPositions: { 'blurred-print': target.positions.captureBlock! },
    socialPositions: { 'blurred-print': { dateTime: { x: 0, y: 0 } } } } };
  const second = render(movedEdit).capture.footerLayout!;
  close(second.captureBlockBounds!.x, target.box.x);
  close(second.captureBlockBounds!.y, target.box.y);
  for (const { id, box } of selection.members) {
    const next = second.elements.find(item => item.id === id)!.box;
    close(next.x - box.x, target.dx);
    close(next.y - box.y, target.dy);
  }
  for (const id of ['caption', 'author', 'settings']) {
    assert.deepEqual(second.elements.find(item => item.id === id)?.box, first.elements.find(item => item.id === id)?.box);
  }
  assert.deepEqual(footerSelectionGroup(second, 'dateTime', [])!.position, { x: 0, y: 0 });
  const onlyLogo = { ...content, camera: '', lens: '', film: '' };
  assert.deepEqual(render(edit, undefined, onlyLogo).capture.footerLayout?.captureBlock, true);
  assert.equal(render(edit, undefined, onlyLogo, false).capture.footerLayout?.captureBlock, undefined);
});

test('blurred print divider and shadow use output coordinates and auto ink is deterministic across paint modes', () => {
  const edit = configure(blur, { blurBlock: true, autoInk: true, brightness: 200, shadow: true,
    divider: true, dividerColor: '#654321', dividerLength: 50, dividerWidth: 7 });
  const { layout, operations, capture } = render(edit);
  const { drawRect, footer } = layout;
  const line = operations.find(({ kind }) => kind === 'rect')!;
  assert.equal(line.color, '#654321');
  assert.deepEqual(line.args, [drawRect.x + drawRect.width / 4, footer.y + drawRect.width * .012, drawRect.width / 2, 7]);
  assert.ok(capture.footerLayout!.captureBlockArea!.y * layout.height > Number(line.args[1]) + 7);
  const text = operations.filter(({ kind }) => kind === 'text');
  assert.ok(text.length && text.every(({ color, shadow }) => color === '#151515' && shadow === 'rgba(0,0,0,.65)'));
  assert.deepEqual(render(edit, layout, content, true, false).operations, operations);
  const low = render(configure(edit, { brightness: 0, shadow: false, divider: false }));
  assert.ok(low.operations.filter(({ kind }) => kind === 'text').every(({ color, shadow }) => color === '#ffffff' && !shadow));
  const manual = { ...edit, frameDesign: { ...edit.frameDesign, textColor: '#332211' as const } };
  assert.ok(render(manual).operations.filter(({ kind }) => kind === 'text').every(({ color }) => color === '#332211'));
});
