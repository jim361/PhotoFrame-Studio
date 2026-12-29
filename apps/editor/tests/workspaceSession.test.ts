import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultAdjustments } from '../src/adjustments.ts';
import { applyFrameBatch, previewFrameBatch } from '../src/batchEdit.ts';
import type { Photo } from '../src/editor';
import { frameSelectionPatch } from '../src/frame-ui/captureValues.ts';
import { activeFrameFooterHeight, footerHeightPatch } from '../src/frame-ui/settings.ts';
import type { FooterLayout, FrameDesign } from '../src/frame-ui/settings';
import { studioPatch } from '../src/frame-ui/studio.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import type { WorkspaceSnapshot } from '../src/workspaceDocument';
import { fixturePng, fixtureSize } from './fixtures/frameBrushFixture.ts';
import { setCaptureBlockHeight } from '../src/frame-ui/settings.ts';
import { brushSession } from './helpers/brushSession.ts';

test('retired workspace Blobs are collectible after switching away from the boot workspace', () => {
  const fixture = fileURLToPath(new URL('./fixtures/workspaceSession-retention.cjs', import.meta.url));
  const source = fileURLToPath(new URL('../src/workspaceSession.ts', import.meta.url));
  // A single child isolates forced GC from the test runner and has no descendants to clean up.
  const result = spawnSync(process.execPath, ['--expose-gc', fixture, source], {
    encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL', windowsHide: true,
  });
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
  assert.ifError(result.error);
  assert.equal(result.status, 0, `Blob fixture exited with status ${result.status}, signal ${result.signal}:\n${output}`);
  assert.equal(result.stdout.trim(), 'workspace Blob lifetime verified', 'Blob fixture did not finish its checks');
});

test('session captures v23 for active or parked solver data and preserves legacy siblings without promoting them', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'old', name: 'source', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'white', frameWidth: 6, caption: '', frameDesign: { footerHeights: { white: 15 } },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const parked: Photo = { ...photo, id: 'new', edit: { ...photo.edit, frame: 'none' } };
  assert.equal((await session.capture([photo, parked], photo.id)).snapshot.version, 22);
  for (const design of [{ layoutRevision: 1 }, { filmCode: { stock_code: 'K', frame_number: '000', user_override_visible: false } },
    { slotPositions: { filmCode: { x: .1, y: .2 } } }, { slotStyles: { lens: { size: 75 } } }] satisfies FrameDesign[]) {
    parked.edit.frameDesign = design;
    const { snapshot } = await session.capture([photo, parked], parked.id);
    assert.equal(snapshot.version, 23);
    assert.deepEqual(snapshot.photos.map(p => p.edit.frameDesign), [photo.edit.frameDesign, design]);
  }
});

test('session selects v37 for active or inactive blur text sizes and returns to v36 or v35 after removal', async () => {
  const session = brushSession();
  const image = new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' });
  const photo: Photo = { id: 'large', name: 'synthetic', width: 2, height: 1, src: 'preview', engine: 'lightcraft',
    original: { src: 'original', width: 9000, height: 2000 },
    edit: { native: initialNativeSettings(), frame: 'white', frameWidth: 6, caption: '' },
  };
  session.register(photo.src, image);
  session.register(photo.original!.src, image);
  const capture = async () => (await session.capture([photo], photo.id)).snapshot;
  const legacy = await capture();
  assert.equal(legacy.version, 35);
  photo.edit.frameDesign = { studio: { 'blurred-print': { blur: 0, autoInk: false } } };
  const current = await capture();
  assert.equal(current.version, 36);
  assert.deepEqual(current.photos[0].original, legacy.photos[0].original);
  assert.deepEqual(current.photos[0].edit.frameDesign, photo.edit.frameDesign);
  const active = { ...photo.edit, ...frameSelectionPatch(photo.edit, 'blurred-print') };
  Object.assign(active, studioPatch(active, { blurTextSizes: { camera: 10, caption: 400 } }));
  photo.edit = active;
  const withSizes = await capture();
  assert.equal(withSizes.version, 37);
  assert.deepEqual(withSizes.photos[0].edit.frameDesign?.studio, active.frameDesign?.studio);
  Object.assign(photo.edit, frameSelectionPatch(photo.edit, 'white'));
  const parked = await capture();
  assert.equal(parked.version, 37);
  assert.deepEqual(parked.photos[0].edit.frameDesign, withSizes.photos[0].edit.frameDesign);
  const restored = { ...photo.edit, ...frameSelectionPatch(photo.edit, 'blurred-print') };
  Object.assign(restored, studioPatch(restored, { blurTextSizes: undefined }));
  photo.edit = { ...restored, ...frameSelectionPatch(restored, 'white') };
  assert.deepEqual(await capture(), current);
  delete photo.edit.frameDesign;
  assert.deepEqual(await capture(), legacy);
});

