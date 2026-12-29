import assert from 'node:assert/strict';
import test from 'node:test';
import { frameTextRow } from '../../src/frameText.ts';
import { placeDecorationText } from '../../src/frame-ui/decorationPlacement.ts';
import type { FramePreviewCapture } from '../../src/frame-ui/previewCapture.ts';
import type { DecorationPositions, DesignFrameSettings } from '../../src/frame-ui/settings.ts';

const frame = { width: 400, height: 400 };
const footer = { x: 20, y: 100, width: 360, height: 250 };
const clip = { x: 35, y: 120, width: 330, height: 210 };
type Lines = Parameters<typeof placeDecorationText>[1];
type Line = Lines[number];
type Edit = Pick<DesignFrameSettings, 'captionFont' | 'captionSize' | 'frameDesign'>;
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
const size = (font: string) => Number(font.match(/([\d.]+)px/)?.[1]);

function canvas() {
  return {
    textAlign: 'left', textBaseline: 'middle', font: '20px system-ui',
    stack: [] as { textAlign: string; textBaseline: string; font: string }[],
    save() {
      this.stack.push({ textAlign: this.textAlign, textBaseline: this.textBaseline, font: this.font });
    },
    restore() { Object.assign(this, this.stack.pop()); },
    measureText(text: string) {
      const px = size(this.font);
      const width = Array.from(text).length * px * (this.font.startsWith('700 ') ? .6 : .5);
      const left = this.textAlign === 'center' ? width / 2 : this.textAlign === 'right' ? width : 0;
      return { width, actualBoundingBoxLeft: left, actualBoundingBoxRight: width - left,
        actualBoundingBoxAscent: px * .6, actualBoundingBoxDescent: px * .4 };
    },
  } as unknown as CanvasRenderingContext2D;
}

function line(row: Line['row'], y: number, font = '20px system-ui', align: CanvasTextAlign = 'center'): Line {
  return { text: row.text, row, x: 200, y, font, align };
}

function render(lines: Lines, edit?: Edit, positions?: DecorationPositions, area = clip) {
  const capture: FramePreviewCapture = { lines: [] };
  const paints = placeDecorationText(canvas(), lines, frame, footer, positions, capture, area, edit);
  return { paints, elements: capture.footerLayout?.elements ?? [] };
}

test('unconfigured legacy text returns the same drawing commands and captures the effective inherited font and weight', () => {
  const lines = [line(frameTextRow({ caption: '사진' }, ['caption']), 180, '600 20px Georgia')];
  const baseline = render(lines);
  const saved = render(lines, { captionFont: 'serif', frameDesign: {} });
  assert.equal(saved.paints, lines);
  assert.deepEqual(saved.elements[0].box, baseline.elements[0].box);
  assert.deepEqual(saved.elements[0].textStyle, { font: 'serif', weight: 600 });
});

test('only the edited role uses its style and the range is relative to the previous proportional size', () => {
  const lines = [line(frameTextRow({ caption: '사진' }, ['caption']), 180, '25px system-ui'),
    line(frameTextRow({ author: '작가' }, ['author']), 270, '400 18px system-ui')];
  for (const percent of [10, 50, 150, 200, 400]) {
    const edit: Edit = { captionSize: 125, frameDesign: { decorationStyles: {
      caption: { size: percent, font: 'windows:맑은 고딕', weight: 700 },
    } } };
    const { paints, elements } = render(lines, edit);
    assert.match(paints[0].font, /^700 .*px "맑은 고딕"/);
    close(size(paints[0].font), 25 * percent / 125);
    assert.equal(paints[1], lines[1]);
    assert.deepEqual(elements[0].textStyle, { font: 'windows:맑은 고딕', weight: 700 });
    close(elements[0].box.height * frame.height, size(paints[0].font));
    assert.deepEqual(placeDecorationText(canvas(), lines, frame, footer, undefined, undefined, clip, edit), paints);
  }
});

test('a moved element or capture group can use its full area after the source text was fitted', () => {
  const row = frameTextRow({ camera: 'Nikon', lens: '35mm' }, ['camera', 'lens']);
  const source = { ...line(row, 180, '10px system-ui'), baseSize: 20 };
  const edit: Edit = { captionSize: 150, frameDesign: { decorationStyles: { camera: { size: 400 } } } };
  const moved = render([source], edit, { camera: { x: 1, y: 1 } });
  close(size(moved.paints[0].font), 80);
  assert.deepEqual(moved.paints.map(paint => paint.text), ['Nikon', '35mm']);
  const group: NonNullable<Parameters<typeof placeDecorationText>[7]> = {};
  placeDecorationText(canvas(), [source], frame, footer, undefined, undefined, clip, edit, group);
  close(size(group.camera!.font), 80);
  assert.equal(group.camera!.requestedSize, 400);
  const inherited = render([source], { captionSize: 150 });
  assert.equal(inherited.elements[0].fittedSize, 50);
});

