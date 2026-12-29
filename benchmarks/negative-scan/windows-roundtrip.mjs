import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect, identity, root, safeWork, saveJson, startProduct, work } from '../pipeline/platform.mjs';
import { installUi } from '../pipeline/product-ui.mjs';

assert.equal(process.argv.length, 4, 'windows-roundtrip.mjs <pipeline build exe> <converted RGB16 PNG>');
const [exe, source] = process.argv.slice(2).map(file => path.resolve(file));
assert.ok(exe.startsWith(path.join(root, 'work') + path.sep), 'Use an isolated executable under work/.');
await safeWork();
const evidence = await mkdtemp(path.join(work, 'negative-windows-'));
const name = 'negative-positive.png';
const temporaryImport = path.join(evidence, name);
await copyFile(source, temporaryImport);
const original = await identity(source);

async function run(label, action) {
  const directory = await mkdtemp(path.join(work, 'negative-' + label + '-'));
  const app = await startProduct({ exe, directory, benchmarkFolder: true });
  let cdp;
  let next = 0;
  try {
    cdp = await connect(app.debug);
    await cdp.evaluate(installUi, false, false);
    const browser = (await cdp.send('Browser.getVersion')).product;
    const ready = () => cdp.evaluate(() =>
      bench.when(() => bench.$('.app') && !bench.$('.app').inert, 'App initialized'));
    await ready();
    async function upload(selector, file) {
      const { root: document } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: document.nodeId, selector });
      assert.ok(nodeId, selector);
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
      await cdp.evaluate(async name => {
        await bench.when(() => bench.$('.preview-meta span')?.textContent === name, 'Selected converted photo');
        await bench.settlePreview();
      }, name);
    }
    async function save(trigger) {
      const subfolder = 'run-' + String(++next).padStart(3, '0');
      const folder = path.join(directory, subfolder);
      await mkdir(folder);
      await writeFile(path.join(directory, '.bench-output'), subfolder);
      await trigger();
      const files = await readdir(folder);
      assert.equal(files.length, 1, label + ' saved one file');
      return path.join(folder, files[0]);
    }
    async function exportPng16() {
      const file = await save(() => cdp.evaluate(async name => {
        const { $, when, click, change } = bench;
        click('.export-button');
        await when(() => $('.export-dialog[open]'), 'Export dialog');
        change('.export-options fieldset > label select', 'png16');
        for (const input of document.querySelectorAll('input[name="export-photos"]')) {
          const wanted = name === input.nextElementSibling?.firstChild?.textContent;
          if (input.checked !== wanted) input.click();
        }
        await bench.exportReady();
        click('.export-actions button:last-child');
        await when(() => {
          if ($('.export-feedback[data-error]')) throw Error($('.export-feedback').textContent);
          return $('.export-job-list li[data-status="saved"]') && $('.export-progress')?.textContent.includes('출력 완료');
        }, 'Saved RGB16 PNG');
        click('.export-dialog button[aria-label="출력 창 닫기"]');
      }, name));
      const png = await readFile(file);
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(png[24], 16);
      return { ...await identity(file), width: png.readUInt32BE(16), height: png.readUInt32BE(20), bitDepth: png[24] };
    }
    return { browser, ...await action({ cdp, upload, save, exportPng16 }) };
  } finally {
    cdp?.close();
    await app.stop();
  }
}

const first = await run('initial', async ({ cdp, upload, save, exportPng16 }) => {
  await upload('input[type=file][multiple]', temporaryImport);
  const initial = await exportPng16();
  const project = await save(() => cdp.evaluate(async () => {
    const { $, when, click } = bench;
    click('[aria-label="작업 저장·열기"]');
    const button = await when(() => [...document.querySelectorAll('button')]
      .find(button => button.textContent.includes('작업 파일 저장')), 'Save workspace button');
    button.click();
    await when(() => $('.toast')?.textContent.includes('선택 위치 저장 완료'), 'Saved workspace');
  }));
  assert.equal(path.extname(project), '.photoframe');
  const bytes = await readFile(project);
  assert.equal(bytes.subarray(0, 8).toString(), 'PFSTUDIO');
  const { snapshot } = JSON.parse(bytes.subarray(12, 12 + bytes.readUInt32LE(8)));
  assert.ok(snapshot.photos.some(photo => photo.name === name));
  return { initial, project, version: snapshot.version };
});

await unlink(temporaryImport);
const second = await run('restored', async ({ upload, exportPng16 }) => {
  await upload('input[aria-label="PhotoFrame 작업 파일"]', first.project);
  return { restored: await exportPng16() };
});
assert.equal(second.browser, first.browser);
assert.deepEqual(second.restored, first.initial);
assert.deepEqual(await identity(source), original);

const result = {
  exe: await identity(exe),
  browser: first.browser,
  positive: original,
  project: { ...await identity(first.project), version: first.version },
  initialOutput: first.initial,
  restoredOutput: second.restored,
};
const report = path.join(evidence, 'result.json');
await saveJson(report, result);
console.log('Windows RGB16 import and isolated .photoframe reopen verified:', report);
