import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { bytesHash, nativeCapability, NativeHostClient, productWasmSha256, requestFrame, responseFrame } from '../src/nativeHostClient.ts';
import type { NativeInvoke } from '../src/nativeHostClient.ts';
import { Superseded } from '../src/latestTask.ts';
import { createExportJobs, executeExportQueue } from '../src/exportQueue.ts';
import type { Photo } from '../src/editor';

const capability = { protocol: 1, rendererFingerprint: 'a'.repeat(64), wasmSha256: productWasmSha256 };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
async function source() { const file = new File(['original'], 'photo.png'); return { key: 'original', file, hash: await bytesHash(await file.arrayBuffer()) }; }
async function reply(request: any, changes: Record<string, unknown> = {}, sample?: ArrayBuffer,
  buffer = new Uint8Array([1, 2, 3, 255]).buffer) {
  return requestFrame({ protocol: 1, event: 'ok', requestId: request.requestId, sourceGeneration: request.sourceGeneration,
    sourceSha256: request.source.sha256, recipeSha256: request.recipeSha256, rendererFingerprint: request.rendererFingerprint,
    source: { width: 1, height: 1, orientedWidth: 1, orientedHeight: 1, orientation: 1, bitDepth: 16, colorOrigin: 'Untagged', colorSpace: 'Srgb' },
    output: { format: 'rgba8', width: 1, height: 1, byteLength: 4, sha256: await bytesHash(buffer) },
    metrics: { decodeMs: 1, renderMs: 2, retainedInputBytes: 0, cacheBytes: 0 },
    ...(request.cube ? { cube: request.cube } : {}),
    ...(sample ? { preLookRgba: { byteLength: sample.byteLength, sha256: await bytesHash(sample) } } : {}), ...changes }, buffer, sample);
}
test('large native requests release private scratch storage without detaching caller input or returned pixels', async () => {
  const f = fixture(), bytes = new Uint8Array(2 * 1024 * 1024);
  bytes.fill(73);
  const file = new Blob([bytes]), hash = await bytesHash(bytes);
  const buffers: ArrayBuffer[] = [];
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => { const buffer = await read(); buffers.push(buffer); return buffer; };
  for (const original of [undefined, bytes.buffer]) {
    const pending = f.client.request({ key: 'photo', file, hash }, '{}', 'preview', 1280, undefined, { original });
    await f.wait(original ? 2 : 1);
    const req = f.requests.at(-1)!;
    assert.equal(await bytesHash(responseFrame(req.raw).buffer), hash);
    assert.equal(buffers.length, 1);
    if ('transfer' in ArrayBuffer.prototype) assert.equal(buffers[0].byteLength, 0);
    req.result.resolve(await reply(req.header));
    const output = await pending;
    assert.equal(await bytesHash(bytes), hash);
    assert.deepEqual([...new Uint8Array(output.buffer)], [1, 2, 3, 255]);
    if ('transfer' in ArrayBuffer.prototype) assert.equal(req.raw.byteLength, 0);
  }
});

