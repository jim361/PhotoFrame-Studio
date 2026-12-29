import assert from 'node:assert/strict';
import test from 'node:test';
import { frameLayoutPresets, shapingKey, solveFrameLayout } from '../../src/frame-ui/frameLayoutSolver.ts';
import type { FontMetricsProvider, FontMetricsSnapshot, LayoutInput, LayoutPlan, Rect, Role, ShapedLine,
  ShapingRequest, TemplateSpec, TextPlacement, TextRole } from '../../src/frame-ui/frameLayoutSolver.ts';

const ids = ['exif-bar', 'split-signature', 'gallery', 'instant', 'white'] as const;
type Id = typeof ids[number];
const longLens = '초장초점'.repeat(50);
const baseContent = { camera: 'X-T50', lens: 'XF 33', settings: 'ISO125 · 1/100 · f/8 · 33mm', dateTime: '2024.09.07',
  filmName: 'Portra', caption: '제주의 오후', author: '@lake' };
const grids: Record<Id, Role[][]> = {
  'exif-bar': [['camera', 'caption', 'logo'], ['lens', 'filmName', 'author'], ['settings', 'dateTime', 'filmCode']],
  'split-signature': [['settings', 'caption', 'camera'], ['dateTime', 'logo', 'lens'], ['filmCode', 'filmName', 'author']],
  gallery: [['camera', 'caption', 'logo'], ['lens', 'author', 'filmName'], ['settings', 'dateTime', 'filmCode']],
  instant: [['camera', 'caption', 'logo'], ['lens', 'author', 'filmName'], ['settings', 'dateTime', 'filmCode']],
  white: [['camera', 'caption', 'logo'], ['lens', 'author', 'filmName'], ['settings', 'dateTime', 'filmCode']],
};
const defaults = { 'exif-bar': true, 'split-signature': true, gallery: false, instant: true, white: false };
const fixture = (id: keyof typeof frameLayoutPresets, width: number, height: number): LayoutInput => ({
  template: frameLayoutPresets[id], photo: { width, height }, marginScale: 1, fontScale: 1,
  content: { ...baseContent }, fontByRole: { lens: 'fixture-cjk-v1/latin-v2' },
  film: { stock_code: '5219', frame_number: '007', user_override_visible: null }, logo: { key: 'fixture-mark', aspect: 2.5 },
});

const segmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' });
function shape(req: Readonly<ShapingRequest>): ShapedLine {
  const clusters = Array.from(segmenter.segment(req.text), part => part.segment);
  const tracking = Math.max(0, clusters.length - 1) * req.trackingEm;
  const advanceEm = clusters.reduce((width, cluster) => width + (/^\p{ASCII}+$/u.test(cluster) ? .52 : 1), tracking);
  const wideInk = req.fontKey.startsWith('fixture-cjk');
  return { runKey: shapingKey(req), advanceEm, inkLeftEm: wideInk ? -.16 : 0, inkRightEm: advanceEm + (wideInk ? .07 : 0),
    ascentEm: wideInk ? .93 : .7, descentEm: wideInk ? .27 : .2 };
}
function solve(input: LayoutInput, metrics: FontMetricsProvider | FontMetricsSnapshot = shape) {
  const result = solveFrameLayout(input, metrics);
  assert.ok(result.ok, JSON.stringify(result.ok ? undefined : result));
  return result.plan;
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function deterministic(input: LayoutInput) {
  const runs: Record<string, ShapedLine> = {};
  freeze(input);
  const plan = solve(input, req => (runs[shapingKey(req)] = shape(req)));
  const snapshot = freeze({ revision: 'fixture-1', byShapingKey: runs });
  assert.deepEqual(solve(input, snapshot), plan);
  assert.deepEqual(solve(input, snapshot), plan);
  const clone: LayoutInput = JSON.parse(JSON.stringify(input));
  clone.content = Object.fromEntries(Object.entries(clone.content).reverse());
  clone.template.text = Object.fromEntries(Object.entries(clone.template.text).reverse());
  assert.deepEqual(solve(clone, JSON.parse(JSON.stringify(snapshot))), plan);
  return plan;
}

function near(actual: number, expected: number, scale = 1) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) / scale <= 1e-9, `${actual} != ${expected}`);
}
const rectKeys = ['x', 'y', 'width', 'height'] as const;
function contained(inner: Rect, outer: Rect, eps: number) {
  assert.ok(rectKeys.every(key => Number.isFinite(inner[key])) && inner.width >= 0 && inner.height >= 0);
  assert.ok(inner.x >= outer.x - eps && inner.y >= outer.y - eps && inner.x + inner.width <= outer.x + outer.width + eps
    && inner.y + inner.height <= outer.y + outer.height + eps, JSON.stringify({ inner, outer }));
}
function disjoint(a: Rect, b: Rect, eps: number) {
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  assert.ok(overlapX <= eps || overlapY <= eps, JSON.stringify({ a, b }));
}
function line(plan: LayoutPlan, role: TextRole): TextPlacement {
  const values = plan.text.filter(p => p.role === role);
  assert.equal(values.length, 1, role);
  return values[0];
}

