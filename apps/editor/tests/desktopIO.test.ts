import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { beginOutputBatch, saveOutput, isDesktop, listenForDesktopClose, drainNativeProcessing, resumeNativeProcessing } from '../src/desktopIO.ts';
import type { SaveKind } from '../src/desktopIO.ts';

function globalStub(t: TestContext, name: string, value: unknown) {
  const old = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); });
}
type Call = { command: string; args: any; options?: any };
function native(t: TestContext, run: (call: Call) => unknown) {
  globalStub(t, 'isTauri', true);
  globalStub(t, 'window', { __TAURI_INTERNALS__: { invoke: (command: string, args: unknown, options?: unknown) => run({ command, args, options }) } });
}
const noDownload = () => { assert.fail('native saves must never start a browser download'); };

test('native close preparation invokes drain/resume and preserves structured cleanup messages', async t => {
  const calls: string[] = []; let fail = true;
  native(t, ({ command }) => {
    calls.push(command);
    if (command === 'desktop_native_drain' && fail) throw { code: 'cleanup', message: '회수 실패 원인', fatal: true };
  });
  await assert.rejects(drainNativeProcessing(), /회수 실패 원인/);
  await resumeNativeProcessing(); fail = false; await drainNativeProcessing();
  assert.deepEqual(calls, ['desktop_native_drain', 'desktop_native_resume', 'desktop_native_drain']);
});

test('browser fallback keeps the same Blob and filename without native access', async t => {
  globalStub(t, 'isTauri', false);
  assert.equal(isDesktop(), false);
  const blob = new Blob(['recipe']); let called = 0;
  assert.deepEqual(await saveOutput(blob, 'recipe.json', 'recipe', (actual, name) => {
    called++; assert.equal(actual, blob); assert.equal(name, 'recipe.json');
  }), { name: 'recipe.json' });
  assert.equal(called, 1);
});

test('native save sends sequential raw ArrayBuffers with exact offsets before commit', async t => {
  const calls: string[] = [], chunks: Uint8Array[] = [];
  let writing = false;
  const source = new Uint8Array(8 * 1024 * 1024 + 17);
  source[0] = 14; source[4 * 1024 * 1024] = 42; source[source.length - 1] = 91;
  native(t, async ({ command, args, options }) => {
    calls.push(command);
    if (command === 'desktop_begin_save') {
      assert.deepEqual(args, { filename: 'output.png', kind: 'png', size: source.length });
      return { id: 'save-1', name: 'chosen.png' };
    }
    if (command === 'desktop_write_chunk') {
      assert.equal(writing, false); writing = true;
      assert.ok(args instanceof ArrayBuffer);
      assert.ok(args.byteLength <= 4 * 1024 * 1024);
      assert.deepEqual(options, { headers: { 'x-save-id': 'save-1', 'x-save-offset': String(chunks.reduce((sum, c) => sum + c.length, 0)) } });
      chunks.push(new Uint8Array(args));
      await new Promise(resolve => setImmediate(resolve));
      writing = false; return;
    }
    assert.equal(command, 'desktop_commit_save'); assert.equal(writing, false);
    assert.deepEqual(args, { id: 'save-1' }); return { name: 'chosen.png' };
  });
  assert.deepEqual(await saveOutput(new Blob([source]), 'output.png', 'png', noDownload), { name: 'chosen.png' });
  assert.deepEqual(calls, ['desktop_begin_save', 'desktop_write_chunk', 'desktop_write_chunk', 'desktop_write_chunk', 'desktop_commit_save']);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(source));
});

test('cancelled native dialog returns null and sends no bytes or commit', async t => {
  const calls: string[] = [];
  native(t, ({ command }) => { calls.push(command); return null; });
  assert.equal(await saveOutput(new Blob(['x']), 'work.photoframe', 'workspace', noDownload), null);
  assert.deepEqual(calls, ['desktop_begin_save']);
});

for (const stage of ['desktop_write_chunk', 'desktop_commit_save']) {
  test(`${stage} failure aborts without reporting success`, async t => {
    const failure = new Error(stage), calls: string[] = [];
    native(t, ({ command, args }) => {
      calls.push(command);
      if (command === 'desktop_begin_save') return { id: 'id', name: 'name' };
      if (command === stage) throw failure;
      if (command === 'desktop_abort_save') assert.deepEqual(args, { id: 'id' });
    });
    await assert.rejects(saveOutput(new Blob(['x']), 'name', 'recipe', noDownload), e => e === failure);
    assert.equal(calls.at(-1), 'desktop_abort_save');
    if (stage === 'desktop_write_chunk') assert.equal(calls.includes('desktop_commit_save'), false);
  });
}

test('failure while reading a chunk also aborts, and abort failure remains visible', async t => {
  const calls: string[] = [];
  native(t, ({ command }) => {
    calls.push(command);
    if (command === 'desktop_begin_save') return { id: 'id', name: 'name' };
    if (command === 'desktop_abort_save') throw new Error('abort denied');
  });
  const blob = { size: 1, slice() { throw new Error('read failed'); } } as unknown as Blob;
  await assert.rejects(saveOutput(blob, 'name', 'png', noDownload), /read failed.*정리하지 못했습니다/);
  assert.deepEqual(calls, ['desktop_begin_save', 'desktop_abort_save']);
});

