import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect, identity, root, runPowerShell, safeWork, startProduct, until, work } from './platform.mjs';
import { installUi, frame } from './product-ui.mjs';
import { jpegSize } from './fixtures.mjs';

const args = process.argv.slice(2);
const benchmarkFolder = args.at(-1) === '--benchmark-folder';
if (benchmarkFolder) args.pop();
const [exe, jpeg, png, cube, legacy] = args.map(file => path.resolve(file));
assert.ok(args.length === 5, 'installed-release.mjs <installed.exe> <24MP.jpg> <24MP.png> <look.cube> <legacy-v10.photoframe> [--benchmark-folder]');
await safeWork();
assert.ok(exe.startsWith(path.join(root, 'work') + path.sep), 'Use the isolated installation under work/.');
const directory = await mkdtemp(path.join(work, 'spec4-installed-'));
console.log('Evidence directory:', directory);
const app = await startProduct({ exe, directory, benchmarkFolder });
let cdp;
let nextRun = 0;
const jpgName = path.basename(jpeg), pngName = path.basename(png);

async function fileInput(selector, ...files) {
  const { root: document } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: document.nodeId, selector });
  assert.ok(nodeId, selector);
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
}

async function select(name) {
  await cdp.evaluate(async name => {
    const { $, when, settlePreview } = bench;
    const thumb = await when(() => $(`.photo-item[aria-label="${CSS.escape(name)} 선택"]`), 'Photo in library');
    thumb.click();
    await when(() => $('.preview-meta span')?.textContent === name, 'Selected picture');
    return settlePreview();
  }, name);
}

async function importLut() {
  await cdp.evaluate(() => bench.click('#tab-look'));
  await fileInput('input[accept=".cube"]', cube);
  await cdp.evaluate(async name => {
    await bench.when(() => bench.$('.look-cube [role=status]')?.textContent === name ||
      (bench.$('.look-current strong')?.textContent === name &&
        !bench.$('.look-current')?.textContent.includes('연결 필요')), 'Imported and linked LUT');
    await bench.when(() => !bench.$('.preview-error'), 'LUT preview recovered', 20000);
    return bench.settlePreview();
  }, path.basename(cube));
}

async function strength(value) {
  await cdp.evaluate(async value => {
    const { $, when, change, settlePreview } = bench;
    change('.look-strength input', String(value));
    await when(() => $('.look-strength output')?.textContent === `${value}%`, 'LUT strength');
    return settlePreview();
  }, value);
}

async function design() {
  return cdp.evaluate(async frame => {
    const { $, click, when, change } = bench;
    click('#tab-frame');
    await when(() => $('.frame-style-picker summary'), 'Frame picker');
    click('.frame-style-picker summary');
    click(`.frame-style-picker button[value="${frame}"]`);
    await when(() => $('input[aria-label="카메라 표시 이름"]') && $('input[aria-label="원필름 이름"]'), 'Frame text fields');
    change('input[aria-label="카메라 표시 이름"]', 'NASA/JSC');
    change('input[aria-label="원필름 이름"]', 'Portfolio Sample');
    return when(() => {
      const text = $('.frame-text-preview')?.textContent;
      return text?.includes('NASA/JSC') && text.includes('Portfolio Sample') && text;
    }, 'Frame camera and film');
  }, frame);
}

async function save(label, format, names) {
  const subfolder = benchmarkFolder ? `run-${String(++nextRun).padStart(3, '0')}` : label;
  const folder = path.join(directory, subfolder);
  await mkdir(folder);
  if (benchmarkFolder) await writeFile(path.join(directory, '.bench-output'), subfolder);
  await cdp.evaluate(async (format, names) => {
    const { $, when, click, change } = bench;
    click('.export-button');
    await when(() => $('.export-dialog[open]'), 'Export dialog');
    change('.export-options fieldset > label select', format);
    change('.export-size-fields select', '4096');
    for (const input of document.querySelectorAll('input[name="export-photos"]')) {
      const wanted = names.includes(input.nextElementSibling?.firstChild?.textContent);
      if (input.checked !== wanted) input.click();
    }
    await bench.exportReady();
    click('.export-actions button:last-child');
  }, format, names);
  if (!benchmarkFolder) await runPowerShell('folder-dialog.ps1', ['-AppProcessId', String(app.pid), '-Folder', folder]);
  await cdp.evaluate(async count => {
    const { $, when, click } = bench;
    await when(() => {
      if ($('.export-feedback[data-error]')) throw Error($('.export-feedback').textContent + ' ' + $('.export-job-list')?.textContent);
      return document.querySelectorAll('.export-job-list [data-status="saved"]').length === count
        && $('.export-progress')?.textContent.includes('출력 완료');
    }, 'Export queue completion', 120000);
    click('.export-dialog button[aria-label="출력 창 닫기"]');
  }, names.length);
  const files = (await readdir(folder)).sort();
  assert.equal(files.length, names.length);
  return Promise.all(files.map(async name => {
    const file = path.join(folder, name), bytes = await readFile(file);
    const size = format === 'frame-jpeg' ? jpegSize(bytes) : { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bitDepth: bytes[24] };
    if (format === 'frame-png') assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.deepEqual([size.width, size.height, size.bitDepth], [4096, 3059, 8]);
    return { name, file: path.relative(root, file).split(path.sep).join('/'), ...size, ...await identity(file) };
  }));
}

