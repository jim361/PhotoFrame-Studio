import assert from 'node:assert/strict';
import test from 'node:test';
import { frameGeometry, initialEdit } from '../src/editor.ts';
import type { Photo } from '../src/editor';
import { checkExportPhoto, exportFrameWarning } from '../src/frameExportPreflight.ts';
import { brandCatalog, replaceBrands } from '../src/frame-ui/brandCatalog.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { filmCatalog } from '../src/filmCatalog.ts';
import { registerPortableLuts } from '../src/externalLut.ts';
import { gold200 } from '../src/filmLook.ts';
import type { NativeMask } from '../src/nativeSettings';

// Spatial limit cases below require a connected external LUT.
registerPortableLuts([{ sha256: 'a'.repeat(64), file: new File(['spatial fixture'], 'fixture.cube') }]);

function rejection(reason: RegExp, example: RegExp) {
  return (error: unknown) => error instanceof Error && reason.test(error.message)
    && 'example' in error && typeof error.example === 'string' && example.test(error.example);
}

test('현재 프레임에 지정한 누락 로고만 안내하고 실제 등록, 자동, 숨김, 사진 전용 출력을 구분한다', t => {
  const original = brandCatalog;
  t.after(() => replaceBrands(original));
  const photo = { id: 'p', name: 'p.jpg', src: 'blob:p', width: 640, height: 480,
    edit: { ...initialEdit, frameDesign: { whiteLogo: 'local:studio', instantLogo: 'nikon', logo: 'canon' } } } satisfies Photo;
  const before = structuredClone(photo);
  const warning = (frame: Photo['edit']['frame']) => exportFrameWarning({ ...photo, edit: { ...photo.edit, frame } }, 'frame-jpeg');
  assert.match(warning('white'), /studio.*로고 없이/);
  assert.match(warning('instant'), /nikon/);
  assert.match(warning('exif-bar'), /canon/);
  assert.equal(warning('none'), '');
  assert.equal(exportFrameWarning(photo, 'jpeg'), '');
  for (const logo of ['auto', 'none'] as const) {
    assert.equal(exportFrameWarning({ ...photo, edit: { ...initialEdit, frame: 'exif-bar', frameDesign: { logo } } }, 'frame-png'), '');
  }
  replaceBrands([{ id: 'local:studio', label: 'Studio', url: 'blob:logo', width: 20, height: 10, monochrome: true, neutralMonochrome: true }]);
  assert.equal(warning('white'), '');
  assert.deepEqual(photo, before);
});

test('고정 배경에서 표시할 문구와 직접 지정한 글자색이 있을 때만 낮은 대비를 안내한다', () => {
  const warning = (textColor: string, caption = '문구', frame: Photo['edit']['frame'] = 'white') =>
    exportFrameWarning({ id: 'p', name: 'p.jpg', src: 'blob:p', width: 640, height: 480,
      edit: { ...initialEdit, frame, caption, frameDesign: { textColor, basicBackground: 'white' } } }, 'frame-png16');
  assert.match(warning('#ffffff'), /읽기 어려울/);
  assert.equal(warning('auto'), '');
  assert.equal(warning('#151515'), '');
  assert.equal(warning('#ffffff', ''), '');
  assert.equal(warning('#ffffff', '제목', 'magazine'), '');
});

test('legacy manual white footer reports the planned PNG dimensions at the requested edge', async () => {
  const photo = { id: 'white', name: 'white.jpg', src: 'blob:unreadable-fixture', engine: 'lightcraft', width: 3000, height: 2000,
    edit: { ...initialEdit, frame: 'white', frameWidth: 6, frameDesign: { footerHeights: { white: 25 } },
      native: initialNativeSettings() } } satisfies Photo;
  const { width, height } = frameGeometry(photo.width, photo.height, photo.edit, 1024);
  assert.deepEqual({ width, height }, { width: 1024, height: 828 });
  assert.deepEqual(await checkExportPhoto(photo, { format: 'frame-png', maxEdge: 1024 }), { width, height });
});

test('original photo JPEG and 16-bit output accept 64MP and enforce both photo size limits', async () => {
  for (const filmLook of [undefined, { id: gold200, strength: 0 }, { id: gold200, strength: 100 }] as const) {
    const photo = { id: 'photo', name: 'photo.jpg', src: 'blob:fixture', engine: 'lightcraft', width: 10000, height: 6400,
      edit: { ...initialEdit, native: initialNativeSettings(), filmLook } } satisfies Photo;
    for (const format of ['jpeg', 'png16', 'tiff16'] as const) {
      await checkExportPhoto(photo, { format });
      await checkExportPhoto({ ...photo, width: 12288, height: 1000 }, { format });
      for (const [width, height] of [[10001, 6400], [12289, 1000]]) {
        const over = { ...photo, width, height };
        await assert.rejects(checkExportPhoto(over, { format }), rejection(/12288px·6,400만/, /4096px/));
        await checkExportPhoto(over, { format, maxEdge: 4096 });
      }
    }
  }
});

