import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import * as editor from '../src/editor.ts';
import type { Photo } from '../src/editor';
import { validFrameOutput } from '../src/frame-ui/output.ts';
import type { FrameOutput } from '../src/frame-ui/output';
import * as imagePreflight from '../src/imagePreflight.ts';
import * as imageFormat from '../src/imageFormat.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import * as documents from '../src/workspaceDocument.ts';
import * as frameText from '../src/frameText.ts';
import * as frameSettings from '../src/frame-ui/settings.ts';
import { readPortableWorkspace, writeWorkspacePng } from '../src/workspacePng.ts';
import { applyFilmLook, ektar100, gold200, portra400 } from '../src/filmLook.ts';
import { applyCaptureBatch, applyFrameBatch, previewFrameBatch, travelPhotoHistory } from '../src/batchEdit.ts';

const ratio = { mode: 'ratio', width: 4, height: 5 } satisfies FrameOutput;
const print = { mode: 'print', widthMm: 152.4, heightMm: 101.6, dpi: 300 } satisfies FrameOutput;
const caption = '빛이 머문 오후 👩‍📷';
const filmName = '필름 👩‍🔬';
const working = readFileSync(new URL('./fixtures/base.png', import.meta.url));
const original = readFileSync(new URL('./fixtures/base.jpg', import.meta.url));
const originalSize = imagePreflight.encodedDimensions(original);

function loadSession() {
  const code = ts.transpileModule(readFileSync(new URL('../src/workspaceSession.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const deps: Record<string, unknown> = {
    './editor': editor, './desktopIO': { isDesktop: () => false }, './workspaceSaveQueue': { WorkspaceSaveQueue: class {} },
    './workspaceStorage': {}, './externalLut.ts': {}, './workspaceDocument': documents, './imagePreflight': imagePreflight, './imageFormat.ts': imageFormat,
    './frameText.ts': frameText, './frame-ui/settings.ts': frameSettings, './nativeSettings': { initialNativeSettings },
  };
  const module = { exports: {} };
  compileFunction(code, ['require', 'module', 'exports', 'location', 'createImageBitmap'])((id: string) => {
    assert.ok(Object.hasOwn(deps, id), id); return deps[id];
  }, module, module.exports, { search: '' }, async (blob: Blob) => ({
    ...imagePreflight.encodedDimensions(new Uint8Array(await blob.arrayBuffer())), close() {},
  }));
  return module.exports as typeof import('../src/workspaceSession');
}

function photos(): [Extract<Photo, { engine?: 'canvas' }>, Extract<Photo, { engine: 'lightcraft' }>] {
  const common = { ...imagePreflight.encodedDimensions(working), src: 'working', original: { src: 'original', ...originalSize } };
  const frame = { frame: 'white', frameWidth: 6, caption, filmName } as const;
  return [
    { ...common, id: 'canvas', name: '보정 사진 👩‍📷.jpg', engine: 'canvas', edit: { ...editor.initialEdit, ...frame, exposure: 1.25 } },
    { ...common, id: 'native', name: '원본 사진.jpg', engine: 'lightcraft', edit: { ...frame,
      native: { ...initialNativeSettings(), controls: { 'light.exposure': -0.75 } } } },
  ];
}

function register(session: ReturnType<typeof loadSession>['workspaceSession']) {
  session.register('working', new Blob([working], { type: 'image/png' }));
  session.register('original', new Blob([original], { type: 'image/jpeg' }));
}

test('photo fit requires v14 and removing it restores the existing v13 work bytes', async () => {
  const { workspaceSession } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  native.edit.frame = 'instax-wide';
  native.edit.frameDesign = { textPositionX: .3 };
  const rows = [canvas, native];
  const original = await workspaceSession.file(rows, canvas.id);
  assert.equal((await documents.readWorkspaceFile(original)).snapshot.version, 13);

  native.edit.frameDesign.fit = 'photo';
  const updated = await documents.readWorkspaceFile(await workspaceSession.file(rows, canvas.id));
  assert.equal(updated.snapshot.version, 14);
  assert.deepEqual(updated.snapshot.photos[1].edit.frameDesign, { textPositionX: .3, fit: 'photo' });
  assert.throws(() => documents.validateWorkspaceSnapshot({ ...updated.snapshot, version: 13 }));
  delete native.edit.frameDesign.fit;
  assert.deepEqual(await (await workspaceSession.file(rows, canvas.id)).arrayBuffer(), await original.arrayBuffer());
});

test('work files and editable PNGs restore active and parked v25 text weights on both engines', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  const slots: frameSettings.SlotStyle = { font: 'mono', size: 110 };
  const footer: frameSettings.SlotStyle = { size: 120 };
  canvas.edit.frameDesign = { layoutRevision: 1, slotStyles: { caption: slots }, moveGroups: { white: [] } };
  native.edit.frameDesign = { footerLayout: { base: 'template', styles: { caption: footer } } };
  const rows = [canvas, native], cover = new Blob([working], { type: 'image/png' });

  for (const parked of [false, true]) {
    canvas.edit.frame = parked ? 'none' : 'white';
    native.edit.frame = parked ? 'gallery' : 'split-signature';
    const baseline = await workspaceSession.file(rows, native.id);
    assert.equal((await documents.readWorkspaceFile(baseline)).snapshot.version, 24);
    for (const [style, weight] of [[slots, 400], [footer, 700]] as const) {
      style.weight = weight;
      const file = await workspaceSession.file(rows, native.id);
      const { snapshot } = await documents.readWorkspaceFile(file);
      assert.equal(snapshot.version, 25);
      assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: 24 }), /작업 데이터/);

      const png = await writeWorkspacePng(cover, file, snapshot);
      const raw = Buffer.from(await file.arrayBuffer());
      const versionOffset = raw.indexOf('"version":25');
      assert.ok(versionOffset >= 12);
      raw.write('"version":24', versionOffset, 'ascii');
      const downgraded = new Blob([raw]);
      await assert.rejects(readPortableWorkspace(downgraded), /작업 데이터/);
      await assert.rejects(readPortableWorkspace(await writeWorkspacePng(cover, downgraded, snapshot)), /작업 데이터/);
      for (const input of [file, png]) {
        const { document } = await readPortableWorkspace(input);
        const restored = await restorePhotos(document, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
        try {
          assert.equal(restored.selectedId, native.id);
          assert.deepEqual(restored.photos.map(photo => photo.edit), rows.map(photo => photo.edit));
          const asset = restored.assets.get(restored.photos[1].original!.src)!;
          assert.deepEqual(Buffer.from(await (await asset.blob).arrayBuffer()), original);
        } finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
      }
      delete style.weight;
      assert.deepEqual(await (await workspaceSession.file(rows, native.id)).arrayBuffer(), await baseline.arrayBuffer());
    }
  }
});

