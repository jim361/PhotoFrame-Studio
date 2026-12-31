import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFrameOutput, validFrameOutput, frameOutputPixels, checkFrameOutputExport, inspectPrintOutput } from '../src/frame-ui/output.ts';
import { designedGeometry } from '../src/frame-ui/geometry.ts';
import { designedFrames } from '../src/frame-ui/settings.ts';
import { frameGeometry, initialEdit } from '../src/editor.ts';
import { transformedSize } from '../src/geometry.ts';
import { frame16Layout } from '../src/frame16.ts';
import { renderFrame16 } from '../src/frame16Export.ts';
import { decodeFrame16PhotoPng } from '../src/frame16Png.ts';
import { installCanvas } from './fixtures/frame16Canvas.mjs';

const print = { mode: 'print', widthMm: 12.8, heightMm: 9.6, dpi: 254 } as const;
test('mm and DPI round each side once; dimensions are not DPI metadata', () => {
  assert.deepEqual(frameOutputPixels(print), { width: 128, height: 96 });
  assert.deepEqual(frameOutputPixels({ mode: 'print', widthMm: 101.6, heightMm: 152.4, dpi: 300 }), { width: 1200, height: 1800 });
  assert.deepEqual(frameOutputPixels({ mode: 'print', widthMm: 10, heightMm: 15, dpi: 300 }), { width: 118, height: 177 });
  assert.deepEqual(frameOutputPixels({ mode: 'print', widthMm: .15, heightMm: .25, dpi: 254 }), { width: 2, height: 3 });
});

test('인쇄 규격은 반올림한 픽셀로 내보내기와 같은 한도를 검사하고 가능한 최대 정수 DPI를 안내한다', () => {
  const sheet = { mode: 'print', widthMm: 1600, heightMm: 800, dpi: 254 } as const;
  for (const output of [sheet, { ...sheet, heightMm: 800.04 },
    { ...sheet, widthMm: 1638.4, heightMm: 1 }, { ...sheet, widthMm: .1, heightMm: 10, dpi: 2400 }]) {
    assert.deepEqual(inspectPrintOutput(output), { pixels: frameOutputPixels(output) });
    assert.doesNotThrow(() => checkFrameOutputExport(output));
  }
  for (const output of [
    { ...sheet, heightMm: 800.1 }, { ...sheet, widthMm: 800.1, heightMm: 1600 },
    { ...sheet, widthMm: 1638.5, heightMm: 1 }, { ...sheet, widthMm: .1, heightMm: 2000 },
    { ...sheet, widthMm: 2000, heightMm: 2000 }, { ...sheet, widthMm: 31.15, heightMm: 12, dpi: 2401 },
    { ...sheet, dpi: 254.5 }, { ...sheet, widthMm: .1, dpi: 1 },
  ]) {
    const { warning, suggestedDpi } = inspectPrintOutput(output);
    assert.ok(warning && suggestedDpi);
    assert.throws(() => checkFrameOutputExport(output));
    assert.doesNotThrow(() => checkFrameOutputExport({ ...output, dpi: suggestedDpi }));
    assert.throws(() => checkFrameOutputExport({ ...output, dpi: suggestedDpi + 1 }));
  }
  const over = { ...sheet, heightMm: 800.1 };
  assert.ok(validFrameOutput(over, false), '기존 작업의 규격은 계속 읽을 수 있다');
  const result = inspectPrintOutput(over);
  assert.deepEqual(result.pixels, { width: 16000, height: 8001 });
  assert.equal(result.suggestedDpi, 253);
  assert.match(result.warning!, /128,016,000화소.*세로를 800 mm/);
  assert.doesNotMatch(result.warning!, /긴 변/);
  const edge = inspectPrintOutput({ ...sheet, widthMm: 1638.5, heightMm: 1 });
  assert.match(edge.warning!, /긴 변 16,385px.*가로를 1638.4 mm/);
  assert.doesNotMatch(edge.warning!, /총 .*화소/);
  const both = inspectPrintOutput({ ...sheet, widthMm: 2000, heightMm: 2000 });
  assert.match(both.warning!, /긴 변.*총 .*화소/);
  assert.doesNotMatch(both.warning!, /유지하려면/);
  for (const widthMm of [0, NaN, Infinity, 2000.1]) {
    const invalid = inspectPrintOutput({ ...sheet, widthMm });
    assert.ok(invalid.warning);
    assert.equal(invalid.suggestedDpi, undefined);
  }
});

