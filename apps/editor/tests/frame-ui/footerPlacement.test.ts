import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyHistory, recordEdit, travelHistory } from '../../src/editHistory.ts';
import { withFooterPositions, resetFooterPlacement } from '../../src/frame-ui/footerPlacement.ts';
import { footerArrangement, footerSelectionGroup } from '../../src/frame-ui/footerSnap.ts';
import { setFrameMoveGroup } from '../../src/frame-ui/settings.ts';
import type { DesignFrameSettings, FrameDesign } from '../../src/frame-ui/settings';
import type { FooterPreview } from '../../src/frame-ui/previewCapture';

const instant: DesignFrameSettings = { frame: 'instant', frameWidth: 6, caption: '' };
const signature: DesignFrameSettings = { ...instant, frame: 'split-signature' };
const solver: DesignFrameSettings = { ...instant, frameDesign: { layoutRevision: 1 } };

test('moving a capture block retains the independent positions used when it is switched off', () => {
  for (const edit of [instant, signature, solver]) {
    const point = { x: .2, y: .8 };
    const original = withFooterPositions(edit, { camera: point, logo: point });
    const enabled = { ...edit, frameDesign: { ...original, captureBlock: true as const } };
    const moved = withFooterPositions(enabled, { captureBlock: { x: 1, y: 0 } });
    assert.deepEqual(moved, { ...enabled.frameDesign, captureBlockPositions: { [edit.frame]: { x: 1, y: 0 } } });
    assert.deepEqual(withFooterPositions({ ...edit, frameDesign: original }, { captureBlock: point }), original);
    assert.equal(resetFooterPlacement({ ...edit, frameDesign: moved })?.captureBlockPositions, undefined);
  }
});

for (const [field, edit] of [
  ['decorationPositions', instant], ['footerLayout', signature], ['regionPositions', solver],
] as const) {
  test(`equal drag, keyboard and numeric targets write the same ${field}`, () => {
    const bounds = { x: 0, y: 0, width: 1, height: 1 };
    const box = { x: .125, y: .21875, width: .5, height: .125 };
    const slot = { ...bounds, width: .625 };
    const preview: FooterPreview = { bounds, ...(field === 'regionPositions' && { region: { bounds } }), elements: [
      { id: 'camera', block: 'camera', text: 'M6', box, slot: field === 'regionPositions' ? slot : undefined },
    ] };
    const group = footerSelectionGroup(preview, 'camera', [])!;
    const delta = { x: .125, y: 0 };
    const oldEdit = structuredClone(edit);
    const fromDrag = withFooterPositions(edit, group.move(delta, { x: .015625, y: .015625 }).positions);
    const fromKeys = withFooterPositions(edit, group.move(delta).positions);
    const fromNumber = withFooterPositions(edit, group.place('x', .5).positions);
    assert.deepEqual(fromDrag, fromNumber);
    assert.deepEqual(fromKeys, fromNumber);
    const point = field === 'footerLayout' ? fromNumber.footerLayout?.positions?.camera
      : field === 'regionPositions' ? fromNumber.regionPositions?.instant?.camera : fromNumber.decorationPositions?.camera;
    assert.deepEqual(point, { x: .5, y: .25 });
    assert.deepEqual(edit, oldEdit);
  });
}

