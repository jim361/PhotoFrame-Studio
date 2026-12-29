import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFrame16Size, composeFrame16, frame16Layout } from '../src/frame16.ts';
import type { Frame16Photo, Frame16Layout } from '../src/frame16.ts';
import type { FrameCard } from '../src/frame-ui/output.ts';
import { frameGeometry, initialEdit } from '../src/editor.ts';

const photo = (width = 1024, height = 3): Frame16Photo => ({ width, height, colorSpace: 'srgb',
  samples: Uint16Array.from({ length: width * height * 3 }, (_, i) => (i * 17 + 123) % 65536) });
const layout = (p: Frame16Photo): Frame16Layout => ({ width: p.width + 9, height: p.height + 13,
  drawRect: { x: 2, y: 3, width: p.width, height: p.height }, photoWindow: { x: 2, y: 3, width: p.width, height: p.height } });

test('all unscaled U16 samples survive non-symmetric margins, with over 256 red values', () => {
  const p = photo(), before = p.samples.slice(), l = layout(p), output = composeFrame16(p, l, '#f4f0e6');
  for (let y = 0; y < p.height; y++) assert.deepEqual(output.samples.subarray(((y + 3) * output.width + 2) * 3,
    ((y + 3) * output.width + 2 + p.width) * 3), p.samples.subarray(y * p.width * 3, (y + 1) * p.width * 3));
  assert.ok(new Set(p.samples.filter((_, i) => i % 3 === 0)).size > 256);
  assert.deepEqual(p.samples, before); assert.deepEqual(output.samples.slice(0, 3), Uint16Array.of(244 * 257, 240 * 257, 230 * 257));
});

test('RGBA8 decorations blend at 0, 1, 128, 254, 255 alpha without a photo round trip', () => {
  const p = photo(1, 1), l = layout(p), rgba = new Uint8ClampedArray(l.width * l.height * 4);
  const alphas = [0, 1, 128, 254, 255];
  alphas.forEach((a, x) => rgba.set([0, 100, 255, a], x * 4));
  const out = composeFrame16(p, l, '#ffffff', rgba);
  alphas.forEach((a, x) => [0, 100, 255].forEach((v, c) => assert.equal(out.samples[x * 3 + c], Math.round((v * 257 * a + 65535 * (255 - a)) / 255))));
  rgba[(3 * l.width + 2) * 4 + 3] = 1;
  assert.throws(() => composeFrame16(p, l, '#ffffff', rgba), /겹칩니다/);
});

test('magazine blends translucent decorations over exact photo samples and over the card mask', () => {
  const p = photo(5, 2), before = p.samples.slice();
  const drawRect = { x: 0, y: 0, width: p.width, height: p.height };
  const card = { rect: { ...drawRect, height: 1 }, radius: 0 };
  const l = { ...drawRect, card, drawRect, photoWindow: drawRect };
  const rgba = new Uint8ClampedArray(l.width * l.height * 4);
  const color = [25, 130, 251], alphas = [0, 1, 128, 254, 255];
  alphas.forEach((alpha, x) => rgba.set([...color, alpha], x * 4));
  rgba.set([...color, 128], (l.width + 1) * 4);
  const result = composeFrame16(p, l, '#ffffff', rgba, undefined, true);
  alphas.forEach((alpha, x) => {
    const offset = x * 3;
    const blended = color.map((v, c) => Math.round((v * 257 * alpha + before[offset + c] * (255 - alpha)) / 255));
    assert.deepEqual([...result.samples.slice(offset, offset + 3)], blended);
  });
  assert.deepEqual(result.samples.slice(15, 21), Uint16Array.of(0, 0, 0, ...color.map(value => Math.round(value * 257 * 128 / 255))));
  assert.deepEqual(p.samples, before);
});

test('a rounded card clips the completed RGB16 row and preserves the fractional layout', () => {
  const p = photo(12, 9);
  p.samples.fill(12345);
  const drawRect = { x: 0, y: 0, width: p.width, height: p.height };
  const card: FrameCard = { rect: { x: 1.5, y: 1.5, width: 9, height: 9 }, radius: 3 };
  const l: Frame16Layout = { width: 12, height: 12, drawRect, photoWindow: drawRect, card };
  const snapped = frame16Layout(l);
  assert.deepEqual(snapped.card, card);
  assert.deepEqual(frame16Layout(snapped), snapped);

  const rgba = new Uint8ClampedArray(l.width * l.height * 4);
  rgba.set([200, 100, 50, 128], (10 * l.width + 5) * 4);
  rgba.set([255, 255, 255, 255], (11 * l.width + 5) * 4);
  const result = composeFrame16(p, l, '#ffffff', rgba);
  const pixel = (x: number, y: number) => Array.from(result.samples.subarray((y * l.width + x) * 3, (y * l.width + x) * 3 + 3));
  assert.deepEqual(pixel(5, 5), [12345, 12345, 12345]);
  assert.deepEqual(pixel(1, 5), [6173, 6173, 6173]);
  assert.deepEqual(pixel(5, 1), [6173, 6173, 6173]);
  assert.deepEqual(pixel(1, 1), [0, 0, 0]);
  assert.deepEqual(pixel(5, 11), [0, 0, 0]);
  assert.ok(pixel(2, 2).every(sample => sample > 0 && sample < 12345));
  assert.deepEqual(pixel(2, 2), pixel(9, 2));
  const decorated = [200, 100, 50].map(channel => Math.round((channel * 257 * 128 + 65535 * 127) / 255));
  assert.deepEqual(pixel(5, 10), decorated.map(sample => Math.round(sample / 2)));
  assert.ok(p.samples.every(sample => sample === 12345));
});

