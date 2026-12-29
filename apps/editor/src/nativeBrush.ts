import { nativeBrushLimits, serializeNativeSettings } from './nativeSettings.ts';
import type { NativeBrushStroke, NativePoint, NativeSettings } from './nativeSettings';
import { compositionOf, orientedSize, outputToNative, validNativeCrop, validateNativeMaskSize } from './nativeComposition.ts';

type Rect = { left: number; top: number; width: number; height: number };
/** Full rendered photo bounds (possibly offscreen at 1:1) and its visible viewport, in CSS pixels. */
export type BrushViewport = { photo: Rect; clip: Rect };
export type BrushSample = { pointerId: number; clientX: number; clientY: number };
export type BrushOptions = Omit<NativeBrushStroke, 'points'>;

function validRect(rect: Rect) {
  return [rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
}
function contains(rect: Rect, sample: BrushSample) {
  return sample.clientX >= rect.left && sample.clientX <= rect.left + rect.width
    && sample.clientY >= rect.top && sample.clientY <= rect.top + rect.height;
}
export function brushInputPoint(value: NativeSettings, width: number, height: number, view: BrushViewport, sample: BrushSample): NativePoint | null {
  if (!validRect(view.photo) || !validRect(view.clip)) throw new Error('브러시 사진 표시 영역이 올바르지 않습니다.');
  if (![sample.clientX, sample.clientY].every(Number.isFinite) || !contains(view.photo, sample) || !contains(view.clip, sample)) return null;
  const p = outputToNative(value, { x: (sample.clientX - view.photo.left) / view.photo.width,
    y: (sample.clientY - view.photo.top) / view.photo.height }, width, height);
  if (p.x < -1e-12 || p.y < -1e-12 || p.x > 1 + 1e-12 || p.y > 1 + 1e-12) return null;
  return { x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)) };
}

/** Use the full photo rect, never the clipped 1:1 viewport or frame bounds. */
export function brushRadiusFromCss(value: NativeSettings, width: number, height: number, photo: Rect, radius: number) {
  if (!validRect(photo) || !Number.isFinite(radius) || radius <= 0) throw new Error('브러시 반경이 올바르지 않습니다.');
  const size = orientedSize(value, width, height), crop = compositionOf(value).crop;
  return radius * size.width * (crop.x1 - crop.x0) / (photo.width * Math.max(size.width, size.height));
}

/** Same conservative work budget as settings.rs, including disabled/neutral masks. */
export function validateNativeBrushRender(value: NativeSettings, width: number, height: number) {
  serializeNativeSettings(value);
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('원본 크기가 올바르지 않습니다.');
  const size = orientedSize(value, width, height);
  if (!validNativeCrop(compositionOf(value), size)) throw new Error('자르기 영역은 사진 안에 있어야 합니다.');
  let dabs = 0, work = 0;
  for (const mask of value.masks ?? []) {
    validateNativeMaskSize(mask, size);
    if (mask.shape.kind !== 'brush') continue;
    for (const stroke of mask.shape.strokes) {
      const radius = stroke.size * Math.max(width, height), spacing = Math.max(radius / 4, .5);
      let count = 1;
      for (let i = 1; i < stroke.points.length; i++) {
        const a = stroke.points[i - 1], b = stroke.points[i];
        const distance = Math.hypot((b.x - a.x) * size.width, (b.y - a.y) * size.height);
        count += Math.ceil(distance / spacing) + 1;
      }
      dabs += count;
      work += count * (2 * radius + 3) ** 2 + width * height;
      if (dabs > nativeBrushLimits.dabs || work > nativeBrushLimits.work) throw new Error('브러시 렌더 한도를 초과했습니다. 획이나 반경을 줄여 주세요.');
    }
  }
}

/** A detached gesture: commit once on pointer-up, cancel on lost capture/photo/view change. */
export class NativeBrushGesture {
  private readonly base: NativeSettings;
  private readonly token: string;
  private readonly view: BrushViewport;
  private readonly options: BrushOptions;
  private readonly photoId: string;
  private readonly width: number;
  private readonly height: number;
  private readonly pointer: number;
  private readonly maskId: number | null;
  private strokes: NativeBrushStroke[] = [];
  private active = false;
  private ended = false;

  constructor(value: NativeSettings, photoId: string, width: number, height: number, view: BrushViewport,
    maskId: number | null, options: BrushOptions, down: BrushSample & { isPrimary: boolean; button: number }) {
    if (!down.isPrimary || down.button !== 0 || !Number.isSafeInteger(down.pointerId)) throw new Error('기본 포인터의 왼쪽 버튼으로 시작해 주세요.');
    validateNativeBrushRender(value, width, height);
    if (maskId !== null && !value.masks?.some(m => m.id === maskId && m.shape.kind === 'brush')) throw new Error('선택한 브러시 마스크가 없습니다.');
    if (maskId === null && ((value.masks?.length ?? 0) >= 8 || options.erase)) throw new Error('새 브러시 마스크를 추가할 수 없습니다.');
    this.base = structuredClone(value); this.token = serializeNativeSettings(value);
    this.view = structuredClone(view); this.options = structuredClone(options);
    this.photoId = photoId; this.width = width; this.height = height; this.pointer = down.pointerId; this.maskId = maskId;
    if (!brushInputPoint(value, width, height, view, down)) throw new Error('사진 안에서 브러시를 시작해 주세요.');
    this.move(down);
  }

  move(sample: BrushSample) {
    if (this.ended || sample.pointerId !== this.pointer) return;
    const p = brushInputPoint(this.base, this.width, this.height, this.view, sample);
    if (!p) { this.active = false; return; }
    const next = structuredClone(this.strokes);
    if (!this.active) next.push({ ...this.options, points: [p] });
    else {
      const points = next.at(-1)!.points, previous = points.at(-1)!;
      const size = orientedSize(this.base, this.width, this.height);
      if (Math.hypot((p.x - previous.x) * size.width, (p.y - previous.y) * size.height) <= 1e-6) return;
      points.push(p);
    }
    // Reject the attempted change atomically; never silently truncate a stroke on save/render.
    try { validateNativeBrushRender(this.settings(next), this.width, this.height); }
    catch (error) { this.cancel(); throw error; }
    this.strokes = next; this.active = true;
  }

  private settings(strokes: NativeBrushStroke[]): NativeSettings {
    const result = structuredClone(this.base);
    result.version = Math.max(4, result.version) as NativeSettings['version'];
    result.masks ??= [];
    const mask = result.masks.find(m => m.id === this.maskId);
    if (mask?.shape.kind === 'brush') mask.shape.strokes.push(...structuredClone(strokes));
    else {
      const ids = new Set(result.masks.map(m => m.id));
      let id = 1; while (ids.has(id)) id++;
      result.masks.push({ id, enabled: true, invert: false,
        adjust: { exposure: 0, contrast: 0, saturation: 0, amount: 100 },
        shape: { kind: 'brush', strokes: structuredClone(strokes) } });
    }
    return result;
  }

  finish(current: NativeSettings, photoId: string): NativeSettings {
    if (this.ended) throw new Error('이미 종료된 브러시 입력입니다.');
    this.ended = true;
    if (photoId !== this.photoId || serializeNativeSettings(current) !== this.token) throw new Error('사진이나 보정이 바뀌어 브러시 입력을 취소했습니다.');
    const result = this.settings(this.strokes);
    validateNativeBrushRender(result, this.width, this.height);
    return result;
  }

  preview(): NativeSettings { return this.settings(this.strokes); }

  cancel() { this.ended = true; this.strokes = []; }
}