test('a mixed Canvas and LightCraft work file uses v18 only with rounded corners and returns to the exact v17 bytes', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  canvas.edit.frameDesign = { author: 'Canvas 사진' };
  native.edit.frame = 'split-signature';
  native.edit.frameDesign = { footerLayout: { cameraFilmLinked: true }, metadataOverrides: { lens: '50mm' } };
  native.edit.frameOutput = print;
  const rows = [canvas, native] as const;
  const baseline = await workspaceSession.file([...rows], native.id);
  assert.equal((await documents.readWorkspaceFile(baseline)).snapshot.version, 17);

  for (const [index, photo] of rows.entries()) {
    photo.edit.frameDesign!.roundedCorners = true;
    const reopened = await documents.readWorkspaceFile(await workspaceSession.file([...rows], native.id));
    assert.equal(reopened.snapshot.version, 18);
    assert.deepEqual(reopened.snapshot.photos.map(row => row.edit), rows.map(row => row.edit));
    assert.throws(() => documents.validateWorkspaceSnapshot({ ...reopened.snapshot, version: 17 }), /작업 데이터/);
    const restored = await restorePhotos(reopened, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
    try {
      assert.equal(restored.selectedId, native.id);
      assert.deepEqual(restored.photos.map(row => row.edit.frameDesign?.roundedCorners),
        index === 0 ? [true, undefined] : [undefined, true]);
      assert.deepEqual(restored.photos.map(row => row.edit), rows.map(row => row.edit));
    } finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
    delete photo.edit.frameDesign!.roundedCorners;
  }
  assert.deepEqual(await (await workspaceSession.file([...rows], native.id)).arrayBuffer(), await baseline.arrayBuffer());

  const accessor = Object.defineProperty({}, 'roundedCorners', { enumerable: true, get() { assert.fail('getter invoked'); } });
  for (const frameDesign of [{ roundedCorners: false }, { roundedCorners: undefined }, { roundedCorners: 'true' }, accessor]) {
    canvas.edit.frameDesign = frameDesign as frameSettings.FrameDesign;
    assert.throws(() => workspaceSession.preflightEdits([...rows], native.id), /작업 데이터/);
    const snapshot = (await documents.readWorkspaceFile(baseline)).snapshot;
    snapshot.photos[0].edit.frameDesign = canvas.edit.frameDesign;
    assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: 18 }), /작업 데이터/);
  }
});

