import { initialNativeSettings } from '../../src/nativeSettings.ts';
import { withAngle, withComposition, createNativeMask } from '../../src/nativeComposition.ts';
import type { NativeSettings } from '../../src/nativeSettings';
import type { Photo } from '../../src/editor';
import { rgbPng } from '../../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

export const fixtureSize = { width: 120, height: 80 };
export function brushSettings(): NativeSettings {
  const { width, height } = fixtureSize;
  const native = withAngle(withComposition(initialNativeSettings(), {
    rotation: 90, flipX: true, flipY: false, crop: { x0: .1, y0: .12, x1: .9, y1: .88 },
  }), 7, width, height);
  native.version = 4;
  native.masks = [createNativeMask(native, 'radial', width, height), {
    id: 2, enabled: true, invert: false, adjust: { exposure: 1, contrast: 10, saturation: -10, amount: 100 },
    shape: { kind: 'brush', strokes: [
      { points: [{ x: .3, y: .4 }, { x: .6, y: .5 }, { x: .7, y: .65 }], size: .08, feather: 30, flow: 80, density: 90, erase: false },
      { points: [{ x: .5, y: .5 }], size: .03, feather: 10, flow: 100, density: 100, erase: true },
    ] },
  }];
  return native;
}

export function brushFramePhoto(): Extract<Photo, { engine: 'lightcraft' }> {
  return { id: 'brush-frame', name: '한글 브러시 원본.png', src: 'blob:https://fixture.test/preview', ...fixtureSize,
    original: { src: 'blob:https://fixture.test/original', ...fixtureSize }, engine: 'lightcraft',
    metadata: { status: 'present', camera: '원본 카메라', lens: '원본 렌즈',
      details: { make: 'Canon', model: 'EOS R6', iso: 125, fNumber: 2.8, exposureTime: .008, dateTime: '2026:11:07 09:08:07' } },
    edit: { native: brushSettings(), frame: 'gallery', frameWidth: 6,
      frameMargins: { top: 2, right: 17, bottom: 0, left: 5 }, caption: '빛과 그림자의 기록',
      captionFont: 'serif', captionSize: 125, filmName: 'Portra 400',
      frameDesign: { logo: 'canon', author: '사진가', footerHeight: 6, fields: ['camera', 'lens', 'iso', 'film'],
        metadataOverrides: { camera: '직접 카메라', iso: 200 } },
    },
  };
}
export const fixturePng = () => new Blob([rgbPng(fixtureSize.width, fixtureSize.height, 8,
  (x: number, y: number) => [30 + x, 40 + y, 90])], { type: 'image/png' });

// Complete uncompressed RGB16 source, no user photograph or external decoder involved.
export function fixtureTiff(): Blob {
  const { width, height } = fixtureSize, count = 12, bits = 8 + 2 + count * 12 + 4, samples = bits + 6, pixels = samples + 6;
  const bytes = new Uint8Array(pixels + width * height * 6), view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0]); view.setUint32(4, 8, true); view.setUint16(8, count, true);
  const entries = [[256, 4, 1, width], [257, 4, 1, height], [258, 3, 3, bits], [259, 3, 1, 1],
    [262, 3, 1, 2], [273, 4, 1, pixels], [274, 3, 1, 1], [277, 3, 1, 3],
    [278, 4, 1, height], [279, 4, 1, width * height * 6], [284, 3, 1, 1], [339, 3, 3, samples]];
  entries.forEach(([tag, type, length, value], index) => {
    const offset = 10 + index * 12;
    view.setUint16(offset, tag, true); view.setUint16(offset + 2, type, true); view.setUint32(offset + 4, length, true);
    if (type === 3 && length === 1) view.setUint16(offset + 8, value, true); else view.setUint32(offset + 8, value, true);
  });
  for (let i = 0; i < 3; i++) { view.setUint16(bits + i * 2, 16, true); view.setUint16(samples + i * 2, 1, true); }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    [30 + x, 40 + y, 90].forEach((value, c) => view.setUint16(pixels + (y * width + x) * 6 + c * 2, value * 257, true));
  }
  return new Blob([bytes], { type: 'image/tiff' });
}
