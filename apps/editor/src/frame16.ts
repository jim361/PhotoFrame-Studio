import { yieldFrame16, checkFrame16Size, frame16BandRows, frame16Limits } from './frame16Resources.ts';
import { defaultMatteColor, frameCardBorderInterior, isFrameOutputColor } from './frame-ui/output.ts';
import type { FrameCard } from './frame-ui/output.ts';
import { paintBackdropRow, paintPaletteRow, paintPhotoBorderRow, resolvePhotoEffects } from './frame-ui/photoEffects.ts';
import type { PhotoEffects } from './frame-ui/photoEffects';
import { maxFrameEdge } from './photoLimits.ts';
export { checkFrame16Size } from './frame16Resources.ts';
export type Frame16Photo = { width: number; height: number; samples: Uint16Array; colorSpace: 'srgb' };
export type Frame16Rect = { x: number; y: number; width: number; height: number };
export type Frame16Layout = { width: number; height: number; drawRect: Frame16Rect; photoWindow: Frame16Rect; card?: FrameCard };


export function checkFrame16Photo(photo: Frame16Photo) {
  checkFrame16Size(photo.width, photo.height, true);
  if (photo.colorSpace !== 'srgb' || !(photo.samples instanceof Uint16Array) || photo.samples.length !== photo.width * photo.height * 3)
    throw new Error('보정된 sRGB RGB U16 사진이 필요합니다.');
}

/** New U16 output uses pixel-aligned placement; legacy Canvas geometry is unchanged. */
export function frame16Layout(layout: Frame16Layout): Frame16Layout {
  checkFrame16Size(layout.width, layout.height);
  const snap = (rect: Frame16Rect) => {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      || Math.abs(rect.x) > maxFrameEdge || Math.abs(rect.y) > maxFrameEdge || rect.width <= 0 || rect.height <= 0
      || rect.width > maxFrameEdge || rect.height > maxFrameEdge) throw new Error('16비트 프레임 사진 배치가 올바르지 않습니다.');
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
  };
  const { width, height, drawRect, photoWindow, card } = layout;
  const draw = snap(drawRect), window = snap(photoWindow);
  const fit = (axis: 'x' | 'y', extent: 'width' | 'height', edge: number) => {
    const start = window[axis], end = start + window[extent];
    if (start < 0 || start >= edge || end > edge + 1 || photoWindow[axis] + photoWindow[extent] > edge + 1)
      throw new Error('사진 창이 프레임 밖에 있습니다.');
    if (end <= edge) return;
    // Separate rounding can add one pixel. Fit a coincident draw axis too, but keep cover overhang.
    if (Math.abs(drawRect[axis] - photoWindow[axis]) <= 1e-7 && Math.abs(drawRect[extent] - photoWindow[extent]) <= 1e-7) {
      draw[axis] = start; draw[extent] = edge - start;
    }
    window[extent] = edge - start;
  };
  fit('x', 'width', width);
  fit('y', 'height', height);
  const axes = [['x', 'width'], ['y', 'height']] as const;
  if (axes.every(([axis, extent]) => drawRect[axis] <= photoWindow[axis] + 1e-7
    && drawRect[axis] + drawRect[extent] >= photoWindow[axis] + photoWindow[extent] - 1e-7)) {
    // Preserve cover after independent rounding by moving the draw, never enlarging it.
    for (const [axis, extent] of axes)
      draw[axis] = Math.max(window[axis] + window[extent] - draw[extent], Math.min(window[axis], draw[axis]));
  }
  const snapped = { width, height, drawRect: draw, photoWindow: window };
  if (card === undefined) return snapped;
  const { rect, radius, color, borderColor } = card;
  if (![rect.x, rect.y, rect.width, rect.height, radius, rect.x + rect.width, rect.y + rect.height].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0 || radius < 0
    || (color !== undefined && !isFrameOutputColor(color)) || (borderColor !== undefined && !isFrameOutputColor(borderColor)))
    throw new Error('16비트 프레임 카드 배치가 올바르지 않습니다.');
  return { ...snapped, card: { rect: { ...rect }, radius, ...(color !== undefined && { color }),
    ...(borderColor !== undefined && { borderColor }) } };
}

