import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCurveGraph } from '../src/nativeCurveGraph.ts';
import type { NativePoint } from '../src/nativeSettings.ts';

const points = (...pairs: [number, number][]): NativePoint[] => pairs.map(([x, y]) => ({ x, y }));
const identity = points([0, 0], [1, 1]);

test('identity and empty channel use the engine 1024-entry f32 sampling grid', () => {
  for (const input of [[], identity, points([0, 0], [.25, .25], [.5, .5], [.75, .75], [1, 1])]) {
    const graph = nativeCurveGraph(input);
    assert.equal(graph.length, 1024);
    for (const [i, p] of graph.entries()) {
      assert.equal(p.x, i / 1023);
      assert.equal(p.y, Math.fround(p.x));
    }
  }
});

test('two endpoints interpolate linearly, including raised black and lowered white', () => {
  const graph = nativeCurveGraph(points([0, .2], [1, .8]));
  assert.equal(graph[0].y, Math.fround(.2));
  assert.equal(graph.at(-1)!.y, Math.fround(.8));
  for (const p of graph) assert.ok(Math.abs(p.y - (.2 + .6 * p.x)) < 6e-8);
});

test('pinned monotone fixture uses Hermite curvature rather than straight control-point segments', () => {
  // color/src/spline.rs passes_through_points_and_is_monotone, ae7ac42.
  // At x=1/3 and 2/3 the exact Hermite values are 677/2700 and 2083/2700.
  const graph = nativeCurveGraph(points([0, 0], [.25, .15], [.5, .5], [.75, .88], [1, 1]));
  assert.equal(graph[341].y, Math.fround(677 / 2700));
  assert.equal(graph[682].y, Math.fround(2083 / 2700));
  assert.ok(Math.abs(graph[341].y - (.15 + (1 / 3 - .25) * 1.4)) > .01);
  for (let i = 1; i < graph.length; i++) assert.ok(graph[i].y >= graph[i - 1].y);
});

test('nonmonotone RGB points preserve peaks and valleys without segment overshoot', () => {
  const peak = nativeCurveGraph(points([0, 0], [.5, 1], [1, 0]));
  const valley = nativeCurveGraph(points([0, 1], [.5, 0], [1, 1]));
  // Opposite secants set the middle tangent to zero: h10 + h01 = 22/27.
  assert.equal(peak[341].y, Math.fround(22 / 27));
  assert.equal(peak[682].y, Math.fround(22 / 27));
  assert.equal(valley[341].y, Math.fround(5 / 27));
  assert.equal(valley[682].y, Math.fround(5 / 27));
  for (let i = 1; i <= 511; i++) {
    assert.ok(peak[i].y >= peak[i - 1].y);
    assert.ok(valley[i].y <= valley[i - 1].y);
  }
  for (let i = 513; i < 1024; i++) {
    assert.ok(peak[i].y <= peak[i - 1].y);
    assert.ok(valley[i].y >= valley[i - 1].y);
  }
});

test('Fritsch–Carlson limiter matches a steep-transition fixture', () => {
  const graph = nativeCurveGraph(points([0, 0], [2 / 3, .1], [1, 1]));
  // First segment slopes .15, 1.425: a=1, b=9.5; limit magnitude to 3.
  // Its midpoint is .05 + (m0-m1)/12 after limiting.
  assert.equal(graph[341].y, Math.fround(.05 - .31875 / Math.sqrt(91.25)));
  assert.equal(graph[682].y, Math.fround(.1));
  for (let i = 1; i < graph.length; i++) assert.ok(graph[i].y >= graph[i - 1].y);
});

test('pinned flat-segment fixture has no ringing on either side of a plateau', () => {
  const graph = nativeCurveGraph(points([0, 0], [.4, .5], [.6, .5], [1, 1]));
  for (const p of graph) {
    if (p.x < .4) assert.ok(p.y <= .5);
    else if (p.x <= .6) assert.equal(p.y, .5);
    else assert.ok(p.y >= .5);
  }
});

test('2..64 points stay finite and bounded within every segment, including descending channels', () => {
  for (let count = 2; count <= 64; count++) {
    for (const mode of ['increasing', 'decreasing', 'zigzag']) {
      const input = Array.from({ length: count }, (_, i) => ({ x: i / (count - 1),
        y: mode === 'increasing' ? (i / (count - 1)) ** 2 : mode === 'decreasing' ? 1 - (i / (count - 1)) ** 2 : i % 2,
      }));
      const graph = nativeCurveGraph(input);
      for (const p of graph) {
        const segment = Math.min(Math.floor(p.x * (count - 1)), count - 2);
        const a = input[segment].y, b = input[segment + 1].y;
        assert.ok(Number.isFinite(p.y));
        assert.equal(p.y, Math.fround(p.y));
        assert.ok(p.y >= Math.min(a, b) - 6e-8 && p.y <= Math.max(a, b) + 6e-8);
      }
    }
  }
});

test('normalization preserves upstream near-duplicate threshold and keeps the first retained knot', () => {
  const close = points([0, 0], [.5, .2], [.5 + .75e-9, .9], [.5 + 1.5e-9, .7], [1, 1]);
  const retained = [close[0], close[1], close[3], close[4]];
  assert.deepEqual(nativeCurveGraph(close), nativeCurveGraph(retained));
  // Exactly 1e-9 is retained, while a smaller distance is merged.
  const boundary = points([0, 0], [1e-9, .9], [1, 1]);
  assert.notDeepEqual(nativeCurveGraph(boundary), nativeCurveGraph(identity));
  assert.deepEqual(nativeCurveGraph(points([0, 0], [.5e-9, .9], [1, 1])), nativeCurveGraph(identity));
});

test('edge extension, graph clipping and defensive normalization match the pinned point editor', () => {
  const graph = nativeCurveGraph(points([.25, .2], [.75, .8]));
  assert.equal(graph[0].y, Math.fround(.2));
  assert.equal(graph[1023].y, Math.fround(.8));
  assert.equal(graph[128].y, Math.fround(.2));
  assert.equal(graph[895].y, Math.fround(.8));
  const clipped = nativeCurveGraph(points([0, -1], [1, 2]));
  assert.equal(clipped[0].y, 0);
  assert.equal(clipped[1023].y, 1);
  assert.ok(clipped.every(p => p.y >= 0 && p.y <= 1));
  assert.deepEqual(nativeCurveGraph(points([1, 1], [NaN, .5], [0, 0], [.5, Infinity])), nativeCurveGraph(identity));
  assert.deepEqual(nativeCurveGraph(points([.5, .1])), nativeCurveGraph(identity));
});

test('sampling never mutates or shares saved settings points', () => {
  const input = Object.freeze(points([0, .1], [.5, .75], [1, .9]).map(p => Object.freeze(p)));
  const before = JSON.stringify(input);
  const graph = nativeCurveGraph(input);
  graph[0].y = 1;
  assert.equal(JSON.stringify(input), before);
  assert.equal(nativeCurveGraph(input)[0].y, Math.fround(.1));
});
