export type DetailSettings = {
  details?: {
    sharpen?: number;
    texture?: number;
    clarity?: number;
    luminanceNoise?: number;
    chromaNoise?: number;
  };
  effects?: { vignette?: number; grain?: number };
};

const clamp = (value: number, low = 0, high = 255) => Math.max(low, Math.min(high, value));
const setting = (value: number | undefined, signed = false) =>
  Number.isFinite(value) ? clamp(value!, signed ? -100 : 0, 100) / 100 : 0;

export function hasDetailTools(edit: DetailSettings = {}): boolean {
  const d = edit.details, e = edit.effects;
  return !!(setting(d?.sharpen) || setting(d?.texture, true) || setting(d?.clarity, true)
    || setting(d?.luminanceNoise) || setting(d?.chromaNoise)
    || setting(e?.vignette, true) || setting(e?.grain));
}

// Compact bilateral weights reject hard edges outright; only nine taps per pixel.
function bilateral(source: Float32Array, guide: Float32Array, out: Float32Array,
  width: number, height: number, step: number, range: number): void {
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, center = source[i], luminance = guide[i];
    let total = 0, weights = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = clamp(x + dx * step, 0, width - 1);
      const yy = clamp(y + dy * step, 0, height - 1), j = yy * width + xx;
      const dc = (source[j] - center) / range, dl = (guide[j] - luminance) / 48;
      const color = Math.max(0, 1 - dc * dc), light = Math.max(0, 1 - dl * dl);
      const weight = color * color * light * light * (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
      total += source[j] * weight;
      weights += weight;
    }
    out[i] = total / weights;
  }
}

// Sliding, clipped windows: O(pixels), including large clarity radii at export size.
function boxBlur(source: Float32Array, out: Float32Array, scratch: Float32Array,
  width: number, height: number, radius: number): void {
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x <= Math.min(radius, width - 1); x++) sum += source[row + x];
    for (let x = 0; x < width; x++) {
      scratch[row + x] = sum / (Math.min(width - 1, x + radius) - Math.max(0, x - radius) + 1);
      if (x - radius >= 0) sum -= source[row + x - radius];
      if (x + radius + 1 < width) sum += source[row + x + radius + 1];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(radius, height - 1); y++) sum += scratch[y * width + x];
    for (let y = 0; y < height; y++) {
      out[y * width + x] = sum / (Math.min(height - 1, y + radius) - Math.max(0, y - radius) + 1);
      if (y - radius >= 0) sum -= scratch[(y - radius) * width + x];
      if (y + radius + 1 < height) sum += scratch[(y + radius + 1) * width + x];
    }
  }
}

function localContrast(luma: Float32Array, work: Float32Array, scratch: Float32Array,
  width: number, height: number, radius: number, amount: number, limit: number, threshold = 0): void {
  if (!amount) return;
  boxBlur(luma, work, scratch, width, height, radius);
  for (let i = 0; i < luma.length; i++) {
    const detail = luma[i] - work[i];
    const delta = Math.sign(detail) * Math.max(0, Math.abs(detail) - threshold);
    luma[i] = clamp(luma[i] + amount * clamp(delta, -limit, limit));
  }
}

function grainAt(x: number, y: number): number {
  let hash = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x5f356495) ^ 0x6a09e667;
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0xffffffff * 2 - 1;
}

/** In-place display-sRGB RGBA floats (finite RGB, 0..255), after global color and
 * before frames. Alpha is never read or written. Zero/missing is bitwise identity.
 * Dimensions must be positive safe integers with exactly width*height*4 elements;
 * invalid geometry throws before mutation, even for a neutral recipe.
 * Controls clamp to their declared ranges; non-finite controls mean zero.
 * Order: chroma/luma denoise, sharpen, texture, clarity, vignette, monochrome grain.
 * Positive vignette brightens corners; negative darkens, with the center unchanged.
 * Spatial tools allocate three float planes (12 bytes/pixel), or five with chroma
 * denoise (20 bytes/pixel), plus caller RGBA. Effects alone allocate no planes.
 * Allocation may fail; callers must enforce their own image-size/memory budget.
 */
