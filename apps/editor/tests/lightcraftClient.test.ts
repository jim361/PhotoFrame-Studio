import assert from 'node:assert/strict';
import test from 'node:test';
import { CompactPreviewUnavailable, LightcraftClient } from '../src/lightcraftClient.ts';
import type { NativeSource } from '../src/lightcraftClient.ts';
import { Superseded } from '../src/latestTask.ts';

class WorkerDouble {
  static instances: WorkerDouble[] = [];
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  messages: { key: string; buffer?: ArrayBuffer; id: number; kind: string; settings: string; maxEdge?: number }[] = [];
  terminated = false;
  constructor() { WorkerDouble.instances.push(this); }
  postMessage(data: typeof this.messages[number]) { this.messages.push(data); }
  terminate() { this.terminated = true; }
  reply(hash = 'unchanged', overrides: Record<string, unknown> = {}) {
    const job = this.messages.at(-1)!;
    this.onmessage?.({ data: { ...job, sourceHash: hash, buffer: new ArrayBuffer(8),
      width: 960, height: 1280, sourceWidth: 4000, sourceHeight: 3000,
      orientedWidth: 3000, orientedHeight: 4000, orientation: 6, ...overrides } });
  }
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const source = (key: string): NativeSource => ({ key, hash: 'unchanged', file: new File(['original'], 'photo.png') });

test('client transfers source once, preserves export settings, and replaces the worker for a different original', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: WorkerDouble, configurable: true });
  const client = new LightcraftClient();
  try {
    const first = source('a'), pending = client.request(first, 'settings-a', 'preview');
    await tick(); const worker = WorkerDouble.instances.at(-1)!;
    assert.ok(worker.messages[0].buffer instanceof ArrayBuffer); worker.reply(); await pending;
    const next = client.request(first, 'settings-b', 'png16');
    await tick(); assert.equal(worker.messages[1].buffer, undefined);
    assert.equal((worker.messages[1] as { settings?: string }).settings, 'settings-b'); worker.reply(); await next;
    const different = client.request(source('b'), 'settings-c', 'preview');
    await tick(); assert.equal(worker.terminated, true);
    const replacement = WorkerDouble.instances.at(-1)!; assert.notEqual(worker, replacement);
    assert.ok(replacement.messages[0].buffer instanceof ArrayBuffer); replacement.reply(); await different;
    assert.equal(await first.file.text(), 'original');
  } finally {
    client.stop(); if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor); else Reflect.deleteProperty(globalThis, 'Worker');
  }
});

function clientDouble(t: { after: (callback: () => void) => void }) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: WorkerDouble, configurable: true });
  const client = new LightcraftClient();
  t.after(() => {
    client.stop();
    if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor); else Reflect.deleteProperty(globalThis, 'Worker');
  });
  return client;
}

test('an export can require the same idle compact source without re-sending it', async t => {
  const client = clientDouble(t), original = source('large-jpeg');
  const preview = client.request(original, '{}', 'preview', 1280);
  await tick();
  const worker = WorkerDouble.instances.at(-1)!;
  await assert.rejects(client.request(original, '{}', 'preview', 4096, undefined, { requireCompact: true }), CompactPreviewUnavailable);
  worker.reply('unchanged', { compactInput: true });
  await preview;
  assert.equal(client.hasIdleCompact(original.key), true);
  await assert.rejects(client.request(source('other'), '{}', 'preview', 4096, undefined, { requireCompact: true }), CompactPreviewUnavailable);
  const reuse = client.request(original, '{}', 'preview', 4096, undefined, { requireCompact: true });
  const rejected = assert.rejects(reuse, CompactPreviewUnavailable);
  assert.equal(worker.messages.at(-1)?.buffer, undefined);
  assert.equal((worker.messages.at(-1) as { requireCompact?: boolean }).requireCompact, true);
  worker.reply('unchanged', { compactMiss: true });
  await rejected;
  client.stop();
  assert.equal(client.hasIdleCompact(original.key), false);
});