test('extended element sizes require v27 on both engines and restore from workspace PNG', async () => {
  const { workspaceSession } = loadSession();
  register(workspaceSession);
  const rows = photos();
  const cover = new Blob([working], { type: 'image/png' });
  const baseline = await workspaceSession.file(rows, rows[0].id);
  for (const row of rows) {
    for (const design of [{ slotStyles: { filmCode: { size: 50 } } }, { footerLayout: { styles: { caption: { size: 200 } } } },
      { logoSize: 200 }, { logoSizePercent: 151 }, { basicLogoSizePercent: 150.5 }] satisfies frameSettings.FrameDesign[]) {
      row.edit.frameDesign = design;
      const file = await workspaceSession.file(rows, row.id);
      const { snapshot } = await documents.readWorkspaceFile(file);
      assert.equal(snapshot.version, 27);
      assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: 26 }), /작업 데이터/);
      const { document } = await readPortableWorkspace(await writeWorkspacePng(cover, file, snapshot));
      assert.deepEqual(document.snapshot.photos.find(p => p.id === row.id)!.edit, row.edit);
    }
    delete row.edit.frameDesign;
  }
  assert.deepEqual(await (await workspaceSession.file(rows, rows[0].id)).arrayBuffer(), await baseline.arrayBuffer());
});

test('explicit ratio and print colors use v27 and round-trip through portable PNG on each engine', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const rows = photos(), selected = rows[1].id;
  const cover = new Blob([working], { type: 'image/png' });
  for (const row of rows) {
    for (const dimensions of [ratio, print]) {
      row.edit.frameOutput = dimensions;
      const baseline = await workspaceSession.file(rows, selected);
      assert.equal((await documents.readWorkspaceFile(baseline)).snapshot.version, 8);
      for (const colors of [{ color: '#000000' }, { borderColor: '#ffAA00' }, { color: '#112233', borderColor: '#445566' }]) {
        row.edit.frameOutput = { ...dimensions, ...colors };
        const file = await workspaceSession.file(rows, selected);
        const { snapshot } = await documents.readWorkspaceFile(file);
        assert.equal(snapshot.version, 27);
        assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: 26 }), /작업 데이터/);
        const { document } = await readPortableWorkspace(await writeWorkspacePng(cover, file, snapshot));
        const restored = await restorePhotos(document, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
        try {
          assert.deepEqual(restored.photos.map(p => p.edit), rows.map(p => p.edit));
          assert.equal(restored.selectedId, selected);
        } finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
      }
      row.edit.frameOutput = dimensions;
      assert.deepEqual(await (await workspaceSession.file(rows, selected)).arrayBuffer(), await baseline.arrayBuffer());
    }
    delete row.edit.frameOutput;
  }
});

for (const version of [30, 31, 32] as const) test(`capture block round-trips the editable PNG in version ${version}`, async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const rows = photos(), selected = rows[0].id;
  rows[0].edit.frameDesign = { captureBlock: true, ...(version >= 31 && { captureBlockPositions: { gallery: { x: .25, y: .75 } } }),
    ...(version === 32 && { captureBlockHeights: { gallery: 85 } }) };
  const file = await workspaceSession.file(rows, selected);
  const { snapshot } = await documents.readWorkspaceFile(file);
  assert.equal(snapshot.version, version);
  assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: version - 1 }), /작업 데이터/);
  const png = await writeWorkspacePng(new Blob([working], { type: 'image/png' }), file, snapshot);
  const restored = await restorePhotos((await readPortableWorkspace(png)).document, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
  try { assert.deepEqual(restored.photos.map(p => p.edit.frameDesign), rows.map(p => p.edit.frameDesign)); }
  finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
});

