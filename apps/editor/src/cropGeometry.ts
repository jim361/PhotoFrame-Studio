import { compositionOf, orientedSize, withComposition, withNativeCrop } from './nativeComposition.ts';
import type { NativeComposition, NativePoint, NativeSettings } from './nativeSettings';

export type Grip = 'nw'|'n'|'ne'|'w'|'move'|'e'|'sw'|'s'|'se';
type Rect = NativeComposition['crop'];
type Size = { width: number; height: number };
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

// The stored rectangle precedes the output flips. This mapping is its own inverse.
export function displayRect(r: Rect, c: NativeComposition): Rect {
  return {
    x0: c.flipX ? 1 - r.x1 : r.x0, x1: c.flipX ? 1 - r.x0 : r.x1,
    y0: c.flipY ? 1 - r.y1 : r.y0, y1: c.flipY ? 1 - r.y0 : r.y1,
  };
}

export function dragCrop(base: NativeSettings, source: Size, grip: Grip, delta: NativePoint, locked: boolean) {
  const c = compositionOf(base);
  const r = displayRect(c.crop, c);
  const size = orientedSize(base, source.width, source.height);
  const w = r.x1 - r.x0, h = r.y1 - r.y0;
  const dx = delta.x, dy = delta.y;
  if ((!dx && !dy) || !Number.isFinite(dx) || !Number.isFinite(dy)) return base;
  if (grip === 'move') {
    const x = clamp(dx, -r.x0, 1 - r.x1), y = clamp(dy, -r.y0, 1 - r.y1);
    r.x0 += x; r.x1 += x; r.y0 += y; r.y1 += y;
  } else {
    const x = grip.includes('w') ? -1 : grip.includes('e') ? 1 : 0;
    const y = grip.includes('n') ? -1 : grip.includes('s') ? 1 : 0;
    // Corners keep the opposite corner fixed. Edges keep the opposite midpoint fixed.
    const maxW = x < 0 ? r.x1 : x > 0 ? 1 - r.x0 : w + 2 * Math.min(r.x0, 1 - r.x1);
    const maxH = y < 0 ? r.y1 : y > 0 ? 1 - r.y0 : h + 2 * Math.min(r.y0, 1 - r.y1);
    let dw = clamp(w + x * dx, 1 / size.width, maxW) - w;
    let dh = clamp(h + y * dy, 1 / size.height, maxH) - h;
    if (locked) {
      // Project the cursor onto the diagonal in display pixels, not normalized units.
      const wx = w * size.width, hy = h * size.height;
      const t = (x * dx * size.width * wx + y * dy * size.height * hy)
        / ((x ? wx * wx : 0) + (y ? hy * hy : 0));
      const scale = clamp(1 + t, Math.max(1 / wx, 1 / hy), Math.min(maxW / w, maxH / h));
      dw = w * (scale - 1); dh = h * (scale - 1);
    }
    if (x <= 0) r.x0 -= x ? dw : dw / 2;
    if (x >= 0) r.x1 += x ? dw : dw / 2;
    if (y <= 0) r.y0 -= y ? dh : dh / 2;
    if (y >= 0) r.y1 += y ? dh : dh / 2;
  }
  const crop = displayRect(r, c);
  for (const k of ['x0','x1','y0','y1'] as const) crop[k] = clamp(crop[k], 0, 1);
  return withNativeCrop(base, crop, source.width, source.height);
}

// Horizontal or vertical, drawn in either direction. A single reflection reverses rotation.
export function lineAngle(c: NativeComposition, size: Size, a: NativePoint, b: NativePoint) {
  const dx = (b.x - a.x) * size.width, dy = (b.y - a.y) * size.height;
  if (!Number.isFinite(dx + dy) || !Math.hypot(dx, dy)) return;
  const tilt = (Math.atan2(dy, dx) * 180 / Math.PI + 225) % 90 - 45;
  const next = (c.angle ?? 0) + (c.flipX === c.flipY ? -tilt : tilt);
  if (Math.abs(next) <= 45 + 1e-8) return Math.round(next * 100) / 100;
}

// The preview includes 90-degree orientation and the photo's edits. The remaining
// geometry runs interactively in CSS, with the same origin and denominator as perspectivePoint.
export function cropSource(value: NativeSettings) {
  return withComposition(value, { rotation: compositionOf(value).rotation, flipX: false, flipY: false,
    crop: { x0: 0, y0: 0, x1: 1, y1: 1 } });
}

export function cropTransform(c: NativeComposition, longEdge: number) {
  const k = 2 / (100 * Math.max(1, longEdge));
  const px = (c.perspective?.horizontal ?? 0) * k, py = (c.perspective?.vertical ?? 0) * k;
  return 'scale(' + (c.flipX ? -1 : 1) + ',' + (c.flipY ? -1 : 1) + ') rotate(' + (c.angle ?? 0)
    + 'deg) matrix3d(1,0,0,' + px + ',0,1,0,' + py + ',0,0,1,0,0,0,0,1)';
}
