import { workspaceLimits } from '../src/workspaceDocument.ts';
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { beginOutputBatch, saveBatchOutput, endOutputBatch, openOutputFolder, BatchSaveError } from '../src/desktopIO.ts';

const batch = { id: 'batch-1', name: '선택 폴더' };
const ticket = { id: 'item-1', name: '사진.png' };
type Call = { command: string; args: any; options?: any };
function stub(t: TestContext, name: string, value: unknown) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); });
}
function native(t: TestContext, run: (call: Call) => unknown) {
  stub(t, 'isTauri', true);
  stub(t, 'window', { __TAURI_INTERNALS__: { invoke: (command: string, args: unknown, options?: unknown) => run({ command, args, options }) } });
}
function failure(fatal: boolean, message?: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof BatchSaveError); assert.equal(error.fatal, fatal);
    if (message) assert.match(error.message, message);
    return true;
  };
}
const aborted = (error: unknown) => { assert.ok(error instanceof DOMException); assert.equal(error.name, 'AbortError'); return true; };

test('browser batch operations reject without invoking native code', async t => {
  stub(t, 'isTauri', false);
  stub(t, 'window', { __TAURI_INTERNALS__: { invoke: assert.fail } });
  await assert.rejects(beginOutputBatch(1), failure(true));
  await assert.rejects(saveBatchOutput(batch, new Blob(['x']), 'x.png', 'png', new AbortController().signal), failure(true));
  await assert.rejects(endOutputBatch(batch), failure(true));
});

test('folder selection validates count and returns only opaque id and display name', async t => {
  const calls: Call[] = [];
  native(t, call => { calls.push(call); return call.args.count === 1 ? batch : null; });
  for (const count of [0, workspaceLimits.photos + 1, -1, 1.2, NaN, Infinity]) await assert.rejects(beginOutputBatch(count), failure(true));
  assert.deepEqual(await beginOutputBatch(1), batch);
  assert.equal(await beginOutputBatch(workspaceLimits.photos), null);
  assert.deepEqual(calls, [{ command: 'desktop_begin_batch', args: { count: 1 }, options: undefined }, { command: 'desktop_begin_batch', args: { count: workspaceLimits.photos }, options: undefined }]);
});

test('batch chunks are bounded, sequential, and commit uses batch identity', async t => {
  const bytes = new Uint8Array(8 * 1024 * 1024 + 19);
  bytes[0] = 7; bytes[4 * 1024 * 1024] = 37; bytes[bytes.length - 1] = 99;
  const chunks: Uint8Array[] = [], calls: string[] = []; let writing = false;
  native(t, async ({ command, args, options }) => {
    calls.push(command);
    if (command === 'desktop_begin_batch_item') {
      assert.deepEqual(args, { batchId: batch.id, filename: ticket.name, kind: 'png', size: bytes.length }); return ticket;
    }
    if (command === 'desktop_write_chunk') {
      assert.equal(writing, false); writing = true;
      assert.ok(args instanceof ArrayBuffer); assert.ok(args.byteLength <= 4 * 1024 * 1024);
      assert.deepEqual(options.headers, { 'x-save-id': ticket.id, 'x-save-offset': String(chunks.reduce((n, x) => n + x.length, 0)) });
      chunks.push(new Uint8Array(args)); await new Promise(resolve => setImmediate(resolve)); writing = false; return;
    }
    assert.equal(command, 'desktop_batch_commit_save'); assert.equal(writing, false);
    assert.deepEqual(args, { batchId: batch.id, id: ticket.id }); return { name: ticket.name };
  });
  assert.deepEqual(await saveBatchOutput(batch, new Blob([bytes]), ticket.name, 'png', new AbortController().signal), { name: ticket.name });
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(bytes));
  assert.deepEqual(calls, ['desktop_begin_batch_item', 'desktop_write_chunk', 'desktop_write_chunk', 'desktop_write_chunk', 'desktop_batch_commit_save']);
});

