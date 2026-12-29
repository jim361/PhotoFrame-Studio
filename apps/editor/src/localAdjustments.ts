export type LocalMask = { id: string; shape: 'radial' | 'linear'; enabled: boolean; invert: boolean;
  x: number; y: number; radiusX: number; radiusY: number; angle: number; feather: number;
  exposure: number; contrast: number; saturation: number; opacity: number };
export type LocalSettings = { masks?: LocalMask[] };
const clamp = (v: number, low = 0, high = 1) => Math.max(low, Math.min(high, Number.isFinite(v) ? v : 0));
const smooth = (v: number) => { const t = clamp(v); return t * t * (3 - 2 * t); };
const decode = Float64Array.from({ length: 4097 }, (_, i) => { const v = i / 4096; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
const encode = Float64Array.from({ length: 4097 }, (_, i) => { const v = i / 4096; return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055); });
function lookup(table: Float64Array, v: number) { const p = clamp(v) * 4096, i = Math.min(4095, Math.floor(p)); return table[i] + (table[i + 1] - table[i]) * (p - i); }
export function newMask(shape: LocalMask['shape'], id: string): LocalMask {
  return { id, shape, enabled: true, invert: false, x: 0.5, y: 0.5, radiusX: 0.35, radiusY: 0.35,
    angle: 0, feather: 0.6, exposure: 0, contrast: 0, saturation: 0, opacity: 100 };
}
export function maskWeight(mask: LocalMask, x: number, y: number): number {
  return compileMask(mask)(x, y);
}
function compileMask(mask: LocalMask) {
  if (!mask.enabled) return () => 0;
  const angle = clamp(mask.angle, -180, 180) * Math.PI / 180;
  const cx = clamp(mask.x), cy = clamp(mask.y), cos = Math.cos(angle), sin = Math.sin(angle);
  const rx = clamp(mask.radiusX, 0.02, 1), ry = clamp(mask.radiusY, 0.02, 1), feather = clamp(mask.feather, 0.02, 1);
  const opacity = clamp(mask.opacity, 0, 100) / 100;
  return (x: number, y: number) => {
    const dx = x - cx, dy = y - cy, u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
    const weight = mask.shape === 'linear' ? smooth(0.5 + u / (rx * 2 * feather))
      : 1 - smooth((Math.hypot(u / rx, v / ry) - (1 - feather)) / feather);
    return (mask.invert ? 1 - weight : weight) * opacity;
  };
}
export function applyLocalAdjustments(data: Float32Array, width: number, height: number, edit: LocalSettings) {
  const masks = edit.masks?.slice(0, 8).filter(m => m.enabled && (m.exposure || m.contrast || m.saturation)) ?? [];
  for (const mask of masks) {
    const weightAt = compileMask(mask);
    const exposure = clamp(mask.exposure, -3, 3), contrast = clamp(mask.contrast, -100, 100) / 100, saturation = clamp(mask.saturation, -100, 100) / 100;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const weight = weightAt((x + 0.5) / width, (y + 0.5) / height);
      if (!weight) continue;
      const i = (y * width + x) * 4;
      const gain = 2 ** (exposure * weight);
      let r = exposure ? lookup(encode, lookup(decode, data[i] / 255) * gain) : data[i];
      let g = exposure ? lookup(encode, lookup(decode, data[i + 1] / 255) * gain) : data[i + 1];
      let b = exposure ? lookup(encode, lookup(decode, data[i + 2] / 255) * gain) : data[i + 2];
      r = (r - 128) * (1 + contrast * weight) + 128;
      g = (g - 128) * (1 + contrast * weight) + 128;
      b = (b - 128) * (1 + contrast * weight) + 128;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      data[i] = clamp(luma + (r - luma) * (1 + saturation * weight), 0, 255);
      data[i + 1] = clamp(luma + (g - luma) * (1 + saturation * weight), 0, 255);
      data[i + 2] = clamp(luma + (b - luma) * (1 + saturation * weight), 0, 255);
    }
  }
}
