export const gold200 = 'kodak-gold-200-e7022-v1';
export const portra400 = 'kodak-portra-400-e4050-v1';
export const ektar100 = 'kodak-ektar-100-e4046-v1';
export const silverNoir = 'silver-noir-v1';
export const coastalBlue = 'coastal-blue-v1';
export const amberFade = 'amber-fade-v1';
export const filmLookOptions = Object.freeze({
  [gold200]: { name: 'Kodak Gold 200', group: 'film', source: 'E-7022', hint: '따뜻한 일상 사진' },
  [portra400]: { name: 'Kodak Portra 400', group: 'film', source: 'E-4050', hint: '부드럽고 차분한 인물 톤' },
  [ektar100]: { name: 'Kodak Ektar 100', group: 'film', source: 'E-4046', hint: '색이 진하고 또렷한 풍경 톤' },
  [silverNoir]: { name: '실버 누아르', group: 'creative', hint: '깊은 검정과 또렷한 흑백 대비' },
  [coastalBlue]: { name: '코스탈 블루', group: 'creative', hint: '청록 그림자와 깨끗한 하이라이트' },
  [amberFade]: { name: '앰버 페이드', group: 'creative', hint: '부드러운 검정과 따뜻한 호박빛' },
} as const);
export type FilmLookId = keyof typeof filmLookOptions;
export type FilmLook = { id: FilmLookId; strength: number };

export function isFilmLookId(id: unknown): id is FilmLookId {
  return typeof id === 'string' && Object.hasOwn(filmLookOptions, id);
}

