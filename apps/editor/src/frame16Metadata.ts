import type { CaptureMetadata } from './captureMetadata.ts';
import { captureText, validCaptureDetails } from './frame-ui/captureDetails.ts';

export type Frame16MetadataOptions = { policy: 'omit' | 'original-capture'; original?: CaptureMetadata };

type Field = { tag: number; type: number; count: number; bytes: Uint8Array };

function shorts(tag: number, ...values: number[]): Field {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setUint16(index * 2, value, true));
  return { tag, type: 3, count: values.length, bytes };
}

function long(tag: number, value: number): Field {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return { tag, type: 4, count: 1, bytes };
}

function rational(tag: number, value: number): Field | undefined {
  const max = 0xffffffff;
  const reciprocal = Math.round(1 / value);
  // shortcut: approximate non-integral and non-reciprocal values; keep raw fractions if capture parsing later exposes them.
  const denominator = Number.isInteger(value) ? 1
    : reciprocal > 0 && reciprocal <= max && value === 1 / reciprocal ? reciprocal
    : Math.min(1_000_000_000, Math.floor(max / value));
  const numerator = Math.round(value * denominator);
  if (numerator < 1 || numerator > max) return;
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, numerator, true);
  view.setUint32(4, denominator, true);
  return { tag, type: 5, count: 1, bytes };
}

function pushAscii(fields: Field[], tag: number, raw: unknown) {
  const value = captureText(raw);
  // TIFF ASCII has no Unicode encoding; omit values that cannot be represented faithfully.
  if (!value || !/^[\x20-\x7e]+$/.test(value)) return;
  const bytes = new TextEncoder().encode(`${value}\0`);
  fields.push({ tag, type: 2, count: bytes.length, bytes });
}

function addCaptureFields(primary: Field[], exif: Field[], original?: CaptureMetadata) {
  if (original?.status !== 'present') return;
  pushAscii(exif, 0xa434, original.lens);
  const details = original.details;
  if (!validCaptureDetails(details)) return;
  pushAscii(primary, 0x010f, details.make);
  pushAscii(primary, 0x0110, details.model);
  pushAscii(exif, 0x9003, details.dateTime);
  // shortcut: omit ISO values needing EXIF extended sensitivity tags until readers are verified.
  if (details.iso !== undefined && details.iso <= 65534) exif.push(shorts(0x8827, details.iso));
  for (const [tag, value] of [[0x829a, details.exposureTime], [0x829d, details.fNumber], [0x920a, details.focalLength]] as const) {
    const field = value === undefined ? undefined : rational(tag, value);
    if (field) exif.push(field);
  }
}

const ifdSize = (fields: Field[]) => 2 + 12 * fields.length + 4;
const paddedSize = (size: number) => size + size % 2;

// With ICC, return a TIFF header whose single strip starts immediately after it.
// Without ICC, return the standalone TIFF payload used by PNG eXIf, if requested.
export function frame16TiffDirectory(width: number, height: number, options?: Frame16MetadataOptions, icc?: Uint8Array) {
  const policy = options === undefined ? 'omit' : options?.policy;
  if (policy !== 'omit' && policy !== 'original-capture') throw new TypeError('지원하지 않는 프레임 메타데이터 정책입니다.');
  if (!icc && policy === 'omit') return;

  const primary: Field[] = [];
  const exif: Field[] = [];
  const stripOffset = long(0x0111, 0);
  if (icc) {
    primary.push(
      long(0x0100, width), long(0x0101, height), shorts(0x0102, 16, 16, 16),
      shorts(0x0103, 1), shorts(0x0106, 2), stripOffset, shorts(0x0115, 3),
      long(0x0116, height), long(0x0117, width * height * 6),
      rational(0x011a, 1)!, rational(0x011b, 1)!, shorts(0x011c, 1), shorts(0x0128, 1),
      { tag: 0x8773, type: 7, count: icc.length, bytes: icc },
    );
  }
  const ifd0 = 8;
  let exifIfd = 0;
  if (policy === 'original-capture') {
    primary.push(shorts(0x0112, 1));
    exif.push(
      { tag: 0x9000, type: 7, count: 4, bytes: Uint8Array.of(48, 50, 51, 50) }, // ExifVersion 0232
      shorts(0xa001, 1), long(0xa002, width), long(0xa003, height),
    );
    addCaptureFields(primary, exif, options?.original);
    exifIfd = ifd0 + ifdSize(primary) + 12; // Include the ExifIFD pointer entry itself.
    primary.push(long(0x8769, exifIfd));
  }

  let dataOffset = exifIfd ? exifIfd + ifdSize(exif) : ifd0 + ifdSize(primary);
  const dataSize = [...primary, ...exif].reduce((sum, { bytes }) => sum + (bytes.length > 4 ? paddedSize(bytes.length) : 0), 0);
  const output = new Uint8Array(dataOffset + dataSize);
  const view = new DataView(output.buffer);
  output.set([0x49, 0x49, 42, 0]);
  view.setUint32(4, ifd0, true);
  new DataView(stripOffset.bytes.buffer).setUint32(0, output.length, true);

  function writeIfd(offset: number, fields: Field[]) {
    fields.sort((a, b) => a.tag - b.tag);
    view.setUint16(offset, fields.length, true);
    for (const [index, { tag, type, count, bytes }] of fields.entries()) {
      const entry = offset + 2 + index * 12;
      view.setUint16(entry, tag, true);
      view.setUint16(entry + 2, type, true);
      view.setUint32(entry + 4, count, true);
      if (bytes.length <= 4) output.set(bytes, entry + 8);
      else {
        view.setUint32(entry + 8, dataOffset, true);
        output.set(bytes, dataOffset);
        dataOffset += paddedSize(bytes.length);
      }
    }
    // The zero-initialized next IFD pointer excludes thumbnails.
  }
  writeIfd(ifd0, primary);
  if (exifIfd) writeIfd(exifIfd, exif);
  return output;
}
