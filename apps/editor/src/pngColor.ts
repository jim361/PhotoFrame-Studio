import { validFinishedFrameSize } from './frame-ui/output.ts';
import { maxFrame8Bytes } from './photoLimits.ts';

const invalid = () => new Error('프레임 PNG의 색 정보를 기록하지 못했습니다. 다시 출력해 주세요.');
const tooLarge = () => new Error('프레임 PNG는 512MiB 이하로 출력해 주세요.');
const colorChunks = new Set(['sRGB', 'gAMA', 'cHRM', 'iCCP', 'cICP', 'mDCV', 'cLLI']);
const signature = [137, 80, 78, 71, 13, 10, 26, 10];

export function assertSrgbCanvas(canvas: HTMLCanvasElement) {
  const attributes = canvas.getContext('2d')?.getContextAttributes?.();
  if (attributes?.colorSpace !== 'srgb') throw new Error('프레임 출력의 sRGB 색공간을 확인할 수 없습니다.');
  if ('colorType' in attributes && attributes.colorType !== 'unorm8') throw new Error('프레임 PNG는 8비트 sRGB Canvas만 지원합니다.');
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, values: number[], byte = false) {
  const bytes = new Uint8Array(12 + values.length * (byte ? 1 : 4)), view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length - 12);
  bytes.set(new TextEncoder().encode(type), 4);
  values.forEach((value, i) => byte ? bytes[8 + i] = value : view.setUint32(8 + i * 4, value));
  view.setUint32(bytes.length - 4, crc32(bytes.subarray(4, bytes.length - 4)));
  return bytes;
}

// PNG 3 §11.3.2.5: perceptual sRGB plus the prescribed fallback gamma/chromaticities.
const declaration = [chunk('sRGB', [0], true), chunk('gAMA', [45455]),
  chunk('cHRM', [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000])];

/** Only for fresh browser PNGs from assertSrgbCanvas; never relabel imported image files.
 * IDAT is retained as Blob slices, not decoded or copied into a full JS byte array.
 * This checks framing, not the browser encoder's pixel stream or every existing CRC.
 */
export async function tagSrgbCanvasPng(blob: Blob, signal?: AbortSignal, expected?: { width: number; height: number }): Promise<Blob> {
  const check = () => signal?.throwIfAborted();
  check();
  if (blob.size > maxFrame8Bytes) throw tooLarge();
  if (blob.type !== 'image/png' || blob.size < 45) throw invalid();
  const read = async (start: number, length: number) => {
    check();
    if (start + length > blob.size) throw invalid();
    const bytes = new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
    check(); return bytes;
  };
  const header = await read(0, 33), view = new DataView(header.buffer);
  if (!signature.every((v, i) => header[i] === v) || view.getUint32(8) !== 13
    || view.getUint32(12) !== 0x49484452 || view.getUint32(29) !== crc32(header.subarray(12, 29))) throw invalid();
  const width = view.getUint32(16), height = view.getUint32(20);
  if (!validFinishedFrameSize(width, height)
    || header[24] !== 8 || ![2, 6].includes(header[25]) || header[26] || header[27] || header[28] > 1) throw invalid();
  if (expected && (expected.width !== width || expected.height !== height))
    throw new Error('프레임 PNG 크기가 출력 계획과 다릅니다. 다시 출력해 주세요.');
  const parts: BlobPart[] = [blob.slice(0, 33), ...declaration];
  let offset = 33, retained = 33, seenData = false, endedData = false, seenPalette = false, count = 0;
  while (offset < blob.size) {
    if (++count > 65536) throw invalid();
    const head = await read(offset, 8), length = new DataView(head.buffer).getUint32(0);
    const type = String.fromCharCode(...head.subarray(4)), end = offset + 12 + length;
    if (length > 0x7fffffff || end > blob.size || !/^[A-Za-z]{4}$/.test(type) || type[2] !== type[2].toUpperCase()) throw invalid();
    if (colorChunks.has(type)) {
      if (seenData || seenPalette) throw invalid();
      parts.push(blob.slice(retained, offset)); retained = end;
    } else if (type === 'IDAT') {
      if (endedData) throw invalid();
      seenData = true;
    } else {
      if (seenData) endedData = true;
      if (type === 'PLTE') {
        if (seenData || seenPalette || !length || length > 768 || length % 3) throw invalid();
        seenPalette = true;
      } else if (type === 'IEND') {
        if (length || !seenData || end !== blob.size) throw invalid();
        const crc = await read(offset + 8, 4);
        if (new DataView(crc.buffer).getUint32(0) !== 0xae426082) throw invalid();
        parts.push(blob.slice(retained));
        const result = new Blob(parts, { type: 'image/png' });
        if (result.size > maxFrame8Bytes) throw tooLarge();
        check(); return result;
      } else if (type[0] === type[0].toUpperCase() || ['acTL', 'fcTL', 'fdAT'].includes(type)) throw invalid();
    }
    offset = end;
  }
  throw invalid();
}
