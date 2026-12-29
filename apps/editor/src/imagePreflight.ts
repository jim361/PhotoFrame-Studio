import { maxPhotoEdge, maxPhotoPixels } from './photoLimits.ts';

export const maxLegacySourceBytes = 20 * 1024 * 1024;

export function fitsNativePhotoSize(width: number, height: number, maxPixels = maxPhotoPixels, maxEdge = maxPhotoEdge) {
  const pixels = width * height;
  return pixels <= maxPixels && (pixels <= 12_000_000 || Math.max(width, height) <= maxEdge);
}

// Resource preflight only. The browser still validates/decode-checks the complete image.
// PNG IHDR: https://www.w3.org/TR/png-3/#11IHDR
// JPEG marker layout: https://github.com/libjpeg-turbo/libjpeg-turbo/blob/main/src/jdmarker.c
const invalid = () => new Error('사진의 JPG·PNG 헤더를 읽지 못했습니다.');
export function encodedDimensions(bytes: Uint8Array, limits: 'legacy' | 'expanded' = 'legacy'): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = (width: number, height: number) => {
    if (!width || !height) throw invalid();
    if (limits === 'legacy') {
      if (width * height > 40_000_000) throw new Error('4,000만 화소 이하의 사진만 지원합니다.');
    } else if (!fitsNativePhotoSize(width, height)) {
      throw new Error('JPG·PNG 원본은 6,400만 화소까지 지원하며 1,200만 화소를 넘으면 긴 변은 12288px까지입니다.');
    }
    return { width, height };
  };
  if (bytes.length >= 24 && [137,80,78,71,13,10,26,10].every((v, i) => bytes[i] === v)) {
    if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw invalid();
    return size(view.getUint32(16), view.getUint32(20));
  }
  if (bytes[0] !== 255 || bytes[1] !== 216) throw invalid();
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 255) throw invalid();
    while (bytes[offset] === 255) ++offset;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 0 || marker === 0xd9 || marker === 0xda) throw invalid();
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) throw invalid();
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) throw invalid();
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8 || length !== 8 + 3 * bytes[offset + 7]) throw invalid();
      return size(view.getUint16(offset + 5), view.getUint16(offset + 3));
    }
    offset += length;
  }
  throw invalid();
}

export async function preflightImage(blob: Blob): Promise<void> {
  if (!blob.size || blob.size > maxLegacySourceBytes) throw new Error('사진 파일은 20MB 이하만 지원합니다.');
  // Read bounded encoded bytes before asking a decoder to allocate a pixel buffer.
  encodedDimensions(new Uint8Array(await blob.arrayBuffer()));
}
