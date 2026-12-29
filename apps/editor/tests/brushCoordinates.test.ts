import test from 'node:test';
import assert from 'node:assert/strict';
import { detailBrushViewport, brushMaskAlpha } from '../src/brushTool.ts';
import { brushInputPoint } from '../src/nativeBrush.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { withAngle, withComposition, nativeToOutput } from '../src/nativeComposition.ts';
import { pixelWindow, detailSize } from '../src/pixelViewport.ts';

test('actual pixelWindow/DPI mapping retains brush subjects through 144 crop/turn/flip/free-angle combinations', () => {
  const host = { left: 20.2, top: 30.3, width: 600, height: 300 };
  for (const rotation of [0, 90, 180, 270] as const) for (const flipX of [false, true]) for (const flipY of [false, true])
    for (const angle of [-20, 0, 17]) for (const ratio of [1, 1.5, 2]) {
      const settings = withAngle(withComposition(initialNativeSettings(), { rotation, flipX, flipY, crop: { x0: .2, y0: .2, x1: .8, y1: .8 } }), angle, 2100, 1300);
      const photo: any = { width: 2100, height: 1300, engine: 'lightcraft', edit: { native: settings } }, pixels = detailSize(photo);
      const subject = { x: .43, y: .51 }, output = nativeToOutput(settings, subject, 2100, 1300);
      const w = Math.round(host.width * ratio), h = Math.round(host.height * ratio);
      const position = pixelWindow(pixels.width, pixels.height, w, h, { x: pixels.width * (.5 - output.x), y: pixels.height * (.5 - output.y) });
      const view = detailBrushViewport(host, pixels, position, { ratio, left: Math.round(host.left * ratio) / ratio - host.left, top: Math.round(host.top * ratio) / ratio - host.top });
      const actual = brushInputPoint(settings, 2100, 1300, view, { pointerId: 1, clientX: view.photo.left + output.x * view.photo.width, clientY: view.photo.top + output.y * view.photo.height })!;
      assert.ok(actual); assert.ok(Math.abs(actual.x - subject.x) < 1e-10); assert.ok(Math.abs(actual.y - subject.y) < 1e-10);
    }
});
test('mask display combines paint, eraser, density and inversion without altering settings', () => {
  const value: any = { ...initialNativeSettings(), version: 4, masks: [{ id: 1, enabled: true, invert: false, adjust: { exposure: 0, contrast: 0, saturation: 0, amount: 100 },
    shape: { kind: 'brush', strokes: [{ size: .1, feather: 0, flow: 100, density: 50, erase: false, points: [{ x: .5, y: .5 }] },
      { size: .03, feather: 0, flow: 100, density: 100, erase: true, points: [{ x: .5, y: .5 }] }] } }] };
  const before = JSON.stringify(value), alpha = brushMaskAlpha(value, 1, 200, 100, 200, 100);
  assert.equal(alpha[50 * 200 + 100], 0); assert.equal(alpha[50 * 200 + 110], .5); assert.equal(alpha[0], 0);
  assert.equal(JSON.stringify(value), before);
  value.masks[0].invert = true;
  const inverse = brushMaskAlpha(value, 1, 200, 100, 200, 100);
  for (let i = 0; i < alpha.length; i++) assert.equal(inverse[i], 1 - alpha[i]);
});