test('explicit logo size and each role color map independently require v29 and restore exactly', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  for (const design of [{ explicitLogoSizePercent: { magazine: 185 } }, { slotStyles: { caption: { color: '#c81f47' } } },
    { footerLayout: { styles: { author: { color: '#234567' } } } }, { decorationStyles: { film: { color: '#37926e' } } }]) {
    const rows = photos();
    rows[0].edit.frameDesign = design;
    const doc = await documents.readWorkspaceFile(await workspaceSession.file(rows, rows[0].id));
    assert.equal(doc.snapshot.version, 29);
    assert.throws(() => documents.validateWorkspaceSnapshot({ ...doc.snapshot, version: 28 }), /작업 데이터/);
    const restored = await restorePhotos(doc, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
    try { assert.deepEqual(restored.photos[0].edit.frameDesign, design); }
    finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
  }
});

test('basic background alone requests v28 and restores each photo with its own selected color', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const rows = photos();
  rows[0].edit.frame = 'white';
  rows[0].edit.frameDesign = { background: 'white', basicBackground: 'black' };
  rows[1].edit.frame = 'instant';
  rows[1].edit.frameDesign = { basicBackground: 'ivory' };
  const file = await workspaceSession.file(rows, rows[0].id);
  const { snapshot } = await documents.readWorkspaceFile(file);
  assert.equal(snapshot.version, 28);
  assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: 27 }), /작업 데이터/);
  const restored = await restorePhotos(await documents.readWorkspaceFile(file), async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
  try { assert.deepEqual(restored.photos.map(photo => photo.edit.frameDesign), rows.map(row => row.edit.frameDesign)); }
  finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
});

test('photo-anchored output alone requests v28 and round-trips work files and editable PNGs', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const rows = photos(), selected = rows[0].id;
  const cover = new Blob([working], { type: 'image/png' });
  rows[0].edit.frame = 'magazine';
  // A frame switch can leave the receiving photo's output setting parked.
  rows[1].edit.frame = 'white';
  for (const row of rows) {
    for (const [dimensions, version] of [[ratio, 26], [{ ...print, color: '#aabbcc' }, 27]] as const) {
      row.edit.frameOutput = dimensions;
      const baseline = await workspaceSession.file(rows, selected);
      assert.equal((await documents.readWorkspaceFile(baseline)).snapshot.version, version);

      row.edit.frameOutput = { ...dimensions, coverAnchor: 'photo' };
      workspaceSession.preflightEdits(rows, selected);
      const file = await workspaceSession.file(rows, selected);
      const { snapshot } = await documents.readWorkspaceFile(file);
      assert.equal(snapshot.version, 28);
      assert.deepEqual(snapshot.photos.map(photo => photo.edit.frameOutput), rows.map(photo => photo.edit.frameOutput));
      assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: 27 }), /작업 데이터/);
      const invalid = structuredClone(snapshot);
      Object.assign(invalid.photos.find(photo => photo.id === row.id)!.edit.frameOutput!, { coverAnchor: 'canvas' });
      assert.throws(() => documents.validateWorkspaceSnapshot(invalid), /작업 데이터/);

      const { document } = await readPortableWorkspace(await writeWorkspacePng(cover, file, snapshot));
      const restored = await restorePhotos(document, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
      try { assert.deepEqual(restored.photos.map(photo => photo.edit), rows.map(photo => photo.edit)); }
      finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }

      row.edit.frameOutput = dimensions;
      assert.deepEqual(await (await workspaceSession.file(rows, selected)).arrayBuffer(), await baseline.arrayBuffer());
    }
    delete row.edit.frameOutput;
  }
});

test('magazine batch preview, apply and history retain each target output size and anchor', () => {
  const targets = photos();
  const source = { ...photos()[0], id: 'source' };
  const colors = { color: '#112233', borderColor: '#000000' };
  source.edit.frame = 'magazine';
  source.edit.frameOutput = { ...ratio, ...colors, coverAnchor: 'photo' };
  targets[0].edit.frameOutput = { mode: 'ratio', width: 16, height: 9 };
  targets[1].edit.frameOutput = { ...print, coverAnchor: 'photo' };
  const expected = targets.map(photo => ({ ...photo.edit.frameOutput, ...colors }));
  const { workspaceSession } = loadSession();
  const preflight = (rows: Photo[]) => workspaceSession.preflightEdits(rows, targets[0].id);
  const applied = applyFrameBatch([source, ...targets], source.id, targets.map(photo => photo.id), preflight);
  assert.deepEqual(applied.slice(1).map(photo => photo.edit.frameOutput), expected);
  assert.deepEqual(previewFrameBatch(source, targets).map(photo => photo.edit.frameOutput), expected);
  const undone = travelPhotoHistory(applied, targets[0].id, 'undo', preflight);
  assert.deepEqual(undone.slice(1).map(photo => photo.edit.frameOutput), targets.map(photo => photo.edit.frameOutput));
  assert.deepEqual(travelPhotoHistory(undone, targets[1].id, 'redo', preflight).slice(1).map(photo => photo.edit.frameOutput), expected);
});