test('cover clips source coordinates and reduction retains fractional U16 codes', () => {
  const p = { width: 4, height: 1, colorSpace: 'srgb' as const, samples: Uint16Array.of(1, 2, 3, 101, 102, 103, 201, 202, 203, 301, 302, 303) };
  const cover = composeFrame16(p, { width: 2, height: 1, drawRect: { x: -1, y: 0, width: 4, height: 1 }, photoWindow: { x: 0, y: 0, width: 2, height: 1 } }, '#000000');
  assert.deepEqual(cover.samples, p.samples.slice(3, 9));
  const reduced = composeFrame16(p, { width: 2, height: 1, drawRect: { x: 0, y: 0, width: 2, height: 1 }, photoWindow: { x: 0, y: 0, width: 2, height: 1 } }, '#000000');
  assert.deepEqual(reduced.samples, Uint16Array.of(51, 52, 53, 251, 252, 253));
});

test('rounding-edge: the 2048 preset fits the photo without allocating image buffers', () => {
  const basic = frameGeometry(3897, 1990, { ...initialEdit, frame: 'white', caption: '',
    frameMargins: { left: 10, top: 0, right: 0, bottom: 0 } }, 2048);
  assert.deepEqual([basic.width, basic.height, basic.x, basic.imageWidth], [2048, 995, 100, 1949]);
  const rect = { x: basic.x, y: basic.y, width: basic.imageWidth, height: basic.imageHeight };
  const fit = frame16Layout({ ...basic, drawRect: rect, photoWindow: rect });
  assert.deepEqual(fit.photoWindow, { x: 100, y: 0, width: 1948, height: 995 });
  assert.deepEqual(fit.drawRect, fit.photoWindow);
  assert.deepEqual(frame16Layout(fit), fit);
});

test('rounding-edge: only the photo window is bounded when cover extends beyond it', () => {
  const drawRect = { x: -1, y: 0, width: 10, height: 1 };
  const photoWindow = { x: 1.5, y: 0, width: 6.5, height: 1 };
  const fit = frame16Layout({ width: 8, height: 1, drawRect, photoWindow });
  assert.deepEqual(fit.photoWindow, { x: 2, y: 0, width: 6, height: 1 });
  assert.deepEqual(fit.drawRect, drawRect);
  assert.throws(() => frame16Layout({ width: 8, height: 1, drawRect, photoWindow: { ...photoWindow, x: 8 } }), /밖/);
  assert.throws(() => frame16Layout({ width: 8, height: 1, drawRect, photoWindow: { ...photoWindow, width: 8 } }), /밖/);
});

test('pixel snapping preserves unscaled size and rejects invalid bounds before allocation', () => {
  const p = photo(10, 10), l = layout(p);
  assert.equal(frame16Layout({ ...l, drawRect: { ...l.drawRect, x: 2.49 } }).drawRect.x, 2);
  for (const dims of [[0, 1], [1.1, 1], [16_385, 1], [16_000, 8001], [Infinity, 2]])
    assert.throws(() => checkFrame16Size(...dims as [number, number]), /16384px/);
  checkFrame16Size(16_000, 8000);
  checkFrame16Size(16_384, 1);
  checkFrame16Size(12_288, 1, true);
  const drawRect = { x: 4096, y: 0, width: 12_288, height: 1 };
  const wide = frame16Layout({ width: 16_384, height: 1, drawRect, photoWindow: drawRect });
  assert.deepEqual(wide.drawRect, drawRect);
  assert.throws(() => composeFrame16({ ...p, samples: new Uint8Array(300) as unknown as Uint16Array }, l, '#ffffff'), /U16/);
  assert.throws(() => composeFrame16(p, l, '#fff'), /색상/);
  assert.throws(() => composeFrame16(p, { ...l, drawRect: { ...l.drawRect, width: 11 } }, '#ffffff'), /확대/);
  assert.throws(() => composeFrame16(p, { ...l, photoWindow: { ...l.photoWindow, x: -1 } }, '#ffffff'), /밖/);
  const aborted = AbortSignal.abort(); assert.throws(() => composeFrame16(p, l, '#ffffff', undefined, aborted), { name: 'AbortError' });
});
