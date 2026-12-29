import { fitPerspectiveCrop, hasPerspective, perspectivePoint, validPerspectiveCrop, validatePerspective } from './nativePerspective.ts';
import type { Perspective } from './nativePerspective';
import { atLeastV2 } from './nativeSettings.ts';
import type { NativeComposition, NativeMask, NativeSettings } from './nativeSettings';

export const compositionOf = (value: NativeSettings): NativeComposition => value.composition ?? {
  rotation: 0, flipX: false, flipY: false, crop: { x0: 0, y0: 0, x1: 1, y1: 1 },
};
export function orientedSize(value: NativeSettings, width: number, height: number) {
  return compositionOf(value).rotation % 180 ? { width: height, height: width } : { width, height };
}
export function withComposition(value: NativeSettings, composition: NativeComposition): NativeSettings {
  return { ...value, version: composition.perspective !== undefined && value.version < 5 ? 5 : composition.angle !== undefined && value.version < 3 ? 3 : atLeastV2(value), composition };
}
type Point = { x: number; y: number };
const turn = (p: Point): Point => ({ x: 1 - p.y, y: p.x });
export function rotateNative(value: NativeSettings): NativeSettings {
  const composition = compositionOf(value), { crop } = composition;
  const masks = value.masks?.map(mask => ({ ...mask, shape: mask.shape.kind === 'radial'
    ? { ...mask.shape, center: turn(mask.shape.center), angle: (mask.shape.angle + 270) % 360 - 180 }
    : mask.shape.kind === 'linear' ? { ...mask.shape, start: turn(mask.shape.start), end: turn(mask.shape.end) }
      : { ...mask.shape, strokes: mask.shape.strokes.map(stroke => ({ ...stroke, points: stroke.points.map(turn) })) } }));
  // Rotate the displayed image clockwise: R*Fh=Fv*R, so output-axis flips must swap.
  return { ...withComposition(value, {
    rotation: ((composition.rotation + 90) % 360) as NativeComposition['rotation'],
    flipX: composition.flipY, flipY: composition.flipX,
    ...(composition.angle === undefined ? {} : { angle: composition.angle }),
    ...(composition.perspective ? { perspective: { horizontal: -composition.perspective.vertical, vertical: composition.perspective.horizontal } } : {}),
    crop: { x0: 1 - crop.y1, y0: crop.x0, x1: 1 - crop.y0, y1: crop.x1 },
  }), ...(masks ? { masks } : {}) };
}
/** Coordinates exclude the frame; native masks live in the uncropped, oriented image. */
export function outputToNative(value: NativeSettings, p: Point, width: number, height: number): Point {
  const { crop, flipX, flipY, angle } = compositionOf(value);
  const rotated = { x: crop.x0 + (flipX ? 1 - p.x : p.x) * (crop.x1 - crop.x0),
    y: crop.y0 + (flipY ? 1 - p.y : p.y) * (crop.y1 - crop.y0) };
  const q = angle ? rotatePoint(rotated, orientedSize(value, width, height), -angle) : rotated;
  return compositionOf(value).perspective ? perspectivePoint(q, compositionOf(value).perspective, orientedSize(value, width, height), true) : q;
}
export function nativeToOutput(value: NativeSettings, p: Point, width: number, height: number): Point {
  const { crop, flipX, flipY, angle } = compositionOf(value);
  const transformed = compositionOf(value).perspective ? perspectivePoint(p, compositionOf(value).perspective, orientedSize(value, width, height)) : p;
  const q = angle ? rotatePoint(transformed, orientedSize(value, width, height), angle) : transformed;
  const x = (q.x - crop.x0) / (crop.x1 - crop.x0), y = (q.y - crop.y0) / (crop.y1 - crop.y0);
  return { x: flipX ? 1 - x : x, y: flipY ? 1 - y : y };
}
type Size = { width: number; height: number };
type Crop = NativeComposition['crop'];
const centerOf = (r: Crop): Point => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
const centered = (c: Point, w: number, h: number): Crop => ({
  x0: c.x - w / 2, y0: c.y - h / 2, x1: c.x + w / 2, y1: c.y + h / 2,
});
const radians = (angle: number) => angle * Math.PI / 180;
function rotatePoint(p: Point, { width, height }: Size, angle: number): Point {
  const a = radians(angle), c = Math.cos(a), s = Math.sin(a);
  const x = p.x - .5, y = p.y - .5;
  return { x: .5 + x * c - y * s * height / width, y: .5 + x * s * width / height + y * c };
}

