import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAdjustments } from '../src/adjustments.ts';
import { applyFrameBatch, previewFrameBatch } from '../src/batchEdit.ts';
import type { Photo } from '../src/editor';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import { designedFrames, frameBackgroundColor, inheritedFrameTextColor, isSocialFrame, validFrameDesign } from '../src/frame-ui/settings.ts';
import type { DesignFrameSettings } from '../src/frame-ui/settings.ts';
import { frameSelectionPatch } from '../src/frame-ui/captureValues.ts';
import { studioOptions, studioPatch } from '../src/frame-ui/studio.ts';
import { validateWorkspaceSnapshot, readWorkspaceFile, writeWorkspaceFile } from '../src/workspaceDocument.ts';
import { fixturePng, fixtureSize } from './fixtures/frameBrushFixture.ts';
import { brushSession } from './helpers/brushSession.ts';

function snapshot(version = 4, native = false): any {
  return { format: 'photoframe-workspace', version, selectedId: 'one', photos: [{
    id: 'one', name: 'source', width: 640, height: 480, demoId: 'mountains',
    ...(version >= 2 ? { engine: native ? 'lightcraft' : 'canvas' } : {}),
    edit: { ...(native ? { native: initialNativeSettings() } : defaultAdjustments), frame: 'white', frameWidth: 6, caption: '' },
    metadata: { status: 'present', camera: 'Canon EOS R6' },
  }] };
}

test('v36 remembers independent frame appearance through switching, saving and reopening', async () => {
  const document = snapshot(34);
  const row = document.photos[0];
  const original: DesignFrameSettings = { ...row.edit, frameWidth: 9, caption: '사진별 지명', filmName: '사진별 필름',
    captionAlign: 'right', frameMargins: { top: 2, right: 3, bottom: 12, left: 4 },
    frameDesign: { basicBackground: 'black', palette: 'strip', author: '작가', metadataOverrides: { iso: 320, camera: '수동값' },
      footerHeights: { white: 12, instant: 6 }, palettePositions: { white: { x: .4, y: .5 } } } };
  row.edit = original;
  const legacyFile = await writeWorkspaceFile(document, new Map());
  const legacy = await readWorkspaceFile(legacyFile);
  assert.deepEqual(await (await writeWorkspaceFile(legacy.snapshot, legacy.assets)).arrayBuffer(), await legacyFile.arrayBuffer());
  assert.equal(legacy.snapshot.photos[0].edit.frameDesign?.studio, undefined);
  assert.equal(legacy.snapshot.photos[0].edit.frameDesign?.frameMemory, undefined);

  function select(edit: DesignFrameSettings, frame: DesignFrameSettings['frame']) {
    return { ...edit, ...frameSelectionPatch(edit, frame) };
  }
  const white = { ...original, ...studioPatch(original, { paperColor: '#070809', paletteCount: 5 }) };
  const instant = select(white, 'instant');
  assert.equal(instant.frameDesign?.palette, undefined);
  assert.equal(instant.frameDesign?.basicBackground, undefined);
  assert.equal(instant.frameMargins, undefined);
  assert.equal(instant.frameWidth, 6);
  assert.deepEqual(studioOptions(instant), {});
  const customized = { ...instant, ...studioPatch(instant, { shadow: false, borderWidth: 0 }) };
  row.edit = select(customized, 'none');
  assert.throws(() => validateWorkspaceSnapshot({ ...document, version: 35 }), /작업 데이터/);
  const file = await writeWorkspaceFile({ ...document, version: 36 }, new Map());
  const reopened = await readWorkspaceFile(file);
  assert.deepEqual(reopened.snapshot, JSON.parse(JSON.stringify({ ...document, version: 36 })));
  const restored = select(reopened.snapshot.photos[0].edit, 'white');
  assert.equal(restored.frameDesign?.palette, 'strip');
  assert.equal(restored.frameDesign?.basicBackground, 'black');
  assert.deepEqual(restored.frameMargins, original.frameMargins);
  assert.equal(restored.frameWidth, 9);
  assert.equal(restored.captionAlign, 'right');
  assert.equal(restored.caption, original.caption);
  assert.equal(restored.filmName, original.filmName);
  assert.equal(restored.frameDesign?.author, original.frameDesign?.author);
  assert.deepEqual(restored.frameDesign?.metadataOverrides, original.frameDesign?.metadataOverrides);
  assert.deepEqual(restored.frameDesign?.footerHeights, original.frameDesign?.footerHeights);
  assert.deepEqual(restored.frameDesign?.palettePositions, original.frameDesign?.palettePositions);
  assert.deepEqual(studioOptions(restored), { paperColor: '#070809', paletteCount: 5 });
  const returned = select(restored, 'instant');
  assert.equal(returned.frameDesign?.palette, undefined);
  assert.deepEqual(studioOptions(returned), { shadow: false, borderWidth: 0 });
  const defaults = snapshot().photos[0].edit;
  for (const frame of ['instant', 'gallery', 'none', 'white'] as const) Object.assign(defaults, frameSelectionPatch(defaults, frame));
  assert.equal(Object.hasOwn(defaults, 'frameDesign'), false);
});

