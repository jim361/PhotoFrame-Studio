import assert from 'node:assert/strict';
import test from 'node:test';
import { finishBasicFrame, frameGeometry, initialEdit } from '../../src/editor.ts';
import { resetFooterPlacement, withFooterPositions } from '../../src/frame-ui/footerPlacement.ts';
import { footerArrangement, footerSelectionGroup } from '../../src/frame-ui/footerSnap.ts';
import { framePhotoEffects, paletteRects } from '../../src/frame-ui/photoEffects.ts';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture';
import { composeDesignedFrame } from '../../src/frame-ui/renderer.ts';
import { designedFrames, isSolverFrame, usesFramePlan } from '../../src/frame-ui/settings.ts';
import type { FrameDesign } from '../../src/frame-ui/settings';
import { Canvas, installCanvas, rasterizeSolverText } from '../fixtures/frame16Canvas.mjs';

const frames = ['white', 'instant', ...designedFrames] as const;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, a + ' vs ' + b);

for (const frame of frames) test(frame + ' keeps both the palette and its drag range in the information margin', async () => {
  installCanvas();
  const createCanvas = document.createElement;
  Object.assign(document, { createElement: (tag: string) => rasterizeSolverText(createCanvas(tag), [35, 35, 35, 255]) });
  const photo = new Canvas();
  photo.width = 240; photo.height = 360;
  photo.data.fill(148);
  async function preview(frameDesign: FrameDesign) {
    const edit = { ...initialEdit, frame, caption: 'TOKYO', frameDesign };
    const capture: FramePreviewCapture = { lines: [] };
    if (usesFramePlan(edit)) {
      await composeDesignedFrame(photo as unknown as HTMLCanvasElement, edit, undefined, Infinity, undefined, undefined, false, capture);
    } else {
      const geometry = frameGeometry(photo.width, photo.height, edit, Infinity);
      const canvas = new Canvas();
      canvas.width = geometry.width; canvas.height = geometry.height;
      await finishBasicFrame(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, geometry,
        photo.width, photo.height, edit, undefined, undefined, capture);
    }
    const layout = capture.footerLayout!;
    const matches = layout.elements.filter(item => item.id === 'palette');
    assert.equal(matches.length, 1);
    const { box, slot } = matches[0];
    assert.ok(slot);
    const bounds = layout.photoBounds!;
    assert.ok(bounds);
    if (frame === 'vertical-band') {
      assert.ok(slot.x + slot.width <= bounds.x + 1e-8);
      assert.ok(slot.y >= .35 - 1e-8);
      assert.ok(box.height > box.width);
    } else {
      assert.ok(slot.y + 1e-8 >= bounds.y + bounds.height, JSON.stringify({ frame, slot, bounds }));
      assert.ok(box.width > box.height);
    }
    assert.ok(box.x >= slot.x && box.y >= slot.y);
    assert.ok(box.x + box.width <= slot.x + slot.width + 1e-8 && box.y + box.height <= slot.y + slot.height + 1e-8);
    const placement = footerSelectionGroup(layout, 'palette', ['caption', 'logo'])!;
    assert.deepEqual(placement.members, matches);
    assert.ok(placement.canMove.x && placement.canMove.y);
    return { layout, slot, box, edit, placement };
  }

  const modes = isSolverFrame(frame) && frame !== 'magazine' ? [undefined, 1] as const : [undefined];
  for (const layoutRevision of modes) {
    const defaults: FrameDesign = { palette: 'chips', logo: 'none', ...(layoutRevision && { layoutRevision }) };
    const { layout, placement, edit } = await preview(defaults);
    assert.equal(edit.frameDesign.palettePositions, undefined);
    const center = frame === 'vertical-band' ? placement.position.y : placement.position.x;
    assert.ok(Math.abs(center - .5) < .005);
    const right = footerArrangement(layout, 'palette', [])!.align('slot', 'x', 1)!;
    near(right.palette!.x, 1);
    near(placement.place('y', .2).positions.palette!.y, .2);
    const drag = placement.move({ x: 3, y: -3 });
    assert.deepEqual(Object.keys(drag.positions), ['palette']);
    const moved = await preview(withFooterPositions(edit, drag.positions));
    near(moved.box.x + moved.box.width, moved.slot.x + moved.slot.width);
    near(moved.box.y, moved.slot.y);
    assert.deepEqual(resetFooterPlacement(moved.edit), defaults);
  }
});

test('the strip uses the inner footer even with an added matte, and never spills across a very narrow slot', () => {
  const layout = { width: 500, height: 625, x: 10, y: 100, imageWidth: 480, imageHeight: 300,
    outputFooter: { x: 10, y: 400, width: 480, height: 48 } };
  const area = framePhotoEffects({ ...initialEdit, frame: 'white', frameDesign: { palette: 'strip' } }, layout)!.paletteArea!;
  assert.deepEqual(area, layout.outputFooter);
  const colors = Array.from({ length: 5 }, () => [15, 25, 35] as [number, number, number]);
  const palette = (point?: { x: number; y: number }) => paletteRects(area, 300, 'strip', colors, point);
  const first = palette({ x: 0, y: 0 })[0], last = palette({ x: 1, y: 1 })[4];
  assert.deepEqual([first.x, first.y, last.x + last.width, last.y + last.height], [10, 400, 490, 448]);
  assert.deepEqual(paletteRects({ ...area, width: 3 }, 300, 'chips', colors), []);
  const narrow = paletteRects({ ...area, width: 7 }, 300, 'chips', colors);
  assert.equal(narrow.length, 5);
  assert.ok(narrow.every(item => item.x >= 10 && item.x + item.width <= 17));
});

test('turning the palette on with zero bottom margin reserves space without shrinking the photo', () => {
  const edit = { ...initialEdit, frame: 'white' as const, frameWidth: 0, caption: '' };
  const bare = frameGeometry(1000, 640, edit, Infinity);
  const enabled = { ...edit, frameDesign: { palette: 'chips' as const } };
  const result = frameGeometry(1000, 640, enabled, Infinity);
  assert.equal(bare.height, 640);
  assert.deepEqual([result.imageWidth, result.imageHeight], [1000, 640]);
  const slot = framePhotoEffects(enabled, result)!.paletteArea!;
  assert.equal(slot.y, 640);
  assert.ok(slot.height > 0 && slot.y + slot.height <= result.height);
  assert.equal(framePhotoEffects({ ...enabled, frame: 'none' }, bare), undefined);
});

test('resetting a social frame does not erase hidden positions or the other frames', () => {
  const point = { x: .2, y: .8 };
  const parked = { socialPositions: { 'blurred-print': { caption: point } },
    palettePositions: { white: point }, decorationPositions: { camera: point } };
  const base = { ...initialEdit, frame: 'vertical-band' as const, frameDesign: { ...parked, palette: 'strip' as const } };
  const shifted = withFooterPositions(base, { filmName: point, logo: point });
  const active = withFooterPositions({ ...base, frameDesign: shifted }, { palette: point });
  assert.deepEqual(active.socialPositions?.['vertical-band'], { filmName: point, logo: point });
  assert.deepEqual(resetFooterPlacement({ ...base, frameDesign: active }), base.frameDesign);
  assert.equal(framePhotoEffects({ ...base, frameDesign: { ...active, palette: undefined } }, frameGeometry(400, 300, base, Infinity)), undefined);
});
