import { validatePerspective } from './nativePerspective.ts';
import { validateNativeMaskRange } from './nativeMaskRange.ts';
import type { NativeMaskRange } from './nativeMaskRange';
import type { Perspective } from './nativePerspective';
import schema from '../../../packages/lightcraft-bridge/control-schema.json' with { type: 'json' };

export const nativeSchema = schema;
export const nativeChannels = ['master', 'red', 'green', 'blue'] as const;
export type NativeChannel = typeof nativeChannels[number];
export type NativePoint = { x: number; y: number };
export type NativeComposition = {
  rotation: 0 | 90 | 180 | 270; flipX: boolean; flipY: boolean;
  angle?: number;
  perspective?: Perspective;
  crop: { x0: number; y0: number; x1: number; y1: number };
};
export type NativeMaskShape =
  | { kind: 'radial'; center: NativePoint; rx: number; ry: number; angle: number; feather: number }
  | { kind: 'linear'; start: NativePoint; end: NativePoint }
  | { kind: 'brush'; strokes: NativeBrushStroke[] };
export type NativeBrushStroke = {
  points: NativePoint[]; size: number; feather: number; flow: number; density: number; erase: boolean;
};
export const nativeBrushLimits = Object.freeze({ strokes: 64, points: 1024, dabs: 65_536, work: 128_000_000 });
export type NativeMask = {
  id: number; enabled: boolean; invert: boolean; shape: NativeMaskShape;
  range?: NativeMaskRange;
  adjust: { exposure: number; contrast: number; saturation: number; amount: number };
};
/** On the EXIF-oriented source, independent of subsequent crop, rotation, frame or LUT. */
export type DustMark = NativePoint & { radius: number; path?: [number,number][] };
export const scratchLimit = 20;
export const scratchLengthLimit = 4;
export const maxScratchRadius = .012;

export function strokeLength(mark: DustMark): number {
  let {x,y} = mark, length = 0;
  for (const [u,v] of mark.path ?? []) {
    length += Math.hypot(u-x,v-y);
    x=u; y=v;
  }
  return length;
}
export const dustLimit = 80;
export type NativeSettings = {
  format: 'photoframe-lightcraft'; version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8; revision: string; process: 2;
  controls: Record<string, number>;
  curves?: Partial<Record<NativeChannel, NativePoint[]>>;
  composition?: NativeComposition;
  treatment?: 'color' | 'bw';
  grainSeed?: number;
  masks?: NativeMask[];
  dust?: DustMark[];
};
export const initialNativeSettings = (): NativeSettings => ({
  format: 'photoframe-lightcraft', version: 1, revision: schema.revision, process: 2, controls: {},
});

