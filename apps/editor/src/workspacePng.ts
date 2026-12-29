import { rasterFormat } from './imageFormat.ts';
import { bundledFilmFor } from './filmCatalog.ts';
import { requireExternalLut, validExternalLut } from './externalLut.ts';
import { readWorkspaceFile, workspaceLimits } from './workspaceDocument.ts';
import type { WorkspaceDocument, WorkspaceSnapshot } from './workspaceDocument.ts';

const MiB = 1024 * 1024;
const partBytes = 4 * MiB;
const lutBytes = 32 * MiB;
export const workspaceFileLimit = 12 + workspaceLimits.manifestBytes + workspaceLimits.totalBytes;
const coverBytes = 20 * MiB;
// Allow even a JSON escape (6 bytes) per UTF-16 unit, plus digest, size and delimiters.
const maxManifest = 2 + workspaceLimits.photos * (255 * 6 + 128);
export const workspacePngLutTotalLimit = 384 * MiB;
const maxParts = 1121;
const maxChunks = 65536;
export const workspacePngLimit = 4502 * MiB;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const iend = 0x49454e44, idat = 0x49444154, ihdr = 0x49484452;
const partType = 0x70665753, manifestType = 0x70665748; // pfWS / pfWH. Private, ancillary, unsafe to copy.
const pngError = () => new Error('작업 PNG가 손상되었거나 지원 형식이 아닙니다. 원래 작업 PNG를 선택해 주세요.');
const pngSizeError = () => new Error(`작업 PNG는 ${workspacePngLimit / MiB}MiB까지 지원합니다. 사진이나 외부 LUT 수를 줄여 주세요.`);
const lutTotalError = () => new Error(`작업 PNG에 담을 수 있는 외부 LUT는 합계 ${workspacePngLutTotalLimit / MiB}MiB까지입니다.`);

type LutAsset = { name: string; sha256: string; bytes: number };
type Chunk = { start: number; end: number; type: number; length: number };

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});
function crc32(bytes: Uint8Array, previous = 0) {
  let value = previous ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) value = crcTable[(value ^ bytes[i]) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

async function read(blob: Blob, offset: number, length: number) {
  if (offset < 0 || length < 0 || offset + length > blob.size) throw pngError();
  return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
}
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
// v1 uses uint32 lengths. v2 uses uint64 for the document and total payload.
// All PNG fields, including the unchanged uint32 LUT manifest length, are big-endian.
type SizeWidth = 4 | 8;
function getSize(view: DataView, offset: number, width: SizeWidth) {
  return width === 4 ? BigInt(view.getUint32(offset)) : view.getBigUint64(offset);
}
function setSize(view: DataView, offset: number, width: SizeWidth, size: number) {
  if (width === 4) view.setUint32(offset, size);
  else view.setBigUint64(offset, BigInt(size));
}
const digest = async (bytes: BufferSource) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, i) => value === b[i]);
const hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');

async function* chunks(blob: Blob) {
  if (blob.size > workspacePngLimit) throw pngSizeError();
  if (rasterFormat(await read(blob, 0, 8)) !== 'png') throw pngError();
  let start = 8, count = 0, seenData = false, leftData = false;
  while (start < blob.size) {
    if (++count > maxChunks) throw pngError();
    const header = await read(blob, start, 8), view = viewOf(header);
    const length = view.getUint32(0), type = view.getUint32(4), end = start + length + 12;
    const name = String.fromCharCode(...header.subarray(4));
    if (length > 0x7fffffff || end > blob.size || !/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(name)) throw pngError();
    if (start === 8) {
      if (type !== ihdr || length !== 13) throw pngError();
      const headerData = await read(blob, start + 4, 21);
      const info = viewOf(headerData);
      if (!info.getUint32(4) || !info.getUint32(8) || crc32(headerData.subarray(0, 17)) !== info.getUint32(17)) throw pngError();
    } else if (type === ihdr) throw pngError();
    if (type === idat) {
      if (leftData) throw pngError();
      seenData = true;
    } else if (seenData) leftData = true;
    if ((type === partType || type === manifestType) && !seenData) throw pngError();
    if (type === iend) {
      if (length || !seenData || end !== blob.size || viewOf(await read(blob, start + 8, 4)).getUint32(0) !== 0xae426082) throw pngError();
    }
    yield { start, end, type, length };
    if (type === iend) return;
    start = end;
  }
  throw pngError();
}