test('capture block reuses the vacant camera and lens cells without moving unrelated text or photo geometry', () => {
  const members = ['camera', 'lens', 'filmName'];
  for (const id of [...ids, 'magazine'] as const) {
    const input = fixture(id, 1100, 740);
    input.film.user_override_visible = true;
    input.positionByRole = { caption: { x: .2, y: .8 }, author: { x: .7, y: .4 }, camera: { x: .9, y: 0 } };
    const before = solve(input);
    const after = deterministic({ ...input, captureBlock: { separator: true, logoHeightS: .068 } });
    assert.deepEqual([after.canvas, after.photoRect, after.photoWindow, after.textSafeRects],
      [before.canvas, before.photoRect, before.photoWindow, before.textSafeRects], id);
    assert.deepEqual(after.text.filter(line => !members.includes(line.role)), before.text.filter(line => !members.includes(line.role)), id);
    const camera = before.slots.camera!, lens = before.slots.lens!;
    const area = { ...camera, height: lens.y + lens.height - camera.y };
    const { bounds, divider } = after.captureBlock!;
    assert.ok(divider, id);
    contained(bounds, area, 1e-8);
    const logo = after.logo!.ink;
    near(logo.width / logo.height, input.logo!.aspect);
    assert.ok(logo.x + logo.width < divider.x);
    const rows = after.text.filter(line => members.includes(line.role));
    assert.deepEqual(rows.map(line => line.role), members, id);
    assert.ok(rows.every(row => row.block.x > divider.x + divider.width && row.anchor.x === 'left'));
    assert.ok(rows[0].ink.y + rows[0].ink.height < rows[1].ink.y && rows[1].ink.y + rows[1].ink.height < rows[2].ink.y, id);
    for (const role of ['caption', 'author', 'settings', 'dateTime', 'filmCode'] as const)
      disjoint(bounds, line(after, role).ink, 1e-8);
  }
});

test('capture block omits empty rows, reserve and optional separator', () => {
  const input = fixture('split-signature', 1000, 730);
  input.content = { camera: 'Camera', filmName: 'Film' };
  const enabled = { ...input, captureBlock: { separator: true } };
  const two = solve(enabled), three = solve({ ...enabled, content: { ...input.content, lens: 'Lens' } });
  assert.deepEqual(two.text.filter(line => line.role !== 'filmCode').map(line => line.role), ['camera', 'filmName']);
  assert.ok(two.captureBlock!.bounds.height < three.captureBlock!.bounds.height);
  assert.ok(two.captureBlock!.divider);
  const noDivider = solve({ ...enabled, captureBlock: { separator: false } });
  assert.equal(noDivider.captureBlock?.divider, undefined);
  assert.ok(line(noDivider, 'filmName').x < line(two, 'filmName').x);
  const noLogo = solve({ ...enabled, logo: undefined });
  assert.equal(noLogo.slots.logo, undefined);
  assert.equal(noLogo.captureBlock?.divider, undefined);
  near(line(noLogo, 'camera').block.x, two.captureBlock!.bounds.x);
  const noText = solve({ ...enabled, content: {} });
  assert.equal(noText.captureBlock?.divider, undefined);
  assert.deepEqual(noText.captureBlock?.bounds, noText.logo?.ink);
  assert.equal(solve({ ...enabled, content: {}, logo: undefined }).captureBlock, undefined);
});

test('capture block honors 50–200 percent logo requests when the existing cells have room', () => {
  const input = fixture('gallery', 1400, 1000);
  const before = solve(input);
  for (const percent of [50, 100, 200]) {
    const height = input.template.logo!.maxHeightS * percent / 100;
    const grouped = solve({ ...input, captureBlock: { separator: true, logoHeightS: height } });
    near(grouped.logo!.ink.height, height * 1000);
    near(grouped.logo!.ink.width / grouped.logo!.ink.height, input.logo!.aspect);
    assert.deepEqual(grouped.canvas, before.canvas);
  }
});

