import type { NativePoint } from './nativeSettings';

/**
 * Display one point-curve channel, before master/RGB composition or other adjustments.
 * LightCraft ae7ac42: color/src/spline.rs MonotoneCurve::{new, eval, to_lut};
 * pipeline/src/finish.rs curve_luts uses 1024 f32 samples for both master and RGB.
 * Keep the f64 tangents and sequential limiter: a generic cubic spline can overshoot.
 * This is display-only; normalization never changes the saved control points.
 */
export function nativeCurveGraph(points: readonly NativePoint[]): NativePoint[] {
  const sorted = points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)).sort((a, b) => a.x - b.x);
  let lastX = NaN;
  let knots = sorted.filter((p, i) => {
    // Vec::dedup_by compares with the last retained point, not the previous input.
    if (i && Math.abs(p.x - lastX) < 1e-9) return false;
    lastX = p.x;
    return true;
  });
  if (knots.length < 2) knots = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  const last = knots.length - 1;
  const slopes = knots.slice(1).map((p, i) => (p.y - knots[i].y) / (p.x - knots[i].x));
  const tangents = knots.map((_, i) => i === 0 ? slopes[0] : i === last ? slopes[last - 1]
    : slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2);
  for (let i = 0; i < last; i++) {
    if (slopes[i] === 0) {
      tangents[i] = tangents[i + 1] = 0;
      continue;
    }
    const a = tangents[i] / slopes[i], b = tangents[i + 1] / slopes[i];
    const sum = a * a + b * b;
    if (sum > 9) {
      const scale = 3 / Math.sqrt(sum);
      tangents[i] = scale * a * slopes[i];
      tangents[i + 1] = scale * b * slopes[i];
    }
  }
  let segment = 0;
  return Array.from({ length: 1024 }, (_, i) => {
    const x = i / 1023;
    let y: number;
    if (x <= knots[0].x) y = knots[0].y;
    else if (x >= knots[last].x) y = knots[last].y;
    else {
      while (segment < last - 1 && x > knots[segment + 1].x) segment++;
      const left = knots[segment], right = knots[segment + 1];
      const h = right.x - left.x, t = (x - left.x) / h;
      const t2 = t * t, t3 = t2 * t;
      y = (2 * t3 - 3 * t2 + 1) * left.y
        + (t3 - 2 * t2 + t) * h * tangents[segment]
        + (-2 * t3 + 3 * t2) * right.y
        + (t3 - t2) * h * tangents[segment + 1];
    }
    // LUT entries are f32; the graph, like LightCraft's point editor, clips to 0..1.
    return { x, y: Math.max(0, Math.min(1, Math.fround(y))) };
  });
}
