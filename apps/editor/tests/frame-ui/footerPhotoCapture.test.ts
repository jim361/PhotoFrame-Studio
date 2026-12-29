import assert from 'node:assert/strict';
import test from 'node:test';
import { finishBasicFrame, frameGeometry, initialEdit } from '../../src/editor.ts';
import { composeDesignedFrame, planDesignedFrame } from '../../src/frame-ui/renderer.ts';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture.ts';
import type { DesignFrameSettings } from '../../src/frame-ui/settings.ts';

function makeCanvas(width = 1, height = 1) {
  const canvas = { width, height, getContext: () => ctx };
  const ctx = {
    canvas, font: '10px sans-serif', letterSpacing: '0px',
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillRect() {}, fillText() {}, drawImage() {},
    scale() {}, translate() {},
    measureText(text: string) { return { width: text.length * parseFloat(this.font.match(/[\d.]+px/)![0]) * .52 }; },
  };
  return canvas as unknown as HTMLCanvasElement;
}

test('legacy basic, legacy contain/cover, and solver preview captures expose the visible photo rectangle', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => makeCanvas(), fonts: { ready: Promise.resolve(), load: () => Promise.resolve([]) },
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const source = makeCanvas(960, 540);
  const basic = { ...initialEdit, frame: 'white', caption: '제목', frameDesign: undefined } as const;
  const geometry = frameGeometry(source.width, source.height, basic, Infinity);
  const basicCapture: FramePreviewCapture = { lines: [] };
  const context = makeCanvas(geometry.width, geometry.height).getContext('2d')!;
  await finishBasicFrame(context, geometry, source.width, source.height, basic, undefined, undefined, basicCapture);
  assert.deepEqual(basicCapture.footerLayout?.photoBounds, { x: geometry.x / geometry.width, y: geometry.y / geometry.height,
    width: geometry.imageWidth / geometry.width, height: geometry.imageHeight / geometry.height });

  for (const [frame, fit] of [['instax-mini', 'contain'], ['instax-mini', 'cover'], ['instant', 'contain']] as const) {
    const edit: DesignFrameSettings = { frame, frameWidth: 6, caption: '제목',
      frameDesign: { fit, logo: 'none', ...(frame === 'instant' && { layoutRevision: 1 }) } };
    const capture: FramePreviewCapture = { lines: [] };
    const plan = await planDesignedFrame(source.width, source.height, edit, undefined, Infinity);
    await composeDesignedFrame(source, edit, undefined, Infinity, plan, undefined, false, capture);
    const { photoWindow: window, drawRect: draw, width, height } = plan.geometry;
    const expected = fit === 'contain' ? draw : window;
    if (fit === 'contain') assert.ok(draw.width < window.width || draw.height < window.height);
    else assert.ok(draw.width > window.width || draw.height > window.height);
    const visible = capture.footerLayout?.photoBounds;
    assert.ok(visible, `${frame} ${fit} must capture the photo bounds`);
    for (const [actual, pixel, scale] of [[visible.x, expected.x, width], [visible.y, expected.y, height],
      [visible.width, expected.width, width], [visible.height, expected.height, height]]) {
      assert.ok(Math.abs(actual * scale - pixel) < 1e-7, `${frame} ${fit}: ${actual * scale} != ${pixel}`);
    }
  }
});
