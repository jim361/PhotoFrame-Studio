import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Worker as NodeWorker } from 'node:worker_threads';
import { deflateSync, inflateSync } from 'node:zlib';
import ts from 'typescript';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { libraryThumbnail } from '../src/editor.ts';
import { preparePrecisionImport } from '../src/precisionImport.ts';
import { NativeHostClient } from '../src/nativeHostClient.ts';
import { maxSourceBytes } from '../src/photoLimits.ts';
import { initialNativeSettings, serializeNativeSettings } from '../src/nativeSettings.ts';
import type { NativeSettings } from '../src/nativeSettings.ts';
import { jpeg, numbers, png, pngChunk, standardExif, standardIfd, tiff } from './fixtures/captureFixture.ts';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

test('library thumbnail scales once, preserves source dimensions and drops its temporary canvas on failure', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'document', descriptor); else Reflect.deleteProperty(globalThis, 'document'); });
  const dimensions: number[][] = [];
  let fail = false;
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (_source: unknown, _x: number, _y: number, w: number, h: number) => {
      dimensions.push([w, h]);
      if (fail) throw new Error('bitmap unavailable');
    } }),
    toDataURL: () => 'data:image/png;base64,thumbnail',
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  const thumbnail = (width: number, height: number) => libraryThumbnail({ width, height } as ImageBitmap);
  assert.equal(thumbnail(192, 100), undefined);
  assert.equal(thumbnail(2048, 1536), 'data:image/png;base64,thumbnail');
  assert.equal(thumbnail(1, 2048), 'data:image/png;base64,thumbnail');
  fail = true;
  assert.equal(thumbnail(1000, 2000), undefined);
  assert.deepEqual(dimensions, [[192, 144], [1, 192], [96, 192]]);
  assert.equal(canvas.width, 0); assert.equal(canvas.height, 0);
});

const wasmUrl = new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url);
const wasmBytes = readFileSync(wasmUrl);
await init({ module_or_path: wasmBytes });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const neutral = serializeNativeSettings(initialNativeSettings());
const file = (bytes: Uint8Array, type = 'image/png') => new File([bytes], '한글 원본.data', { type, lastModified: 123456 });