test('v37 round-trips inactive blur text sizes and keeps v36 work readable without rewriting it', async () => {
  const blurTextSizes = { camera: 10, lens: 35.5, film: 150, author: 75, caption: 400, dateTime: 80, settings: 90 };
  for (const native of [false, true]) {
    const document = snapshot(36, native);
    const row = document.photos[0];
    row.edit.frameDesign = { studio: { 'blurred-print': { blur: 30 }, white: { shadow: false } } };
    const oldFile = await writeWorkspaceFile(document, new Map());
    const legacy = await readWorkspaceFile(oldFile);
    assert.deepEqual(legacy.snapshot, document);
    assert.deepEqual(await (await writeWorkspaceFile(legacy.snapshot, legacy.assets)).arrayBuffer(), await oldFile.arrayBuffer());

    row.edit.frameDesign.studio['blurred-print'].blurTextSizes = blurTextSizes;
    assert.throws(() => validateWorkspaceSnapshot(document), /작업 데이터/);
    await assert.rejects(writeWorkspaceFile(document, new Map()), /작업 데이터/);
    document.version = 37;
    const restored = await readWorkspaceFile(await writeWorkspaceFile(document, new Map()));
    assert.deepEqual(restored.snapshot, document);
    const edit = restored.snapshot.photos[0].edit;
    assert.deepEqual(studioOptions(edit), { shadow: false });
    assert.deepEqual(studioOptions({ ...edit, ...frameSelectionPatch(edit, 'blurred-print') }), { blur: 30, blurTextSizes });
  }
});

test('blur text sizes reject other frame keys, invalid values and accessors before saving', () => {
  const accessor = Object.defineProperty({}, 'camera', { enumerable: true, get() { assert.fail('getter invoked'); } });
  const outerAccessor = Object.defineProperty({}, 'blurTextSizes', { enumerable: true, get() { assert.fail('getter invoked'); } });
  const invalid = [undefined, null, {}, [50], { logo: 50 }, { filmName: 50 }, { camera: '50' }, { camera: undefined },
    { camera: NaN }, { camera: Infinity }, { camera: 9.99 }, { camera: 400.01 }, { camera: 50, [Symbol()]: 1 },
    Object.defineProperty({ camera: 50 }, 'lens', { value: 50 }), Object.assign(Object.create({ lens: 40 }), { camera: 50 }), accessor];
  const designMaps = [
    ...invalid.map(blurTextSizes => ({ 'blurred-print': { blurTextSizes } })),
    { 'blurred-print': outerAccessor },
    { 'vertical-band': { blurTextSizes: { camera: 50 } } },
    { white: { blurTextSizes: { camera: 50 } } },
  ];
  for (const studio of designMaps) {
    const document = snapshot(37);
    document.photos[0].edit.frameDesign = { studio };
    assert.equal(validFrameDesign({ studio }), false);
    assert.throws(() => validateWorkspaceSnapshot(document), /작업 데이터/);
  }
  const edit: DesignFrameSettings = { frame: 'blurred-print', frameWidth: 6, caption: '' };
  assert.throws(() => studioPatch(edit, outerAccessor), /세부 옵션/);
  for (const frame of ['none', 'white', 'vertical-band'] as const) {
    assert.throws(() => studioPatch({ ...edit, frame }, { blurTextSizes: { camera: 50 } }), /세부 옵션/);
  }
});

test('Studio saved maps reject invalid keys and descriptors and paper color affects only active automatic ink', () => {
  const accessor = Object.defineProperty({}, 'paperColor', { enumerable: true, get() { assert.fail('getter invoked'); } });
  const malformed = [{ none: { shadow: false } }, { unknown: { shadow: false } }, {}, { white: {} },
    { white: undefined }, { white: { paperColor: '#fff' } }, { white: { paletteCount: 4.5 } }, { white: accessor },
    Object.defineProperty({}, 'white', { enumerable: true, get() { assert.fail('getter invoked'); } })];
  for (const studio of malformed) assert.equal(validFrameDesign({ studio }), false);
  for (const frameMemory of [{}, { none: { frameWidth: 8 } }, { white: {} },
    { white: { design: { author: 'private' } } }, { white: { design: { palette: undefined } } }, { white: { caption: 'private' } }])
    assert.equal(validFrameDesign({ frameMemory }), false);

  const base: DesignFrameSettings = { frame: 'white', frameWidth: 6, caption: '', frameDesign: {
    basicBackground: 'black', studio: { instant: { paperColor: '#ffffff' } },
  } };
  assert.equal(frameBackgroundColor(base), '#151515');
  assert.equal(inheritedFrameTextColor(base), '#f4f4f4');
  for (const [paperColor, expected] of [['#100020', '#ffffff'], ['#f0ebdd', '#202020']]) {
    const custom = { ...base, ...studioPatch(base, { paperColor }) };
    assert.equal(frameBackgroundColor(custom), paperColor);
    assert.equal(inheritedFrameTextColor(custom), expected);
    assert.equal(inheritedFrameTextColor({ ...custom, frameDesign: { ...custom.frameDesign, textColor: '#556677' } }), '#556677');
  }
});

