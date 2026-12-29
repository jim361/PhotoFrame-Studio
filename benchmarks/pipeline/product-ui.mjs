import assert from 'node:assert/strict';
import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { identity, runPowerShell, until } from './platform.mjs';
import { capture, jpegSize, readCaptureTiff } from './fixtures.mjs';

export const look = 'kodak-gold-200-e7022-v1';
export const frame = 'exif-bar';
export const film = 'Spec3 Original Film';

export function installUi(captureWorkers, diagnostics) {
  const $ = selector => document.querySelector(selector);
  const click = selector => {
    const element = $(selector);
    if (!element || element.disabled) throw Error('Unavailable: ' + selector);
    element.click();
  };
  const change = (selector, value) => {
    const element = $(selector);
    if (!element || element.disabled) throw Error('Unavailable: ' + selector);
    const select = element instanceof HTMLSelectElement;
    const type = select ? HTMLSelectElement : HTMLInputElement;
    if (select && !Array.from(element.options).some(option => option.value === value && !option.disabled)) {
      throw Error('Unsupported option: ' + value);
    }
    Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
  };
  const when = async (read, reason, timeout = 90000) => {
    const end = performance.now() + timeout;
    do {
      const result = read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 15));
    } while (performance.now() < end);
    throw Error(reason + ' | ' + [$('.toast'), $('.preview-error'), $('.export-feedback')].map(e => e?.textContent).join(' | '));
  };
  const preview = () => {
    const error = $('.preview-error');
    if (error) throw Error(error.textContent);
    const canvas = $('.preview canvas[role=img]');
    const info = $('.preview-meta span:last-child')?.textContent;
    return canvas?.width > 1 && !canvas.classList.contains('canvas-loading') && /\d+\s*×\s*\d+/.test(info ?? '') &&
      { width: canvas.width, height: canvas.height, at: performance.now() };
  };
  const settlePreview = async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return when(preview, 'Preview did not settle');
  };
  const exportReady = () => when(() => {
    const restriction = $('.export-preflight');
    if (restriction) throw Error(restriction.textContent);
    const action = $('.export-actions button:last-child');
    return action && !action.disabled;
  }, 'Export settings did not become ready');
  const longTasks = [];
  const record = list => longTasks.push(...list.map(e => ({ startMs: e.startTime, durationMs: e.duration, name: e.name })));
  const observer = PerformanceObserver.supportedEntryTypes.includes('longtask') ?
    new PerformanceObserver(list => record(list.getEntries())) : null;
  observer?.observe({ type: 'longtask', buffered: true });
  const stages = [];
  const flushStatus = () => {
    const status = $('.export-job-list li')?.dataset.status;
    if (status && status !== stages.at(-1)?.status) stages.push({ status, at: performance.now() });
  };
  new MutationObserver(flushStatus).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status'] });
  const workerPngs = [], workerTransfers = [], frameWorkerOutputs = [];
  const canvasCalls = [], workerActivity = [], photoClones = [];
  if (diagnostics) {
    const clone = globalThis.structuredClone;
    globalThis.structuredClone = function (value, options) {
      const photos = (Array.isArray(value) ? value : [value]).filter(item => typeof item?.src === 'string' && typeof item.id === 'string' && item.edit);
      if (photos.length) photoClones.push({ epochMs: performance.timeOrigin + performance.now(), photos: photos.length,
        historyEntries: photos.reduce((total, item) => total + (item.history?.past?.length ?? 0) + (item.history?.future?.length ?? 0), 0) });
      return Reflect.apply(clone, this, [value, options]);
    };
    for (const method of ['putImageData', 'drawImage', 'fillRect', 'getImageData']) {
      const original = CanvasRenderingContext2D.prototype[method];
      CanvasRenderingContext2D.prototype[method] = function (...args) {
        const from = performance.now();
        try { return Reflect.apply(original, this, args); }
        finally {
          const ms = performance.now() - from;
          if (ms >= 1) canvasCalls.push({ method, from, ms, width: this.canvas.width, height: this.canvas.height });
        }
      };
    }
  }
  if (captureWorkers || diagnostics) {
    const post = Worker.prototype.postMessage, workers = new WeakMap();
    const workerNames = new WeakMap(), workerIds = new WeakMap();
    let nextWorkerId = 0;
    globalThis.Worker = class extends Worker {
      constructor(url, ...options) {
        super(url, ...options);
        workerNames.set(this, String(url).split('/').at(-1));
        workerIds.set(this, ++nextWorkerId);
        if (diagnostics) workerActivity.push({ at: performance.now(), worker: workerNames.get(this), workerId: workerIds.get(this), event: 'started' });
      }
      terminate() {
        if (diagnostics) workerActivity.push({ at: performance.now(), worker: workerNames.get(this), workerId: workerIds.get(this), event: 'terminated' });
        return super.terminate();
      }
    };
    Worker.prototype.postMessage = function (data, ...rest) {
      if (!workers.has(this)) {
        const pending = new Map();
        workers.set(this, pending);
        this.addEventListener('message', ({ data: message }) => {
          if (diagnostics && message?.memoryTrace) {
            workerActivity.push({ ...message.memoryTrace, worker: workerNames.get(this),
              workerId: workerIds.get(this), event: 'memory-stage' });
            return;
          }
          const request = pending.get(message?.id ?? 'frame');
          if (!request) return;
          pending.delete(message?.id ?? 'frame');
          const receivedAt = performance.now();
          if (diagnostics && typeof message?.memoryBytes === 'number') workerActivity.push({ at: receivedAt,
            worker: workerNames.get(this), workerId: workerIds.get(this), event: 'rendered', outputPort: request.portSent, decoded: message.decoded,
            width: message.width, height: message.height, wasmLinearBytes: message.memoryBytes, cacheBytes: message.cacheBytes });
          const result = { worker: workerNames.get(this), kind: request.kind, portSent: request.portSent,
            requestedAt: request.at, receivedAt, width: message.width, height: message.height, error: message.error };
          if (request.kind === 'frame') {
            if (diagnostics && Array.isArray(message.memoryStages)) {
              for (const stage of message.memoryStages) workerActivity.push({ ...stage, worker: workerNames.get(this),
                workerId: workerIds.get(this), event: 'memory-stage' });
            }
            frameWorkerOutputs.push({ ...result, bytes: message.blob?.size, mime: message.blob?.type,
              ...(request.decorationBand ? { decorationBand: request.decorationBand } : {}) });
            return;
          }
          const bytes = message?.buffer;
          if (request.portSent) {
            workerTransfers.push({ ...result, replyKind: message.kind, mainReplyBytes: bytes?.byteLength,
              decoded: message.decoded, decodeMs: message.decodeMs, renderMs: message.renderMs, wasmLinearBytes: message.memoryBytes });
          }
          if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 29) return;
          const header = new Uint8Array(bytes, 0, 29);
          const isPng = header[0] === 137 && header[1] === 80 && header[2] === 78 && header[3] === 71;
          if (!isPng || header[24] !== 16) return;
          const evidence = {
            ...result, bytes: bytes.byteLength,
            width: message.width, height: message.height, bitDepth: header[24],
          };
          workerPngs.push(evidence);
          evidence.digest = crypto.subtle.digest('SHA-256', bytes).then(digest => {
            evidence.sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
          });
        });
      }
      if (data?.port instanceof MessagePort) {
        const band = data.legacyPng?.band;
        workers.get(this).set('frame', { kind: 'frame', at: performance.now(), portSent: true,
          decorationBand: diagnostics && band ? { width: data.width, height: band.height, top: band.top } : undefined });
      }
      const legacyPng16 = data?.kind === 'encoded' && data.encoding?.format === 'png16';
      if (data?.outputPort instanceof MessagePort || legacyPng16 || ['png16', 'png16-original'].includes(data?.kind) ||
          (diagnostics && Number.isInteger(data?.id))) {
        workers.get(this).set(data.id, { kind: data.kind, at: performance.now(), portSent: data.outputPort instanceof MessagePort });
      }
      const stageTarget = (workerNames.get(this)?.startsWith('frame8Worker-') && data?.port instanceof MessagePort) ||
        (workerNames.get(this)?.startsWith('lightcraftLabWorker-') && data?.kind === 'preview');
      const payload = diagnostics && stageTarget
        ? { ...data, traceMemory: true } : data;
      return Reflect.apply(post, this, [payload, ...rest]);
    };
  }
  globalThis.bench = {
    $, click, change, when, settlePreview, exportReady, stages, canvasCalls, workerActivity, photoClones,
    observerSupported: !!observer, timeOrigin: performance.timeOrigin,
    tasks(from, through) {
      if (observer) record(observer.takeRecords());
      return longTasks.filter(task => task.startMs < through && task.startMs + task.durationMs > from);
    },
    async workerEvidence(from, through) {
      const within = row => row.receivedAt >= from && row.receivedAt <= through;
      const selected = workerPngs.filter(within);
      await Promise.all(selected.map(png => png.digest));
      return { workerPng: selected.map(({ digest, ...png }) => png),
        workerTransfers: workerTransfers.filter(within), frameWorkerOutputs: frameWorkerOutputs.filter(within) };
    },
  };
}