test('moving and resetting respect the original signature layout and parked frame settings', () => {
  const point = { x: .25, y: .75 };
  const design: FrameDesign = {
    author: 'A', moveGroups: { instant: ['author'], 'split-signature': ['camera', 'film'] },
    decorationPositions: { author: point }, footerLayout: { cameraFilmLinked: true, positions: { camera: point } },
  };
  const original = structuredClone(design);
  const moved = withFooterPositions({ ...signature, frameDesign: design }, { film: point });
  assert.deepEqual(moved.footerLayout, { cameraFilmLinked: true, positions: { camera: point, film: point } });
  assert.equal(withFooterPositions(signature, { film: point }).footerLayout?.base, 'template');
  const unlinked = setFrameMoveGroup(moved, signature.frame, []);
  assert.deepEqual(unlinked.footerLayout, moved.footerLayout);
  assert.deepEqual(unlinked.moveGroups?.['split-signature'], []);
  assert.deepEqual(resetFooterPlacement({ ...signature, frameDesign: unlinked }), {
    author: 'A', moveGroups: { instant: ['author'] }, decorationPositions: { author: point },
  });

  const manual: FrameDesign = { ...design, layoutRevision: 1,
    slotPositions: { camera: point }, slotStyles: { camera: { size: 90 } } };
  const slots = withFooterPositions({ ...signature, frameDesign: manual }, { logo: point, filmName: point, camera: point });
  assert.deepEqual(slots.slotPositions, manual.slotPositions);
  assert.deepEqual(slots.regionPositions, { 'split-signature': { camera: point, filmName: point, logo: point } });
  assert.deepEqual(resetFooterPlacement({ ...signature, frameDesign: slots }), {
    author: 'A', layoutRevision: 1, decorationPositions: { author: point }, moveGroups: { instant: ['author'] },
    slotStyles: { camera: { size: 90 } },
    footerLayout: { positions: { camera: point } },
  });
  assert.deepEqual(design, original);
  const styled = { styles: { camera: { size: 105 } }, base: 'template' as const };
  assert.deepEqual(resetFooterPlacement({ ...signature, frameDesign: { footerLayout: { ...styled, positions: { camera: point } } } }),
    { footerLayout: styled });
});

test('magazine without a layout revision writes and clears only its own region positions and group', () => {
  const point = { x: .25, y: .75 }, next = { x: 1, y: 0 };
  const frameDesign: FrameDesign = {
    slotPositions: { camera: { ...point, keepRowSize: true } },
    regionPositions: { white: { logo: point }, magazine: { author: point } },
    moveGroups: { white: ['camera'], magazine: ['caption', 'author'] },
    footerHeights: { white: 10 },
  };
  const edit: DesignFrameSettings = { ...instant, frame: 'magazine', frameDesign };
  const moved = withFooterPositions(edit, { caption: next, capture: next });
  assert.deepEqual(moved.regionPositions, { white: { logo: point }, magazine: { author: point, caption: next } });
  assert.notEqual(moved.regionPositions?.magazine?.caption, next);
  assert.deepEqual(resetFooterPlacement({ ...edit, frameDesign: moved }), {
    ...frameDesign, regionPositions: { white: { logo: point } }, moveGroups: { white: ['camera'] },
  });
  assert.deepEqual(frameDesign.regionPositions?.magazine, { author: point });
});

test('one arrangement saves both roles through each existing placement format and undoes them together', () => {
  const bounds = { x: 0, y: 0, width: 1, height: 1 };
  const caption = { x: .125, y: .25, width: .25, height: .125 };
  const author = { x: .5, y: .625, width: .25, height: .125 };
  const group = ['caption', 'author'] as const;
  for (const [field, source] of [['decorationPositions', instant], ['footerLayout', signature], ['regionPositions', solver]] as const) {
    const edit: DesignFrameSettings = { ...source,
      frameDesign: { ...source.frameDesign, moveGroups: { [source.frame]: [...group] } } };
    const preview: FooterPreview = { bounds, photoBounds: { ...bounds, x: .25, width: .75 },
      ...(field === 'regionPositions' && { region: { bounds } }), elements: group.map(id => ({ id, block: id, text: id,
        box: id === 'caption' ? caption : author, ...(field === 'regionPositions' && { slot: bounds }) })),
    };
    const positions = footerArrangement(preview, 'caption', group)!.align('photo', 'x', 0)!;
    const next = { ...edit, frameDesign: withFooterPositions(edit, positions) };
    const stored = field === 'decorationPositions' ? next.frameDesign.decorationPositions
      : field === 'footerLayout' ? next.frameDesign.footerLayout?.positions : next.frameDesign.regionPositions?.instant;
    assert.deepEqual(stored, { caption: { x: .25 / .75, y: .25 / .875 }, author: { x: .625 / .75, y: .625 / .875 } });
    assert.deepEqual(next.frameDesign.moveGroups, edit.frameDesign!.moveGroups);
    assert.equal(edit.frameDesign?.[field], undefined);
    const history = recordEdit(emptyHistory<DesignFrameSettings>(), edit, next);
    assert.equal(history.past.length, 1);
    const undone = travelHistory(history, next, 'undo');
    assert.deepEqual(undone.value, edit);
    assert.deepEqual(travelHistory(undone.history, undone.value, 'redo').value, next);
  }
});