test('v24 round trips independent positions and per-frame groups without changing unedited v1–23 files', async () => {
  const point = { x: 0, y: 1 };
  for (let version = 1; version <= 24; version++) {
    const input = snapshot(version);
    if (version >= 2) {
      const native = snapshot(version, true).photos[0];
      native.id = 'native';
      input.photos.push(native);
    }
    for (const photo of input.photos) {
      if (version >= 17) photo.edit.frameDesign = { footerLayout: { cameraFilmLinked: true } };
      if (version >= 20) photo.edit.frameDesign.decorationPositions = { caption: point, logo: point };
      if (version >= 23) photo.edit.frameDesign.slotPositions = { lens: point };
      if (version === 24) {
        photo.edit.frameDesign.decorationPositions.logo = { ...point, keepReserve: true };
        photo.edit.frameDesign.slotPositions.filmName = { ...point, keepRowSize: true };
        Object.assign(photo.edit.frameDesign.decorationPositions, { author: point, camera: point, film: point });
        photo.edit.frameDesign.moveGroups = { instant: [], white: ['author'], gallery: ['camera', 'film', 'logo'] };
      }
    }
    const file = await writeWorkspaceFile(input, new Map());
    const reopened = await readWorkspaceFile(file);
    assert.deepEqual(reopened.snapshot, input);
    assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
  }
});

test('each v24 field is rejected on its own in v23, including parked settings on either engine', () => {
  const point = { x: 1, y: 0 };
  for (const native of [true, false]) for (const design of [
    { moveGroups: { instant: [] } }, { moveGroups: { white: ['logo'] } }, { slotPositions: { logo: { ...point, keepRowSize: true } } },
    { decorationPositions: { logo: { ...point, keepReserve: true } } },
    ...['author', 'camera', 'film'].map(key => ({ decorationPositions: { [key]: point } })),
  ]) {
    const input = snapshot(24, native);
    input.photos[0].edit.frame = 'none';
    input.photos[0].edit.frameDesign = design;
    assert.deepEqual(validateWorkspaceSnapshot(input), input);
    assert.throws(() => validateWorkspaceSnapshot({ ...input, version: 23 }), /작업 데이터/);
  }
});

test('v23 restores both engines with independent role settings, film strings and tri-state visibility', async () => {
  for (const native of [true, false]) for (const visible of [null, false, true]) {
    const input = snapshot(23, native), edit = input.photos[0].edit;
    edit.frameDesign = { layoutRevision: 1, slotPositions: { filmName: { x: 0, y: 1 }, logo: { x: 1, y: .2 } },
      slotStyles: { settings: { size: 75 }, filmCode: { font: 'windows:맑은 고딕', size: 175 } },
      filmCode: { stock_code: null, frame_number: '007', user_override_visible: visible } };
    const legacy = snapshot(22, !native).photos[0];
    legacy.id = 'old';
    legacy.edit.frameDesign = { footerHeights: { white: 10 } };
    input.photos.push(legacy);
    const loaded = await readWorkspaceFile(await writeWorkspaceFile(validateWorkspaceSnapshot(input), new Map()));
    assert.deepEqual(loaded.snapshot, input);
    for (const [key, value] of Object.entries(edit.frameDesign)) {
      const downgraded = snapshot(22, native);
      downgraded.photos[0].edit.frameDesign = { [key]: value };
      assert.throws(() => validateWorkspaceSnapshot(downgraded), /작업 데이터/);
    }
  }
});

test('v23 refuses malformed roles, coordinates, fonts, tokens and nested accessors', () => {
  const filmCode = { stock_code: 'K', frame_number: '007', user_override_visible: null };
  const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const design of [{ layoutRevision: 0 }, { layoutRevision: 2 }, { layoutRevision: undefined },
    { filmCode: { stock_code: null } }, { filmCode: { ...filmCode, frame_number: 7 } },
    { filmCode: { ...filmCode, stock_code: 'A\nB' } }, { filmCode: { ...filmCode, user_override_visible: 'false' } },
    { slotStyles: { film: { size: 100 } } }, { slotStyles: { logo: { font: 'mono' } } },
    { slotStyles: { camera: { font: 'unknown' } } }, { slotStyles: { filmCode: { size: 176 } } },
    { slotPositions: { lens: { x: -1, y: 0 } } }, { slotPositions: { author: { x: 1 } } },
    { slotPositions: { camera: accessor } }, { slotPositions: { filmCode: { x: NaN, y: 0 } } }]) {
    const input = snapshot(23);
    input.photos[0].edit.frameDesign = design;
    assert.throws(() => validateWorkspaceSnapshot(input), /작업 데이터/);
  }
});

test('legacy designs round trip for Canvas and native v4 with detached fields and capture details', async () => {
  for (const native of [false, true]) for (const frame of designedFrames.filter(frame => frame !== 'magazine' && !isSocialFrame(frame))) {
    const input = snapshot(4, native), p = input.photos[0];
    p.edit.frame = frame;
    p.edit.frameDesign = { background: 'black', fields: ['iso', 'time'], author: '이름', fit: 'cover', positionX: .2 };
    p.metadata.details = { make: 'Canon', model: 'EOS R6', iso: 100, exposureTime: 1 / 125, fNumber: 2.8, focalLength: 50, focalLength35mm: 75, dateTime: '2024:02:29 23:45:06' };
    const validated = validateWorkspaceSnapshot(input);
    assert.deepEqual(validated, input);
    p.edit.frameDesign.fields.push('lens'); p.metadata.details.iso = 800;
    assert.deepEqual(validated.photos[0].edit.frameDesign!.fields, ['iso', 'time']);
    assert.equal(validated.photos[0].metadata!.details!.iso, 100);
    const file = await writeWorkspaceFile(validated, new Map()), reopened = await readWorkspaceFile(file);
    assert.deepEqual(reopened.snapshot, validated);
    assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
  }
});