test('styled inline text retains its separators and neighboring fonts, with a fitted size when the lane is full', () => {
  const row = frameTextRow({ dateTime: '2026', camera: 'Nikon', lens: '35mm' }, ['dateTime', 'camera', 'lens']);
  const source = line(row, 178, '600 20px system-ui');
  const edit: Edit = { frameDesign: { decorationStyles: { camera: { size: 200, weight: 700, font: 'mono' } } } };
  const { paints, elements } = render([source], edit);
  assert.deepEqual(paints.map(item => item.text), ['2026 · ', 'Nikon', ' · 35mm']);
  assert.equal(paints[0].font, source.font);
  assert.equal(paints[2].font, source.font);
  assert.match(paints[1].font, /^700 .* Consolas/);
  assert.equal(elements[0].sizeFitted, true);
  close(elements[0].fittedSize!, 100 * size(paints[1].font) / 20);
  close(elements[0].box.width * frame.width, 50);

  const moved = render([source], edit, { camera: { x: 1, y: 1 } });
  assert.deepEqual(moved.paints.map(item => item.text), ['2026', 'Nikon', '35mm']);
  close((moved.elements[0].box.x + moved.elements[0].box.width) * frame.width, footer.x + footer.width);
  close((moved.elements[0].box.y + moved.elements[0].box.height) * frame.height, footer.y + footer.height);
  const appliedClip = moved.paints[1].clip!;
  assert.ok(appliedClip.x >= footer.x && appliedClip.y >= footer.y);
  assert.ok(appliedClip.x + appliedClip.width <= footer.x + footer.width && appliedClip.y + appliedClip.height <= footer.y + footer.height);
});

test('wrapped repeated text keeps all fragments and the same normalized box after reopening saved style and position', () => {
  const row = frameTextRow({ film: 'Portra Portra Portra' }, ['film']);
  const lines = [150, 174, 198].map(y => ({ ...line(row, y, '500 18px Georgia', 'right'), text: 'Portra' }));
  const edit: Edit = { captionFont: 'serif', frameDesign: { decorationStyles: { film: { size: 150, weight: 400, font: 'sans' } } } };
  const positions = { film: { x: .2, y: .65 } };
  const initial = render(lines, edit, positions);
  const reopened = render(lines, JSON.parse(JSON.stringify(edit)), positions);
  assert.deepEqual(reopened, initial);
  assert.deepEqual(initial.paints.map(paint => paint.text), ['Portra', 'Portra', 'Portra']);
  assert.ok(initial.paints[0].y < initial.paints[1].y && initial.paints[1].y < initial.paints[2].y);
  assert.ok(initial.paints.every(paint => paint.font.startsWith('400 ')));
  const { box } = initial.elements[0];
  close(box.x * frame.width, footer.x + (footer.width - box.width * frame.width) * .2);
  close(box.y * frame.height, footer.y + (footer.height - box.height * frame.height) * .65);
});

test('only the styled row resizes between neighboring rows, and reports the painted size when vertical space is limited', () => {
  const camera = line(frameTextRow({ camera: 'FM2' }, ['camera']), 150, '20px system-ui');
  const caption = line(frameTextRow({ caption: '빛' }, ['caption']), 177, '20px system-ui');
  const author = line(frameTextRow({ author: '작가' }, ['author']), 200, '20px system-ui');
  const { paints, elements } = render([camera, caption, author], { frameDesign: {
    decorationStyles: { caption: { size: 200, weight: 700 } },
  } });
  assert.equal(paints[0], camera);
  assert.equal(paints[2], author);
  const [before, styled, after] = elements;
  assert.ok(before.box.y + before.box.height <= styled.box.y + 1e-8);
  assert.ok(styled.box.y + styled.box.height <= after.box.y + 1e-8);
  assert.equal(styled.sizeFitted, true);
  close(styled.fittedSize!, 100 * size(paints[1].font) / 20);
  assert.ok(styled.fittedSize! > 100 && styled.fittedSize! < 200);
});

test('mixed inline styles remove only the separators adjacent to a separately positioned role', () => {
  const row = frameTextRow({ dateTime: '2026', camera: 'Nikon', lens: '35mm', film: 'Portra' },
    ['dateTime', 'camera', 'lens', 'film']);
  const { paints, elements } = render([line(row, 180)], { frameDesign: {
    decorationStyles: { camera: { size: 150, font: 'mono' }, film: { size: 50, weight: 700 } },
  } }, { camera: { x: .8, y: .8 } });
  assert.deepEqual(paints.map(item => item.text), ['2026', 'Nikon', '35mm · ', 'Portra']);
  assert.deepEqual(elements.map(({ id, textStyle }) => ({ id, textStyle })), [
    { id: 'camera', textStyle: { font: 'mono', weight: 400 } },
    { id: 'film', textStyle: { font: 'sans', weight: 700 } },
  ]);
  close(size(paints[3].font), 10);
});
