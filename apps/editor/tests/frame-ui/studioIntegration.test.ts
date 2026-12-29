import assert from 'node:assert/strict';
import test from 'node:test';
import { frameSelectionPatch } from '../../src/frame-ui/captureValues.ts';
import { designedGeometry } from '../../src/frame-ui/geometry.ts';
import { inheritedFrameTextColor, isDarkFramePaper, validFrameDesign } from '../../src/frame-ui/settings.ts';
import type { DesignFrameSettings } from '../../src/frame-ui/settings';
import { resetStudio, studioOptions, studioPatch, validStudioOptions } from '../../src/frame-ui/studio.ts';

const original: DesignFrameSettings = { frame: 'vertical-band', frameWidth: 6, caption: 'TOKYO',
  filmName: 'Kodak Vision3 500T', frameDesign: { author: 'y_stone02', metadataOverrides: { camera: 'Nikon F5' } } };

test('a right band and asymmetric blur margins preserve the full image at export size', () => {
  for (const [w, h] of [[1000, 1500], [1500, 1000], [1000, 1000]]) {
    const right = { ...original, ...studioPatch(original, { bandWidth: 22, bandSide: 'right' }) };
    const band = designedGeometry(w, h, right, Infinity);
    assert.deepEqual(band.drawRect, { x: 0, y: 0, width: w, height: h });
    assert.deepEqual([band.width, band.height], [w + 220, h]);
    const blur = { ...right, ...frameSelectionPatch(right, 'blurred-print') };
    const custom = { ...blur, ...studioPatch(blur, { marginLeft: 12, marginRight: 24, marginTop: 6, marginBottom: 18 }) };
    const print = designedGeometry(w, h, custom, Infinity);
    assert.deepEqual(print.drawRect, { x: 120, y: 60, width: w, height: h });
    assert.deepEqual([print.width, print.height], [w + 360, h + 240]);
    assert.equal(validFrameDesign(custom.frameDesign), true);
    assert.deepEqual(studioOptions({ ...custom, ...frameSelectionPatch(custom, 'vertical-band') }), studioOptions(right));
    assert.deepEqual(resetStudio(custom)?.studio, right.frameDesign?.studio);
    assert.equal(custom.frameDesign?.metadataOverrides?.camera, 'Nikon F5');
  }
});

test('only the current frame is reset and clearing one setting keeps all remaining edits', () => {
  const before = structuredClone(original);
  const changed = { ...original, ...studioPatch(original, { paletteSize: 358.5, accentColor: '#991133' }) };
  const cleared = { ...changed, ...studioPatch(changed, { paletteSize: undefined }) };
  assert.deepEqual(studioOptions(cleared), { accentColor: '#991133' });
  assert.deepEqual(resetStudio(cleared), before.frameDesign);
  assert.deepEqual(original, before);
  assert.deepEqual(studioPatch({ ...changed, frame: 'none' }, { paletteSize: 15 }), { frameDesign: changed.frameDesign });
});

test('stored palette options reject impossible ranges and unknown fields', () => {
  for (const value of [{ paletteSize: 9.9 }, { paletteSize: 401 }, { paletteSize: NaN }, { paletteGap: Infinity },
    { paletteCount: 2 }, { paletteCount: 4.5 }, { paletteCount: 8 }, { paletteShape: 'invalid' }, { invented: 4 },
    { subtitle: 'a\nb' }, { subtitle: 'a'.repeat(121) }, { paperColor: '#zzz' }]) {
    assert.equal(validStudioOptions(value), false);
  }
  assert.ok(validStudioOptions({ paletteCount: 3, paletteGap: 0, paletteShape: 'circle', paletteSize: 10 }));
  assert.ok(validStudioOptions({ paletteCount: 7, paletteGap: 100, paletteDirection: 'vertical', paletteSize: 400 }));
});

test('logo contrast follows the custom paper independently of a manual text color', () => {
  for (const frame of ['vertical-band', 'white', 'instant', 'gallery', 'exif-bar', 'split-signature'] as const) {
    const source = { ...original, frame };
    const dark = { ...source, ...studioPatch(source, { paperColor: '#112233' }) };
    assert.equal(inheritedFrameTextColor(dark), '#ffffff');
    const manual = { ...dark, frameDesign: { ...dark.frameDesign, textColor: '#afbccd' } };
    assert.equal(isDarkFramePaper(manual), true);
    assert.equal(inheritedFrameTextColor(manual), '#afbccd');
    assert.equal(isDarkFramePaper({ ...manual, ...studioPatch(manual, { paperColor: '#eeeee8' }) }), false);
  }
});
