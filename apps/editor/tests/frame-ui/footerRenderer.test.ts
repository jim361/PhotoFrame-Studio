import assert from 'node:assert/strict';
import test from 'node:test';
import { footerRows, placeFooter, prepareSignature } from '../../src/frame-ui/footerRenderer.ts';
import { captionFontFamily } from '../../src/frameText.ts';
import type { SignatureLine } from '../../src/frame-ui/footerRenderer.ts';
import type { FooterText } from '../../src/frame-ui/previewCapture.ts';
import type { DesignFrameSettings } from '../../src/frame-ui/settings.ts';

function context() {
  return {
    font: '400 20px sans-serif', textAlign: 'left', textBaseline: 'alphabetic',
    measureText(text: string) {
      const size = Number(/([\d.]+)px/.exec(this.font)![1]);
      const width = text.length * size / 2;
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
        actualBoundingBoxAscent: size * .6, actualBoundingBoxDescent: size * .4 };
    },
  } as unknown as CanvasRenderingContext2D;
}

test('the independent legacy signature paints the complete size range and reports any fitted amount', () => {
  const edit: DesignFrameSettings = { frame: 'split-signature', frameWidth: 6, caption: 'TITLE', captionFont: 'serif' };
  const content: Record<FooterText, string> = { caption: 'TITLE', author: '', camera: '', lens: '', settings: '', dateTime: '', film: '' };
  const bounds = { x: 0, y: 0, width: 300, height: 140 };
  const rows = (size: number) => footerRows(edit, content, { styles: { caption: { size } } }, 20, 20);
  const drawAt = (size: number, height = bounds.height) => {
    const layout = placeFooter(context(), { ...bounds, height }, 4, rows(size), { width: 0, height: 0 }, undefined, 8);
    assert.ok('text' in layout);
    return layout;
  };
  const small = drawAt(10).text[0].line;
  const large = drawAt(400).text[0].line;
  assert.equal(small.size * 40, large.size);
  assert.equal(large.row.font, 'serif');
  assert.equal(large.row.weight, 600);
  const fitted = drawAt(400, 30);
  assert.equal(fitted.shrunk, true);
  assert.ok(fitted.text[0].line.size < large.size);
});

test('fitting a stack does not enlarge text below the legacy fit minimum', () => {
  const edit: DesignFrameSettings = { frame: 'split-signature', frameWidth: 6, caption: 'TITLE' };
  const content = { caption: 'TITLE', author: 'Author', camera: '', lens: '', settings: '', dateTime: '', film: '' };
  const rows = footerRows(edit, content, { styles: { caption: { size: 400 }, author: { size: 10 } } }, 20, 20);
  const placed = placeFooter(context(), { x: 0, y: 0, width: 300, height: 30 }, 4, rows,
    { width: 0, height: 0 }, undefined, 8);
  assert.ok('text' in placed);
  assert.ok(placed.shrunk);
  assert.equal(placed.text[1].line.size, 1.8);
});

test('a previously fitted signature row keeps its measured size with or without a weight override', () => {
  const bounds = { x: 0, y: 0, width: 160, height: 100 };
  const text = 'TITLE';
  for (const weight of [undefined, 700] as const) {
    const style = { size: 400, weight };
    const line: SignatureLine = { text, x: 5, y: 35, align: 'left', font: `${weight ?? 600} 18px sans-serif`,
      family: 'sans-serif', size: 18, width: 45,
      row: { text, weight: weight ?? 600, ratio: 1, style, parts: [{ id: 'caption', text, start: 0 }] } };
    const result = prepareSignature(context(), [{ lines: [line], clip: bounds }], bounds, undefined,
      { styles: { caption: style } }, 20, 20);
    assert.equal(result.lines[0][0].font, line.font);
    assert.equal(result.elements[0].fittedSize, 90);
  }
});

test('the legacy template captures the rendered weight and Windows family for styled fragments', () => {
  const bounds = { x: 0, y: 0, width: 160, height: 70 };
  const line: SignatureLine = { text: 'TITLE', x: 5, y: 35, align: 'left', font: '600 20px sans-serif',
    family: 'sans-serif', size: 20, width: 50,
    row: { text: 'TITLE', weight: 600, ratio: 1, parts: [{ id: 'caption', text: 'TITLE', start: 0 }] } };
  const strips = [{ lines: [line], clip: bounds }];
  const unchanged = prepareSignature(context(), strips, bounds, undefined, {}, 20, 20);
  assert.equal(unchanged.lines[0][0].font, line.font);
  assert.deepEqual(unchanged.elements[0].textStyle, { font: 'sans', weight: 600 });
  const styled = prepareSignature(context(), strips, bounds, undefined, {
    styles: { caption: { font: 'windows:맑은 고딕', weight: 700, size: 200 } },
  }, 20, 20);
  assert.match(styled.lines[0][0].font, /^700 40px "맑은 고딕"/);
  assert.deepEqual(styled.elements[0].textStyle, { font: 'windows:맑은 고딕', weight: 700 });
  const shallow = { ...bounds, height: 36 };
  const fitted = prepareSignature(context(), [{ lines: [line], clip: shallow }], shallow, undefined,
    { styles: { caption: { size: 200 } } }, 20, 20);
  assert.match(fitted.lines[0][0].font, /^600 36px /);
  assert.ok(fitted.elements[0].box.y >= 0);
  assert.ok(fitted.elements[0].box.y + fitted.elements[0].box.height <= shallow.height);
  assert.equal(fitted.elements[0].fittedSize, 180);
});

test('compact signature fragments capture inherited and local font keys without changing the adjacent run', () => {
  const bounds = { x: 0, y: 0, width: 240, height: 70 };
  const inheritedFont = 'windows:맑은 고딕';
  const family = captionFontFamily(inheritedFont);
  const line: SignatureLine = { text: 'CAM · LENS', x: 5, y: 35, align: 'left', font: `500 20px ${family}`,
    family, size: 20, width: 100, row: { text: 'CAM · LENS', weight: 500, ratio: 1,
      parts: [{ id: 'camera', text: 'CAM', start: 0 }, { id: 'lens', text: 'LENS', start: 6 }] } };
  const author: SignatureLine = { ...line, text: 'NAME', width: 40, y: 58,
    family: captionFontFamily('mono'), font: `600 20px ${captionFontFamily('mono')}`,
    row: { text: 'NAME', weight: 600, ratio: 1, style: { font: 'mono' }, parts: [{ id: 'author', text: 'NAME', start: 0 }] } };
  const result = prepareSignature(context(), [{ lines: [line, author], clip: bounds }], bounds, undefined,
    { inheritedFont, styles: { lens: { font: 'serif', weight: 700 } } }, 20, 20);
  assert.deepEqual(result.elements.map(({ id, textStyle }) => ({ id, textStyle })), [
    { id: 'camera', textStyle: { font: inheritedFont, weight: 500 } },
    { id: 'lens', textStyle: { font: 'serif', weight: 700 } },
    { id: 'author', textStyle: { font: 'mono', weight: 600 } },
  ]);
  assert.equal(result.lines[0][0].font, line.font);
  assert.match(result.lines[0][1].font, /^700 .* Georgia/);
  assert.equal(result.lines[0][2].font, author.font);
});
