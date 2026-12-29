import test from 'node:test';
import assert from 'node:assert/strict';
import { frameGeometry, initialEdit } from '../../src/editor.ts';
import { alignUnscaledFramePhoto, designedGeometry } from '../../src/frame-ui/geometry.ts';
import { planDesignedFrame } from '../../src/frame-ui/renderer.ts';
import { designedFrames, designOptions, isSocialFrame } from '../../src/frame-ui/settings.ts';
import type { DesignFrameSettings, DesignedFrame } from '../../src/frame-ui/settings.ts';

const edit = (frame: DesignedFrame, frameDesign: DesignFrameSettings['frameDesign'] = {}): DesignFrameSettings => ({ frame, frameWidth: 6, caption: '', frameDesign });
const near = (a: number, b: number, message = '') => assert.ok(Math.abs(a - b) < 1e-7, `${message}: ${a} != ${b}`);

test('information bars honor an explicit 12%-of-width footer, preserving native photo pixels', () => {
  for (const frame of ['exif-bar', 'split-signature'] as const) {
    const g = designedGeometry(2530, 3797, edit(frame, { footerHeight: 12 }), Infinity);
    assert.deepEqual(g.photoWindow, { x: 0, y: 0, width: 2530, height: 3797 });
    assert.deepEqual(g.drawRect, g.photoWindow);
    assert.equal(g.scale, 1);
    assert.equal(g.width, 2530);
    assert.equal(g.height, Math.ceil(3797 + 2530 * .12));
    near(g.footer.height, 303.6);
    near(designedGeometry(2530, 3797, edit(frame, { footerHeight: 6 }), Infinity).footer.height, 151.8);
    near(designedGeometry(2530, 3797, edit(frame), Infinity).footer.height, 2530 * designOptions(edit(frame)).footerHeight / 100);
  }
});

test('gallery applies short-edge frameWidth and a generous bottom', () => {
  const g = designedGeometry(1000, 1500, edit('gallery'), Infinity);
  assert.deepEqual(g.photoWindow, { x: 60, y: 60, width: 1000, height: 1500 });
  assert.equal(g.width, 1120);
  near(g.footer.height, 168);
  assert.ok(g.footer.height > g.photoWindow.y);
});

const sizes = [
  ['instax-mini', 54, 86, 46, 62], ['instax-square', 72, 86, 62, 62],
  ['instax-wide', 108, 86, 99, 62], ['polaroid-classic', 88, 107, 79, 79],
] as const;

for (const [frame, outerW, outerH, windowW, windowH] of sizes) {
  test(`${frame}: exact physical window ratio, 6 mm design top, symmetric sides and remaining bottom`, () => {
    const g = designedGeometry(windowW * 20, windowH * 20, edit(frame), Infinity);
    assert.equal(g.width, outerW * 20);
    assert.equal(g.height, outerH * 20);
    near(g.width / g.height, outerW / outerH);
    near(g.photoWindow.width / g.photoWindow.height, windowW / windowH);
    near(g.photoWindow.y, 6 * 20);
    near(g.photoWindow.x, (g.width - g.photoWindow.width) / 2);
    near(g.footer.height, (outerH - windowH - 6) * 20);
    assert.deepEqual(g.drawRect, g.photoWindow);
    assert.equal(g.scale, 1);
  });
}

test('contain encloses the complete photo and centers independently of cover position', () => {
  const source = edit('instax-square', { positionX: 0, positionY: 1 });
  const before = structuredClone(source);
  const g = designedGeometry(1200, 600, source, Infinity);
  near(g.drawRect.width, 1200); near(g.drawRect.height, 600);
  near(g.photoWindow.width, 1200); near(g.photoWindow.height, 1200);
  near(g.drawRect.y, g.photoWindow.y + 300);
  assert.equal(g.scale, 1);
  assert.deepEqual(source, before);
});