test('64MP EXIF framing preserves original dimensions and validates the separate 128MP print budget', async () => {
  const photo = { id: 'test', name: 'photo64.jpg', src: 'blob:unreadable-fixture', engine: 'lightcraft', width: 10000, height: 6400,
    edit: { ...initialEdit, frame: 'exif-bar', native: initialNativeSettings() } } satisfies Photo;
  const original = structuredClone(photo);
  const print = { mode: 'print', widthMm: 1600, heightMm: 800, dpi: 254 } as const;
  const framed = { ...photo, edit: { ...photo.edit, frameOutput: print } };
  for (const format of ['frame-png', 'frame-jpeg', 'frame-png16', 'frame-tiff16'] as const) {
    assert.deepEqual(await checkExportPhoto(photo, { format }), { width: 10000, height: 7200 });
    assert.deepEqual(await checkExportPhoto(framed, { format }), { width: 16000, height: 8000 });
    await assert.rejects(checkExportPhoto(framed, { format, maxEdge: 12288 }), /지정한 mm·DPI/);
    const overPrint = { ...framed, edit: { ...framed.edit, frameOutput: { ...print, widthMm: 1600.1 } } };
    await assert.rejects(checkExportPhoto(overPrint, { format }), /12800만 화소 한도/);
    const reduced = await checkExportPhoto(photo, { format, maxEdge: 4096 });
    assert.equal(reduced?.width, 4096);
    assert.ok(reduced!.height < 7200);
  }
  assert.deepEqual(photo, original);
  await assert.rejects(checkExportPhoto({ ...photo, width: 10001 }, { format: 'frame-png16', maxEdge: 4096 }), /6,400만/);
});

test('spatial editing keeps the old 12MP limit for 8-bit and full-source RGB16 rendering', async () => {
  const photo = jpegPhoto({ 'effects.texture': 1 });
  for (const format of ['frame-png', 'frame-jpeg', 'frame-png16', 'frame-tiff16', 'png16', 'tiff16'] as const) {
    await assert.rejects(checkExportPhoto(photo, { format }), /공간 보정.*1,200만 화소/);
  }
  await checkExportPhoto(photo, { format: 'frame-png', maxEdge: 2048 });
  await checkExportPhoto(photo, { format: 'png16', maxEdge: 2048 });
  await assert.rejects(checkExportPhoto(photo, { format: 'frame-png16', maxEdge: 2048 }), /공간 보정.*1,200만 화소/);
});

test('engine and explicit print output conflicts have independent photo-specific corrections', async () => {
  const photo = { id: 'canvas', name: 'old.png', src: 'blob:fixture', engine: 'canvas', width: 640, height: 480,
    edit: { ...initialEdit, frameOutput: { mode: 'print', widthMm: 101.6, heightMm: 76.2, dpi: 100 } } } satisfies Photo;
  await assert.rejects(checkExportPhoto(photo, { format: 'frame-png16', maxEdge: 512 }), rejection(/정밀 사진에서/, /8비트 PNG/));
  await assert.rejects(checkExportPhoto(photo, { format: 'frame-png', maxEdge: 256 }), rejection(/mm·DPI 규격보다 출력 긴 변/, /인쇄 치수·DPI/));
  assert.deepEqual(await checkExportPhoto(photo, { format: 'frame-png', maxEdge: 512 }), { width: 400, height: 300 });
});

const jpegPhoto = (controls: Record<string, number> = {}): Extract<Photo, { engine: 'lightcraft' }> => ({
  id: 'spatial', name: 'spatial.jpg', src: 'blob:unreadable-fixture', engine: 'lightcraft', width: 6000, height: 4000,
  edit: { ...initialEdit, native: { ...initialNativeSettings(), controls } },
});
const jpegLooks = [
  {}, { filmLook: { id: gold200, strength: 0 } }, { filmLook: { id: gold200, strength: 100 } },
  { cubeLook: { name: 'fixture.cube', sha256: 'a'.repeat(64), strength: 0 } },
  { cubeLook: { name: 'fixture.cube', sha256: 'a'.repeat(64), strength: 100 } },
];
const spatialRejection = rejection(/공간 보정.*1,200만 화소/, /2048px/);