test('fixed capture blocks report neighboring text that limits the fit and a fully blocked area', () => {
  const input = fixture('magazine', 800, 1200);
  input.content = { filmName: 'M'.repeat(50) };
  input.logo = undefined;
  input.captureBlock = { heightPercent: 90, separator: false };
  const area = { x: 0, y: 0, width: 800, height: 1200 };
  const occupied = { ...area, x: 300, width: 200 };
  const clear = solveFrameLayout(input, shape, () => ({ area, occupied: [] }));
  assert.ok(clear.ok);
  assert.equal(clear.plan.captureBlock!.fitLimit, undefined);
  const tight = solveFrameLayout(input, shape, () => ({ area, occupied: [occupied] }));
  assert.ok(tight.ok);
  near(tight.plan.captureBlock!.bounds.height, 1080);
  assert.equal(tight.plan.captureBlock!.fitLimit, 'neighbors');
  assert.ok(line(tight.plan, 'filmName').sizeFitted);
  disjoint(line(tight.plan, 'filmName').ink, occupied, 1e-8);
  const blocked = solveFrameLayout(input, shape, () => ({ area, occupied: [area] }));
  assert.deepEqual(blocked, { ok: false, reason: 'NoSpace', role: 'camera', captureBlock: true });
});

function common(input: LayoutInput, plan: LayoutPlan, visible: boolean) {
  const short = Math.min(input.photo.width, input.photo.height), eps = short * 1e-9;
  const canvas = { ...plan.canvas, x: 0, y: 0 };
  contained(plan.photoWindow, canvas, eps);
  contained(plan.photoRect, plan.photoWindow, eps);
  near((plan.photoRect.width / short) * (input.photo.height / short),
    (plan.photoRect.height / short) * (input.photo.width / short));
  const expected = { ...input.content, ...(visible && { filmCode: '5219 · 007' }) };
  assert.equal(plan.text.length, Object.keys(expected).length);
  for (const [role, value] of Object.entries(expected)) {
    const p = line(plan, role as TextRole);
    assert.equal(p.text, value);
    assert.equal(p.lineIndex, 0);
    assert.ok(p.fontSize > 0);
    assert.equal(p.runKey, shapingKey({ text: p.text, fontKey: p.fontKey, weight: p.weight, trackingEm: p.trackingEm }));
    assert.deepEqual(p.slot, plan.slots[p.role]);
    const m = shape({ text: p.text, fontKey: p.fontKey, weight: p.weight, trackingEm: p.trackingEm });
    near(p.ink.x, p.x + m.inkLeftEm * p.fontSize, short);
    near(p.ink.y, p.baselineY - m.ascentEm * p.fontSize, short);
    near(p.ink.width, (m.inkRightEm - m.inkLeftEm) * p.fontSize, short);
    near(p.ink.height, (m.ascentEm + m.descentEm) * p.fontSize, short);
    assert.ok(p.ink.height > 0 && p.ink.width > 0);
    contained(p.ink, p.slot, eps);
  }
  assert.equal(plan.logo?.key, input.logo!.key);
  assert.ok(plan.logo!.ink.width > 0 && plan.logo!.ink.height > 0);
  contained(plan.logo!.ink, plan.slots.logo!, eps);
  const boxes = [plan.photoRect, plan.logo!.ink, ...plan.text.map(p => p.ink)];
  for (let i = 0; i < boxes.length; i++) for (const b of boxes.slice(i + 1)) disjoint(boxes[i], b, eps);
  const safe = plan.textSafeRects.footer;
  contained(safe, canvas, eps);
  for (const box of Object.values(plan.slots)) contained(box, safe, eps);
  for (const row of grids[input.template.id as Id]) {
    let baseline: number | undefined;
    for (const [col, role] of row.entries()) {
      const box = plan.slots[role]!;
      if (col) {
        const prev = plan.slots[row[col - 1]]!;
        assert.ok(prev.x + prev.width < box.x);
        near(prev.y, box.y, short);
      }
      if (role === 'logo' || (role === 'filmCode' && !visible)) continue;
      const p = line(plan, role);
      assert.deepEqual(p.anchor, { x: ['left', 'center', 'right'][col], y: 'baseline' });
      if (baseline !== undefined) near(p.baselineY, baseline, short);
      baseline = p.baselineY;
    }
  }
  const column = grids[input.template.id as Id].map(row => plan.slots[row[0]]!);
  assert.ok(column[0].y + column[0].height < column[1].y && column[1].y + column[1].height < column[2].y);
}

