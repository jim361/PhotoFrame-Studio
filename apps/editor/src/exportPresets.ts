import { isFrameExport, validateExportSettings } from './exportQueue.ts';
import type { ExportSettings } from './exportQueue';
import { frameRatios } from './frame-ui/output.ts';

export type ExportPreset = Pick<ExportSettings, 'format' | 'maxEdge' | 'quality'> & { name: string; outerRatio: string };
const storageKey = 'photoframe.export-presets.v1';

// Reconstruct from an allowlist. Capture metadata, photos and destinations never travel with a preset.
export function exportPreset(input: ExportPreset): ExportPreset {
  if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 48)
    throw new Error('설정 이름은 1~48자로 입력해 주세요.');
  const { format, maxEdge, quality } = validateExportSettings(input);
  const outerRatio = isFrameExport(format) ? input.outerRatio : '';
  if (outerRatio !== '' && !frameRatios.some(ratio => ratio.label === outerRatio))
    throw new Error('지원하지 않는 여백 비율입니다.');
  return { name: input.name.trim(), format, quality, outerRatio, ...(maxEdge !== undefined && { maxEdge }) };
}

export function readExportPresets(storage: Storage): ExportPreset[] {
  const values = JSON.parse(storage.getItem(storageKey) ?? '[]');
  if (!Array.isArray(values)) throw new Error('저장한 출력 설정을 읽을 수 없습니다.');
  return values.map(exportPreset);
}

export function saveExportPresets(storage: Storage, values: ExportPreset[]) {
  const next = values.map(exportPreset);
  if (new Set(next.map(p => p.name)).size !== next.length) throw new Error('이미 사용 중인 이름입니다.');
  storage.setItem(storageKey, JSON.stringify(next));
  return next;
}
