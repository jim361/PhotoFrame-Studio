import { validatePhotoEncoding } from './photoEncoding.ts';

import type { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge';

export function previewMaxEdge(kind: string, maxEdge?: number, edgeLimit = 8192): number | undefined {
  if (kind === 'encoded') {
    if (maxEdge !== undefined) throw new Error('encoded 출력 크기는 encoding 옵션에 지정해 주세요.');
    return undefined;
  }
  if (kind === 'png16' || kind === 'png16-original' || kind === 'jpeg-original' || kind === 'tiff16-original') {
    if (maxEdge !== undefined) throw new Error('maxEdge는 8비트 출력에만 지정할 수 있습니다.');
    return undefined;
  }
  if (kind !== 'preview' && kind !== 'rgb16') throw new Error('지원하지 않는 출력 형식입니다.');
  const edge = maxEdge === undefined ? 1280 : maxEdge;
  if (!Number.isInteger(edge) || edge < 1 || edge > edgeLimit) throw new Error(`8비트 출력 크기는 1~${edgeLimit}px의 정수여야 합니다.`);
  return edge;
}

/** Called on both sides of the transport, before loading or touching the original. */
export function photoRequestOptions(kind: string, maxEdge?: number, encoding?: unknown, edgeLimit = 8192) {
  const edge = previewMaxEdge(kind, maxEdge, edgeLimit);
  if (kind === 'encoded') return { maxEdge: edge, encoding: validatePhotoEncoding(encoding, edgeLimit) };
  if (encoding !== undefined) throw new Error('encoding은 encoded 출력에만 지정할 수 있습니다.');
  return { maxEdge: edge, encoding: undefined };
}

type PhotoMetadata = Pick<LightCraftPhoto, 'width' | 'height' | 'source_width' | 'source_height' | 'exif_orientation' | 'bit_depth' | 'color_origin' | 'color_space'>;

export function nativeSourceMetadata(photo: PhotoMetadata) {
  return {
    sourceWidth: photo.source_width, sourceHeight: photo.source_height,
    orientedWidth: photo.width, orientedHeight: photo.height, orientation: photo.exif_orientation,
    bitDepth: photo.bit_depth, colorOrigin: photo.color_origin, colorSpace: photo.color_space,
  };
}

export type NativeSourceMetadata = ReturnType<typeof nativeSourceMetadata>;