test('legacy decoration styles and output colors survive mixed-engine batch, undo, capture and workspace PNG', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const targets = photos(), selected = targets[0].id, ids = targets.map(p => p.id);
  const source = { ...photos()[0], id: 'source' };
  const colors = { color: '#112233', borderColor: '#000000' };
  const decorationStyles = { camera: { font: 'mono', weight: 400 }, film: { size: 200 } } as const;
  source.edit.captionAlign = 'right';
  source.edit.frameDesign = { decorationStyles };
  source.edit.frameOutput = { ...ratio, ...colors };
  for (const [i, target] of targets.entries()) {
    target.edit.frameOutput = i ? print : { mode: 'ratio', width: 16, height: 9 };
    target.edit.frameDesign = { slotStyles: { caption: { size: 120 } }, author: '작가 ' + i };
    target.edit.caption = '문구 ' + i;
  }
  const original = [source, ...targets];
  const baseline = await workspaceSession.file(targets, selected);
  assert.equal((await documents.readWorkspaceFile(baseline)).snapshot.version, 23);
  const check = (rows: Photo[]) => workspaceSession.preflightEdits(rows, selected);
  const applied = applyFrameBatch(original, source.id, ids, check);
  assert.deepEqual(previewFrameBatch(source, targets).map(p => p.edit), applied.slice(1).map(p => p.edit));
  for (const [i, photo] of applied.slice(1).entries()) {
    assert.deepEqual(photo.edit.frameDesign?.decorationStyles, decorationStyles);
    assert.deepEqual(photo.edit.frameDesign?.slotStyles, targets[i].edit.frameDesign?.slotStyles);
    assert.deepEqual(photo.edit.frameOutput, { ...targets[i].edit.frameOutput, ...colors });
    assert.equal(photo.edit.caption, targets[i].edit.caption);
  }
  assert.equal(applyFrameBatch(applied, source.id, ids, () => assert.fail('duplicate undo')), applied);
  const undone = travelPhotoHistory(applied, ids[0], 'undo', check);
  assert.deepEqual(await (await workspaceSession.file(undone.slice(1), selected)).arrayBuffer(), await baseline.arrayBuffer());
  const redone = travelPhotoHistory(undone, ids[1], 'redo', check);
  assert.deepEqual(redone.map(p => p.edit), applied.map(p => p.edit));
  const captured = applyCaptureBatch(redone, ids, { camera: '이 사진의 카메라' }, true, check).slice(1);
  for (const photo of captured) {
    assert.deepEqual(photo.edit.frameDesign?.decorationStyles, decorationStyles);
    photo.edit.frame = 'magazine'; // Park the legacy map and keep it in the workspace.
    const disk = await workspaceSession.file([photo], photo.id);
    const { snapshot } = await documents.readWorkspaceFile(disk);
    assert.equal(snapshot.version, 27);
    const { document } = await readPortableWorkspace(await writeWorkspacePng(new Blob([working], { type: 'image/png' }), disk, snapshot));
    const restored = await restorePhotos(document, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
    try { assert.deepEqual(restored.photos[0].edit, photo.edit); }
    finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
    delete snapshot.photos[0].edit.frameOutput;
    assert.throws(() => documents.validateWorkspaceSnapshot({ ...snapshot, version: 26 }), /작업 데이터/);
    delete snapshot.photos[0].edit.frameDesign!.decorationStyles;
    assert.equal(documents.validateWorkspaceSnapshot({ ...snapshot, version: 26 }).version, 26);
  }
});

