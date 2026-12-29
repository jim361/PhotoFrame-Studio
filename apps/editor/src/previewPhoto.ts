import type { Photo } from './editor';
import { usesFramePlan } from './frame-ui/settings.ts';

export function maskPreviewPhoto(photo: Photo, maskOverlay: boolean, before: boolean, detailActive: boolean): Photo {
  if (!maskOverlay || before || detailActive || !usesFramePlan(photo.edit)) return photo;
  const preview = structuredClone(photo);
  preview.edit.frame = 'none';
  return preview;
}
