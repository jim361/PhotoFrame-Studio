export type ColorToolsSettings = {
  /** Relative JPEG/sRGB adjustment, not Kelvin; both controls are -100..100. */
  whiteBalance?: { warmth: number; tint: number };
  vibrance?: number;
  blackWhite?: { enabled: boolean; red: number; green: number; blue: number };
  grading?: {
    shadows?: { hue: number; saturation: number };
    midtones?: { hue: number; saturation: number };
    highlights?: { hue: number; saturation: number };
    /** -100..100; positive values extend highlights toward darker tones. */
    balance?: number;
  };
};

type RGB = readonly [number, number, number];
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const setting = (value: number | undefined, low = -100, high = 100) =>
  Number.isFinite(value) ? clamp(value!, low, high) : 0;
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const decode = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const encode = (value: number) => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
const smoothstep = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};

/** Multiply decoded linear sRGB BEFORE exposure/basic tone processing; do not clip here.
 * Reciprocal exp2 gains have geometric mean 1. No per-pixel normalization: a gray
 * source must acquire the requested warm/cool or magenta/green cast.
 */
export function getWhiteBalanceGains(edit: ColorToolsSettings = {}): RGB {
  const warmth = setting(edit.whiteBalance?.warmth) / 100;
  const tint = setting(edit.whiteBalance?.tint) / 100;
  return [2 ** (warmth * 0.5 + tint * 0.25), 2 ** (-tint * 0.5), 2 ** (-warmth * 0.5 + tint * 0.25)];
}

function gradingTint(band: { hue: number; saturation: number } | undefined): RGB {
  const hue = setting(band?.hue, 0, 360) % 360 / 60;
  const strength = setting(band?.saturation, 0, 100) / 100;
  const channel = (offset: number) => clamp(Math.abs((hue + offset) % 6 - 3) - 1);
  const r = channel(0), g = channel(4), b = channel(2);
  const y = luma(r, g, b);
  return [(r - y) * strength, (g - y) * strength, (b - y) * strength];
}

/** AFTER curves/HSL, BEFORE byte rounding. Inputs/outputs are display sRGB floats
 * in 0..255. Undefined means exact identity (including no rounding or clamping).
 * Each transform reuses its own result tuple: consume/copy it before the next call.
 * Settings are snapshotted at creation and are never mutated. Active transforms
 * clamp finite pixel inputs and replace non-finite pixel channels with zero.
 */
export function createFinishingTransform(edit: ColorToolsSettings = {}):
  ((r: number, g: number, b: number) => RGB) | undefined {
  const vibrance = setting(edit.vibrance) / 100;
  const bands = [edit.grading?.shadows, edit.grading?.midtones, edit.grading?.highlights].map(gradingTint);
  const graded = bands.some(band => band.some(value => value !== 0));
  const balance = setting(edit.grading?.balance) / 100;
  const blackWhite = edit.blackWhite?.enabled === true;
  if (!vibrance && !graded && !blackWhite) return;

  const mixer = edit.blackWhite;
  let wr = 0.2126 * (1 + setting(mixer?.red) / 100);
  let wg = 0.7152 * (1 + setting(mixer?.green) / 100);
  let wb = 0.0722 * (1 + setting(mixer?.blue) / 100);
  const total = wr + wg + wb;
  // All three channels at -100 have no defined normalization; use neutral Rec.709.
  if (total === 0) { wr = 0.2126; wg = 0.7152; wb = 0.0722; }
  else { wr /= total; wg /= total; wb /= total; }

  const result: [number, number, number] = [0, 0, 0];
  return (red, green, blue): RGB => {
    const inputR = setting(red, 0, 255), inputG = setting(green, 0, 255), inputB = setting(blue, 0, 255);
    if (inputR === inputG && inputG === inputB && (!graded || inputR === 0 || inputR === 255)) {
      result[0] = result[1] = result[2] = inputR;
      return result;
    }
    let r = inputR / 255, g = inputG / 255, b = inputB / 255;
    const y = luma(r, g, b);
    if (vibrance) {
      const maximum = Math.max(r, g, b), chroma = maximum - Math.min(r, g, b);
      // Positive vibrance favors low saturation; exact grays cannot acquire color.
      const saturation = maximum > 0 ? chroma / maximum : 0;
      const gain = 1 + vibrance * (vibrance > 0 ? 1 - saturation : 1);
      r = y + (r - y) * gain; g = y + (g - y) * gain; b = y + (b - y) * gain;
    }
    if (graded) {
      const position = clamp(y + balance * 0.25);
      const shadows = 1 - smoothstep(position * 2);
      const highlights = smoothstep(position * 2 - 1);
      const midtones = 1 - shadows - highlights;
      const tr = bands[0][0] * shadows + bands[1][0] * midtones + bands[2][0] * highlights;
      const tg = bands[0][1] * shadows + bands[1][1] * midtones + bands[2][1] * highlights;
      const tb = bands[0][2] * shadows + bands[1][2] * midtones + bands[2][2] * highlights;
      // shortcut: display RGB grading, not a perceptual/scene-linear color model;
      // replace with the image core for calibrated wide-gamut or RAW processing.
      // Source-color modulation plus a small tint offset; fade at black/white.
      const amount = 0.4 * 4 * y * (1 - y);
      const dr = (inputR / 255 + 0.15) * tr * amount;
      const dg = (inputG / 255 + 0.15) * tg * amount;
      const db = (inputB / 255 + 0.15) * tb * amount;
      const dy = luma(dr, dg, db);
      r += dr - dy; g += dg - dy; b += db - dy;
    }
    // Compress chroma toward the same display luma rather than clip channels.
    const maximum = Math.max(r, g, b), minimum = Math.min(r, g, b);
    let fit = 1;
    if (maximum > 1) fit = Math.min(fit, (1 - y) / (maximum - y));
    if (minimum < 0) fit = Math.min(fit, y / (y - minimum));
    r = clamp(y + (r - y) * fit); g = clamp(y + (g - y) * fit); b = clamp(y + (b - y) * fit);
    // Rec.709 weights describe LINEAR light; encode only after the final mixer.
    if (blackWhite) {
      const gray = r === g && g === b ? r : encode(wr * decode(r) + wg * decode(g) + wb * decode(b));
      result[0] = result[1] = result[2] = clamp(gray) * 255;
    } else {
      result[0] = r * 255; result[1] = g * 255; result[2] = b * 255;
    }
    return result;
  };
}