for (const id of ['light.highlights', 'light.shadows', 'effects.texture', 'effects.clarity', 'effects.dehaze',
  'detail.sharpenAmount', 'detail.nrLuminance', 'detail.nrColor']) {
  test(`JPEG preflight rejects spatial control ${id} above 12MP for original and resized output`, async () => {
    for (const look of jpegLooks) {
      const photo = jpegPhoto({ [id]: 1 });
      Object.assign(photo.edit, look);
      const before = structuredClone(photo);
      for (const maxEdge of [undefined, 8192, 5000, 4243]) {
        await assert.rejects(checkExportPhoto(photo, { format: 'jpeg', maxEdge }), spatialRejection);
      }
      // Bridge Frame::fit: 4242×2828 = 11,996,376; 4243×2829 = 12,003,447.
      for (const maxEdge of [4242, 4096, 1]) await checkExportPhoto(photo, { format: 'jpeg', maxEdge });
      assert.deepEqual(photo, before);
    }
  });
}

test('JPEG spatial detection ignores inactive detail tuning and per-pixel controls', async () => {
  const controls = { 'light.exposure': 1, 'light.contrast': 20, 'light.whites': 10, 'light.blacks': -10,
    'wb.temp': 5000, 'color.saturation': 10, 'detail.sharpenRadius': 3, 'detail.sharpenDetail': 100,
    'detail.sharpenMasking': 100, 'detail.nrDetail': 100, 'detail.nrContrast': 100,
    'detail.nrColorDetail': 100, 'detail.nrColorSmoothness': 100,
    'light.highlights': 0, 'light.shadows': 0, 'effects.texture': 0, 'effects.clarity': 0, 'effects.dehaze': 0,
    'detail.sharpenAmount': 0, 'detail.nrLuminance': Number.MIN_VALUE, 'detail.nrColor': Number.MIN_VALUE };
  for (const look of jpegLooks) {
    const photo = jpegPhoto(controls);
    Object.assign(photo.edit, look);
    for (const maxEdge of [undefined, 8192, 4243]) await checkExportPhoto(photo, { format: 'jpeg', maxEdge });
  }
});

test('negative tone/effect controls and fractional noise reduction are spatial', async () => {
  for (const id of ['light.highlights', 'light.shadows', 'effects.texture', 'effects.clarity', 'effects.dehaze']) {
    await assert.rejects(checkExportPhoto(jpegPhoto({ [id]: -.01 }), { format: 'jpeg' }), spatialRejection);
  }
  for (const id of ['detail.nrLuminance', 'detail.nrColor']) {
    await assert.rejects(checkExportPhoto(jpegPhoto({ [id]: .001 }), { format: 'jpeg' }), spatialRejection);
  }
});

