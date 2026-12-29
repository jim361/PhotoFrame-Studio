// Run the product client and worker without a browser. Node memory is not WebView2 memory.
import assert from 'node:assert/strict';
import { Worker as NodeWorker, isMainThread, parentPort } from 'node:worker_threads';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { LightcraftClient } from '../../apps/editor/src/lightcraftClient.ts';
import * as protocol from '../../apps/editor/src/lightcraftWorkerProtocol.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const pkg = new URL('../../packages/lightcraft-bridge/pkg/', import.meta.url);
const hash = data => createHash('sha256').update(data).digest('hex');

async function workerMain() {
  const bridge = await import(new URL('lightcraft_bridge.js', pkg));
  const self = { onmessage: undefined,
    postMessage: (data, options) => parentPort.postMessage(data, options?.transfer) };
  const dependencies = {
    '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js': {
      ...bridge, default: () => bridge.default({ module_or_path: readFileSync(new URL('lightcraft_bridge_bg.wasm', pkg)) }),
    },
    './lightcraftWorkerProtocol': protocol,
  };
  const code = ts.transpileModule(readFileSync(new URL('../../apps/editor/src/lightcraftLabWorker.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.compileFunction(code, ['require', 'exports', 'self', 'crypto', 'performance'])(name => {
    assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name];
  }, {}, self, crypto, performance);
  parentPort.on('message', data => self.onmessage({ data }));
}

