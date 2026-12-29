import test from 'node:test';
import assert from 'node:assert/strict';
import { renderFrame16 } from '../src/frame16Export.ts';
import { designedFrames } from '../src/frame-ui/settings.ts';
import { installCanvas } from './fixtures/frame16Canvas.mjs';
import { decodeFrame16PhotoPng } from '../src/frame16Png.ts';

const photo = { width: 96, height: 64, colorSpace: 'srgb' as const,
  samples: Uint16Array.from({ length: 96 * 64 * 3 }, (_, i) => (i * 7 + 13) % 65536) };

for (const { label, frame, width, height, left, top, outputWidth, outputHeight, window } of [
  { label: 'horizontal', frame: 'white', width: 499, height: 130, left: 10, top: 0, outputWidth: 256, outputHeight: 65,
    window: { x: 7, y: 0, width: 249, height: 65 } },
  { label: 'transposed', frame: 'white', width: 130, height: 499, left: 0, top: 10, outputWidth: 65, outputHeight: 256,
    window: { x: 0, y: 7, width: 65, height: 249 } },
  { label: 'both axes', frame: 'white', width: 499, height: 499, left: 2.6, top: 2.6, outputWidth: 256, outputHeight: 256,
    window: { x: 7, y: 7, width: 249, height: 249 } },
  { label: 'planned gallery', frame: 'gallery', width: 499, height: 130, left: 10, top: 0, outputWidth: 256, outputHeight: 96,
    window: { x: 7, y: 0, width: 249, height: 65 } },
] as const) {
  test(`rounding-edge: ${label} exports identical RGB16 samples as PNG and TIFF`, async () => {
    installCanvas();
    const samples = Uint16Array.from({ length: width * height * 3 }, (_, i) => (i * 7 + 13) % 65536);
    const source = { width, height, samples, colorSpace: 'srgb' as const };
    const edit = { frame, frameWidth: 6, caption: '', frameMargins: { left, top, right: 0, bottom: 0 },
      frameDesign: { logo: 'none' as const, fields: [] } };
    const formats = ['frame-png16', 'frame-tiff16'] as const;
    const outputs = await Promise.allSettled(formats.map(format => renderFrame16(source, edit, undefined, { format, maxEdge: 256 })));
    assert.deepEqual(outputs.map((result, index) => result.status === 'fulfilled' ? 'encoded' : `${formats[index]}: ${result.reason.message}`),
      ['encoded', 'encoded']);
    let png: Uint16Array | undefined;
    for (const [index, result] of outputs.entries()) {
      assert(result.status === 'fulfilled');
      const output = result.value;
      assert.deepEqual([output.width, output.height], [outputWidth, outputHeight]);
      assert.deepEqual(output.layout.photoWindow, window);
      assert.deepEqual(output.layout.drawRect, window);
      const bytes = await output.blob.arrayBuffer();
      if (formats[index] === 'frame-png16') {
        const decoded = await decodeFrame16PhotoPng(new Uint8Array(bytes));
        assert.deepEqual([decoded.width, decoded.height], [outputWidth, outputHeight]);
        png = decoded.samples;
        const first = (window.y * outputWidth + window.x) * 3;
        const x = width / window.width / 2 - .5, y = height / window.height / 2 - .5;
        assert.deepEqual(png.slice(first, first + 3), Uint16Array.from([0, 1, 2], c => Math.round(13 + 7 * ((y * width + x) * 3 + c))));
      } else {
        const tiff = new DataView(bytes);
        assert.equal(tiff.getUint32(0, true), 0x002a4949);
        const ifd = tiff.getUint32(4, true);
        const fields = new Map(Array.from({ length: tiff.getUint16(ifd, true) }, (_, i) => {
          const pos = ifd + 2 + i * 12;
          return [tiff.getUint16(pos, true), tiff.getUint32(pos + 8, true)];
        }));
        assert.deepEqual([fields.get(0x100), fields.get(0x101), fields.get(0x117)], [outputWidth, outputHeight, outputWidth * outputHeight * 6]);
        const strip = fields.get(0x111)!;
        const tiffSamples = Uint16Array.from({ length: outputWidth * outputHeight * 3 }, (_, i) => tiff.getUint16(strip + 2 * i, true));
        assert.deepEqual(tiffSamples, png);
      }
    }
  });
}