const v33Edits: Partial<DesignFrameSettings>[] = [
  { frame: 'vertical-band' }, { frame: 'blurred-print' },
  { captionSize: 74 }, { captionSize: 176 },
  { frameDesign: { palette: 'strip' } },
  { frameDesign: { footerHeights: { 'vertical-band': 20 } } },
  { frameDesign: { moveGroups: { 'blurred-print': ['camera'] } } },
  { frameDesign: { captureBlockPositions: { 'vertical-band': { x: .2, y: .8 } } } },
  { frameDesign: { captureBlockHeights: { 'blurred-print': 40 } } },
  { frameDesign: { logoSize: 10 } },
  { frameDesign: { logoSizePercent: 400 } },
  { frameDesign: { basicLogoSizePercent: 201 } },
  { frameDesign: { explicitLogoSizePercent: { white: 49 } } },
  { frameDesign: { slotStyles: { caption: { size: 201 } } } },
  { frameDesign: { footerLayout: { styles: { author: { size: 400 } } } } },
  { frameDesign: { decorationStyles: { caption: { size: 10 } } } },
];

test('작업 v33은 새 프레임과 확장 필드를 양쪽 엔진에서 보존하고 v32 사칭을 거부한다', async () => {
  for (const native of [false, true]) {
    for (const patch of v33Edits) {
      const doc = snapshot(33, native);
      Object.assign(doc.photos[0].edit, patch);
      const restored = await readWorkspaceFile(await writeWorkspaceFile(doc, new Map()));
      assert.deepEqual(restored.snapshot, doc);
      assert.throws(() => validateWorkspaceSnapshot({ ...doc, version: 32 }), /작업 데이터/);
    }
    for (const captionSize of [75, 175]) {
      const old = snapshot(32, native);
      Object.assign(old.photos[0].edit, { captionSize, frameDesign: {
        logoSize: 50, logoSizePercent: 200, slotStyles: { caption: { size: 200 } },
      } });
      const file = await writeWorkspaceFile(old, new Map());
      const restored = await readWorkspaceFile(file);
      assert.deepEqual(restored.snapshot, old);
      assert.deepEqual(await (await writeWorkspaceFile(restored.snapshot, restored.assets)).arrayBuffer(), await file.arrayBuffer());
    }
  }
});

test('작업 v33은 공통 크기 10~400과 팔레트 유형을 검사하고 고정형의 solver 좌표를 거부한다', () => {
  for (const captionSize of [10, 400]) {
    const doc = snapshot(33);
    Object.assign(doc.photos[0].edit, { captionSize, frameDesign: { palette: 'chips' } });
    assert.deepEqual(validateWorkspaceSnapshot(doc), doc);
  }
  for (const patch of [
    ...[9, 401, '100', NaN, Infinity, null].map(captionSize => ({ captionSize })),
    { frameDesign: { palette: undefined } },
    { frameDesign: { palette: '#aabbcc' } },
    { frameDesign: { palette: { type: 'strip', colors: ['#aabbcc'] } } },
    { frameDesign: { regionPositions: { 'vertical-band': { caption: { x: .2, y: .8 } } } } },
  ]) {
    const doc = snapshot(33);
    Object.assign(doc.photos[0].edit, patch);
    assert.throws(() => validateWorkspaceSnapshot(doc), /작업 데이터/);
  }
});

test('자동 저장은 새 기능이 있는 동안에만 작업 v33을 선택한다', async () => {
  const session = brushSession();
  const legacy: Photo = { ...fixtureSize, id: 'legacy', name: '사진', src: 'preview', edit: {
    ...defaultAdjustments, frame: 'white', frameWidth: 6, caption: '문구', captionSize: 175,
    frameDesign: { captureBlockHeights: { white: 40 } },
  } };
  session.register(legacy.src, fixturePng());
  const basePhoto: Photo = { ...legacy, id: 'current', edit: { ...legacy.edit, frameDesign: undefined } };
  const capture = async (photo: Photo) => (await session.capture([legacy, photo], photo.id)).snapshot;
  const old = await capture(basePhoto);
  assert.equal(old.version, 32);
  for (const patch of v33Edits) {
    const photo = { ...basePhoto, edit: { ...basePhoto.edit, ...patch } };
    session.preflightEdits([legacy, photo], photo.id);
    const doc = await capture(photo);
    assert.equal(doc.version, 33);
    assert.deepEqual(doc.photos[0], old.photos[0]);
    assert.deepEqual(doc.photos[1].edit.frameDesign, photo.edit.frameDesign);
  }
  const invalidSize = { valueOf() { assert.fail('공통 크기를 숫자로 변환했다'); } };
  const malformed = { ...basePhoto, edit: { ...basePhoto.edit, captionSize: invalidSize as unknown as number } };
  assert.throws(() => session.preflightEdits([legacy, malformed], malformed.id), /작업 데이터/);
  assert.deepEqual(await capture(basePhoto), old);
});

