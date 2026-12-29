import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { connect, identity, root, safeWork, startProduct, work } from './platform.mjs';
import { installUi } from './product-ui.mjs';

assert.equal(process.platform, 'win32');
const [, , input, ...executables] = process.argv;
assert.ok(input && executables.length > 0, 'Usage: node benchmarks/pipeline/font-picker.mjs <JPEG> <benchmark EXE> [<other EXE>…]');
await safeWork();
const capture = await mkdtemp(path.join(work, 'font-caption-latency-'));
const fixture = await realpath(input);
const fixtureName = path.basename(fixture);
const caption = '빛이 머문 오후의 기록    Last Light, After Rain';

async function measure(executable) {
  const directory = await mkdtemp(path.join(work, 'font-latency-caption-'));
  const app = await startProduct({ exe: path.resolve(executable), directory, benchmarkFolder: true });
  const cdp = await connect(app.debug);
  try {
    await cdp.evaluate(installUi, false, false);
    await cdp.evaluate(() => bench.when(() => bench.$('.app') && !bench.$('.app').inert, 'App is ready'));
    const { root: doc } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: 'input[type=file][multiple]' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files: [fixture] });
    const browser = (await cdp.send('Browser.getVersion')).product;
    const timings = await cdp.evaluate(async (caption, fixtureName) => {
      const { $, click, change, when, settlePreview } = bench;
      await when(() => $('.preview-meta span')?.textContent === fixtureName, 'Identical fixture ready');
      click('#tab-frame');
      await when(() => $('.frame-style-picker button[value="exif-bar"]'), 'Frame tab ready');
      click('.frame-style-picker button[value="exif-bar"]');
      change('.frame-caption-input input', caption);
      await settlePreview();
      await when(() => $('.workspace-status')?.textContent.includes('자동 저장됨'), 'Workspace saved', 10000);
      $('.frame-installed-fonts').scrollIntoView({ block: 'start' });
      // Let unrelated photo-card and panel paints finish before measurement.
      await new Promise(resolve => setTimeout(resolve, 500));
      const observe = () => {
        const tasks = [], watcher = new PerformanceObserver(list => tasks.push(...list.getEntries()));
        watcher.observe({ type: 'longtask' });
        return { watcher, tasks, started: performance.now() };
      };
      const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
      async function renderOpportunity(ready) {
        const deadline = performance.now() + 5000;
        while (performance.now() < deadline) {
          await nextFrame();
          const row = ready();
          if (row && row.getBoundingClientRect().width > 0) {
            await nextFrame();
            return performance.now();
          }
        }
        throw Error('Font samples did not reach a rendered frame');
      }
      const find = value => value ? $(`.frame-installed-list [value="${CSS.escape(value)}"]`)?.closest('.frame-installed-option')
        : $('.frame-installed-list .frame-installed-option');
      const cold = observe();
      click('.frame-installed-fonts summary');
      const coldElapsed = await renderOpportunity(() => $('.frame-installed-option:first-child')) - cold.started;
      await nextFrame();
      await nextFrame();
      cold.watcher.disconnect();
      $('.frame-installed-list').scrollIntoView({ block: 'end' });
      await nextFrame();
      await nextFrame();
      const visible = document.querySelectorAll('.frame-installed-option').length;
      const count = Number($('.frame-installed-more')?.textContent.match(/\/ (\d+)\)/)?.[1] ?? visible);
      const samples = $('.frame-installed-list .frame-installed-font-sample');
      if (samples?.textContent !== caption) throw Error('Benchmark built with default samples');
      const search = '.frame-installed-fonts input[type=search]';
      const queries = [
        ['arial', 'Arial'], ['바탕', 'Batang'],
        ['맑은고딕', 'Malgun Gothic'], ['', ''],
      ];
      async function searchBatch(runs) {
        const results = [];
        for (let i = 0; i < runs; i++) {
          const [query, expected] = queries[i % queries.length];
          const start = performance.now();
          change(search, query);
          const end = await renderOpportunity(() => {
            const rows = document.querySelectorAll('.frame-installed-option').length;
            const result = find(expected);
            return (query ? rows > 0 && rows < visible : rows === visible) ? result : undefined;
          });
          results.push({ query, ms: end - start });
        }
        return results;
      }
      await searchBatch(4);
      await nextFrame();
      await nextFrame();
      const recording = observe();
      const queriesMeasured = await searchBatch(20);
      await nextFrame();
      await nextFrame();
      recording.watcher.disconnect();
      const sorted = queriesMeasured.map(item => item.ms).sort((a, b) => a - b);
      const percentile = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1));
      const tasks = rows => rows.map(entry => Number(entry.duration.toFixed(1)));
      return { count, visible, coldPanelMs: Number(coldElapsed.toFixed(1)), coldLongTasksMs: tasks(cold.tasks),
        searchP50Ms: percentile(.5), searchP95Ms: percentile(.95), searchMaxMs: percentile(1),
        searchLongTasksMs: tasks(recording.tasks), queriesMeasured };
    }, caption, fixtureName);
    return { browser, ...timings };
  } finally {
    cdp.close(); await app.stop();
  }
}

const workspace = await realpath(path.join(root, 'work')) + path.sep;
const measurements = await Promise.all(executables.map(async executable => {
  const resolved = await realpath(executable);
  assert.ok(resolved.startsWith(workspace) && path.basename(resolved).toLowerCase() === 'photoframe-studio-desktop.exe',
    'Run a standalone product EXE from repository work/');
  return { executable: path.relative(root, resolved), identity: await identity(resolved), runs: [] };
}));
for (let pass = 0; pass < 3; pass++) {
  for (let offset = 0; offset < measurements.length; offset++) {
    const run = measurements[(pass + offset) % measurements.length];
    run.runs.push(await measure(path.join(root, run.executable)));
    console.log('Measured', run.runs.length, run.executable, run.runs.at(-1).coldPanelMs, run.runs.at(-1).coldLongTasksMs);
  }
}
const median = values => [...values].sort((a, b) => a - b)[1];
const summary = measurements.map(({ runs }) => {
  for (const run of runs) assert.equal(run.count, measurements[0].runs[0].count);
  const queries = runs.flatMap(run => run.queriesMeasured.map(query => query.ms)).sort((a, b) => a - b);
  return { count: runs[0].count, visible: runs[0].visible,
    coldMedianMs: median(runs.map(run => run.coldPanelMs)),
    coldTasksMs: runs.flatMap(run => run.coldLongTasksMs),
    searches: queries.length,
    searchP95Ms: Number(queries[Math.ceil(queries.length * .95) - 1].toFixed(1)),
    searchTasksMs: runs.flatMap(run => run.searchLongTasksMs) };
});
const file = path.join(capture, 'result.json');
const machine = { windows: os.release(), architecture: os.arch(), cpu: os.cpus()[0]?.model, node: process.version };
await writeFile(file, JSON.stringify({ machine, fixture: { name: fixtureName, ...await identity(fixture) }, summary, measurements }, null, 2) + '\n');
console.log(file, JSON.stringify(summary, null, 2));
