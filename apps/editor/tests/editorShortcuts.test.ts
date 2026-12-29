import assert from 'node:assert/strict';
import test from 'node:test';
import { editorCommand, panLimit, photoListWheelDelta, wheelStep, zoomAround } from '../src/editorShortcuts.ts';

const key = (value: string, props: Partial<KeyboardEvent> = {}) =>
  editorCommand({ key: value, ctrlKey: true, ...props } as KeyboardEvent);

test('Windows zoom, compare, tools and export bindings accept the main keyboard, keypad and Korean layout', () => {
  assert.equal(key('='), 'larger');
  assert.equal(key('+', { shiftKey: true }), 'larger');
  assert.equal(key('Add', { code: 'NumpadAdd' }), 'larger');
  assert.equal(key('Subtract', { code: 'NumpadSubtract' }), 'smaller');
  assert.equal(key('-'), 'smaller');
  assert.equal(key('0'), 'fit');
  assert.equal(key('1'), 'pixels');
  assert.equal(key('₩', { code: 'Backslash', ctrlKey: false }), 'compare');
  assert.equal(key('ㄹ', { code: 'KeyF', ctrlKey: false }), 'tools');
  assert.equal(key('E', { shiftKey: true }), 'export');
  assert.equal(key('F1', { ctrlKey: false }), 'help');
  for (const value of ['s', 'o', 'z', 'y', 'f', 'e', 'Escape']) assert.equal(key(value), undefined);
});

test('typing, IME, other modifiers and consumed commands keep their own behavior', () => {
  for (const props of [{ altKey: true }, { isComposing: true }, { keyCode: 229 }, { metaKey: true },
    { defaultPrevented: true }, { target: { isContentEditable: true } }, { target: { closest: () => ({}) } }]) {
    assert.equal(key('0', props as Partial<KeyboardEvent>), undefined);
    assert.equal(key('f', { ctrlKey: false, ...props } as Partial<KeyboardEvent>), undefined);
  }
  assert.equal(key('1', { shiftKey: true }), undefined);
  assert.equal(key('+', { ctrlKey: false }), undefined);
});

test('the photo list converts vertical wheel pixels, lines and pages in both directions', () => {
  const list = { clientWidth: 680, scrollWidth: 1900 };
  const wheel = (deltaY: number, deltaMode = 0) =>
    photoListWheelDelta({ deltaX: 0, deltaY, deltaMode } as WheelEvent, list);
  assert.equal(wheel(100), 100);
  assert.equal(wheel(-12.5), -12.5);
  assert.equal(wheel(-3, 1), -96);
  assert.equal(wheel(1, 2), 680);
  list.clientWidth = list.scrollWidth;
  assert.equal(wheel(100), 0);
});

test('the photo list leaves horizontal gestures and modified or consumed wheel events alone', () => {
  const list = { clientWidth: 500, scrollWidth: 1300 };
  const wheel = (props: Partial<WheelEvent>) =>
    photoListWheelDelta({ deltaX: 0, deltaY: 40, deltaMode: 0, ...props } as WheelEvent, list);
  for (const props of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true },
    { defaultPrevented: true }, { deltaY: 0 }, { deltaX: 50 }, { deltaX: -100, deltaY: 0 }]) {
    assert.equal(wheel(props), 0);
  }
  assert.equal(wheel({ deltaX: 3 }), 40);
});

test('wheel deltas handle pixels, lines, pages, trackpads and limits', () => {
  assert.equal(wheelStep(-120, 0), .25);
  assert.equal(wheelStep(3, 1), -.25);
  assert.equal(wheelStep(1, 2), -.25);
  assert.equal(wheelStep(-8, 0), .02);
  assert.equal(wheelStep(-800, 0), .25);
});

test('a panned portrait stays anchored under the pointer and returns to center at fit', () => {
  const pan = { x: 30, y: -60 }, anchor = { x: 55, y: -70 };
  const limits = { x: panLimit(220, 1000, 2), y: panLimit(460, 500, 2) };
  const next = zoomAround(pan, anchor, 1.5, 2, limits);
  for (const axis of ['x', 'y'] as const)
    assert.ok(Math.abs((anchor[axis] - next[axis]) / 2 - (anchor[axis] - pan[axis]) / 1.5) < 1e-8);
  assert.deepEqual(zoomAround(next, anchor, 2, 1, limits), { x: 0, y: 0 });
  assert.deepEqual(zoomAround(pan, { x: -900, y: 900 }, 1.5, 2, limits), { x: limits.x, y: -limits.y });
  assert.equal(panLimit(1000, 600, 1), 0);
});
