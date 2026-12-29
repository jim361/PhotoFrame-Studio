import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { makeFixtures } from './fixtures.mjs';
import { connect, identity, root, safeWork, saveJson, serveDist, startProduct, until, work } from './platform.mjs';
import { applyLook, configureFrame, exportPhoto, film, frame, importPhoto, installUi, look } from './product-ui.mjs';
import { startRendererTrace } from './renderer-trace.mjs';

const { values: args } = parseArgs({ options: {
  label: { type: 'string' }, exe: { type: 'string' }, dist: { type: 'string' }, edge: { type: 'string' },
  look: { type: 'string', default: look }, 'alternate-look': { type: 'string' },
  mp: { type: 'string', default: '12' }, 'probe-24': { type: 'boolean' },
  format: { type: 'string', default: 'frame-png' }, size: { type: 'string' },
  warmup: { type: 'string', default: '3' }, runs: { type: 'string', default: '20' },
  'idle-ms': { type: 'string', default: '1500' }, 'sample-ms': { type: 'string', default: '100' },
  'frame16-evidence': { type: 'boolean' },
  'worker-evidence': { type: 'boolean' },
  'release-to': { type: 'string' },
  'benchmark-folder': { type: 'boolean' }, diagnostics: { type: 'boolean' },
  'renderer-trace': { type: 'boolean' },
} });
assert.equal(process.platform, 'win32');
assert.ok(process.versions.node.split('.')[0] >= 22, 'Node 22 or later required');
assert.match(args.label ?? '', /^[a-zA-Z0-9_-]{1,32}$/, '--label is required');
assert.match(args.look, /^[a-z0-9-]{1,96}$/, '--look must be a product look ID');
if (args['alternate-look']) {
  assert.match(args['alternate-look'], /^[a-z0-9-]{1,96}$/, '--alternate-look must be a product look ID');
  assert.notEqual(args['alternate-look'], args.look, '--alternate-look must differ from the exported look');
}
assert.ok(!(args.exe && args.dist) && !(args.edge && !args.dist), 'Use --exe or --dist [--edge]');
assert.ok(['12', '24'].includes(args.mp), '--mp must be 12 or 24');
assert.ok(['frame-png', 'frame-jpeg', 'frame-png16'].includes(args.format));
assert.ok(!args['frame16-evidence'] || args.format === 'frame-png16', 'Select frame-png16 for frame16 evidence');
const size = args.size ?? (args.format === 'frame-png16' ? '4096' : 'original');
assert.ok(['2048', '4096', 'original'].includes(size));
function integer(key, min, max) {
  assert.match(args[key], /^\d+$/);
  const value = Number(args[key]);
  assert.ok(value >= min && value <= max, `--${key} must be ${min}–${max}`);
  return value;
}
const warmup = integer('warmup', 0, 30);
const runs = integer('runs', 1, 100);
const interval = integer('sample-ms', 50, 1000);
const idleMs = integer('idle-ms', Math.max(500, 3 * interval), 60000);
const desktop = !args.dist;
const benchmarkFolder = !!args['benchmark-folder'];
const releaseTo = args['release-to'] && await realpath(args['release-to']);
assert.ok(!releaseTo || path.extname(releaseTo) === '.photoframe', '--release-to requires a replacement .photoframe fixture');
assert.ok(!benchmarkFolder || desktop, '--benchmark-folder requires a Windows product EXE');
const workerEvidence = !!(args['frame16-evidence'] || args['worker-evidence']);
const exe = await realpath(path.resolve(desktop ?
  (args.exe ?? path.join(root, 'work/desktop-target/release/photoframe-studio-desktop.exe')) :
  (args.edge ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')));
if (desktop) {
  assert.ok(exe.startsWith(await realpath(path.join(root, 'work')) + path.sep), 'Run a standalone product EXE from repository work/');
  assert.equal(path.basename(exe).toLowerCase(), 'photoframe-studio-desktop.exe');
}
await safeWork();
const directory = await mkdtemp(path.join(work, args.label + '-'));
const memory = path.join(directory, 'processes.ndjson');
const results = path.join(directory, 'result.json');
const result = {
  schema: 1, label: args.label, status: 'starting', createdAt: new Date().toISOString(),
  scope: benchmarkFolder ? 'windows-tauri-webview2-benchmark-folder-product-save' :
    desktop ? 'windows-tauri-webview2-native-folder-product-save' : 'edge-headless-product-dist-browser-download',
  machine: { windows: os.release(), architecture: os.arch(), cpu: os.cpus()[0]?.model,
    logicalCpus: os.cpus().length, memoryBytes: os.totalmem(), node: process.version },
  settings: { mp: Number(args.mp), size, format: args.format, jpegQuality: 95, look: args.look, strength: 100, frame, film,
    ...(args['alternate-look'] ? { alternateLook: args['alternate-look'] } : {}),
    warmup, runs, idleMs, requestedMemoryIntervalMs: interval, workerEvidence, captureMetadata: args.format === 'frame-png16',
    playbook: 'single-import-repeated-preview-and-save' },
  executable: { file: exe, ...await identity(exe) },
  memoryFile: path.basename(memory),
  times: {}, iterations: [],
};
let server, app, cdp, sampler, rendererTrace;
const getSummary = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return { n: 0, p50: null, p95: null };
  const rank = percentile => sorted[Math.ceil(sorted.length * percentile) - 1];
  return { n: sorted.length, p50: rank(0.5), p95: rank(0.95) };
};
const median = list => {
  const sorted = [...list].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const footprint = sample => sample ? {
  privateBytes: sample.processes.reduce((total, row) => total + row.privateBytes, 0),
  workingSet: sample.processes.reduce((total, row) => total + row.workingSet, 0),
} : undefined;
const peak = rows => ({
  samples: rows.length,
  ...rows.reduce((max, row) => {
    const bytes = footprint(row);
    return { privateBytes: Math.max(max.privateBytes ?? 0, bytes.privateBytes), workingSet: Math.max(max.workingSet ?? 0, bytes.workingSet) };
  }, { privateBytes: null, workingSet: null }),
});

console.log(results);
try {
  result.phase = 'fixtures';
  result.fixtures = await makeFixtures(path.join(directory, 'input'));
  for (const mp of [12, 24]) console.log(`fixture ${mp}MP ${result.fixtures[mp].sha256}`);
  if (!desktop) {
    const dist = await realpath(path.resolve(args.dist));
    const entries = (await readdir(path.join(dist, 'assets'))).filter(name => /\.(?:wasm|js)$/.test(name)).sort();
    result.dist = { dir: dist, assets: Object.fromEntries(await Promise.all(
      ['index.html', ...entries.map(name => 'assets/' + name)].map(async name => [name, await identity(path.join(dist, name))]))) };
    server = await serveDist(dist);
  }
  result.phase = 'startup';
  app = await startProduct({ exe, url: server?.url, directory, benchmarkFolder });
  result.profile = app.profile;
  result.rootProcessId = app.pid;
  cdp = await connect(app.debug);
  result.browser = await cdp.send('Browser.getVersion');
  await cdp.evaluate(installUi, workerEvidence, !!args.diagnostics);
  const page = await cdp.evaluate(async () => {
    await bench.when(() => bench.$('.app') && !bench.$('.app').inert, 'App boot');
    return { timeOrigin: bench.timeOrigin, longTaskObserver: bench.observerSupported, desktop: !!globalThis.__TAURI_INTERNALS__,
      width: innerWidth, height: innerHeight, devicePixelRatio,
      runtime: bench.$('select[aria-label="사진 처리 방식"]')?.value ?? null };
  });
  assert.equal(page.desktop, desktop, 'Product loaded the expected host mode');
  result.page = page;
  sampler = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(import.meta.dirname, 'sample-processes.ps1'), '-RootProcessId', String(app.pid), '-IntervalMs', String(interval), '-OutputPath', memory],
  { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let samplerError = '';
  sampler.stderr.on('data', chunk => { samplerError += chunk; });
  sampler.on('error', error => { samplerError += error.message; });
  await until(async () => {
    if (samplerError) throw Error(samplerError);
    if (sampler.exitCode !== null) throw Error('Process sampler exited');
    return (await lstat(memory).catch(() => null))?.size > 0;
  }, 12000, 'Process sampler did not start');
  result.phase = 'baseline-idle';
  result.times.baselineStart = Date.now();
  await sleep(idleMs);
  result.times.baselineEnd = Date.now();
  if (args['renderer-trace']) {
    try {
      rendererTrace = await startRendererTrace(app.debug, cdp, directory);
      await rendererTrace.mark(0);
    } catch (error) { result.rendererTraceError = error.message; }
  }
  if (args['probe-24'] && args.mp === '12') {
    result.phase = '24mp-input-probe';
    result.probe24 = await importPhoto(cdp, result.fixtures[24]);
    console.log('24MP import:', result.probe24.accepted ? 'accepted' : result.probe24.message);
    await sleep(idleMs);
  }
  result.times.pipelineStart = Date.now();
  result.phase = 'jpeg-import';
  result.import = await importPhoto(cdp, result.fixtures[args.mp]);
  result.import.longTasks = await cdp.evaluate((start, end) => bench.tasks(start, end), result.import.from,
    result.import.preview?.at ?? result.import.completedAt);
  if (!result.import.accepted) {
    result.status = 'input-rejected';
    console.log('Input rejected:', result.import.message);
  } else {
    console.log(`Import ${args.mp}MP: ${result.import.importMs.toFixed(1)} ms`);
    let configured = false;
    for (let i = 0; i < warmup + runs; i++) {
      const isWarmup = i < warmup;
      const outputDir = path.join(directory, (isWarmup ? 'warmup-' : 'run-') + String(i + 1).padStart(3, '0'));
      await mkdir(outputDir);
      const iteration = { i: i + 1, warmup: isWarmup, startedAt: Date.now() };
      result.iterations.push(iteration);
      result.phase = 'look-preview';
      if (args['alternate-look']) iteration.alternateLook = await applyLook(cdp, args['alternate-look']);
      iteration.look = await applyLook(cdp, args.look);
      if (!configured) {
        result.phase = 'exif-film-frame';
        result.frame = await configureFrame(cdp, result.fixtures[args.mp]);
        configured = true;
      }
      const marker = benchmarkFolder ? path.join(directory, '.bench-output') : null;
      try {
        result.phase = 'frame-export';
        iteration.export = await exportPhoto(cdp, { directory: outputDir, pid: app.pid, format: args.format, size, desktop,
          captureMetadata: args.format === 'frame-png16', prepareFolder: marker ?
            () => writeFile(marker, path.basename(outputDir), { encoding: 'utf8', flag: 'wx' }) : undefined });
      } finally {
        if (marker) await rm(marker, { force: true });
      }
      const saving = iteration.export.stages.find(stage => stage.status === 'saving');
      const rendering = iteration.export.stages.find(stage => stage.status === 'rendering');
      const saved = iteration.export.stages.find(stage => stage.status === 'saved');
      iteration.renderAndEncodeMs = saving && rendering ? saving.at - rendering.at : null;
      iteration.saveMs = saving && saved ? saved.at - saving.at : null;
      iteration.productExportMs = rendering ? iteration.export.at - rendering.at : null;
      iteration.clickToDiskMs = iteration.export.onDiskAt - (page.timeOrigin + iteration.export.clickAt);
      if (i === 0) result.firstImportToDiskMs = iteration.export.onDiskAt - (page.timeOrigin + result.import.from);
      result.phase = 'repeat-idle';
      iteration.idleStart = Date.now();
      await sleep(idleMs);
      iteration.idleEnd = Date.now();
      const measuredRun = i + 1 - warmup;
      if (rendererTrace && [1, Math.floor(runs / 2), runs].includes(measuredRun)) await rendererTrace.mark(measuredRun);
      console.log(`${path.basename(outputDir)} PNG/JPEG ${iteration.export.output.width}×${iteration.export.output.height}, render→complete ${iteration.productExportMs?.toFixed(1) ?? 'unobserved'} ms`);
    }
    const inWorker = (row, kind, prefix) => row.export.workerTransfers.some(ack =>
      ack.kind === kind && ack.replyKind === kind && ack.portSent && ack.mainReplyBytes === 0) &&
      row.export.frameWorkerOutputs.some(output => output.worker?.startsWith(prefix) && output.bytes === row.export.output.bytes);
    const observed = args.format === 'frame-png16' ? row => row.export.workerPng.length > 0 || inWorker(row, 'rgb16', 'frame16Worker-') :
      row => inWorker(row, 'preview', 'frame8Worker-');
    result.status = workerEvidence && !result.iterations.every(observed) ? 'worker-boundary-unobserved' : 'completed';
    if (args.diagnostics) result.diagnostics = await cdp.evaluate(() => ({
      canvasCalls: bench.canvasCalls, workerActivity: bench.workerActivity, photoClones: bench.photoClones,
    }));
    result.times.pipelineEnd = Date.now();
    if (releaseTo && result.status === 'completed') {
      result.phase = 'replace-workspace';
      result.release = { fixture: { file: releaseTo, ...await identity(releaseTo) }, waitMs: 10000 };
      const { root: document } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: document.nodeId, selector: 'input[aria-label="PhotoFrame 작업 파일"]' });
      assert.ok(nodeId, 'PhotoFrame file input');
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [releaseTo] });
      await cdp.evaluate(async name => {
        const { $, when, settlePreview } = bench;
        await when(() => $('.app') && !$('.app').inert && !$(
          `.photo-item[aria-label="${CSS.escape(name)} 선택"]`
        ) && $('.preview-meta span')?.textContent !== name, 'Replacement workspace loaded', 30000);
        await settlePreview();
      }, path.basename(result.fixtures[args.mp].file));
      result.release.idleStart = Date.now();
      await sleep(result.release.waitMs);
      result.release.idleEnd = Date.now();
    }
    result.phase = 'finished';
    if (result.status !== 'completed') process.exitCode = 1;
  }
} catch (error) {
  result.status = 'failed';
  result.error = error.message;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  result.times.pipelineEnd ??= Date.now();
  if (rendererTrace) {
    try { result.rendererTraceFile = await rendererTrace.finish(); }
    catch (error) { result.rendererTraceError = error.message; }
  }
  if (app) {
    const processEvidence = result.diagnostics ?? result;
    let browserCdp;
    try {
      const page = new URL(app.debug);
      const version = await fetch(`http://${page.host}/json/version`, { signal: AbortSignal.timeout(1000) }).then(response => response.json());
      const endpoint = new URL(version.webSocketDebuggerUrl);
      assert.equal(endpoint.protocol, 'ws:');
      assert.equal(endpoint.host, page.host);
      browserCdp = await connect(endpoint.href);
      processEvidence.browserProcesses = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo;
    } catch (error) {
      processEvidence.browserProcessError = error.message;
    } finally {
      browserCdp?.close();
    }
  }
  cdp?.close();
  if (sampler && sampler.exitCode === null) {
    const exit = new Promise(resolve => sampler.once('exit', resolve));
    if (sampler.kill()) await exit;
  }
  try { await app?.stop(); }
  catch (error) {
    result.cleanupError = error.message;
    process.exitCode = 1;
  }
  server?.close();
  const raw = await readFile(memory, 'utf8').catch(() => '');
  const rows = raw.slice(0, raw.lastIndexOf('\n') + 1).trim().split(/\r?\n/)
    .filter(Boolean).map(line => JSON.parse(line)).filter(row => row.processes.some(process => process.pid === app?.pid));
  const slice = (start, end) => rows.filter(row => row.at >= start && row.at <= end);
  const baseline = slice(result.times.baselineStart, result.times.baselineEnd).at(-1);
  const measured = result.iterations.filter(row => !row.warmup && row.export);
  for (const iteration of result.iterations) {
    iteration.peak = peak(slice(iteration.startedAt, iteration.export?.onDiskAt ?? result.times.pipelineEnd));
    const idleRows = slice(iteration.idleStart, iteration.idleEnd);
    iteration.idle = idleRows.length ? { ...footprint(idleRows.at(-1)), at: idleRows.at(-1).at, samples: idleRows.length } : null;
  }
  const pipelinePeak = peak(slice(result.times.pipelineStart, result.times.pipelineEnd));
  if (result.release?.idleEnd) {
    const released = slice(result.release.idleStart, result.release.idleEnd).at(-1);
    const previous = measured.at(-1)?.idle;
    if (released && previous) {
      const after = footprint(released);
      result.release.after = { ...after, at: released.at };
      result.release.recoveredPrivateBytes = previous.privateBytes - after.privateBytes;
      result.release.remainingPrivateBytesAboveBaseline = baseline ? after.privateBytes - footprint(baseline).privateBytes : null;
    } else if (result.status === 'completed') {
      result.status = 'workspace-release-unobserved';
      process.exitCode = 1;
    }
  }
  const idle = measured.map(row => row.idle?.privateBytes);
  const firstFive = idle.slice(0, 5), lastFive = idle.slice(-5);
  const idleComparable = idle.length >= 10 && [...firstFive, ...lastFive].every(Number.isFinite);
  result.summary = {
    previewMs: getSummary(measured.map(row => row.look.elapsedMs)),
    renderAndEncodeMs: getSummary(measured.map(row => row.renderAndEncodeMs)),
    saveMs: getSummary(measured.map(row => row.saveMs)),
    productExportMs: getSummary(measured.map(row => row.productExportMs)),
    clickToDiskMs: getSummary(measured.map(row => row.clickToDiskMs)),
    baseline: baseline ? { ...footprint(baseline), at: baseline.at } : null,
    sampledPipelinePeak: pipelinePeak,
    addedPrivateBytesAtPeak: baseline && pipelinePeak.samples ? pipelinePeak.privateBytes - footprint(baseline).privateBytes : null,
    memorySampleSpacingMs: getSummary(rows.slice(1).map((row, i) => row.at - rows[i].at)),
    idlePrivateBytesFirstFiveMedian: idleComparable ? median(firstFive) : null,
    idlePrivateBytesLastFiveMedian: idleComparable ? median(lastFive) : null,
    idlePrivateBytesMedianChange: idleComparable ? median(lastFive) - median(firstFive) : null,
    mainThreadLongTaskCount: result.page?.longTaskObserver && measured.length ? measured.reduce((sum, row) =>
      sum + row.look.longTasks.length + row.export.longTasks.length + (row.alternateLook?.longTasks.length ?? 0), 0) : null,
  };
  await saveJson(results, result);
  if (result.cleanupError) console.error('Process cleanup:', result.cleanupError);
  console.log(`Status ${result.status}: ${results}`);
}