export async function importPhoto(cdp, fixture) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][multiple]' });
  assert.ok(nodeId, 'Product photo input was not found');
  const from = await cdp.evaluate(() => {
    bench.$('.toast button')?.click();
    return performance.now();
  });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [fixture.file] });
  return cdp.evaluate(async (filename, start) => {
    const { $, when, settlePreview } = bench;
    const outcome = await when(() => {
      if ($('.preview-meta span')?.textContent === filename) return { accepted: true };
      const error = $('.toast-error');
      return error && { accepted: false, message: error.textContent.trim() };
    }, 'Photo import timed out');
    const completedAt = performance.now();
    if (!outcome.accepted) return { ...outcome, from: start, completedAt, importMs: completedAt - start };
    const preview = await settlePreview();
    return { ...outcome, from: start, completedAt, importMs: completedAt - start,
      firstPreviewMs: preview.at - start, preview };
  }, path.basename(fixture.file), from);
}

export async function configureFrame(cdp, fixture) {
  return cdp.evaluate(async (frameId, filmName, cameraName) => {
    const { $, click, when, change, settlePreview } = bench;
    const from = performance.now();
    click('#tab-frame');
    await when(() => $('.frame-style-picker summary'), 'Frame picker');
    click('.frame-style-picker summary');
    click(`.frame-style-picker button[value="${frameId}"]`);
    const camera = await when(() => $('input[aria-label="카메라 표시 이름"]'), 'EXIF camera field');
    if (camera.value !== cameraName) throw Error('Unexpected EXIF camera: ' + camera.value);
    const filmField = 'input[aria-label="원필름 이름"]';
    await when(() => $(filmField), 'Original film field');
    change(filmField, filmName);
    const lines = await when(() => {
      const frameText = $('.frame-text-preview')?.textContent ?? '';
      return frameText.includes(cameraName) && frameText.includes(filmName) && frameText;
    }, 'Frame text must contain both the EXIF camera and original film', 5000);
    const preview = await settlePreview();
    return { from, elapsedMs: preview.at - from, camera: camera.value, film: $(filmField).value, text: lines };
  }, frame, film, fixture.camera);
}

