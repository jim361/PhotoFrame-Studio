import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { MessageChannel, Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { makeFixtures } from './fixtures.mjs';
import { identity, safeWork, saveJson, work } from './platform.mjs';

const sha = buffer => createHash('sha256').update(Buffer.isBuffer(buffer) ? buffer : new Uint8Array(buffer)).digest('hex');

if (!isMainThread) {
  // Only transport and local WASM loading are adapted. The frozen product Worker body runs as built.
  globalThis.self = {
    location: { href: 'https://spec3.invalid/assets/worker.js' },
    postMessage: (value, transfer) => parentPort.postMessage(value, Array.isArray(transfer) ? transfer : transfer?.transfer),
  };
  globalThis.fetch = async input => {
    assert.ok(workerData.wasm);
    assert.equal(String(input), 'https://spec3.invalid/assets/' + path.basename(workerData.wasm));
    return new Response(await readFile(workerData.wasm), { headers: { 'Content-Type': 'application/wasm' } });
  };
  vm.runInThisContext(await readFile(workerData.js, 'utf8'), { filename: workerData.js });
  parentPort.on('message', data => self.onmessage({ data }));
} else {
  await main();
}

function receive(port, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Worker timed out: ' + label)), 120000);
    const message = value => finish(null, value);
    const failure = error => finish(error);
    function finish(error, value) {
      clearTimeout(timer);
      port.off('message', message).off('error', failure).off('messageerror', failure);
      if (error) reject(error);
      else resolve(value);
    }
    port.once('message', message).once('error', failure).once('messageerror', failure);
  });
}

