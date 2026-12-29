import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyHistory, recordEdit, travelHistory } from '../src/editHistory.ts';
import { LatestTask, Superseded } from '../src/latestTask.ts';
import { getGeometry, ratioCrop, transformedSize, minimumCropSize } from '../src/geometry.ts';
import { histogram, showClipping } from '../src/histogram.ts';
import { SourceLifetime } from '../src/sourceLifetime.ts';

test('history groups one gesture, branches after undo, and owns snapshots', () => {
  const start = { curve: [0, 50, 100] }, one = { curve: [0, 60, 100] }, two = { curve: [0, 70, 100] };
  let h = recordEdit(emptyHistory<typeof start>(), start, one, 'drag-1');
  h = recordEdit(h, one, two, 'drag-1');
  assert.equal(h.past.length, 1);
  const undo = travelHistory(h, two, 'undo');
  assert.deepEqual(undo.value, start);
  assert.deepEqual(travelHistory(undo.history, undo.value, 'redo').value, two);
  const branch = recordEdit(undo.history, undo.value, one);
  assert.equal(branch.future.length, 0);
  start.curve[1] = 12;
  assert.equal(h.past[0].curve[1], 50);
});
test('history ignores no-ops and bounds memory to 60 snapshots', () => {
  let h = emptyHistory<number>();
  assert.equal(recordEdit(h, 1, 1), h);
  for (let i = 0; i < 100; i++) h = recordEdit(h, i, i + 1);
  assert.equal(h.past.length, 60);
  assert.equal(h.past[0], 40);
});
test('latest render queue drops intermediate inputs and never resolves a stale frame', async () => {
  const executed: number[] = [], releases: (() => void)[] = [];
  const queue = new LatestTask<number, number>(async input => { executed.push(input); await new Promise<void>(resolve => releases.push(resolve)); return input; });
  const jobs = Array.from({ length: 20 }, (_, i) => queue.request(i).catch(error => error));
  assert.deepEqual(executed, [0]);
  releases.shift()!();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(executed, [0, 19]);
  releases.shift()!();
  const results = await Promise.all(jobs);
  assert.ok(results.slice(0, -1).every(result => result instanceof Superseded));
  assert.equal(results.at(-1), 19);
});
test('queue disposal rejects pending and active results without accepting new work', async () => {
  let release!: () => void;
  const queue = new LatestTask<number, number>(async value => { await new Promise<void>(r => { release = r; }); return value; });
  const a = queue.request(1).catch(e => e), b = queue.request(2).catch(e => e);
  queue.dispose(); release();
  assert.ok(await a instanceof Superseded); assert.ok(await b instanceof Superseded);
  await assert.rejects(queue.request(3), Superseded);
});
test('a render rejection survives supersession and the queued retry can succeed', async () => {
  let fail!: (error: Error) => void;
  const queue = new LatestTask<number, number>(async value => value === 1
    ? new Promise<number>((_resolve, reject) => { fail = reject; })
    : value);
  const failure = Object.assign(new Error('reap failed'), { code: 'cleanup', fatal: true });
  const rejected = assert.rejects(queue.request(1), error => error === failure);
  const retry = queue.request(2); fail(failure);
  assert.equal(await retry, 2); await rejected;
});
test('geometry bounds crop and rotates dimensions without changing neutral input', () => {
  assert.deepEqual(transformedSize(4000, 3000, {}), { width: 4000, height: 3000 });
  const crop = ratioCrop(4000, 3000, 1);
  assert.deepEqual(crop, { x: 0.125, y: 0, width: 0.75, height: 1 });
  assert.deepEqual(transformedSize(4000, 3000, { geometry: { rotation: 90, crop } }), { width: 3000, height: 3000 });
  const g = getGeometry({ geometry: { rotation: -90, crop: { x: 2, y: -1, width: NaN, height: 0 } } });
  assert.equal(g.rotation, 270); assert.equal(g.x, 1 - minimumCropSize); assert.equal(g.height, minimumCropSize);
  assert.ok(g.x + g.width <= 1);
});

test('panoramas and one-pixel strips produce actual square crops, including quarter turns', () => {
  for (const [width,height,edge] of [[2048,64,64],[64,2048,64],[2048,1,1],[1,2048,1]]) {
    for (const rotation of [0,90,180,270]) {
      const crop=ratioCrop(width,height,1), edit={geometry:{crop,rotation}};
      assert.deepEqual(transformedSize(width,height,edit), {width:edge,height:edge});
      assert.equal(getGeometry(edit).width,crop.width);
      assert.equal(getGeometry(edit).height,crop.height);
    }
  }
  const rotated={geometry:{rotation:90,crop:ratioCrop(2048,64,9/16)}};
  assert.deepEqual(transformedSize(2048,64,rotated), {width:64,height:36});
});
test('histogram excludes transparent pixels, reports RGB clipping, and overlay keeps alpha', () => {
  const data = new Uint8ClampedArray([0,0,0,255, 255,100,20,128, 60,60,60,255, 255,255,255,0]);
  const h = histogram(data);
  assert.equal(h.pixels, 3); assert.equal(h.shadows, 1); assert.equal(h.highlights, 1); assert.equal(h.luminance[60], 1);
  showClipping(data);
  assert.deepEqual([...data.slice(0, 8)], [40,100,255,255,255,40,40,128]);
});
test('source replacement releases unused URLs immediately and pins exports until the last reader finishes', () => {
  const released: string[] = [], sources = new SourceLifetime(url => released.push(url));
  sources.pin('blob:original'); sources.pin('blob:original');
  sources.retire('blob:original'); sources.retire('blob:preview'); sources.retire('/demo/photo.jpg');
  assert.deepEqual(released, ['blob:preview']);
  sources.unpin('blob:original'); assert.equal(released.length, 1);
  sources.unpin('blob:original'); assert.deepEqual(released, ['blob:preview', 'blob:original']);
});
