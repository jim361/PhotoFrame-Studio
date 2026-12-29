import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readPortableWorkspace } from '../../apps/editor/src/workspacePng.ts';
import { connect, identity, root, safeWork, saveJson, startProduct, work } from './platform.mjs';
import { installUi } from './product-ui.mjs';

assert.equal(process.argv.length, 4, 'node --experimental-strip-types workspace-png.mjs <Windows pipeline EXE> <external.cube>');
const [exe, cube] = process.argv.slice(2).map(file => path.resolve(file));
await safeWork();
assert.ok(exe.startsWith(path.join(root, 'work') + path.sep));
const home = await mkdtemp(path.join(work, 'editable-png-'));
const inputs = ['base.jpg', 'base.png'].map(name => path.join(home, name));
for (const file of inputs) {
  await copyFile(path.join(root, 'apps/editor/tests/fixtures', path.basename(file)), file);
}

async function session(label, task) {
  const directory = await mkdtemp(path.join(work, 'editable-png-' + label + '-'));
  const app = await startProduct({ exe, directory, benchmarkFolder: true });
  let cdp, next = 0, nativePhotoRenders = 0, nativeUrl;
  const relevant = new Map();
  try {
    cdp = await connect(app.debug, event => {
      const info = event.params;
      if (event.method === 'Network.requestWillBeSent' && info.request.method === 'POST' && info.request.url === nativeUrl) {
        relevant.set(info.requestId, false);
      } else if (event.method === 'Network.responseReceived' && relevant.has(info.requestId)) {
        const headers = new Map(Object.entries(info.response.headers).map(([key, value]) => [key.toLowerCase(), value]));
        relevant.set(info.requestId, headers.get('tauri-response') === 'ok' && info.response.mimeType === 'application/octet-stream');
      } else if (event.method === 'Network.loadingFinished' && relevant.has(info.requestId)) {
        if (relevant.get(info.requestId)) nativePhotoRenders++;
        relevant.delete(info.requestId);
      }
    });
    nativeUrl = await cdp.evaluate(() => window.__TAURI_INTERNALS__.convertFileSrc('desktop_native_render', 'ipc'));
    await cdp.send('Network.enable', { maxPostDataSize: 0 });
    await cdp.evaluate(installUi, false, false);
    await cdp.evaluate(() => bench.when(() => bench.$('.app') && !bench.$('.app').inert, 'Ready'));
    async function upload(selector, ...files) {
      const { root: document } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: document.nodeId, selector });
      assert.ok(nodeId, selector);
      await cdp.send('DOM.setFileInputFiles', { nodeId, files });
    }
    async function save(trigger) {
      const sub = 'run-' + String(++next).padStart(3, '0');
      const folder = path.join(directory, sub);
      await mkdir(folder);
      await writeFile(path.join(directory, '.bench-output'), sub);
      await trigger();
      const files = await readdir(folder);
      assert.equal(files.length, 1);
      return path.join(folder, files[0]);
    }
    const exportCover = () => save(() => cdp.evaluate(async () => {
      const { $, click, change, when } = bench;
      click('.export-button');
      await when(() => $('.export-dialog[open]'), 'Export window');
      change('.export-options fieldset > label select', 'frame-png');
      change('.export-size-fields select', '2048');
      const selected = $('.preview-meta span')?.textContent;
      for (const input of document.querySelectorAll('input[name="export-photos"]')) {
        const wanted = input.nextElementSibling?.firstChild?.textContent === selected;
        if (wanted !== input.checked) input.click();
      }
      await bench.exportReady();
      click('.export-actions button:last-child');
      await when(() => {
        if ($('.export-feedback[data-error]')) throw Error($('.export-feedback').textContent);
        return $('.export-job-list li[data-status="saved"]') && $('.export-progress')?.textContent.includes('출력 완료');
      }, 'Shared PNG saved');
      click('.export-dialog button[aria-label="출력 창 닫기"]');
    }));
    const result = await task({ cdp, upload, save, exportCover, nativeCount: () => nativePhotoRenders });
    return { ...result, nativePhotoRenders };
  } finally {
    cdp?.close();
    await app.stop();
  }
}

