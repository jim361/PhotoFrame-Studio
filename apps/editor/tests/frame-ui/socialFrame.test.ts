import './mockLogos.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { frameContent } from '../../src/frame-ui/content.ts';
import { withFooterPositions } from '../../src/frame-ui/footerPlacement.ts';
import { footerSelectionGroup } from '../../src/frame-ui/footerSnap.ts';
import type { FooterRect } from '../../src/frame-ui/footerSnap';
import { designedGeometry } from '../../src/frame-ui/geometry.ts';
import { composeDesignedDecorations, composeDesignedFrame, planDesignedFrame } from '../../src/frame-ui/renderer.ts';
import { framePhotoEffects, resolvePhotoEffects } from '../../src/frame-ui/photoEffects.ts';
import { informationFields, socialFrames } from '../../src/frame-ui/settings.ts';
import type { SocialFrame } from '../../src/frame-ui/settings';
import { paintSocialFrame } from '../../src/frame-ui/socialFrame.ts';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture';
import { renderFrame16 } from '../../src/frame16Export.ts';
import { decodeFrame16PhotoPng } from '../../src/frame16Png.ts';
import { Canvas, installCanvas } from '../fixtures/frame16Canvas.mjs';

const base = { frameWidth: 6, caption: 'TOKYO', filmName: 'Kodak Vision3 500T',
  frameDesign: { author: 'y_stone02', metadataOverrides: { camera: 'Nikon F5' } } };

test('F and J keep the whole photo and use only the inner sheet when a matte is added', () => {
  for (const frame of socialFrames) for (const [width, height] of [[2075, 3130], [1600, 900], [1000, 1000]]) {
    const edit = { ...base, frame, frameDesign: { ...base.frameDesign, fit: 'cover' as const, positionX: 1, positionY: 0 } };
    const natural = designedGeometry(width, height, edit, Infinity);
    assert.deepEqual(natural.drawRect, natural.photoWindow);
    assert.deepEqual([natural.imageWidth, natural.imageHeight], [width, height]);
    const plan = designedGeometry(width, height, { ...edit, frameOutput: { mode: 'ratio', width: 4, height: 5, color: '#000000' } }, 1280);
    const { sheet, drawRect: draw, footer } = plan;
    assert.ok(sheet && sheet.width <= plan.width && sheet.height <= plan.height);
    assert.deepEqual([plan.width, plan.height], [1024, 1280]);
    assert.deepEqual(draw, plan.photoWindow);
    assert.ok(draw.x > sheet.x);
    if (frame === 'vertical-band') {
      assert.equal(draw.height, sheet.height);
      assert.equal(footer.height, 0);
    } else {
      assert.ok(draw.y > sheet.y && footer.height > 0);
      assert.equal(footer.y + footer.height, sheet.y + sheet.height);
      assert.ok(Math.abs(2 * (draw.x - sheet.x) + draw.width - sheet.width) <= 1);
    }
  }
});

test('F and J capture the visible text, honor optional branding and report fitting instead of cutting long names', async () => {
  installCanvas();
  for (const frame of socialFrames) {
    const photo = new Canvas(); photo.width = 360; photo.height = 540;
    const edit = { ...base, frame, captionSize: 400, frameDesign: { ...base.frameDesign,
      ...(frame === 'vertical-band' && { logo: 'nikon' as const, logoSizePercent: 400 }), author: 'Long Photographer Name' } };
    const capture: FramePreviewCapture = { lines: [] };
    const result = await composeDesignedFrame(photo as unknown as HTMLCanvasElement, edit, undefined, Infinity, undefined, undefined, false, capture);
    assert.ok(result.warnings.some(w => w.includes('줄였습니다')));
    const text = capture.lines.map(line => line.text).join(' ');
    for (const value of [edit.caption, edit.filmName, edit.frameDesign.author, 'Nikon F5']) assert.ok(text.includes(value), value);
    assert.equal(capture.logo, frame === 'vertical-band' ? 'Nikon' : undefined);
    assert.equal(capture.footerLayout?.elements.find(({ id }) => id === 'logo')?.text, capture.logo);
    const ctx = result.canvas.getContext('2d') as any;
    assert.equal(ctx.ops.some((op: any) => op.kind === 'rotate' && op.angle === Math.PI / 2), frame === 'vertical-band');
  }
});

