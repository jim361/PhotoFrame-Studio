import test from 'node:test';
import assert from 'node:assert/strict';
import { PixelClient } from '../src/pixelClient.ts';
import { initialEdit } from '../src/editor.ts';

test('worker timeout stays an error, avoids synchronous retry and permits a fresh worker', async t => {
  const previous = globalThis.Worker;
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onerror?: () => void;
    onmessageerror?: () => void;
    onmessage?: (event: { data: object }) => void;
    terminated = false;
    constructor() { workers.push(this); }
    postMessage() {}
    terminate() { this.terminated = true; }
  }
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new PixelClient();
  let reads = 0;
  const getPixels = () => { reads++; return { data: new Uint8ClampedArray([64,64,64,255]), width: 1, height: 1 } as ImageData; };
  try {
    const failed = assert.rejects(client.process(getPixels, initialEdit, false, false), /시간이 초과/);
    t.mock.timers.tick(30_000);
    await failed;
    assert.equal(reads, 1, 'must not rerun the expensive operation on the UI thread');
    assert.equal(workers[0].terminated, true);
    const retry = client.process(getPixels, initialEdit, false, false);
    assert.equal(workers.length, 2);
    workers[1].onmessage!({ data: { id: 2, buffer: new Uint8ClampedArray([64,64,64,255]).buffer, histogram: {} } });
    assert.equal((await retry).backend, 'worker');
  } finally { client.dispose(); t.mock.timers.reset(); globalThis.Worker = previous; }
});

test('lack of Worker support uses the same CPU pixels', async () => {
  const previous = globalThis.Worker;
  globalThis.Worker = undefined as unknown as typeof Worker;
  const client = new PixelClient();
  try {
    const result = await client.process(() => ({ data: new Uint8ClampedArray([128,155,171,255]), width: 1, height: 1 }) as ImageData, { ...initialEdit, exposure: 1 }, false, false);
    assert.equal(result.backend, 'main');
    assert.deepEqual(Array.from(result.data), [176,212,233,255]);
  } finally { client.dispose(); globalThis.Worker = previous; }
});

test('disposed processor rejects late frame planning with its original cancellation reason', async () => {
  const client = new PixelClient(), reason = new DOMException('출력을 취소했습니다.', 'AbortError');
  client.dispose(reason); client.dispose();
  await assert.rejects(client.process(() => { throw new Error('must not read pixels'); }, initialEdit, false, false),
    error => error === reason);
});