function proportional(a: LayoutPlan, b: LayoutPlan, ratio: number, short: number) {
  const compareBox = (big: Rect, small: Rect) => rectKeys.forEach(key => near(big[key], ratio * small[key], short));
  near(a.canvas.width, ratio * b.canvas.width, short);
  near(a.canvas.height, ratio * b.canvas.height, short);
  compareBox(a.photoWindow, b.photoWindow);
  compareBox(a.photoRect, b.photoRect);
  for (const [key, box] of Object.entries(a.textSafeRects)) compareBox(box, b.textSafeRects[key]);
  for (const [role, box] of Object.entries(a.slots)) compareBox(box, b.slots[role as Role]!);
  compareBox(a.logo!.ink, b.logo!.ink);
  assert.equal(a.logo!.opacity, b.logo!.opacity);
  assert.equal(a.text.length, b.text.length);
  for (const [i, p] of a.text.entries()) {
    const q = b.text[i];
    for (const key of ['text', 'role', 'lineIndex', 'runKey', 'fontKey', 'weight', 'opacity', 'trackingEm'] as const) {
      assert.equal(p[key], q[key]);
    }
    assert.deepEqual(p.anchor, q.anchor);
    for (const key of ['x', 'y', 'baselineY', 'fontSize'] as const) near(p[key], ratio * q[key], short);
    near(p.trackingEm * p.fontSize, ratio * q.trackingEm * q.fontSize, short);
    compareBox(p.ink, q.ink);
  }
}

function presetGeometry(id: Id, input: LayoutInput, plan: LayoutPlan) {
  const { width, height } = input.photo, s = Math.min(width, height);
  const bottom = { 'exif-bar': .14, 'split-signature': .16, gallery: .20, white: .06, instant: .20 }[id] * s;
  if (id === 'instant') {
    near(plan.canvas.width, 1.12 * s, s);
    near(plan.canvas.height, 1.12 * s * 86 / 54, s);
    const p = plan.photoWindow, image = plan.photoRect;
    near(p.x, .06 * s, s); near(p.y, .07 * s, s);
    near(plan.canvas.height - p.y - p.height, bottom, s);
    near(plan.canvas.width - p.x - p.width, .06 * s, s);
    const k = Math.min(1, p.width / width, p.height / height);
    near(image.width, width * k, s); near(image.height, height * k, s);
    near(image.x + image.width / 2, p.x + p.width / 2, s);
    near(image.y + image.height / 2, p.y + p.height / 2, s);
    assert.equal(line(plan, 'filmCode').opacity, .42);
  } else {
    const pad = (id === 'gallery' ? .12 : id === 'white' ? .06 : 0) * s;
    const expected = { x: pad, y: pad, width, height };
    for (const key of rectKeys) near(plan.photoRect[key], expected[key], s);
    assert.deepEqual(plan.photoRect, plan.photoWindow);
    near(plan.canvas.width, width + 2 * pad, s);
    near(plan.canvas.height, height + pad + bottom, s);
    if (id === 'gallery') for (const role of ['caption', 'author'] as const) {
      const p = line(plan, role);
      near(p.ink.x + p.ink.width / 2, p.slot.x + p.slot.width / 2, s);
    }
    if (id === 'split-signature') for (const role of ['camera', 'lens'] as const) {
      const p = line(plan, role);
      near(p.ink.x + p.ink.width, p.slot.x + p.slot.width, s);
    }
  }
}

for (const id of ids) {
  for (const condition of ['L', 'P', 'V', 'X'] as const) {
    test(`${id} / ${condition}`, () => {
      if (condition === 'X') {
        assert.equal(longLens.length, 200);
        for (const [w, h] of [[6000, 4000], [4000, 6000], [800, 1200]]) {
          const base = fixture(id, w, h);
          base.content.lens = longLens;
          base.film.user_override_visible = true;
          const enlarged = { ...base, fontScaleByRole: { lens: 1.75, camera: 1 } };
          const before = solve(base), plan = deterministic(enlarged);
          common(enlarged, plan, true);
          presetGeometry(id, enlarged, plan);
          assert.deepEqual(plan.slots, before.slots);
          assert.deepEqual(line(plan, 'camera'), line(before, 'camera'));
          const lens = line(plan, 'lens');
          assert.ok(lens.fontSize < Math.min(w, h) * .02);
          // The thin white footer can height-fit the entire baseline row after fitting its lens width.
          const row = grids[id].find(row => row.includes('lens'))!;
          const peers = plan.text.filter(p => row.includes(p.role)).map(p => {
            const m = shape(p);
            const spec = base.template.text[p.role as keyof typeof baseContent]!;
            const target = Math.min(w, h) * spec.baseRatio * (p.role === 'lens' ? 1.75 : 1);
            const size = Math.min(target, p.slot.width / (Math.max(m.advanceEm, m.inkRightEm) - Math.min(0, m.inkLeftEm)));
            return { role: p.role, above: m.ascentEm * size, below: m.descentEm * size, size };
          });
          const rowHeight = Math.max(...peers.map(p => p.above)) + Math.max(...peers.map(p => p.below));
          near(lens.fontSize, peers.find(p => p.role === 'lens')!.size * Math.min(1, lens.slot.height / rowHeight), Math.min(w, h));
          if (id === 'exif-bar') {
            near(lens.ink.width, lens.slot.width, Math.min(w, h));
            for (const role of Object.keys(baseContent) as (keyof typeof baseContent)[]) {
              if (role !== 'lens') near(line(plan, role).fontSize, base.template.text[role]!.baseRatio * Math.min(w, h), Math.min(w, h));
            }
          }
          const scaled = { ...enlarged, photo: { width: w / 5, height: h / 5 } };
          proportional(plan, solve(scaled), 5, Math.min(w, h));
          if (id === 'white') {
            const off = { ...enlarged, film: { ...base.film, user_override_visible: false } };
            assert.deepEqual(solve(off), solve({ ...enlarged, film: { ...base.film, user_override_visible: null } }));
            assert.equal(solve(off).text.some(p => p.role === 'filmCode'), false);
          }
        }
      } else {
        const [w, h] = condition === 'L' ? [6000, 4000] : condition === 'P' ? [4000, 6000] : [800, 1200];
        const input = fixture(id, w, h), plan = deterministic(input);
        common(input, plan, defaults[id]);
        presetGeometry(id, input, plan);
        if (condition === 'V') proportional(solve(fixture(id, 4000, 6000)), plan, 5, 4000);
        else proportional(plan, solve(fixture(id, w / 5, h / 5)), 5, Math.min(w, h));
      }
    });
  }
}