test('all four photo-fit styles follow the edited raster and scale their preset borders', () => {
  for (const [frame, outerW, outerH, windowW, windowH] of sizes) {
    const adaptive = edit(frame, { fit: 'photo', positionX: 0, positionY: 1 });
    for (const [width, height] of [[1200, 600], [600, 1200], [600, 600], [120, 60], [1, 1000], [1000, 1]]) {
      const g = designedGeometry(width, height, adaptive, Infinity);
      const unit = Math.min(width / windowW, height / windowH);
      assert.deepEqual(g.drawRect, g.photoWindow);
      assert.equal(g.drawRect.width, width);
      assert.equal(g.drawRect.height, height);
      assert.equal(g.scale, 1);
      near(g.photoWindow.x, (outerW - windowW) / 2 * unit);
      near(g.photoWindow.y, 6 * unit);
      near(g.footer.height, (outerH - windowH - 6) * unit);
      assert.equal(g.width, Math.ceil(width + (outerW - windowW) * unit - 1e-9));
      assert.equal(g.height, Math.ceil(height + (outerH - windowH) * unit - 1e-9));
      const reduced = designedGeometry(width, height, adaptive, 32);
      assert.deepEqual(reduced.drawRect, reduced.photoWindow);
      near(reduced.drawRect.width / reduced.drawRect.height, width / height);
      assert.ok(Math.max(reduced.width, reduced.height) <= 32);
    }
    assert.deepEqual(designedGeometry(windowW * 20, windowH * 20, adaptive, Infinity),
      designedGeometry(windowW * 20, windowH * 20, edit(frame), Infinity));
  }
});

test('cover uses an inscribed window, exposes full drawRect aliases and negative offsets for masks', () => {
  const start = designedGeometry(1200, 600, edit('instax-square', { fit: 'cover', positionX: 0 }), Infinity);
  const end = designedGeometry(1200, 600, edit('instax-square', { fit: 'cover', positionX: 1 }), Infinity);
  near(start.photoWindow.width, 600); near(start.photoWindow.height, 600);
  near(start.drawRect.width, 1200); near(end.drawRect.height, 600);
  near(start.drawRect.x, start.photoWindow.x);
  near(end.drawRect.x, end.photoWindow.x - 600);
  assert.ok(end.x < 0);
  assert.equal(end.x, end.drawRect.x); assert.equal(end.y, end.drawRect.y);
  assert.equal(end.imageWidth, 1200); assert.equal(end.imageHeight, 600);
  near(end.scale, 1);
  const vertical = designedGeometry(600, 1200, edit('instax-square', { fit: 'cover', positionY: 1 }), Infinity);
  near(vertical.drawRect.y, vertical.photoWindow.y - 600);
});

test('legacy layouts preserve proportional height, with a shared raster width for footer-only frames', () => {
  for (const frame of designedFrames.filter(frame => frame !== 'magazine' && !isSocialFrame(frame))) for (const fit of ['contain', 'cover'] as const) {
    for (const [w, h] of [[4000, 3000], [3000, 4000], [1, 1000], [1000, 1], [51, 79]]) {
      for (const edge of [1, 128, 1600, 4096]) {
        const g = designedGeometry(w, h, edit(frame, { fit, positionX: .17, positionY: .89 }), edge);
        assert.ok(g.width <= edge && g.height <= edge);
        assert.ok(g.scale > 0 && g.scale <= 1);
        if (frame === 'exif-bar' || frame === 'split-signature') {
          assert.equal(g.drawRect.x, 0);
          assert.equal(g.drawRect.width, g.width);
          assert.equal(g.photoWindow.width, g.width);
          assert.equal(g.footer.width, g.width);
          assert.ok(Math.abs(g.drawRect.width - w * g.scale) <= 1);
        } else {
          near(g.drawRect.width / g.drawRect.height, w / h);
          near(g.drawRect.width / w, g.scale);
        }
        near(g.drawRect.height / h, g.scale);
        assert.ok(g.photoWindow.x >= 0 && g.photoWindow.y >= 0);
        assert.ok(g.photoWindow.x + g.photoWindow.width <= g.width + 1e-7);
        assert.ok(g.photoWindow.y + g.photoWindow.height <= g.height + 1e-7);
        assert.ok(g.footer.y + g.footer.height <= g.height + 1e-7);
        if (fit === 'cover') {
          assert.ok(g.drawRect.width >= g.photoWindow.width - 1e-7);
          assert.ok(g.drawRect.height >= g.photoWindow.height - 1e-7);
        } else {
          assert.ok(g.drawRect.width <= g.photoWindow.width + 1e-7);
          assert.ok(g.drawRect.height <= g.photoWindow.height + 1e-7);
        }
      }
    }
  }
});

