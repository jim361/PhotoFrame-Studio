export type GeometrySettings = { geometry?: {
  rotation?: number; flipX?: boolean; flipY?: boolean;
  crop?: { x: number; y: number; width: number; height: number };
} };
// One source pixel at the maximum supported input area. Share this bound with storage validation.
export const minimumCropSize = 1 / 40_000_000;
const bound = (v: number | undefined, low: number, high: number, fallback: number) => Number.isFinite(v) ? Math.max(low, Math.min(high, v!)) : fallback;
export function getGeometry(edit: GeometrySettings) {
  const g = edit.geometry;
  const x = bound(g?.crop?.x, 0, 1 - minimumCropSize, 0), y = bound(g?.crop?.y, 0, 1 - minimumCropSize, 0);
  const width = bound(g?.crop?.width, minimumCropSize, 1 - x, 1 - x), height = bound(g?.crop?.height, minimumCropSize, 1 - y, 1 - y);
  const rotation = ((Math.round(bound(g?.rotation, -360, 360, 0) / 90) * 90) % 360 + 360) % 360;
  return { x, y, width, height, rotation, flipX: g?.flipX === true, flipY: g?.flipY === true };
}
export function transformedSize(width: number, height: number, edit: GeometrySettings) {
  const g = getGeometry(edit);
  const w = Math.max(1, Math.round(width * g.width)), h = Math.max(1, Math.round(height * g.height));
  return g.rotation % 180 ? { width: h, height: w } : { width: w, height: h };
}
export function ratioCrop(width: number, height: number, ratio: number): NonNullable<NonNullable<GeometrySettings['geometry']>['crop']> {
  const desired = Number.isFinite(ratio) && ratio > 0 ? ratio : width / height;
  const w = Math.min(1, desired * height / width), h = Math.min(1, width / height / desired);
  return { x: (1 - w) / 2, y: (1 - h) / 2, width: w, height: h };
}
