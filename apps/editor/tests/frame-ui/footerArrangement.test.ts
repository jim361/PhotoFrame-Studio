import assert from 'node:assert/strict';
import test from 'node:test';
import { footerArrangement, footerSelectionGroup } from '../../src/frame-ui/footerSnap.ts';
import { visiblePhotoBounds } from '../../src/frame-ui/previewCapture.ts';
import type { FooterRect } from '../../src/frame-ui/footerSnap.ts';
import type { FooterPreview } from '../../src/frame-ui/previewCapture.ts';
import type { FooterPositions } from '../../src/frame-ui/footerPlacement.ts';

const frame = { width: 1000, height: 800 };
const footer = { x: .05, y: .72, width: .9, height: .22 };
const photoBounds = { x: .19, y: .05, width: .54, height: .6 };
const full = { x: 0, y: 0, width: 1, height: 1 };

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);
}

function restore(area: FooterRect, box: FooterRect, position: NonNullable<FooterPositions['caption']>) {
  return { ...box, x: area.x + (area.width - box.width) * position.x, y: area.y + (area.height - box.height) * position.y };
}

test('visible photo excludes empty contain space and clips cover to the photo window', () => {
  const window = { x: 100, y: 40, width: 700, height: 520 };
  assert.deepEqual(visiblePhotoBounds(frame, { x: 190, y: 40, width: 540, height: 520 }, window),
    { ...photoBounds, height: .65 });
  assert.deepEqual(visiblePhotoBounds(frame, { x: 0, y: 20, width: 1100, height: 600 }, window),
    { x: .1, y: .05, width: .7, height: .65 });
  assert.equal(visiblePhotoBounds(frame, { ...window, x: 900 }, window), undefined);
});

for (const solver of [false, true]) {
  test(`${solver ? 'solver' : 'legacy'} footer snaps to all three visible photo x lines without leaving the footer`, () => {
    const box = { x: .32, y: .78, width: .12, height: .06 };
    const preview: FooterPreview = { bounds: footer, photoBounds, ...(solver && { region: { bounds: footer } }), elements: [
      { id: 'caption', block: 'caption', box, text: '제목', ...(solver && { slot: box }) },
    ] };
    const selection = footerSelectionGroup(preview, 'caption', [])!;
    for (const [left, line] of [[190, 190], [400, 460], [610, 730]]) {
      const mark = selection.move({ x: (left + 5) / frame.width - box.x, y: -.15 },
        { x: 8 / frame.width, y: 8 / frame.height });
      near(mark.box.x * frame.width, left);
      near(mark.guideX! * frame.width, line);
      assert.equal(mark.photoGuideX, true);
      assert.equal(mark.photoGuideY, false);
      const saved = restore(footer, box, mark.positions.caption!);
      near(saved.x * frame.width, left);
      near(saved.y * frame.height, footer.y * frame.height);
    }
    const free = selection.move({ x: .405 - box.x, y: 0 });
    near(free.box.x * frame.width, 405);
    assert.equal(free.photoGuideX, false);
  });
}

test('photo alignment and dragging use the whole group edge and preserve relative offsets', () => {
  const camera = { x: .28, y: .77, width: .08, height: .04 };
  const film = { x: .5, y: .83, width: .12, height: .04 };
  const preview: FooterPreview = { bounds: footer, region: { bounds: footer }, photoBounds, elements: [
    { id: 'camera', block: 'camera', box: camera, text: 'M6', slot: camera },
    { id: 'film', block: 'film', box: film, text: 'Gold', slot: film },
  ] };
  const group = ['camera', 'film'] as const;
  const drag = footerSelectionGroup(preview, 'camera', group)!.move({ x: .106, y: 0 }, { x: .008, y: 0 });
  assert.equal(drag.photoGuideX, true);
  near(drag.guideX! * frame.width, 730);
  const arrangement = footerArrangement(preview, 'camera', group)!;
  const alignedRight = arrangement.align('photo', 'x', 1)!;
  for (const [role, box] of [['camera', camera], ['filmName', film]] as const) {
    const dragged = restore(footer, box, drag.positions[role]!);
    const aligned = restore(footer, box, alignedRight[role]!);
    near(aligned.x * frame.width, dragged.x * frame.width);
    near(aligned.y * frame.height, dragged.y * frame.height);
  }
  for (const [factor, expected] of [[0, 190], [.5, 460], [1, 730]] as const) {
    const positions = arrangement.align('photo', 'x', factor)!;
    const movedCamera = restore(footer, camera, positions.camera!);
    const movedFilm = restore(footer, film, positions.filmName!);
    const line = movedCamera.x + factor * (movedFilm.x + movedFilm.width - movedCamera.x);
    near(line * frame.width, expected);
    near((movedFilm.x - movedCamera.x) * frame.width, 220);
    near((movedFilm.y - movedCamera.y) * frame.height, 48);
    assert.equal(arrangement.align('photo', 'y', factor), undefined);
  }
  assert.equal(footerArrangement({ ...preview, photoBounds: { ...photoBounds, x: 0 } }, 'camera', group)!
    .align('photo', 'x', 0), undefined);
});