function cardScanline(card: FrameCard) {
  const { x: left, y: top, width, height } = card.rect;
  const right = left + width, bottom = top + height;
  const radius = Math.min(card.radius, width / 2, height / 2);
  const curveTop = top + radius, curveBottom = bottom - radius;
  const insets = new Float64Array(8);
  return (y: number) => {
    const startY = Math.max(top, y), endY = Math.min(bottom, y + 1);
    const rowCoverage = endY - startY;
    if (rowCoverage <= 0) return;

    // Integrate horizontal pixel overlap at each subrow.
    const subrows = startY < curveTop || endY > curveBottom ? insets.length : 1;
    const step = rowCoverage / subrows;
    let minInset = radius, maxInset = 0;
    for (let j = 0; j < subrows; j++) {
      const centerY = startY + (j + .5) * step;
      const distance = Math.max(0, curveTop - centerY, centerY - curveBottom);
      const inset = distance === 0 ? 0 : radius - Math.sqrt(Math.max(0, radius * radius - distance * distance));
      insets[j] = inset;
      minInset = Math.min(minInset, inset);
      maxInset = Math.max(maxInset, inset);
    }
    const start = Math.floor(left + minInset), end = Math.ceil(right - minInset);
    const solidStart = Math.ceil(left + maxInset), solidEnd = Math.floor(right - maxInset);
    return { start, end, solidStart, solidEnd, rowCoverage, coverage(x: number) {
      if (x < start || x >= end) return 0;
      if (x >= solidStart && x < solidEnd) return rowCoverage;
      let covered = 0;
      for (let j = 0; j < subrows; j++) {
        const inset = insets[j];
        covered += Math.max(0, Math.min(x + 1, right - inset) - Math.max(x, left + inset));
      }
      return covered * step;
    } };
  };
}

const rgb16 = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) * 257);

function clipFrame16CardRows(width: number, card: FrameCard) {
  const outer = cardScanline(card);
  const border = card.borderColor === undefined ? undefined : rgb16(card.borderColor);
  const interior = border && frameCardBorderInterior(card);
  const inner = interior && cardScanline(interior);
  const matte = rgb16(card.color ?? defaultMatteColor);
  const blackMatte = matte.every(sample => sample === 0);
  const fill = (samples: Uint16Array, start: number, end: number) => {
    if (blackMatte) samples.fill(0, start, end);
    else for (let i = start; i < end; i += 3) {
      samples[i] = matte[0]; samples[i + 1] = matte[1]; samples[i + 2] = matte[2];
    }
  };
  return (samples: Uint16Array, row: number, y: number) => {
    const edge = outer(y);
    const start = Math.max(0, edge?.start ?? width), end = Math.min(width, edge?.end ?? 0);
    if (!edge || start >= end) {
      fill(samples, row, row + width * 3);
      return;
    }
    fill(samples, row, row + start * 3);
    fill(samples, row + end * 3, row + width * 3);
    const inside = border ? inner?.(y) : edge;
    for (let x = start; x < end; x++) {
      if (inside?.rowCoverage === 1 && x >= inside.solidStart && x < inside.solidEnd) {
        x = inside.solidEnd - 1;
        continue;
      }
      const coverage = edge.coverage(x);
      const visible = Math.min(coverage, inside?.coverage(x) ?? 0);
      const i = row + x * 3;
      for (let c = 0; c < 3; c++) {
        samples[i + c] = Math.round(samples[i + c] * visible + matte[c] * (1 - coverage) + (border?.[c] ?? 0) * (coverage - visible));
      }
    }
  };
}