function fixture(readReply?: (offset: number) => ArrayBuffer) {
  const requests: { header: any; raw: ArrayBuffer; options?: Parameters<NativeInvoke>[2]; result: ReturnType<typeof deferred<ArrayBuffer>> }[] = [];
  let requestAdded = deferred<void>();
  const reads: unknown[] = [];
  const cancellations: any[] = [];
  let cancel = async (): Promise<unknown> => ({ status: 'settled' });
  const call = (async (command: string, args?: any, options?: Parameters<NativeInvoke>[2]) => {
    if (command === 'desktop_native_info') return capability;
    if (command === 'desktop_native_cancel') { cancellations.push(args); return cancel(); }
    if (command === 'desktop_native_read_reply' && readReply) { reads.push(args); return readReply(args.offset); }
    assert.equal(command, 'desktop_native_render');
    const result = deferred<ArrayBuffer>(); requests.push({ header: responseFrame(args).header, raw: args, options, result });
    requestAdded.resolve(); requestAdded = deferred<void>(); return result.promise;
  }) as NativeInvoke;
  return { client: new NativeHostClient(call), requests, reads, cancellations, onCancel: (next: typeof cancel) => { cancel = next; },
    wait: async (count = 1) => {
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Native request ${count} did not arrive`)), 5000); });
      try {
        while (requests.length < count) await Promise.race([requestAdded.promise, timeout]);
        assert.equal(requests.length, count);
      } finally { clearTimeout(timer!); }
    } };
}

test('native client uses actual binary frames and verifies source, recipe, renderer and output', async () => {
  const f = fixture(), original = await source(), pending = f.client.request(original, '{"version":4}', 'preview'); await f.wait();
  const request = f.requests[0]; assert.equal(request.header.recipeSha256, await bytesHash(new TextEncoder().encode('{"version":4}')));
  assert.equal(request.header.source.sha256, original.hash); assert.deepEqual(request.header.operation, { kind: 'preview', maxWidth: 1280, maxHeight: 1280 });
  assert.equal(new TextDecoder().decode(responseFrame(request.raw).buffer), 'original');
  request.result.resolve(await reply(request.header)); const output = await pending;
  assert.deepEqual([...new Uint8Array(output.buffer)], [1, 2, 3, 255]); assert.equal(output.cacheBytes, 0);
  assert.equal(await original.file.text(), 'original');
});
test('native preview selects chunks above 2048px and accepts short replies without extra reads', async () => {
  const original = await source();
  for (const [edge, kind, chunked] of [
    [2048, 'preview', false], [2049, 'preview', true], [4096, 'preview', true],
    [4097, 'detail', true], [8192, 'detail', true], [12288, 'detail', true],
  ] as const) {
    const f = fixture(), pending = f.client.request(original, '{}', 'preview', edge);
    await f.wait();
    const { header, options, result } = f.requests[0];
    assert.deepEqual(header.operation, { kind, maxWidth: edge, maxHeight: edge });
    assert.deepEqual(options?.headers, chunked ? { 'x-photoframe-render-chunks': '1' } : undefined, `${edge}px`);
    result.resolve(await reply(header));
    assert.deepEqual([...new Uint8Array((await pending).buffer)], [1, 2, 3, 255]);
    assert.deepEqual(f.cancellations, []);
  }
});

const partBytes = 4 * 1024 * 1024;
async function largePreviewReply(header: any, sample?: ArrayBuffer) {
  const width = 2048, height = 1152;
  const pixels = new Uint8Array(width * height * 4);
  pixels.fill(17, 0, partBytes);
  pixels.fill(39, partBytes, 2 * partBytes);
  pixels.fill(255, 2 * partBytes);
  const sha256 = await bytesHash(pixels);
  const frame = await reply(header, {
    source: { width, height, orientedWidth: width, orientedHeight: height, orientation: 1, bitDepth: 8, colorOrigin: 'Untagged', colorSpace: 'Srgb' },
    output: { format: 'rgba8', width, height, byteLength: pixels.byteLength, sha256 },
  }, sample, pixels.buffer);
  return { frame, sha256 };
}
test('brightness samples keep large preview and detail replies whole', async () => {
  const original = await source(), sample = new Uint8Array(16_384 * 4).fill(83);
  for (const edge of [4096, 8192]) {
    const f = fixture(), pending = f.client.request(original, '{}', 'preview', edge, undefined, { measureBrightness: true });
    await f.wait();
    const { header, options, result } = f.requests[0];
    assert.equal(header.measureBrightness, true);
    assert.equal(options?.headers, undefined);
    const { frame, sha256 } = await largePreviewReply(header, sample.buffer);
    result.resolve(frame);
    const output = await pending;
    assert.deepEqual(output.preLookRgba, sample);
    assert.equal(await bytesHash(output.buffer), sha256);
  }
});
for (const edge of [2049, 8192]) {
  test(`native ${edge}px preview assembles 4 MiB chunks without an output port`, async () => {
    const f = fixture(offset => frame.slice(offset, offset + partBytes));
    const pending = f.client.request(await source(), '{}', 'preview', edge, undefined, { measureBrightness: false });
    await f.wait();
    const { header, options, result } = f.requests[0];
    assert.deepEqual(options?.headers, { 'x-photoframe-render-chunks': '1' });
    assert.equal(header.measureBrightness, undefined);
    const { frame, sha256 } = await largePreviewReply(header);
    const first = frame.slice(0, partBytes);
    result.resolve(first);
    const output = await pending;
    const { requestId, sourceGeneration } = header;
    assert.deepEqual(f.reads, [partBytes, 2 * partBytes].map(offset => ({ requestId, sourceGeneration, offset })));
    assert.equal(output.kind, 'preview');
    assert.equal(await bytesHash(output.buffer), sha256);
    if ('transfer' in ArrayBuffer.prototype) assert.equal(first.byteLength, 0);
    assert.deepEqual(f.cancellations, []);
  });
}
for (const [failure, firstLength, readCount, error] of [
  ['short first chunk', partBytes - 1, 0, /분할 응답 길이/],
  ['oversized first chunk', partBytes + 1, 0, /분할 응답 길이/],
  ['short last chunk', partBytes, 2, /분할 응답 길이/],
  ['corrupt pixels', partBytes, 2, /출력 검증/],
  ['stop during read', partBytes, 1, Superseded],
] as const) {
  test(`native detail cancels once and recovers after ${failure}`, async () => {
    const f = fixture(offset => {
      const next = frame.slice(offset, offset + partBytes);
      if (failure === 'stop during read') f.client.stop();
      if (offset === 2 * partBytes) {
        if (failure === 'short last chunk') return next.slice(1);
        if (failure === 'corrupt pixels') new Uint8Array(next)[0] ^= 1;
      }
      return next;
    });
    const original = await source(), pending = f.client.request(original, '{}', 'preview', 8192);
    await f.wait();
    const { header, result } = f.requests[0];
    const { frame } = await largePreviewReply(header);
    result.resolve(frame.slice(0, firstLength));
    await assert.rejects(pending, error);
    assert.equal(f.reads.length, readCount);
    assert.deepEqual(f.cancellations, [{ requestId: header.requestId, sourceGeneration: header.sourceGeneration }]);
    const retry = f.client.request(original, '{}', 'preview', 8192);
    await f.wait(2);
    const next = f.requests[1];
    assert.ok(next.header.sourceGeneration > header.sourceGeneration);
    next.result.resolve(await reply(next.header));
    assert.deepEqual([...new Uint8Array((await retry).buffer)], [1, 2, 3, 255]);
  });
}
test('cube and brightness have independent validated binary spans and only output reaches the port', async () => {
  const f = fixture(), original = await source(), bytes = new Blob(['lut']);
  const cube = { bytes, sha256: await bytesHash(await bytes.arrayBuffer()), strength: 37 };
  const sample = new Uint8Array([11, 12, 13, 255]).buffer;
  const { port1, port2 } = new MessageChannel();
  try {
    const received = once(port2, 'message');
    const pending = f.client.request(original, '{}', 'preview', 128, undefined, { cube, measureBrightness: true, outputPort: port1 });
    await f.wait();
    const request = f.requests[0].header;
    assert.equal(f.requests[0].options?.headers, undefined);
    assert.deepEqual(request.cube, { byteLength: 3, sha256: cube.sha256, strength: 37 });
    assert.equal(request.source.byteLength, original.file.size);
    assert.equal(request.measureBrightness, true);
    assert.equal(new TextDecoder().decode(responseFrame(f.requests[0].raw).buffer), 'originallut');
    f.requests[0].result.resolve(await reply(request, {}, sample));
    const output = await pending;
    assert.equal(output.buffer.byteLength, 0);
    assert.deepEqual([...output.preLookRgba!], [11, 12, 13, 255]);
    const [message] = await received;
    assert.deepEqual(message, { width: 1, height: 1, buffer: new Uint8Array([1, 2, 3, 255]).buffer });
  } finally { port1.close(); port2.close(); }
});
for (const failure of [undefined, 'length', 'digest'] as const) {
  test(failure ? 'chunked native output releases the response on ' + failure + ' failure'
    : 'chunked native output uses sequential offsets and transfers exact pixels', async () => {
    const pixels = Uint8Array.from({ length: 2048 * 1280 * 4 }, (_, index) => index % 251);
    let frame: ArrayBuffer, key: { requestId: string; sourceGeneration: number };
    const reads: number[] = [], cancellations: unknown[] = [];
    const call: NativeInvoke = async <T>(cmd: string, args?: ArrayBuffer | Record<string, unknown>, options?: Parameters<NativeInvoke>[2]) => {
      if (cmd === 'desktop_native_info') return capability as T;
      if (cmd === 'desktop_native_render') {
        assert.deepEqual(options?.headers, { 'x-photoframe-render-chunks': '1' });
        assert.ok(args instanceof ArrayBuffer);
        const { header } = responseFrame(args);
        key = { requestId: header.requestId, sourceGeneration: header.sourceGeneration };
        frame = await reply(header, { output: { format: 'rgba8', width: 2048, height: 1280,
          byteLength: pixels.byteLength, sha256: await bytesHash(pixels) } }, undefined, pixels.buffer);
        return frame.slice(0, partBytes) as T;
      }
      if (cmd === 'desktop_native_cancel') {
        cancellations.push(args);
        return { status: 'notRunning' } as T;
      }
      assert.equal(cmd, 'desktop_native_read_reply');
      assert.ok(args && !(args instanceof ArrayBuffer) && typeof args.offset === 'number');
      assert.deepEqual(args, { ...key, offset: (reads.length + 1) * partBytes });
      reads.push(args.offset);
      const next = frame.slice(args.offset, args.offset + partBytes);
      if (failure === 'length') return next.slice(1) as T;
      if (failure === 'digest') new Uint8Array(next)[0] ^= 1;
      return next as T;
    };
    const { port1, port2 } = new MessageChannel();
    try {
      const client = new NativeHostClient(call);
      const pending = client.request(await source(), '{}', 'preview', 2048, undefined, { outputPort: port1 });
      if (failure) {
        await assert.rejects(pending, failure === 'length' ? /분할 응답 길이/ : /출력 검증/);
        assert.deepEqual(cancellations, [key!]);
        assert.equal(reads.length, failure === 'length' ? 1 : 2);
      } else {
        const [message] = await once(port2, 'message');
        assert.equal((await pending).buffer.byteLength, 0);
        assert.deepEqual(reads, [partBytes, 2 * partBytes]);
        assert.equal(await bytesHash(message.buffer), await bytesHash(pixels));
        assert.deepEqual(cancellations, []);
      }
    } finally { port1.close(); port2.close(); }
  });
}

for (const format of ['rgb16', 'png16', 'tiff16', 'jpeg'] as const) {
  test('Windows ' + format + ' streams large original-size replies with 64MP metadata', async () => {
    const raw = format === 'rgb16';
    const width = 10_000, height = 100;
    const bytes = new Uint8Array(width * height * 6);
    bytes.set([27, 13, 77], bytes.length - 3);
    let remainder: ArrayBuffer | undefined;
    const client = new NativeHostClient(async <T>(cmd: string, args?: ArrayBuffer | Record<string, unknown>, options?: Parameters<NativeInvoke>[2]) => {
      if (cmd === 'desktop_native_info') return capability as T;
      if (cmd === 'desktop_native_read_reply') {
        assert.ok(remainder && args && !(args instanceof ArrayBuffer));
        assert.equal(args.offset, 4 * 1024 * 1024);
        return remainder as T;
      }
      assert.equal(cmd, 'desktop_native_render');
      assert.ok(args instanceof ArrayBuffer);
      assert.equal(options?.headers?.['x-photoframe-render-chunks'], '1');
      const { header } = responseFrame(args);
      assert.equal(header.operation.maxEdge, 12288);
      assert.equal(header.operation.format, format);
      const frame = await reply(header, {
        source: { width, height: 6400, orientedWidth: width, orientedHeight: 6400,
          orientation: 1, bitDepth: 8, colorOrigin: 'Untagged', colorSpace: 'Srgb' },
        output: { format, width, height, stride: width * 6, byteLength: bytes.byteLength, sha256: await bytesHash(bytes) },
      }, undefined, bytes.buffer);
      remainder = frame.slice(4 * 1024 * 1024);
      return frame.slice(0, 4 * 1024 * 1024) as T;
    });
    const original = await source();
    const out = raw ? await client.request(original, '{}', 'rgb16', 12288)
      : await client.request(original, '{}', 'encoded', undefined, { format, ...(format === 'jpeg' && { quality: 95 }) });
    assert.equal(await bytesHash(out.buffer), await bytesHash(bytes));
  });
}

test('a missing or mismatched cube identity and corrupted brightness sample fail closed', async () => {
  const f = fixture(), original = await source(), bytes = new Blob(['lut']);
  const cube = { bytes, sha256: await bytesHash(await bytes.arrayBuffer()), strength: 0 };
  const sample = new Uint8Array([11, 12, 13, 255]).buffer;
  const cases = [
    { changes: { cube: undefined }, withSample: sample, error: /현재 요청/ },
    { changes: { cube: { byteLength: 3, sha256: cube.sha256, strength: 37 } }, withSample: sample, error: /현재 요청/ },
    { changes: {}, withSample: undefined, error: /밝기 표본이 현재 요청/ },
    { changes: { preLookRgba: { byteLength: 4, sha256: 'a'.repeat(64) } }, withSample: sample, error: /밝기 표본 검증/ },
  ];
  for (const [index, { changes, withSample, error }] of cases.entries()) {
    const pending = f.client.request(original, '{}', 'preview', 128, undefined, { cube, measureBrightness: true });
    const failed = assert.rejects(pending, error);
    await f.wait(index + 1);
    const request = f.requests[index];
    request.result.resolve(await reply(request.header, changes, withSample));
    await failed;
  }
});
test('unsupported look combinations and brightness on an encode fail before native execution', async () => {
  const f = fixture(), original = await source(), bytes = new Blob(['lut']);
  const cube = { bytes, sha256: await bytesHash(await bytes.arrayBuffer()), strength: 37 };
  assert.throws(() => f.client.request(original, '{}', 'preview', undefined, undefined,
    { cube, look: { id: 'silver-noir-v1', strength: 100 } }), /하나의 룩/);
  assert.throws(() => f.client.request(original, '{}', 'encoded', undefined, { format: 'jpeg' }, { measureBrightness: true }), /미리보기/);
  assert.throws(() => f.client.request(original, '{}', 'preview', undefined, undefined,
    { cube: { ...cube, strength: 100.1 } }), /강도/);
  assert.equal(f.requests.length, 0);
});
test('queued and running cancellation discards late success; next detail and output recover', async () => {
  const f = fixture(), original = await source();
  const running = f.client.request(original, '{}', 'preview'), queued = f.client.request(original, '{}', 'preview');
  const rejectedRunning = assert.rejects(running, Superseded), rejectedQueued = assert.rejects(queued, Superseded);
  await f.wait(); f.client.stop(); await tick();
  assert.deepEqual(f.cancellations, [{ requestId: f.requests[0].header.requestId, sourceGeneration: f.requests[0].header.sourceGeneration }]);
  f.requests[0].result.resolve(await reply(f.requests[0].header)); await Promise.all([rejectedRunning, rejectedQueued]);
  assert.equal(f.requests.length, 1);
  const recovered = f.client.request(original, '{}', 'preview', 8192); await f.wait(2);
  assert.equal(f.requests[1].header.operation.kind, 'detail'); assert.ok(f.requests[1].header.sourceGeneration > f.requests[0].header.sourceGeneration);
  f.requests[1].result.resolve(await reply(f.requests[1].header)); await recovered;
  const encoded = f.client.request(original, '{}', 'encoded', undefined, { format: 'png16', maxEdge: 1000 });
  const failed = assert.rejects(encoded, /planned encode rejection/); await f.wait(3);
  assert.deepEqual(f.requests[2].header.operation, { kind: 'encode', format: 'png16', maxEdge: 1000 });
  f.requests[2].result.reject(new Error('planned encode rejection')); await failed;
});
test('failed cancel/reap acknowledgement is reported instead of a successful cancellation', async () => {
  const f = fixture(), failure = { code: 'cleanup', message: 'reap failed', fatal: true }, cancel = deferred<unknown>();
  f.onCancel(() => cancel.promise);
  const pending = f.client.request(await source(), '{}', 'preview'), rejected = assert.rejects(pending, {
    code: 'cleanup', fatal: true, message: /reap failed/,
  });
  await f.wait(); f.client.stop();
  f.requests[0].result.reject({ code: 'cancelled', message: 'cancelled render', fatal: false });
  await tick(); cancel.reject(failure); await rejected;
});

test('a structured host fatal cancel acknowledgement keeps its ThreadPanicked code and message', async () => {
  const f = fixture(), failure = { code: 'host', message: 'native 실행·회수 실패: ThreadPanicked', fatal: true };
  f.onCancel(async () => { throw failure; });
  const pending = f.client.request(await source(), '{}', 'preview');
  const rejected = assert.rejects(pending, error => {
    assert.ok(error instanceof Error);
    assert.deepEqual({ code: (error as any).code, message: error.message, fatal: (error as any).fatal }, failure);
    assert.equal(error.cause, failure); return true;
  });
  await f.wait(); f.client.stop();
  f.requests[0].result.reject({ code: 'cancelled', message: 'cancelled render', fatal: false });
  await rejected;
});

for (const reason of ['transport rejected', new Error('transport exception'),
  { code: 'unknown', message: 'unrecognized code', fatal: true },
  { code: 'host', message: 'wrong fatal type', fatal: 'true' },
  { code: 'host', message: 42, fatal: true }, { code: 'host', fatal: true }]) {
  test(`untrusted cancel failure remains cleanup/fatal: ${JSON.stringify(reason)}`, async () => {
    const f = fixture(); f.onCancel(async () => { throw reason; });
    const pending = f.client.request(await source(), '{}', 'preview');
    const rejected = assert.rejects(pending, { code: 'cleanup', fatal: true });
    await f.wait(); f.client.stop();
    f.requests[0].result.reject({ code: 'cancelled', message: 'cancelled render', fatal: false });
    await rejected;
  });
}

test('ThreadPanicked from cancel reaches the output queue as host/fatal without a commit', async () => {
  const f = fixture(), original = await source(), abort = new AbortController();
  const failure = { code: 'host', message: 'native 실행·회수 실패: ThreadPanicked', fatal: true };
  f.onCancel(async () => { throw failure; });
  const photos = ['first', 'next'].map(id => ({ id, name: id, src: id, width: 1, height: 1, edit: {} } as Photo));
  let commits = 0, observed: unknown;
  const pending = executeExportQueue(createExportJobs(photos, { format: 'frame-png', maxEdge: 1280, quality: 90 }),
    abort.signal, async (_job, saving) => {
      try { await f.client.request(original, '{}', 'preview'); } catch (error) { observed = error; throw error; }
      saving(); commits++; return { name: 'should-not-save.png', width: 1, height: 1, bytes: 4 };
    }, () => {});
  await f.wait(); abort.abort(); f.client.stop();
  f.requests[0].result.reject({ code: 'cancelled', message: 'cancelled render', fatal: false });
  const jobs = await pending;
  assert.deepEqual(jobs.map(job => job.status), ['failed', 'held']);
  assert.equal(jobs[0].error, failure.message); assert.equal((observed as any).code, 'host');
  assert.equal((observed as any).fatal, true); assert.equal(commits, 0); assert.equal(f.requests.length, 1);
});
for (const [code, fatal] of [['timeout', false], ['decode', false], ['protocol', false], ['cleanup', true],
  ['host', true], ['unexpected', false], ['cancelled', true]] as const) {
  test(`cancel acknowledgement does not hide a ${code}/${fatal} render error`, async () => {
    const f = fixture(), failure = { code, message: `planned ${code} error`, fatal };
    f.onCancel(async () => ({ status: 'notRunning' }));
    const pending = f.client.request(await source(), '{}', 'preview');
    const rejected = assert.rejects(pending, error => {
      assert.ok(error instanceof Error); assert.deepEqual({ code: (error as any).code, fatal: (error as any).fatal, message: error.message }, failure);
      return true;
    });
    await f.wait(); f.client.stop(); await tick(); f.requests[0].result.reject(failure); await rejected;
  });
}
test('legacy text resembling cancellation and malformed late render both remain failures', async () => {
  const f = fixture(), original = await source();
  const legacy = f.client.request(original, '{}', 'preview');
  const legacyFailed = assert.rejects(legacy, { message: 'native 요청이 취소됐습니다.' });
  await f.wait(); f.client.stop(); f.requests[0].result.reject('native 요청이 취소됐습니다.'); await legacyFailed;
  const malformed = f.client.request(original, '{}', 'preview');
  const malformedFailed = assert.rejects(malformed, /frame이 올바르지 않습니다/);
  await f.wait(2); f.client.stop(); f.requests[1].result.resolve(new ArrayBuffer(8)); await malformedFailed;
});
test('malformed cancellation acknowledgement is a fatal cleanup failure', async () => {
  const f = fixture(); f.onCancel(async () => ({ status: 'unknown' }));
  const pending = f.client.request(await source(), '{}', 'preview');
  const rejected = assert.rejects(pending, { code: 'cleanup', fatal: true });
  await f.wait(); f.client.stop(); f.requests[0].result.resolve(await reply(f.requests[0].header)); await rejected;
});
test('explicit host cancellation without a local stop is Superseded', async () => {
  const f = fixture(), pending = f.client.request(await source(), '{}', 'preview');
  const rejected = assert.rejects(pending, Superseded);
  await f.wait(); f.requests[0].result.reject({ code: 'cancelled', message: 'render stopped', fatal: false }); await rejected;
});
test('repeated cancellation waits for a late acknowledgement and releases the next retry', async () => {
  const f = fixture(), original = await source();
  for (const status of ['settled', 'notRunning', 'settled']) {
    const cancel = deferred<unknown>(); f.onCancel(() => cancel.promise);
    const pending = f.client.request(original, '{}', 'preview'), count = f.requests.length + 1;
    const rejected = assert.rejects(pending, Superseded);
    await f.wait(count); f.client.stop(); f.client.stop();
    const request = f.requests.at(-1)!;
    request.result.resolve(await reply(request.header));
    const retry = f.client.request(original, '{}', 'preview');
    await tick(); assert.equal(f.requests.length, count); assert.equal(f.cancellations.length, (count + 1) / 2);
    cancel.resolve({ status }); await rejected; await f.wait(count + 1);
    const next = f.requests.at(-1)!;
    assert.ok(next.header.sourceGeneration > request.header.sourceGeneration);
    next.result.resolve(await reply(next.header)); await retry;
  }
});
for (const mismatch of ['requestId', 'sourceGeneration', 'sourceSha256', 'recipeSha256', 'rendererFingerprint']) {
  test(`native client rejects mismatched ${mismatch} and accepts the next request`, async () => {
    const f = fixture(), original = await source(), pending = f.client.request(original, '{}', 'preview');
    const rejected = assert.rejects(pending, /현재 요청/); await f.wait(); f.requests[0].result.resolve(await reply(f.requests[0].header, { [mismatch]: 'wrong' })); await rejected;
    const next = f.client.request(original, '{}', 'preview'); await f.wait(2); f.requests[1].result.resolve(await reply(f.requests[1].header)); await next;
  });
}
test('malformed response lengths and output digests fail closed', async () => {
  assert.throws(() => responseFrame(new ArrayBuffer(8)), /frame/);
  const malformed = new Uint8Array(9); new DataView(malformed.buffer).setUint32(0, 262145, true);
  assert.throws(() => responseFrame(malformed.buffer), /길이/);
  const f = fixture(), pending = f.client.request(await source(), '{}', 'preview'), rejected = assert.rejects(pending, /출력 검증/); await f.wait();
  const frame = await reply(f.requests[0].header); new Uint8Array(frame)[frame.byteLength - 1] ^= 1; f.requests[0].result.resolve(frame); await rejected;
});
test('different product identity and the legacy 4MP operation are rejected before render', async () => {
  await assert.rejects(nativeCapability((async () => ({ ...capability, wasmSha256: '0'.repeat(64) })) as NativeInvoke), /호환 기준/);
  const f = fixture(), original = await source(); assert.throws(() => f.client.request(original, '{}', 'png16'), /4MP/); assert.equal(f.requests.length, 0);
});