test('vertical photo alignment works for elements movable across the cover', () => {
  const box = { x: .3, y: .75, width: .1, height: .1 };
  const preview: FooterPreview = { bounds: full, region: { bounds: full }, photoBounds, elements: [
    { id: 'caption', block: 'caption', text: '제목', box, slot: box },
  ] };
  const commands = footerArrangement(preview, 'caption', [])!;
  assert.equal(commands.canAlignSelection, false);
  for (const [factor, pixel] of [[0, 40], [.5, 280], [1, 520]] as const) {
    const target = restore(full, box, commands.align('photo', 'y', factor)!.caption!);
    near((target.y + target.height * factor) * frame.height, pixel);
    near(target.x * frame.width, 300);
  }
  assert.equal(commands.align('selection', 'x', 0), undefined);
});

test('selection alignment and equal spacing use actual dimensions, with no negative gap or forced clamp', () => {
  const boxes = [
    { x: .1, y: .1, width: .1, height: .12 },
    { x: .29, y: .28, width: .18, height: .08 },
    { x: .68, y: .66, width: .17, height: .14 },
  ];
  const ids = ['caption', 'author', 'camera'] as const;
  const elements = ids.map((id, i) => ({ id, block: id, text: id, box: boxes[i], slot: full }));
  const preview: FooterPreview = { bounds: full, region: { bounds: full }, elements };
  const commands = footerArrangement(preview, 'caption', ids)!;
  assert.equal(commands.canAlignSelection, true);
  for (const [axis, size, scale] of [['x', 'width', frame.width], ['y', 'height', frame.height]] as const) {
    for (const fraction of [0, .5, 1] as const) {
      const positions = commands.align('selection', axis, fraction)!;
      const min = boxes[0][axis], max = boxes[2][axis] + boxes[2][size];
      for (const [i, id] of ids.entries()) {
        const box = positions[id] ? restore(full, boxes[i], positions[id]!) : boxes[i];
        near((box[axis] + box[size] * fraction) * scale, (min + (max - min) * fraction) * scale);
      }
    }
    const positions = commands.distribute(axis)!;
    assert.deepEqual(Object.keys(positions), ['author']);
    const middle = restore(full, boxes[1], positions.author!);
    near((middle[axis] - boxes[0][axis] - boxes[0][size]) * scale,
      (boxes[2][axis] - middle[axis] - middle[size]) * scale);
  }
  const crowded = elements.map(item => ({ ...item, box: { ...item.box, x: .2 + item.box.x * .1 } }));
  assert.equal(footerArrangement({ ...preview, elements: crowded }, 'caption', ids)!.distribute('x'), undefined);
  const locked = { bounds: full, elements: elements.map((item, i) => i === 1 ? { ...item, slot: item.box } : item) };
  const constrained = footerArrangement(locked, 'caption', ids)!;
  assert.equal(constrained.distribute('x'), undefined);
  assert.equal(constrained.align('selection', 'x', 1), undefined);
});

test('separate lines from one legacy storage block count as one unit', () => {
  const preview: FooterPreview = { bounds: footer, photoBounds, elements: [
    { id: 'lens', block: 'captureDetails', text: '50mm', box: { x: .31, y: .76, width: .1, height: .04 } },
    { id: 'settings', block: 'captureDetails', text: 'f/8', box: { x: .33, y: .82, width: .08, height: .04 } },
    { id: 'author', block: 'author', text: '작가', box: { x: .53, y: .86, width: .08, height: .04 } },
  ] };
  const commands = footerArrangement(preview, 'lens', ['lens', 'settings', 'author'])!;
  assert.equal(commands.canAlignSelection, true);
  assert.equal(commands.distribute('x'), undefined);
  assert.deepEqual(Object.keys(commands.align('photo', 'x', 0)!), ['captureDetails', 'author']);
  assert.equal(footerArrangement(preview, 'lens', ['lens', 'settings'])!.canAlignSelection, false);
});