async function main() {
  assert.equal(process.argv.length, 4, 'node --experimental-strip-types headless-workers.mjs <before snapshot> <after dist>');
  await safeWork();
  const directory = await mkdtemp(path.join(work, 'headless-workers-'));
  const output = path.join(directory, 'result.json');
  console.log(output);
  const result = { scope: 'node-worker-threads-frozen-dist-headless-smoke', cases: {} };
  const before = await realpath(path.resolve(process.argv[2]));
  const after = await realpath(path.resolve(process.argv[3]));
  const workers = [];
  try {
    const fixtures = await makeFixtures(path.join(directory, 'input'));
    result.fixtures = fixtures;
    async function asset(directory, pattern) {
      const files = (await readdir(directory)).filter(file => pattern.test(file));
      assert.equal(files.length, 1, String(pattern));
      return path.join(directory, files[0]);
    }
    async function launch(dist, workerPattern, hasWasm) {
      const assets = path.join(dist, 'assets');
      const js = await asset(assets, workerPattern);
      const wasm = hasWasm ? await asset(assets, /\.wasm$/) : undefined;
      const worker = new Worker(new URL(import.meta.url), { workerData: { js, wasm } });
      workers.push(worker);
      result.artifacts ??= {};
      result.artifacts[js] = await identity(js);
      if (wasm) result.artifacts[wasm] = await identity(wasm);
      return worker;
    }
    const options = { format: 'photoframe-lightcraft', version: 1,
      revision: 'ae7ac42a109e3a18481c916d55516ed60535e49f', process: 2, controls: {} };
    const look = { id: 'kodak-gold-200-e7022-v1', strength: 100 };
    let id = 0;
    async function request(worker, mp, kind, optionsExtra = {}) {
      const fixture = fixtures[mp];
      // readFile buffers may be pooled. Transfer only the exact fixture byte range.
      const original = optionsExtra.reuse ? undefined : Uint8Array.from(await readFile(fixture.file)).buffer;
      const { reuse, ...settings } = optionsExtra;
      const message = { id: ++id, key: String(mp), kind, buffer: original, settings: JSON.stringify(options),
        verifiedHash: fixture.sha256, ...settings };
      const reply = receive(worker, kind);
      worker.postMessage(message, [...(original ? [original] : []), ...(message.outputPort ? [message.outputPort] : [])]);
      return reply;
    }
    function ack(reply, kind, mp) {
      assert.ok(!reply.error, reply.error);
      assert.equal(reply.kind, kind);
      assert.ok(reply.buffer instanceof ArrayBuffer);
      assert.equal(reply.buffer.byteLength, 0);
      assert.equal(reply.orientedWidth * reply.orientedHeight, mp * 1_000_000);
      const { buffer, ...rest } = reply;
      return { ...rest, mainReplyBytes: buffer.byteLength };
    }
    const baseline = await launch(path.join(before, 'dist'), /^lightcraftLabWorker-.*\.js$/, true);
    const rejected = await request(baseline, 24, 'preview', { maxEdge: 1280 });
    assert.match(rejected.error ?? '', /too large.*6000×4000/);
    result.cases.before24 = { rejected: true, message: rejected.error };
    const old = await request(baseline, 12, 'png16-original');
    assert.ok(!old.error, old.error);
    assert.equal(old.width * old.height, 12_000_000);
    await baseline.terminate();
    const oldPng = path.join(directory, 'before-wasm-photo.png');
    await writeFile(oldPng, new Uint8Array(old.buffer), { flag: 'wx' });
    const { decodeFrame16PhotoPng } = await import(pathToFileURL(path.join(before, 'src/frame16Png.ts')));
    const { applyFilmLook } = await import(pathToFileURL(path.join(before, 'src/filmLook.ts')));
    const decoded = await decodeFrame16PhotoPng(new Uint8Array(old.buffer));
    const beforeNeutral = sha(decoded.samples.buffer);
    await applyFilmLook(decoded.samples, 3, look);
    const beforeLook = sha(decoded.samples.buffer);
    result.cases.before12 = { kind: old.kind, ...await identity(oldPng), width: old.width, height: old.height,
      neutralSamplesSha256: beforeNeutral, lookSamplesSha256: beforeLook, decodeMs: old.decodeMs, renderMs: old.renderMs };
    console.log('before: 24MP rejected, 12MP real PNG16 decoded');

    const producer24 = await launch(after, /^lightcraftLabWorker-.*\.js$/, true);
    const rgba = new MessageChannel();
    try {
      const [reply, raw] = await Promise.all([
        request(producer24, 24, 'preview', { maxEdge: 6000, look, outputPort: rgba.port1 }), receive(rgba.port2, '24MP RGBA port'),
      ]);
      assert.equal(raw.width * raw.height, 24_000_000);
      assert.equal(raw.buffer.byteLength, raw.width * raw.height * 4);
      result.cases.after24 = { ack: ack(reply, 'preview', 24), width: raw.width, height: raw.height,
        portBytes: raw.buffer.byteLength, rgbaSha256: sha(raw.buffer) };
    } finally { rgba.port1.close(); rgba.port2.close(); await producer24.terminate(); }
    console.log('after: 24MP RGBA reaches MessagePort');

    const producer12 = await launch(after, /^lightcraftLabWorker-.*\.js$/, true);
    for (const [index, name, expected] of [[0, 'neutral', beforeNeutral], [1, 'look', beforeLook]]) {
      const rgb = new MessageChannel();
      try {
        const [reply, raw] = await Promise.all([
          request(producer12, 12, 'rgb16', { maxEdge: 8192, reuse: index > 0,
            ...(index ? { look } : {}), outputPort: rgb.port1 }),
          receive(rgb.port2, '12MP RGB16 port'),
        ]);
        assert.equal(raw.width * raw.height, 12_000_000);
        assert.equal(raw.buffer.byteLength, raw.width * raw.height * 6);
        const digest = sha(raw.buffer);
        result.cases['after12-' + name] = { ack: ack(reply, 'rgb16', 12), portBytes: raw.buffer.byteLength,
          rgb16Sha256: digest, sameSamplesAsBaseline: digest === expected };
      } finally { rgb.port1.close(); rgb.port2.close(); }
    }
    const compositor = await launch(after, /^frame16Worker-.*\.js$/, false);
    const direct = new MessageChannel();
    try {
      const width = 2048, height = 1600, bandRows = Math.floor(65536 / width);
      const bands = Array.from({ length: Math.ceil(height / bandRows) }, (_, index) =>
        new Uint8ClampedArray(width * Math.min(bandRows, height - index * bandRows) * 4));
      const rect = { x: 24, y: 18, width: 2000, height: 1500 };
      const layout = { width, height, drawRect: rect, photoWindow: rect };
      const background = '#f4f0e6', metadata = { policy: 'omit' };
      const done = receive(compositor, 'actual frame16 Worker');
      compositor.postMessage({ port: direct.port2, source: { width: fixtures[12].width, height: fixtures[12].height }, bandRows, bands,
        layout, background, format: 'frame-png16', metadata }, [direct.port2, ...bands.map(band => band.buffer)]);
      const [reply, frame] = await Promise.all([
        request(producer12, 12, 'rgb16', { maxEdge: 8192, reuse: true, look, outputPort: direct.port1 }), done,
      ]);
      assert.ok(!frame.error, frame.error);
      assert.ok(frame.blob instanceof Blob && frame.blob.type === 'image/png');
      const png = Buffer.from(await frame.blob.arrayBuffer());
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24]], [width, height, 16]);
      const file = path.join(directory, 'after-headless-frame16.png');
      await writeFile(file, png, { flag: 'wx' });
      const { composeFrame16 } = await import(pathToFileURL(path.join(before, 'src/frame16.ts')));
      const { encodeFrame16 } = await import(pathToFileURL(path.join(before, 'src/frame16Encoding.ts')));
      const beforeFrame = await encodeFrame16(composeFrame16(decoded, layout, background), 'frame-png16', metadata);
      const beforeFile = path.join(directory, 'before-headless-frame16.png');
      await writeFile(beforeFile, new Uint8Array(await beforeFrame.arrayBuffer()), { flag: 'wx' });
      result.cases.beforeFrame16 = { file: beforeFile, ...await identity(beforeFile) };
      result.cases.afterFrame16 = { ack: ack(reply, 'rgb16', 12), width, height, bitDepth: 16, file, ...await identity(file),
        decoration: 'synthetic empty RGBA bands, fixed geometry' };
      result.cases.afterFrame16.sameBytesAsBaseline = result.cases.afterFrame16.sha256 === result.cases.beforeFrame16.sha256;
    } finally { direct.port1.close(); direct.port2.close(); }
    console.log('after: actual frame16 Worker wrote and verified a 16-bit PNG');
    result.status = ['after12-neutral', 'after12-look'].every(key => result.cases[key].sameSamplesAsBaseline) &&
      result.cases.afterFrame16.sameBytesAsBaseline ? 'completed' : 'output-mismatch';
    if (result.status !== 'completed') process.exitCode = 1;
  } catch (error) {
    result.status = 'failed';
    result.error = error.stack;
    process.exitCode = 1;
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
    await saveJson(output, result);
    console.log(result.error ?? result.status);
  }
}