// Both the UI and the Rust boundary use this allowlist. Never map a workspace v1 recipe here.
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('보정 객체 형식이 올바르지 않습니다.');
  return value as Record<string, unknown>;
}
function fields(value: unknown, required: string[], optional: string[] = []) {
  const input = object(value);
  if (required.some(key => !Object.hasOwn(input, key)) || Object.keys(input).some(key => !required.includes(key) && !optional.includes(key)))
    throw new Error('보정 객체의 필수 항목 또는 알 수 없는 항목을 확인해 주세요.');
  return input;
}
function number(value: unknown, min: number, max: number): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error('보정 수치의 범위가 올바르지 않습니다.');
}
function uint(value: unknown) { number(value, 0, 0xffff_ffff); if (!Number.isInteger(value)) throw new Error('보정 ID 또는 seed는 u32 정수여야 합니다.'); }
function point(value: unknown) { const p = fields(value, ['x', 'y']); number(p.x, 0, 1); number(p.y, 0, 1); }
function boolean(value: unknown) { if (typeof value !== 'boolean') throw new Error('보정 값은 true 또는 false여야 합니다.'); }
export function serializeNativeSettings(settings: NativeSettings): string {
  object(settings);
  if (settings.format !== 'photoframe-lightcraft' || ![1, 2, 3, 4, 5, 6, 7, 8].includes(settings.version) || settings.revision !== schema.revision || settings.process !== 2)
    throw new Error('지원하지 않는 엔진 보정 설정입니다.');
  fields(settings, ['format', 'version', 'revision', 'process', 'controls'], settings.version === 1 ? ['curves'] : ['curves', 'composition', 'treatment', 'grainSeed', 'masks', ...(settings.version >= 7 ? ['dust'] : [])]);
  if (settings.version >= 7) {
    if (!Array.isArray(settings.dust) || !settings.dust.length || settings.dust.length > dustLimit)
      throw new Error('먼지 보정은 사진마다 1~80개를 지정할 수 있습니다.');
    let strokes = 0, total = 0;
    for (const mark of settings.dust) {
      fields(mark, ['x', 'y', 'radius'], settings.version === 8 ? ['path'] : []);
      number(mark.x, 0, 1); number(mark.y, 0, 1); number(mark.radius, .0005, .025);
      if (!Object.hasOwn(mark, 'path')) continue;
      if (!Array.isArray(mark.path) || !mark.path.length || mark.path.length > 64 || mark.radius > maxScratchRadius)
        throw new Error('흠집 경로나 반경이 범위를 벗어났습니다.');
      for (const pair of mark.path) {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error('흠집 좌표 오류');
        number(pair[0], 0, 1); number(pair[1], 0, 1);
      }
      const length = strokeLength(mark);
      if (length < .0001) throw new Error('흠집 경로가 너무 짧습니다.');
      total += length;
      strokes++;
    }
    if ((settings.version === 8) !== (strokes > 0) || strokes > scratchLimit || total > scratchLengthLimit + 1e-9)
      throw new Error('흠집 보정 개수나 길이가 허용 범위를 벗어났습니다.');
  }
  object(settings.controls);
  for (const [id, value] of Object.entries(settings.controls)) {
    const control = schema.controls.find(item => item.id === id);
    if (!control || control.minVersion > settings.version || typeof value !== 'number' || !Number.isFinite(value) || value < control.min || value > control.max)
      throw new Error(`보정 항목의 범위를 벗어났습니다: ${id}`);
  }
  if (settings.curves !== undefined) {
    object(settings.curves);
    for (const [channel, points] of Object.entries(settings.curves)) {
      if (!(nativeChannels as readonly string[]).includes(channel) || !Array.isArray(points) || (points.length !== 0 && (points.length < 2 || points.length > 64)))
        throw new Error('커브 점의 개수가 올바르지 않습니다.');
      for (const [index, point] of points.entries()) {
        fields(point, ['x', 'y']);
        if (!point || Object.keys(point).length !== 2 || typeof point.x !== 'number' || typeof point.y !== 'number' ||
          !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1 ||
          (index > 0 && points[index - 1].x >= point.x)) throw new Error('커브 좌표가 올바르지 않습니다.');
      }
      if (points.length && (points[0].x !== 0 || points.at(-1)!.x !== 1)) throw new Error('커브 양 끝의 입력은 0과 1이어야 합니다.');
    }
  }
  if (settings.composition !== undefined) {
    const c = settings.composition;
    fields(c, ['rotation', 'flipX', 'flipY', 'crop'], [...(settings.version >= 3 ? ['angle'] : []), ...(settings.version >= 5 ? ['perspective'] : [])]);
    if (Object.hasOwn(c, 'perspective')) { fields(c.perspective, ['horizontal', 'vertical']); validatePerspective(c.perspective!); }
    if (Object.hasOwn(c, 'angle')) number(c.angle, -45, 45);
    if (![0, 90, 180, 270].includes(c.rotation)) throw new Error('회전은 0/90/180/270도여야 합니다.');
    boolean(c.flipX); boolean(c.flipY);
    const r = fields(c.crop, ['x0', 'y0', 'x1', 'y1']);
    for (const key of ['x0', 'y0', 'x1', 'y1']) number(r[key], 0, 1);
    if (c.crop.x0 >= c.crop.x1 || c.crop.y0 >= c.crop.y1) throw new Error('자르기 영역이 비어 있습니다.');
  }
  if (settings.treatment !== undefined && !['color', 'bw'].includes(settings.treatment)) throw new Error('흑백 처리 형식이 올바르지 않습니다.');
  if (Object.hasOwn(settings, 'treatment') && settings.treatment == null) throw new Error('흑백 처리 형식이 올바르지 않습니다.');
  if (Object.hasOwn(settings, 'grainSeed')) uint(settings.grainSeed);
  if (Object.hasOwn(settings, 'composition') && settings.composition == null) throw new Error('구도 형식이 올바르지 않습니다.');
  if (Object.hasOwn(settings, 'masks')) {
    if (!Array.isArray(settings.masks) || settings.masks.length > 8) throw new Error('부분 보정은 8개까지 지원합니다.');
    const ids = new Set<number>();
    let strokes = 0, points = 0;
    for (const m of settings.masks) {
      fields(m, ['id', 'enabled', 'invert', 'shape', 'adjust'], settings.version >= 6 ? ['range'] : []); uint(m.id);
      if (Object.hasOwn(m, 'range')) validateNativeMaskRange(m.range);
      if (ids.has(m.id)) throw new Error('부분 보정 ID가 중복됐습니다.'); ids.add(m.id);
      boolean(m.enabled); boolean(m.invert);
      object(m.shape);
      if (m.shape.kind === 'radial') {
        fields(m.shape, ['kind', 'center', 'rx', 'ry', 'angle', 'feather']); point(m.shape.center);
        number(m.shape.rx, 0, 2); number(m.shape.ry, 0, 2);
        if (!m.shape.rx || !m.shape.ry) throw new Error('부분 보정 반경은 양수여야 합니다.');
        number(m.shape.angle, -180, 180); number(m.shape.feather, 0, 100);
      } else if (m.shape.kind === 'linear') {
        fields(m.shape, ['kind', 'start', 'end']); point(m.shape.start); point(m.shape.end);
        if (m.shape.start.x === m.shape.end.x && m.shape.start.y === m.shape.end.y) throw new Error('선형 마스크의 두 점이 같습니다.');
      } else if (m.shape.kind === 'brush' && settings.version >= 4) {
        fields(m.shape, ['kind', 'strokes']);
        if (!Array.isArray(m.shape.strokes) || !m.shape.strokes.length) throw new Error('브러시 획이 비어 있습니다.');
        strokes += m.shape.strokes.length;
        if (strokes > nativeBrushLimits.strokes) throw new Error('브러시 획은 사진당 64개까지 지원합니다.');
        for (const stroke of m.shape.strokes) {
          fields(stroke, ['points', 'size', 'feather', 'flow', 'density', 'erase']);
          if (!Array.isArray(stroke.points) || !stroke.points.length) throw new Error('브러시 좌표가 비어 있습니다.');
          points += stroke.points.length;
          if (points > nativeBrushLimits.points) throw new Error('브러시 좌표는 사진당 1,024개까지 지원합니다.');
          for (const p of stroke.points) point(p);
          number(stroke.size, 0, .25);
          if (!stroke.size) throw new Error('브러시 반경은 양수여야 합니다.');
          number(stroke.feather, 0, 100); number(stroke.flow, 0, 100); number(stroke.density, 0, 100); boolean(stroke.erase);
        }
      } else throw new Error('지원하지 않는 마스크 형태입니다.');
      fields(m.adjust, ['exposure', 'contrast', 'saturation', 'amount']);
      number(m.adjust.exposure, -4, 4); number(m.adjust.contrast, -100, 100); number(m.adjust.saturation, -100, 100); number(m.adjust.amount, 0, 200);
    }
  }
  const json = JSON.stringify(settings);
  if (new TextEncoder().encode(json).length > 100_000) throw new Error('보정 설정이 너무 큽니다.');
  return json;
}