test('strict settings reject invalid numbers, unknown fields and getters without invoking them', () => {
  for (const value of [null, [], { ...print, dpi: NaN }, { ...print, dpi: 1.1 }, { ...print, widthMm: 0 },
    { ...print, dpi: 1, widthMm: .1 }, { ...print, allowUpscale: true }, { ...print, mode: 'pixels' },
    { mode: 'ratio', width: 0, height: 1 }, { mode: 'ratio', width: Infinity, height: 1 },
    Object.create(print), { ...print, [Symbol('hidden')]: 1 }]) assert.equal(validFrameOutput(value), false);
  let calls = 0;
  assert.equal(validFrameOutput({ ...print, get dpi() { calls++; return 254; } }), false);
  assert.equal(calls, 0);
  assert.ok(validFrameOutput(print)); assert.ok(validFrameOutput({ mode: 'ratio', width: 2, height: 3 }));
});

test('only runtime validation accepts matte, and its inner output must be a stored setting', () => {
  const matte = { mode: 'matte', width: 9, height: 16, inner: print };
  assert.ok(validateFrameOutput(matte));
  assert.ok(validateFrameOutput(print, false));
  assert.equal(validateFrameOutput(matte, false), false);
  assert.ok(validateFrameOutput({ ...matte, inner: undefined }));
  for (const invalid of [{ ...matte, width: .5 }, { ...matte, height: 0 }, { ...matte, inner: matte },
    { ...matte, inner: null }, { ...matte, unexpected: true }, { ...matte, get inner() { assert.fail('inner getter'); } }]) {
    assert.equal(validateFrameOutput(invalid), false);
  }
});

test('photo anchoring is an optional own data field on stored rules and matte', () => {
  const ratio = { mode: 'ratio', width: 4, height: 5 };
  const matte = { mode: 'matte', width: 9, height: 16 };
  for (const [output, allowMatte] of [[ratio, false], [print, false], [matte, true]] as const) {
    assert.equal(validFrameOutput({ ...output, coverAnchor: 'photo' }, allowMatte), true);
    for (const coverAnchor of ['canvas', 'Photo', true, undefined]) {
      assert.equal(validFrameOutput({ ...output, coverAnchor }, allowMatte), false);
    }
    assert.equal(validFrameOutput(Object.defineProperty({ ...output }, 'coverAnchor', { value: 'photo' }), allowMatte), false);
    assert.equal(validFrameOutput({ ...output, get coverAnchor() { assert.fail('anchor getter'); } }, allowMatte), false);
  }
  assert.equal(validFrameOutput({ ...matte, inner: { ...ratio, coverAnchor: 'photo' } }), true);
  assert.equal(validFrameOutput({ ...matte, coverAnchor: 'photo' }, false), false);
});

test('matte can extend an existing pair of output colors or wrap an unstyled inner rule', () => {
  const matte = { mode: 'matte', width: 9, height: 16, color: '#aabbcc', borderColor: '#112233' };
  for (const inner of [{ mode: 'ratio', width: 4, height: 5 }, print]) {
    assert.equal(validFrameOutput({ ...matte, inner }), true);
    assert.equal(validFrameOutput({ ...matte, inner: { ...inner, coverAnchor: 'photo', color: '#AABBCC', borderColor: '#112233' } }), true);
    assert.equal(validFrameOutput({ ...matte, inner: { ...inner, color: '#ffffff', borderColor: matte.borderColor } }), false);
    assert.equal(validFrameOutput({ ...matte, inner: { ...inner, color: matte.color, borderColor: '#ffffff' } }), false);
    assert.equal(validFrameOutput({ ...matte, inner: { ...inner, color: matte.color } }), false);
  }
});

test('matte, ratio and print accept only explicit hex colors while preserving unstyled geometry', () => {
  const frames = [{ mode: 'matte', width: 1, height: 1 }, { mode: 'ratio', width: 1, height: 1 }, print] as const;
  for (const output of frames) {
    assert.equal(validFrameOutput({ ...output, color: '#Aa99bb', borderColor: '#000000' }), true);
    for (const color of [undefined, null, '#abc', 'red', '#01020304', '#ab43xx'])
      assert.equal(validFrameOutput({ ...output, color }), false);
    assert.equal(validFrameOutput({ ...output, get color() { assert.fail('color getter'); } }), false);
    assert.equal(validFrameOutput({ ...output, borderColor: 'transparent' }), false);
    const edit = { ...initialEdit, frame: 'white' as const, frameWidth: 0 };
    const old = frameGeometry(96, 64, { ...edit, frameOutput: output }, Infinity);
    const styled = frameGeometry(96, 64, { ...edit, frameOutput: { ...output, color: '#123456', borderColor: '#ffc000' } }, Infinity);
    assert.deepEqual([styled.width, styled.height, styled.imageWidth, styled.imageHeight], [old.width, old.height, old.imageWidth, old.imageHeight]);
    assert.deepEqual([styled.card?.rect.width, styled.card?.rect.height], [96, 64]);
    assert.equal(styled.card?.color, '#123456');
    assert.equal(styled.card?.borderColor, '#ffc000');
    assert.equal(old.card?.borderColor, undefined);
    assert.equal(old.card?.color, undefined);
  }
  const inner = { ...print, color: '#ffffff' };
  assert.equal(validFrameOutput({ ...frames[0], inner }), false);
  assert.equal(validFrameOutput({ ...frames[0], color: inner.color, inner }), true);
});

