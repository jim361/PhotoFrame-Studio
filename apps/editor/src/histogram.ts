export type Histogram = { red: number[]; green: number[]; blue: number[]; luminance: number[]; shadows: number; highlights: number; pixels: number };
export function histogram(data: Uint8ClampedArray, sampleLimit = Infinity): Histogram {
  const result: Histogram = { red: Array(256).fill(0), green: Array(256).fill(0), blue: Array(256).fill(0), luminance: Array(256).fill(0), shadows: 0, highlights: 0, pixels: 0 };
  const stride = Math.max(1, Math.ceil(data.length / 4 / sampleLimit)) * 4;
  for (let i = 0; i < data.length; i += stride) {
    if (!data[i + 3]) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    result.red[r]++; result.green[g]++; result.blue[b]++;
    result.luminance[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]++;
    if (Math.max(r, g, b) === 0) result.shadows++;
    if (Math.max(r, g, b) === 255) result.highlights++;
    result.pixels++;
  }
  return result;
}
export function showClipping(data: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4) {
    if (Math.max(data[i], data[i + 1], data[i + 2]) === 255) { data[i] = 255; data[i + 1] = 40; data[i + 2] = 40; }
    else if (Math.max(data[i], data[i + 1], data[i + 2]) === 0) { data[i] = 40; data[i + 1] = 100; data[i + 2] = 255; }
  }
}
