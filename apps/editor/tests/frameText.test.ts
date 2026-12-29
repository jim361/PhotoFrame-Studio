import assert from 'node:assert/strict';
import test from 'node:test';
import { captionFontFamily, frameTextLayout, validCaptionFont, windowsCaptionFont } from '../src/frameText.ts';
import { frameGeometry, initialEdit } from '../src/editor.ts';

test('Windows families remain a single CSS name with the preset fallback', () => {
  const name = '한글, "Display"\\Name';
  const font = windowsCaptionFont(name);
  assert.ok(font && validCaptionFont(font));
  assert.equal(validCaptionFont(font, false), false);
  assert.equal(captionFontFamily(font), JSON.stringify(name) + ', ' + captionFontFamily());
  for (const bad of ['', ' Arial', 'Arial\n', 'Arial\u202e', '\ud800', 'a'.repeat(256)]) {
    assert.equal(windowsCaptionFont(bad), undefined);
    assert.equal(validCaptionFont(`windows:${bad}`), false);
  }
});

test('legacy frame text measures 10–400%, retaining valid saved fractions and a safe invalid-value fallback', () => {
  const size = (captionSize: number) => frameTextLayout({ caption: '빛', captionSize }, undefined, 1000).lines[0].size;
  assert.equal(size(9), size(10));
  assert.equal(size(10), size(100) / 10);
  assert.equal(size(50), size(100) / 2);
  assert.equal(size(200), size(100) * 2);
  assert.ok(Math.abs(size(101.25) - size(100) * 1.0125) < 1e-9);
  assert.equal(size(400), size(100) * 4);
  assert.equal(size(401), size(400));
  assert.equal(size(NaN), size(100));
  assert.equal(size(Infinity), size(100));
});

test('empty, unselected or missing capture fields do not invent output', () => {
  assert.deepEqual(frameTextLayout({ caption: '  ', captureFields: ['date', 'camera'] }, { status: 'missing' }, 1000).lines, []);
  assert.deepEqual(frameTextLayout({ caption: '' }, { status: 'present', camera: 'Test Camera' }, 1000).lines, []);
});

test('manual caption, available metadata and manual film name have distinct rows', () => {
  const layout = frameTextLayout({ caption: '  나의 사진  ', captureFields: ['date', 'camera', 'lens', 'settings'], filmName: ' Portra 400 ' }, {
    status: 'present', date: '2024.05.12 09:30', camera: 'Test Camera', settings: 'f/2.8 · ISO 100',
  }, 1000);
  assert.deepEqual(layout.lines.map(line => line.text), ['나의 사진', '2024.05.12 09:30 · Test Camera', 'f/2.8 · ISO 100 · Portra 400']);
  assert.ok(layout.height > 0);
});

test('font size affects text and reserves footer space even for a thin frame', () => {
  const metadata = { status: 'present' as const, date: '2024.05.12', camera: 'Test Camera' };
  const edit = { ...initialEdit, frameWidth: 2, caption: '사진의 기록', captureFields: ['date', 'camera'] as const };
  const normalEdit = { ...edit, captureFields: [...edit.captureFields] };
  const normal = frameGeometry(1200, 800, normalEdit, 2048, metadata);
  const large = frameGeometry(1200, 800, { ...normalEdit, captionSize: 175 }, 2048, metadata);
  const layout = frameTextLayout({ ...normalEdit, captionSize: 175 }, metadata, 800);
  assert.ok(large.height > normal.height);
  assert.ok(large.height - large.y - large.imageHeight >= layout.height);
  assert.equal(large.imageWidth / large.imageHeight, 1.5);
});

test('no frame suppresses footer even when caption and metadata are selected', () => {
  const geometry = frameGeometry(1200, 800, { ...initialEdit, frame: 'none', caption: 'visible only with a frame', filmName: 'Film', captureFields: ['camera'] }, 2048, { status: 'present', camera: 'Test Camera' });
  assert.equal(geometry.width, 1200);
  assert.equal(geometry.height, 800);
  assert.equal(geometry.y, 0);
});

test('preview and export use the same proportional footer within rounding tolerance', () => {
  const edit = { ...initialEdit, caption: '문구', captionSize: 150, filmName: 'Film' };
  const preview = frameGeometry(3000, 2000, edit, 1280);
  const output = frameGeometry(3000, 2000, edit, 2048);
  assert.ok(Math.abs(preview.height / preview.width - output.height / output.width) < 0.002);
  assert.ok(Math.max(output.width, output.height) <= 2048);
});
