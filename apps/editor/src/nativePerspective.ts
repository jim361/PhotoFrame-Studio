import type { NativeComposition, NativePoint } from './nativeSettings';

export type Perspective = { horizontal: number; vertical: number };
type Size = { width: number; height: number };
type Crop = NativeComposition['crop'];
export const hasPerspective = (c: NativeComposition) => !!c.perspective && (c.perspective.horizontal !== 0 || c.perspective.vertical !== 0);
export function validatePerspective(p: Perspective) {
  if (!p || Object.keys(p).length !== 2 || !['horizontal', 'vertical'].every(k => Object.hasOwn(p, k))
    || ![p.horizontal, p.vertical].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 25))
    throw new Error('원근 강도는 -25부터 25까지의 유한 수치여야 합니다.');
}
function validSize(size: Size) {
  return [size.width, size.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 8192);
}
/** Source and destination both use the oriented image; identity never resamples. */
export function perspectivePoint(p: NativePoint, perspective: Perspective | undefined, size: Size, inverse = false): NativePoint {
  if (!validSize(size) || ![p.x, p.y].every(Number.isFinite)) throw new Error('원근 좌표 또는 사진 크기가 올바르지 않습니다.');
  if (!perspective) return p;
  validatePerspective(perspective);
  if (!perspective.horizontal && !perspective.vertical) return p;
  const longest = Math.max(size.width, size.height), sx = 2 * size.width / longest, sy = 2 * size.height / longest;
  const x = (p.x - .5) * sx, y = (p.y - .5) * sy, sign = inverse ? -1 : 1;
  const d = 1 + sign * (perspective.horizontal / 100 * x + perspective.vertical / 100 * y);
  if (!Number.isFinite(d) || d <= 1e-12) throw new Error('원근 변환의 유효 영역을 벗어났습니다.');
  const q = { x: .5 + x / d / sx, y: .5 + y / d / sy };
  if (![q.x, q.y].every(Number.isFinite)) throw new Error('원근 변환 결과가 유한하지 않습니다.');
  return q;
}

function inverseCorner(p: NativePoint, c: NativeComposition, size: Size) {
  const a = -(c.angle ?? 0) * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const x = p.x - .5, y = p.y - .5;
  return perspectivePoint({ x: .5 + x * cos - y * sin * size.height / size.width,
    y: .5 + x * sin * size.width / size.height + y * cos }, c.perspective, size, true);
}
/** Positive homography denominator makes four corner checks sufficient for the whole rectangle. */
export function validPerspectiveCrop(c: NativeComposition, size: Size, epsilon = 1e-12) {
  const r = c.crop;
  if (!validSize(size) || ![r.x0, r.y0, r.x1, r.y1, c.angle ?? 0].every(Number.isFinite)
    || Math.abs(c.angle ?? 0) > 45 || r.x0 < 0 || r.y0 < 0 || r.x1 > 1 || r.y1 > 1
    || (r.x1 - r.x0) * size.width < 1 - 1e-7 || (r.y1 - r.y0) * size.height < 1 - 1e-7) return false;
  try {
    return [r.x0, r.x1].every(x => [r.y0, r.y1].every(y => {
      const q = inverseCorner({ x, y }, c, size);
      const e = epsilon * Math.max(size.width, size.height);
      return q.x * size.width >= -e && q.x * size.width <= size.width + e
        && q.y * size.height >= -e && q.y * size.height <= size.height + e;
    }));
  } catch { return false; }
}

/** Preserve a valid crop exactly. Otherwise shrink, never expand or silently expose blanks. */
export function fitPerspectiveCrop(c: NativeComposition, size: Size): Crop | undefined {
  if (validPerspectiveCrop(c, size, 1e-14)) return c.crop;
  if (!validSize(size)) return;
  const w = c.crop.x1 - c.crop.x0, h = c.crop.y1 - c.crop.y0;
  if (![w, h].every(n => Number.isFinite(n) && n > 0)) return;
  const centers = [{ x: (c.crop.x0 + c.crop.x1) / 2, y: (c.crop.y0 + c.crop.y1) / 2 }, { x: .5, y: .5 }];
  for (const center of centers) {
    const at = (t: number): Crop => ({ x0: center.x - w * t / 2, x1: center.x + w * t / 2,
      y0: center.y - h * t / 2, y1: center.y + h * t / 2 });
    let lo = Math.max(1 / (w * size.width), 1 / (h * size.height)), hi = 1;
    if (lo > 1 || !validPerspectiveCrop({ ...c, crop: at(lo) }, size, 1e-14)) continue;
    for (let i = 0; i < 48; i++) {
      const t = (lo + hi) / 2;
      if (validPerspectiveCrop({ ...c, crop: at(t) }, size, 1e-14)) lo = t; else hi = t;
    }
    return at(lo);
  }
}