function makeChunk(type: number, data: Uint8Array<ArrayBuffer>) {
  const chunk = new Uint8Array(data.length + 12), view = viewOf(chunk);
  view.setUint32(0, data.length);
  view.setUint32(4, type);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, -4)));
  return chunk;
}

async function checkedData(blob: Blob, chunk: Chunk, maxBytes: number) {
  if (chunk.length > maxBytes) throw pngError();
  const data = await read(blob, chunk.start + 4, 8 + chunk.length);
  if (crc32(data.subarray(0, -4)) !== viewOf(data).getUint32(data.length - 4)) throw pngError();
  return data.subarray(4, -4);
}

function externalRefs(snapshot: WorkspaceSnapshot) {
  const refs = new Map<string, { name: string; sha256: string; strength: number }>();
  for (const photo of snapshot.photos) {
    const ref = 'cubeLook' in photo.edit ? photo.edit.cubeLook : undefined;
    if (ref && !bundledFilmFor(ref)) refs.set(ref.sha256, ref);
  }
  return refs;
}

export async function writeWorkspacePng(cover: Blob, legacyFile: Blob, snapshot: WorkspaceSnapshot, progress?: (percent: number) => void): Promise<Blob> {
  if (!cover.size || cover.size > coverBytes) throw new Error('작업 PNG의 대표 이미지를 20MiB 이내로 만들어 주세요.');
  if (legacyFile.size > workspaceFileLimit) throw new Error('작업 문서의 용량 한도를 초과했습니다. 사진 수를 줄여 주세요.');
  if (legacyFile.size < 12) throw pngError();
  if (snapshot.photos.length > workspaceLimits.photos) throw new Error(`작업 PNG는 최대 ${workspaceLimits.photos}장까지 저장할 수 있습니다.`);
  let end: Chunk | undefined, coverChunks = 0;
  for await (const chunk of chunks(cover)) {
    coverChunks++;
    if (chunk.type === partType || chunk.type === manifestType) throw pngError();
    if (chunk.type === iend) end = chunk;
  }
  if (!end) throw pngError();

  const assets: LutAsset[] = [], blobs: Blob[] = [];
  let totalLutBytes = 0;
  for (const ref of externalRefs(snapshot).values()) {
    const file = requireExternalLut(ref);
    if (!file.size || file.size > lutBytes) throw new Error(ref.name + ' 파일이 비었거나 32MiB를 넘습니다. LUT를 다시 연결해 주세요.');
    totalLutBytes += file.size;
    if (totalLutBytes > workspacePngLutTotalLimit) throw lutTotalError();
    assets.push({ name: ref.name, sha256: ref.sha256, bytes: file.size });
    blobs.push(file);
  }
  const lutManifest = encoder.encode(JSON.stringify(assets));
  if (lutManifest.length > maxManifest) throw new Error('LUT 목록의 용량 한도를 초과했습니다. 파일 이름을 줄여 주세요.');
  const width: SizeWidth = 8 + lutManifest.length + legacyFile.size + totalLutBytes <= 0xffffffff ? 4 : 8;
  const header = new Uint8Array(width + 4), view = viewOf(header);
  setSize(view, 0, width, legacyFile.size);
  view.setUint32(width, lutManifest.length);
  const payload = new Blob([header, lutManifest, legacyFile, ...blobs]);
  const count = Math.ceil(payload.size / partBytes);
  const manifest = new Uint8Array(8 + width + 32), meta = viewOf(manifest);
  if (coverChunks + count + 1 > maxChunks) throw pngError();
  if (count > maxParts || cover.size + payload.size + count * 16 + manifest.length + 12 > workspacePngLimit) throw pngSizeError();
  const hashes = new Uint8Array(count * 32);
  const parts: BlobPart[] = [cover.slice(0, end.start)];
  for (let index = 0; index < count; index++) {
    const offset = index * partBytes;
    const piece = payload.slice(offset, offset + partBytes);
    const bytes = new Uint8Array(await piece.arrayBuffer());
    hashes.set(await digest(bytes), index * 32);
    const prefix = new Uint8Array(12), chunkHeader = viewOf(prefix);
    chunkHeader.setUint32(0, 4 + piece.size);
    chunkHeader.setUint32(4, partType);
    chunkHeader.setUint32(8, index);
    const crc = new Uint8Array(4);
    viewOf(crc).setUint32(0, crc32(bytes, crc32(prefix.subarray(4))));
    // Retain the payload slice in the result and release the checksum buffer after this iteration.
    parts.push(prefix, piece, crc);
    progress?.(Math.round(100 * (index + 1) / count));
  }
  meta.setUint32(0, width === 4 ? 1 : 2);
  meta.setUint32(4, count);
  setSize(meta, 8, width, payload.size);
  manifest.set(await digest(hashes), 8 + width);
  parts.push(makeChunk(manifestType, manifest), cover.slice(end.start));
  return new Blob(parts, { type: 'image/png' });
}

