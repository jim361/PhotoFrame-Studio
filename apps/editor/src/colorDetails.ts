export type CurveChannel = 'rgb' | 'red' | 'green' | 'blue';
export type CurvePoints = readonly [number, number, number, number, number];
export type HslBand = 'red' | 'orange' | 'yellow' | 'green' | 'aqua' | 'blue' | 'purple' | 'magenta';
export type HslAdjustment = { hue: number; saturation: number; lightness: number };
export type ColorDetailSettings = {
  curves?: Partial<Record<CurveChannel, CurvePoints>>;
  hsl?: Partial<Record<HslBand, HslAdjustment>>;
};

export const curveInputs: CurvePoints = [0, 25, 50, 75, 100];
export const curveChannels: { key: CurveChannel; label: string; color: string }[] = [
  { key: 'rgb', label: 'RGB', color: '#dedede' }, { key: 'red', label: 'R', color: '#ef7a7a' },
  { key: 'green', label: 'G', color: '#86c98d' }, { key: 'blue', label: 'B', color: '#7baaf0' },
];
export const hslBands: { key: HslBand; label: string; hue: number }[] = [
  { key: 'red', label: '빨강', hue: 0 }, { key: 'orange', label: '주황', hue: 30 },
  { key: 'yellow', label: '노랑', hue: 60 }, { key: 'green', label: '초록', hue: 120 },
  { key: 'aqua', label: '청록', hue: 180 }, { key: 'blue', label: '파랑', hue: 240 },
  { key: 'purple', label: '보라', hue: 270 }, { key: 'magenta', label: '마젠타', hue: 300 },
];
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const finite = (value: number | undefined, fallback = 0) => Number.isFinite(value) ? value! : fallback;
const smoothstep = (value: number) => value * value * (3 - 2 * value);

function normalizeCurve(points?: CurvePoints): CurvePoints {
  if (!Array.isArray(points) || points.length !== 5) return curveInputs;
  const result = [...curveInputs] as [number, number, number, number, number];
  for (let i = 0; i < 5; i++) result[i] = clamp(finite(points[i], curveInputs[i]), i ? result[i - 1] : 0, 100);
  return result;
}

export function getCurve(edit: ColorDetailSettings, channel: CurveChannel): CurvePoints {
  return normalizeCurve(edit.curves?.[channel]);
}

export function setCurvePoint(points: CurvePoints, index: number, value: number): CurvePoints {
  const result = [...normalizeCurve(points)] as [number, number, number, number, number];
  if (Number.isInteger(index) && index >= 0 && index < 5) {
    result[index] = clamp(finite(value, result[index]), index ? result[index - 1] : 0, index < 4 ? result[index + 1] : 100);
  }
  return result;
}

function curveAt(points: CurvePoints, input: number) {
  const position = clamp(finite(input), 0, 100) / 25;
  const i = Math.min(3, Math.floor(position));
  const t = position - i;
  const slope = (index: number) => {
    if (index === 0) return points[1] - points[0];
    if (index === 4) return points[4] - points[3];
    const left = points[index] - points[index - 1], right = points[index + 1] - points[index];
    return left + right > 0 ? 2 * left * right / (left + right) : 0;
  };
  return clamp((2 * t ** 3 - 3 * t ** 2 + 1) * points[i] + (t ** 3 - 2 * t ** 2 + t) * slope(i)
    + (-2 * t ** 3 + 3 * t ** 2) * points[i + 1] + (t ** 3 - t ** 2) * slope(i + 1), points[i], points[i + 1]);
}

export function evaluateCurve(points: CurvePoints, inputPercent: number): number {
  return curveAt(normalizeCurve(points), inputPercent);
}

export function getHsl(edit: ColorDetailSettings, band: HslBand): HslAdjustment {
  const values = edit.hsl?.[band];
  return { hue: clamp(finite(values?.hue), -30, 30), saturation: clamp(finite(values?.saturation), -100, 100), lightness: clamp(finite(values?.lightness), -100, 100) };
}

export function hasColorDetails(edit: ColorDetailSettings): boolean {
  return curveChannels.some(({ key }) => getCurve(edit, key).some((value, i) => value !== curveInputs[i]))
    || hslBands.some(({ key }) => Object.values(getHsl(edit, key)).some(value => value !== 0));
}

