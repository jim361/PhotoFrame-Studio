import test from 'node:test';
import assert from 'node:assert/strict';
import type { FrameSettings } from '../src/editor.ts';
import { frameGeometry, initialEdit, paintFrameText } from '../src/editor.ts';
import { renderFrame16 } from '../src/frame16Export.ts';
import { decodeFrame16PhotoPng } from '../src/frame16Png.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { readWorkspaceFile, writeWorkspaceFile } from '../src/workspaceDocument.ts';
import { Canvas, installCanvas } from './fixtures/frame16Canvas.mjs';

const emoji = '\u{1F469}\u200D\u{1F4F7}';
const photo = { width: 32, height: 24, colorSpace: 'srgb' as const, samples: new Uint16Array(32 * 24 * 3).fill(12345) };
const frame = { frame: 'instant', frameWidth: 6, caption: '' } as const;
const png = { format: 'frame-png16' } as const;

function recordText() {
  installCanvas();
  const canvases: Canvas[] = [];
  document.createElement = (() => {
    const canvas = new Canvas();
    canvases.push(canvas);
    return canvas;
  }) as unknown as typeof document.createElement;
  return () => canvases.flatMap(canvas => canvas.getContext().ops.filter(op => op.kind === 'fillText').map(op => op.args[0]));
}

test('a legacy v2 workspace preserves a ZWJ caption and exports it to real PNG16', async t => {
  assert.equal(emoji.length, 5);
  const saved = { format: 'photoframe-workspace', version: 2, selectedId: 'old', photos: [{
    id: 'old', name: '이전 작업', width: photo.width, height: photo.height, engine: 'lightcraft', demoId: 'mountains',
    edit: { ...frame, caption: emoji, filmName: 'Test film', native: { ...initialNativeSettings(), version: 2 } },
  }] } as const;
  const restored = await readWorkspaceFile(await writeWorkspaceFile(structuredClone({
    ...saved, photos: [...saved.photos],
  }), new Map()));
  assert.deepEqual(restored.snapshot, saved);
  const { edit } = restored.snapshot.photos[0];
  const drawn = recordText();
  const output = await renderFrame16(photo, edit, undefined, png);
  assert.deepEqual(drawn(), [emoji, 'Test film']);
  assert.equal(edit.caption, emoji);
  assert.equal(output.blob.type, 'image/png');
  const decoded = await decodeFrame16PhotoPng(new Uint8Array(await output.blob.arrayBuffer()));
  const { x, y } = output.layout.photoWindow;
  const first = (y * decoded.width + x) * 3;
  assert.deepEqual([decoded.width, decoded.height], [output.width, output.height]);
  assert.deepEqual(decoded.samples.slice(first, first + 3), photo.samples.slice(0, 3));
  t.diagnostic('PNG16: ' + output.width + 'x' + output.height + ', ' + output.blob.size + ' bytes');
});

test('a ZWJ film name reaches drawing unchanged and encodes to real TIFF16', async t => {
  const drawn = recordText();
  const edit = { ...frame, caption: '빛이 머문 오후', filmName: 'Film ' + emoji };
  const output = await renderFrame16(photo, edit, undefined, { format: 'frame-tiff16' });
  assert.deepEqual(drawn(), ['빛이 머문 오후', 'Film ' + emoji]);
  assert.equal(edit.filmName, 'Film ' + emoji);
  assert.equal(output.blob.type, 'image/tiff');
  const tiff = new DataView(await output.blob.arrayBuffer());
  assert.equal(tiff.getUint32(0, true), 0x002a4949);
  const ifd = tiff.getUint32(4, true);
  const tags = new Map(Array.from({ length: tiff.getUint16(ifd, true) }, (_, i) => {
    const entry = ifd + 2 + 12 * i;
    return [tiff.getUint16(entry, true), tiff.getUint32(entry + 8, true)];
  }));
  const bits = tags.get(0x102)!;
  assert.deepEqual([0, 2, 4].map(offset => tiff.getUint16(bits + offset, true)), [16, 16, 16]);
  assert.deepEqual([tags.get(0x100), tags.get(0x101), tags.get(0x117)], [output.width, output.height, output.width * output.height * 6]);
  const { x, y } = output.layout.photoWindow;
  const first = tags.get(0x111)! + (y * output.width + x) * 6;
  assert.deepEqual([0, 2, 4].map(offset => tiff.getUint16(first + offset, true)), [12345, 12345, 12345]);
  t.diagnostic('TIFF16: ' + output.width + 'x' + output.height + ', ' + output.blob.size + ' bytes');
});