export const atLeastV2 = (value: NativeSettings): 2 | 3 | 4 | 5 | 6 | 7 | 8 => value.version === 1 ? 2 : value.version;

export function setNativeMaskRange(value: NativeSettings, id: number, range?: NativeMaskRange): NativeSettings {
  serializeNativeSettings(value);
  if (range !== undefined) validateNativeMaskRange(range);
  const mask = value.masks?.find(mask => mask.id === id);
  if (!mask) throw new Error('선택한 마스크가 없습니다.');
  if (JSON.stringify(mask.range) === JSON.stringify(range)) return value;
  const { range: _range, ...rest } = mask;
  const next = range === undefined ? rest : { ...rest, range: structuredClone(range) };
  const result: NativeSettings = { ...value, version: range === undefined || value.version >= 7 ? value.version : 6,
    masks: value.masks!.map(mask => mask.id === id ? next : mask) };
  serializeNativeSettings(result);
  return result;
}

export function setNativeControl(settings: NativeSettings, id: string, value: number): NativeSettings {
  const spec = schema.controls.find(item => item.id === id);
  if (!spec) throw new Error('알 수 없는 보정 항목입니다.');
  const controls = { ...settings.controls };
  // Omitting a neutral control preserves the engine defaults, including AsShot WB mode.
  if (value === spec.default) delete controls[id]; else controls[id] = value;
  const result: NativeSettings = { ...settings, version: spec.minVersion === 2 ? atLeastV2(settings) : settings.version, controls };
  serializeNativeSettings(result);
  return result;
}