test('magazine defaults keep the photo full bleed, with a large top title and a bottom byline', () => {
  for (const [width, height] of [[6000, 4000], [4000, 6000], [810, 799]]) {
    const input = { ...fixture('magazine', width, height), logo: undefined,
      content: { caption: baseContent.caption, author: baseContent.author } };
    const plan = deterministic(input);
    assert.deepEqual(plan.canvas, input.photo);
    assert.deepEqual(plan.photoRect, { x: 0, y: 0, width, height });
    assert.deepEqual(plan.photoWindow, plan.photoRect);
    assert.deepEqual(plan.text.map(p => p.role), ['caption', 'author']);
    assert.equal(plan.logo, undefined);
    const title = line(plan, 'caption'), author = line(plan, 'author');
    assert.ok(title.fontSize > 3 * author.fontSize);
    assert.ok(title.slot.y + title.slot.height < height * .25);
    assert.ok(author.slot.y > height * .85);
    contained(plan.textSafeRects.overlay, plan.photoRect, 1e-8);
    for (const p of [title, author]) {
      assert.deepEqual(p.slot, plan.slots[p.role]);
      contained(p.slot, plan.textSafeRects.overlay, 1e-8);
      contained(p.block, p.slot, 1e-8);
    }
    assert.deepEqual(solve({ ...input, marginScale: 2, sideOverrideS: { top: .1, bottom: .2 } }), plan);
  }
});

test('magazine places selected capture text, logo, and film code in separate overlay cells', () => {
  const input = fixture('magazine', 4000, 6000);
  const base = solve({ ...input, content: { caption: baseContent.caption, author: baseContent.author }, logo: undefined });
  const selected = { ...input, film: { ...input.film, user_override_visible: true } };
  const plan = solve(selected);
  assert.deepEqual(plan.slots, base.slots);
  assert.deepEqual(line(plan, 'caption'), line(base, 'caption'));
  assert.deepEqual(line(plan, 'author'), line(base, 'author'));
  assert.equal(line(plan, 'filmCode').text, '5219 · 007');
  assert.equal(plan.logo?.key, input.logo!.key);
  near(plan.logo!.ink.width / plan.logo!.ink.height, input.logo!.aspect);
  contained(plan.logo!.ink, plan.slots.logo!, 1e-8);
  for (const [role, value] of Object.entries(input.content)) assert.equal(line(plan, role as TextRole).text, value);
  for (const p of plan.text) {
    assert.deepEqual(p.slot, plan.slots[p.role]);
    contained(p.block, p.slot, 1e-8);
  }
  const cells = Object.values(plan.slots);
  for (const [i, cell] of cells.entries()) {
    contained(cell, plan.textSafeRects.overlay, 1e-8);
    for (const other of cells.slice(i + 1)) disjoint(cell, other, 1e-8);
  }
  proportional(plan, solve({ ...selected, photo: { width: 800, height: 1200 } }), 5, 4000);
});