test('작업 v34는 팔레트가 꺼져 있어도 사진별 팔레트와 소셜 프레임 좌표를 보존한다', async () => {
  const start = { x: 0, y: 1 }, end = { x: 1, y: 0 };
  const input = snapshot(34), canvas = input.photos[0], native = snapshot(34, true).photos[0];
  native.id = 'native';
  input.photos.push(native);
  canvas.edit.frame = 'none';
  canvas.edit.frameDesign = { palettePositions: { white: start, 'vertical-band': end },
    socialPositions: { 'vertical-band': { camera: start, lens: end, filmName: start, settings: end,
      dateTime: start, author: end, caption: start, logo: end }, 'blurred-print': { caption: end } } };
  native.edit.frame = 'vertical-band';
  native.edit.frameDesign = { palettePositions: { 'vertical-band': start }, socialPositions: { 'vertical-band': { camera: end } } };
  const file = await writeWorkspaceFile(input, new Map());
  assert.deepEqual((await readWorkspaceFile(file)).snapshot, input);
  for (const design of [{ palettePositions: canvas.edit.frameDesign.palettePositions }, { socialPositions: canvas.edit.frameDesign.socialPositions }]) {
    const old = snapshot(33);
    old.photos[0].edit.frameDesign = design;
    assert.throws(() => validateWorkspaceSnapshot(old), /작업 데이터/);
  }
});

test('작업 v34는 잘못된 키와 좌표 및 기존 배치 맵의 팔레트를 거부한다', () => {
  const point = { x: .2, y: .8 };
  const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { assert.fail('좌표 접근자를 실행했다'); } });
  for (const design of [
    { palettePositions: undefined }, { palettePositions: {} }, { palettePositions: { none: point } },
    { palettePositions: { white: { x: -1, y: 0 } } }, { palettePositions: { white: { x: 0, y: Infinity } } },
    { palettePositions: { white: { x: 0 } } }, { palettePositions: { white: { ...point, keepReserve: true } } },
    { palettePositions: { white: accessor } },
    { socialPositions: undefined }, { socialPositions: {} }, { socialPositions: { white: { camera: point } } },
    { socialPositions: { 'vertical-band': {} } }, { socialPositions: { 'vertical-band': { filmCode: point } } },
    { socialPositions: { 'vertical-band': { palette: point } } },
    { socialPositions: { 'blurred-print': { film: point } } },
    { socialPositions: { 'blurred-print': { logo: { x: 1.1, y: .8 } } } },
    { moveGroups: { white: ['palette'] } }, { footerLayout: { positions: { palette: point } } },
    { decorationPositions: { palette: point } }, { slotPositions: { palette: point } },
    { regionPositions: { magazine: { palette: point } } },
  ]) {
    const doc = snapshot(34);
    doc.photos[0].edit.frameDesign = design;
    assert.throws(() => validateWorkspaceSnapshot(doc), /작업 데이터/);
  }
});

test('자동 저장은 어느 사진에든 새 좌표가 있을 때만 작업 v34를 선택한다', async () => {
  const session = brushSession();
  const previous: Photo = { ...fixtureSize, id: 'legacy', name: '사진', src: 'preview', edit: {
    ...defaultAdjustments, frame: 'vertical-band', frameWidth: 6, caption: '',
  } };
  session.register(previous.src, fixturePng());
  const other: Photo = { ...previous, id: 'current', edit: { ...previous.edit, frame: 'none' } };
  const capture = async (photo: Photo) => (await session.capture([previous, photo], previous.id)).snapshot;
  const baseline = await capture(other);
  assert.equal(baseline.version, 33);
  const point = { x: .3, y: .9 };
  for (const frameDesign of [{ palettePositions: { white: point } }, { socialPositions: { 'blurred-print': { caption: point } } }]) {
    const photo: Photo = { ...other, edit: { ...other.edit, frameDesign } };
    session.preflightEdits([previous, photo], previous.id);
    const doc = await capture(photo);
    assert.equal(doc.version, 34);
    assert.deepEqual(doc.photos[0], baseline.photos[0]);
    assert.deepEqual(doc.photos[1].edit.frameDesign, frameDesign);
  }
  assert.deepEqual(await capture(other), baseline);
});