export function withDust(value: NativeSettings, marks: readonly DustMark[]): NativeSettings {
  const { dust: _old, ...rest } = value;
  const result: NativeSettings = marks.length ? { ...rest, version: marks.some(m => m.path) ? 8 : 7, dust: structuredClone([...marks]) }
    : { ...rest, version: value.version >= 7 ? 6 : value.version };
  serializeNativeSettings(result);
  return result;
}

export const nativeIdentityCurve = (): NativePoint[] => [0, .25, .5, .75, 1].map(x => ({ x, y: x }));

/** Before comparison keeps the native composition and resets only the photo's look. */
export function neutralNativeSettings(value: NativeSettings): NativeSettings {
  serializeNativeSettings(value);
  return { ...initialNativeSettings(), version: value.version >= 7 ? 6 : value.version,
    ...(value.composition ? { composition: structuredClone(value.composition) } : {}) };
}

/** A color recipe never carries photo-specific composition or masks. */
export function nativeColorRecipe(value: NativeSettings): NativeSettings {
  serializeNativeSettings(value);
  const { composition: _composition, masks: _masks, dust: _dust, ...recipe } = structuredClone(value);
  if (recipe.version >= 4) {
    recipe.version = Object.hasOwn(recipe, 'treatment') || Object.hasOwn(recipe, 'grainSeed') ||
      schema.controls.some(control => control.minVersion === 2 && Object.hasOwn(recipe.controls, control.id)) ? 2 : 1;
  }
  return recipe;
}

/** Apply only the look, retaining the photo's own composition and masks. */
export function applyNativeColorRecipe(existing: NativeSettings, recipe: NativeSettings): NativeSettings {
  const { composition: _composition, masks: _masks, dust: _dust, ...look } = recipe.version >= 5 ? nativeColorRecipe(recipe) : recipe;
  return { ...look,
    version: existing.version >= look.version ? existing.version : look.version,
    ...(existing.composition ? { composition: existing.composition } : {}),
    ...(existing.masks ? { masks: existing.masks } : {}),
    ...(existing.dust ? { dust: existing.dust } : {}) };
}

/** Scan the original text after JSON.parse has checked its syntax. */
export function validateJsonKeys(text: string, mode: 'native' | 'workspace'): void {
  const native = mode === 'native';
  const stack: (Set<string> | null)[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{' || c === '[') { stack.push(c === '{' ? new Set() : null); if (native && stack.length > 20) throw new Error('보정 설정이 너무 복잡합니다.'); }
    else if (c === '}' || c === ']') stack.pop();
    else if (c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      let next = end + 1;
      while (/\s/.test(text[next] ?? '') && next < text.length) next++;
      if (text[next] === ':') {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        const keys = stack.at(-1)!;
        if (!keys || keys.has(key)) throw new Error(native ? '중복된 보정 항목이 있습니다.' : '사진 작업에 중복된 JSON 항목이 있습니다.');
        keys.add(key);
        // Rust's u32 fields reject float/exponent spellings, even if JSON.parse gives an integer.
        if (native && ['version', 'process', 'rotation', 'grainSeed', 'id'].includes(key)) {
          const token = text.slice(next + 1).trimStart().match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)?.[0];
          if (token && !/^(?:0|[1-9]\d*)$/.test(token)) throw new Error('정수 필드의 JSON 표기가 올바르지 않습니다.');
        }
      }
      i = end;
    }
  }
}

/** External recipe reader: JSON.parse alone discards duplicate keys before validation. */
export function parseNativeSettings(text: string): NativeSettings {
  if (new TextEncoder().encode(text).length > 100_000) throw new Error('보정 설정이 너무 큽니다.');
  const value: unknown = JSON.parse(text);
  validateJsonKeys(text, 'native');
  serializeNativeSettings(value as NativeSettings);
  return value as NativeSettings;
}