test('session selects v26 only while a magazine frame or new region data requires it', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'one', name: '사진', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'white', frameWidth: 6, caption: '',
    frameDesign: { slotStyles: { caption: { weight: 700 } } },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const capture = async () => (await session.capture([photo], photo.id)).snapshot;
  const old = await capture();
  assert.equal(old.version, 25);
  photo.edit.frame = 'magazine';
  assert.equal((await capture()).version, 26);
  photo.edit.frame = 'white';
  photo.edit.frameDesign!.regionPositions = { magazine: { caption: { x: 1, y: 0 } } };
  assert.equal((await capture()).version, 26);
  delete photo.edit.frameDesign!.regionPositions;
  assert.deepEqual(await capture(), old);
});

test('session selects v24 for each new field and reproduces the old snapshot after clearing it', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'legacy', name: '기존 사진', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'white', frameWidth: 6, caption: '', frameDesign: { slotPositions: { caption: { x: 1, y: 0 } } },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const parked: Photo = { ...photo, id: 'parked', edit: { ...photo.edit, frame: 'none', frameDesign: {} } };
  const capture = async () => (await session.capture([photo, parked], photo.id)).snapshot;
  const old = await capture(), point = { x: 0, y: 1 };
  assert.equal(old.version, 23);
  for (const design of [{ moveGroups: { instant: [] } }, { moveGroups: { white: ['logo'] } },
    { decorationPositions: { author: point } }, { decorationPositions: { camera: point } }, { decorationPositions: { film: point } },
    { slotPositions: { camera: { ...point, keepRowSize: true } } }] satisfies FrameDesign[]) {
    parked.edit.frameDesign = design;
    const saved = await capture();
    assert.equal(saved.version, 24);
    assert.deepEqual(saved.photos.map(p => p.edit.frameDesign), [old.photos[0].edit.frameDesign, design]);
  }
  parked.edit.frameDesign = {};
  assert.equal(JSON.stringify(await capture()), JSON.stringify(old));
  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const invalid of [accessor('decorationPositions'), { decorationPositions: accessor('logo') },
    { decorationPositions: { logo: accessor('keepReserve') } }, { slotPositions: accessor('camera') },
    { slotPositions: { camera: accessor('keepRowSize') } }]) {
    parked.edit.frameDesign = invalid;
    assert.throws(() => session.preflightEdits([photo, parked], photo.id), /작업 데이터/);
  }
});

test('empty style maps keep their previous minimum versions and malformed weights fail without reading accessors', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'one', name: 'photo', width: 2, height: 1, src: 'preview',
    edit: { ...defaultAdjustments, frame: 'none', frameWidth: 6, caption: '' } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const solver of [false, true]) {
    const design = (map: unknown) => (solver ? { slotStyles: map } : { footerLayout: { styles: map } }) as FrameDesign;
    for (const map of [{}, { caption: {} }]) {
      photo.edit.frameDesign = design(map);
      const before = (await session.capture([photo], photo.id)).snapshot;
      assert.equal(before.version, solver ? 23 : 15);
      assert.deepEqual(before.photos[0].edit.frameDesign, photo.edit.frameDesign);
    }
    const invalidStyles = [399, 401, 600, 701, Infinity, NaN, '700', null, undefined].map(weight => ({ weight }));
    for (const frameDesign of [
      solver ? accessor('slotStyles') : { footerLayout: accessor('styles') },
      design(accessor('caption')), design({ logo: { weight: 700 } }),
      ...[...invalidStyles, accessor('weight'), Object.create({ weight: 700 }),
        Object.defineProperty({}, 'weight', { value: 700 }), { [Symbol()]: 700 }].map(style => design({ caption: style })),
    ]) {
      photo.edit.frameDesign = frameDesign;
      assert.throws(() => session.preflightEdits([photo], photo.id), /작업 데이터/);
    }
  }
});