export function applyDetailTools(data: Float32Array, width: number, height: number,
  edit: DetailSettings = {}): void {
  const count = width * height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || !Number.isSafeInteger(count * 4) || data.length !== count * 4) {
    throw new RangeError('Detail pixels require positive integer dimensions and exact RGBA length');
  }
  if (!hasDetailTools(edit)) return;
  const d = edit.details, e = edit.effects;
  const sharpen = setting(d?.sharpen), texture = setting(d?.texture, true);
  const clarity = setting(d?.clarity, true), ln = setting(d?.luminanceNoise), cn = setting(d?.chromaNoise);
  const vignette = setting(e?.vignette, true), grain = setting(e?.grain);
  const size = Math.min(width, height);
  let luma: Float32Array | undefined, red: Float32Array | undefined, blue: Float32Array | undefined;
  if (sharpen || texture || clarity || ln || cn) {
    // Allocate everything before any caller-owned pixel is written.
    luma = new Float32Array(count);
    if (cn) { red = new Float32Array(count); blue = new Float32Array(count); }
    const work = new Float32Array(count), scratch = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const p = i * 4, g = data[p + 1];
      const y = g + 0.2126 * (data[p] - g) + 0.0722 * (data[p + 2] - g);
      luma[i] = y;
      if (red && blue) { red[i] = data[p] - y; blue[i] = data[p + 2] - y; }
    }
    const step = Math.max(1, Math.round(size / 1200));
    // shortcut: scaled sparse taps approximate preview/export consistency; a
    // dense multiscale denoiser is needed for calibrated large-image noise removal.
    if (red && blue) {
      bilateral(red, luma, work, width, height, step, 20 + cn * 50);
      bilateral(blue, luma, scratch, width, height, step, 20 + cn * 50);
      for (let i = 0; i < count; i++) {
        red[i] += cn * (work[i] - red[i]); blue[i] += cn * (scratch[i] - blue[i]);
      }
    }
    if (ln) {
      bilateral(luma, luma, work, width, height, step, 12 + ln * 36);
      for (let i = 0; i < count; i++) luma[i] += ln * (work[i] - luma[i]);
    }
    localContrast(luma, work, scratch, width, height, step, sharpen, 24, 1.5);
    localContrast(luma, work, scratch, width, height, Math.max(1, Math.round(size / 200)), texture * 0.65, 24);
    localContrast(luma, work, scratch, width, height, Math.max(2, Math.round(size / 40)), clarity * 0.55, 40);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, p = i * 4;
    let r = data[p], g = data[p + 1], b = data[p + 2];
    if (luma) {
      const sourceY = g + 0.2126 * (r - g) + 0.0722 * (b - g);
      const cr = red ? red[i] : r - sourceY, cb = blue ? blue[i] : b - sourceY;
      r = luma[i] + cr; b = luma[i] + cb;
      g = luma[i] - (0.2126 * cr + 0.0722 * cb) / 0.7152;
    }
    if (vignette) {
      const nx = (2 * x + 1 - width) / width, ny = (2 * y + 1 - height) / height;
      const t = clamp((nx * nx + ny * ny - 0.1) / 1.9, 0, 1);
      const gain = 2 ** (vignette * t * t * (3 - 2 * t));
      r *= gain; g *= gain; b *= gain;
    }
    if (grain) {
      const noise = grainAt(Math.floor((x + 0.5) / size * 1024), Math.floor((y + 0.5) / size * 1024)) * grain * 12;
      r += noise; g += noise; b += noise;
    }
    data[p] = clamp(r); data[p + 1] = clamp(g); data[p + 2] = clamp(b);
  }
}