test('일괄 복사 미리보기와 적용에서 팔레트 유형을 전달하거나 해제한다', () => {
  const canvas: Photo = { ...fixtureSize, id: 'canvas', name: '사진', src: 'preview', edit: {
    ...defaultAdjustments, brightness: 23, frame: 'white', frameWidth: 6, caption: '서울', filmName: 'Portra',
    frameDesign: { metadataOverrides: { camera: 'M6', iso: 100 }, author: '작가' },
  } };
  const native: Photo = { ...canvas, id: 'native', engine: 'lightcraft', edit: {
    native: initialNativeSettings(), frame: 'white', frameWidth: 6, caption: '부산', filmName: 'Gold',
    frameDesign: { metadataOverrides: { lens: '50mm' } },
  } };
  const source: Photo = { ...canvas, id: 'source', edit: {
    ...canvas.edit, frame: 'vertical-band', caption: '기준 사진', captionSize: 400, frameDesign: { palette: 'chips' },
  } };
  const targets = [canvas, native], ids = targets.map(photo => photo.id);
  for (const includeRoll of [false, true]) {
    const changed = applyFrameBatch([source, ...targets], source.id, ids, () => {}, includeRoll).slice(1);
    assert.deepEqual(previewFrameBatch(source, targets, includeRoll).map(photo => photo.edit), changed.map(photo => photo.edit));
    for (const [index, photo] of changed.entries()) {
      assert.equal(photo.edit.frame, 'vertical-band');
      assert.equal(photo.edit.captionSize, 400);
      assert.equal(photo.edit.frameDesign?.palette, 'chips');
      assert.equal(photo.edit.caption, targets[index].edit.caption);
      assert.deepEqual(photo.edit.frameDesign?.metadataOverrides, targets[index].edit.frameDesign?.metadataOverrides);
    }
    const [changedCanvas, changedNative] = changed;
    assert.notEqual(changedCanvas.engine, 'lightcraft');
    assert.equal(changedCanvas.edit.brightness, 23);
    assert.equal(changedNative.engine, 'lightcraft');
    assert.equal(changedNative.edit.native, native.edit.native);
    if (!includeRoll) assert.deepEqual(changed.map(photo => photo.edit.filmName), ['Portra', 'Gold']);
    const cleared = { ...source, edit: { ...source.edit, frameDesign: {} } };
    const reset = applyFrameBatch([cleared, ...changed], cleared.id, ids, () => {}, includeRoll).slice(1);
    assert.ok(reset.every(photo => !Object.hasOwn(photo.edit.frameDesign!, 'palette')));
  }
});

test('workspace v26 round trips magazine and active or parked region positions without reinterpreting v25 data', async () => {
  const point = { x: 0, y: 1 };
  for (const native of [false, true]) {
    const prior = snapshot(25, native);
    prior.photos[0].edit.frameDesign = { slotPositions: { lens: { ...point, keepRowSize: true } }, footerHeights: { white: 9 } };
    assert.deepEqual((await readWorkspaceFile(await writeWorkspaceFile(prior, new Map()))).snapshot, prior);
    for (const [frame, additions] of [
      ['magazine', {}],
      ['white', { regionPositions: { white: { caption: point }, magazine: { author: point } } }],
      ['none', { regionPositions: { 'split-signature': { filmName: point } } }],
      ['none', { moveGroups: { magazine: ['author'] } }],
    ] as const) {
      const input = structuredClone(prior);
      Object.assign(input.photos[0].edit, { frame, frameDesign: { ...prior.photos[0].edit.frameDesign, ...additions } });
      assert.throws(() => validateWorkspaceSnapshot(input), /작업 데이터/);
      input.version = 26;
      const file = await writeWorkspaceFile(input, new Map());
      assert.deepEqual((await readWorkspaceFile(file)).snapshot, input);
    }
  }
});

test('workspace v26 rejects malformed region positions and magazine footer heights', () => {
  const point = { x: .3, y: 1 };
  const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const design of [
    { regionPositions: {} }, { regionPositions: { white: {} } }, { regionPositions: { 'instax-mini': { logo: point } } },
    { regionPositions: { magazine: { film: point } } }, { regionPositions: { magazine: { author: accessor } } },
    { regionPositions: { magazine: { caption: { ...point, keepRowSize: true } } } },
    { regionPositions: { white: { caption: { ...point, x: -1 } } } }, { footerHeights: { magazine: 10 } },
  ]) {
    const input = snapshot(26);
    input.photos[0].edit.frameDesign = design;
    assert.throws(() => validateWorkspaceSnapshot(input), /작업 데이터/);
  }
});

test('v5 preserves typed edits and explicit clears without modifying capture metadata', async () => {
  for (const native of [false, true]) {
    const input = snapshot(5, native), { edit, metadata } = input.photos[0];
    edit.frame = 'gallery';
    edit.filmName = 'Portra 400';
    edit.frameDesign = { fields: ['camera', 'film'], cameraLabel: 'Legacy', metadataOverrides: {
      camera: '', lens: 'Manual', iso: null, aperture: 2.8, shutter: .008, focalLength: 50, focalLength35mm: 75, date: '', time: '03:02:01',
    } };
    metadata.details = { iso: 125, focalLength: 33, dateTime: '2024:02:29 23:45:06' };
    const original = structuredClone(input), validated = validateWorkspaceSnapshot(input);
    edit.frameDesign.metadataOverrides.iso = 800;
    assert.deepEqual(input.photos[0].metadata, original.photos[0].metadata);
    const loaded = await readWorkspaceFile(await writeWorkspaceFile(validated, new Map()));
    assert.deepEqual(loaded.snapshot, original);
  }
});