test('precision import reads one original buffer for format, EXIF and the product worker', async t => {
  const h = harness(t);
  const input = file(png());
  const read = input.arrayBuffer.bind(input);
  let wholeReads = 0;
  input.arrayBuffer = () => { ++wholeReads; return read(); };
  await preparePrecisionImport(input);
  assert.equal(wholeReads, 1);
  assert.equal(h.workers[0].jobs.filter(job => job.buffer).length, 1);
});
const compile = (name: string) => ts.transpileModule(readFileSync(new URL(name, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const workerSource = compile('../src/lightcraftLabWorker.ts');
const protocolSource = compile('../src/lightcraftWorkerProtocol.ts');
const encodingSource = compile('../src/photoEncoding.ts');

// Run the unchanged production worker and client with the pinned WASM. Only browser transport is adapted.
const workerBoot = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const bridge = await import(workerData.bridge);
  const catalog = await import(workerData.catalog);
  const wasm = await bridge.default({ module_or_path: workerData.wasm });
  const protocol = {}, encoding = {};
  new Function('exports', workerData.encoding)(encoding);
  new Function('require', 'exports', workerData.protocol)(id => {
    if (id === './photoEncoding.ts') return encoding;
    throw new Error('Unexpected protocol dependency: ' + id);
  }, protocol);
  const scope = { postMessage: (data, options) => parentPort.postMessage(data, options?.transfer) };
  new Function('require', 'self', 'exports', workerData.source)(id => {
    if (id.endsWith('lightcraft_bridge.js')) return { ...bridge, default: () => Promise.resolve(wasm) };
    if (id === './lightcraftWorkerProtocol') return protocol;
    if (id === './filmCatalog.ts') return catalog;
    throw new Error('Unexpected worker dependency: ' + id);
  }, scope, {});
  parentPort.on('message', data => scope.onmessage({ data }));
})().catch(error => { throw error; });`;

type Failure = '' | 'context' | 'imageData' | 'put' | 'png' | 'encode' | 'post' | 'worker' | 'hash';
function harness(t: TestContext, failure: Failure = '') {
  const workers: BrowserWorker[] = [], canvases: { width: number; height: number; pixels?: Uint8ClampedArray }[] = [];
  const endings: Promise<number>[] = [];
  class BrowserWorker {
    onmessage?: (event: { data: any }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    terminated = false;
    jobs: any[] = [];
    replies: any[] = [];
    worker: NodeWorker;
    constructor(url: URL, options: { type: string }) {
      assert.ok(url.pathname.endsWith('/lightcraftLabWorker.ts')); assert.equal(options.type, 'module');
      workers.push(this);
      this.worker = new NodeWorker(workerBoot, { eval: true, workerData: {
        bridge: new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js', import.meta.url).href,
        catalog: new URL('../src/filmCatalog.ts', import.meta.url).href,
        wasm: wasmBytes, source: workerSource, protocol: protocolSource, encoding: encodingSource,
      } });
      this.worker.on('message', data => {
        this.replies.push(data);
        if (failure === 'hash' && !data.error) data.sourceHash = 'wrong';
        this.onmessage?.({ data });
      });
      this.worker.on('error', error => { t.diagnostic(String(error)); this.onerror?.(); });
    }
    postMessage(data: any, transfer: ArrayBuffer[]) {
      this.jobs.push({ ...data, buffer: data.buffer?.slice(0) });
      if (failure === 'post') throw new Error('post failed');
      if (failure === 'worker') { queueMicrotask(() => this.onerror?.()); return; }
      this.worker.postMessage(data, transfer);
    }
    terminate() {
      if (!this.terminated) { this.terminated = true; endings.push(this.worker.terminate()); }
    }
  }
  const replace = (key: string, value: unknown) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  };
  replace('Worker', BrowserWorker);
  replace('ImageData', class {
    data: Uint8ClampedArray; width: number; height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      if (failure === 'imageData') throw new Error('ImageData failed');
      assert.equal(data.length, width * height * 4);
      this.data = data; this.width = width; this.height = height;
    }
  });
  // Canvas is a strict PNG boundary double, not a browser decoder or a replacement renderer.
  replace('document', { createElement(tag: string) {
    assert.equal(tag, 'canvas');
    const canvas = { width: 0, height: 0, pixels: undefined as Uint8ClampedArray | undefined,
      getContext(kind: string) {
        assert.equal(kind, '2d');
        return failure === 'context' ? null : { putImageData(image: ImageData, x: number, y: number) {
          if (failure === 'put') throw new Error('put failed');
          assert.equal(x, 0); assert.equal(y, 0);
          assert.equal(image.width, canvas.width); assert.equal(image.height, canvas.height);
          canvas.pixels = image.data.slice();
        } };
      },
      toBlob(callback: (blob: Blob | null) => void, type: string) {
        assert.equal(type, 'image/png');
        if (failure === 'encode') throw new Error('encode failed');
        callback(failure === 'png' ? null : new Blob([rgbaPng(canvas.width, canvas.height, canvas.pixels!)], { type }));
      },
    };
    canvases.push(canvas); return canvas;
  } });
  replace('Image', class { constructor() { assert.fail('Browser image fallback is forbidden'); } });
  replace('createImageBitmap', () => assert.fail('Browser bitmap fallback is forbidden'));
  t.after(async () => {
    const leaked = workers.filter(worker => !worker.terminated);
    for (const worker of workers) {
      worker.terminate();
    }
    await Promise.all(endings);
    assert.equal(leaked.length, 0, 'helper must terminate every worker before settling');
    assert.equal(sha(readFileSync(wasmUrl)), sha(wasmBytes), 'product WASM remains unchanged');
  });
  return { workers, canvases };
}

function rgbaPng(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const scan = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) scan.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scan)), pngChunk('IEND', Buffer.alloc(0))]);
}
async function pngPixels(blob: Blob) {
  assert.equal(blob.type, 'image/png');
  const bytes = Buffer.from(await blob.arrayBuffer()), idat: Buffer[] = [];
  for (let p = 8; p < bytes.length;) {
    const size = bytes.readUInt32BE(p);
    if (bytes.toString('ascii', p + 4, p + 8) === 'IDAT') idat.push(bytes.subarray(p + 8, p + 8 + size));
    p += size + 12;
  }
  const stride = bytes.readUInt32BE(16) * 4, height = bytes.readUInt32BE(20), scan = inflateSync(Buffer.concat(idat));
  const pixels = new Uint8ClampedArray(stride * height);
  for (let y = 0; y < height; y++) {
    assert.equal(scan[y * (stride + 1)], 0);
    pixels.set(scan.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride);
  }
  return pixels;
}
function reference(bytes: Uint8Array, settings = neutral) {
  const photo = new LightCraftPhoto(bytes);
  try {
    const frame = photo.render_settings(settings, 2048, 2048);
    try { return { pixels: new Uint8ClampedArray(frame.take_rgba()), width: frame.width, height: frame.height,
      originalWidth: photo.width, originalHeight: photo.height, colorOrigin: photo.color_origin }; }
    finally { frame.free(); }
  } finally { photo.free(); }
}

// Complete single-strip RGB16 TIFF, with asymmetric samples and no separate EXIF IFD.
function rgbTiff(little = true, orientation = 6) {
  const count = 12, bits = 8 + 2 + count * 12 + 4, samples = bits + 6, pixels = samples + 6;
  const bytes = new Uint8Array(pixels + 36), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]); view.setUint32(4, 8, little); view.setUint16(8, count, little);
  const entries = [[256, 4, 1, 3], [257, 4, 1, 2], [258, 3, 3, bits], [259, 3, 1, 1],
    [262, 3, 1, 2], [273, 4, 1, pixels], [274, 3, 1, orientation], [277, 3, 1, 3],
    [278, 4, 1, 2], [279, 4, 1, 36], [284, 3, 1, 1], [339, 3, 3, samples]];
  entries.forEach(([tag, type, length, value], i) => {
    const p = 10 + i * 12;
    view.setUint16(p, tag, little); view.setUint16(p + 2, type, little); view.setUint32(p + 4, length, little);
    if (type === 3 && length === 1) view.setUint16(p + 8, value, little); else view.setUint32(p + 8, value, little);
  });
  for (let i = 0; i < 3; i++) { view.setUint16(bits + i * 2, 16, little); view.setUint16(samples + i * 2, 1, little); }
  for (let i = 0; i < 18; i++) view.setUint16(pixels + i * 2, 2000 + i * 3000, little);
  return bytes;
}
const capture = { status: 'present', date: '2024.02.29 23:45', camera: 'Canon EOS R6',
  lens: 'RF50mm F1.8 STM', settings: 'f/2.8 · 1/125s · ISO 100 · 50mm',
  details: { make: 'Canon', model: 'Canon EOS R6', dateTime: '2024:02:29 23:45:06', iso: 100, fNumber: 2.8, exposureTime: .008, focalLength: 50 } };

for (const kind of ['jpeg', 'png', 'tiff-le', 'tiff-be']) test(`${kind}: actual WASM neutral pixels, original bytes, capture and oriented dimensions`, async t => {
  const h = harness(t), exif = tiff([...standardIfd, numbers(0x0112, [6], 3)], standardExif);
  const bytes = kind === 'jpeg' ? jpeg(exif) : kind === 'png' ? png(exif) : rgbTiff(kind === 'tiff-le');
  // MIME/extension do not override the encoded source identity.
  const original = file(bytes, kind === 'jpeg' ? '' : 'application/octet-stream'), before = sha(bytes), expected = reference(bytes);
  const result = await preparePrecisionImport(original);
  const { blob, metadata, ...dimensions } = result;
  const { pixels, ...expectedDimensions } = expected;
  assert.deepEqual(dimensions, expectedDimensions);
  assert.deepEqual(await pngPixels(blob), pixels);
  assert.deepEqual(metadata, kind.startsWith('tiff') ? { status: 'missing' } : capture);
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()), new Uint8Array(bytes));
  assert.equal(sha(new Uint8Array(await original.arrayBuffer())), before);
  assert.equal(original.type, kind === 'jpeg' ? '' : 'application/octet-stream');
  assert.equal(h.canvases[0].width, 0); assert.equal(h.canvases[0].height, 0);
  assert.equal(original.lastModified, 123456); assert.equal(original.name, '한글 원본.data');
  const worker = h.workers[0]; assert.equal(worker.jobs.length, 1); assert.equal(worker.jobs[0].maxEdge, 2048);
  assert.equal(worker.jobs[0].settings, neutral); assert.equal(worker.replies[0].sourceHash, before);
  assert.equal(worker.replies[0].orientation, 6); assert.equal(worker.terminated, true);
});

test('all eight PNG EXIF orientations retain asymmetric pixel order exactly once', async t => {
  harness(t);
  const base = rgbaPng(3, 2, new Uint8Array([30, 60, 90, 120, 150, 180].flatMap(v => [v, v, v, 255])));
  const orders = [[0, 1, 2, 3, 4, 5], [2, 1, 0, 5, 4, 3], [5, 4, 3, 2, 1, 0], [3, 4, 5, 0, 1, 2],
    [0, 3, 1, 4, 2, 5], [3, 0, 4, 1, 5, 2], [5, 2, 4, 1, 3, 0], [2, 5, 1, 4, 0, 3]];
  const baseline = reference(base).pixels;
  for (let orientation = 1; orientation <= 8; orientation++) {
    const bytes = Buffer.concat([base.subarray(0, 33), pngChunk('eXIf', tiff([numbers(0x0112, [orientation], 3)], [])), base.subarray(33)]);
    const result = await preparePrecisionImport(file(bytes)), pixels = await pngPixels(result.blob);
    assert.equal(result.originalWidth, orientation >= 5 ? 2 : 3); assert.equal(result.originalHeight, orientation >= 5 ? 3 : 2);
    for (let i = 0; i < 6; i++) assert.deepEqual(pixels.slice(i * 4, i * 4 + 4), baseline.slice(orders[orientation - 1][i] * 4, orders[orientation - 1][i] * 4 + 4));
  }
});

function retainedSettings(): NativeSettings {
  return { ...initialNativeSettings(), version: 2, controls: { 'light.exposure': 1.5 },
    composition: { rotation: 90, flipX: true, flipY: false, crop: { x0: .1, y0: .2, x1: .8, y1: .9 } },
    masks: [{ id: 1, enabled: true, invert: false, shape: { kind: 'radial', center: { x: .5, y: .5 }, rx: .2, ry: .2, angle: 0, feather: 50 },
      adjust: { exposure: 1, contrast: 0, saturation: 0, amount: 100 } }] };
}
test('relink validates retained edits against the original while returning a full neutral preview', async t => {
  const h = harness(t), bytes = png(), settings = retainedSettings(), before = JSON.stringify(settings);
  const result = await preparePrecisionImport(file(bytes), settings), expected = reference(bytes);
  assert.deepEqual(await pngPixels(result.blob), expected.pixels);
  assert.equal(result.width, 640); assert.equal(result.height, 480);
  assert.equal(JSON.stringify(settings), before);
  const worker = h.workers[0]; assert.equal(h.workers.length, 1); assert.equal(worker.jobs.length, 2);
  assert.equal(worker.jobs[1].settings, serializeNativeSettings(settings)); assert.equal(worker.jobs[1].buffer, undefined);
  assert.equal(worker.replies[1].decoded, false);
  assert.notEqual(worker.replies[1].width, result.width);
});

for (const kind of ['crop', 'radial', 'linear', 'schema']) test(`relink rejects ${kind} before publishing a working PNG`, async t => {
  const h = harness(t), settings = retainedSettings();
  if (kind === 'crop') settings.composition!.crop.x1 = .100001;
  if (kind === 'radial') { const shape = settings.masks![0].shape; if (shape.kind === 'radial') shape.rx = .000001; }
  if (kind === 'linear') settings.masks![0].shape = { kind: 'linear', start: { x: .5, y: .5 }, end: { x: .500001, y: .5 } };
  if (kind === 'schema') settings.controls['unknown.control'] = 1;
  const before = JSON.stringify(settings), original = file(png()), bytes = new Uint8Array(await original.arrayBuffer());
  await assert.rejects(preparePrecisionImport(original, settings), kind === 'schema' ? /보정 항목/ : /1pixel/);
  assert.equal(h.canvases.length, 0); assert.equal(h.workers[0].terminated, true);
  assert.equal(JSON.stringify(settings), before); assert.equal(sha(new Uint8Array(await original.arrayBuffer())), sha(bytes));
});

test('empty, oversized and unsupported signatures reject before creating a worker', async t => {
  const h = harness(t);
  for (const bytes of [new Uint8Array(), new Uint8Array(20 * 1024 * 1024 + 1)]) {
    await assert.rejects(preparePrecisionImport(file(bytes)), /20MiB/);
  }
  for (const bytes of [Buffer.from('GIF89a'), Buffer.from('II+\0\x08\0\0\0'), Buffer.from('IIRO\0\0\0\0'), Buffer.from('<svg/>')]) {
    await assert.rejects(preparePrecisionImport(file(bytes)), /원본만 지원/);
  }
  assert.equal(h.workers.length, 0); assert.equal(h.canvases.length, 0);
});

test('exactly 20MiB is accepted without modifying the padded original', async t => {
  harness(t);
  const small = rgbPng(6, 4, 8, () => [64, 64, 64]), bytes = Buffer.alloc(20 * 1024 * 1024); bytes.set(small);
  const original = file(bytes), before = sha(bytes), result = await preparePrecisionImport(original);
  assert.equal(result.width, 6); assert.equal(result.height, 4);
  assert.equal(sha(new Uint8Array(await original.arrayBuffer())), before);
});

test('Windows precision import passes expanded JPEG and PNG originals to the native helper', async t => {
  const h = harness(t);
  const flag = Object.getOwnPropertyDescriptor(globalThis, 'isTauri');
  Object.defineProperty(globalThis, 'isTauri', { value: true, configurable: true });
  t.after(() => { if (flag) Object.defineProperty(globalThis, 'isTauri', flag); else Reflect.deleteProperty(globalThis, 'isTauri'); });
  const requests = t.mock.method(NativeHostClient.prototype, 'request', async (...args: Parameters<NativeHostClient['request']>) => {
    const [source, settings, kind, edge, , input] = args;
    assert.equal(kind, 'preview');
    assert.equal(settings, neutral);
    assert.equal(edge, 2048);
    assert.equal(input?.original?.byteLength, source.file.size);
    return { kind, width: 2, height: 2, orientedWidth: 8000, orientedHeight: 8000,
      buffer: new Uint8Array(16).fill(255).buffer, sourceHash: sha(new Uint8Array(input!.original!)), colorOrigin: 'Untagged' };
  });
  const pngHeader = Buffer.from(png(null).subarray(0, 33));
  pngHeader.writeUInt32BE(8000, 16); pngHeader.writeUInt32BE(8000, 20);
  const jpegHeader = Buffer.from([255, 216, 255, 192, 0, 11, 8, 31, 64, 31, 64, 1, 1, 17, 0]);
  // Synthetic headers reach the mocked native transport; the mock does no image decoding.
  for (const [header, type] of [[jpegHeader, 'image/jpeg'], [pngHeader, 'image/png']] as const) {
    const input = new File([header, new Uint8Array(20 * 1024 * 1024)], 'large.data', { type });
    const result = await preparePrecisionImport(input);
    assert.deepEqual([result.originalWidth, result.originalHeight, result.width, result.height], [8000, 8000, 2, 2]);
  }
  assert.equal(requests.mock.callCount(), 2);
  assert.equal(h.workers.length, 0);

  const oversizedTiff = new File([rgbTiff(), new Uint8Array(20 * 1024 * 1024)], 'disguised.jpg', { type: 'image/jpeg' });
  oversizedTiff.arrayBuffer = async () => assert.fail('TIFF must be rejected before the full file read');
  await assert.rejects(preparePrecisionImport(oversizedTiff), /TIFF.*20MiB/);
  const oversizedJpeg = file(jpegHeader, 'image/jpeg');
  Object.defineProperty(oversizedJpeg, 'size', { value: maxSourceBytes + 1 });
  oversizedJpeg.arrayBuffer = async () => assert.fail('oversize JPG must be rejected before the full file read');
  await assert.rejects(preparePrecisionImport(oversizedJpeg), /128MiB/);
  assert.equal(requests.mock.callCount(), 2);
});

test('exactly 12MP uses a <=2048 working image while preserving full original dimensions', { timeout: 60_000 }, async t => {
  harness(t);
  const bytes = rgbPng(4000, 3000, 8, () => [64, 64, 64]), original = file(bytes), before = sha(bytes);
  const result = await preparePrecisionImport(original);
  assert.equal(result.originalWidth, 4000); assert.equal(result.originalHeight, 3000);
  assert.equal(result.width, 2048); assert.equal(result.height, 1536);
  assert.equal((await pngPixels(result.blob)).length, 2048 * 1536 * 4);
  assert.equal(sha(new Uint8Array(await original.arrayBuffer())), before);
});

test('24MP overflow, corrupt supported containers, transparent pixels and unsupported ICC never fall back', async t => {
  const h = harness(t), over = rgbPng(6001, 4000, 8, () => [64, 64, 64]);
  const cases: [Uint8Array, RegExp][] = [[over, /2,400만 화소/], [Buffer.from([255, 216, 255, 0]), /JPG 원본 검사 실패/],
    [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), /PNG 정보나 종료 블록/], [rgbTiff().slice(0, 15), /TIFF/],
    [png(null, [pngChunk('iCCP', Buffer.concat([Buffer.from('unsupported\0\0'), deflateSync(Buffer.from('invalid ICC'))]))]), /ICC/]];
  // Inline the existing synthetic 16x16 CMYK JPEG so the test does not depend on work/ fixtures.
  cases.push([Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD/7gAOQWRvYmUAAAAAAAAA/8AAFAgAEAAQBAARAQERAQIRAQMRAP/bAEMAAgEBAQEBAgEBAQICAgICBAMCAgICBQQEAwQGBQYGBgUGBgYHCQgGBwkHBgYICwgJCgoKCgoGCAsMCwoMCQoKCv/bAEMBAgICAgICBQMDBQoHBgcKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCv/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/aAA4EABEBEQIRAwAAPwD/AH8P+f8AP9/D9/KAAKAAKAAK/9k=', 'base64'), /CMYK/]);
  for (const alpha of [0, 254]) {
    const pixels = new Uint8Array(2049 * 2 * 4).fill(255); pixels[pixels.length - 1] = alpha;
    cases.push([rgbaPng(2049, 2, pixels), /투명/]);
  }
  for (const [bytes, error] of cases) {
    const original = file(bytes), before = sha(bytes);
    await assert.rejects(preparePrecisionImport(original), error);
    assert.equal(sha(new Uint8Array(await original.arrayBuffer())), before);
  }
  assert.equal(h.canvases.length, 0);
  // A rejected source does not poison the next valid import.
  assert.equal((await preparePrecisionImport(file(png()))).width, 640);
});

test('supported matrix ICC is retained as provenance, not silently treated as untagged', async t => {
  harness(t);
  const source = new LightCraftPhoto(rgbPng(6, 4, 8, () => [80, 100, 120]));
  let bytes: Uint8Array;
  try { bytes = source.export_png16(neutral, 6, 4); } finally { source.free(); }
  const result = await preparePrecisionImport(file(bytes));
  assert.equal(result.colorOrigin, 'IccMatrixTrc'); assert.deepEqual(await pngPixels(result.blob), reference(bytes).pixels);
});

for (const failure of ['context', 'imageData', 'put', 'png', 'encode', 'post', 'worker', 'hash'] as Failure[]) {
  test(`${failure} failure rejects and terminates the worker`, async t => {
    const h = harness(t, failure), original = file(png()), before = sha(new Uint8Array(await original.arrayBuffer()));
    await assert.rejects(preparePrecisionImport(original));
    assert.equal(h.workers.length, 1); assert.equal(h.workers[0].terminated, true);
    for (const canvas of h.canvases) { assert.equal(canvas.width, 0); assert.equal(canvas.height, 0); }
    assert.equal(sha(new Uint8Array(await original.arrayBuffer())), before);
  });
}


test('read failures never publish a PNG or start a worker', async t => {
  const h = harness(t), original = file(png());
  original.arrayBuffer = () => Promise.reject(new Error('original read failed'));
  await assert.rejects(preparePrecisionImport(original), /original read failed/);
  assert.equal(h.workers.length, 0); assert.equal(h.canvases.length, 0);
});

test('unsupported ICC color spaces are rejected rather than interpreted as RGB', async t => {
  const h = harness(t), source = new LightCraftPhoto(rgbPng(6, 4, 8, () => [80, 100, 120]));
  let bytes: Buffer;
  try { bytes = Buffer.from(source.export_png16(neutral, 6, 4)); } finally { source.free(); }
  for (let p = 8; p < bytes.length;) {
    const size = bytes.readUInt32BE(p);
    if (bytes.toString('ascii', p + 4, p + 8) === 'iCCP') {
      const data = bytes.subarray(p + 8, p + 8 + size), start = data.indexOf(0) + 2;
      const profile = inflateSync(data.subarray(start));
      for (const space of ['CMYK', 'Lab ']) {
        const modified = Buffer.from(profile); modified.write(space, 16, 'ascii');
        const chunk = pngChunk('iCCP', Buffer.concat([data.subarray(0, start), deflateSync(modified)]));
        const original = file(Buffer.concat([bytes.subarray(0, p), chunk, bytes.subarray(p + 12 + size)]));
        const before = sha(new Uint8Array(await original.arrayBuffer()));
        await assert.rejects(preparePrecisionImport(original), /ICC/);
        assert.equal(sha(new Uint8Array(await original.arrayBuffer())), before);
      }
      assert.equal(h.canvases.length, 0); return;
    }
    p += size + 12;
  }
  assert.fail('The supported fixture must contain an ICC profile');
});