function placementEdit(frame: SocialFrame) {
  return { ...base, frame, frameDesign: { ...base.frameDesign, logo: 'sony' as const, fields: [...informationFields],
    metadataOverrides: { ...base.frameDesign.metadataOverrides, lens: 'Nikkor 50mm', iso: 400, date: '2026-12-14' } } };
}

function assertBox(actual: FooterRect, expected: FooterRect) {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    assert.ok(Math.abs(actual[key] - expected[key]) < 1e-8, `${key}: ${actual[key]} != ${expected[key]}`);
  }
}

function assertInside(box: FooterRect, slot: FooterRect) {
  assert.ok(box.x >= slot.x - 1e-8 && box.y >= slot.y - 1e-8);
  assert.ok(box.x + box.width <= slot.x + slot.width + 1e-8 && box.y + box.height <= slot.y + slot.height + 1e-8);
}

test('F and J capture individual visible fields and use the same slot positions for drag, nudges and coordinates', async () => {
  installCanvas();
  const photo = new Canvas(); photo.width = 360; photo.height = 540;
  photo.data.fill(93);
  for (const frame of socialFrames) {
    const edit = { ...placementEdit(frame), frameOutput: { mode: 'ratio' as const, width: 4, height: 5 } };
    const plan = await planDesignedFrame(photo.width, photo.height, edit, undefined, Infinity);
    const geometry = plan.geometry;
    const source = photo as unknown as HTMLCanvasElement;
    const capture: FramePreviewCapture = { lines: [] };
    const original = await composeDesignedFrame(source, edit, undefined, Infinity, plan, undefined, false, capture);
    const preview = capture.footerLayout!;
    const { sheet, footer, drawRect, width, height } = geometry;
    const vertical = frame === 'vertical-band';
    const head = sheet!.height * .35;
    const band = { ...sheet!, width: drawRect.x - sheet!.x };
    const normalized = ({ x, y, width: w, height: h }: FooterRect) =>
      ({ x: x / width, y: y / height, width: w / width, height: h / height });
    assert.equal(preview.region, undefined);
    assertBox(preview.bounds, normalized(vertical ? band : footer));
    assert.deepEqual(preview.elements.map(({ id }) => id).sort(),
      ['author', 'camera', 'caption', 'dateTime', 'film', 'lens', 'logo', 'settings']);
    for (const { id, box, slot } of preview.elements) {
      assert.ok(slot && box.width > 0 && box.height > 0);
      assertBox(slot, normalized(vertical ? id === 'caption' ? { ...band, height: head }
        : { ...band, y: band.y + head, height: band.height - head } : footer));
      assertInside(box, slot);
    }
    assert.ok(capture.lines.some(({ text }) => text === (vertical
      ? 'Kodak Vision3 500T   ·   Nikkor 50mm' : 'Nikon F5 · Nikkor 50mm · Kodak Vision3 500T')));
    const textDraws = (canvas: HTMLCanvasElement) =>
      (canvas.getContext('2d') as any).ops.filter((op: any) => op.kind === 'fillText');
    const untouched = await composeDesignedFrame(source, edit, undefined, Infinity, plan);
    assert.deepEqual(textDraws(untouched.canvas), textDraws(original.canvas));

    const film = footerSelectionGroup(preview, 'film', [])!.move({ x: -.035, y: .06 });
    const settings = footerSelectionGroup(preview, 'settings', [])!.move({ x: .009, y: 0 });
    const caption = footerSelectionGroup(preview, 'caption', [])!.place('y', 1);
    for (const change of [film, settings, caption]) assert.ok(change.moved);
    assert.deepEqual(Object.keys(film.positions), ['filmName']);
    const movedEdit = { ...edit, frameDesign: withFooterPositions(edit, { ...film.positions, ...settings.positions, ...caption.positions }) };
    const movedCapture: FramePreviewCapture = { lines: [] };
    const moved = await composeDesignedFrame(source, movedEdit, undefined, Infinity, plan, undefined, false, movedCapture);
    for (const [id, change] of [['film', film], ['settings', settings], ['caption', caption]] as const) {
      const movedBox = movedCapture.footerLayout!.elements.find(element => element.id === id)!.box;
      assertBox(movedBox, change.box);
    }
    for (const id of ['camera', 'author', 'lens', 'dateTime', 'logo'] as const) {
      const box = (layout: typeof preview) => layout.elements.find(element => element.id === id)!.box;
      assertBox(box(movedCapture.footerLayout!), box(preview));
    }
    const movedText = textDraws(moved.canvas).map((op: any) => op.args[0]);
    assert.ok(movedText.includes('Kodak Vision3 500T') && movedText.includes('ISO400'));
    assert.ok(movedText.includes(vertical ? 'Nikkor 50mm' : 'Nikon F5 · Nikkor 50mm'));
    assert.ok(movedText.every((text: string) => !/^\s*·|·\s*$/.test(text)));
    assert.deepEqual(movedCapture.lines.map(({ text }) => text).filter(text => !vertical || text !== edit.caption),
      movedText.slice(vertical ? Array.from(edit.caption).length : 0));
    const layer = await composeDesignedDecorations(photo.width, photo.height, movedEdit, undefined, Infinity, plan);
    assert.deepEqual(textDraws(layer.canvas), textDraws(moved.canvas));
    const image = (moved.canvas.getContext('2d') as any).getImageData(drawRect.x, drawRect.y, drawRect.width, drawRect.height);
    assert.deepEqual(image.data, photo.data);
  }
});