export async function applyLook(cdp, lookId = look) {
  return cdp.evaluate(async lookId => {
    const { $, change, click, when, settlePreview } = bench;
    click('#tab-look');
    const input = value => `.look-choices input[value="${value}"]`;
    const button = value => `.look-item[data-look-id="${value}"]`;
    await when(() => $(input(lookId)) || $(button(lookId)), 'Product look ' + lookId);
    const grouped = Boolean($(button(lookId)));
    const selected = value => grouped
      ? $(button(value))?.dataset.applied === 'true'
      : $(input(value))?.checked;
    const choose = async value => {
      if (grouped) {
        const item = $(button(value));
        for (let group = item.closest('details'); group; group = group.parentElement.closest('details')) group.open = true;
        item.click();
        await when(() => item.getAttribute('aria-pressed') === 'true' && $('.look-preview-actions'), 'Look preview');
        if (value && $('.look-strength input')?.value !== '100') {
          change('.look-strength input', '100');
          await when(() => $('.look-strength input')?.value === '100', 'Preview strength at 100%');
        }
        click('.look-preview-actions button:last-child');
      } else click(input(value));
      await when(() => selected(value), 'Applied look ' + value);
    };
    if (selected(lookId)) {
      await choose('');
      await settlePreview();
    }
    const from = performance.now();
    await choose(lookId);
    await when(() => $('.look-strength input')?.value === '100', 'Selected look at 100%');
    const preview = await settlePreview();
    return { from, elapsedMs: preview.at - from, preview, longTasks: bench.tasks(from, preview.at) };
  }, lookId);
}

