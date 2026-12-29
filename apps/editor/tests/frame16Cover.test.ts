import test from 'node:test';
import assert from 'node:assert/strict';
import { composeFrame16, frame16Layout } from '../src/frame16.ts';
import { renderFrame16 } from '../src/frame16Export.ts';
import { decodeFrame16PhotoPng } from '../src/frame16Png.ts';
import { designedGeometry } from '../src/frame-ui/geometry.ts';
import { designedFrames, isSocialFrame } from '../src/frame-ui/settings.ts';
import { installCanvas } from './fixtures/frame16Canvas.mjs';

const source = (width: number, height: number) => ({ width, height, colorSpace: 'srgb' as const,
  samples: new Uint16Array(width * height * 3).fill(12345) });
const legacyDesignedFrames = designedFrames.filter(frame => frame !== 'magazine' && !isSocialFrame(frame));
const edit = (frame: typeof legacyDesignedFrames[number], fit: 'cover' | 'contain', positionX = .5, positionY = .5) => ({
  frame, frameWidth: 6, caption: '', frameDesign: { logo: 'none' as const, fields: [], fit, positionX, positionY },
});
function expectCovered(image: { width: number; samples: Uint16Array }, window: { x: number; y: number; width: number; height: number }, label: string) {
  for (let y = window.y; y < window.y + window.height; y++) for (let x = window.x; x < window.x + window.width; x++)
    for (let c = 0; c < 3; c++) assert.equal(image.samples[(y * image.width + x) * 3 + c], 12345, `${label} at ${x},${y},${c}`);
}
async function decodeTiff(blob: Blob) {
  const bytes = await blob.arrayBuffer(), view = new DataView(bytes), ifd = view.getUint32(4, true);
  const fields = new Map(Array.from({ length: view.getUint16(ifd, true) }, (_, i) => {
    const pos = ifd + 2 + 12 * i; return [view.getUint16(pos, true), view.getUint32(pos + 8, true)];
  }));
  const width = fields.get(0x100)!, height = fields.get(0x101)!, strip = fields.get(0x111)!;
  assert.equal(fields.get(0x103), 1); assert.equal(fields.get(0x117), width * height * 6);
  return { width, height, samples: Uint16Array.from({ length: width * height * 3 }, (_, i) => view.getUint16(strip + 2 * i, true)) };
}

test('cover bottom alignment fills the last row after actual PNG/TIFF encoding', async () => {
  installCanvas(); const photo = source(64, 96), frame = edit('instax-mini', 'cover', .5, 1);
  const original = structuredClone({ photo, frame }); let png: Uint16Array | undefined;
  for (const format of ['frame-png16', 'frame-tiff16'] as const) {
    const output = await renderFrame16(photo, frame, undefined, { format, maxEdge: 80 });
    assert.deepEqual([output.width, output.height], [51, 80]);
    assert.deepEqual(output.layout.photoWindow, { x: 4, y: 6, width: 43, height: 58 });
    const decoded = format === 'frame-png16' ? await decodeFrame16PhotoPng(new Uint8Array(await output.blob.arrayBuffer())) : await decodeTiff(output.blob);
    expectCovered(decoded, output.layout.photoWindow, format);
    if (png) assert.deepEqual(decoded.samples, png); else png = decoded.samples;
  }
  assert.deepEqual({ photo, frame }, original);
});

test('cover positions stay covered across presets, aspect ratios and tiny reductions without enlargement', () => {
  let cases = 0;
  for (const frame of legacyDesignedFrames) for (const [width, height] of [[64, 96], [96, 64], [1, 31], [31, 1], [7, 11], [11, 7], [63, 63]])
    for (const maxEdge of [1, 2, 3, 7, 19, 80, Infinity]) for (const x of [0, .5, 1]) for (const y of [0, .5, 1]) {
      const original = designedGeometry(width, height, edit(frame, 'cover', x, y), maxEdge);
      const layout = frame16Layout(original), draw = layout.drawRect, window = layout.photoWindow;
      const label = JSON.stringify({ frame, width, height, maxEdge, x, y });
      assert.ok(draw.x <= window.x && draw.y <= window.y && draw.x + draw.width >= window.x + window.width
        && draw.y + draw.height >= window.y + window.height, label);
      assert.ok(draw.width <= width && draw.height <= height, label);
      assert.deepEqual(frame16Layout(layout), layout, label);
      // Boundary samples are enough here; encoded full-window checks are separate.
      const output = composeFrame16(source(width, height), layout, '#ffffff');
      for (const px of [window.x, window.x + window.width - 1]) for (const py of [window.y, window.y + window.height - 1])
        assert.equal(output.samples[(py * layout.width + px) * 3], 12345, label);
      cases++;
    }
  assert.equal(cases, 3087);
});

test('contain keeps its centered blank margins and does not stretch to the photo window', async () => {
  installCanvas();
  for (const [width, height] of [[64, 96], [96, 64], [7, 31], [31, 7]]) for (const frame of ['instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const) {
    const settings = edit(frame, 'contain'), geometry = designedGeometry(width, height, settings, 80), layout = frame16Layout(geometry);
    assert.deepEqual(layout.drawRect, { x: Math.round(geometry.drawRect.x), y: Math.round(geometry.drawRect.y),
      width: Math.max(1, Math.round(geometry.drawRect.width)), height: Math.max(1, Math.round(geometry.drawRect.height)) });
    const photo = source(width, height), expected = composeFrame16(photo, layout, '#ffffff');
    let blank = 0; const w = layout.photoWindow, d = layout.drawRect;
    for (let y = w.y; y < w.y + w.height; y++) for (let x = w.x; x < w.x + w.width; x++) {
      const inside = x >= d.x && x < d.x + d.width && y >= d.y && y < d.y + d.height;
      assert.equal(expected.samples[(y * layout.width + x) * 3], inside ? 12345 : 65535);
      if (!inside) blank++;
    }
    assert.ok(blank > 0);
    for (const format of ['frame-png16', 'frame-tiff16'] as const) {
      const output = await renderFrame16(photo, settings, undefined, { format, maxEdge: 80 });
      const decoded = format === 'frame-png16' ? await decodeFrame16PhotoPng(new Uint8Array(await output.blob.arrayBuffer())) : await decodeTiff(output.blob);
      assert.deepEqual(decoded.samples, expected.samples);
    }
  }
});

test('all designed cover presets encode filled windows in both U16 formats at positional extremes', async () => {
  installCanvas();
  for (const frame of legacyDesignedFrames) for (const [width, height, edge, x, y] of [[64, 96, 80, 0, 1], [96, 64, 80, 1, 0], [7, 11, 3, 1, 1]]) {
    const photo = source(width, height); let png: Uint16Array | undefined;
    for (const format of ['frame-png16', 'frame-tiff16'] as const) {
      const output = await renderFrame16(photo, edit(frame, 'cover', x, y), undefined, { format, maxEdge: edge });
      const decoded = format === 'frame-png16' ? await decodeFrame16PhotoPng(new Uint8Array(await output.blob.arrayBuffer())) : await decodeTiff(output.blob);
      expectCovered(decoded, output.layout.photoWindow, `${frame}/${format}/${edge}`);
      if (png) assert.deepEqual(decoded.samples, png); else png = decoded.samples;
    }
  }
});