test('session selects v16 for a tagged active or parked footer, v15 for a legacy footer, and v14 for photo fit', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'one', name: 'photo', width: 2, height: 1, src: 'preview',
    edit: { ...defaultAdjustments, frame: 'split-signature', frameWidth: 6, caption: '',
      frameDesign: { fit: 'photo', footerLayout: {} } } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const parked = { ...photo, edit: { ...photo.edit, frame: 'gallery' as const } };
  const switched = { ...photo, edit: { ...photo.edit, ...frameSelectionPatch(photo.edit, 'gallery') } };
  assert.equal((await session.capture([switched], photo.id)).snapshot.version, 36);
  assert.equal(switched.edit.frameDesign?.frameMemory?.['split-signature']?.design?.fit, 'photo');
  const taggedLayout = { base: 'template', positions: { capture: { x: 0, y: 1 } } } as const;
  const tagged = { ...photo, id: 'tagged', edit: { ...photo.edit, frameDesign: { footerLayout: taggedLayout } } };
  assert.equal((await session.capture([tagged], tagged.id)).snapshot.version, 16);
  const taggedParked = { ...tagged, edit: { ...tagged.edit, ...frameSelectionPatch(tagged.edit, 'gallery') } };
  const mixed: WorkspaceSnapshot = (await session.capture([parked, taggedParked], photo.id)).snapshot;
  assert.equal(mixed.version, 16);
  assert.deepEqual(mixed.photos.map(p => [p.edit.frame, p.edit.frameDesign?.footerLayout]),
    [['gallery', {}], ['gallery', taggedLayout]]);
  assert.notEqual(mixed.photos[1].edit.frameDesign?.footerLayout, taggedLayout);
  const { snapshot } = await session.capture([parked], photo.id);
  assert.equal(snapshot.version, 15);
  assert.equal(snapshot.photos[0].edit.frame, 'gallery');
  assert.deepEqual(snapshot.photos[0].edit.frameDesign?.footerLayout, {});
  parked.edit.frameDesign = { footerLayout: { positions: { capture: { x: .3, y: .7 } },
    styles: { camera: { size: 90 }, film: { size: 115 } } } };
  assert.equal((await session.capture([parked], photo.id)).snapshot.version, 15);
  parked.edit.frameDesign = { fit: 'photo' };
  assert.equal((await session.capture([parked], photo.id)).snapshot.version, 14);

  const unsafe = Object.defineProperty({}, 'base', { enumerable: true, get() { assert.fail('getter invoked'); } });
  parked.edit.frameDesign.footerLayout = unsafe;
  assert.throws(() => session.preflightEdits([parked], photo.id), /작업 데이터/);
});

test('each new capture layout field promotes the whole session and marker deletion restores the legacy version', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'one', name: 'source', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'split-signature', frameWidth: 6, caption: '', frameDesign: { footerLayout: {} },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const position = { x: 0, y: 1 };
  const layouts: FooterLayout[] = [{ cameraFilmLinked: true }, { positions: { camera: position } },
    { positions: { film: position } }, { positions: { captureDetails: position } }];
  for (const footerLayout of layouts) {
    const parked: Photo = { ...photo, id: 'parked', edit: { ...photo.edit, frame: 'gallery', frameDesign: { footerLayout } } };
    const { snapshot } = await session.capture([photo, parked], photo.id);
    assert.equal(snapshot.version, 17);
    assert.deepEqual(snapshot.photos.map(p => p.edit.frameDesign?.footerLayout), [{}, footerLayout]);
    assert.notEqual(snapshot.photos[1].edit.frameDesign?.footerLayout, footerLayout);
  }
  const taggedLayout: FooterLayout = { base: 'template', cameraFilmLinked: true, positions: { capture: position } };
  photo.edit.frameDesign = { footerLayout: taggedLayout };
  assert.equal((await session.capture([photo], photo.id)).snapshot.version, 17);
  delete taggedLayout.cameraFilmLinked;
  const restored = (await session.capture([photo], photo.id)).snapshot;
  assert.equal(restored.version, 16);
  assert.deepEqual(restored.photos[0].edit.frameDesign?.footerLayout, taggedLayout);

  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const footerLayout of [accessor('cameraFilmLinked'), accessor('positions'), { positions: accessor('captureDetails') }]) {
    photo.edit.frameDesign = { footerLayout };
    assert.throws(() => session.preflightEdits([photo], photo.id), /작업 데이터/);
  }
});