export async function exportPhoto(cdp, { directory, pid, format, size, desktop, captureMetadata, prepareFolder }) {
  if (!desktop) await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: directory, eventsEnabled: true });
  await prepareFolder?.();
  const clickAt = await cdp.evaluate(async (format, size, captureMetadata) => {
    const { $, click, when, change, stages } = bench;
    click('.export-button');
    await when(() => $('.export-dialog[open]'), 'Export dialog');
    change('.export-options fieldset > label select', format);
    change('.export-size-fields select', size);
    if (captureMetadata) {
      const checkbox = [...document.querySelectorAll('.export-options input[type=checkbox]')][0];
      if (!checkbox) throw Error('Frame16 capture metadata switch is missing');
      checkbox.click();
    }
    await bench.exportReady();
    stages.length = 0;
    const at = performance.now();
    click('.export-actions button:last-child');
    return at;
  }, format, size, captureMetadata);
  if (desktop && !prepareFolder) {
    try { await runPowerShell('folder-dialog.ps1', ['-AppProcessId', String(pid), '-Folder', directory]); }
    catch (error) {
      const pickerStatus = await cdp.evaluate(() => bench.$('.export-progress')?.textContent ?? '').catch(() => '');
      throw Error('Native folder picker: ' + pickerStatus + ' | ' + (error.stderr?.trim() || error.message));
    }
  }
  const queue = await cdp.evaluate(async () => {
    const { $, when, stages } = bench;
    const finished = await when(() => {
      const job = $('.export-job-list li');
      const button = $('.export-actions button:last-child');
      const status = job?.dataset.status;
      const problem = $('.export-feedback[data-error]');
      if (problem && (!status || status === 'failed')) throw Error(problem.textContent + ' ' + (job?.textContent ?? ''));
      return status === 'saved' && button?.disabled && $('.export-progress')?.textContent.includes('출력 완료') &&
        { at: performance.now(), summary: job.textContent };
    }, 'Export queue did not report completion', 160000);
    return { ...finished, stages: [...stages] };
  });
  const suffix = format === 'frame-jpeg' ? /\.jpe?g$/i : /\.png$/i;
  const names = await until(async () => {
    const candidates = (await readdir(directory)).filter(file => suffix.test(file));
    return candidates.length && candidates;
  }, 15000, 'Export did not produce a file on disk');
  assert.equal(names.length, 1, 'Expected exactly one output file');
  const onDiskAt = Date.now();
  const file = path.join(directory, names[0]);
  const bytes = await readFile(file);
  const info = format === 'frame-jpeg' ? jpegSize(bytes) : pngInfo(bytes);
  assert.equal(info.bitDepth, format === 'frame-png16' ? 16 : 8, 'Output bit depth');
  if (captureMetadata) assert.deepEqual(info.capture, capture, 'PNG16 original-capture EXIF');
  const evidence = await cdp.evaluate(async (from, through) => {
    const { workerEvidence, tasks, click } = bench;
    const result = { ...await workerEvidence(from, through), longTasks: tasks(from, through) };
    click('.export-dialog button[aria-label="출력 창 닫기"]');
    return result;
  }, clickAt, queue.at);
  return { clickAt, onDiskAt, ...queue, ...evidence, output: { file, ...info, ...await identity(file) } };
}

function pngInfo(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR', 'PNG IHDR');
  const info = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bitDepth: bytes[24], colorType: bytes[25], chunks: [] };
  for (let offset = 8; offset < bytes.length;) {
    const end = offset + 12 + bytes.readUInt32BE(offset);
    assert.ok(end <= bytes.length, 'PNG chunk size');
    const name = bytes.toString('ascii', offset + 4, offset + 8);
    if (!info.chunks.includes(name)) info.chunks.push(name);
    if (name === 'eXIf') info.capture = readCaptureTiff(bytes.subarray(offset + 8, end - 4));
    offset = end;
    if (name === 'IEND') {
      assert.equal(offset, bytes.length, 'PNG trailing bytes');
      return info;
    }
  }
  throw Error('PNG IEND is missing');
}
