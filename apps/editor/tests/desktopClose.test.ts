import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktopCloseHandler } from '../src/desktopClose.ts';

function setup(overrides: Partial<Parameters<typeof createDesktopCloseHandler>[0]> = {}) {
  const calls: string[] = [], failures: unknown[] = [];
  const request = createDesktopCloseHandler({
    state: () => ({ ready: true, busy: false, safeToSave: true }),
    setClosing: value => { calls.push(`closing:${value}`); },
    flush: async () => { calls.push('flush'); },
    prepareClose: async () => {},
    resume: async () => {},
    confirmDiscard: async () => { calls.push('confirm'); return false; },
    deferred: () => { calls.push('deferred'); },
    failed: error => { failures.push(error); },
    ...overrides,
  });
  return { request, calls, failures, destroy: async () => { calls.push('destroy'); } };
}

test('flush completes before destroy and duplicate close requests do nothing', async () => {
  let complete!: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const s = setup({ flush: () => pending });
  const first = s.request(s.destroy);
  await s.request(s.destroy);
  assert.deepEqual(s.calls, ['closing:true']);
  complete(); await first;
  assert.deepEqual(s.calls, ['closing:true', 'destroy', 'closing:false']);
});

for (const state of [{ ready: false, busy: false }, { ready: true, busy: true }]) {
  test(`unready or busy state defers close ${JSON.stringify(state)}`, async () => {
    const s = setup({ state: () => ({ ...state, safeToSave: true }) });
    await s.request(s.destroy);
    assert.deepEqual(s.calls, ['deferred']);
  });
}

test('failed flush never destroys without native discard approval, and can retry', async () => {
  let approved = false;
  const failure = new Error('quota exceeded');
  const s = setup({ flush: async () => { throw failure; }, confirmDiscard: async () => approved });
  await s.request(s.destroy);
  assert.deepEqual(s.failures, [failure]);
  assert.deepEqual(s.calls, ['closing:true', 'closing:false']);
  approved = true; await s.request(s.destroy);
  assert.deepEqual(s.calls, ['closing:true', 'closing:false', 'closing:true', 'destroy', 'closing:false']);
});

test('unsafe restoration skips saving and requires explicit discard approval', async () => {
  const s = setup({ state: () => ({ ready: true, busy: false, safeToSave: false }) });
  await s.request(s.destroy);
  assert.deepEqual(s.calls, ['closing:true', 'confirm', 'closing:false']);
  const accepted = setup({ state: () => ({ ready: true, busy: false, safeToSave: false }), confirmDiscard: async () => true });
  await accepted.request(accepted.destroy);
  assert.deepEqual(accepted.calls, ['closing:true', 'destroy', 'closing:false']);
});

test('confirmation failure leaves the window open and releases closing lock', async () => {
  const s = setup({ flush: async () => { throw new Error('save'); }, confirmDiscard: async () => { throw new Error('dialog'); } });
  await s.request(s.destroy);
  assert.equal(s.failures.length, 2);
  assert.deepEqual(s.calls, ['closing:true', 'closing:false']);
});

test('destroy failure is reported and the next close request can retry', async () => {
  const s = setup(); const failure = new Error('permission');
  await s.request(async () => { throw failure; });
  assert.deepEqual(s.failures, [failure]);
  await s.request(s.destroy);
  assert.deepEqual(s.calls, ['closing:true', 'flush', 'closing:false', 'closing:true', 'flush', 'destroy', 'closing:false']);
});


test('cleanup failure blocks destroy even after save; retry waits for cleanup', async () => {
  let failure: Error | undefined = new Error('cleanup failed');
  const s = setup({ prepareClose: async () => { if (failure) throw failure; } });
  await s.request(s.destroy);
  assert.deepEqual(s.failures, [failure]);
  assert.equal(s.calls.includes('destroy'), false);
  failure = undefined;
  await s.request(s.destroy);
  assert.equal(s.calls.filter(call => call === 'destroy').length, 1);
});

test('cleanup rejection cannot be bypassed by discard approval', async () => {
  const failure = new Error('cleanup failed');
  const s = setup({ state: () => ({ ready: true, busy: false, safeToSave: false }),
    confirmDiscard: async () => true, prepareClose: async () => { throw failure; } });
  await s.request(s.destroy);
  assert.deepEqual(s.failures, [failure]);
  assert.equal(s.calls.includes('destroy'), false);
});