test('F and J move the measured logo footprint to the selected edge and leave the text unchanged', () => {
  for (const frame of socialFrames) {
    const edit = placementEdit(frame);
    const geometry = designedGeometry(360, 540, edit, Infinity);
    const other = frame === 'vertical-band' ? 'blurred-print' : 'vertical-band';
    const attempts = [
      { [other]: { logo: { x: 1, y: 0 } } },
      { [frame]: { logo: { x: 1, y: 0 } } },
    ];
    const previews = attempts.map(socialPositions => {
      const capture: FramePreviewCapture = { lines: [] };
      let painted: FooterRect | undefined;
      const measure = (box: FooterRect) => ({ x: box.x + box.width * .1, y: box.y + box.height * .34,
        width: box.width * .8, height: box.height * .32 });
      const paint = Object.assign((box: FooterRect) => { painted = measure(box); capture.logo = 'Nikon'; }, { measure });
      const ctx = new Canvas().getContext() as unknown as CanvasRenderingContext2D;
      paintSocialFrame(ctx, geometry, { ...edit, frameDesign: { ...edit.frameDesign, socialPositions } }, frameContent(edit), 'sans-serif', paint, capture);
      assert.ok(painted);
      const box = painted;
      const logo = capture.footerLayout!.elements.find(({ id }) => id === 'logo')!;
      assert.equal(logo.text, 'Nikon');
      assertBox(logo.box, { x: box.x / geometry.width, y: box.y / geometry.height,
        width: box.width / geometry.width, height: box.height / geometry.height });
      return capture.footerLayout!;
    });
    const [original, moved] = previews.map(preview => footerSelectionGroup(preview, 'logo', [])!);
    assert.notDeepEqual(original.position, moved.position);
    assert.ok(Math.abs(moved.position.x - 1) < 1e-8 && moved.position.y < 1e-8);
    const text = (preview: typeof previews[number]) => preview.elements.filter(({ id }) => id !== 'logo');
    assert.deepEqual(text(previews[0]), text(previews[1]));
  }
});