test('magazine fits title ink by width and multiline blocks by height inside its original cell', () => {
  const input = { ...fixture('magazine', 1000, 1000), logo: undefined,
    content: { caption: '잡지 표지'.repeat(20) }, fontScaleByRole: { caption: 2 },
    fontByRole: { caption: 'fixture-cjk-title' } };
  const wide = line(solve(input), 'caption');
  assert.equal(wide.sizeFitted, true);
  near(wide.block.width, wide.slot.width);
  contained(wide.ink, wide.block, 1e-8);

  const tall = solve({ ...input, content: { caption: '빛\n\n밤\n별' } }).text;
  assert.deepEqual(tall.map(p => p.lineIndex), [0, 2, 3]);
  near(tall[0].block.height, wide.slot.height);
  near(tall[1].baselineY - tall[0].baselineY, 2 * (tall[2].baselineY - tall[1].baselineY));
  for (const p of tall) {
    assert.equal(p.sizeFitted, true);
    assert.deepEqual(p.slot, wide.slot);
    assert.deepEqual(p.block, tall[0].block);
    contained(p.block, p.slot, 1e-8);
    contained(p.ink, p.block, 1e-8);
  }
});

function single(id: Id = 'exif-bar'): LayoutInput {
  const input = fixture(id, 4000, 4000);
  input.template = structuredClone(input.template);
  input.content = { caption: 'A' };
  input.film.user_override_visible = false;
  delete input.logo;
  return input;
}

test('width fits the union of advance and signed ink, then anchors the run origin', () => {
  const input = single(), t = input.template;
  t.text.caption!.baseRatio = .02;
  input.fontScale = 1.5;
  input.sideOverrideS = { bottom: 1 };
  t.grids = { footer: { ...t.grids.footer, safeInsetS: { top: 0, left: 0, right: 0, bottom: 0 }, colGapS: 0,
    colWeights: [1850, 300, 1850] } };
  const run = { ...shape({ text: 'A', fontKey: 'sans', weight: 600, trackingEm: 0 }), advanceEm: 3,
    inkLeftEm: -.25, inkRightEm: 3.75, ascentEm: .9, descentEm: .35 };
  for (const [align, factor] of [['left', 0], ['center', .5], ['right', 1]] as const) {
    t.text.caption!.anchor = { x: align, y: 'middle' };
    for (const [widthEm, expectedSize] of [[4, 75], [250 / 120, 120]]) {
      const m = { ...run, advanceEm: widthEm - .5, inkRightEm: widthEm - .25 };
      const p = line(solve(input, () => m), 'caption');
      near(p.slot.width, 300);
      near(p.fontSize, expectedSize);
      assert.equal(p.sizeFitted, expectedSize < 120 ? true : undefined);
      near(p.x, p.slot.x + (300 - expectedSize * widthEm) * factor + expectedSize * .25);
      near(p.ink.y + p.ink.height / 2, p.slot.y + p.slot.height / 2);
    }
  }
});

test('row height uses the largest ascent and descent after width fitting; explicit positions leave the shared baseline', () => {
  const input = single();
  input.content = { camera: 'A', caption: 'g' };
  const t = input.template;
  t.text.camera!.baseRatio = t.text.caption!.baseRatio = .02;
  t.grids = { footer: { ...t.grids.footer, safeInsetS: { top: 0, right: 0, bottom: 0, left: 0 }, rowGapS: 0 } };
  input.sideOverrideS = { bottom: .03 }; // Three 40px rows. Unfitted font size is 80px.
  const metrics = (r: ShapingRequest) => ({ ...shape(r), ascentEm: r.text === 'A' ? 1 : .25, descentEm: r.text === 'A' ? .1 : .5 });
  const plan = solve(input, metrics), a = line(plan, 'camera'), g = line(plan, 'caption');
  near(a.fontSize, 40 / 1.5);
  near(g.fontSize, a.fontSize);
  assert.equal(a.sizeFitted, true);
  assert.equal(g.sizeFitted, true);
  near(g.baselineY, a.slot.y + 40 / 1.5);
  near(g.baselineY, a.baselineY);
  for (const n of [0, .5, 1]) {
    input.positionByRole = { caption: { x: n, y: n } };
    const moved = solve(input, metrics), caption = line(moved, 'caption');
    near(line(moved, 'camera').fontSize, 40 / 1.1);
    near(caption.fontSize, 40 / .75);
    near(caption.ink.x, caption.slot.x + (caption.slot.width - caption.ink.width) * n);
    contained(caption.ink, caption.slot, 1e-8);
    disjoint(caption.ink, line(moved, 'camera').ink, 1e-8);
  }
  // A new drag changes position only. The other member of this tightly fitted row stays put.
  input.positionByRole = { caption: { x: 1, y: 0, keepRowSize: true } };
  const dragged = solve(input, metrics);
  near(line(dragged, 'caption').fontSize, g.fontSize);
  near(line(dragged, 'caption').block.y, g.slot.y);
  assert.deepEqual(line(dragged, 'camera'), a);
  t.text.caption!.anchor.y = 'middle';
  delete input.positionByRole;
  const middle = line(solve(input, metrics), 'caption');
  near(middle.ink.y + middle.ink.height / 2, middle.slot.y + middle.slot.height / 2);
  near(line(solve(input, metrics), 'camera').fontSize, 40 / 1.1);
});