for (const stage of ['before', 'begin', 'read', 'write']) {
  test(`abort at ${stage} prevents commit and cleans acquired transfer`, async t => {
    const controller = new AbortController(), calls: string[] = [];
    if (stage === 'before') controller.abort();
    native(t, ({ command, args }) => {
      calls.push(command);
      if (command === 'desktop_begin_batch_item') { if (stage === 'begin') controller.abort(); return ticket; }
      if (command === 'desktop_write_chunk' && stage === 'write') controller.abort();
      if (command === 'desktop_abort_save') assert.deepEqual(args, { id: ticket.id });
    });
    const blob = stage === 'read' ? { size: 1, slice: () => ({ arrayBuffer: async () => { controller.abort(); return new ArrayBuffer(1); } }) } as unknown as Blob : new Blob(['x']);
    await assert.rejects(saveBatchOutput(batch, blob, ticket.name, 'png', controller.signal), aborted);
    assert.equal(calls.includes('desktop_batch_commit_save'), false);
    assert.equal(calls.includes('desktop_abort_save'), stage !== 'before');
    if (stage === 'read') assert.equal(calls.includes('desktop_write_chunk'), false);
    if (stage === 'before') assert.deepEqual(calls, []);
  });
}

test('successful commit wins cancellation after commit was sent', async t => {
  const controller = new AbortController(), calls: string[] = [];
  native(t, async ({ command }) => {
    calls.push(command);
    if (command === 'desktop_begin_batch_item') return ticket;
    if (command === 'desktop_batch_commit_save') {
      controller.abort(); await new Promise(resolve => setImmediate(resolve)); return { name: ticket.name };
    }
  });
  assert.deepEqual(await saveBatchOutput(batch, new Blob(['x']), ticket.name, 'png', controller.signal), { name: ticket.name });
  assert.equal(calls.includes('desktop_abort_save'), false);
});

for (const stage of ['desktop_begin_batch_item', 'desktop_batch_commit_save']) {
  for (const fatal of [false, true]) {
    test(`${stage} preserves structured fatal=${fatal} errors even during cancellation`, async t => {
      const controller = new AbortController(), calls: string[] = [];
      native(t, ({ command }) => {
        calls.push(command);
        if (command === stage) { controller.abort(); throw { message: '호스트 오류', fatal }; }
        if (command === 'desktop_begin_batch_item') return ticket;
      });
      await assert.rejects(saveBatchOutput(batch, new Blob(['x']), ticket.name, 'png', controller.signal), failure(fatal, /호스트 오류/));
      assert.equal(calls.includes('desktop_abort_save'), stage === 'desktop_batch_commit_save');
    });
  }
}

test('write and local read failures are fatal; cleanup failure overrides cancellation', async t => {
  let stage = '', controller = new AbortController(), abortedTransfer = false;
  native(t, ({ command }) => {
      if (command === 'desktop_begin_batch_item') return ticket;
      if (command === 'desktop_write_chunk') { if (stage === 'cleanup') controller.abort(); else throw '쓰기 실패'; }
      if (command === 'desktop_abort_save') { abortedTransfer = true; if (stage === 'cleanup') throw '삭제 실패'; }
  });
  for (stage of ['write', 'read', 'cleanup']) {
    controller = new AbortController(); abortedTransfer = false;
    const blob = stage === 'read' ? { size: 1, slice() { throw new Error('읽기 실패'); } } as unknown as Blob : new Blob(['x']);
    await assert.rejects(saveBatchOutput(batch, blob, ticket.name, 'png', controller.signal), failure(true, stage === 'cleanup' ? /정리하지 못했습니다.*삭제 실패/ : /실패/));
    assert.equal(abortedTransfer, true);
  }
});

test('end errors remain fatal and caller can retry once commit completes', async t => {
  let attempts = 0;
  native(t, ({ command, args }) => {
    assert.equal(command, 'desktop_end_batch'); assert.deepEqual(args, { id: batch.id });
    if (++attempts === 1) throw { message: '기록 중', fatal: true };
    return true;
  });
  await assert.rejects(endOutputBatch(batch), failure(true, /기록 중/));
  assert.equal(await endOutputBatch(batch), true); assert.equal(attempts, 2);
});

test('opening the output folder sends only the finished batch id', async t => {
  native(t, ({ command, args }) => {
    assert.equal(command, 'desktop_open_output_folder');
    assert.deepEqual(args, { id: batch.id });
  });
  await openOutputFolder(batch);
});

test('batch image size limits reject before IPC', async t => {
  native(t, () => assert.fail('invalid image must not reach IPC'));
  for (const kind of ['png', 'jpeg', 'tiff'] as const) {
    for (const size of [0, (kind === 'jpeg' ? 512 : 768) * 1024 * 1024 + 1]) {
      await assert.rejects(saveBatchOutput(batch, { size } as Blob, ticket.name, kind, new AbortController().signal), failure(false));
    }
  }
});