test('a palette is recomputed per photo and is never baked into photo-only exports', () => {
  const rect = { x: 0, y: 0, width: 100, height: 120 };
  const settings = { ...base, frameDesign: { palette: 'chips' as const } };
  const layout = { ...rect, height: 140, imageWidth: 100, imageHeight: 120 };
  assert.equal(framePhotoEffects({ ...settings, frame: 'none' }, layout), undefined);
  assert.equal(framePhotoEffects({ ...base, frame: 'white' }, layout), undefined);
  const effects = framePhotoEffects({ ...settings, frame: 'white' }, layout)!;
  function colors(value: number) {
    return resolvePhotoEffects(effects, { ...rect, samples: new Uint16Array(36000).fill(value) }, rect, rect).swatches;
  }
  assert.notDeepEqual(colors(0), colors(65535));
  assert.deepEqual(effects.paletteArea, { x: 0, y: 120, width: 100, height: 20 });
});

test('real PNG16 uses the corrected photo for swatches and blur while keeping other photo samples exact', async () => {
  installCanvas();
  const photo = { width: 121, height: 182, colorSpace: 'srgb' as const,
    samples: Uint16Array.from({ length: 121 * 182 * 3 }, (_, i) => 41 + (i * 29) % 40000) };
  for (const frame of socialFrames) {
    const defaults = placementEdit(frame);
    const edit = { ...defaults, frameDesign: { ...defaults.frameDesign,
      palette: frame === 'vertical-band' ? 'chips' as const : 'strip' as const, palettePositions: { [frame]: { x: 1, y: 0 } },
      socialPositions: { [frame]: {
        caption: { x: 1, y: 1 }, logo: { x: 1, y: 0 }, filmName: { x: 1, y: 0 }, settings: { x: 1, y: 0 },
      } } } };
    const result = await renderFrame16(photo, edit, undefined, { format: 'frame-png16' });
    const decoded = await decodeFrame16PhotoPng(new Uint8Array(await result.blob.arrayBuffer()));
    const { drawRect: draw, photoWindow } = result.layout;
    const geometry = designedGeometry(photo.width, photo.height, edit, Infinity);
    const pixel = (x: number, y: number) => Array.from(decoded.samples.subarray((y * decoded.width + x) * 3, (y * decoded.width + x) * 3 + 3));
    const effects = framePhotoEffects(edit, geometry)!;
    const { swatches } = resolvePhotoEffects(effects, photo, draw, photoWindow);
    assert.equal(swatches?.length, 5);
    const area = effects.paletteArea!;
    assert.equal(swatches![0].y, area.y);
    assert.equal(swatches![4].x + swatches![4].width, area.x + area.width);
    if (frame === 'vertical-band') assert.equal(area.x + area.width, draw.x);
    else assert.equal(area.y, draw.y + draw.height);
    for (const { x, y, rgb } of swatches!) assert.deepEqual(pixel(x, y), rgb.map(c => c * 257));
    for (let y = 0; y < draw.height; y++) {
      const p = ((draw.y + y) * decoded.width + draw.x) * 3;
      const expected = photo.samples.slice(y * photo.width * 3, (y + 1) * photo.width * 3);
      assert.deepEqual(decoded.samples.subarray(p, p + draw.width * 3), expected);
    }
    if (frame === 'blurred-print') {
      assert.notDeepEqual(pixel(0, 0), pixel(0, decoded.height - 1));
      for (const [x, y] of [[draw.x - 1, draw.y], [draw.x, draw.y - 1], [draw.x + draw.width, draw.y], [draw.x, draw.y + draw.height]])
        assert.ok(pixel(x, y).every(v => v >= 65535 * .68));
    }
  }
});
