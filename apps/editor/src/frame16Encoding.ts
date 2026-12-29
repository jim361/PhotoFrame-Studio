import { checkFrame16Size, frame16BandRows, yieldFrame16 } from './frame16Resources.ts';
import { frame16TiffDirectory } from './frame16Metadata.ts';
import type { Frame16MetadataOptions } from './frame16Metadata.ts';
import { frame16SrgbProfile } from './frame16Profile.ts';
import { maxFrame16Bytes } from './photoLimits.ts';

type Frame16Image = { width: number; height: number; samples: Uint16Array };
type Frame16BandSource = (top: number, rows: number) => Uint16Array | Promise<Uint16Array>;
type Frame16Format = 'frame-png16' | 'frame-tiff16';

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});
const text = new TextEncoder();

function pngChunk(type: string, data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>[] {
  const header = new Uint8Array(8);
  new DataView(header.buffer).setUint32(0, data.length);
  header.set(text.encode(type), 4);
  let crc = 0xffffffff;
  for (const byte of header.subarray(4)) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const trailer = new Uint8Array(4);
  new DataView(trailer.buffer).setUint32(0, crc ^ 0xffffffff);
  return [header, data, trailer];
}

async function encodePng(width: number, height: number, readBand: Frame16BandSource, exif?: Uint8Array<ArrayBuffer>, signal?: AbortSignal) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([16, 2], 8);

  const profileStream = new Blob([new Uint8Array(frame16SrgbProfile)]).stream();
  const compressedProfile = await new Response(profileStream.pipeThrough(new CompressionStream('deflate'), { signal })).arrayBuffer();
  signal?.throwIfAborted();
  const name = text.encode('sRGB\0\0');
  const iccp = new Uint8Array(name.length + compressedProfile.byteLength);
  iccp.set(name);
  iccp.set(new Uint8Array(compressedProfile), name.length);
  const prefix = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), ...pngChunk('IHDR', header), ...pngChunk('iCCP', iccp)];
  if (exif) prefix.push(...pngChunk('eXIf', exif));
  const parts: BlobPart[] = [...prefix];

  let row = 0;
  const stride = width * 3;
  const bandRows = frame16BandRows(width);
  const scanlines = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      const rows = Math.min(bandRows, height - row);
      const samples = await readBand(row, rows);
      signal?.throwIfAborted();
      const lineBytes = 1 + stride * 2;
      const bytes = new Uint8Array(rows * lineBytes);
      const pixels = new DataView(bytes.buffer);
      for (let y = 0; y < rows; y++) {
        // Filter None, followed by big-endian RGB16 codes.
        for (let index = 0; index < stride; index++) pixels.setUint16(y * lineBytes + 1 + index * 2, samples[y * stride + index]);
      }
      controller.enqueue(bytes);
      row += rows;
      if (row === height) controller.close();
    },
  }, { highWaterMark: 0 });
  const reader = scanlines.pipeThrough(new CompressionStream('deflate'), { signal }).getReader();
  const chunk = new Uint8Array(1024 * 1024);
  const end = pngChunk('IEND', new Uint8Array(0));
  let pending = 0;
  let encodedBytes = [...prefix, ...end].reduce((total, part) => total + part.byteLength, 0);
  const flush = () => {
    if (!pending) return;
    encodedBytes += pending + 12;
    if (encodedBytes > maxFrame16Bytes) throw new Error('16비트 PNG 출력이 768MiB 예산을 넘습니다.');
    parts.push(new Blob(pngChunk('IDAT', chunk.subarray(0, pending))));
    pending = 0;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      let offset = 0;
      while (offset < value.byteLength) {
        const count = Math.min(chunk.length - pending, value.byteLength - offset);
        chunk.set(value.subarray(offset, offset + count), pending);
        pending += count;
        offset += count;
        if (pending === chunk.length) flush();
      }
    }
    flush();
  } catch (error) {
    try {
      await reader.cancel(error);
    } catch {
      // An already errored stream can reject cancellation; keep the encoding error.
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
  return new Blob([...parts, ...end], { type: 'image/png' });
}

const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

/** Store immutable file parts as each band finishes. There is no full-frame pixel array. */
export async function encodeFrame16Bands(width: number, height: number, read: Frame16BandSource,
  format: Frame16Format, metadata?: Frame16MetadataOptions, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  if (format !== 'frame-png16' && format !== 'frame-tiff16') throw new TypeError('지원하지 않는 프레임 출력 형식입니다.');
  checkFrame16Size(width, height);
  const readBand = async (top: number, rows: number) => {
    signal?.throwIfAborted();
    const samples = await read(top, rows);
    signal?.throwIfAborted();
    if (!ArrayBuffer.isView(samples) || !(samples instanceof Uint16Array) || samples.length !== width * rows * 3)
      throw new TypeError('인코딩할 띠는 치수와 일치하는 RGB Uint16Array여야 합니다.');
    return samples;
  };
  if (format === 'frame-png16') return encodePng(width, height, readBand, frame16TiffDirectory(width, height, metadata), signal);

  const header = frame16TiffDirectory(width, height, metadata, frame16SrgbProfile)!;
  if (header.length + width * height * 6 > maxFrame16Bytes) throw new Error('16비트 TIFF 출력이 768MiB 예산을 넘습니다.');
  // The TIFF strip is contiguous on disk, backed by separate immutable Blob parts.
  const parts: BlobPart[] = [header];
  const bandRows = frame16BandRows(width);
  for (let y = 0; y < height; y += bandRows) {
    const samples = await readBand(y, Math.min(bandRows, height - y));
    let bytes: Uint8Array<ArrayBuffer>;
    if (littleEndian && samples.buffer instanceof ArrayBuffer) {
      bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    } else {
      bytes = new Uint8Array(samples.byteLength);
      const view = new DataView(bytes.buffer);
      for (let i = 0; i < samples.length; i++) view.setUint16(i * 2, samples[i], true);
    }
    parts.push(new Blob([bytes]));
  }
  signal?.throwIfAborted();
  return new Blob(parts, { type: 'image/tiff' });
}

/** The caller keeps the RGB samples unchanged until encoding finishes. */
export async function encodeFrame16(image: Frame16Image, format: Frame16Format, metadata?: Frame16MetadataOptions, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const { width, height, samples } = image;
  checkFrame16Size(width, height);
  const stride = width * 3;
  if (!ArrayBuffer.isView(samples) || !(samples instanceof Uint16Array) || samples.length !== stride * height)
    throw new TypeError('프레임 샘플은 치수와 일치하는 RGB Uint16Array여야 합니다.');
  return encodeFrame16Bands(width, height, async (top, rows) => {
    await yieldFrame16(signal);
    if (samples.length !== stride * height) throw new TypeError('인코딩 중 프레임 샘플의 길이가 바뀌었습니다.');
    return samples.subarray(top * stride, (top + rows) * stride);
  }, format, metadata, signal);
}
