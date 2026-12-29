import assert from 'node:assert/strict';
import test from 'node:test';
import { footerArrangement, footerPosition, footerSelectionGroup, snapFooterBlock } from '../../src/frame-ui/footerSnap.ts';
import type { FooterPreview } from '../../src/frame-ui/previewCapture.ts';

const footer = { x: 0, y: .7, width: 1, height: .3 };
const capture = { x: .14, y: .78, width: .2, height: .1, baseline: .815 };
const author = { x: .7, y: .84, width: .2, height: .08, baseline: .875 };
const close = { x: .018, y: .018 };

test('palette drag snaps to reachable text and logo guides while percentages use its own slot', () => {
  const slot = { x: .125, y: .75, width: .5, height: .125 };
  const box = { x: .1875, y: .78125, width: .0625, height: .03125 };
  const caption = { x: .28125, y: .625, width: .125, height: .0625 };
  const logo = { x: .4375, y: .765625, width: .0625, height: .0625 };
  const bounds = { x: 0, y: .5, width: 1, height: .5 };
  const preview: FooterPreview = { bounds, region: { bounds }, photoBounds: { x: .2421875, y: 0, width: .5, height: .7 },
    elements: [
      { id: 'palette', block: 'palette', text: '', slot, box },
      { id: 'caption', block: 'caption', text: '표지', box: caption },
      { id: 'logo', block: 'logo', text: 'Nikon', box: logo },
    ] };
  const selection = footerSelectionGroup(preview, 'palette', ['palette', 'caption', 'logo'])!;
  assert.deepEqual(selection.members.map(item => item.id), ['palette']);
  assert.deepEqual(selection.position, { x: 1 / 7, y: 1 / 3 });
  const snapped = selection.move({ x: caption.x - box.x - .002, y: logo.y + logo.height - box.y - .002 }, { x: .005, y: .005 });
  assert.equal(snapped.guideX, caption.x);
  assert.equal(snapped.guideY, logo.y + logo.height);
  assert.deepEqual(snapped.positions, { palette: { x: 5 / 14, y: 5 / 6 } });
  const free = selection.move({ x: .242 - box.x, y: 0 }, { x: .005, y: 0 });
  assert.equal(free.box.x, .242);
  assert.equal(free.guideX, undefined);
  assert.equal(free.photoGuideX, false);
  assert.deepEqual(selection.move({ x: 2, y: -2 }).positions, { palette: { x: 1, y: 0 } });
  assert.deepEqual(selection.place('x', .75).positions, { palette: { x: .75, y: 1 / 3 } });
  assert.deepEqual(selection.place('y', 1).positions, { palette: { x: 1 / 7, y: 1 } });
  assert.deepEqual(selection.canMove, { x: true, y: true });

  delete preview.elements[0].slot;
  assert.equal(footerSelectionGroup(preview, 'palette', []), undefined);
  assert.equal(footerArrangement(preview, 'palette', []), undefined);
});

test('palette presence leaves existing text and logo snapping and grouped changes intact', () => {
  const bounds = { x: 0, y: .5, width: 1, height: .5 };
  const caption = { x: .125, y: .625, width: .125, height: .0625 };
  const logo = { x: .40625, y: .75, width: .125, height: .0625 };
  const palette = { x: .4, y: .625, width: .05, height: .03125 };
  const preview: FooterPreview = { bounds, region: { bounds }, elements: [
    { id: 'caption', block: 'caption', text: '표지', slot: bounds, box: caption },
    { id: 'logo', block: 'logo', text: 'Nikon', slot: bounds, box: logo },
    { id: 'palette', block: 'palette', text: '', slot: bounds, box: palette },
  ] };
  const withoutPalette = { ...preview, elements: preview.elements.slice(0, 2) };
  const drag = { x: palette.x - caption.x, y: 0 };
  const snapped = footerSelectionGroup(preview, 'caption', [])!.move(drag, close);
  assert.equal(snapped.guideX, logo.x);
  assert.deepEqual(snapped, footerSelectionGroup(withoutPalette, 'caption', [])!.move(drag, close));
  const group = ['caption', 'logo', 'palette'] as const;
  const selection = footerSelectionGroup(preview, 'logo', group)!;
  assert.deepEqual(selection.members.map(item => item.id), ['caption', 'logo']);
  assert.deepEqual(selection.place('x', 1).positions, footerSelectionGroup(withoutPalette, 'logo', group)!.place('x', 1).positions);
  assert.deepEqual(footerArrangement(preview, 'logo', group)!.align('selection', 'x', 0), { logo: { x: 1 / 7, y: 4 / 7 } });
  assert.equal(footerArrangement(preview, 'logo', group)!.canDistribute, false);
});