export async function runSequence(job) {
  assert.equal(isMainThread, true);
  assert.match(job.wasmSha256, /^[a-f0-9]{64}$/);
  assert.ok(Array.isArray(job.sources) && job.sources.length > 0 && job.sources.length <= 12);
  assert.ok(Array.isArray(job.steps) && job.steps.length > 0 && job.steps.length <= 240);
  const pins = new Map();
  for (const path of ['apps/editor/src/lightcraftClient.ts', 'apps/editor/src/lightcraftLabWorker.ts',
    'apps/editor/src/lightcraftWorkerProtocol.ts', 'apps/editor/src/photoEncoding.ts',
    'packages/lightcraft-bridge/pkg/lightcraft_bridge.js', 'packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm']) {
    pins.set(resolve(root, path), hash(await readFile(resolve(root, path))));
  }
  assert.equal(pins.get(fileURLToPath(new URL('lightcraft_bridge_bg.wasm', pkg))), job.wasmSha256);
  const sources = new Map();
  for (const source of job.sources) {
    assert.match(source.id, /^[a-z0-9-]+$/); assert.ok(!sources.has(source.id));
    assert.match(source.sha256, /^[a-f0-9]{64}$/);
    const path = resolve(root, source.path), input = await readFile(path);
    assert.ok(input.length <= 20 * 1024 * 1024, 'Product input limit is 20MiB');
    assert.equal(hash(input), source.sha256, source.id);
    pins.set(path, source.sha256);
    sources.set(source.id, { key: source.id, hash: source.sha256, file: new File([input], basename(path)) });
  }
  for (const step of job.steps) {
    assert.ok(sources.has(step.source)); assert.equal(typeof step.settings, 'object');
    assert.ok(step.settings !== null && !Array.isArray(step.settings));
    protocol.photoRequestOptions(step.kind, step.maxEdge, step.encoding);
    assert.equal(typeof step.releaseAfter, 'boolean', 'State the worker lifetime explicitly');
  }
  const exits = [], active = new Set();
  let created = 0, terminated = 0;
  class WorkerAdapter {
    constructor(url) {
      assert.ok(url.pathname.endsWith('/lightcraftLabWorker.ts'));
      this.thread = new NodeWorker(new URL(import.meta.url)); created++; active.add(this);
      this.thread.on('message', data => this.onmessage?.({ data }));
      this.thread.on('messageerror', () => this.onmessageerror?.());
      this.thread.on('error', () => this.onerror?.());
      exits.push(new Promise(resolveExit => this.thread.once('exit', code => {
        active.delete(this);
        if (!this.stopped) this.onerror?.();
        resolveExit(code);
      })));
    }
    postMessage(data, transfer) { this.thread.postMessage(data, transfer); }
    terminate() {
      if (!this.stopped) { this.stopped = true; terminated++; void this.thread.terminate(); }
    }
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: WorkerAdapter, configurable: true });
  const client = new LightcraftClient(), records = [], references = new Map();
  const started = performance.now();
  let peakRssBytes = process.memoryUsage().rss, abort;
  const rssLimitBytes = 1536 * 1024 * 1024, wallLimitMs = 600_000;
  const sample = setInterval(() => {
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
    if (!abort && (peakRssBytes > rssLimitBytes || performance.now() - started > wallLimitMs)) {
      abort = new Error('Headless sequence exceeded its RSS or time budget'); client.stop(abort);
    }
  }, 25);
  try {
    for (const [index, step] of job.steps.entries()) {
      if (abort) throw abort;
      const at = performance.now();
      const output = await client.request(sources.get(step.source), JSON.stringify(step.settings), step.kind, step.maxEdge, step.encoding);
      if (step.releaseAfter) client.stop();
      const fingerprint = { width: output.width, height: output.height, bytes: output.buffer.byteLength,
        sha256: hash(new Uint8Array(output.buffer)) };
      if (step.expected) assert.deepEqual(fingerprint, step.expected, 'Existing output changed');
      const signature = JSON.stringify({ source: step.source, settings: step.settings, kind: step.kind,
        maxEdge: step.maxEdge, encoding: step.encoding });
      if (references.has(signature)) assert.deepEqual(fingerprint, references.get(signature), 'Repeated output changed');
      else references.set(signature, fingerprint);
      const row = { index, source: step.source, kind: step.kind, releaseAfter: step.releaseAfter,
        ...fingerprint, milliseconds: performance.now() - at, decodeMs: output.decodeMs, renderMs: output.renderMs,
        wasmLinearBytes: output.memoryBytes, cacheBytes: output.cacheBytes, decoded: output.decoded,
        rssBytes: process.memoryUsage().rss, activeThreads: active.size, workersCreated: created };
      records.push(row);
      console.log(JSON.stringify({ phase: 'step', ...row }));
    }
  } finally {
    clearInterval(sample); client.stop(); await Promise.all(exits);
    if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor); else Reflect.deleteProperty(globalThis, 'Worker');
    for (const [path, digest] of pins) assert.equal(hash(await readFile(path)), digest, 'Input/code changed: ' + path);
  }
  assert.equal(active.size, 0); assert.equal(terminated, created);
  return { status: 'PASS', records, distinctOutputs: references.size, workersCreated: created, workersTerminated: terminated,
    activeWorkersAfter: active.size, elapsedMs: performance.now() - started, peakSampledNodeRssBytes: peakRssBytes,
    rssAfterWorkerExitBytes: process.memoryUsage().rss, rssLimitBytes, wallLimitMs, inputAndCodeHashes: Object.fromEntries(pins),
    note: 'Real product client/worker + fixed WASM in Node worker_threads. No UI, WebView2, frame composition, forced GC, or native runtime adoption. RSS includes the harness and TypeScript loader; WASM capacity is not live allocation. Worker exit is awaited only at final cleanup.' };
}

if (!isMainThread) await workerMain();
else if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4, 'Use node --experimental-strip-types product-worker-sequence.mjs job.json new-output-directory');
  const job = JSON.parse(await readFile(resolve(process.argv[2]), 'utf8'));
  const out = resolve(process.argv[3]); await mkdir(out); // Never replace an existing result.
  try {
    const result = await runSequence(job);
    await writeFile(resolve(out, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  } catch (error) {
    await writeFile(resolve(out, 'failure.json'), JSON.stringify({ error: String(error), stack: error.stack }, null, 2), { flag: 'wx' });
    throw error;
  }
}