export type PortableWorkspace = { document: WorkspaceDocument; luts: { sha256: string; file: File }[] };

export async function readPortableWorkspace(file: Blob): Promise<PortableWorkspace> {
  if (file.size < 8 || rasterFormat(await read(file, 0, 8)) !== 'png') {
    return { document: await readWorkspaceFile(file), luts: [] };
  }
  // Reject invalid lengths and ordering before reading any full part for integrity checks.
  const parts: Chunk[] = [];
  let header: Uint8Array | undefined, size = 0;
  for await (const chunk of chunks(file)) {
    if (header && chunk.type !== iend) throw pngError();
    if (chunk.type === partType) {
      if (parts.length >= maxParts || chunk.length <= 4 || chunk.length > partBytes + 4
        || size !== parts.length * partBytes || (!parts.length && chunk.start + 12 > coverBytes)) throw pngError();
      const index = viewOf(await read(file, chunk.start + 8, 4)).getUint32(0);
      if (index !== parts.length) throw pngError();
      size += chunk.length - 4;
      parts.push(chunk);
    } else if (chunk.type === manifestType) {
      if (!parts.length || (chunk.length !== 44 && chunk.length !== 48)) throw pngError();
      header = await checkedData(file, chunk, 48);
    } else if (parts.length && chunk.type !== iend) throw pngError();
  }
  if (!parts.length) throw new Error('이 PNG에는 편집 정보가 없습니다. 일반 사진은 사진 열기에서 선택해 주세요.');
  if (!header) throw pngError();
  const meta = viewOf(header), count = meta.getUint32(4);
  const width: SizeWidth = header.length === 44 ? 4 : 8;
  if (meta.getUint32(0) !== (width === 4 ? 1 : 2) || count !== parts.length || getSize(meta, 8, width) !== BigInt(size)) throw pngError();

  const layoutBytes = width + 4;
  if (parts[0].length - 4 < layoutBytes) throw pngError();
  const layout = viewOf(await read(file, parts[0].start + 12, layoutBytes));
  const docSize = getSize(layout, 0, width), manifestSize = layout.getUint32(width), docStart = layoutBytes + manifestSize;
  if (docSize < 12n || docSize > BigInt(workspaceFileLimit) || manifestSize < 2 || manifestSize > maxManifest
    || docSize > BigInt(size - docStart)) throw pngError();
  const lutStart = docStart + Number(docSize);
  if (size - lutStart > workspacePngLutTotalLimit) throw lutTotalError();

  const hashes = new Uint8Array(count * 32), ordered: Blob[] = [];
  for (const [index, chunk] of parts.entries()) {
    const data = await checkedData(file, chunk, partBytes + 4);
    hashes.set(await digest(data.subarray(4)), index * 32);
    ordered.push(file.slice(chunk.start + 12, chunk.end - 4));
  }
  if (!sameBytes(header.subarray(8 + width), await digest(hashes))) throw pngError();
  const payload = new Blob(ordered);
  let descriptors: unknown;
  try { descriptors = JSON.parse(decoder.decode(await read(payload, layoutBytes, manifestSize))); }
  catch { throw pngError(); }
  if (!Array.isArray(descriptors) || descriptors.length > workspaceLimits.photos) throw pngError();
  const document = await readWorkspaceFile(payload.slice(docStart, lutStart));
  const refs = externalRefs(document.snapshot);
  let offset = lutStart;
  const luts: PortableWorkspace['luts'] = [];
  for (const asset of descriptors) {
    if (!asset || Object.keys(asset).length !== 3 || !validExternalLut({ name: asset.name, sha256: asset.sha256, strength: 0 })
      || !Number.isInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > lutBytes || offset + asset.bytes > payload.size
      || !refs.delete(asset.sha256)) throw pngError();
    const file = new File([payload.slice(offset, offset + asset.bytes)], asset.name);
    if (hex(await digest(await file.arrayBuffer())) !== asset.sha256) throw pngError();
    luts.push({ sha256: asset.sha256, file });
    offset += asset.bytes;
  }
  if (refs.size || offset !== payload.size) throw pngError();
  return { document, luts };
}
