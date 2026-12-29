import assert from 'node:assert/strict';
import test from 'node:test';
import { blurredPrintDefaults, canvasPhotoEffects, framePhotoEffects, paintBackdropRow, paintPalette, paintPaletteRow,
  paintPhotoBorder, paintPhotoBorderRow, paletteRects, resolvePhotoBorder, resolvePhotoEffects,
  verticalAccentArea, verticalBandArea, verticalInformationArea } from '../../src/frame-ui/photoEffects.ts';
import { photoBackdrop, photoPalette } from '../../src/frame-ui/photoTones.ts';
import type { RGB, ToneSource } from '../../src/frame-ui/photoTones';
import type { DesignFrameSettings } from '../../src/frame-ui/settings';
import { Canvas } from '../fixtures/frame16Canvas.mjs';

const rect = { x: 0, y: 0, width: 140, height: 80 };
const color: RGB = [180, 60, 40];
const colors = Array<RGB>(7).fill(color);
const base: DesignFrameSettings = { frame: 'white', frameWidth: 6, caption: '' };

function syntheticPhoto() {
  const rgba = new Uint8ClampedArray(80 * 60 * 4);
  const rgb = new Uint16Array(80 * 60 * 3);
  for (let i = 0; i < 80 * 60; i++) {
    const channels = i % 80 < 40 ? color : [30, 50, 210];
    rgba.set([...channels, 255], i * 4);
    rgb.set(channels.map(channel => channel * 257), i * 3);
  }
  return [{ width: 80, height: 60, samples: rgba }, { width: 80, height: 60, samples: rgb }] satisfies ToneSource[];
}

test('the default chip and strip keep their legacy sizes, positions and square corners', () => {
  const five = colors.slice(0, 5);
  const chips = paletteRects({ x: 0, y: 0, width: 320, height: 40 }, 200, 'chips', five);
  assert.deepEqual(chips, five.map((rgb, i) => ({ x: 143 + i * 7, y: 32, width: 6, height: 6, rgb })));
  const slot = { x: 10, y: 400, width: 480, height: 48 };
  const strip = paletteRects(slot, 300, 'strip', five, { x: 1, y: 1 });
  assert.deepEqual(strip, five.map((rgb, i) => ({ x: 390 + i * 20, y: 442, width: 20, height: 6, rgb })));
  assert.deepEqual(paletteRects(slot, 300, 'strip', five, { x: 1, y: 1 }, false, { paletteSize: 100 }), strip);
});

test('size, direction, shape and percent gaps fit even narrow or saturated travel ranges', () => {
  const slot = { x: 0, y: 0, width: 1000, height: 180 };
  const atStart = { x: 0, y: 0 };
  const fit = paletteRects(slot, 300, 'chips', colors, atStart, false, { paletteSize: 400, paletteGap: 50 });
  assert.equal(fit[0].width, 40);
  assert.equal(fit[1].x - fit[0].width, 20);
  const smaller = paletteRects(slot, 300, 'chips', colors, atStart, false, { paletteSize: 10 });
  assert.equal(smaller[0].width, 1);
  const circle = paletteRects(slot, 300, 'strip', colors, atStart, false, { paletteDirection: 'vertical', paletteShape: 'circle', paletteGap: 100 });
  assert.equal(circle[0].width, circle[0].height);
  assert.equal(circle[0].radius, circle[0].width / 2);
  assert.equal(circle[1].y - circle[0].height, circle[0].height);
  const square = paletteRects(slot, 300, 'strip', colors, atStart, false, { paletteShape: 'square' });
  assert.equal(square[0].width, square[0].height);
  for (const paletteGap of [0, 37, 100]) for (const width of [6, 7, 8, 9, 17, 20]) {
    const area = { x: 5, y: 1, width, height: 10 };
    const result = paletteRects(area, 300, 'chips', colors, { x: 1, y: 1 }, false,
      { paletteSize: 160, paletteGap, paletteShape: 'rounded' });
    assert.equal(result.length, width < colors.length ? 0 : colors.length);
    for (const [i, item] of result.entries()) {
      assert.ok(item.x >= area.x && item.x + item.width <= area.x + width);
      assert.ok(item.y >= area.y && item.y + item.height <= area.y + area.height);
      if (i) {
        const gap = item.x - result[i - 1].x - result[i - 1].width;
        assert.ok(gap >= 0 && gap <= Math.round(item.width * paletteGap / 100));
      }
    }
  }
});