test('enabled masks count as spatial even at zero adjustment or amount; disabled masks do not', async () => {
  const shapes: NativeMask['shape'][] = [
    { kind: 'radial', center: { x: .5, y: .5 }, rx: .2, ry: .2, angle: 0, feather: 50 },
    { kind: 'linear', start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
    { kind: 'brush', strokes: [{ points: [{ x: .5, y: .5 }], size: .01, feather: 50, flow: 0, density: 0, erase: false }] },
  ];
  for (const shape of shapes) for (const amount of [0, 100]) for (const look of jpegLooks) {
    const photo = jpegPhoto();
    Object.assign(photo.edit, look);
    photo.edit.native.version = 4;
    photo.edit.native.masks = [{ id: 1, enabled: true, invert: false, shape,
      adjust: { exposure: 0, contrast: 0, saturation: 0, amount } }];
    await assert.rejects(checkExportPhoto(photo, { format: 'jpeg', maxEdge: 4243 }), spatialRejection);
    await checkExportPhoto(photo, { format: 'jpeg', maxEdge: 4242 });
    photo.edit.native.masks[0].enabled = false;
    await checkExportPhoto(photo, { format: 'jpeg' });
  }
});

test('JPEG spatial limit uses the cropped original and rotation without upscaling', async () => {
  for (const rotation of [0, 90, 180, 270] as const) for (const look of jpegLooks) {
    const photo = jpegPhoto({ 'effects.texture': 10 });
    Object.assign(photo.edit, look);
    photo.original = { src: photo.src, width: photo.width, height: photo.height };
    photo.width = 1200; photo.height = 800;
    photo.edit.native.version = 2;
    const turned = rotation % 180 !== 0;
    photo.edit.native.composition = { rotation, flipX: true, flipY: true,
      crop: turned ? { x0: 0, y0: 0, x1: .5, y1: 1 } : { x0: 0, y0: 0, x1: 1, y1: .5 } };
    for (const maxEdge of [undefined, 8192]) await checkExportPhoto(photo, { format: 'jpeg', maxEdge });
    if (turned) photo.edit.native.composition.crop.x1 = 2001 / 4000;
    else photo.edit.native.composition.crop.y1 = 2001 / 4000;
    await assert.rejects(checkExportPhoto(photo, { format: 'jpeg' }), spatialRejection);
  }
});

test('fractional crop aspect is retained until native request rounding', async () => {
  for (const look of jpegLooks) {
    const photo = jpegPhoto({ 'effects.clarity': 10 });
    Object.assign(photo.edit, look);
    photo.edit.native.version = 2;
    photo.edit.native.composition = { rotation: 0, flipX: false, flipY: false,
      crop: { x0: 0, y0: 0, x1: 1, y1: 3999.9 / 4000 } };
    // Native aspect yields 4243×2829; using the rounded 6000×3999 detail size yields 4243×2828.
    await assert.rejects(checkExportPhoto(photo, { format: 'jpeg', maxEdge: 4243 }), spatialRejection);
    photo.edit.native.composition.crop = { x0: 0, y0: 0, x1: 5998.99 / 6000, y1: 1 };
    // Native aspect yields 4242×2828; fitting 5998×4000 would incorrectly reject 4242×2829.
    await checkExportPhoto(photo, { format: 'jpeg', maxEdge: 4242 });
  }
});

test('straighten and perspective alone are not spatial; combined spatial edits use the cropped size', async () => {
  const photo = jpegPhoto();
  photo.edit.native.version = 5;
  photo.edit.native.composition = { rotation: 90, flipX: true, flipY: false, angle: 1,
    perspective: { horizontal: .01, vertical: -.01 }, crop: { x0: .05, y0: .05, x1: .95, y1: .95 } };
  await checkExportPhoto(photo, { format: 'jpeg' });
  photo.edit.native.controls['detail.nrColor'] = 1;
  await assert.rejects(checkExportPhoto(photo, { format: 'jpeg', maxEdge: 4243 }), spatialRejection);
  await checkExportPhoto(photo, { format: 'jpeg', maxEdge: 4242 });
});

test('native fit tolerance accepts a fractional crop whose integer output is exactly 12MP', async () => {
  for (const look of jpegLooks) {
    const photo = jpegPhoto({ 'light.shadows': 1 });
    Object.assign(photo.edit, look);
    photo.edit.native.version = 2;
    photo.edit.native.composition = { rotation: 0, flipX: false, flipY: false,
      crop: { x0: 0, y0: 0, x1: 4000.1 / 6000, y1: 3000.1 / 4000 } };
    await checkExportPhoto(photo, { format: 'jpeg' });
    await checkExportPhoto(photo, { format: 'jpeg', maxEdge: 8192 });
  }
});

test('spatial JPEG correction works for a square crop where 4096px still exceeds 12MP', async () => {
  const photo = jpegPhoto({ 'effects.texture': 1 });
  photo.edit.native.version = 2;
  photo.edit.native.composition = { rotation: 0, flipX: false, flipY: false,
    crop: { x0: 0, y0: 0, x1: 2 / 3, y1: 1 } };
  await assert.rejects(checkExportPhoto(photo, { format: 'jpeg', maxEdge: 4096 }), spatialRejection);
  await checkExportPhoto(photo, { format: 'jpeg', maxEdge: 2048 });
});

test('JPEG preflight preserves cancellation before checking spatial limits', async () => {
  const abort = new AbortController(); abort.abort();
  await assert.rejects(checkExportPhoto(jpegPhoto({ 'effects.texture': 1 }), { format: 'jpeg' }, abort.signal),
    { name: 'AbortError' });
});

test('7개 출력 형식 모두 강도가 있는 미연결 외부 LUT만 사전에 차단한다', async () => {
  const formats = ['jpeg', 'png16', 'tiff16', 'frame-png', 'frame-jpeg', 'frame-png16', 'frame-tiff16'] as const;
  const cubeLook = { name: 'missing.cube', sha256: 'b'.repeat(64), strength: 100 };
  const photo = { id: 'p', name: 'p.jpg', src: 'blob:test', engine: 'lightcraft', width: 640, height: 480,
    edit: { ...initialEdit, frame: 'white', native: initialNativeSettings(), cubeLook } } satisfies Photo;
  for (const format of formats) {
    const settings = { format, maxEdge: 1024 };
    await assert.rejects(checkExportPhoto(photo, settings), rejection(/missing.cube.*연결/, /다시 연결.*0%/));
    for (const look of [{ ...cubeLook, strength: 0 }, { name: filmCatalog[0].filename, sha256: filmCatalog[0].sha256, strength: 50 }]) {
      await checkExportPhoto({ ...photo, edit: { ...photo.edit, cubeLook: look } }, settings);
    }
  }
  registerPortableLuts([{ sha256: cubeLook.sha256, file: new File(['test'], cubeLook.name) }]);
  for (const format of formats) await checkExportPhoto(photo, { format, maxEdge: 1024 });
});