export function validFilmLook(value: unknown): value is FilmLook {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const look = value as Partial<FilmLook>;
  return Object.keys(value).length === 2 && isFilmLookId(look.id) && typeof look.strength === 'number'
    && Number.isInteger(look.strength) && look.strength >= 0 && look.strength <= 100;
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const toLinear = (x: number) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
const toSrgb = (x: number) => x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;

// Sparse approximations of E-7022 Status M characteristic curves (red, green, blue).
// See docs/GOLD_200_LOOK.md for the graph conditions, transcription and display assumptions.
const logH = [-2.65, -2.4, -2, -1.6, -1.14, -0.8, -0.4, 0, 0.8];
const curves = [
  [0.27, 0.31, 0.46, 0.67, 0.92, 1.11, 1.33, 1.54, 1.81],
  [0.68, 0.74, 0.90, 1.12, 1.39, 1.58, 1.80, 2.02, 2.28],
  [0.97, 1.01, 1.19, 1.43, 1.74, 1.93, 2.17, 2.41, 2.72],
];
const density = (curve: number[], x: number, knots = logH) => {
  const upper = knots.findIndex(v => v > x);
  return upper < 0 ? curve.at(-1)! : upper === 0 ? curve[0]
    : mix(curve[upper - 1], curve[upper], (x - knots[upper - 1]) / (knots[upper] - knots[upper - 1]));
};
export const gold200LutSize = 33;
const cells = gold200LutSize - 1;
const neutral = 0.18, reference = -1.14;

/** Frozen v1 recipe: display sRGB in and out; film density is a shaping input, not a scanner model. */
export function buildGold200Lut(): Float32Array<ArrayBuffer> {
  const lut = new Float32Array(gold200LutSize ** 3 * 3);
  const channels = curves.map(curve => {
    const mid = density(curve, reference);
    const slope = (density(curve, -0.8) - density(curve, -1.6)) / 0.8;
    const relative = (x: number) => 10 ** ((density(curve, x) - mid) / slope);
    const floor = relative(logH[0]), white = relative(reference - Math.log10(neutral));
    return Array.from({ length: gold200LutSize }, (_, i) => {
      const lin = toLinear(i / cells);
      const exposure = lin === 0 ? logH[0] : reference + Math.log10(lin / neutral);
      const v = relative(exposure);
      const normalized = v < 1 ? neutral * (v - floor) / (1 - floor)
        : neutral + (1 - neutral) * (v - 1) / (white - 1);
      return toSrgb(clamp(mix(lin, normalized, 0.72)));
    });
  });
  let i = 0;
  for (const b of channels[2]) for (const g of channels[1]) for (const r of channels[0]) {
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const saturation = Math.min(1.12, max > y ? (1 - y) / (max - y) : 1.12,
      min < y ? y / (y - min) : 1.12);
    lut[i++] = clamp(y + (r - y) * saturation);
    lut[i++] = clamp(y + (g - y) * saturation);
    lut[i++] = clamp(y + (b - y) * saturation);
  }
  return lut;
}

// Status M R/G/B from sparse readings of the published curve models. Display tuning below is PhotoFrame's.
// Freeze each recipe under its ID: changing these values requires a new ID.
const stockRecipes = {
  [portra400]: {
    logH: [-3.25, -2.85, -2.6, -2.3, -1.9, -1.44, -1.1, -0.695, 0.2], reference: -1.44,
    curves: [
      [0.222, 0.241, 0.299, 0.437, 0.644, 0.886, 1.07, 1.294, 1.803],
      [0.648, 0.67, 0.735, 0.882, 1.107, 1.362, 1.551, 1.774, 2.263],
      [0.87, 0.923, 1.038, 1.22, 1.471, 1.762, 1.978, 2.238, 2.815],
    ],
    toneMix: 0.67, contrast: 0.9, saturation: 0.92,
  },
  [ektar100]: {
    logH: [-2.8, -2.4, -2.2, -2, -1.75, -1.5, -1.1, -0.84, -0.5, -0.095, 0.35, 0.8], reference: -0.84,
    curves: [
      [0.212, 0.227, 0.25, 0.299, 0.408, 0.536, 0.774, 0.925, 1.119, 1.34, 1.575, 1.788],
      [0.637, 0.646, 0.672, 0.723, 0.843, 0.992, 1.227, 1.378, 1.575, 1.798, 2.028, 2.247],
      [0.852, 0.88, 0.923, 1.022, 1.177, 1.343, 1.609, 1.779, 2.003, 2.278, 2.549, 2.818],
    ],
    toneMix: 0.82, contrast: 1.1, saturation: 1.23,
  },
};

function buildStockLut(id: keyof typeof stockRecipes): Float32Array {
  const { logH, reference, curves, toneMix, contrast, saturation } = stockRecipes[id];
  const channels = curves.map(curve => {
    const at = (x: number) => density(curve, x, logH);
    const mid = at(reference);
    const slope = (at(reference + 0.4) - at(reference - 0.4)) / 0.8;
    const relative = (x: number) => 10 ** ((at(x) - mid) / slope);
    const floor = relative(logH[0]), white = relative(reference - Math.log10(neutral));
    return Array.from({ length: gold200LutSize }, (_, i) => {
      if (i === 0 || i === cells) return i / cells;
      const lin = toLinear(i / cells);
      const v = relative(reference + Math.log10(lin / neutral));
      const normalized = clamp(v < 1 ? neutral * (v - floor) / (1 - floor)
        : neutral + (1 - neutral) * (v - 1) / (white - 1));
      const toned = normalized < neutral ? neutral * (normalized / neutral) ** contrast
        : 1 - (1 - neutral) * ((1 - normalized) / (1 - neutral)) ** contrast;
      return mix(lin, toned, toneMix);
    });
  });
  const lut = new Float32Array(gold200LutSize ** 3 * 3);
  let i = 0;
  for (const b of channels[2]) for (const g of channels[1]) for (const r of channels[0]) {
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const boundary = Math.min(max > y ? (1 - y) / (max - y) : Infinity, min < y ? y / (y - min) : Infinity);
    // Leave a quarter of the available gamut headroom when increasing chroma.
    const s = saturation <= 1 ? saturation : 1 + Math.min(saturation - 1, (boundary - 1) * 0.75);
    lut[i++] = toSrgb(clamp(y + (r - y) * s));
    lut[i++] = toSrgb(clamp(y + (g - y) * s));
    lut[i++] = toSrgb(clamp(y + (b - y) * s));
  }
  return lut;
}

// These display-sRGB recipes are frozen under their v1 IDs, just like the film looks.
const creativeRecipes = {
  [silverNoir]: (_r: number, _g: number, _b: number, y: number) => {
    const gray = toSrgb(y);
    const tone = gray * gray * (3 - 2 * gray);
    return [tone, tone, tone];
  },
  [coastalBlue]: (r: number, g: number, b: number, y: number) => {
    const gray = toSrgb(y), tint = Math.sqrt(gray) * (1 - gray);
    return [mix(gray, r, .85) - .37 * tint, mix(gray, g, .85) + .12 * tint, mix(gray, b, .85) + .3 * tint];
  },
  [amberFade]: (r: number, g: number, b: number, y: number) => {
    const gray = toSrgb(y), tint = Math.sin(Math.PI * gray);
    return [.11 + .87 * mix(gray, r, .7) + .1 * tint, .085 + .88 * mix(gray, g, .7), .07 + .83 * mix(gray, b, .7) - .13 * tint];
  },
};

function buildCreativeLut(recipe: typeof creativeRecipes[keyof typeof creativeRecipes]): Float32Array {
  const lut = new Float32Array(gold200LutSize ** 3 * 3);
  const linear = Array.from({ length: gold200LutSize }, (_, i) => toLinear(i / cells));
  let i = 0;
  for (let b = 0; b <= cells; b++) for (let g = 0; g <= cells; g++) for (let r = 0; r <= cells; r++) {
    const luma = .2126 * linear[r] + .7152 * linear[g] + .0722 * linear[b];
    for (const sample of recipe(r / cells, g / cells, b / cells, luma)) lut[i++] = clamp(sample);
  }
  return lut;
}

const tables = new Map<FilmLookId, Float32Array>();

/** Call only for owned, already-rendered sRGB samples. Leaves alpha and the source file intact. */
export async function applyFilmLook(
  pixels: Uint8Array | Uint8ClampedArray | Uint16Array, stride: 3 | 4, look: FilmLook | undefined,
  check: () => void = () => {},
) {
  if (!look) return;
  if (!validFilmLook(look) || pixels.length % stride) throw new Error('룩 설정이 올바르지 않습니다.');
  if (look.strength === 0) return;
  let lut = tables.get(look.id);
  if (!lut) {
    if (look.id === gold200) lut = buildGold200Lut();
    else if (look.id === portra400 || look.id === ektar100) lut = buildStockLut(look.id);
    else lut = buildCreativeLut(creativeRecipes[look.id]);
    tables.set(look.id, lut);
  }
  const max = pixels instanceof Uint16Array ? 65535 : 255;
  const strength = look.strength / 100, n = gold200LutSize, green = n * 3, blue = n * green;
  const scale = cells / max, chunk = 262144 * stride;
  for (let start = 0; start < pixels.length; start += chunk) {
    check();
    const end = Math.min(start + chunk, pixels.length);
    for (let i = start; i < end; i += stride) {
      const r = pixels[i] * scale, g = pixels[i + 1] * scale, b = pixels[i + 2] * scale;
      const ri = Math.min(Math.floor(r), cells - 1), gi = Math.min(Math.floor(g), cells - 1), bi = Math.min(Math.floor(b), cells - 1);
      const rf = r - ri, gf = g - gi, bf = b - bi;
      const base = ri * 3 + gi * green + bi * blue;
      for (let c = 0; c < 3; c++) {
        const p = base + c;
        const low = mix(mix(lut[p], lut[p + 3], rf), mix(lut[p + green], lut[p + green + 3], rf), gf);
        const hi = mix(mix(lut[p + blue], lut[p + blue + 3], rf), mix(lut[p + blue + green], lut[p + blue + green + 3], rf), gf);
        pixels[i + c] = Math.round(mix(pixels[i + c], mix(low, hi, bf) * max, strength));
      }
    }
    if (end < pixels.length) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  check();
}
