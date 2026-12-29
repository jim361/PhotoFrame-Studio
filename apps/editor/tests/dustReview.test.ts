import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalBlock, reviewCandidates } from '../src/dustReview.ts';
import type { DustMark } from '../src/nativeSettings.ts';

const width = 2048, height = 1024, sourceLong = 4096;
const dot = (x: number, y = .5, radius = .002): DustMark => ({ x, y, radius });
const line = (y: number, length = .1): DustMark => ({ ...dot(0, y), path: [[length, y]] });

test('확정값과 각 탐지 목록 안팎의 중복을 빼고 어두운 후보부터 교대로 나열한다', () => {
  const current = [dot(.1)];
  const a = dot(.2), b = dot(.3), c = dot(.4), d = dot(.5), e = dot(.6);
  const dark = [dot(.1, .503), a, dot(.201), c];
  const light = [dot(.1), dot(.2, .503), b, b, d, e];
  const before = structuredClone({ current, dark, light });
  assert.deepEqual(reviewCandidates(current, dark, light, width, height, sourceLong), [
    { mark: a, bright: false, held: false },
    { mark: b, bright: true, held: false },
    { mark: c, bright: false, held: false },
    { mark: d, bright: true, held: false },
    { mark: e, bright: true, held: false },
  ]);
  assert.match(approvalBlock(current, dark[0], width, height), /중복/);
  assert.equal(approvalBlock(current, dot(.103), width, height), '');
  assert.deepEqual({ current, dark, light }, before);
});

test('원본 반경 20px부터 점만 뒤로 보류하고 보류한 점도 개별 승인을 허용한다', () => {
  const threshold = dot(.1, .5, 20 / sourceLong);
  const smaller = dot(.2, .5, 19.9 / sourceLong);
  const larger = dot(.3, .5, 25 / sourceLong);
  const wideLine = { ...line(.7), radius: .01 };
  const brightSpot = dot(.4), brightHeld = dot(.5, .5, .01);
  assert.deepEqual(reviewCandidates([], [threshold, smaller, larger, wideLine],
    [brightHeld, brightSpot], width, height, sourceLong), [
    { mark: smaller, bright: false, held: false },
    { mark: brightSpot, bright: true, held: false },
    { mark: wideLine, bright: false, held: false },
    { mark: threshold, bright: false, held: true },
    { mark: brightHeld, bright: true, held: true },
    { mark: larger, bright: false, held: true },
  ]);
  assert.equal(approvalBlock([], threshold, width, height), '');
  assert.match(approvalBlock([threshold], threshold, width, height), /중복/);
});

test('밝은 후보만 있어도 원본 반경이 정확히 20px인 점은 반올림 오차 없이 보류한다', () => {
  const long = 2139; // (20 / 2139) * 2139 is just below 20.
  const threshold = dot(.2, .5, 20 / long), smaller = dot(.4, .5, 19.99 / long);
  assert.deepEqual(reviewCandidates([], [], [threshold, smaller], width, height, long), [
    { mark: smaller, bright: true, held: false },
    { mark: threshold, bright: true, held: true },
  ]);
});

test('역방향으로 다시 찾은 선은 합치고 같은 끝점의 곡선과 같은 위치의 점은 남긴다', () => {
  const straight = line(.5, .8);
  const reverse: DustMark = { ...dot(.8), path: [[.4, .5], [0, .5]] };
  const curve: DustMark = { ...straight, path: [[.4, .6], [.8, .5]] };
  const spot = dot(0);
  assert.deepEqual(reviewCandidates([straight], [reverse, curve], [spot], width, height, sourceLong), [
    { mark: curve, bright: false, held: false },
    { mark: spot, bright: true, held: false },
  ]);
  assert.deepEqual(reviewCandidates([], [straight], [reverse], width, height, sourceLong),
    [{ mark: straight, bright: false, held: false }]);
  assert.match(approvalBlock([straight], reverse, width, height), /중복/);
  assert.equal(approvalBlock([straight], curve, width, height), '');
});

test('80곳을 이미 선택해도 양쪽 후보를 모두 남기고 승인할 때만 총개수를 검사한다', () => {
  const row = (count: number, y: number) => Array.from({ length: count }, (_, i) => dot(i / 100, y));
  const current = row(80, .1), dark = row(60, .3), light = row(60, .6);
  const result = reviewCandidates(current, dark, light, width, height, sourceLong);
  assert.deepEqual(result.map(c => c.mark), dark.flatMap((mark, i) => [mark, light[i]]));
  assert.match(approvalBlock(current, light[0], width, height), /80/);
  assert.equal(approvalBlock(current.slice(1), dark[0], width, height), '');
});

test('흠집 20개를 채워도 두 밝기의 선을 보여 주고 점은 승인할 수 있다', () => {
  const current = Array.from({ length: 20 }, (_, i) => line(i / 30));
  const dark = line(.7), light = line(.8);
  const result = reviewCandidates(current, [dark], [light], width, height, sourceLong);
  assert.deepEqual(result.map(c => c.mark), [dark, light]);
  assert.match(approvalBlock(current, dark, width, height), /20/);
  assert.equal(approvalBlock(current.slice(1), light, width, height), '');
  assert.equal(approvalBlock(current, dot(.7), width, height), '');
});

test('총길이 한도 안팎의 선과 너무 짧은 선을 모두 남기고 개별 길이를 판정한다', () => {
  const current = [line(.1, 1), line(.2, 1), line(.3, 1), line(.4, .75)];
  const exact = line(.5, .25), over = line(.6, .251), short = line(.7, .00009);
  const result = reviewCandidates(current, [over, short], [exact], width, height, sourceLong);
  assert.deepEqual(result.map(c => c.mark), [over, exact, short]);
  assert.match(approvalBlock(current, over, width, height), /총길이/);
  assert.match(approvalBlock(current, short, width, height), /짧/);
  assert.equal(approvalBlock(current, exact, width, height), '');
  assert.equal(approvalBlock([...current, exact], dot(.8), width, height), '');
});