test('preview defaults to 1280 and passes integer edge boundaries without changing source metadata', async t => {
  const client = clientDouble(t), original = source('edges');
  for (const maxEdge of [undefined, 1, 1280, 4096, 6000, 8192]) {
    const pending = client.request(original, 'unchanged-settings', 'preview', maxEdge);
    await tick(); const worker = WorkerDouble.instances.at(-1)!, job = worker.messages.at(-1)!;
    assert.equal(job.maxEdge, maxEdge ?? 1280);
    assert.equal(job.settings, 'unchanged-settings');
    worker.reply(); const output = await pending;
    assert.equal(output.orientedWidth, 3000); assert.equal(output.orientedHeight, 4000);
    assert.equal(output.sourceWidth, 4000); assert.equal(output.sourceHeight, 3000);
    assert.equal(output.orientation, 6);
    assert.equal(output.width, 960); assert.equal(output.height, 1280);
  }
  const deep = client.request(original, 'deep-settings', 'png16');
  await tick(); const worker = WorkerDouble.instances.at(-1)!;
  assert.equal(Object.hasOwn(worker.messages.at(-1)!, 'maxEdge'), false);
  worker.reply(); await deep;
  for (const kind of ['png16-original', 'jpeg-original', 'tiff16-original'] as const) {
    const originalDeep = client.request(original, 'full-deep-settings', kind);
    await tick(); assert.equal(worker.messages.at(-1)!.kind, kind);
    assert.equal(Object.hasOwn(worker.messages.at(-1)!, 'maxEdge'), false);
    worker.reply(); await originalDeep;
  }
});

test('a new worker reuses the verified digest of the same immutable Blob', async t => {
  const client = clientDouble(t), file = new Blob(['same bytes']), digest = '1'.repeat(64);
  const first = client.request({ key: 'import', file }, '{}', 'preview');
  await tick(); const importWorker = WorkerDouble.instances.at(-1)!;
  importWorker.reply(digest);
  await first;
  client.stop();
  const second = client.request({ key: 'reopened', file }, '{}', 'preview');
  await tick(); const renderWorker = WorkerDouble.instances.at(-1)!;
  assert.equal((renderWorker.messages[0] as { verifiedHash?: string }).verifiedHash, digest);
  renderWorker.reply(digest);
  await second;
});

test('invalid maxEdge is rejected before reading a source or replacing a live worker', async t => {
  const client = clientDouble(t), ready = client.request(source('ready'), '{}', 'preview');
  await tick(); const worker = WorkerDouble.instances.at(-1)!; worker.reply(); await ready;
  let reads = 0;
  const invalid = { key: 'other', hash: 'unchanged', file: { arrayBuffer() { reads++; throw new Error('must not read'); } } as File };
  for (const edge of [0, -1, .5, 1280.5, 8193, Infinity, -Infinity, NaN, null, '1280', {}]) {
    await assert.rejects(client.request(invalid, '{}', 'preview', edge as number), /1~8192/);
  }
  await assert.rejects(client.request(invalid, '{}', 'png16', 1280), /8비트 출력에만/);
  await assert.rejects(client.request(invalid, '{}', 'future' as 'preview'), /출력 형식/);
  assert.equal(reads, 0); assert.equal(worker.terminated, false); assert.equal(worker.messages.length, 1);
});

test('late events from a stopped worker cannot stop or fulfill its replacement', async t => {
  const client = clientDouble(t), first = client.request(source('old'), '{}', 'preview');
  await tick(); const old = WorkerDouble.instances.at(-1)!; old.reply(); await first;
  let settled = false;
  const pending = client.request(source('new'), '{}', 'preview').then(output => { settled = true; return output; });
  await tick(); const current = WorkerDouble.instances.at(-1)!;
  assert.notEqual(current, old); assert.equal(old.terminated, true);
  old.onerror?.(); old.onmessageerror?.();
  old.onmessage?.({ data: { ...current.messages[0], sourceHash: 'unchanged' } });
  await tick(); assert.equal(current.terminated, false); assert.equal(settled, false);
  current.reply(); await pending;
});

test('parallel same-source requests before the first response retain the existing cancellation boundary', async t => {
  const client = clientDouble(t), original = source('same');
  const first = client.request(original, '{}', 'preview'), rejected = assert.rejects(first, /작업을 닫았습니다/);
  await tick(); const old = WorkerDouble.instances.at(-1)!;
  const second = client.request(original, '{}', 'preview', 2048);
  await rejected; await tick(); const replacement = WorkerDouble.instances.at(-1)!;
  assert.notEqual(old, replacement); assert.equal(old.terminated, true);
  assert.ok(old.messages[0].buffer instanceof ArrayBuffer);
  assert.ok(replacement.messages[0].buffer instanceof ArrayBuffer);
  replacement.reply(); await second;
});

