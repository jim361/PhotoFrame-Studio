import { createColorTransform } from './colorDetails.ts';
import type { ColorDetailSettings } from './colorDetails';
import { createFinishingTransform, getWhiteBalanceGains } from './colorTools.ts';
import type { ColorToolsSettings } from './colorTools';

export type Adjustments = {
  brightness: number; contrast: number; saturation: number; temperature: number;
  exposure?: number; highlights?: number; shadows?: number; whites?: number; blacks?: number;
};

export const defaultAdjustments: Required<Adjustments> = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  brightness: 0, temperature: 0, saturation: 0,
};

const keys = Object.keys(defaultAdjustments) as (keyof Adjustments)[];
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const setting = (value: number | undefined, limit = 100) => Number.isFinite(value) ? clamp(value!, -limit, limit) : 0;
const decode = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const encode = (value: number) => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
const tableSize = 4096;
const linearInput = Float64Array.from({ length: 256 }, (_, i) => decode(i / 255));
const encodedOutput = Float64Array.from({ length: tableSize + 1 }, (_, i) => encode(i / tableSize) * 255);

function lookup(table: Float64Array, value: number) {
  const position = clamp(value) * tableSize;
  const index = Math.min(tableSize - 1, Math.floor(position));
  return table[index] + (table[index + 1] - table[index]) * (position - index);
}

export function hasAdjustments(edit: Adjustments) {
  return keys.some(key => setting(edit[key], key === 'exposure' ? 3 : 100) !== 0);
}

function upperTones(value: number, amount: number, floor: number, compression: number, lift: number) {
  const distance = Math.max(0, value - floor);
  return amount < 0 ? value - distance + distance / (1 - compression * amount * distance)
    : value + lift * amount * distance * distance;
}

function toneTable(exposure: number, shadows: number, highlights: number, blacks: number, whites: number) {
  const luminance = new Float64Array(tableSize + 1);
  const lift = blacks > 0 ? new Float64Array(tableSize + 1) : undefined;
  for (let i = 0; i <= tableSize; i++) {
    let value = encode(i / tableSize * exposure);
    if (shadows && value < 0.65) {
      const t = value / 0.65;
      value = 0.65 * t / (t + (1 - t) * Math.exp(-2 * shadows * (1 - t)));
    }
    value = upperTones(value, highlights, 0.5, 4, 1.5);
    if (value < 0.25) {
      const beforeBlack = decode(value);
      value += 0.08 * blacks * (1 - value / 0.25) ** 2;
      if (lift) lift[i] = decode(value) - beforeBlack;
    }
    value = upperTones(value, whites, 0.8, 10, 4);
    luminance[i] = decode(Math.max(0, value));
  }
  return { luminance, lift };
}

// shortcut: display-ready sRGB point curves compress local contrast; revisit with the RAW/16-bit core.
export function applyAdjustments(data: Uint8ClampedArray | Float32Array, edit: Adjustments & ColorDetailSettings & ColorToolsSettings): void {
  const colorTransform = createColorTransform(edit);
  const finishing = createFinishingTransform(edit);
  const wb = getWhiteBalanceGains(edit);
  const whiteBalanced = wb.some(value => value !== 1);
  if (!hasAdjustments(edit) && !colorTransform && !finishing && !whiteBalanced) return;
  const exposure = 2 ** setting(edit.exposure, 3);
  const shadows = setting(edit.shadows) / 100;
  const highlights = setting(edit.highlights) / 100;
  const blacks = setting(edit.blacks) / 100;
  const whites = setting(edit.whites) / 100;
  const tones = shadows || highlights || blacks || whites ? toneTable(exposure, shadows, highlights, blacks, whites) : undefined;
  const linearProcessing = exposure !== 1 || !!tones || whiteBalanced;
  const brightness = 2 ** (setting(edit.brightness) / 100);
  const contrast = 1 + setting(edit.contrast) / 100;
  const saturation = 1 + setting(edit.saturation) / 100;
  const warmth = setting(edit.temperature) * 0.24;
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i], g = data[i + 1], b = data[i + 2];
    if (linearProcessing) {
      r = (Number.isInteger(r) ? linearInput[r] : decode(clamp(r / 255))) * wb[0];
      g = (Number.isInteger(g) ? linearInput[g] : decode(clamp(g / 255))) * wb[1];
      b = (Number.isInteger(b) ? linearInput[b] : decode(clamp(b / 255))) * wb[2];
      const sourceY = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const targetY = tones ? lookup(tones.luminance, sourceY) : sourceY * exposure;
      // A lifted black floor is a neutral offset, not an unbounded gain on near-black color noise.
      const offset = tones?.lift ? lookup(tones.lift, sourceY) : 0;
      const gain = sourceY > 0 ? Math.max(0, targetY - offset) / sourceY : 0;
      r = r * gain + offset; g = g * gain + offset; b = b * gain + offset;
      // Preserve luminance and hue direction by reducing chroma when a channel leaves sRGB.
      if (targetY >= 1) { r = g = b = 1; }
      else {
        const maximum = Math.max(r, g, b);
        if (maximum > 1) {
          const chroma = (1 - targetY) / (maximum - targetY);
          r = targetY + (r - targetY) * chroma;
          g = targetY + (g - targetY) * chroma;
          b = targetY + (b - targetY) * chroma;
        }
      }
      r = lookup(encodedOutput, r); g = lookup(encodedOutput, g); b = lookup(encodedOutput, b);
    }
    // Keep existing edits byte-for-byte compatible when all new controls are zero.
    r = ((r * brightness - 128) * contrast + 128) + warmth;
    g = ((g * brightness - 128) * contrast + 128);
    b = ((b * brightness - 128) * contrast + 128) - warmth;
    const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = gray + (r - gray) * saturation;
    g = gray + (g - gray) * saturation;
    b = gray + (b - gray) * saturation;
    if (colorTransform) {
      const color = colorTransform(r, g, b);
      r = color[0]; g = color[1]; b = color[2];
    }
    if (finishing) { const color = finishing(r, g, b); r = color[0]; g = color[1]; b = color[2]; }
    data[i] = clamp(r, 0, 255); data[i + 1] = clamp(g, 0, 255); data[i + 2] = clamp(b, 0, 255);
  }
}
