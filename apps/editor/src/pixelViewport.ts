import { transformedSize } from './geometry.ts';
import { compositionOf, orientedSize } from './nativeComposition.ts';
import type { Photo } from './editor';

export function detailSize(photo: Photo) {
  const source = photo.original ?? photo;
  if (photo.engine !== 'lightcraft') return transformedSize(source.width, source.height, photo.edit);
  const size = orientedSize(photo.edit.native, source.width, source.height), { crop, angle } = compositionOf(photo.edit.native);
  const nativeW = angle ? crop.x1 * size.width - crop.x0 * size.width : size.width * (crop.x1 - crop.x0);
  const nativeH = angle ? crop.y1 * size.height - crop.y0 * size.height : size.height * (crop.y1 - crop.y0);
  const width = Math.max(1, Math.floor(nativeW + 1e-7)), height = Math.max(1, Math.floor(nativeH + 1e-7));
  const aspect = angle ? Math.max(1, nativeW) / Math.max(1, nativeH) : nativeW / nativeH;
  // Match the pinned bridge's native-sized box and Frame::fit rounding.
  if ((width - .5) / aspect <= height + .5 && (width + .5) / aspect >= height - .5) return { width, height };
  return width / height > aspect ? { width: Math.max(1, Math.round(height * aspect)), height }
    : { width, height: Math.max(1, Math.round(width / aspect)) };
}

export function detailUnavailable(photo: Photo) {
  const { width, height } = detailSize(photo);
  return width > 8192 || height > 8192 || width * height > 12_000_000
    ? '원배율은 보정 사진의 긴 변 8192px·1,200만 화소 이내에서 지원합니다.' : '';
}

/** Integer source/destination rectangles: no scaling, even with fractional Windows DPI. */
export function pixelWindow(width: number, height: number, viewWidth: number, viewHeight: number, pan: { x: number; y: number }) {
  const offsetX = width <= viewWidth ? Math.round((viewWidth - width) / 2) : Math.max(viewWidth - width, Math.min(0, Math.round((viewWidth - width) / 2 + pan.x)));
  const offsetY = height <= viewHeight ? Math.round((viewHeight - height) / 2) : Math.max(viewHeight - height, Math.min(0, Math.round((viewHeight - height) / 2 + pan.y)));
  const x = offsetX - (viewWidth - width) / 2, y = offsetY - (viewHeight - height) / 2;
  return { x, y, offsetX, offsetY, sourceX: Math.max(0, -offsetX), sourceY: Math.max(0, -offsetY),
    width: Math.min(width, viewWidth), height: Math.min(height, viewHeight) };
}