function hueTable(edit: ColorDetailSettings) {
  const bands = hslBands.map(({ key }) => getHsl(edit, key));
  if (!bands.some(band => band.hue || band.saturation || band.lightness)) return;
  const table = new Float64Array(361 * 3);
  for (let degree = 0; degree <= 360; degree++) {
    const hue = degree % 360;
    let index = 0;
    while (index < 7 && hue >= hslBands[index + 1].hue) index++;
    const next = (index + 1) % 8;
    const start = hslBands[index].hue, end = next ? hslBands[next].hue : 360;
    const weight = smoothstep((hue - start) / (end - start));
    for (const [component, key] of (['hue', 'saturation', 'lightness'] as const).entries()) {
      table[degree * 3 + component] = (bands[index][key] + (bands[next][key] - bands[index][key]) * weight) / (component ? 100 : 1);
    }
  }
  return table;
}

// shortcut: display-referred sRGB curves/HSL; wide-gamut and perceptual color spaces belong in the future image core.
export function createColorTransform(edit: ColorDetailSettings) {
  if (!hasColorDetails(edit)) return;
  const master = getCurve(edit, 'rgb');
  const channels = (['red', 'green', 'blue'] as const).map(channel => getCurve(edit, channel));
  const curved = [master, ...channels].some(points => points.some((value, i) => value !== curveInputs[i]));
  const tables = curved ? channels.map(points => Float64Array.from({ length: 4097 }, (_, i) => curveAt(points, curveAt(master, i / 4096 * 100)) * 2.55)) : undefined;
  const hsl = hueTable(edit);
  const result = [0, 0, 0];
  const lookup = (table: Float64Array, value: number) => {
    const position = value / 255 * 4096, index = Math.min(4095, Math.floor(position));
    return table[index] + (table[index + 1] - table[index]) * (position - index);
  };
  // Reuse one result buffer; the caller writes it before transforming the next pixel.
  return (red: number, green: number, blue: number): readonly number[] => {
    let r = clamp(red, 0, 255), g = clamp(green, 0, 255), b = clamp(blue, 0, 255);
    if (tables) { r = lookup(tables[0], r); g = lookup(tables[1], g); b = lookup(tables[2], b); }
    if (hsl) {
      r /= 255; g /= 255; b /= 255;
      const maximum = Math.max(r, g, b), minimum = Math.min(r, g, b);
      const chroma = maximum - minimum;
      if (chroma > 1e-10) {
        let hue = maximum === r ? (g - b) / chroma : maximum === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
        hue = (hue * 60 + 360) % 360;
        const index = Math.floor(hue), fraction = hue - index;
        const offset = index * 3;
        const hueShift = hsl[offset] + (hsl[offset + 3] - hsl[offset]) * fraction;
        const saturationShift = hsl[offset + 1] + (hsl[offset + 4] - hsl[offset + 1]) * fraction;
        const lightnessShift = hsl[offset + 2] + (hsl[offset + 5] - hsl[offset + 2]) * fraction;
        // Hue is unstable near gray; fade every selective adjustment with source chroma.
        const weight = smoothstep(clamp((chroma - 0.005) / 0.055));
        let lightness = (maximum + minimum) / 2;
        let saturation = chroma / (1 - Math.abs(2 * lightness - 1));
        hue = (hue + hueShift * weight + 360) % 360 / 60;
        saturation += saturation * (saturationShift > 0 ? 1 - saturation : 1) * saturationShift * weight;
        lightness += lightness * (1 - lightness) * lightnessShift * weight;
        const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
        const x = c * (1 - Math.abs(hue % 2 - 1)), m = lightness - c / 2;
        if (hue < 1) { r = c; g = x; b = 0; }
        else if (hue < 2) { r = x; g = c; b = 0; }
        else if (hue < 3) { r = 0; g = c; b = x; }
        else if (hue < 4) { r = 0; g = x; b = c; }
        else if (hue < 5) { r = x; g = 0; b = c; }
        else { r = c; g = 0; b = x; }
        r += m; g += m; b += m;
      }
      r *= 255; g *= 255; b *= 255;
    }
    result[0] = r; result[1] = g; result[2] = b;
    return result;
  };
}