// The inverse-rotated half extents give the same corner constraints as CropGeometry.
function fitScale(center: Point, w: number, h: number, size: Size, angle: number) {
  if (!angle) return Math.min(1, 2 * Math.min(center.x, 1 - center.x) / w, 2 * Math.min(center.y, 1 - center.y) / h);
  const a = radians(Math.abs(angle)), c = Math.cos(a), s = Math.sin(a), aspect = size.width / size.height;
  const q = rotatePoint(center, size, -angle);
  return Math.min(1, 2 * Math.min(center.x, 1 - center.x) / w, 2 * Math.min(center.y, 1 - center.y) / h,
    2 * Math.min(q.x, 1 - q.x) / (w * c + h * s / aspect),
    2 * Math.min(q.y, 1 - q.y) / (h * c + w * s * aspect));
}
const onePixel = (w: number, h: number, size: Size) => w * size.width + 1e-7 >= 1 && h * size.height + 1e-7 >= 1;
export function validNativeCrop(composition: NativeComposition, size: Size, edgeTolerance = 1e-12) {
  if (composition.perspective) return validPerspectiveCrop(composition, size, edgeTolerance);
  const { crop: r, angle = 0 } = composition;
  if (r.x0 < 0 || r.x1 > 1 || r.y0 < 0 || r.y1 > 1
    || !onePixel(r.x1 - r.x0, r.y1 - r.y0, size)) return false;
  if (!angle) return true;
  const eps = edgeTolerance * Math.max(size.width, size.height);
  return [r.x0, r.x1].every(x => [r.y0, r.y1].every(y => {
    const p = rotatePoint({ x, y }, size, -angle);
    return p.x * size.width >= -eps && p.x * size.width <= size.width + eps
      && p.y * size.height >= -eps && p.y * size.height <= size.height + eps;
  }));
}

const middle = { x: .5, y: .5 };
function largestCrop(w: number, h: number, size: Size, angle: number) {
  const scale = fitScale(middle, w, h, size, angle);
  return centered(middle, w * scale, h * scale);
}
function fitCrop(crop: Crop, size: Size, angle: number, keepCenter: boolean): Crop | undefined {
  const w = crop.x1 - crop.x0, h = crop.y1 - crop.y0, center = centerOf(crop);
  if (fitScale(center, w, h, size, angle) >= 1 - 1e-14 && onePixel(w, h, size)) return crop;
  if (keepCenter) {
    const s = fitScale(center, w, h, size, angle);
    if (s > 0 && onePixel(w * s, h * s, size)) return centered(center, w * s, h * s);
  }
  const s = fitScale(middle, w, h, size, angle);
  if (onePixel(w * s, h * s, size)) return centered(middle, w * s, h * s);

  // When preserving aspect would fall below a pixel, keep the widest feasible crop up to the request.
  const minW = 1 / size.width, minH = 1 / size.height;
  if (fitScale(middle, minW, minH, size, angle) < 1 - 1e-14) return;
  let lo = 0, hi = 1;
  const sides = (t: number) => [minW + Math.max(0, w - minW) * t, minH + Math.max(0, h - minH) * t] as const;
  for (let i = 0; i < 40; i++) {
    const t = (lo + hi) / 2, [cw, ch] = sides(t);
    if (fitScale(middle, cw, ch, size, angle) >= 1 - 1e-14) lo = t; else hi = t;
  }
  return centered(middle, ...sides(lo));
}

export function withAngle(value: NativeSettings, angle: number, width: number, height: number): NativeSettings {
  const composition = compositionOf(value), { crop } = composition, old = composition.angle ?? 0;
  if (angle === old || !Number.isFinite(angle) || Math.abs(angle) > 45) return value;
  const size = orientedSize(value, width, height), w = crop.x1 - crop.x0, h = crop.y1 - crop.y0;
  if (hasPerspective(composition)) {
    const next = { ...composition, angle };
    const fitted = fitPerspectiveCrop(next, size);
    return fitted ? withComposition(value, { ...next, crop: fitted }) : value;
  }
  const matches = (r: Crop | undefined) => r && (Object.keys(r) as (keyof Crop)[]).every(key => Math.abs(r[key] - crop[key]) < 1e-9);
  // A full panorama can hit the one-pixel floor and temporarily lose its original aspect.
  const fromFull = matches(fitCrop(largestCrop(1, 1, size, old), size, old, false));
  const isLargest = fromFull || matches(largestCrop(w / h, 1, size, old));
  const target = isLargest ? largestCrop(fromFull ? 1 : w / h, 1, size, angle) : crop;
  const fitted = fitCrop(target, size, angle, !isLargest);
  const next = fitted && { ...composition, angle, crop: fitted };
  return next && validNativeCrop(next, size) ? withComposition(value, next) : value;
}

export function withNativeCrop(value: NativeSettings, crop: Crop, width: number, height: number): NativeSettings {
  const composition = compositionOf(value);
  if (!composition.angle && !hasPerspective(composition)) return withComposition(value, { ...composition, crop });
  const size = orientedSize(value, width, height), current = composition.crop;
  // Leave headroom for Rust and JS to round the transformed corners differently.
  const safeEdit = (crop: Crop) => validNativeCrop({ ...composition, crop }, size, 1e-14);
  if (safeEdit(crop)) return withComposition(value, { ...composition, crop });
  // Crop constraints are linear in the corners; stop the edit at the edge along its own axis.
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  let lo = 0, hi = 1, next = current;
  for (let i = 0; i < 40; i++) {
    const t = (lo + hi) / 2;
    const candidate = {
      x0: mix(current.x0, crop.x0, t), x1: mix(current.x1, crop.x1, t),
      y0: mix(current.y0, crop.y0, t), y1: mix(current.y1, crop.y1, t),
    };
    if (safeEdit(candidate)) { lo = t; next = candidate; }
    else hi = t;
  }
  return next === current ? value : withComposition(value, { ...composition, crop: next });
}