test('a hidden instant logo promotes the session to v19 until its key is deleted', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'active', name: 'source', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'instant', frameWidth: 6, caption: '사진 문구',
    frameDesign: { roundedCorners: true, instantLogo: 'auto' },
  } };
  const other: Photo = { ...photo, id: 'parked', edit: {
    ...photo.edit, ...frameSelectionPatch(photo.edit, 'white'),
    frameDesign: { logo: 'canon', instantLogo: 'sony', metadataOverrides: { iso: 100 } },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const photos = [photo, other], selectedId = photo.id;
  const capture = async () => (await session.capture(photos, selectedId)).snapshot;
  const first = await capture();
  assert.equal(first.version, 19);
  assert.deepEqual(first.photos.map(p => p.edit.frameDesign?.instantLogo), ['auto', 'sony']);
  delete photo.edit.frameDesign!.instantLogo;
  assert.equal((await capture()).version, 19);
  delete other.edit.frameDesign!.instantLogo;
  const cleared = await capture();
  assert.equal(cleared.version, 18);
  assert.deepEqual(cleared.photos.map(p => p.edit.frameDesign), [photo.edit.frameDesign, other.edit.frameDesign]);
  Object.defineProperty(other.edit.frameDesign!, 'instantLogo', { enumerable: true, get() { assert.fail('getter invoked'); } });
  assert.throws(() => session.preflightEdits(photos, selectedId), /작업 데이터/);
});

test('each decoration field promotes the whole session to v20 even when its frame is inactive', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'main', name: 'photo', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'instant', frameWidth: 6, caption: '', frameDesign: { instantLogo: 'sony', logoSizePercent: 95 },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const fields: FrameDesign[] = [{ decorationPositions: { caption: { x: .25, y: 1 } } }, { whiteLogo: 'auto' }, { basicLogoSizePercent: 50 }];
  const parked: Photo = { ...photo, id: 'parked', edit: { ...photo.edit, frameDesign: undefined } };
  const capture = async () => (await session.capture([photo, parked], photo.id)).snapshot;
  const legacy = await capture();
  assert.equal(legacy.version, 19);
  for (const frame of ['split-signature', 'none'] as const) {
    for (const field of fields) {
      parked.edit.frame = frame;
      parked.edit.frameDesign = field;
      const saved = await capture();
      assert.equal(saved.version, 20);
      assert.deepEqual(saved.photos[1].edit.frameDesign, field);
      assert.notEqual(saved.photos[1].edit.frameDesign, field);
      parked.edit.frame = 'white';
      Object.assign(parked.edit, frameSelectionPatch(parked.edit, frame));
      assert.equal((await capture()).version, Object.hasOwn(field, 'whiteLogo') ? 20 : 36);
      Object.assign(parked.edit, frameSelectionPatch(parked.edit, 'white'));
      assert.deepEqual(parked.edit.frameDesign, field);
    }
  }
  parked.edit.frame = legacy.photos[1].edit.frame;
  delete parked.edit.frameDesign;
  assert.equal(JSON.stringify(await capture()), JSON.stringify(legacy));
  parked.edit.frameDesign = Object.defineProperty({}, 'whiteLogo', { enumerable: true, get() { assert.fail('getter invoked'); } });
  assert.throws(() => session.preflightEdits([photo, parked], photo.id), /작업 데이터/);
});

test('an instant footer height of zero selects v21 until its key is deleted even after changing frames', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'main', name: 'photo', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'instant', frameWidth: 6, caption: '', frameDesign: { basicLogoSizePercent: 95 },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const capture = async () => (await session.capture([photo], photo.id)).snapshot;
  const legacy = await capture();
  assert.equal(legacy.version, 20);
  photo.edit.frameDesign!.instantFooterHeight = 0;
  for (const frame of ['instant', 'white', 'none', 'instant'] as const) {
    Object.assign(photo.edit, frameSelectionPatch(photo.edit, frame));
    const saved = await capture();
    assert.equal(saved.version, frame === 'instant' ? 21 : 36);
    assert.equal(saved.photos[0].edit.frameDesign?.instantFooterHeight, 0);
  }
  delete photo.edit.frameDesign!.instantFooterHeight;
  assert.equal(JSON.stringify(await capture()), JSON.stringify(legacy));
  Object.defineProperty(photo.edit.frameDesign, 'instantFooterHeight', { enumerable: true, get() { assert.fail('getter invoked'); } });
  assert.throws(() => session.preflightEdits([photo], photo.id), /작업 데이터/);
});