test('R1/R2 explicit equal band and reversible role overrides preserve geometric anchors', () => {
  const input = single();
  input.photo = { width: 3000, height: 1000 };
  const auto = solve(input);
  assert.deepEqual(solve({ ...input, sideOverrideS: { bottom: .14 } }), auto);
  near(line(solve({ ...input, sideOverrideS: { bottom: .15 } }), 'caption').fontSize, line(auto, 'caption').fontSize);
  const split = single('split-signature');
  split.photo = { width: 1000, height: 600 };
  split.content = { camera: 'AAAA', lens: 'BBBBBBBB' };
  const before = solve(split);
  split.fontScaleByRole = { lens: 1.75 };
  const large = solve(split);
  assert.deepEqual(large.slots, before.slots);
  assert.ok(line(large, 'lens').fontSize > line(before, 'lens').fontSize);
  for (const p of [before, large]) disjoint(line(p, 'camera').ink, line(p, 'lens').ink, 1e-8);
  split.fontScaleByRole.lens = 1;
  assert.deepEqual(solve(split), before);
});

test('R3 zero, overrides and relative scales preserve explicit values and report the affected role', () => {
  const input = single('white');
  input.marginScale = 2;
  input.fontScale = 1.5;
  input.fontScaleByRole = { caption: 1 };
  input.sideOverrideS = { bottom: 1, left: 0, right: .4 };
  const p = solve(input);
  assert.deepEqual(p.photoWindow, { x: 0, y: 480, width: 4000, height: 4000 });
  near(p.canvas.width, 5600);
  near(p.canvas.height, 8480);
  near(line(p, 'caption').fontSize, .028 * 4000);
  input.sideOverrideS.bottom = 0;
  assert.deepEqual(solveFrameLayout(input, shape), { ok: false, reason: 'NoSpace', role: 'caption' });
  input.content.caption = '  \n ';
  const empty = solve(input, () => assert.fail('empty content must not be shaped'));
  assert.equal(empty.text.length, 0);
  near(empty.canvas.height, 4480);
  input.logo = { key: 'brand', aspect: 2 };
  assert.deepEqual(solveFrameLayout(input, shape), { ok: false, reason: 'NoSpace', role: 'logo' });
});

test('gallery grows once for a multiline block; explicit blank lines retain their line index and space', () => {
  const input = single('gallery');
  input.content = { camera: 'A', caption: '빛\r\n\r\n둘' };
  input.sideOverrideS = { bottom: 0 };
  input.fontScaleByRole = { caption: 3 };
  const p = solve(input), lines = p.text.filter(item => item.role === 'caption');
  assert.deepEqual(lines.map(item => [item.lineIndex, item.text]), [[0, '빛'], [2, '둘']]);
  const size = .028 * 4000 * 3, gap = .004 * 4000;
  const rowHeight = 3 * .9 * size + 2 * gap;
  near(p.canvas.height, 4480 + 2 * .01 * 4000 + 2 * .006 * 4000 + 3 * rowHeight, 4000);
  near(lines[0].baselineY, line(p, 'camera').baselineY, 4000);
  near(lines[1].baselineY - lines[0].baselineY, 2 * (.9 * size + gap), 4000);
  for (const l of lines) { near(l.fontSize, size, 4000); contained(l.ink, l.slot, 1e-8); }
  disjoint(lines[0].ink, lines[1].ink, 1e-8);
  const scaled = solve({ ...input, photo: { width: 800, height: 800 } });
  near(p.canvas.height, scaled.canvas.height * 5, 4000);
  assert.deepEqual(p.photoRect, solve(single('gallery')).photoRect);
});

test('R4 film code truth table keeps leading zeros and has no phantom separator or effect on empty slots', () => {
  for (const id of ids) for (const override of [null, true, false]) {
    const input = single(id);
    for (const [stock, number, expected] of [[null, null, ''], [' ', '007', '007'], ['5219', null, '5219'], ['5219', '007', '5219 · 007']] as const) {
      input.film = { stock_code: stock, frame_number: number, user_override_visible: override };
      const p = solve(input);
      const visible = override ?? defaults[id];
      assert.deepEqual(p.text.filter(l => l.role === 'filmCode').map(l => l.text), visible && expected ? [expected] : []);
      const hidden = solve({ ...input, film: { ...input.film, user_override_visible: false } });
      assert.deepEqual(p.slots, hidden.slots);
      assert.deepEqual(line(p, 'caption'), line(hidden, 'caption'));
    }
  }
});