test('PNG16 and TIFF16 draw the same independent legacy fields as the basic preview', async () => {
  const edit = { ...initialEdit, ...frame, caption: 'TOKYO', filmName: 'Kodak Vision3 500T',
    frameDesign: { basicCapture: true as const, author: 'y_stone02', fields: ['camera', 'film', 'lens'] as ('camera' | 'film' | 'lens')[],
      metadataOverrides: { camera: 'Nikon F5', lens: '50mm' }, decorationPositions: {
        author: { x: 1, y: 0 }, camera: { x: .2, y: .6 }, film: { x: .5, y: 1 },
      } } };
  const layout = frameGeometry(photo.width, photo.height, edit, Infinity);
  const preview = new Canvas();
  paintFrameText(preview.ctx, layout, photo.width, photo.height, edit);
  const text = (canvas: Canvas) => canvas.ctx.ops.filter(op => op.kind === 'fillText');
  const expected = text(preview);
  assert.deepEqual(expected.map(op => op.args[0]), ['TOKYO', 'y_stone02', 'Nikon F5', '50mm', 'Kodak Vision3 500T']);
  installCanvas();
  const canvases: Canvas[] = [];
  document.createElement = (() => {
    const canvas = new Canvas();
    canvases.push(canvas);
    return canvas;
  }) as unknown as typeof document.createElement;
  for (const format of ['frame-png16', 'frame-tiff16'] as const) {
    canvases.length = 0;
    const result = await renderFrame16(photo, edit, undefined, { format });
    assert.deepEqual(canvases.flatMap(text), expected);
    assert.deepEqual([result.width, result.height], [layout.width, layout.height]);
    assert.ok(result.blob.size > 0);
  }
});

test('both direct text fields accept 40 UTF-16 units and reject 41', async () => {
  const drawn = recordText();
  const boundary = '가'.repeat(38) + '\u{1F4F7}';
  assert.equal(boundary.length, 40);
  await renderFrame16(photo, { ...frame, caption: boundary, filmName: boundary }, undefined, png);
  assert.deepEqual(drawn(), [boundary, boundary]);
  for (const field of ['caption', 'filmName'] as const) {
    await assert.rejects(renderFrame16(photo, { ...frame, [field]: boundary + '가' }, undefined, png), /문구.*40자/);
  }
});

test('legacy basic element colors and inherited ink reach the encoded PNG16 samples', async () => {
  installCanvas();
  document.createElement = (() => {
    const canvas = new Canvas();
    // One solid pixel per text run retains its actual paint color through 16-bit composition.
    canvas.ctx.fillText = (_text: string, x: number, y: number) => canvas.ctx.fillRect(Math.floor(x), Math.floor(y), 1, 1);
    return canvas;
  }) as unknown as typeof document.createElement;
  for (const basicBackground of [undefined, 'black'] as const) {
    const edit: FrameSettings = { ...frame, caption: 'Caption', filmName: 'Film', frameDesign: {
      textColor: '#abcdef', ...(basicBackground && { basicBackground }), decorationStyles: { caption: { color: '#a15265' } },
    } };
    const output = await renderFrame16(photo, edit, undefined, png);
    const decoded = await decodeFrame16PhotoPng(new Uint8Array(await output.blob.arrayBuffer()));
    const contains = ([r, g, b]: number[]) => decoded.samples.some((sample, i, samples) =>
      i % 3 === 0 && sample === r * 257 && samples[i + 1] === g * 257 && samples[i + 2] === b * 257);
    assert.ok(contains([0xa1, 0x52, 0x65]), 'caption override');
    assert.ok(contains(basicBackground ? [0xab, 0xcd, 0xef] : [0x49, 0x48, 0x3f]), 'inherited film ink');
  }
});

test('both direct text fields still reject C0 and C1 controls', async () => {
  installCanvas();
  for (const field of ['caption', 'filmName'] as const) {
    for (const control of ['\n', '\u0085']) {
      await assert.rejects(renderFrame16(photo, { ...frame, [field]: '빛' + control + '필름' }, undefined, png), /문구.*40자/);
    }
  }
});

test('author and camera label still reject a format character', async () => {
  installCanvas();
  for (const field of ['author', 'cameraLabel'] as const) {
    const edit: FrameSettings = { ...frame, frame: 'gallery', frameDesign: { [field]: emoji } };
    await assert.rejects(renderFrame16(photo, edit, undefined, png), /프레임 설정/);
  }
});
