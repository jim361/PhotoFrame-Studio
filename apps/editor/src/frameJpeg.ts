import { validFinishedFrameSize } from './frame-ui/output.ts';
import { maxFrame8Bytes, maxFrameEdge } from './photoLimits.ts';

const maxHeader = 1024 * 1024;
const iccSignature = new TextEncoder().encode('ICC_PROFILE');
const invalid = (reason: string) => new Error(`프레임 JPEG를 저장할 수 없습니다. ${reason} 프레임 PNG로 출력해 주세요.`);

export async function encodeFrameJpeg(canvas: HTMLCanvasElement, quality: number, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const { width, height } = canvas;
  if (!validFinishedFrameSize(width, height)) throw invalid(`긴 변을 ${maxFrameEdge}px 이하, 전체 크기를 1억 2,800만 화소 이하로 줄여 주세요.`);
  const ctx = canvas.getContext('2d'), attributes = ctx?.getContextAttributes?.();
  if (!ctx || attributes?.colorSpace !== 'srgb' || !('colorType' in attributes) || attributes.colorType !== 'unorm8')
    throw invalid('8비트 sRGB 캔버스를 확인할 수 없습니다.');
  ctx.save();
  try {
    ctx.resetTransform();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  } finally { ctx.restore(); }
  signal.throwIfAborted();
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality / 100));
  signal.throwIfAborted();
  if (!blob || blob.type !== 'image/jpeg') throw invalid('현재 환경에서 JPEG를 생성하지 못했습니다.');
  return blob;
}

function validIcc(parts: Uint8Array[], size: number) {
  if (size < 132) return false;
  const profile = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { profile.set(part, offset); offset += part.length; }
  const view = new DataView(profile.buffer);
  const pcs = view.getUint32(20), tags = view.getUint32(128), tableEnd = 132 + 12 * tags;
  if (view.getUint32(0) !== size || view.getUint32(36) !== 0x61637370 // acsp
    || view.getUint32(16) !== 0x52474220 || (pcs !== 0x58595a20 && pcs !== 0x4c616220) // RGB, XYZ or Lab
    || !tags || tableEnd > size) return false;
  const signatures = new Set<number>();
  for (let i = 132; i < tableEnd; i += 12) {
    const signature = view.getUint32(i), start = view.getUint32(i + 4), length = view.getUint32(i + 8);
    if (!signature || signatures.has(signature) || start < tableEnd || start % 4 || length < 8
      || start + length > size || view.getUint32(start + 4) !== 0) return false;
    signatures.add(signature);
  }
  return true;
}

/** Only for a fresh JPEG from the verified sRGB Canvas above. Checks framing and embedded ICC
 * structure, without decoding scan data, identifying the profile by its gamut, or rewriting bytes.
 */
export async function verifyFrameJpeg(blob: Blob, width: number, height: number, signal: AbortSignal): Promise<Blob> {
  const badJpeg = () => invalid('JPEG 파일 구조가 올바르지 않습니다.');
  const badIcc = () => invalid('내장 ICC 색상 프로파일을 확인할 수 없습니다.');
  signal.throwIfAborted();
  if (blob.size > maxFrame8Bytes) throw invalid('파일 크기가 512MiB를 넘습니다. 품질이나 출력 크기를 줄여 주세요.');
  if (blob.type !== 'image/jpeg' || blob.size < 4 || !validFinishedFrameSize(width, height)) throw badJpeg();
  const read = async (start: number, length: number) => {
    signal.throwIfAborted();
    if (start + length > blob.size) throw badJpeg();
    const bytes = new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
    signal.throwIfAborted();
    return bytes;
  };
  const [soi, soiMarker] = await read(0, 2), [eoi, eoiMarker] = await read(blob.size - 2, 2);
  if (soi !== 0xff || soiMarker !== 0xd8 || eoi !== 0xff || eoiMarker !== 0xd9) throw badJpeg();
  let offset = 2, iccCount = 0, iccSize = 0;
  let components: number[] | undefined;
  const icc = new Map<number, Uint8Array>();
  // Bound pre-scan work even when marker lengths or counts are wrong.
  for (let segment = 0; segment < 256 && offset + 4 <= maxHeader && offset + 4 < blob.size - 2; segment++) {
    const [prefix, marker, high, low] = await read(offset, 4);
    const length = high * 256 + low - 2, start = offset + 4, end = start + length;
    if (prefix !== 0xff || length < 0 || end > maxHeader || end >= blob.size - 2) throw badJpeg();
    if (marker === 0xc0 || marker === 0xc2) {
      if (components || length !== 15) throw badJpeg();
      const sof = await read(start, length);
      components = [sof[6], sof[9], sof[12]];
      if (sof[0] !== 8 || sof[5] !== 3 || sof[1] * 256 + sof[2] !== height
        || sof[3] * 256 + sof[4] !== width || new Set(components).size !== 3) throw badJpeg();
    } else if (marker === 0xda) {
      const frameComponents = components;
      if (!frameComponents || ![6, 8, 10].includes(length)) throw badJpeg();
      const sos = await read(start, length), count = sos[0];
      const scan = Array.from({ length: Math.min(count, 3) }, (_, i) => sos[1 + 2 * i]);
      if (count < 1 || count > 3 || length !== 4 + 2 * count
        || new Set(scan).size !== count || !scan.every(id => frameComponents.includes(id))) throw badJpeg();
      if (!iccCount || icc.size !== iccCount
        || !validIcc(Array.from({ length: iccCount }, (_, i) => icc.get(i + 1)!), iccSize)) throw badIcc();
      return blob;
    } else if (marker === 0xe2 && length >= iccSignature.length) {
      const app = await read(start, Math.min(length, 14));
      if (iccSignature.every((byte, i) => app[i] === byte)) {
        const sequence = app[12], total = app[13];
        if (length <= 14 || app[11] !== 0 || !sequence || sequence > total
          || (iccCount && total !== iccCount) || icc.has(sequence)) throw badIcc();
        iccCount = total; iccSize += length - 14;
        icc.set(sequence, await read(start + 14, length - 14));
      }
    } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xc4, 0xdb, 0xdd, 0xfe].includes(marker)) throw badJpeg();
    offset = end;
  }
  throw badJpeg();
}
