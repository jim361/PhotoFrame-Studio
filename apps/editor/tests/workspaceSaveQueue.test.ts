import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceSaveQueue } from '../src/workspaceSaveQueue.ts';
import { Superseded } from '../src/latestTask.ts';

test('final snapshot waits behind a running save and ignores stale autosave during flush', async () => {
  const calls: number[] = []; let complete!: () => void;
  const gate = new Promise<void>(resolve => { complete = resolve; });
  const queue = new WorkspaceSaveQueue<number>(async input => { calls.push(input); if (input === 1) await gate; });
  const running = queue.save(1);
  const superseded = assert.rejects(running, Superseded);
  const pending = queue.save(2);
  const replaced = assert.rejects(pending, Superseded);
  const flushed = queue.flush(3);
  assert.equal(queue.save(2), flushed);
  assert.equal(queue.flush(4), flushed);
  assert.deepEqual(calls, [1]);
  complete(); await Promise.all([superseded, replaced, flushed]);
  assert.deepEqual(calls, [1, 3]);
  await queue.save(5);
  assert.deepEqual(calls, [1, 3, 5]);
});

test('flush errors propagate and release the gate for a later save', async () => {
  const failure = new Error('IDB failed'), calls: number[] = [];
  const queue = new WorkspaceSaveQueue<number>(async input => { calls.push(input); if (input === 1) throw failure; });
  await assert.rejects(queue.flush(1), error => error === failure);
  await queue.save(2);
  assert.deepEqual(calls, [1, 2]);
});