test('v4 rejects v5 keys and film; v5 rejects malformed overrides, fields and getter traps', () => {
  for (const design of [{ metadataOverrides: {} }, { metadataOverrides: undefined }, { fields: ['film'] }]) {
    const old = snapshot(4); old.photos[0].edit.frameDesign = design;
    assert.throws(() => validateWorkspaceSnapshot(old));
  }
  for (const overrides of [null, undefined, { iso: undefined }, { iso: '125' }, { iso: .5 }, { camera: '\u200b' },
    { date: '2023-02-29' }, { time: '12:00Z' }, { focalLength35mm: 1e9 + 1 }, { unknown: 1 }, Object.create({ iso: 100 }),
    Object.defineProperty({}, 'iso', { enumerable: true, get() { assert.fail('getter invoked'); } })]) {
    const malformed = snapshot(5); malformed.photos[0].edit.frameDesign = { metadataOverrides: overrides };
    assert.throws(() => validateWorkspaceSnapshot(malformed), /작업 데이터/);
  }
  for (const fields of [['film', 'film'], new Array(1), Object.defineProperty(['film'], '0', {
    get() { assert.fail('array getter invoked'); },
  })]) {
    const malformed = snapshot(5); malformed.photos[0].edit.frameDesign = { fields };
    assert.throws(() => validateWorkspaceSnapshot(malformed), /작업 데이터/);
  }
});

test('v1-v3 keep strict keys and enums, rejecting every new frame, frameDesign and details', () => {
  for (const version of [1, 2, 3]) for (const native of version === 1 ? [false] : [false, true]) {
    const old = snapshot(version, native);
    assert.equal(JSON.stringify(validateWorkspaceSnapshot(old)), JSON.stringify(old));
    for (const frame of designedFrames) {
      const input = structuredClone(old); input.photos[0].edit.frame = frame;
      assert.throws(() => validateWorkspaceSnapshot(input));
    }
    for (const value of [{}, undefined, { fields: ['iso'] }]) {
      const input = structuredClone(old); input.photos[0].edit.frameDesign = value;
      assert.throws(() => validateWorkspaceSnapshot(input));
    }
    for (const value of [{}, undefined, { iso: 100 }]) {
      const input = structuredClone(old); input.photos[0].metadata.details = value;
      assert.throws(() => validateWorkspaceSnapshot(input));
    }
  }
});

test('v4 validates nested designs and EXIF, rejecting unsafe data before getters run', () => {
  for (const design of [{ logo: 'https://host/logo.svg' }, { fields: ['iso', 'iso'] }, { positionX: 1.1 }, { logoSize: NaN }, { author: 'bad\u0000' }, { unknown: 1 }, []]) {
    const input = snapshot(); input.photos[0].edit.frameDesign = design;
    assert.throws(() => validateWorkspaceSnapshot(input));
  }
  for (const details of [{ iso: 1.5 }, { focalLength35mm: 0 }, { dateTime: '2023:02:29 00:00:00' }, { model: 'bad\u0001' }, { url: 'https://host' }, []]) {
    const input = snapshot(); input.photos[0].metadata.details = details;
    assert.throws(() => validateWorkspaceSnapshot(input));
  }
  let reads = 0;
  for (const field of ['frameDesign', 'details']) {
    const input = snapshot(), object = field === 'frameDesign' ? input.photos[0].edit : input.photos[0].metadata;
    Object.defineProperty(object, field, { enumerable: true, get() { reads++; return {}; } });
    assert.throws(() => validateWorkspaceSnapshot(input));
  }
  const prototype = snapshot(); prototype.photos[0].edit.frameDesign = Object.create({ logo: 'canon' });
  assert.throws(() => validateWorkspaceSnapshot(prototype));
  const symbol = snapshot(); symbol.photos[0].metadata.details = { [Symbol('secret')]: 'hidden' };
  assert.throws(() => validateWorkspaceSnapshot(symbol));
  assert.equal(reads, 0);
});

test('v13 stores scanner review, opt-in capture and explicit frame positions without accepting them in v12', async () => {
  const input = snapshot(13, true), photo = input.photos[0];
  photo.metadata = { status: 'present', camera: 'Nikon COOLSCAN', review: 'scanner' };
  photo.edit.frameDesign = { basicCapture: true, acceptScannerExif: true, textPositionX: 0.25, logoSizePercent: 150 };
  const doc = validateWorkspaceSnapshot(input);
  assert.deepEqual((await readWorkspaceFile(await writeWorkspaceFile(doc, new Map()))).snapshot, input);
  for (const mutate of [
    (row: typeof photo) => { row.edit.frameDesign = {}; },
    (row: typeof photo) => { delete row.metadata.review; },
  ]) {
    const old = structuredClone(input);
    old.version = 12;
    mutate(old.photos[0]);
    assert.throws(() => validateWorkspaceSnapshot(old));
  }
  const malformed = structuredClone(input);
  malformed.photos[0].metadata.status = 'missing';
  assert.throws(() => validateWorkspaceSnapshot(malformed));
});