test('vertical-band accents and palettes use the same right-side information slot', () => {
  const photo = { x: 10, y: 5, width: 100, height: 80 };
  const sheet = { ...rect, x: 10, y: 5, width: 130 };
  const band = { x: 110, y: 5, width: 30, height: 80 };
  for (const [accentPosition, y, height] of [['top', 37, 48], ['middle', 61, 24], ['bottom', 5, 48]] as const) {
    const options = { bandSide: 'right' as const, showAccent: true, accentPosition, accentHeight: 40 };
    assert.deepEqual(verticalBandArea(sheet, photo, options), band);
    assert.equal(verticalAccentArea(band, false, options)?.height, 32);
    const information = { ...band, y, height };
    assert.deepEqual(verticalInformationArea(band, false, options), information);
    const plan = framePhotoEffects({ ...base, frame: 'vertical-band',
      frameDesign: { palette: 'chips', studio: { 'vertical-band': options } } },
    { ...rect, ...photo, width: 180, height: 100, imageWidth: photo.width, imageHeight: photo.height, sheet, photoWindow: photo });
    assert.deepEqual(plan?.paletteArea, information);
  }
  assert.deepEqual(verticalInformationArea(band, false), band);
  assert.deepEqual(verticalInformationArea(band, true), { ...band, y: 33, height: 52 });
  assert.deepEqual(verticalInformationArea(band, true, { showAccent: true, accentHeight: 0 }), band);
  assert.equal(verticalAccentArea(band, true, { showAccent: true, accentHeight: 0 }), undefined);
});

test('settings select the current frame and generate each requested count from RGBA8 and RGB16', () => {
  const [rgba, rgb] = syntheticPhoto();
  assert.deepEqual(photoPalette(rgba), photoPalette(rgba, 5));
  const layout = { ...rect, height: 100, imageWidth: 130, imageHeight: 80 };
  for (const paletteCount of [3, 4, 5, 6, 7]) {
    const edit = { ...base, frameDesign: { palette: 'chips' as const,
      studio: { white: { paletteCount }, instant: { paletteCount: 3, paletteShape: 'circle' as const } } } };
    const effects = framePhotoEffects(edit, layout)!;
    const a = resolvePhotoEffects(effects, rgba, rect, rect).swatches!;
    const b = resolvePhotoEffects(effects, rgb, rect, rect).swatches!;
    assert.equal(a.length, paletteCount);
    assert.equal(new Set(a.map(swatch => swatch.rgb.join(','))).size, paletteCount);
    assert.deepEqual(a, b);
    assert.ok(a.every(swatch => swatch.radius === undefined));
  }
});

test('Canvas paths and RGB16 rows paint round chips while preserving pixels outside the curve', () => {
  const swatches = paletteRects(rect, 300, 'chips', colors.slice(0, 3), { x: 0, y: 0 }, false, { paletteShape: 'circle' });
  const first = swatches[0];
  const paths: number[][] = [];
  const filled: number[] = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, roundRect(...args: number[]) { paths.push(args); },
    fill() { filled.push(paths.length); } } as unknown as CanvasRenderingContext2D;
  paintPalette(ctx, swatches);
  assert.deepEqual(paths[0], [first.x, first.y, first.width, first.height, first.radius]);
  assert.deepEqual(filled, [1, 2, 3]);
  const row = new Uint16Array(rect.width * 3).fill(1000);
  const pixel = (x: number) => Array.from(row.slice(x * 3, x * 3 + 3));
  paintPaletteRow(row, 0, first.y, swatches);
  assert.deepEqual(pixel(first.x), [1000, 1000, 1000]);
  assert.ok(pixel(first.x + 2)[0] > 1000 && pixel(first.x + 2)[0] < color[0] * 257);
  assert.deepEqual(pixel(first.x + first.width), [1000, 1000, 1000]);
  paintPaletteRow(row, 0, first.y + Math.floor(first.height / 2), swatches);
  assert.deepEqual(pixel(first.x + Math.floor(first.width / 2)), color.map(channel => channel * 257));
});