export function maskPoint(value: NativeSettings, p: Point, width: number, height: number): Point {
  const q = outputToNative(value, p, width, height);
  // A safe crop corner can land a few floating point bits past the source edge.
  return (compositionOf(value).angle || hasPerspective(compositionOf(value))) ? { x: Math.max(0, Math.min(1, q.x)), y: Math.max(0, Math.min(1, q.y)) } : q;
}

export function cropToRatio(value: NativeSettings, width: number, height: number, ratio: number | null): NativeSettings {
  const size = orientedSize(value, width, height);
  let w = 1, h = 1;
  if (ratio) { if (size.width / size.height > ratio) w = ratio * size.height / size.width; else h = size.width / (ratio * size.height); }
  w = Math.max(1 / size.width, w); h = Math.max(1 / size.height, h);
  const composition = compositionOf(value), crop = centered(middle, w, h);
  const next = hasPerspective(composition) ? fitPerspectiveCrop({ ...composition, crop }, size) : composition.angle ? fitCrop(crop, size, composition.angle, false) : crop;
  return next ? withComposition(value, { ...composition, crop: next }) : value;
}
/** Same source-pixel floor as settings.rs, even for disabled or neutral masks. */
export function validateNativeMaskSize(mask: NativeMask, size: Size): void {
  const shape = mask.shape, longest = Math.max(size.width, size.height);
  const lengths = shape.kind === 'radial' ? [shape.rx * longest, shape.ry * longest]
    : shape.kind === 'linear' ? [Math.hypot((shape.end.x - shape.start.x) * size.width, (shape.end.y - shape.start.y) * size.height)]
      : shape.strokes.map(stroke => stroke.size * longest);
  if (lengths.some(length => !Number.isFinite(length) || length + 1e-7 < 1)) {
    throw new Error('마스크 반경·선형 길이는 원본 기준 1pixel 이상이어야 합니다.');
  }
}

export function createNativeMask(value: NativeSettings, kind: 'radial' | 'linear', width: number, height: number): NativeMask {
  const ids = new Set(value.masks?.map(mask => mask.id));
  let id = 1; while (ids.has(id)) id++;
  const size = orientedSize(value, width, height), longest = Math.max(size.width, size.height), crop = compositionOf(value).crop;
  const mask: NativeMask = { id, enabled: true, invert: false, adjust: { exposure: 0, contrast: 0, saturation: 0, amount: 100 },
    shape: kind === 'radial' ? { kind, center: maskPoint(value, { x: .5, y: .5 }, width, height),
      rx: Math.max(1, size.width * (crop.x1 - crop.x0) * .22) / longest,
      ry: Math.max(1, size.height * (crop.y1 - crop.y0) * .22) / longest, angle: 0, feather: 50 }
      : { kind, start: maskPoint(value, { x: .5, y: 0 }, width, height), end: maskPoint(value, { x: .5, y: 1 }, width, height) } };
  validateNativeMaskSize(mask, size);
  return mask;
}

/** Ellipse perimeter is calculated in native pixel units before crop/flip mapping. */
export function radialOutline(value: NativeSettings, mask: NativeMask, width: number, height: number): Point[] {
  if (mask.shape.kind !== 'radial') return [];
  const { center, rx, ry, angle } = mask.shape, size = orientedSize(value, width, height);
  const longest = Math.max(size.width, size.height), a = angle * Math.PI / 180;
  return Array.from({ length: 65 }, (_, i) => {
    const t = i * Math.PI / 32, x = rx * longest * Math.cos(t), y = ry * longest * Math.sin(t);
    try { return nativeToOutput(value, { x: center.x + (x * Math.cos(a) - y * Math.sin(a)) / size.width,
      y: center.y + (x * Math.sin(a) + y * Math.cos(a)) / size.height }, width, height); } catch { return { x: NaN, y: NaN }; }
  });
}

/** Only an explicit nonneutral perspective edit introduces v5. */
export function withPerspective(value: NativeSettings, perspective: Perspective, width: number, height: number): NativeSettings {
  validatePerspective(perspective);
  const composition = compositionOf(value), old = composition.perspective;
  if ((old?.horizontal ?? 0) === perspective.horizontal && (old?.vertical ?? 0) === perspective.vertical) return value;
  const next = { ...composition, perspective: { ...perspective } };
  const crop = fitPerspectiveCrop(next, orientedSize(value, width, height));
  return crop ? withComposition(value, { ...next, crop }) : value;
}
