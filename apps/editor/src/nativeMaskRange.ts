export type NativeMaskRange =
  | { kind: 'luminance'; min: number; max: number; feather: number }
  | { kind: 'color'; sample: { r: number; g: number; b: number }; tolerance: number };

function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)))
    throw new Error('범위 선택의 항목을 확인해 주세요.');
}
function number(value: unknown, min: number, max: number): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new Error('범위 선택의 수치가 올바르지 않습니다.');
}
export function validateNativeMaskRange(value: unknown): asserts value is NativeMaskRange {
  const kind = value && typeof value === 'object' ? (value as NativeMaskRange).kind : undefined;
  if (kind === 'luminance') {
    fields(value, ['kind', 'min', 'max', 'feather']);
    number(value.min, 0, 1); number(value.max, 0, 1); number(value.feather, .001, 1);
    if (value.min > value.max) throw new Error('명도 범위의 최소값이 최대값보다 큽니다.');
  } else if (kind === 'color') {
    fields(value, ['kind', 'sample', 'tolerance']); fields(value.sample, ['r', 'g', 'b']);
    for (const channel of ['r', 'g', 'b']) number(value.sample[channel], 0, 1);
    number(value.tolerance, 0, 100);
  } else throw new Error('지원하지 않는 범위 선택입니다.');
}

export function maskRangeColorHex(sample: { r: number; g: number; b: number }): string {
  return '#' + [sample.r, sample.g, sample.b].map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('');
}
export function maskRangeColorSample(hex: string): { r: number; g: number; b: number } {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('기준 색상은 #RRGGBB 형식이어야 합니다.');
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
  return { r: channels[0], g: channels[1], b: channels[2] };
}