/** Compose opaque RGB16 in bands. Straight-alpha decoration blends in encoded sRGB. */
export function frame16BandComposer(photo: Frame16Photo, layout: Frame16Layout, background: string,
  coverDecorations = false, effects?: PhotoEffects) {
  checkFrame16Photo(photo);
  const { width, height, drawRect: draw, photoWindow: window, card } = frame16Layout(layout);
  if (draw.width > photo.width || draw.height > photo.height) throw new Error('16비트 사진을 확대하지 않습니다.');
  if (!/^#[0-9a-f]{6}$/i.test(background)) throw new Error('프레임 배경은 sRGB 6자리 색상이어야 합니다.');
  const bg = rgb16(background);
  const colors = effects && resolvePhotoEffects(effects, photo, draw, window);
  const backdrop = colors?.backdrop;
  const stride = width * 3;
  const backgroundRow = new Uint16Array(stride);
  for (let x = 0; x < stride; x += 3) backgroundRow.set(bg, x);
  const clipCardRow = card && clipFrame16CardRows(width, card);
  const photoLeft = Math.max(draw.x, window.x), photoRight = Math.min(draw.x + draw.width, window.x + window.width);
  const photoTop = Math.max(draw.y, window.y), photoBottom = Math.min(draw.y + draw.height, window.y + window.height);
  const unscaled = photo.width === draw.width && photo.height === draw.height;
  return (top: number, rows: number, decoration?: Uint8ClampedArray) => {
    if (!Number.isInteger(top) || top < 0 || !Number.isInteger(rows) || rows < 1
      || rows > frame16BandRows(width) || top + rows > height) throw new RangeError('16비트 합성 띠가 프레임 밖에 있습니다.');
    if (decoration !== undefined && (!(decoration instanceof Uint8ClampedArray) || decoration.length !== width * rows * 4))
      throw new Error('장식 띠 크기가 올바르지 않습니다.');
    const samples = new Uint16Array(rows * stride);
    for (let localY = 0; localY < rows; localY++) {
      const y = top + localY, rowStart = localY * stride;
      const photoRow = y >= photoTop && y < photoBottom && photoLeft < photoRight;
      if (!photoRow || photoLeft > 0 || photoRight < width) samples.set(backgroundRow, rowStart);
      if (backdrop) paintBackdropRow(samples, rowStart, y, backdrop);
      if (colors?.photoBorder) paintPhotoBorderRow(samples, rowStart, y, colors.photoBorder);
      if (photoRow && unscaled) {
        const source = ((y - draw.y) * photo.width + photoLeft - draw.x) * 3;
        samples.set(photo.samples.subarray(source, source + (photoRight - photoLeft) * 3), rowStart + photoLeft * 3);
      } else if (photoRow) {
        const sy = Math.max(0, Math.min(photo.height - 1, (y - draw.y + .5) * photo.height / draw.height - .5));
        const y0 = Math.floor(sy), y1 = Math.min(y0 + 1, photo.height - 1);
        for (let x = photoLeft; x < photoRight; x++) {
          const i = rowStart + x * 3;
          const sx = Math.max(0, Math.min(photo.width - 1, (x - draw.x + .5) * photo.width / draw.width - .5));
          const x0 = Math.floor(sx), x1 = Math.min(x0 + 1, photo.width - 1);
          for (let c = 0; c < 3; c++) {
            const top = photo.samples[(y0 * photo.width + x0) * 3 + c] * (1 - sx + x0) + photo.samples[(y0 * photo.width + x1) * 3 + c] * (sx - x0);
            const bottom = photo.samples[(y1 * photo.width + x0) * 3 + c] * (1 - sx + x0) + photo.samples[(y1 * photo.width + x1) * 3 + c] * (sx - x0);
            samples[i + c] = Math.round(top * (1 - sy + y0) + bottom * (sy - y0));
          }
        }
      }
      if (coverDecorations) clipCardRow?.(samples, rowStart, y);
      if (decoration) {
        const decorationRowStart = localY * width * 4;
        for (let x = 0; x < width; x++) {
          const p = decorationRowStart + x * 4, alpha = decoration[p + 3];
          if (alpha === 0) continue;
          if (!coverDecorations && photoRow && x >= photoLeft && x < photoRight)
            throw new Error('장식 레이어가 사진 영역과 겹칩니다. 사진의 U16 샘플을 보존할 수 없습니다.');
          const i = rowStart + x * 3;
          for (let c = 0; c < 3; c++)
            samples[i + c] = Math.round((decoration[p + c] * 257 * alpha + samples[i + c] * (255 - alpha)) / 255);
        }
      }
      if (colors?.swatches) paintPaletteRow(samples, rowStart, y, colors.swatches);
      if (!coverDecorations) clipCardRow?.(samples, rowStart, y);
    }
    return samples;
  };
}

type Decoration = Uint8ClampedArray | ((y: number, rows: number) => Uint8ClampedArray);
function* composeFrame16Steps(photo: Frame16Photo, layout: Frame16Layout, background: string,
  decoration?: Decoration, signal?: AbortSignal, coverDecorations = false, effects?: PhotoEffects): Generator<void, Frame16Photo> {
  signal?.throwIfAborted();
  const compose = frame16BandComposer(photo, layout, background, coverDecorations, effects);
  const { width, height } = layout;
  if (decoration !== undefined && typeof decoration !== 'function' && (!(decoration instanceof Uint8ClampedArray) || decoration.length !== width * height * 4))
    throw new Error('프레임 장식은 출력 크기의 RGBA8 레이어여야 합니다.');
  const layerBytes = typeof decoration === 'function' ? 0 : decoration?.byteLength ?? 0;
  if (photo.samples.byteLength + width * height * 6 + layerBytes + 16 * 1024 * 1024 > frame16Limits.managedBytes)
    throw new Error('16비트 프레임의 임시 버퍼 예산을 넘습니다. 출력 크기를 줄여 주세요.');
  const samples = new Uint16Array(width * height * 3);
  const bandRows = frame16BandRows(width);
  for (let y = 0; y < height; y += bandRows) {
    yield;
    signal?.throwIfAborted();
    const rows = Math.min(bandRows, height - y);
    const band = typeof decoration === 'function' ? decoration(y, rows) : decoration?.subarray(y * width * 4, (y + rows) * width * 4);
    if (typeof decoration === 'function' && band === undefined) throw new Error('장식 띠 크기가 올바르지 않습니다.');
    samples.set(compose(y, rows, band), y * width * 3);
  }
  return { width, height, samples, colorSpace: 'srgb' };
}

/** Synchronous reference API for callers that need a materialized frame. */
export function composeFrame16(photo: Frame16Photo, layout: Frame16Layout, background: string,
  decoration?: Decoration, signal?: AbortSignal, coverDecorations = false, effects?: PhotoEffects): Frame16Photo {
  const steps = composeFrame16Steps(photo, layout, background, decoration, signal, coverDecorations, effects);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

export async function composeFrame16Async(photo: Frame16Photo, layout: Frame16Layout, background: string,
  decoration?: Decoration, signal?: AbortSignal, coverDecorations = false, effects?: PhotoEffects): Promise<Frame16Photo> {
  const steps = composeFrame16Steps(photo, layout, background, decoration, signal, coverDecorations, effects);
  try {
    for (;;) { const step = steps.next(); if (step.done) return step.value; await yieldFrame16(signal); }
  } finally { steps.return(undefined as never); }
}