test('all frame kinds use shared layout and preserve the source under no scaling', async () => {
  installCanvas();
  for (const frame of ['none', 'white', 'instant', ...designedFrames] as const) {
    const edit = { frame, frameWidth: 6, caption: frame === 'magazine' ? '' : '빛', frameDesign: { logo: 'none' as const, fields: [] } };
    const before = structuredClone(edit);
    const output = await renderFrame16(photo, edit, undefined, { format: 'frame-png16' });
    const decoded = await decodeFrame16PhotoPng(new Uint8Array(await output.blob.arrayBuffer()));
    const { drawRect: draw, photoWindow: window } = output.layout;
    for (let y = 0; y < decoded.height; y++) for (let x = 0; x < decoded.width; x++) {
      if (draw.width === photo.width && draw.height === photo.height && x >= draw.x && x < draw.x + draw.width
        && y >= draw.y && y < draw.y + draw.height && x >= window.x && x < window.x + window.width && y >= window.y && y < window.y + window.height) {
        const from = ((y - draw.y) * photo.width + x - draw.x) * 3, to = (y * decoded.width + x) * 3;
        assert.deepEqual(decoded.samples.slice(to, to + 3), photo.samples.slice(from, from + 3));
      }
    }
    assert.deepEqual(edit, before); assert.equal(output.decorationPrecision, 'u8-alpha');
  }
});

test('independent margins and gallery automatic height use the existing text plan', async () => {
  installCanvas();
  const edit = { frame: 'gallery' as const, frameWidth: 6, caption: '', frameMargins: { top: 2, right: 4, bottom: 0, left: 12 },
    frameDesign: { logo: 'none' as const, footerHeight: 6, fields: [] } };
  const empty = await renderFrame16(photo, edit, undefined, { format: 'frame-png16' });
  const full = await renderFrame16(photo, { ...edit, caption: '빛과 시간', frameDesign: { ...edit.frameDesign, author: 'Author', cameraLabel: 'Camera', fields: ['camera', 'lens'], metadataOverrides: { lens: 'Lens '.repeat(30) } } }, undefined, { format: 'frame-png16' });
  assert.equal(full.layout.drawRect.x, Math.round(64 * .12)); assert.equal(full.layout.drawRect.y, Math.round(64 * .02));
  assert.equal(full.width, empty.width); assert.ok(full.height > empty.height);
});

test('failed and cancelled output release decoration canvases and return no file', async () => {
  installCanvas();
  const canvases: { width: number; height: number }[] = [], create = document.createElement;
  document.createElement = ((name: string) => {
    const result = create(name as 'canvas'); canvases.push(result as HTMLCanvasElement);
    const context = result.getContext('2d')!, measure = context.measureText.bind(context);
    context.measureText = text => text.includes('폭') ? { width: 2000 } as TextMetrics : measure(text);
    return result;
  }) as typeof create;
  const edit = { frame: 'split-signature' as const, frameWidth: 6, caption: '폭'.repeat(10000), frameDesign: { logo: 'none' as const } };
  await assert.rejects(renderFrame16(photo, edit, undefined, { format: 'frame-png16' }), /문구|공간|크기|프레임/);
  await assert.rejects(renderFrame16(photo, { frame: 'exif-bar', frameWidth: 6, caption: '', captionSize: 75,
    frameDesign: { logo: 'none', fields: ['lens'] } }, { status: 'present', lens: '폭' }, { format: 'frame-png16' }), /최소 크기로도/);
  assert.ok(canvases.length > 0, 'exercise cleanup after actual decoration allocation');
  assert.ok(canvases.every(c => c.width === 0 && c.height === 0));
  await assert.rejects(renderFrame16(photo, { ...edit, caption: '' }, undefined, { format: 'frame-png16' }, AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(renderFrame16(photo, edit, undefined, { format: 'frame-png16', maxEdge: NaN }), /옵션/);
});