test('session selects v22 even when the only manual footer is inactive and returns to v21 after reset', async () => {
  const session = brushSession();
  const photo: Photo = { id: 'main', name: 'photo', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'white', frameWidth: 6, caption: '문구', frameDesign: { instantFooterHeight: 20 },
  } };
  session.register(photo.src, new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' }));
  const capture = async () => (await session.capture([photo], photo.id)).snapshot;
  assert.equal((await capture()).version, 21);
  Object.assign(photo.edit, footerHeightPatch(photo.edit, 0), frameSelectionPatch(photo.edit, 'none'));
  const saved = await capture();
  assert.equal(saved.version, 22);
  assert.deepEqual(saved.photos[0].edit.frameDesign, { instantFooterHeight: 20, footerHeights: { white: 0 } });
  assert.notEqual(saved.photos[0].edit.frameDesign?.footerHeights, photo.edit.frameDesign?.footerHeights);
  Object.assign(photo.edit, frameSelectionPatch(photo.edit, 'white'));
  assert.equal(activeFrameFooterHeight(photo.edit), 0);
  Object.assign(photo.edit, footerHeightPatch(photo.edit, undefined));
  assert.equal((await capture()).version, 21);
  Object.defineProperty(photo.edit.frameDesign, 'footerHeights', { enumerable: true, get() { assert.fail('getter invoked'); } });
  assert.throws(() => session.preflightEdits([photo], photo.id), /작업 데이터/);
});

test('frame batch previews and applies independent copies of tagged and legacy footer layouts', () => {
  const layout = { base: 'template', cameraFilmLinked: true, styles: { caption: { size: 120 } },
    positions: { camera: { x: .1, y: .9 }, film: { x: .2, y: .8 }, captureDetails: { x: .3, y: .7 } } } as const;
  const canvas: Photo = { id: 'canvas', name: 'photo', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, frame: 'split-signature', frameWidth: 6, caption: '', frameDesign: { footerLayout: {} },
  } };
  const source: Photo = { ...canvas, id: 'source', edit: { ...canvas.edit, frameDesign: { footerLayout: layout } } };
  const native: Photo = { ...canvas, id: 'native', engine: 'lightcraft', edit: {
    frame: 'gallery', frameWidth: 6, caption: '', native: initialNativeSettings(), frameDesign: { footerLayout: {} },
  } };
  const targets = [canvas, native], ids = targets.map(p => p.id);
  const preview = previewFrameBatch(source, targets);
  const changed = applyFrameBatch([source, ...targets], source.id, ids, () => {});
  const [canvasLayout, nativeLayout] = changed.slice(1).map(p => p.edit.frameDesign?.footerLayout);
  assert.deepEqual(preview.map(p => p.edit.frameDesign?.footerLayout), [layout, layout]);
  assert.deepEqual([canvasLayout, nativeLayout], [layout, layout]);
  assert.notEqual(canvasLayout?.positions?.camera, nativeLayout?.positions?.camera);
  assert.notEqual(canvasLayout?.styles?.caption, layout.styles.caption);
  assert.deepEqual(targets.map(p => p.edit.frameDesign?.footerLayout), [{}, {}]);
  const repeated = applyFrameBatch(changed, source.id, ids, () => {});
  assert.deepEqual(repeated.slice(1).map(p => p.edit.frameDesign?.footerLayout), [layout, layout]);

  const legacySource: Photo = { ...canvas, id: 'legacy' };
  const restored = applyFrameBatch([legacySource, ...changed.slice(1)], legacySource.id, ids, () => {});
  assert.deepEqual(restored.slice(1).map(p => p.edit.frameDesign?.footerLayout), [{}, {}]);
});