test('styled quick ratios use integer multiples without enlarging the inner frame; unstyled ratios keep legacy rounding', () => {
  const width = 111, height = 67;
  const edit = { ...initialEdit, frame: 'none' as const };
  for (const [w, h] of [[1, 1], [4, 5], [9, 16]]) {
    const ratio = { mode: 'ratio', width: w, height: h } as const;
    const frameOutput = { ...ratio, color: '#e8e8e8', borderColor: '#000000' };
    assert.equal(validateFrameOutput(frameOutput, false), true);
    const full = frameGeometry(width, height, { ...edit, frameOutput }, Infinity);
    assert.equal(full.width * h, full.height * w);
    assert.deepEqual([full.imageWidth, full.imageHeight], [width, height]);
    assert.deepEqual([full.card?.rect.width, full.card?.rect.height], [width, height]);
    const capped = frameGeometry(width, height, { ...edit, frameOutput }, 99);
    assert.equal(capped.width * h, capped.height * w);
    assert.ok(capped.width <= 99 && capped.height <= 99);
    assert.ok(capped.imageWidth <= width && capped.imageHeight <= height);
    const legacy = frameGeometry(width, height, { ...edit, frameOutput: ratio }, Infinity);
    assert.equal(legacy.width, width);
    assert.equal(legacy.height, Math.ceil(width * h / w));
    assert.equal(legacy.card, undefined);
  }
});

test('matte keeps exact integer aspect, centers the card and respects the long edge without upscaling', () => {
  for (const frame of ['none', 'white', 'instant', ...designedFrames] as const) {
    const edit = { ...initialEdit, frame };
    const card = frameGeometry(120, 78, edit, Infinity);
    for (const [width, height] of [[1, 1], [3, 4], [4, 5], [9, 16]]) {
      const frameOutput = { mode: 'matte', width, height } as const;
      const natural = frameGeometry(120, 78, { ...edit, frameOutput }, Infinity);
      assert.deepEqual([natural.card?.rect.width, natural.card?.rect.height], [card.width, card.height]);
      assert.equal(natural.scale, card.scale);
      const capped = frameGeometry(120, 78, { ...edit, frameOutput }, 79.5);
      const units = Math.floor(79.5 / height);
      assert.deepEqual([capped.width, capped.height], [width * units, height * units]);
      const rect = capped.card!.rect;
      assert.equal(rect.x, (capped.width - rect.width) / 2);
      assert.equal(rect.y, (capped.height - rect.height) / 2);
      assert.ok(Math.abs(rect.width / rect.height - card.width / card.height) < 1e-9);
      assert.ok(capped.imageWidth <= 120 && capped.imageHeight <= 78);
    }
  }
  const frameOutput = { mode: 'matte', width: 18, height: 32 } as const;
  assert.throws(() => frameGeometry(120, 78, { ...initialEdit, frameOutput }, 15), /최소 16px/);
  assert.deepEqual(frameGeometry(120, 78, { ...initialEdit, frameOutput }, 16).card?.radius, 0);
});

