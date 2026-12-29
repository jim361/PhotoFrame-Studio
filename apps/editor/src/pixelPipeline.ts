import { applyAdjustments } from './adjustments.ts';
import { applyDetailTools, hasDetailTools } from './detailTools.ts';
import { applyLocalAdjustments } from './localAdjustments.ts';
import { histogram, showClipping } from './histogram.ts';
import type { Edit } from './editor';
import { maxPhotoEdge, maxPhotoPixels } from './photoLimits.ts';

export function processPixels(data: Uint8ClampedArray, width: number, height: number, edit: Edit, before = false, clipping = false) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || Math.max(width, height) > maxPhotoEdge || width * height > maxPhotoPixels || data.length !== width * height * 4) {
    throw new Error('처리 가능한 사진 크기를 초과했습니다. 출력 크기를 줄여 주세요.');
  }
  if (!before) {
    if (hasDetailTools(edit) || edit.masks?.some(mask => mask.enabled && (mask.exposure || mask.contrast || mask.saturation))) {
      if (width * height > 12_000_000) throw new Error('디테일·부분 보정은 사진 영역 1,200만 화소까지 처리합니다. 출력 크기를 줄여 주세요.');
      const working = new Float32Array(data);
      applyAdjustments(working, edit);
      applyDetailTools(working, width, height, edit);
      applyLocalAdjustments(working, width, height, edit);
      data.set(working);
    } else applyAdjustments(data, edit);
  }
  const distribution = histogram(data);
  if (clipping) showClipping(data);
  return { data, histogram: distribution };
}
