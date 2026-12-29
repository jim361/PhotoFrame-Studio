import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeFixtures } from './fixtures.mjs';
import { importPhoto, installUi } from './product-ui.mjs';
import { connect, identity, root, safeWork, startProduct, work } from './platform.mjs';

const [, , size, ...args] = process.argv;
const ab = args.includes('--ab');
const executables = args.filter(arg => arg !== '--ab');
const mp = Number(size);
assert.ok([12, 24].includes(mp) && executables.length > 0,
  'Usage: node look-preview-timing.mjs <12|24> <Windows benchmark EXE> [<other build>…] [--ab]');
await safeWork();
const directory = await mkdtemp(path.join(work, 'look-preview-timing-'));
console.log(directory);
const fixture = (await makeFixtures(path.join(directory, 'input')))[mp];
const candidates = [
  { id: 'kodak-aerochrome-iii-1443-v1', name: 'Kodak AEROCHROME III 1443' },
  { id: 'lomochrome-purple-v1', name: 'LomoChrome Purple' },
];
const results = [];
const titles = ['실행 취소', '다시 실행'];

for (const executable of executables) {
  const exe = await realpath(executable);
  assert.ok(exe.startsWith(await realpath(path.join(root, 'work')) + path.sep)
    && path.basename(exe).toLowerCase() === 'photoframe-studio-desktop.exe');
  const run = await mkdtemp(path.join(work, 'look-preview-profile-'));
  const app = await startProduct({ exe, directory: run, benchmarkFolder: true });
  let cdp;
  try {
    cdp = await connect(app.debug);
    const browser = (await cdp.send('Browser.getVersion')).product;
    await cdp.evaluate(installUi, false, false);
    await cdp.evaluate(() => bench.when(() => bench.$('.app') && !bench.$('.app').inert, 'Editor ready', 10000));
    assert.ok((await importPhoto(cdp, fixture)).accepted);
    const { runs, comparison } = await cdp.evaluate(async (candidates, titles, ab) => {
      const { $, when, click, change, settlePreview } = bench;
      const summary = '.preview-meta > span:last-child';
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      click('#tab-look');
      await settlePreview();
      const grouped = Boolean($('.look-item[data-look-id]'));
      const close = grouped ? '.look-preview-actions button:first-child' : '.look-test-status button:last-child';
      const observer = new PerformanceObserver(list => tasks.push(...list.getEntries()));
      const tasks = [];
      observer.observe({ type: 'longtask' });
      async function changeWithPreview(action) {
        // Observe the busy → ready paint, including builds that restore a preview in a single frame.
        const from = performance.now();
        const painted = new Promise((resolve, reject) => {
          let changed = false;
          const meta = $(summary);
          const timeout = setTimeout(() => { observer.disconnect(); reject(Error('Timed out repainting preview')); }, 10000);
          const mutations = new MutationObserver(() => {
            changed ||= meta.textContent.includes('보정 중');
            if (meta.textContent.includes('보정 중')) return;
            if (!changed && !meta.title) return;
            clearTimeout(timeout);
            mutations.disconnect();
            resolve();
          });
          mutations.observe(meta, { attributes: true, subtree: true, characterData: true, childList: true });
        });
        action();
        await painted;
        await frame();
        const through = await frame().then(() => performance.now());
        return { ms: Number((through - from).toFixed(1)), longTasksMs: tasks.filter(task => task.startTime >= from && task.startTime < through)
          .map(task => task.duration) };
      }
      function choose({ id, name }) {
        if (!grouped) return `.look-row button[aria-label="${CSS.escape(name + ' 미리 보기')}"]`;
        const selector = `.look-item[data-look-id="${id}"]`;
        for (let group = $(selector).closest('details'); group; group = group.parentElement.closest('details')) group.open = true;
        return selector;
      }
      const recorded = [];
      if (ab) {
        const slotButton = slot => `button[data-look-slot="${slot}"]`;
        const pressed = slot => $(slotButton(slot))?.getAttribute('aria-pressed') === 'true';
        const strength = () => $('.look-strength output').textContent;
        const previewHash = async () => {
          await settlePreview();
          const canvas = $('.preview canvas[role=img]');
          const patch = canvas.getContext('2d').getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 32, 32);
          const digest = await crypto.subtle.digest('SHA-256', patch.data);
          return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        };
        const zoomLabel = () => $('.zoom-controls span').textContent;
        const originalZoom = zoomLabel();
        click('.zoom-controls button[aria-label="확대"]');
        const zoom = await when(() => zoomLabel() !== originalZoom && zoomLabel(), 'Zoom applied before A/B comparison');
        const neutral = await previewHash();
        await changeWithPreview(() => click(choose(candidates[0])));
        click('.look-pin');
        await when(() => pressed('A') && $(slotButton('B'))?.disabled, 'A pinned with empty B');
        await changeWithPreview(() => click(choose(candidates[1])));
        await changeWithPreview(() => change('.look-strength input', '37'));
        const b = await previewHash();
        const useArrow = slot => {
          const button = $(slotButton(slot === 'A' ? 'B' : 'A'));
          button.focus();
          button.dispatchEvent(new KeyboardEvent('keydown', { key: slot === 'A' ? 'ArrowLeft' : 'ArrowRight', bubbles: true, cancelable: true }));
        };
        for (let i = 0; i < 14; i++) {
          const slot = i % 2 ? 'B' : 'A';
          const sample = await changeWithPreview(() => useArrow(slot));
          const focused = document.activeElement === $(slotButton(slot));
          if (!pressed(slot) || !focused || strength() !== '37%' || zoomLabel() !== zoom) {
            throw Error(`A/B slot ${slot}: pressed=${pressed(slot)}, focused=${focused}, strength=${strength()}, zoom=${zoomLabel()} (expected ${zoom})`);
          }
          recorded.push({ warmup: i < 2, action: 'candidate', slot, ...sample });
        }
        const bAfter = await previewHash();
        await changeWithPreview(() => useArrow('A'));
        const a = await previewHash();
        if (a === b || bAfter !== b || titles.some(title => !$(`button[aria-label="${title}"]`)?.disabled))
          throw Error('A/B preview pixels, repeated B, or untouched edit history did not match');
        const compareButton = '.look-test-status button[aria-pressed]';
        const bounds = $(compareButton).getBoundingClientRect();
        const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        if (!$(compareButton).contains(hit) || getComputedStyle($(slotButton('A'))).borderTopWidth === '0px')
          throw Error('A/B control is covered or has no visible outline');
        await changeWithPreview(() => click(compareButton));
        if (!$('.look-inspector-title')?.textContent.includes('적용 룩 비교 중') ||
          !$('.look-strength input')?.disabled || $('.look-inspector-title[role=status]')) {
          throw Error('Sidebar and displayed look did not agree');
        }
        await changeWithPreview(() => click(compareButton));
        const search = $('.look-search-field input');
        search.focus();
        change('.look-search-field input', candidates[0].name);
        await when(() => search.value !== '', 'Search query entered');
        search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await when(() => search.value === '', 'Escape cleared the search');
        if (!$('.look-comparison-slots')) throw Error('Escape in search discarded A/B');
        $(slotButton('A')).focus();
        recorded.push({ warmup: false, action: 'cancel', ...await changeWithPreview(() =>
          $(slotButton('A')).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))) });
        if (document.activeElement !== search) throw Error('Focus did not return to look search');
        if (await previewHash() !== neutral || $('.look-comparison-slots')) throw Error('Cancel did not restore the applied preview');
        await changeWithPreview(() => click(choose(candidates[0])));
        click('.look-pin');
        await when(() => pressed('A'), 'A pinned before choosing B');
        await changeWithPreview(() => click(choose(candidates[1])));
        await changeWithPreview(() => useArrow('A'));
        click('.look-preview-actions button:last-child');
        await when(() => $(choose(candidates[0])).dataset.applied === 'true' && !$('.look-comparison-slots'), 'Apply the visible A');
        if ($(choose(candidates[1])).dataset.applied === 'true' || $('button[aria-label="실행 취소"]').disabled)
          throw Error('Apply did not commit just the visible A');
        observer.disconnect();
        return { runs: recorded, comparison: { a, b, bAfter, neutral, zoom, sharedStrength: 37,
          applied: candidates[0].id, controlsVerified: true } };
      }
      for (let i = 0; i < 14; i++) {
        const candidate = candidates[i % candidates.length];
        const sample = await changeWithPreview(() => click(choose(candidate)));
        await when(() => ($('.look-inspector-title') ?? $('.look-test-status [role=status]'))
          ?.textContent.includes(candidate.name), 'Look is being tested', 5000);
        recorded.push({ warmup: i < 2, action: 'candidate', name: candidate.name, ...sample });
      }
      recorded.push({ warmup: false, action: 'cancel', ...await changeWithPreview(() => click(close)) });
      const neutral = grouped ? $('.look-item[data-look-id=""]')?.dataset.applied === 'true'
        : $('.look-choices input:checked')?.value === '';
      if (!neutral || titles.some(title => !$(`button[aria-label="${title}"]`)?.disabled))
        throw Error('Candidate traversal touched the committed look or undo history');
      observer.disconnect();
      return { runs: recorded };
    }, candidates, titles, ab);
    let screenshot;
    if (ab) {
      await cdp.evaluate(async ([first, second]) => {
        const { click, settlePreview, when } = bench;
        click(`.look-item[data-look-id="${second.id}"]`);
        await when(() => bench.$('.look-pin'), 'Candidate pin available');
        click('.look-pin');
        await when(() => bench.$('button[data-look-slot=A]')?.getAttribute('aria-pressed') === 'true', 'Comparison A pinned');
        click(`.look-item[data-look-id="${first.id}"]`);
        await when(() => bench.$('button[data-look-slot=B]')?.getAttribute('aria-pressed') === 'true', 'Comparison B visible');
        await settlePreview();
      }, candidates);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      screenshot = `ab-preview-${results.length + 1}.png`;
      await writeFile(path.join(directory, screenshot), Buffer.from(data, 'base64'));
    }
    const values = runs.filter(row => !row.warmup && row.action === 'candidate').map(row => row.ms).sort((a, b) => a - b);
    const quantile = p => values[Math.ceil(p * values.length) - 1];
    results.push({ executable: path.relative(root, exe), identity: await identity(exe), browser, runs, comparison, screenshot,
      summary: { count: values.length, p50Ms: quantile(.5), p95Ms: quantile(.95),
        longTasksMs: runs.filter(run => !run.warmup).flatMap(run => run.longTasksMs) } });
  } finally {
    cdp?.close();
    await app.stop();
  }
}
const cpu = { windows: os.release(), arch: os.arch(), cpu: os.cpus()[0]?.model, node: process.version };
const props = { mp, candidates: candidates.map(candidate => candidate.name), cpu,
  source: { width: fixture.width, height: fixture.height, sha256: fixture.sha256 }, results };
await writeFile(path.join(directory, 'result.json'), JSON.stringify(props, null, 2) + '\n');
console.log(JSON.stringify(results.map(({ executable, summary, runs }) => ({ executable, ...summary, cancelMs: runs.at(-1).ms })), null, 2));