test('R5 fixed 4:5 canvas uses data-defined side grids, shared corner boundaries and spans', () => {
  const input = single('gallery'), t = input.template;
  t.canvas = { mode: 'fixed', aspect: [4, 5], shortSideS: 1 };
  t.bottomSizing = 'declared';
  const footer = t.grids.footer;
  t.grids = { ...t.grids, rail: { ...footer, side: 'left', rowWeights: [1, 1], colWeights: [1] } };
  t.text.camera!.cell = { grid: 'rail', row: 0, col: 0, rowSpan: 2 };
  delete t.text.author;
  t.text.lens!.cell.colSpan = 2;
  input.content = { camera: 'A', caption: 'C', lens: 'L' };
  input.sideOverrideS = { left: .3, right: .05 };
  input.photo = { width: 6000, height: 4000 };
  const p = solve(input);
  near(p.canvas.width, 4000); near(p.canvas.height, 5000);
  near(p.photoWindow.x, 1200); near(p.photoWindow.width, 2600);
  near(p.photoRect.width, 2600);
  contained(line(p, 'camera').ink, p.textSafeRects.rail, 1e-8);
  near(p.slots.camera!.height, p.textSafeRects.rail.height);
  near(p.slots.lens!.x + p.slots.lens!.width, p.slots.caption!.x + p.slots.caption!.width);
  disjoint(p.textSafeRects.rail, p.textSafeRects.footer, 1e-8);
  input.sideOverrideS.left = .4;
  const other = solve(input);
  assert.deepEqual(other.canvas, p.canvas);
  assert.ok(other.photoWindow.width < p.photoWindow.width);
});

test('R6 shaping keeps clusters intact, tracks exactly once and reports missing or invalid runs', () => {
  const input = single();
  input.content = { caption: '한👩‍🔬A' };
  const slot = input.template.text.caption!;
  slot.trackingEm = .4;
  slot.fontKey = 'fixture-cjk-v1/italic-v4';
  const calls: ShapingRequest[] = [];
  const p = line(solve(input, req => { calls.push(req); return shape(req); }), 'caption');
  assert.deepEqual(calls, [{ text: '한👩‍🔬A', weight: 600, trackingEm: .4, fontKey: slot.fontKey }]);
  near(p.ink.width / p.fontSize, 1 + 1 + .52 + 2 * .4 + .16 + .07);
  for (const metrics of [() => undefined, () => ({ ...shape(calls[0]), ascentEm: NaN }), { revision: 'fixed', byShapingKey: {} }]) {
    assert.deepEqual(solveFrameLayout(input, metrics), { ok: false, reason: 'MissingMetrics', role: 'caption' });
  }
  const zero = line(solve(input, req => ({ ...shape(req), inkLeftEm: 0, inkRightEm: 0, advanceEm: 0 })), 'caption');
  assert.ok(Number.isFinite(zero.x) && zero.fontSize > 0);
  near(zero.ink.width, 0);
});

test('invalid inputs, conflicting slot ownership and exhausted fixed windows have distinct reasons', () => {
  const input = single();
  for (const patch of [{ fontScale: NaN }, { marginScale: -1 }, { sideOverrideS: { left: -.2 } },
    { fontScaleByRole: { caption: Infinity } }, { positionByRole: { lens: { x: 2, y: 0 } } }]) {
    assert.deepEqual(solveFrameLayout({ ...input, ...patch }, shape), { ok: false, reason: 'InvalidInput' });
  }
  const optional = { ...input, content: { ...input.content, dateTime: undefined }, positionByRole: { caption: undefined },
    fontByRole: { camera: undefined }, sideOverrideS: { bottom: undefined } };
  assert.deepEqual(solve(optional), solve(JSON.parse(JSON.stringify(optional))));
  for (const mutate of [
    (t: TemplateSpec) => { t.film_code_slot.cell = t.text.caption!.cell; },
    (t: TemplateSpec) => { t.text.camera!.cell.rowSpan = 12; },
    (t: TemplateSpec) => { t.text.camera!.cell.grid = 'missing'; },
    (t: TemplateSpec) => { t.grids = { ...t.grids, other: t.grids.footer }; },
    (t: TemplateSpec) => { t.grids.footer.rowWeights = [0, 1, 1]; },
    (t: TemplateSpec) => { t.moveGroups = [['camera', 'camera']]; },
    (t: TemplateSpec) => { t.bottomSizing = 'growToContent'; delete t.text.lens; t.text.camera!.cell.rowSpan = 2; },
  ]) {
    const template = structuredClone(input.template);
    mutate(template);
    assert.deepEqual(solveFrameLayout({ ...input, template }, shape), { ok: false, reason: 'InvalidSpec' });
  }
  const fixed = single('instant');
  fixed.sideOverrideS = { left: 1.12, right: 0 };
  assert.deepEqual(solveFrameLayout(fixed, shape), { ok: false, reason: 'NoSpace' });
});