test('matte carries the prior design crop, footer and decoration width through one outer fit', () => {
  const edit = { ...initialEdit, frame: 'instax-wide' as const, frameDesign: { fit: 'cover' as const, positionX: 1 } };
  for (const inner of [print, { mode: 'ratio', width: 3, height: 2 } as const]) {
    const before = designedGeometry(64, 96, { ...edit, frameOutput: inner }, Infinity);
    const after = designedGeometry(64, 96, { ...edit, frameOutput: { mode: 'matte', width: 4, height: 5, inner } }, 93);
    const card = after.card!.rect, scale = card.width / before.width;
    assert.ok(Math.abs(after.contentWidth! - before.contentWidth! * scale) < 1e-9);
    for (const key of ['drawRect', 'photoWindow', 'footer'] as const) {
      assert.ok(Math.abs(after[key].x - (card.x + before[key].x * scale)) < 1e-9);
      assert.ok(Math.abs(after[key].y - (card.y + before[key].y * scale)) < 1e-9);
      assert.ok(Math.abs(after[key].width - before[key].width * scale) < 1e-9);
      assert.ok(Math.abs(after[key].height - before[key].height * scale) < 1e-9);
    }
  }
  for (const inner of [{ ...print, widthMm: 1300, heightMm: 1200 }, { mode: 'ratio', width: 100, height: .01 }] as const) {
    assert.throws(() => designedGeometry(64, 96, { ...edit, frameOutput: inner }, Infinity), /16384/);
    const matte = { mode: 'matte', width: 1, height: 1, inner } as const;
    assert.doesNotThrow(() => checkFrameOutputExport(matte, 320));
    const result = designedGeometry(64, 96, { ...edit, frameOutput: matte }, 320);
    assert.deepEqual([result.width, result.height], [320, 320]);
    assert.ok(result.imageWidth > 0 && result.imageHeight > 0);
  }
});

test('rounded geometry uses two percent of the final card short edge, with or without matte', () => {
  for (const frame of ['white', 'exif-bar', 'none'] as const) {
    const edit = { ...initialEdit, frame, frameDesign: { roundedCorners: true as const } };
    const plain = frameGeometry(120, 80, edit, Infinity);
    const matte = frameGeometry(120, 80, { ...edit, frameOutput: { mode: 'matte', width: 1, height: 1 } }, 93);
    const card = matte.card!;
    assert.equal(card.radius, frame === 'none' ? 0 : .02 * Math.min(card.rect.width, card.rect.height));
    if (frame === 'none') assert.equal(plain.card, undefined);
    else assert.deepEqual(plain.card, { rect: { x: 0, y: 0, width: plain.width, height: plain.height },
      radius: Math.min(plain.width, plain.height) * .02 });
  }
});

test('ratio locks finished orientation and caps photo scale across all designs and fits', () => {
  for (const frame of ['none', 'white', 'instant', ...designedFrames] as const)
    for (const [width, height] of [[96, 64], [64, 96]]) for (const fit of ['cover', 'contain'] as const)
      for (const [rw, rh] of [[1, 1], [2, 3], [3, 2]]) for (const edge of [Infinity, 72]) {
        const edit = { ...initialEdit, frame, frameOutput: { mode: 'ratio', width: rw, height: rh } as const, frameDesign: { fit, logo: 'none' as const, fields: [] } };
        const before = structuredClone(edit), layout = frameGeometry(width, height, edit, edge);
        assert.ok(Math.abs(layout.width * rh - layout.height * rw) <= Math.max(rw, rh), JSON.stringify({frame, layout}));
        assert.ok(layout.imageWidth <= width && layout.imageHeight <= height);
        assert.ok(layout.scale <= 1 && Math.max(layout.width, layout.height) <= edge);
        assert.deepEqual(edit, before);
      }
});

test('physical canvas adds margins to small photos and only reduces large photos', () => {
  for (const [width, height] of [[24, 16], [16, 24], [240, 160], [160, 240]]) {
    const g = frameGeometry(width, height, { ...initialEdit, frameOutput: print }, Infinity);
    assert.deepEqual([g.width, g.height], [128, 96]);
    assert.ok(g.imageWidth <= width && g.imageHeight <= height);
    if (width < 30) assert.deepEqual([g.imageWidth, g.imageHeight], [width, height]);
  }
});

test('output dimensions follow crop/rotation once and clearing restores the exact legacy geometry', () => {
  for (const frame of ['white', 'instant', ...designedFrames] as const) {
    const edit = { ...initialEdit, frame, geometry: { rotation: 90, crop: { x: .1, y: .2, width: .7, height: .6 } } };
    const size = transformedSize(120, 80, edit);
    const output = frameGeometry(120, 80, { ...edit, frameOutput: print }, Infinity);
    assert.deepEqual([output.width, output.height], [128, 96]);
    assert.ok(output.imageWidth <= size.width && output.imageHeight <= size.height);
    assert.deepEqual(frameGeometry(120, 80, { ...edit, frameOutput: undefined }, 64), frameGeometry(120, 80, edit, 64));
  }
});