test('v15 round-trips active and parked legacy footer layouts, including an empty object', async () => {
  for (const native of [false, true]) {
    const input = snapshot(15, native), { edit } = input.photos[0];
    edit.frame = native ? 'white' : 'split-signature';
    edit.frameDesign = { footerLayout: native ? {} : {
      positions: { capture: { x: 0, y: 1 }, logo: { x: .8, y: .2 } },
      styles: { camera: { font: 'windows:맑은 고딕', size: 75 }, dateTime: { size: 175 } },
    } };
    const validated = validateWorkspaceSnapshot(input);
    assert.notEqual(validated.photos[0].edit.frameDesign?.footerLayout, edit.frameDesign.footerLayout);
    const reopened = await readWorkspaceFile(await writeWorkspaceFile(validated, new Map()));
    assert.deepEqual(reopened.snapshot, input);
  }
});

test('v16 round-trips tagged active and parked layouts alongside a legacy empty layout', async () => {
  const input = snapshot(16);
  const active = input.photos[0];
  active.edit.frame = 'split-signature';
  active.edit.frameDesign = { footerLayout: { base: 'template', positions: { logo: { x: .2, y: .8 } } } };
  const parked = snapshot(16, true).photos[0];
  parked.id = 'parked';
  parked.edit.frameDesign = { footerLayout: { base: 'template', styles: { author: { font: 'serif', size: 125 } } } };
  const legacy = snapshot(15).photos[0];
  legacy.id = 'legacy';
  legacy.edit.frame = 'split-signature';
  legacy.edit.frameDesign = { footerLayout: {} };
  input.photos.push(parked, legacy);

  const validated = validateWorkspaceSnapshot(input);
  assert.notEqual(validated.photos[0].edit.frameDesign?.footerLayout?.positions?.logo,
    active.edit.frameDesign.footerLayout.positions.logo);
  assert.deepEqual((await readWorkspaceFile(await writeWorkspaceFile(validated, new Map()))).snapshot, input);
  for (const photo of [active, parked]) {
    assert.throws(() => validateWorkspaceSnapshot({ ...input, version: 15, selectedId: photo.id, photos: [photo] }), /작업 데이터/);
  }
});

test('v17 round-trips new capture layout fields with tagged and empty layouts', async () => {
  const input = snapshot(17);
  const active = input.photos[0];
  active.edit.frame = 'split-signature';
  active.edit.frameDesign = { footerLayout: { cameraFilmLinked: true, positions: {
    camera: { x: 0, y: .9 }, film: { x: .1, y: .8 }, captureDetails: { x: .2, y: .7 },
  } } };
  const parked = snapshot(16, true).photos[0];
  parked.id = 'parked';
  parked.edit.frameDesign = { footerLayout: { base: 'template' } };
  const legacy = snapshot(15).photos[0];
  legacy.id = 'legacy';
  legacy.edit.frameDesign = { footerLayout: {} };
  input.photos.push(parked, legacy);

  const validated = validateWorkspaceSnapshot(input);
  assert.notEqual(validated.photos[0].edit.frameDesign?.footerLayout?.positions?.camera,
    active.edit.frameDesign.footerLayout.positions.camera);
  assert.deepEqual((await readWorkspaceFile(await writeWorkspaceFile(validated, new Map()))).snapshot, input);
  for (const version of [15, 16]) {
    assert.throws(() => validateWorkspaceSnapshot({ ...input, version }), /작업 데이터/);
  }
});

test('legacy snapshots stay valid and every pre-v15 version rejects footerLayout', () => {
  for (let version = 1; version <= 14; version++) {
    const old = snapshot(version);
    if (version >= 4) old.photos[0].edit.frameDesign = { footerHeight: 12 };
    assert.deepEqual(validateWorkspaceSnapshot(old), old);
    for (const footerLayout of [{}, undefined]) {
      const edit = old.photos[0].edit;
      edit.frameDesign = { ...edit.frameDesign, footerLayout };
      assert.throws(() => validateWorkspaceSnapshot(old), /작업 데이터/);
    }
  }
});

test('v17 rejects malformed footer data before reading properties', () => {
  const accessor = (key: string) => Object.defineProperty({}, key, { enumerable: true, get() { assert.fail('getter invoked'); } });
  const badLayouts = [undefined, null, { positions: [] }, { positions: { unknown: { x: 0, y: 1 } } },
    { positions: { logo: { x: 0 } } }, { positions: { logo: { x: 0, y: 1.01 } } },
    { styles: { logo: { size: 100 } } }, { styles: { caption: { size: 74 } } },
    { styles: { author: { font: 'windows: invalid' } } }, { styles: { author: { font: undefined } } },
    { styles: { author: { text: 'private' } } }, { positions: { logo: Object.create({ x: 0, y: 0 }) } },
    { base: null }, { base: undefined }, { base: 'legacy' }, accessor('base'),
    { cameraFilmLinked: false }, { cameraFilmLinked: undefined }, accessor('cameraFilmLinked'), accessor('positions'),
    { positions: accessor('film') }, { positions: { captureDetails: accessor('x') } },
    { styles: { camera: Object.defineProperty({}, 'font', {
      enumerable: true, get() { assert.fail('getter invoked'); },
    }) } }];
  for (const footerLayout of badLayouts) {
    const input = snapshot(17);
    input.photos[0].edit.frameDesign = { footerLayout };
    assert.throws(() => validateWorkspaceSnapshot(input), /작업 데이터/);
  }
});