test('backdrop adjustments act independently and recommended defaults produce the same backdrop and outline', () => {
  const [rgba, rgb] = syntheticPhoto();
  const normal = photoBackdrop(rgba, 1);
  const sharp = photoBackdrop(rgba, 1, { blur: 0 });
  const soft = photoBackdrop(rgba, 1, { blur: 100 });
  const row = Math.floor(normal.height / 2);
  const red = (sample: typeof normal, x: number) => sample.data[(row * sample.width + x) * 4];
  const contrast = (sample: typeof normal) => red(sample, 60) - red(sample, 83);
  assert.ok(contrast(sharp) > contrast(normal) && contrast(normal) > contrast(soft));
  const gray = photoBackdrop(rgba, 1, { saturation: 0 });
  const boost = photoBackdrop(rgba, 1, { saturation: 200 });
  assert.ok(boost.data[0] - boost.data[1] > normal.data[0] - normal.data[1]);
  assert.ok(gray.data.every((value, i) => i % 4 === 3 ? value === 255 : value === gray.data[i - i % 4]));
  const bright = photoBackdrop(rgba, 1, { brightness: 200 });
  assert.ok(bright.data[0] > normal.data[0]);
  assert.ok(photoBackdrop(rgba, 1, { brightness: 0 }).data.every((value, i) => value === (i % 4 === 3 ? 255 : 0)));
  assert.deepEqual(photoBackdrop(rgb, 1, { blur: 77, brightness: 125, saturation: 63 }),
    photoBackdrop(rgba, 1, { blur: 77, brightness: 125, saturation: 63 }));

  const layout = { ...rect, imageWidth: 80, imageHeight: 60, sheet: rect };
  const draw = { x: 10, y: 10, width: 80, height: 60 };
  const backdrop = (options = {}) => resolvePhotoEffects(framePhotoEffects({ ...base, frame: 'blurred-print',
    frameDesign: { studio: { 'blurred-print': options } } }, layout)!, rgba, draw, draw).backdrop!;
  assert.deepEqual(backdrop(), backdrop(blurredPrintDefaults));
  const noBorder = backdrop({ borderWidth: 0 });
  assert.equal(noBorder.outline, undefined);
  const tinted = backdrop({ borderWidth: 40, borderColor: '#FF0000' });
  assert.deepEqual(tinted.outline, { x: 8, y: 8, width: 84, height: 64 });
  const one = new Uint16Array(rect.width * 3), two = one.slice();
  paintBackdropRow(one, 0, 8, noBorder);
  paintBackdropRow(two, 0, 8, tinted);
  assert.deepEqual(two.slice(0, 24), one.slice(0, 24));
  for (let i = 0; i < 3; i++) {
    const expected = Math.round(one[24 + i] * .32 + (i === 0 ? 65535 * .68 : 0));
    assert.ok(Math.abs(two[24 + i] - expected) <= 1);
  }
});

test('a paper border stays outside the visible photo and inside the paper in both painters', () => {
  const paper = { x: 4, y: 5, width: 66, height: 68 };
  const window = { x: 5, y: 7, width: 64, height: 64 };
  const draw = { x: 1, y: 2, width: 94, height: 74 };
  const layout = { ...rect, imageWidth: draw.width, imageHeight: draw.height, innerFrame: paper };
  const borderColor = '#b43c28';
  for (const frame of ['white', 'instant', 'gallery'] as const) {
    assert.equal(framePhotoEffects({ ...base, frame }, layout), undefined);
    assert.equal(framePhotoEffects({ ...base, frame, frameDesign: { studio: { [frame]: { borderWidth: 0, borderColor } } } }, layout), undefined);
    const effects = framePhotoEffects({ ...base, frame, frameDesign: { studio: { [frame]: { borderWidth: 40, borderColor } } } }, layout)!;
    const border = resolvePhotoBorder(effects, draw, window)!;
    assert.deepEqual(border, { rgb: color, strips: [
      { x: 4, y: 5, width: 66, height: 2 }, { x: 4, y: 71, width: 66, height: 2 },
      { x: 4, y: 7, width: 1, height: 64 }, { x: 69, y: 7, width: 1, height: 64 },
    ] });
    const surface = new Canvas();
    surface.width = rect.width;
    surface.height = rect.height;
    const ctx = surface.getContext('2d') as unknown as CanvasRenderingContext2D;
    assert.deepEqual(canvasPhotoEffects(effects, surface as unknown as HTMLCanvasElement, draw, window).photoBorder, border);
    paintPhotoBorder(ctx, border);
    const samples = new Uint16Array(rect.width * rect.height * 3).fill(123);
    for (let y = 0; y < rect.height; y++) paintPhotoBorderRow(samples, y * rect.width * 3, y, border);
    for (const [x, y, expected] of [[4, 5, true], [69, 50, true], [4, 72, true], [4, 73, false], [5, 7, false], [68, 70, false], [70, 7, false]] as const) {
      const i = y * rect.width + x;
      assert.deepEqual(Array.from(surface.data.slice(i * 4, i * 4 + 4)), expected ? [...color, 255] : [0, 0, 0, 0]);
      assert.deepEqual(Array.from(samples.slice(i * 3, i * 3 + 3)), expected ? color.map(channel => channel * 257) : [123, 123, 123]);
    }
  }
});
