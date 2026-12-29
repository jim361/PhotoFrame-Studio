import type { Edit } from './editor';
import { defaultAdjustments } from './adjustments.ts';

// Explicit allowlist: never merge untrusted JSON into live state, nor load paths/URLs from recipes.
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) throw new Error('보정 레시피 형식이 올바르지 않습니다.');
  return v as Record<string, unknown>;
};
function numbers(v: unknown, limits: Record<string, [number, number]>): Record<string, number> {
  const input = object(v), result: Record<string, number> = {};
  for (const [key, value] of Object.entries(input)) {
    const range = Object.hasOwn(limits, key) ? limits[key] : undefined;
    if (!range || typeof value !== 'number' || !Number.isFinite(value) || value < range[0] || value > range[1]) throw new Error(`보정값 ${key}의 범위가 올바르지 않습니다.`);
    result[key] = value;
  }
  return result;
}
const signed: [number, number] = [-100, 100], positive: [number, number] = [0, 100];
export function parseRecipe(text: string): Partial<Edit> {
  if (text.length > 100_000) throw new Error('보정 레시피는 100KB 이하만 지원합니다.');
  const doc = object(JSON.parse(text));
  if (doc.format !== 'photoframe-recipe' || doc.version !== 1) throw new Error('지원하지 않는 보정 레시피 버전입니다.');
  const input = object(doc.edit), output: Record<string, unknown> = {};
  const basic = Object.fromEntries(Object.keys(defaultAdjustments).map(key => [key, key === 'exposure' ? [-3, 3] : signed])) as Record<string, [number, number]>;
  for (const [key, value] of Object.entries(input)) {
    if (Object.hasOwn(basic, key)) { output[key] = numbers({ [key]: value }, basic)[key]; continue; }
    switch (key) {
      case 'whiteBalance': output[key] = { warmth: 0, tint: 0, ...numbers(value, { warmth: signed, tint: signed }) }; break;
      case 'vibrance': output[key] = numbers({ vibrance: value }, { vibrance: signed }).vibrance; break;
      case 'details': output[key] = numbers(value, { sharpen: positive, texture: signed, clarity: signed, luminanceNoise: positive, chromaNoise: positive }); break;
      case 'effects': output[key] = numbers(value, { vignette: signed, grain: positive }); break;
      case 'blackWhite': {
        const { enabled, ...channels } = object(value);
        if (typeof enabled !== 'boolean') throw new Error('흑백 설정을 읽지 못했습니다.');
        output[key] = { enabled, red: 0, green: 0, blue: 0, ...numbers(channels, { red: signed, green: signed, blue: signed }) }; break;
      }
      case 'grading': {
        const grading: Record<string, unknown> = {};
        for (const [band, settings] of Object.entries(object(value))) {
          if (band === 'balance') grading.balance = numbers({ balance: settings }, { balance: signed }).balance;
          else if (['shadows', 'midtones', 'highlights'].includes(band)) grading[band] = { hue: 0, saturation: 0, ...numbers(settings, { hue: [0, 360], saturation: positive }) };
          else throw new Error('지원하지 않는 색상 보정 항목입니다.');
        }
        output[key] = grading; break;
      }
      case 'curves': {
        const curves: Record<string, number[]> = {};
        for (const [channel, points] of Object.entries(object(value))) {
          if (!['rgb','red','green','blue'].includes(channel) || !Array.isArray(points) || points.length !== 5 || points.some((v, i) => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100 || (i && v < points[i - 1]))) throw new Error('커브 설정을 읽지 못했습니다.');
          curves[channel] = [...points];
        }
        output[key] = curves; break;
      }
      case 'hsl': {
        const hsl: Record<string, unknown> = {};
        for (const [band, settings] of Object.entries(object(value))) {
          if (!['red','orange','yellow','green','aqua','blue','purple','magenta'].includes(band)) throw new Error('지원하지 않는 HSL 색상입니다.');
          hsl[band] = { hue: 0, saturation: 0, lightness: 0, ...numbers(settings, { hue: [-30, 30], saturation: signed, lightness: signed }) };
        }
        output[key] = hsl; break;
      }
      default: throw new Error(`레시피에 지원하지 않는 항목이 있습니다: ${key}`);
    }
  }
  return output as Partial<Edit>;
}
export function serializeRecipe(edit: Edit): string {
  const keys = [...Object.keys(defaultAdjustments), 'curves', 'hsl', 'whiteBalance', 'vibrance', 'blackWhite', 'grading', 'details', 'effects'];
  const values = Object.fromEntries(keys.filter(key => edit[key as keyof Edit] !== undefined).map(key => [key, edit[key as keyof Edit]]));
  const text = JSON.stringify({ format: 'photoframe-recipe', version: 1, edit: values }, null, 2);
  parseRecipe(text);
  return text;
}
export function applyRecipe(edit: Edit, recipe: Partial<Edit>): Edit {
  const base = { ...edit, ...defaultAdjustments, curves: undefined, hsl: undefined, whiteBalance: undefined, vibrance: undefined, blackWhite: undefined, grading: undefined, details: undefined, effects: undefined };
  return { ...base, ...structuredClone(recipe) };
}