test('cover snapping has no blank edge after ratio and physical placement', () => {
  for (const frame of ['instax-mini', 'instax-square', 'instax-wide', 'polaroid-classic'] as const)
    for (const [width, height] of [[64, 96], [96, 64]]) for (const position of [0, .5, 1]) {
      const g = designedGeometry(width, height, { ...initialEdit, frame, frameOutput: print, frameDesign: { fit: 'cover', positionX: position, positionY: position } }, Infinity);
      const { drawRect: d, photoWindow: w } = frame16Layout(g);
      assert.ok(d.width <= width && d.height <= height);
      assert.ok(d.x <= w.x && d.y <= w.y && d.x + d.width >= w.x + w.width && d.y + d.height >= w.y + w.height);
    }
});

test('exports reject smaller edge and format limits before allocating; previews can shrink', async () => {
  assert.throws(() => checkFrameOutputExport(print, 100), /출력 긴 변이 작/);
  assert.doesNotThrow(() => checkFrameOutputExport(print, 128));
  assert.equal(frameGeometry(96, 64, { ...initialEdit, frameOutput: print }, 64).width, 64);
  const big = { mode: 'print', widthMm: 1600, heightMm: 800.1, dpi: 254 } as const;
  assert.throws(() => checkFrameOutputExport(big), /한도/);
  assert.doesNotThrow(() => checkFrameOutputExport({ ...big, heightMm: 800 }));
  assert.doesNotThrow(() => checkFrameOutputExport({ ...print, widthMm: 1638.4 }));
  assert.throws(() => checkFrameOutputExport({ ...print, widthMm: 1638.5 }), /16384/);
  const photo = { width: 2, height: 2, samples: new Uint16Array(12), colorSpace: 'srgb' as const };
  globalThis.document = { createElement() { assert.fail('no canvas allocation for refused output'); } } as any;
  await assert.rejects(renderFrame16(photo, { ...initialEdit, frameOutput: big }, undefined, { format: 'frame-png16' }), /12800만/);
});

test('small real PNG16/TIFF16 match requested pixels and preserve source samples across every frame', async () => {
  installCanvas();
  const photo = { width: 48, height: 32, samples: new Uint16Array(48 * 32 * 3).fill(12345), colorSpace: 'srgb' as const };
  for (const frame of ['none', 'white', 'instant', ...designedFrames] as const) {
    const edit = { ...initialEdit, frame, frameOutput: print, caption: frame === 'magazine' ? '' : '한글👩‍👩‍👧‍👦', frameDesign: { fit: 'cover' as const, logo: 'none' as const, fields: [] } };
    let expected: Uint16Array | undefined;
    for (const format of ['frame-png16', 'frame-tiff16'] as const) {
      const result = await renderFrame16(photo, edit, undefined, { format });
      assert.deepEqual([result.width, result.height], [128, 96]);
      const bytes = await result.blob.arrayBuffer();
      let decoded: Uint16Array;
      if (format === 'frame-png16') decoded = (await decodeFrame16PhotoPng(new Uint8Array(bytes))).samples;
      else {
        const tiff = new DataView(bytes), ifd = tiff.getUint32(4, true), fields = new Map<number, number>();
        for (let i = 0; i < tiff.getUint16(ifd, true); i++) { const at = ifd + 2 + i * 12; fields.set(tiff.getUint16(at, true), tiff.getUint32(at + 8, true)); }
        assert.deepEqual([fields.get(256), fields.get(257)], [128, 96]);
        decoded = Uint16Array.from({ length: 128 * 96 * 3 }, (_, i) => tiff.getUint16(fields.get(273)! + i * 2, true));
        assert.deepEqual(decoded, expected);
      }
      expected = decoded;
      const { drawRect: d, photoWindow: w } = result.layout;
      for (let y = Math.max(d.y, w.y); y < Math.min(d.y + d.height, w.y + w.height); y++)
        for (let x = Math.max(d.x, w.x); x < Math.min(d.x + d.width, w.x + w.width); x++) assert.equal(decoded[(y * 128 + x) * 3], 12345);
      assert.ok(d.width <= photo.width && d.height <= photo.height);
    }
  }
  assert.ok(photo.samples.every(value => value === 12345));
});

test('multiline caption remains an explicit rejection until the next feature', async () => {
  const photo = { width: 2, height: 2, samples: new Uint16Array(12), colorSpace: 'srgb' as const };
  await assert.rejects(renderFrame16(photo, { ...initialEdit, caption: '한글\n둘째 줄', frameOutput: print }, undefined, { format: 'frame-png16' }), /문구/);
});