try {
  cdp = await connect(app.debug);
  await cdp.evaluate(installUi, false, false);
  const browser = await cdp.send('Browser.getVersion');
  await cdp.evaluate(() => bench.when(() => bench.$('.app') && !bench.$('.app').inert, 'App initialized'));
  const inputs = await Promise.all([jpeg, png, cube, legacy].map(identity));
  await fileInput('input[type=file][multiple]', jpeg, png);
  await cdp.evaluate(async names => {
    await bench.when(() => names.every(name => document.querySelector(`.photo-item[aria-label="${CSS.escape(name)} 선택"]`)), 'Two 24MP originals');
  }, [jpgName, pngName]);
  await select(jpgName);
  await importLut();
  const jpgText = await design();
  console.log('JPEG original and LUT selected');
  await cdp.evaluate(() => bench.click('#tab-look'));
  await strength(0);
  const [before] = await save('strength-0', 'frame-png', [jpgName]);
  await strength(37);
  const [partial] = await save('strength-37', 'frame-png', [jpgName]);
  await strength(100);
  const [after] = await save('strength-100', 'frame-png', [jpgName]);
  assert.equal(new Set([before, partial, after].map(output => output.sha256)).size, 3, 'Three LUT strengths change the result');
  await select(pngName);
  await importLut();
  const pngText = await design();
  const [pngSingle] = await save('png-origin-single', 'frame-png', [pngName]);
  const batchPng = await save('batch-png', 'frame-png', [jpgName, pngName]);
  const batchJpeg = await save('batch-jpeg', 'frame-jpeg', [jpgName, pngName]);
  assert.deepEqual(new Set(batchPng.map(output => output.sha256)), new Set([after.sha256, pngSingle.sha256]));
  console.log('24MP single and batch outputs completed');
  await cdp.evaluate(() => bench.when(() => bench.$('.workspace-status')?.textContent.includes('자동 저장됨'), 'Autosaved v11 work'));
  await cdp.send('Page.reload');
  await until(() => cdp.evaluate(() => !globalThis.bench && !!document.querySelector('.app')).catch(() => false), 15000, 'Reloaded WebView');
  await cdp.evaluate(installUi, false, false);
  await cdp.evaluate(async name => {
    const { $, when, click } = bench;
    await when(() => $('.preview-meta span')?.textContent === name, 'Restored 24MP PNG source');
    click('#tab-look');
    await when(() => ($('.look-cube [role=status]') ?? $('.look-current'))?.textContent.includes('연결 필요'),
      'Missing external LUT notice');
  }, pngName);
  const wrongCube = path.join(directory, 'different.cube');
  await writeFile(wrongCube, 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
  await fileInput('input[accept=".cube"]', wrongCube);
  await cdp.evaluate(() => bench.when(() => bench.$('.toast-error')?.textContent.includes('SHA-256'), 'Different LUT is rejected'));
  await importLut();
  const [relinkedV11] = await save('relinked-v11', 'frame-png', [pngName]);
  assert.equal(relinkedV11.sha256, pngSingle.sha256, 'Relinked v11 output hash');
  console.log('V11 relink output hash preserved');

  await fileInput('input[aria-label="PhotoFrame 작업 파일"]', legacy);
  const legacyName = 'synthetic-24mp.jpg';
  await select(legacyName);
  await cdp.evaluate(async () => {
    const { $, click, when } = bench;
    click('#tab-look');
    await when(() => $('.look-choices input[value="kodak-gold-200-e7022-v1"]')?.checked ||
      $('.look-item[data-look-id="kodak-gold-200-e7022-v1"]')?.dataset.applied === 'true', 'Legacy built-in look restored');
    await when(() => $('.look-strength input')?.value === '100', 'Legacy strength restored');
    click('#tab-frame');
    await when(() => $('.frame-text-preview')?.textContent?.includes('Spec3 Original Film'), 'Legacy film text restored');
  });
  const [legacyResult] = await save('legacy-v10', 'frame-png', [legacyName]);
  const baseline = JSON.parse(await readFile(path.join(root, 'benchmarks/windows-pipeline-cap-results.json'), 'utf8'));
  const golden = baseline.workspaceRestoreV10.output.sha256;
  assert.equal(legacyResult.sha256, golden, 'Installed app legacy output hash');
  assert.deepEqual(await Promise.all([jpeg, png, cube, legacy].map(identity)), inputs, 'Original and project bytes are immutable');
  const result = { scope: benchmarkFolder ? 'nsis-installed-tauri-webview2-benchmark-folder-product-save' : 'nsis-installed-tauri-webview2-native-folders',
    browser, exe: await identity(exe),
    inputs: { jpeg: inputs[0], png: inputs[1], cube: inputs[2], legacy: inputs[3] },
    frameText: { jpeg: jpgText, png: pngText }, before, partial, after, pngSingle, batchPng, batchJpeg, relinkedV11, legacyResult };
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log('Installed workflow verified:', path.join(directory, 'result.json'));
} finally {
  cdp?.close();
  try { await app.stop(); }
  catch (error) {
    const children = [...(error.stderr ?? '').matchAll(/\bPID\s+(\d+)/g)].map(match => Number(match[1]));
    if (!children.length) throw error;
    // Taskkill can observe a WebView child just before it exits on its own.
    await until(() => [app.pid, ...children].every(pid => {
      try { process.kill(pid, 0); return false; }
      catch (failure) { if (failure.code === 'ESRCH') return true; throw failure; }
    }), 5000, 'An isolated installer-test process is still running');
    console.log('Verified exit after a WebView teardown race.');
  }
}