test('runtime matte output is accepted for export but rejected by workspace preflight, writer and reader', async () => {
  const { workspaceSession } = loadSession();
  register(workspaceSession);
  const item = photos()[1];
  item.edit.frameDesign = { roundedCorners: true };
  item.edit.frameOutput = ratio;
  const { snapshot, assets } = await workspaceSession.capture([item], item.id);
  const file = await documents.writeWorkspaceFile(snapshot, assets);
  for (const matte of [{ mode: 'matte', width: 4, height: 5 }, { mode: 'matte', width: 4, height: 5, inner: ratio },
    { mode: 'matte', width: 4, height: 5, coverAnchor: 'photo', color: '#aabbcc', inner: { ...ratio, color: '#aabbcc' } }]) {
    assert.equal(validFrameOutput(matte), true);
    item.edit.frameOutput = matte as FrameOutput;
    snapshot.photos[0].edit.frameOutput = item.edit.frameOutput;
    assert.throws(() => workspaceSession.preflightEdits([item], item.id), /작업 데이터/);
    await assert.rejects(documents.writeWorkspaceFile({ ...snapshot, version: 28 }, assets), /작업 데이터/);

    const bytes = Buffer.from(await file.arrayBuffer()), manifestEnd = 12 + bytes.readUInt32LE(8);
    const manifest = JSON.parse(bytes.toString('utf8', 12, manifestEnd));
    manifest.snapshot.version = 28;
    manifest.snapshot.photos[0].edit.frameOutput = matte;
    const json = Buffer.from(JSON.stringify(manifest)), header = bytes.subarray(0, 12);
    header.writeUInt32LE(json.length, 8);
    await assert.rejects(documents.readWorkspaceFile(new Blob([header, json, bytes.subarray(manifestEnd)])), /작업 데이터/);
  }
});

test('Windows font names round-trip only in v12 and a built-in choice restores the minimum version', async () => {
  const { workspaceSession } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  native.edit.captionFont = 'windows:없는 글꼴, Family';
  const saved = await documents.readWorkspaceFile(await workspaceSession.file([canvas, native], native.id));
  assert.equal(saved.snapshot.version, 12);
  assert.equal(saved.snapshot.photos[1].edit.captionFont, native.edit.captionFont);
  assert.throws(() => documents.validateWorkspaceSnapshot({ ...saved.snapshot, version: 11 }));
  native.edit.captionFont = 'serif';
  assert.equal((await workspaceSession.capture([canvas, native], native.id)).snapshot.version, 2);
});

test('session save, file parse and restore preserve both v8 output rules, corrections, text and original bytes', async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  canvas.edit.frameOutput = ratio;
  native.edit.frameOutput = print;
  const file = await workspaceSession.file([canvas, native], native.id);
  const reopened = await documents.readWorkspaceFile(file);
  assert.equal(reopened.snapshot.version, 8);
  assert.deepEqual(reopened.snapshot.photos.map(row => row.edit.frameOutput), [ratio, print]);
  const restored = await restorePhotos(reopened, async (blob, settings) => {
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array(original));
    assert.deepEqual(settings, native.edit.native);
    return { orientedWidth: originalSize.width, orientedHeight: originalSize.height };
  });
  try {
    assert.equal(restored.selectedId, native.id);
    for (const [photo, expected] of restored.photos.map((photo, index) => [photo, [canvas, native][index]] as const)) {
      assert.equal(photo.name, expected.name);
      assert.deepEqual(photo.edit, expected.edit);
      assert.deepEqual(new Uint8Array(await (await restored.assets.get(photo.original!.src)!.blob).arrayBuffer()), new Uint8Array(original));
      assert.deepEqual(new Uint8Array(await (await restored.assets.get(photo.src)!.blob).arrayBuffer()), new Uint8Array(working));
    }
    assert.deepEqual(await (await documents.writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
  } finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
});

test('clearing output rules restores each legacy minimum version without persisting an undefined field', async () => {
  const { workspaceSession } = loadSession();
  register(workspaceSession);
  for (const version of [1, 2, 4, 5, 6, 7]) {
    const [canvas, native] = photos();
    if (version >= 4) canvas.edit.frame = 'gallery';
    if (version === 5) canvas.edit.frameDesign = { fields: ['film'] };
    if (version === 6) canvas.edit.frameMargins = { top: 1, left: 2, right: 3, bottom: 4 };
    if (version === 7) native.edit.native.version = 5;
    const rows = version === 2 || version === 7 ? [canvas, native] : [canvas];
    const before = await workspaceSession.file(rows, canvas.id);
    assert.equal((await documents.readWorkspaceFile(before)).snapshot.version, version);
    canvas.edit.frameOutput = ratio;
    assert.equal((await workspaceSession.capture(rows, canvas.id)).snapshot.version, 8);
    canvas.edit.frameOutput = undefined;
    const after = await workspaceSession.file(rows, canvas.id);
    assert.deepEqual(await after.arrayBuffer(), await before.arrayBuffer());
  }
});