test('each native size boundary is enforced before showing a dialog', async t => {
  const calls: string[] = [];
  native(t, ({ command }) => { calls.push(command); return null; });
  for (const [kind, max] of Object.entries({ workspace: 4097 * 1024 * 1024 + 12, 'workspace-png': 4502 * 1024 * 1024,
    png: 768 * 1024 * 1024, jpeg: 512 * 1024 * 1024, tiff: 768 * 1024 * 1024, recipe: 100_000 })) {
    await assert.rejects(saveOutput({ size: max + 1 } as Blob, 'name', kind as SaveKind, noDownload), /크기/);
    await assert.rejects(saveOutput({ size: 0 } as Blob, 'name', kind as SaveKind, noDownload), /크기/);
    assert.equal(await saveOutput({ size: max } as Blob, 'name', kind as SaveKind, noDownload), null);
  }
  assert.deepEqual(calls, Array(6).fill('desktop_begin_save'));
});

test('workspace IPC carries sizes and sequential offsets across 4 GiB without truncation', async t => {
  const boundary = 4 * 1024 ** 3, chunkSize = 4 * 1024 ** 2;
  const fullChunk = new ArrayBuffer(chunkSize);
  let expectedSize = 0, sent = 0, commits = 0;
  native(t, ({ command, args, options }) => {
    if (command === 'desktop_begin_save') {
      assert.equal(args.size, expectedSize);
      return { id: 'large-save', name: args.filename };
    }
    if (command === 'desktop_write_chunk') {
      assert.equal(options.headers['x-save-offset'], String(sent));
      assert.equal(args.byteLength, Math.min(chunkSize, expectedSize - sent));
      sent += args.byteLength;
      return;
    }
    assert.equal(command, 'desktop_commit_save');
    assert.equal(sent, expectedSize);
    commits++;
    return { name: 'saved' };
  });
  for (const kind of ['workspace', 'workspace-png'] as const) {
    for (const size of [boundary - 1, boundary, boundary + 1]) {
      expectedSize = size;
      sent = 0;
      const blob = { size, slice(start: number, end: number) {
        assert.equal(start, sent);
        const length = Math.min(end, size) - start;
        return { arrayBuffer: async () => length === chunkSize ? fullChunk : new ArrayBuffer(length) };
      } } as Blob;
      assert.deepEqual(await saveOutput(blob, 'name', kind, noDownload), { name: 'saved' });
    }
  }
  assert.equal(commits, 6);
});

test('native batch selection forwards 48 items and rejects 49 before asking for a folder', async t => {
  const calls: Call[] = [], batch = { id: 'batch-1', name: 'output' };
  native(t, call => { calls.push(call); return batch; });
  assert.deepEqual(await beginOutputBatch(48), batch);
  await assert.rejects(beginOutputBatch(49), { message: '한 번에 1~48개만 출력할 수 있습니다.', fatal: true });
  assert.deepEqual(calls.map(({ command, args }) => ({ command, args })), [
    { command: 'desktop_begin_batch', args: { count: 48 } },
  ]);
});

test('begin failure does not invent an ID or fall back to browser download', async t => {
  const calls: string[] = [];
  native(t, ({ command }) => { calls.push(command); throw new Error('dialog failed'); });
  await assert.rejects(saveOutput(new Blob(['x']), 'name', 'recipe', noDownload), /dialog failed/);
  assert.deepEqual(calls, ['desktop_begin_save']);
});

for (const stage of ['desktop_begin_save', 'desktop_write_chunk', 'desktop_commit_save']) {
  test(`native string rejection at ${stage} keeps the reason in an Error`, async t => {
    const reason = '기존 파일을 보호하기 위해 저장하지 않았습니다. 다른 이름으로 저장해 주세요.';
    const calls: string[] = [];
    native(t, ({ command }) => {
      calls.push(command);
      if (command === stage) return Promise.reject(reason);
      if (command === 'desktop_begin_save') return { id: 'id', name: 'name' };
    });
    await assert.rejects(saveOutput(new Blob(['x']), 'name', 'workspace', noDownload), error => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, reason);
      return true;
    });
    assert.equal(calls.includes('desktop_abort_save'), stage !== 'desktop_begin_save');
  });
}

test('native abort string rejection preserves both save and cleanup reasons in an Error', async t => {
  native(t, ({ command }) => {
    if (command === 'desktop_begin_save') return { id: 'id', name: 'name' };
    return Promise.reject(command === 'desktop_write_chunk' ? '쓰기 공간이 부족합니다.' : '임시 파일 접근이 거부되었습니다.');
  });
  await assert.rejects(saveOutput(new Blob(['x']), 'name', 'png', noDownload), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /쓰기 공간이 부족합니다/);
    assert.match(error.message, /임시 파일 접근이 거부되었습니다/);
    return true;
  });
});

test('late close listener registration is removed after effect cleanup', async t => {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  let finish!: (unlisten: () => void) => void;
  let handler!: (event: { preventDefault: () => void }) => void;
  const window = { __TAURI_INTERNALS__: { metadata: { currentWindow: { label: 'main' } } } };
  globalStub(t, 'window', window);
  const prototype = Object.getPrototypeOf(getCurrentWindow());
  const original = prototype.onCloseRequested;
  prototype.onCloseRequested = (callback: typeof handler) => { handler = callback; return new Promise(resolve => { finish = resolve; }); };
  t.after(() => { prototype.onCloseRequested = original; });
  let closed = 0, removed = 0, prevented = 0;
  const cleanup = listenForDesktopClose(async () => { closed++; }, assert.fail);
  await new Promise(resolve => setImmediate(resolve));
  cleanup();
  finish(() => { removed++; });
  await new Promise(resolve => setImmediate(resolve));
  handler({ preventDefault: () => { prevented++; } });
  assert.equal(removed, 1); assert.equal(closed, 0); assert.equal(prevented, 1);
});