test('wrong output kind and message decoding failures remain errors with a fresh-worker retry', async t => {
  const client = clientDouble(t), pending = client.request(source('a'), '{}', 'preview');
  const rejected = assert.rejects(pending, /검증에 실패/);
  await tick(); const wrong = WorkerDouble.instances.at(-1)!; wrong.reply('unchanged', { kind: 'png16' }); await rejected;
  assert.equal(wrong.terminated, true);
  const next = client.request(source('a'), '{}', 'preview'), nextRejected = assert.rejects(next, /결과를 읽지/);
  await tick(); const badMessage = WorkerDouble.instances.at(-1)!; badMessage.onmessageerror?.(); await nextRejected;
  assert.equal(badMessage.terminated, true);
});

test('a mismatched old response cannot terminate a replacement started before its promise resumes', async t => {
  const client = clientDouble(t), old = client.request(source('old'), '{}', 'preview');
  const rejected = assert.rejects(old, /검증에 실패/);
  await tick(); const oldWorker = WorkerDouble.instances.at(-1)!;
  oldWorker.reply('changed');
  const next = client.request(source('next'), '{}', 'preview');
  await rejected; await tick(); const replacement = WorkerDouble.instances.at(-1)!;
  assert.notEqual(replacement, oldWorker); assert.equal(replacement.terminated, false);
  replacement.reply(); await next;
});

test('timeout and explicit close reject pending output without accepting late success', async t => {
  const client = clientDouble(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());
  const pending = client.request(source('timeout'), '{}', 'preview'), rejected = assert.rejects(pending, /60초/);
  await tick(); const timedOut = WorkerDouble.instances.at(-1)!;
  t.mock.timers.tick(60_000); await rejected; assert.equal(timedOut.terminated, true);
  const retry = client.request(source('retry'), '{}', 'preview');
  await tick(); const replacement = WorkerDouble.instances.at(-1)!;
  timedOut.onerror?.(); assert.equal(replacement.terminated, false);
  replacement.reply(); await retry;
  const closing = client.request(source('retry'), '{}', 'preview'), closed = assert.rejects(closing, /작업을 닫았습니다/);
  await tick(); client.stop(); replacement.reply(); await closed;
});

test('closing during an asynchronous source read never posts to a dead worker', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: WorkerDouble, configurable: true });
  const client = new LightcraftClient();
  try {
    let finish!: (bytes: ArrayBuffer) => void;
    const file = { arrayBuffer: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) } as File;
    const pending = client.request({ key: 'slow', hash: 'unchanged', file }, '{}', 'preview');
    const stopped = new Superseded();
    const rejected = assert.rejects(pending, error => error === stopped);
    const worker = WorkerDouble.instances.at(-1)!; client.stop(stopped); finish(new ArrayBuffer(8));
    await rejected; assert.equal(worker.terminated, true); assert.equal(worker.messages.length, 0);
  } finally {
    client.stop(); if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor); else Reflect.deleteProperty(globalThis, 'Worker');
  }
});

test('worker failures and incorrect source hashes cannot become successful previews', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: WorkerDouble, configurable: true });
  const client = new LightcraftClient();
  try {
    const pending = client.request(source('a'), '{}', 'preview');
    const rejected = assert.rejects(pending, /Worker가 중단/);
    await tick(); WorkerDouble.instances.at(-1)!.onerror?.(); await rejected;
    const recovered = client.request(source('b'), '{}', 'preview');
    const hashRejected = assert.rejects(recovered, /검증에 실패/);
    await tick(); WorkerDouble.instances.at(-1)!.reply('changed'); await hashRejected;
    assert.equal(WorkerDouble.instances.at(-1)!.terminated, true);
    const valid = client.request(source('b'), '{}', 'preview');
    await tick(); assert.ok(WorkerDouble.instances.at(-1)!.messages[0].buffer instanceof ArrayBuffer);
    WorkerDouble.instances.at(-1)!.reply(); await valid;
  } finally {
    client.stop(); if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor); else Reflect.deleteProperty(globalThis, 'Worker');
  }
});

