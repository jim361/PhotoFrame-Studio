import type { Photo } from './editor';
import type { Histogram } from './histogram';
import { nativeSchema, setNativeControl } from './nativeSettings.ts';

const inputs = [
  { label: '밝기', low: '어둡게', high: '밝게', canvas: 'exposure', native: 'light.exposure', min: -3, max: 3, step: .1 },
  { label: '따뜻함', low: '차갑게', high: '따뜻하게', canvas: 'temperature', native: 'wb.temp', min: -100, max: 100, step: 1 },
  { label: '색의 진하기', low: '옅게', high: '진하게', canvas: 'saturation', native: 'color.saturation', min: -100, max: 100, step: 1 },
] as const;

const neutral = 6500;
const limit = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
const toWarmth = (kelvin: number) => Math.log(kelvin / neutral) * 100
  / Math.log(kelvin < neutral ? neutral / 2000 : 50000 / neutral);
const toKelvin = (warmth: number) => Math.round(neutral * ((warmth < 0 ? neutral / 2000 : 50000 / neutral) ** (warmth / 100)) / 50) * 50;
const specFor = (id: string) => nativeSchema.controls.find(control => control.id === id)!;

export function quickControls(photo: Photo) {
  return inputs.map(input => {
    if (photo.engine !== 'lightcraft') return { ...input, value: photo.edit[input.canvas] ?? 0,
      patch: (value: number) => ({ [input.canvas]: value }) };
    const spec = specFor(input.native), value = photo.edit.native.controls[input.native] ?? spec.default;
    const warmth = input.native === 'wb.temp';
    return {
      ...input, min: warmth ? -100 : spec.min, max: warmth ? 100 : spec.max, step: warmth ? 1 : spec.step,
      value: warmth ? Math.round(toWarmth(value)) : value,
      patch: (v: number) => ({ native: setNativeControl(photo.edit.native, input.native, warmth ? toKelvin(v) : v) }),
    };
  });
}

const linear = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
function percentile(bins: readonly number[], count: number, p: number) {
  const target = Math.max(1, Math.ceil(count * p));
  let seen = 0;
  for (let i = 0; i < bins.length; i++) if ((seen += bins[i]) >= target) return i / 255;
  return 1;
}
export type BrightnessSuggestion = { exposure: number; shadows: number; highlights: number; description: string };

/** A conservative adjustment to the committed photo, using pre-look display samples. */
export function suggestBrightness(h: Histogram): BrightnessSuggestion | undefined {
  if (h.pixels < 32) return;
  const q = (p: number) => percentile(h.luminance, h.pixels, p);
  const low = q(.1), median = q(.5), upper = q(.9);
  const peak = Math.max(...[h.red, h.green, h.blue].map(bins => percentile(bins, h.pixels, .99)));
  // Near-black, nearly uniform and high-key scenes offer too little evidence for a suggestion.
  if (median < .12 || upper < .24 || low > .64 || upper - low < .10) return;
  if (median < .41) {
    const room = Math.log2(linear(.96) / linear(Math.max(peak, .04)));
    const exposure = Math.floor(limit(Math.min((.44 - median) * 1.8, room), 0, .3) * 10) / 10;
    if (exposure > 0) return { exposure, shadows: 0, highlights: 0, description: '사진을 조금 밝게' };
    if (upper > .67 && median < .35 && median - low > .04)
      return { exposure: 0, shadows: Math.round(limit((.37 - median) * 55, 5, 12)), highlights: 0, description: '어두운 부분을 조금 밝게' };
  }
  if (median > .68 && upper > .88 && peak > .97)
    return { exposure: 0, shadows: 0, highlights: -10, description: '밝은 부분을 조금 부드럽게' };
}

export function brightnessPreview(photo: Photo, suggestion: BrightnessSuggestion): Photo {
  const keys = ['exposure', 'shadows', 'highlights'] as const;
  if (photo.engine === 'lightcraft') {
    const native = keys.reduce((settings, key) => {
      if (!suggestion[key]) return settings;
      const id = `light.${key}`, spec = specFor(id);
      const next = limit((settings.controls[id] ?? spec.default) + suggestion[key], spec.min, spec.max);
      return setNativeControl(settings, id, Number(next.toFixed(2)));
    }, photo.edit.native);
    return { ...photo, edit: { ...photo.edit, native } };
  }
  const edit = { ...photo.edit };
  for (const key of keys) {
    if (!suggestion[key]) continue;
    const cap = key === 'exposure' ? 3 : 100;
    edit[key] = Number(limit((edit[key] ?? 0) + suggestion[key], -cap, cap).toFixed(2));
  }
  return { ...photo, edit };
}
