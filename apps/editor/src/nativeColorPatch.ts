import { nativeSchema, serializeNativeSettings } from './nativeSettings.ts';
import type { NativeSettings } from './nativeSettings.ts';

export type NativeColorPatch = { format: 'photoframe-color-patch'; version: 1; controls: Record<string, number> };
export const presetControlIds = ['light.exposure', 'color.saturation'] as const;

export function applyNativeColorPatch(base: NativeSettings, patch: NativeColorPatch, intensity: number): NativeSettings {
  serializeNativeSettings(base);
  if (!patch || Object.getPrototypeOf(patch) !== Object.prototype || patch.format !== 'photoframe-color-patch' || patch.version !== 1 ||
      Object.keys(patch).some(key => !['format', 'version', 'controls'].includes(key)) || !patch.controls || Object.getPrototypeOf(patch.controls) !== Object.prototype ||
      typeof intensity !== 'number' || !Number.isFinite(intensity) || intensity < 0 || intensity > 100) throw new Error('프리셋 patch 또는 강도가 올바르지 않습니다.');
  const result = structuredClone(base);
  for (const [id, target] of Object.entries(patch.controls)) {
    const spec = nativeSchema.controls.find(control => control.id === id);
    if (!(presetControlIds as readonly string[]).includes(id) || !spec || typeof target !== 'number' || !Number.isFinite(target) || target < spec.min || target > spec.max)
      throw new Error(`프리셋 변환 범위를 벗어났습니다: ${id}`);
    if (intensity === 0) continue;
    const before = base.controls[id] ?? spec.default;
    const value = intensity === 100 ? target : before + (target - before) * intensity / 100;
    if (value === before) continue;
    if (value === spec.default) delete result.controls[id]; else result.controls[id] = value;
  }
  serializeNativeSettings(result);
  return result;
}