test('a failed render releases the loaded WASM worker and rejects queued work before a fresh retry', async t => {
  const client = clientDouble(t), original = source('large');
  const ready = client.request(original, '{}', 'preview');
  await tick(); const worker = WorkerDouble.instances.at(-1)!; worker.reply(); await ready;
  const failed = client.request(original, '{}', 'png16-original');
  const failedCheck = assert.rejects(failed, /render allocation failed/);
  const queued = client.request(original, '{}', 'preview');
  const queuedCheck = assert.rejects(queued, /render allocation failed/);
  void queuedCheck.catch(() => {}); // Teardown still observes the rejection if an earlier assertion fails.
  await tick();
  worker.onmessage?.({ data: { id: worker.messages[1].id, error: 'render allocation failed' } });
  await failedCheck;
  assert.equal(worker.terminated, true, 'an error must not retain the large WASM allocation');
  await queuedCheck;
  const retry = client.request(original, '{}', 'preview');
  await tick(); const replacement = WorkerDouble.instances.at(-1)!;
  assert.notEqual(replacement, worker); assert.ok(replacement.messages[0].buffer instanceof ArrayBuffer);
  replacement.reply(); await retry;
});

test('failed source reads and postMessage failures dispose their own worker', async t => {
  const client = clientDouble(t);
  const unreadable = { key: 'unreadable', hash: 'unchanged', file: {
    arrayBuffer: async () => { throw new Error('source read failed'); },
  } as File };
  await assert.rejects(client.request(unreadable, '{}', 'preview'), /source read failed/);
  assert.equal(WorkerDouble.instances.at(-1)!.terminated, true);
  const pending = client.request(source('transfer'), '{}', 'preview');
  const worker = WorkerDouble.instances.at(-1)!;
  worker.postMessage = () => { throw new Error('transfer failed'); };
  await assert.rejects(pending, /transfer failed/);
  assert.equal(worker.terminated, true);
});

test('a rejected old source read cannot close its replacement worker', async t => {
  const client = clientDouble(t);
  let rejectRead!: (error: Error) => void;
  const first = client.request({ key: 'old', hash: 'unchanged', file: {
    arrayBuffer: () => new Promise<ArrayBuffer>((_resolve, reject) => { rejectRead = reject; }),
  } as File }, '{}', 'preview');
  const checked = assert.rejects(first, /old read failed/);
  const next = client.request(source('next'), '{}', 'preview');
  const replacement = WorkerDouble.instances.at(-1)!;
  rejectRead(new Error('old read failed')); await checked; await tick();
  assert.equal(replacement.terminated, false);
  replacement.reply(); await next;
});

test('encoded requests snapshot validated options before source IO and remain cancellable', async t => {
  const client = clientDouble(t), options = { format: 'jpeg' as const, maxEdge: 4096, quality: 50 };
  const pending = client.request(source('encoded'), 'edit-settings', 'encoded', undefined, options);
  options.quality = 100;
  await tick(); const worker = WorkerDouble.instances.at(-1)!;
  const job = worker.messages.at(-1)! as typeof worker.messages[number] & { encoding: unknown };
  assert.equal(job.kind, 'encoded'); assert.equal(job.maxEdge, undefined);
  assert.deepEqual(job.encoding, { format: 'jpeg', maxEdge: 4096, quality: 50 });
  worker.reply(); assert.equal((await pending).kind, 'encoded');
  const next = client.request(source('encoded'), '{}', 'encoded', undefined, { format: 'png16' });
  const rejected = assert.rejects(next, /작업을 닫았습니다/);
  await tick(); client.stop(); worker.reply(); await rejected;
});

test('encoding misuse is rejected before reading or replacing a live worker', async t => {
  const client = clientDouble(t), ready = client.request(source('ready-options'), '{}', 'preview');
  await tick(); const worker = WorkerDouble.instances.at(-1)!; worker.reply(); await ready;
  let reads = 0;
  const invalid = { key: 'other', hash: 'unchanged', file: { arrayBuffer() { reads++; throw new Error('must not read'); } } as File };
  for (const kind of ['preview', 'png16', 'png16-original', 'jpeg-original', 'tiff16-original'] as const) {
    await assert.rejects(client.request(invalid, '{}', kind, undefined, { format: 'jpeg' }), /encoded 출력에만/);
  }
  await assert.rejects(client.request(invalid, '{}', 'encoded', 4096, { format: 'jpeg' }), /encoding 옵션/);
  await assert.rejects(client.request(invalid, '{}', 'encoded'), /옵션/);
  await assert.rejects(client.request(invalid, '{}', 'encoded', undefined, { format: 'png16', quality: 95 }), /JPEG/);
  assert.equal(reads, 0); assert.equal(worker.terminated, false); assert.equal(worker.messages.length, 1);
});