test('magazine synchronous geometry agrees with the projected output on the full raster and at fractional boundaries', async () => {
  const cover = { ...initialEdit, ...edit('magazine', { logo: 'none', fields: [], roundedCorners: true, footerHeight: 24 }) };
  const plain = designedGeometry(120, 80, cover, Infinity);
  assert.deepEqual([plain.width, plain.height], [120, 80]);
  assert.deepEqual(plain.photoWindow, { x: 0, y: 0, width: 120, height: 80 });
  assert.deepEqual(plain.footer, { x: 0, y: 80, width: 120, height: 0 });
  for (const { width, height, edge, output } of [
    { width: 120, height: 80, edge: Infinity, output: undefined },
    { width: 3001, height: 81, edge: 129.99, output: undefined },
    { width: 81, height: 3001, edge: 129.99, output: undefined },
    { width: 91, height: 54, edge: Infinity, output: { mode: 'ratio', width: 1, height: 1 } },
    { width: 91, height: 54, edge: 82.9, output: { mode: 'ratio', width: 13.7, height: 7.3 } },
    { width: 500, height: 281, edge: 112, output: { mode: 'print', widthMm: 9.8, heightMm: 10.3, dpi: 254 } },
    { width: 91, height: 54, edge: 81.5, output: { mode: 'matte', width: 5, height: 7 } },
    { width: 155, height: 77, edge: 83, output: { mode: 'matte', width: 7, height: 5,
      inner: { mode: 'print', widthMm: 12.1, heightMm: 13.7, dpi: 254 } } },
  ] as const) {
    const options = { ...cover, frameOutput: output };
    const { geometry } = await planDesignedFrame(width, height, options, undefined, edge);
    assert.deepEqual(designedGeometry(width, height, options, edge), geometry);
    assert.deepEqual(frameGeometry(width, height, options, edge), geometry);
    assert.equal(geometry.footer.height, 0);
  }

  const cropped = { ...cover, geometry: { rotation: 90, crop: { x: 0, y: 0, width: .75, height: .5 } } };
  const { geometry } = await planDesignedFrame(40, 90, cropped, undefined, 73);
  assert.deepEqual(frameGeometry(120, 80, cropped, 73), geometry);
  assert.throws(() => designedGeometry(1, 1000, cover, 1), /1픽셀 미만/);
  await assert.rejects(planDesignedFrame(1, 1000, cover, undefined, 1), /1픽셀 미만/);
});

test('scaled vertical footer-only frames leave no background column beside the photo', () => {
  const signature = designedGeometry(2003, 3001, edit('split-signature'), 1293);
  assert.equal(signature.width, 799);
  assert.equal(signature.photoWindow.width, signature.width);
  assert.equal(signature.drawRect.width, signature.width);
  assert.equal(signature.height, 1293);
  const exif = designedGeometry(2003, 3001, edit('exif-bar'), 1280);
  assert.equal(exif.width, 811);
  assert.equal(exif.drawRect.width, exif.width);
});

test('automatic frames keep full photo pixels and reject frame limits without silently shrinking', () => {
  const photo = designedGeometry(12288, 5208, edit('exif-bar'), Infinity);
  assert.deepEqual([photo.drawRect.width, photo.drawRect.height, photo.scale], [12288, 5208, 1]);
  const framed = designedGeometry(12288, 5208, edit('gallery'), Infinity);
  assert.ok(framed.width > 12288);
  assert.deepEqual([framed.drawRect.width, framed.drawRect.height, framed.scale], [12288, 5208, 1]);
  const snapped = alignUnscaledFramePhoto(framed.drawRect, framed.photoWindow, 12288, 5208);
  assert.deepEqual(snapped.drawRect, { x: 312, y: 312, width: 12288, height: 5208 });
  assert.deepEqual(snapped.photoWindow, snapped.drawRect);
  assert.throws(() => designedGeometry(16385, 1000, edit('exif-bar'), Infinity), /16384/);
  const wideMargins = { ...edit('gallery'), frameWidth: 24 };
  assert.throws(() => designedGeometry(8000, 8000, wideMargins, Infinity), /1억 2,800만/);
  assert.throws(() => designedGeometry(8000, 8000, wideMargins, 16384), /1억 2,800만/);
  const bounded = designedGeometry(8000, 8000, wideMargins, 4096);
  assert.equal(Math.max(bounded.width, bounded.height), 4096);
  assert.ok(bounded.drawRect.width < 8000);
});

test('invalid dimensions, legacy frames and invalid design are explicit errors', () => {
  for (const bad of [0, -1, NaN, Infinity]) assert.throws(() => designedGeometry(bad, 100, edit('exif-bar'), 100));
  for (const bad of [0, -1, NaN]) assert.throws(() => designedGeometry(100, 100, edit('exif-bar'), bad));
  for (const frame of ['none', 'white', 'instant'] as const) assert.throws(() => designedGeometry(100, 100, { ...edit('exif-bar'), frame }, 100), /7종/);
  assert.throws(() => designedGeometry(100, 100, edit('instax-mini', { positionX: 2 }), 100));
});
