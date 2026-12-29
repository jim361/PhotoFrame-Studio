import type { BrushOptions, BrushViewport } from './nativeBrush';
import type { NativeSettings } from './nativeSettings';
import { hasPerspective } from './nativePerspective.ts';
import { outputToNative, nativeToOutput, compositionOf, orientedSize } from './nativeComposition.ts';

export type BrushTool = BrushOptions & { active: boolean };
export const initialBrushTool = (): BrushTool => ({ active: false, erase: false, size: .025, feather: 50, flow: 100, density: 100 });

/** PixelInspector's integer image offset and CSS pixel-grid alignment, including offscreen pixels. */
export function detailBrushViewport(host: BrushViewport['photo'], pixels: { width: number; height: number },
  position: { offsetX: number; offsetY: number }, view: { ratio: number; left: number; top: number }): BrushViewport {
  return { photo: { left: host.left + view.left + position.offsetX / view.ratio,
    top: host.top + view.top + position.offsetY / view.ratio, width: pixels.width / view.ratio, height: pixels.height / view.ratio }, clip: host };
}
export function brushCssRadius(value: NativeSettings, width: number, height: number, photoWidth: number, size: number) {
  return size * Math.max(width, height) * photoWidth / (orientedSize(value, width, height).width * (compositionOf(value).crop.x1 - compositionOf(value).crop.x0));
}

/** Selection display only. Photo previews and exports still use NativePhotoRenderer/Worker. */
export function brushMaskAlpha(value: NativeSettings, id: number, sourceWidth: number, sourceHeight: number, width: number, height: number) {
  const mask = value.masks?.find(m => m.id === id), out = new Float32Array(width * height);
  if (!mask || mask.shape.kind !== 'brush') return out;
  if (hasPerspective(compositionOf(value))) {
    const size = orientedSize(value, sourceWidth, sourceHeight), scale = Math.min(1, 512 / Math.max(size.width, size.height));
    const sw = Math.max(1, Math.round(size.width * scale)), sh = Math.max(1, Math.round(size.height * scale));
    const source = brushMaskAlpha({ ...value, composition: undefined }, id, size.width, size.height, sw, sh);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const q = outputToNative(value, { x: (x + .5) / width, y: (y + .5) / height }, sourceWidth, sourceHeight);
      const sx = Math.max(0, Math.min(sw - 1, q.x * sw - .5)), sy = Math.max(0, Math.min(sh - 1, q.y * sh - .5));
      const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
      const a = source[iy * sw + ix] * (1 - fx) + source[iy * sw + Math.min(sw - 1, ix + 1)] * fx;
      const b = source[Math.min(sh - 1, iy + 1) * sw + ix] * (1 - fx) + source[Math.min(sh - 1, iy + 1) * sw + Math.min(sw - 1, ix + 1)] * fx;
      out[y * width + x] = a * (1 - fy) + b * fy;
    }
    return out;
  }
  for (const stroke of mask.shape.strokes) {
    const alpha = new Float32Array(out.length);
    const radius = Math.max(.5, brushCssRadius(value, sourceWidth, sourceHeight, width, stroke.size));
    const hard = radius * (1 - stroke.feather / 100), spacing = Math.max(.5, radius / 4);
    let previous: { x: number; y: number } | undefined;
    const stamp = (x: number, y: number) => {
      for (let iy = Math.max(0, Math.floor(y - radius)); iy < Math.min(height, Math.ceil(y + radius)); iy++)
        for (let ix = Math.max(0, Math.floor(x - radius)); ix < Math.min(width, Math.ceil(x + radius)); ix++) {
          const distance = Math.hypot(ix + .5 - x, iy + .5 - y);
          if (distance > radius) continue;
          const t = distance <= hard ? 0 : (distance - hard) / (radius - hard), weight = 1 - t * t * (3 - 2 * t);
          const i = iy * width + ix;
          alpha[i] = Math.min(stroke.density / 100, alpha[i] + weight * stroke.flow / 100 * (1 - alpha[i]));
        }
    };
    for (const point of stroke.points) {
      const p = nativeToOutput(value, point, sourceWidth, sourceHeight), q = { x: p.x * width, y: p.y * height };
      if (previous) {
        const distance = Math.hypot(q.x - previous.x, q.y - previous.y);
        if (distance <= 1e-6) continue;
        const count = Math.ceil(distance / spacing);
        for (let k = 1; k < count; k++) stamp(previous.x + (q.x - previous.x) * k / count, previous.y + (q.y - previous.y) * k / count);
      }
      stamp(q.x, q.y); previous = q;
    }
    for (let i = 0; i < out.length; i++) out[i] = stroke.erase ? out[i] * (1 - alpha[i]) : Math.max(out[i], alpha[i]);
  }
  if (mask.invert) for (let i = 0; i < out.length; i++) out[i] = 1 - out[i];
  return out;
}