test('automatic capture rows stay selectable without writing hidden coordinates through previous move groups', () => {
  const preview: FooterPreview = { bounds: footer, captureBlock: true, captureBlockArea: footer,
    captureBlockBounds: { x: .05, y: .75, width: .45, height: .15 }, elements: [
    { id: 'logo', block: 'logo', text: 'Nikon', box: { x: .05, y: .75, width: .08, height: .15 } },
    { id: 'camera', block: 'camera', text: 'Nikon F5', box: capture },
    { id: 'author', block: 'author', text: 'Writer', box: author },
  ] };
  const group = ['camera', 'author'] as const;
  for (const id of ['camera', 'logo'] as const) {
    const selection = footerSelectionGroup(preview, id, group)!;
    assert.deepEqual(selection.members.map(item => item.id), ['logo', 'camera']);
    const right = selection.place('x', 1);
    assert.deepEqual(Object.keys(right.positions), ['captureBlock']);
    assert.equal(right.positions.captureBlock.x, 1);
    assert.deepEqual(selection.move({ x: right.dx, y: 0 }).positions, right.positions);
    assert.equal(selection.move({ x: 2, y: 2 }).positions.captureBlock.y, 1);
  }
  assert.deepEqual(footerSelectionGroup(preview, 'author', group)!.members.map(item => item.id), ['author']);
  delete preview.captureBlock;
  assert.deepEqual(footerSelectionGroup(preview, 'camera', group)!.members.map(item => item.id), [...group]);
});

test('a solver handle uses its own slot even when the renderer assigns a shared legacy block', () => {
  const slot = { x: .25, y: .75, width: .25, height: .125 };
  const box = { x: .3125, y: .78125, width: .125, height: .0625 };
  const preview: FooterPreview = { bounds: footer, elements: [
    { id: 'filmCode', block: 'captureDetails', text: '007', slot, box },
    { id: 'settings', block: 'captureDetails', text: 'ISO 100', slot: { ...slot, x: 0 }, box: { ...box, x: .0625 } },
  ] };
  const selected = footerSelectionGroup(preview, 'filmCode', [])!;
  assert.deepEqual(selected.position, { x: .5, y: .5 });
  assert.deepEqual(selected.place('x', 0).positions, { filmCode: { x: 0, y: .5 } });
  assert.deepEqual(selected.move({ x: 1, y: 1 }).positions, { filmCode: { x: 1, y: 1 } });
});

test('linked solver handles share a constrained delta and save a fraction of each role’s own slot', () => {
  const slot = { x: 0, y: .75, width: .25, height: .125 };
  const box = { x: 0, y: .75, width: .125, height: .0625 };
  const preview: FooterPreview = { bounds: footer, elements: [
    { id: 'camera', block: 'camera', text: 'M6', slot, box },
    { id: 'film', block: 'film', text: 'Gold', slot: { ...slot, x: .5 }, box: { ...box, x: .5625 } },
  ] };
  const { positions } = footerSelectionGroup(preview, 'camera', ['camera', 'film'])!.place('x', 1);
  assert.deepEqual(positions, { camera: { x: .5, y: 0 }, filmName: { x: 1, y: 0 } });
  preview.elements[1].box = { ...preview.elements[1].box, x: .625 };
  assert.deepEqual(footerSelectionGroup(preview, 'camera', ['camera', 'film'])!.canMove, { x: false, y: true });
});

test('solver region allows a linked group across old cells and clamps by the first member to reach an edge', () => {
  const bounds = { x: 0, y: .5, width: 1, height: .5 };
  const camera = { x: .125, y: .625, width: .125, height: .125 };
  const film = { x: .375, y: .75, width: .25, height: .125 };
  const preview: FooterPreview = { bounds, region: { bounds }, elements: [
    { id: 'camera', block: 'camera', text: 'M6', slot: camera, box: camera },
    { id: 'film', block: 'film', text: 'Gold', slot: film, box: film },
  ] };
  const group = footerSelectionGroup(preview, 'camera', ['camera', 'film'])!;
  assert.deepEqual(group.canMove, { x: true, y: true });
  const mark = group.move({ x: 1, y: 1 }, close);
  assert.equal(mark.dx, .375);
  assert.equal(mark.dy, .125);
  assert.equal(mark.guideX, mark.box.x);
  assert.equal(mark.guideY, mark.box.y);
  assert.equal(mark.positions.camera.x, .5 / .875);
  assert.equal(mark.positions.filmName.x, 1);
  assert.equal(mark.positions.filmName.y, 1);
  const number = group.place('x', 1);
  assert.equal(number.dx, mark.dx);
  assert.equal(number.dy, 0);
  assert.equal(number.positions.filmName.y, .25 / .375);
  assert.equal(group.place('x', group.position.x).moved, false);
});