test('frame batches copy and clear rounded corners across engines while keeping photo-specific fields', () => {
  const captionSettings = { captionFont: 'sans' as const, captionSize: 100, captionAlign: undefined, captureFields: [] };
  const canvas: Photo = { id: 'canvas', name: 'photo', width: 2, height: 1, src: 'preview', edit: {
    ...defaultAdjustments, ...captionSettings, frame: 'white', frameWidth: 6, caption: '사진 문구', filmName: 'Portra',
    geometry: { rotation: 90 }, frameDesign: { author: 'Canvas 작가', metadataOverrides: { iso: 100 } },
  } };
  const native: Photo = { ...canvas, id: 'native', engine: 'lightcraft', edit: {
    ...captionSettings, frame: 'white', frameWidth: 6, caption: '정밀 사진', native: initialNativeSettings(),
    frameDesign: { cameraLabel: '정밀 카메라', positionX: .3, metadataOverrides: { lens: '50mm' } },
  } };
  const targets = [canvas, native], ids = targets.map(photo => photo.id);
  for (const frame of ['white', 'gallery'] as const) {
    const square: Photo = { ...canvas, id: 'square', edit: { ...canvas.edit, frame } };
    const rounded: Photo = { ...square, id: 'rounded', edit: { ...square.edit, frameDesign: { roundedCorners: true } } };
    const expected = applyFrameBatch([square, ...targets], square.id, ids, () => {}).slice(1);
    const changed = applyFrameBatch([rounded, ...targets], rounded.id, ids, () => {}).slice(1);
    assert.deepEqual(previewFrameBatch(rounded, targets).map(photo => photo.edit), changed.map(photo => photo.edit));
    assert.deepEqual(changed.map(photo => photo.edit), expected.map(({ edit }) => ({
      ...edit, frameDesign: { ...edit.frameDesign, roundedCorners: true },
    })));
    assert.deepEqual(changed.map(photo => photo.edit.frameDesign?.metadataOverrides), [{ iso: 100 }, { lens: '50mm' }]);
    const cleared = applyFrameBatch([square, ...changed], square.id, ids, () => {}).slice(1);
    assert.deepEqual(cleared.map(photo => photo.edit), expected.map(photo => photo.edit));
  }
});

test('v32 블록 높이를 지정해 파일 명세 한도를 넘으면 자동 저장과 복사본도 거부하고 기존 작업은 읽는다', async () => {
  let writes = 0;
  const session = brushSession({ saveWorkspace: async () => ++writes });
  const blob = fixturePng();
  const photos: Photo[] = Array.from({ length: 7 }, (_, i) => {
    const id = 'p' + i, src = 'blob:https://app.test/' + id;
    session.register(src, blob);
    session.register(src + '-original', blob);
    const count = 934; // 7 × 934 = 6,538 points in a valid v30 workspace.
    return { id, name: id + '.png', src, ...fixtureSize, original: { src: src + '-original', ...fixtureSize },
      engine: 'lightcraft', metadata: { status: 'missing' }, edit: { frame: 'white', frameWidth: 6, caption: '',
        native: { ...initialNativeSettings(), version: 4, masks: [{ id: 1, enabled: true, invert: false,
          adjust: { exposure: 1, contrast: 0, saturation: 0, amount: 100 }, shape: { kind: 'brush', strokes: [{
            size: .125, feather: 0, flow: 100, density: 100, erase: false,
            points: Array.from({ length: count }, (_, j) => ({ x: .2 + j / (count * 2), y: .5 })) }] } }] } } };
  });
  const design = { layoutRevision: 1, captureBlock: true, logo: 'nikon', fields: ['camera'],
    metadataOverrides: { camera: 'Nikon F5' } } satisfies FrameDesign;
  photos[0].edit.frameDesign = design;
  await session.save(photos, 'p0');
  await session.file(photos, 'p0');
  photos[0].edit.frameDesign = setCaptureBlockHeight(design, 'white', 90);
  assert.equal((await session.capture(photos, 'p0')).snapshot.version, 32);
  for (const action of ['save', 'copy', 'file']) await assert.rejects(session[action](photos, 'p0'), /작업 데이터/);
  assert.equal(writes, 1);
  photos[0].edit.frameDesign = design;
  await session.save(photos, 'p0');
  assert.equal(writes, 1);
});