const first = await session('create', async ({ cdp, upload, save, exportCover, nativeCount }) => {
  await upload('input[type=file][multiple]', ...inputs);
  await cdp.evaluate(async () => {
    const { $, click, change, when } = bench;
    await when(() => $('.photo-item[aria-label="base.png 선택"]'), 'Both photos imported');
    click('.photo-item[aria-label="base.png 선택"]');
    await when(() => $('.preview-meta span')?.textContent === 'base.png', 'Correct selected source');
    click('#tab-frame');
    await when(() => $('.frame-caption-input input'), 'Caption field');
    change('.frame-caption-input input', '선택 사진 · Selected');
    await when(() => $('.frame-caption-input input')?.value === '선택 사진 · Selected', 'Caption committed');
    click('#tab-look');
  });
  await upload('input[accept=".cube"]', cube);
  await cdp.evaluate(async name => {
    await bench.when(() => (bench.$('.look-cube [role=status]')?.textContent === name
      || bench.$('.look-current strong')?.textContent === name) && !bench.$('.preview-error'), 'External LUT applied');
    await bench.settlePreview();
  }, path.basename(cube));
  const shared = await exportCover();
  const beforeSave = nativeCount();
  const project = await save(() => cdp.evaluate(async () => {
    const { $, click, when } = bench;
    click('[aria-label="작업 저장·열기"]');
    const button = await when(() => [...document.querySelectorAll('.workspace-file-actions button')]
      .find(button => button.textContent.includes('작업 PNG 저장')), 'Save editable PNG');
    button.click();
    await when(() => {
      if ($('.toast-error')) throw Error($('.toast-error').textContent);
      return $('.toast')?.textContent.includes('.png · 선택 위치 저장 완료');
    }, 'Editable PNG saved');
  }));
  assert.ok(nativeCount() > beforeSave, `No successful Native Rust cover request observed (total ${nativeCount()})`);
  return { shared, project };
});

const project = await readFile(first.project);
const { document, luts } = await readPortableWorkspace(new Blob([project], { type: 'image/png' }));
const selected = document.snapshot.photos.find(photo => photo.id === document.snapshot.selectedId);
assert.equal(selected?.name, 'base.png');
assert.equal(selected.edit.caption, '선택 사진 · Selected');
assert.equal(document.snapshot.photos.filter(photo => !photo.demoId).length, 2);
assert.equal(luts.length, 1);
assert.deepEqual(Buffer.from(await luts[0].file.arrayBuffer()), await readFile(cube));
assert.ok(first.nativePhotoRenders >= 4, `Native create renders: ${first.nativePhotoRenders}`);

const cover = [project.subarray(0, 8)];
for (let offset = 8; offset < project.length;) {
  const end = offset + project.readUInt32BE(offset) + 12, tag = project.toString('ascii', offset + 4, offset + 8);
  if (!['pfWS', 'pfWH'].includes(tag)) cover.push(project.subarray(offset, end));
  offset = end;
}
assert.deepEqual(Buffer.concat(cover), await readFile(first.shared));
for (const file of inputs) await unlink(file);

const restored = await session('restore', async ({ cdp, upload, exportCover, nativeCount }) => {
  const dims = await cdp.evaluate(async data => {
    const raw = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
    try { return [bitmap.width, bitmap.height]; }
    finally { bitmap.close(); }
  }, project.toString('base64'));
  assert.deepEqual(dims, [project.readUInt32BE(16), project.readUInt32BE(20)]);
  const beforeRestore = nativeCount();
  await upload('input[aria-label="PhotoFrame 작업 파일"]', first.project);
  await cdp.evaluate(async () => {
    const { $, click, when } = bench;
    await when(() => $('.preview-meta span')?.textContent === 'base.png', 'Selected photo restored');
    await when(() => $('.photo-item[aria-label="base.jpg 선택"]'), 'Second photo restored');
    click('#tab-frame');
    await when(() => $('.frame-caption-input input')?.value === '선택 사진 · Selected', 'Caption restored');
    await bench.settlePreview();
  });
  assert.ok(nativeCount() > beforeRestore, `No successful Native Rust restore request observed (total ${nativeCount()})`);
  return { shared: await exportCover(), dims };
});
assert.deepEqual(await identity(restored.shared), await identity(first.shared));
assert.ok(restored.nativePhotoRenders >= 2, `Native restore renders: ${restored.nativePhotoRenders}`);
const result = { exe: await identity(exe), project: await identity(first.project), original: await identity(first.shared),
  reopened: await identity(restored.shared), visibleDimensions: restored.dims,
  nativePhotoRenders: { create: first.nativePhotoRenders, restore: restored.nativePhotoRenders }, photos: 2, externalLuts: 1 };
const report = path.join(home, 'result.json');
await saveJson(report, result);
console.log('Editable PNG decoded and reopened without its original files:', report);