for (const id of [gold200, portra400, ektar100]) test(`${id} is optional, versioned and separate from film caption and original bytes`, async () => {
  const { workspaceSession, restorePhotos } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  native.edit.frameOutput = print;
  const before = await workspaceSession.file([canvas, native], native.id);
  const legacy = await documents.readWorkspaceFile(before);
  canvas.edit.filmLook = { id, strength: 0 };
  native.edit.filmLook = { id, strength: 67 };
  const file = await workspaceSession.file([canvas, native], native.id);
  const reopened = await documents.readWorkspaceFile(file);
  assert.equal(reopened.snapshot.version, 9);
  assert.throws(() => documents.validateWorkspaceSnapshot({ ...reopened.snapshot, version: 8 }), /작업 데이터/);
  assert.throws(() => documents.validateWorkspaceSnapshot({ ...reopened.snapshot, photos: reopened.snapshot.photos.map(row =>
    ({ ...row, edit: { ...row.edit, filmLook: { id: 'unknown', strength: 100 } } })) }), /작업 데이터/);
  const restored = await restorePhotos(reopened, async () => ({ orientedWidth: originalSize.width, orientedHeight: originalSize.height }));
  try {
    assert.deepEqual(restored.photos.map(row => row.edit), [canvas.edit, native.edit]);
    const pixels = Uint16Array.of(33000, 28000, 17000, 10000, 20000, 45000);
    const original = pixels.slice();
    await applyFilmLook(pixels, 3, native.edit.filmLook);
    await applyFilmLook(original, 3, restored.photos[1].edit.filmLook);
    assert.deepEqual(original, pixels);
    assert.deepEqual(await (await documents.writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
    for (const [key, asset] of legacy.assets) assert.deepEqual(await reopened.assets.get(key)!.arrayBuffer(), await asset.arrayBuffer());
  } finally { restored.urls.forEach(url => URL.revokeObjectURL(url)); }
  delete canvas.edit.filmLook; delete native.edit.filmLook;
  assert.deepEqual(await (await workspaceSession.file([canvas, native], native.id)).arrayBuffer(), await before.arrayBuffer());
});

test('legacy documents reject any top-level output field and v8 keeps the field optional', async () => {
  const { workspaceSession } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  for (const version of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const { snapshot, assets } = await workspaceSession.capture(version === 1 ? [canvas] : [canvas, native], canvas.id);
    const valid = { ...snapshot, version } as documents.WorkspaceSnapshot;
    assert.deepEqual((await documents.readWorkspaceFile(await documents.writeWorkspaceFile(valid, assets))).snapshot, valid);
    if (version === 8) continue;
    for (const row of valid.photos) {
      for (const value of [ratio, print, undefined]) {
        const malformed = structuredClone(valid);
        malformed.photos.find(photo => photo.id === row.id)!.edit.frameOutput = value;
        assert.throws(() => documents.validateWorkspaceSnapshot(malformed), /작업 데이터/);
      }
    }
  }
});

test('v8 rejects malformed output data and multiline captions before save', async () => {
  const { workspaceSession } = loadSession();
  register(workspaceSession);
  const [canvas, native] = photos();
  for (const photo of [canvas, native]) {
    for (const value of [null, [], { ...ratio, width: .009 }, { ...ratio, height: 101 }, { ...ratio, height: '2' },
      { mode: 'ratio', width: 4 }, { ...ratio, mode: 'auto' }, { ...ratio, dpi: 300 }, { ...ratio, height: NaN },
      { ...print, widthMm: Infinity }, { ...print, heightMm: 0.09 }, { ...print, widthMm: 2001 }, { ...print, dpi: 299.5 },
      { ...print, dpi: 2401 }, { ...print, widthMm: 0.1, dpi: 1 }, Object.create(ratio),
      Object.defineProperty({ ...ratio }, 'width', { get() { assert.fail('getter must not run'); } })]) {
      photo.edit.frameOutput = value as FrameOutput;
      assert.throws(() => workspaceSession.preflightEdits([photo], photo.id), /작업 데이터/);
    }
    photo.edit.frameOutput = print;
    photo.edit.caption = '첫 줄\n둘째 줄';
    await assert.rejects(workspaceSession.file([photo], photo.id), /작업 데이터/);
  }
});