test('solver region snaps to another role’s baseline but a stationary drag preserves the defaults', () => {
  const bounds = { x: 0, y: 0, width: 1, height: 1 };
  const box = { x: .14, y: .181, width: .2, height: .1 };
  const preview: FooterPreview = { bounds, region: { bounds }, elements: [
    { id: 'caption', block: 'caption', text: '표지', slot: box, box, baseline: .22 },
    { id: 'author', block: 'author', text: '작가', slot: author, box: author, baseline: author.baseline },
  ] };
  const selection = footerSelectionGroup(preview, 'caption', [])!;
  const snapped = selection.move({ x: .3, y: .655 }, close);
  assert.equal(snapped.guideY, author.baseline);
  assert.ok(Math.abs(snapped.box.y - box.y + .22 - author.baseline) < 1e-8);
  const stationary = selection.move({ x: 0, y: 0 }, { x: .5, y: .5 });
  assert.equal(stationary.moved, false);
  assert.deepEqual(stationary.box, box);
  assert.equal(stationary.guideX, undefined);
  assert.equal(stationary.guideY, undefined);
});

test('snaps a moved block to the footer and refuses to drag outside', () => {
  const result = snapFooterBlock(footer, capture, [], { x: .65, y: .5 }, close);
  assert.equal(result.guideX, 1);
  assert.equal(result.guideY, 1);
  assert.equal(result.position.x, 1);
  assert.equal(result.position.y, 1);
});

test('can align a line baseline and keeps a free point between guides', () => {
  const result = snapFooterBlock(footer, capture, [author], { x: .3, y: .065 }, close);
  assert.equal(result.guideY, author.baseline);
  assert.equal(result.guideX, undefined);
  assert.ok(Math.abs(result.box.y - .84) < 1e-8);
  assert.ok(Math.abs(result.box.x - .44) < 1e-8);
});

test('normalizing the two linked boxes at a frame edge keeps their spacing', () => {
  const camera = { x: .1, y: .76, width: .1, height: .04 };
  const film = { x: .3, y: .82, width: .31, height: .07 };
  const preview: FooterPreview = { bounds: footer, elements: [
    { id: 'camera', block: 'camera', text: 'Nikon F5', box: camera },
    { id: 'film', block: 'film', text: 'Vision3', box: film },
  ] };
  const group = footerSelectionGroup(preview, 'camera', ['camera', 'film'])!;
  const { positions } = group.move({ x: 1, y: .7 }, close);
  const restore = (text: typeof camera, position: { x: number; y: number }) => {
    return { x: footer.x + (footer.width - text.width) * position.x,
      y: footer.y + (footer.height - text.height) * position.y };
  };
  const movedCamera = restore(camera, positions.camera), movedFilm = restore(film, positions.film);
  assert.ok(Math.abs((movedFilm.x - movedCamera.x) - (film.x - camera.x)) < 1e-8);
  assert.ok(Math.abs((movedFilm.y - movedCamera.y) - (film.y - camera.y)) < 1e-8);
  assert.ok(Math.abs(movedFilm.x + film.width - 1) < 1e-8);
  assert.ok(Math.abs(movedFilm.y + film.height - 1) < 1e-8);
  assert.equal(footerPosition(footer, { ...camera, width: footer.width }).x, .5);
  const typed = group.place('x', 1).positions;
  const typedCamera = restore(camera, typed.camera), typedFilm = restore(film, typed.film);
  assert.ok(Math.abs(typedCamera.x - movedCamera.x) < 1e-8);
  assert.ok(Math.abs(typedFilm.x - movedFilm.x) < 1e-8);
  assert.ok(Math.abs(typedCamera.y - camera.y) < 1e-8);
  assert.ok(Math.abs(typedFilm.y - film.y) < 1e-8);
});
