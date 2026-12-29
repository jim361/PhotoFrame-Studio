import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { compileFunction } from 'node:vm';
import { Worker as NodeWorker } from 'node:worker_threads';
import type { TransferListItem } from 'node:worker_threads';
import { inflateSync } from 'node:zlib';
import ts from 'typescript';
import * as editor from '../src/editor.ts';
import * as queue from '../src/exportQueue.ts';
import * as frames from '../src/frame16Export.ts';
import { frame16Limits } from '../src/frame16Resources.ts';
import * as framePreflight from '../src/frameExportPreflight.ts';
import * as frameSettings from '../src/frame-ui/settings.ts';
import * as frameRenderer from '../src/frame-ui/renderer.ts';
import { photoPalette } from '../src/frame-ui/photoTones.ts';
import { withFooterPositions } from '../src/frame-ui/footerPlacement.ts';
import * as nativeSettings from '../src/nativeSettings.ts';
import * as viewport from '../src/pixelViewport.ts';
import * as protocol from '../src/lightcraftWorkerProtocol.ts';
import * as photoEncoding from '../src/photoEncoding.ts';
import * as photoLimits from '../src/photoLimits.ts';
import * as sourceErrors from '../src/sourceError.ts';
import type { CaptureMetadata } from '../src/captureMetadata.ts';
import { readCaptureMetadata } from '../src/captureMetadata.ts';
import type { NativeInvoke } from '../src/nativeHostClient.ts';
import { NativeHostClient, productWasmSha256, responseFrame } from '../src/nativeHostClient.ts';
import type { FilmLook } from '../src/filmLook.ts';
import * as externalLut from '../src/externalLut.ts';
import * as catalog from '../src/filmCatalog.ts';
import { histogram } from '../src/histogram.ts';
import { Superseded } from '../src/latestTask.ts';
import { installCanvas, rasterizeSolverText } from './fixtures/frame16Canvas.mjs';
import { applyFilmLook, ektar100, gold200, portra400 } from '../src/filmLook.ts';
import { readRgb16, rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';

function compile(name: string) {
  const url = new URL('../src/' + name + '.ts', import.meta.url);
  return ts.transpileModule(readFileSync(url, 'utf8').replaceAll('import.meta.url', JSON.stringify(url.href)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}
function load<T>(code: string, deps: Record<string, unknown>) {
  const exports = {};
  compileFunction(code, ['require', 'exports'])((name: string) => {
    assert.ok(name in deps, name);
    return deps[name];
  }, exports);
  return exports as T;
}

const exportCode = compile('renderExport');
const nativeCode = compile('nativePhoto');
const clientCode = compile('lightcraftClient');
const lightcraftCode = compile('lightcraftLabWorker');
const formats = ['frame-png16', 'frame-tiff16'] as const;
const width = 8, height = 4;
const original: CaptureMetadata = {
  status: 'present', camera: 'AC Cam A', lens: 'Prime 35mm',
  details: { make: 'AC', model: 'Cam A', iso: 400 },
};
const photo = (id: string): Extract<editor.Photo, { engine: 'lightcraft' }> => ({
  id, name: id + '.png', engine: 'lightcraft', src: 'blob:' + id, width, height, metadata: original,
  edit: { frame: 'white', frameWidth: 14, caption: '', native: nativeSettings.initialNativeSettings() },
});
const samples = Uint16Array.from({ length: width * height * 3 }, (_, i) => i * 513 + 3);
const input = rgbPng(width, height, 16, (x: number, y: number) => [32500 + x * 2000, 19000 + y * 1700, 14000 + x * 900]);
const wasm = readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
type WorkerRequest = { kind?: string; encoding?: photoEncoding.PhotoEncodingOptions; maxEdge?: number; look?: FilmLook; outputPort?: MessagePort };
const activeThreads = new Set<NodeWorker>();
const browserWorker = globalThis.Worker;

test.before(installCanvas);
test.after(async () => {
  if (browserWorker) Object.assign(globalThis, { Worker: browserWorker });
  else Reflect.deleteProperty(globalThis, 'Worker');
  await Promise.all([...activeThreads].map(thread => thread.terminate()));
});

function harness(options: { real?: boolean; invoke?: NativeInvoke; beforeTransfer?: (id: string) => Promise<void>; rawSamples?: Uint16Array } = {}) {
  const events: string[] = [];
  const controller = new AbortController();
  const file = new Blob([input], { type: 'image/png' });
  const rawAcknowledgements: number[] = [];
  const engineRequests: Omit<WorkerRequest, 'outputPort'>[] = [];

  class WorkerAdapter {
    thread: NodeWorker;
    kind: 'frame' | 'engine';
    onmessage?: (event: { data: any }) => void;
    onerror?: (error: Error) => void;
    onmessageerror?: (error: Error) => void;
    constructor(url: URL, { type }: WorkerOptions) {
      assert.equal(type, 'module');
      const engine = url.pathname.endsWith('/lightcraftLabWorker.ts');
      assert.ok(engine || url.pathname.endsWith('/frame16Worker.ts'), url.href);
      this.kind = engine ? 'engine' : 'frame';
      this.thread = new NodeWorker(new URL('./lutWorkerThread.mjs', import.meta.url), {
        workerData: engine ? { lightcraftCode } : { url: url.href },
      });
      const thread = this.thread;
      activeThreads.add(thread);
      thread.once('exit', () => activeThreads.delete(thread));
      thread.on('message', data => {
        if (engine && data.kind === 'rgb16') rawAcknowledgements.push(data.buffer.byteLength);
        this.onmessage?.({ data });
      });
      thread.on('error', error => this.onerror?.(error));
      thread.on('messageerror', error => this.onmessageerror?.(error));
    }
    postMessage(data: WorkerRequest & { port?: MessagePort; decoration?: MessagePort }, transfer: TransferListItem[]) {
      if (this.kind === 'frame') {
        assert.ok(data.port instanceof MessagePort);
        assert.deepEqual(transfer, [data.port, ...(data.decoration ? [data.decoration] : [])]);
        assert.equal('bands' in data, false, 'the worker requests decoration bands after it starts');
      } else {
        assert.ok(data.kind === 'rgb16' || data.kind === 'encoded', 'U16 export must not request preview or an intermediate PNG');
        if (data.kind === 'rgb16') assert.ok(data.outputPort && transfer.includes(data.outputPort));
        else assert.equal(data.outputPort, undefined);
        engineRequests.push({ kind: data.kind, encoding: data.encoding, maxEdge: data.maxEdge, look: data.look });
      }
      this.thread.postMessage(data, transfer);
      if (this.kind === 'frame') {
        events.push('frame:transfer');
      }
    }
    terminate() { events.push(this.kind + ':terminate'); void this.thread.terminate(); }
  }

  class RawProducer {
    async rgb16(item: editor.Photo, port: MessagePort) {
      events.push('rgb16:' + item.id);
      assert.ok(port instanceof MessagePort);
      await options.beforeTransfer?.(item.id);
      const { width, height } = item;
      const { buffer } = (options.rawSamples ?? samples).slice();
      port.postMessage({ width, height, buffer }, [buffer]);
      assert.ok(buffer.detached, 'the producer relinquishes raw RGB16 ownership');
      port.close();
      events.push('raw:transfer');
      return { width, height, buffer: new ArrayBuffer(0) };
    }
    stop() { events.push('stop'); }
    encode() { assert.fail('the frame producer must send raw RGB16'); }
    render() { assert.fail('U16 output must not request RGBA8 preview'); }
  }

  let native: unknown = { NativePhotoRenderer: RawProducer };
  if (options.real || options.invoke) {
    const client = load<typeof import('../src/lightcraftClient.ts')>(clientCode, {
      './externalLut.ts': externalLut,
      './filmCatalog.ts': catalog,
      './lightcraftWorkerProtocol.ts': protocol,
      './nativeHostClient.ts': { NativeHostClient: class extends NativeHostClient {
        constructor() { super(options.invoke); }
      } },
      './nativeRuntime.ts': { processingRuntime: () => options.invoke ? 'native-helper' : 'wasm' },
      './latestTask.ts': { Superseded },
    });
    native = load<typeof import('../src/nativePhoto.ts')>(nativeCode, {
      './editor': editor, './lightcraftClient': client, './nativeSettings': nativeSettings,
      './workspaceSession': { workspaceSession: { sourceBlob: async () => file } },
      './latestTask': { Superseded }, './nativeFrame': {},
      './frame-ui/settings.ts': frameSettings, './frame-ui/renderer.ts': frameRenderer,
      './pixelViewport.ts': viewport, './photoEncoding': photoEncoding,
      './photoLimits.ts': photoLimits,
      './sourceError.ts': sourceErrors, './histogram.ts': { histogram },
    });
  }
  const api = load<typeof import('../src/renderExport.ts')>(exportCode, {
    './editor': editor, './pixelClient': {}, './pixelViewport': viewport,
    './pngColor': {}, './frameJpeg': {}, './latestTask': { Superseded }, './exportQueue': queue,
    './frameExportPreflight': framePreflight, './frame16Export': frames, './largeFrameExport': {},
    './nativePhoto': native,
  });
  return { controller, events, rawAcknowledgements, engineRequests,
    renderExport(...args: Parameters<typeof api.renderExport>) {
      Object.assign(globalThis, { Worker: WorkerAdapter });
      return api.renderExport(...args);
    },
  };
}

function readTiff16(bytes: ArrayBuffer) {
  const header = new DataView(bytes);
  assert.equal(header.getUint32(0, true), 0x002a4949);
  const ifd = header.getUint32(4, true);
  const fields = new Map<number, { count: number; type: number; value: number }>();
  for (let idx = 0; idx < header.getUint16(ifd, true); idx++) {
    const offset = ifd + 2 + idx * 12;
    fields.set(header.getUint16(offset, true), {
      type: header.getUint16(offset + 2, true), count: header.getUint32(offset + 4, true), value: offset + 8,
    });
  }
  const values = (tag: number, byteSize: number) => {
    const field = fields.get(tag);
    assert.ok(field, 'missing TIFF tag ' + tag);
    const typeSizes: Record<number, number> = { 1: 1, 3: 2, 4: 4, 7: 1 };
    assert.equal(typeSizes[field.type], byteSize, 'TIFF tag type ' + tag);
    const offset = field.count * byteSize <= 4 ? field.value : header.getUint32(field.value, true);
    assert.ok(offset + field.count * byteSize <= bytes.byteLength);
    const read = byteSize === 1 ? (index: number) => header.getUint8(index)
      : byteSize === 2 ? (index: number) => header.getUint16(index, true) : (index: number) => header.getUint32(index, true);
    return Array.from({ length: field.count }, (_, index) => read(offset + index * byteSize));
  };
  const scalar = (tag: number, byteSize = 2) => { const result = values(tag, byteSize); assert.equal(result.length, 1); return result[0]; };
  const width = scalar(256, 4), height = scalar(257, 4);
  assert.deepEqual(values(258, 2), [16, 16, 16]);
  assert.equal(scalar(262), 2);
  assert.equal(scalar(277), 3);
  assert.equal(fields.has(284) ? scalar(284) : 1, 1);
  const compression = scalar(259), predictor = fields.has(317) ? scalar(317) : 1;
  assert.ok([1, 8, 32946].includes(compression));
  assert.ok([1, 2].includes(predictor));
  const offsets = values(273, 4), counts = values(279, 4), rowsPerStrip = scalar(278, 4);
  assert.ok(rowsPerStrip > 0);
  assert.equal(offsets.length, Math.ceil(height / rowsPerStrip));
  assert.equal(counts.length, offsets.length);
  const stride = width * 3, samples = new Uint16Array(stride * height);
  offsets.forEach((offset, strip) => {
    assert.ok(offset + counts[strip] <= bytes.byteLength);
    const encoded = Buffer.from(bytes, offset, counts[strip]);
    const data = compression === 1 ? encoded : inflateSync(encoded);
    const firstRow = strip * rowsPerStrip;
    const rows = Math.min(rowsPerStrip, height - firstRow);
    assert.equal(data.length, rows * stride * 2);
    for (let index = 0; index < rows * stride; index++) {
      const sample = firstRow * stride + index;
      const previous = predictor === 2 && index % stride >= 3 ? samples[sample - 3] : 0;
      samples[sample] = (data.readUInt16LE(index * 2) + previous) & 0xffff;
    }
  });
  return { width, height, samples, icc: Buffer.from(values(34675, 1)), compression, predictor };
}

const trackSettlement = (pending: Promise<unknown>) => {
  let settled = false;
  void pending.then(() => { settled = true; }, () => { settled = true; });
  return () => settled;
};

test('real renderExport sends raw U16 to both frame formats and omits capture metadata by default', async () => {
  const h = harness();
  for (const format of formats) {
    const result = await h.renderExport(photo('one'), { format, quality: 95 }, h.controller.signal);
    assert.equal(result.kind, format === 'frame-png16' ? 'png' : 'tiff');
    assert.equal(result.blob.type, 'image/' + result.kind);
    assert.deepEqual(await readCaptureMetadata(result.blob), { status: 'missing' });
    const included = await h.renderExport(photo('one'), { format, quality: 95, metadataPolicy: 'original-capture' }, h.controller.signal);
    const metadata = await readCaptureMetadata(included.blob);
    assert.equal(metadata.status, 'present');
    assert.equal(metadata.camera, original.camera);
    assert.equal(metadata.lens, original.lens);
    assert.equal(metadata.details?.iso, original.details?.iso);
  }
  assert.equal(h.events.filter(event => event === 'rgb16:one').length, 4);
  assert.equal(h.events.filter(event => event === 'raw:transfer').length, 4);
});

test('the worker reads decoration bands from successive bounded Canvas tiles and preserves each photo row', async t => {
  const item = { ...photo('multiple-tiles'), width: 4000, height: 620 };
  item.edit.frameWidth = 10;
  const stride = item.width * 3;
  const rawSamples = Uint16Array.from({ length: stride * item.height }, (_, i) => (i * 239 + 103) & 65535);
  const h = harness({ rawSamples });
  const create = document.createElement.bind(document);
  const tiles = new Set<HTMLCanvasElement>();
  t.mock.method(document, 'createElement', (tag: 'canvas') => {
    const canvas = create(tag);
    const context = canvas.getContext('2d')!;
    const read = context.getImageData.bind(context);
    context.getImageData = (x, y, width, height) => {
      assert.ok(h.events.includes('raw:transfer'));
      assert.ok(canvas.width * canvas.height <= frame16Limits.decorationCanvasPixels);
      assert.ok(width * height <= frame16Limits.bandPixels && y + height <= canvas.height);
      tiles.add(canvas);
      return read(x, y, width, height);
    };
    return canvas;
  });
  const output = await h.renderExport(item, { format: 'frame-tiff16', quality: 95 }, h.controller.signal);
  assert.equal(tiles.size, 2);
  assert.ok([...tiles].every(canvas => canvas.width === 0 && canvas.height === 0));
  const decoded = readTiff16(await output.blob.arrayBuffer());
  const margin = 62;
  assert.deepEqual([decoded.width, decoded.height], [item.width + 2 * margin, item.height + 2 * margin]);
  for (let y = 0; y < item.height; y++) {
    const offset = ((y + margin) * decoded.width + margin) * 3;
    assert.deepEqual(decoded.samples.subarray(offset, offset + stride), rawSamples.subarray(y * stride, (y + 1) * stride));
  }
});

test('basic matte and rounded designed matte reach the worker and preserve RGB16 in PNG and TIFF', async () => {
  const rawSamples = new Uint16Array(width * height * 3).fill(12345);
  const h = harness({ rawSamples });
  const source = { width, height, samples: rawSamples, colorSpace: 'srgb' as const };
  for (const frame of ['white', 'gallery'] as const) {
    const item = photo(frame);
    item.edit = { ...item.edit, frame, frameWidth: 0, frameOutput: { mode: 'matte', width: 9, height: 16 },
      frameDesign: { logo: 'none', fields: [], ...(frame === 'gallery' && { roundedCorners: true }) } };
    for (const format of formats) {
      const reference = await frames.renderFrame16(source, item.edit, item.metadata, { format });
      assert.equal(reference.layout.card?.rect.x, .5);
      assert.equal((reference.layout.card?.radius ?? 0) > 0, frame === 'gallery');
      const result = await h.renderExport(item, { format, quality: 95 }, h.controller.signal);
      const bytes = await result.blob.arrayBuffer();
      assert.deepEqual(bytes, await reference.blob.arrayBuffer());
      const decoded = format === 'frame-png16' ? readRgb16(new Uint8Array(bytes)) : readTiff16(bytes);
      assert.deepEqual([decoded.width, decoded.height], [9, 16]);
      const pixel = (x: number, y: number) => Array.from(decoded.samples.subarray((y * decoded.width + x) * 3, (y * decoded.width + x) * 3 + 3));
      assert.deepEqual(pixel(4, 0), [0, 0, 0]);
      assert.deepEqual(pixel(4, 7), [12345, 12345, 12345]);
      assert.deepEqual(pixel(8, 7), [6173, 6173, 6173]);
    }
  }
  assert.equal(h.events.filter(event => event === 'frame:transfer').length, 4);
});

test('PNG16 and TIFF16 write identical matte and one-pixel border colors for all output formats', async () => {
  const h = harness({ rawSamples: new Uint16Array(width * height * 3).fill(12345) });
  const item = photo('colored-card');
  item.edit = { ...item.edit, frameWidth: 0 };
  for (const output of [
    { mode: 'matte', width: 1, height: 1 }, { mode: 'ratio', width: 1, height: 1 },
    { mode: 'print', widthMm: 1.2, heightMm: 1, dpi: 254 },
  ] as const) for (const borderColor of ['#bf6030', undefined]) {
    item.edit.frameOutput = { ...output, color: '#134280', ...(borderColor && { borderColor }) };
    const frameWidth = output.mode === 'print' ? 12 : 8, frameHeight = output.mode === 'print' ? 10 : 8;
    const left = (frameWidth - width) / 2, top = (frameHeight - height) / 2;
    for (const format of formats) {
      const result = await h.renderExport(item, { format, quality: 95 }, h.controller.signal);
      const bytes = await result.blob.arrayBuffer();
      const decoded = format === 'frame-png16' ? readRgb16(new Uint8Array(bytes)) : readTiff16(bytes);
      const pixel = (x: number, y: number) => [...decoded.samples.slice((y * decoded.width + x) * 3, (y * decoded.width + x) * 3 + 3)];
      const border = borderColor ? [191, 96, 48].map(value => value * 257) : [12345, 12345, 12345];
      assert.deepEqual([decoded.width, decoded.height], [frameWidth, frameHeight]);
      assert.deepEqual(pixel(0, 0), [19, 66, 128].map(value => value * 257));
      assert.deepEqual(pixel(left, top), border);
      assert.deepEqual(pixel(left + 1, top + 1), [12345, 12345, 12345]);
      assert.deepEqual(pixel(left + width - 1, top + height - 1), border);
    }
  }
});

test('legacy basic palette colors reach PNG16 and TIFF16 without changing the photo samples', async () => {
  const h = harness();
  const source = { width, height, samples, colorSpace: 'srgb' as const };
  for (const frame of ['white', 'instant'] as const) for (const [basicBackground, rgb] of [
    [undefined, [244, 240, 230]],
    ['white', [255, 255, 255]],
    ['black', [21, 21, 21]],
    ['ivory', [244, 240, 230]],
  ] as const) {
    const item = photo(frame);
    item.edit = { ...item.edit, frame, frameDesign: { background: 'black', ...(basicBackground && { basicBackground }) } };
    for (const format of formats) {
      const reference = await frames.renderFrame16(source, item.edit, item.metadata, { format });
      const result = await h.renderExport(item, { format, quality: 95 }, h.controller.signal);
      const bytes = await result.blob.arrayBuffer();
      assert.deepEqual(bytes, await reference.blob.arrayBuffer());
      const decoded = format === 'frame-png16' ? readRgb16(new Uint8Array(bytes)) : readTiff16(bytes);
      assert.deepEqual([...decoded.samples.slice(0, 3)], rgb.map(channel => channel * 257), frame + ' ' + basicBackground);
      const { x, y } = reference.layout.photoWindow;
      const firstPhotoSample = (y * decoded.width + x) * 3;
      assert.deepEqual(decoded.samples.slice(firstPhotoSample, firstPhotoSample + 3), samples.slice(0, 3));
    }
  }
});

for (const frame of ['white', 'vertical-band', 'none'] as const) test(`PNG16 and TIFF16 confine palette samples to frame decorations: ${frame}`, async () => {
  const item = { ...photo('palette'), width: 192, height: 144 };
  item.edit = { ...editor.initialEdit, native: item.edit.native, frame, captureFields: ['camera'],
    frameDesign: { logo: 'none', fields: ['camera'] } };
  const rawSamples = new Uint16Array(item.width * item.height * 3);
  for (let y = 0; y < item.height; y++) for (let x = 0; x < item.width; x++) {
    rawSamples.set([(24 + x) * 257 + 19, (35 + y) * 257 + 31, (170 - Math.floor(x / 2)) * 257 + 43],
      (y * item.width + x) * 3);
  }
  const expected = new Set(photoPalette({ width: item.width, height: item.height, samples: rawSamples })
    .map(rgb => rgb.map(channel => channel * 257).join(',')));
  assert.equal(expected.size, 5);
  const plain = editor.frameGeometry(item.width, item.height, item.edit, Infinity, item.metadata);
  const h = harness({ rawSamples });

  for (const format of formats) {
    const render = async (edit: typeof item.edit): Promise<{ width: number; height: number; samples: Uint16Array }> => {
      const { blob } = await h.renderExport({ ...item, edit }, { format, quality: 95 }, h.controller.signal);
      const bytes = await blob.arrayBuffer();
      return format === 'frame-png16' ? readRgb16(new Uint8Array(bytes)) : readTiff16(bytes);
    };
    const baseline = await render(item.edit);
    for (let y = 0; y < item.height; y++) {
      const stride = item.width * 3, offset = ((y + plain.y) * baseline.width + plain.x) * 3;
      assert.deepEqual(baseline.samples.subarray(offset, offset + stride), rawSamples.subarray(y * stride, (y + 1) * stride));
    }
    for (const palette of ['chips', 'strip'] as const) {
      const withPalette = { ...item.edit, frameDesign: { ...item.edit.frameDesign, palette } };
      if (frame === 'none') {
        assert.deepEqual(await render(withPalette), baseline);
        continue;
      }
      const renderAt = async (x: number, y: number) => {
        const edit = { ...withPalette, frameDesign: withFooterPositions(withPalette, { palette: { x, y } }) };
        const output = await render(edit);
        const label = `${format} ${palette}`;
        const layout = editor.frameGeometry(item.width, item.height, edit, Infinity, item.metadata);
        assert.deepEqual([layout.x, layout.y, layout.imageWidth, layout.imageHeight],
          [plain.x, plain.y, plain.imageWidth, plain.imageHeight], label);
        const stride = layout.imageWidth * 3;
        for (let row = layout.y; row < layout.y + layout.imageHeight; row++) {
          const start = (row * output.width + layout.x) * 3, plainStart = (row * baseline.width + plain.x) * 3;
          assert.deepEqual(output.samples.subarray(start, start + stride), baseline.samples.subarray(plainStart, plainStart + stride),
            `${label} photo row ${row}`);
        }
        const area = frame === 'vertical-band'
          ? { x: 0, y: 0, width: layout.x, height: output.height }
          : editor.basicFooter(layout);
        const colors = new Set<string>();
        let left = Infinity, top = Infinity;
        for (let row = 0; row < output.height; row++) for (let col = 0; col < output.width; col++) {
          if (col >= layout.x && col < layout.x + layout.imageWidth && row >= layout.y && row < layout.y + layout.imageHeight) continue;
          const offset = (row * output.width + col) * 3, color = output.samples.subarray(offset, offset + 3).join(',');
          if (!expected.has(color)) continue;
          assert.ok(col >= area.x && col < area.x + area.width && row >= area.y && row < area.y + area.height,
            `${label} painted a swatch outside the shooting-information area at (${col}, ${row})`);
          colors.add(color);
          left = Math.min(left, col);
          top = Math.min(top, row);
        }
        assert.deepEqual(colors, expected, label);
        return { left, top };
      };
      const start = await renderAt(.2, .2), moved = await renderAt(.8, .8);
      assert.ok(moved.left > start.left && moved.top > start.top, `${format} ${palette} follows the edited position`);
    }
  }
  assert.ok(h.events.includes('frame:transfer'));
});

test('raw PNG16 and TIFF16 paint one colored capture block and preserve photo samples', async t => {
  const item = { ...photo('capture-block'), width: 160, height: 120,
    metadata: { status: 'present', camera: 'Camera', lens: 'Lens' } as CaptureMetadata };
  const rawSamples = new Uint16Array(item.width * item.height * 3).fill(12345);
  const source = { width: item.width, height: item.height, samples: rawSamples, colorSpace: 'srgb' as const };
  const create = document.createElement.bind(document);
  const paints: string[] = [];
  t.mock.method(document, 'createElement', (tag: 'canvas') => {
    const canvas = create(tag);
    const ctx = (canvas as any).ctx;
    ctx.fillText = (text: string, x: number, y: number) => {
      paints.push(text);
      const rgb = ctx.fillStyle.match(/[0-9a-f]{2}/gi).map((value: string) => parseInt(value, 16));
      ctx.paint(x, y - 1, 1, 1, () => [...rgb, 255]);
    };
    return canvas;
  });
  const h = harness({ rawSamples });
  for (const frame of ['white', 'instax-square'] as const) {
    item.edit = { ...item.edit, frame, caption: 'Title', filmName: 'Film', captureFields: ['camera', 'lens'],
      frameDesign: { captureBlock: true, logo: 'none', fields: ['camera', 'lens', 'film'],
        footerHeights: { [frame]: 30 }, decorationStyles: { film: { color: '#c54b8e' } } } };
    for (const format of formats) {
      const reference = await frames.renderFrame16(source, item.edit, item.metadata, { format });
      paints.length = 0;
      const output = await h.renderExport(item, { format, quality: 95 }, h.controller.signal);
      assert.deepEqual(paints, ['Title', 'Camera', 'Lens', 'Film'], frame + ' ' + format);
      const bytes = await output.blob.arrayBuffer();
      assert.deepEqual(bytes, await reference.blob.arrayBuffer());
      const decoded = format === 'frame-png16' ? readRgb16(new Uint8Array(bytes)) : readTiff16(bytes);
      const { x, y, width, height } = reference.layout.photoWindow;
      const photoSample = ((y + Math.floor(height / 2)) * decoded.width + x + Math.floor(width / 2)) * 3;
      assert.deepEqual([...decoded.samples.slice(photoSample, photoSample + 3)], [12345, 12345, 12345]);
      assert.ok(decoded.samples.some((value, i) => i % 3 === 0 && value === 197 * 257
        && decoded.samples[i + 1] === 75 * 257 && decoded.samples[i + 2] === 142 * 257), frame + ' ' + format);
    }
  }
});

for (const outerMatte of [true, false]) test(`magazine PNG16 and TIFF16 preserve samples and placement, outer matte: ${outerMatte}`, async t => {
  const create = document.createElement.bind(document);
  const ink = [255, 60, 100, 128];
  t.mock.method(document, 'createElement', (tag: 'canvas') => rasterizeSolverText(create(tag), ink));

  const item = { ...photo('magazine'), width: 96, height: 64 };
  item.edit = { ...item.edit, frame: 'magazine', caption: 'COVER',
    frameOutput: { mode: outerMatte ? 'matte' : 'ratio', width: 1, height: 1, color: '#000000' },
    frameDesign: { logo: 'none', fields: [], author: 'BYLINE', roundedCorners: true,
      regionPositions: { magazine: { caption: { x: .5, y: .5 }, author: { x: .1, y: .05 } } } } };
  const rawSamples = Uint16Array.from({ length: item.width * item.height * 3 }, (_, i) => (i * 17 + 123) % 65536);
  const before = rawSamples.slice(), h = harness({ rawSamples });
  const source = { width: item.width, height: item.height, samples: rawSamples, colorSpace: 'srgb' as const };
  const plan = await frameRenderer.planDesignedFrame(item.width, item.height, item.edit, item.metadata, Infinity);
  const { canvas } = await frameRenderer.composeDesignedDecorations(item.width, item.height, item.edit, item.metadata, Infinity, plan);
  const rgba = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
  const { drawRect, card } = plan.geometry;
  let overPhoto = 0, overMatte = 0;
  const plain = await frames.renderFrame16(source, { ...item.edit, caption: '', frameDesign: { ...item.edit.frameDesign, author: '' } },
    item.metadata, { format: 'frame-png16' });
  const baseline = readRgb16(new Uint8Array(await plain.blob.arrayBuffer())).samples;
  const expected = baseline.slice();
  for (let i = 0; i < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width), offset = i / 4 * 3;
    if (y < card!.rect.y) {
      overMatte++;
      assert.deepEqual([...baseline.slice(offset, offset + 3)], [0, 0, 0]);
    } else {
      overPhoto++;
      const from = ((y - drawRect.y) * source.width + x - drawRect.x) * 3;
      assert.deepEqual(baseline.slice(offset, offset + 3), before.slice(from, from + 3));
    }
    for (let c = 0; c < 3; c++) expected[offset + c] = Math.round((rgba[i + c] * 257 * 128 + baseline[offset + c] * 127) / 255);
  }
  assert.equal(overPhoto, outerMatte ? 2 : 1);
  assert.equal(overMatte, outerMatte ? 0 : 1);
  for (const format of formats) {
    const output = await h.renderExport(item, { format, quality: 95 }, h.controller.signal);
    const reference = await frames.renderFrame16(source, item.edit, item.metadata, { format });
    const bytes = await output.blob.arrayBuffer();
    const decoded = format === 'frame-png16' ? readRgb16(new Uint8Array(bytes)) : readTiff16(bytes);
    assert.deepEqual([decoded.width, decoded.height], [96, 96]);
    assert.deepEqual(decoded.samples, expected);
    assert.deepEqual(bytes, await reference.blob.arrayBuffer());
  }
  assert.deepEqual(source.samples, before);
  assert.equal(h.events.filter(event => event === 'frame:transfer').length, 2);
});

for (const id of [gold200, portra400, ektar100]) test(id + ' matches real WASM RGB16 in photo-only and framed exports', async () => {
  await init({ module_or_path: wasm });
  const before = input.slice(), item = photo(id);
  const source = new LightCraftPhoto(input), settings = nativeSettings.serializeNativeSettings(item.edit.native);
  const look = { id, strength: 100 }, lookJson = JSON.stringify(look);
  const expected = await (async () => {
    try {
      const png = source.export_encoded(settings, JSON.stringify({ format: 'png16' }));
      const rendered = source.export_rgb16(settings, 8192, lookJson);
      try {
        const plain = readRgb16(png.take_bytes());
        const looked = plain.samples.slice();
        await applyFilmLook(looked, 3, look);
        assert.notDeepEqual(looked, plain.samples);
        assert.deepEqual([rendered.width, rendered.height], [width, height]);
        assert.deepEqual(rendered.take_samples(), looked);
        return { looked, icc: plain.icc };
      } finally { png.free(); rendered.free(); }
    } finally { source.free(); }
  })();
  assert.ok(expected.icc?.length > 128);
  const h = harness({ real: true });
  for (const format of ['png16', 'tiff16', ...formats] as const) {
    const framed = format.startsWith('frame-');
    const render = async (strength?: number) => {
      const requestStart = h.engineRequests.length;
      const output = await h.renderExport(strength === undefined ? item
        : { ...item, edit: { ...item.edit, filmLook: { id, strength } } }, { format, quality: 95 }, h.controller.signal);
      assert.deepEqual(h.engineRequests.slice(requestStart), [{ kind: framed ? 'rgb16' : 'encoded',
        encoding: framed ? undefined : { format }, maxEdge: framed ? 8192 : undefined, look: strength ? { id, strength } : undefined }]);
      return output;
    };
    const plain = await render(), zero = await render(0), result = await render(100);
    assert.deepEqual(await zero.blob.arrayBuffer(), await plain.blob.arrayBuffer());
    const parse = async (blob: Blob) => {
      const bytes = await blob.arrayBuffer();
      const decoded = format.endsWith('png16') ? readRgb16(new Uint8Array(bytes)) : readTiff16(bytes);
      assert.deepEqual([decoded.width, decoded.height], [result.width, result.height]);
      assert.deepEqual(decoded.icc, expected.icc);
      return decoded;
    };
    const decoded = await parse(result.blob), actual = decoded.samples;
    if (format.endsWith('tiff16')) {
      assert.ok('compression' in decoded && 'predictor' in decoded);
      assert.deepEqual([decoded.compression, decoded.predictor], framed ? [1, 1] : [8, 2]);
    }
    if (!framed) { assert.deepEqual(actual, expected.looked); continue; }
    assert.deepEqual([result.width, result.height], [width + 2, height + 2]);
    const neutral = (await parse(plain.blob)).samples;
    for (let y = 0; y < result.height; y++) for (let x = 0; x < result.width; x++) {
      const i = (y * result.width + x) * 3, j = ((y - 1) * width + x - 1) * 3;
      const wanted = x >= 1 && x <= width && y >= 1 && y <= height
        ? expected.looked.subarray(j, j + 3) : neutral.subarray(i, i + 3);
      assert.deepEqual(actual.subarray(i, i + 3), wanted);
    }
  }
  assert.deepEqual(h.rawAcknowledgements, [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(input, before);
});

test('producer cleanup precedes observation and worker shutdown; diagnostics preserve bytes', async () => {
  for (const format of formats) {
    const plain = harness(), observed = harness();
    const expected = await plain.renderExport(photo('one'), { format, quality: 95 }, plain.controller.signal);
    const diagnostics: unknown[][] = [];
    const actual = await observed.renderExport(photo('one'), { format, quality: 95 }, observed.controller.signal,
      (...event) => {
        diagnostics.push(event);
        observed.events.push('observe:' + event.slice(0, 2).join(':'));
        throw new Error('diagnostic error');
      });
    assert.deepEqual(await actual.blob.arrayBuffer(), await expected.blob.arrayBuffer());
    assert.deepEqual(diagnostics, [['producer', 'start', 0], ['producer', 'end', 0]]);
    assert.deepEqual(observed.events.slice(0, 8), [
      'frame:transfer', 'observe:producer:start', 'rgb16:one', 'raw:transfer', 'stop',
      'observe:producer:end', 'frame:terminate', 'stop',
    ]);
  }
});

test('abort awaits a late raw transfer before rejecting with the abort reason', { timeout: 10_000 }, async () => {
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const reason = new Error('late cancelled');
  const h = harness({ beforeTransfer: async () => { started.resolve(); await finish.promise; } });
  const pending = h.renderExport(photo('one'), { format: 'frame-png16', quality: 95 }, h.controller.signal,
    (part, boundary) => { h.events.push(part + ':' + boundary); });
  const rejected = assert.rejects(pending, error => error === reason);
  const settled = trackSettlement(pending);
  await Promise.race([started.promise, pending]);
  h.controller.abort(reason);
  await tick();
  const duringCleanup = { settled: settled(), events: h.events.slice() };
  finish.resolve();
  await rejected;
  assert.equal(duringCleanup.settled, false);
  assert.deepEqual(duringCleanup.events, ['frame:transfer', 'producer:start', 'rgb16:one', 'stop']);
  assert.deepEqual(h.events.slice(4), ['raw:transfer', 'stop', 'producer:end', 'frame:terminate', 'stop']);
});

test('late producer errors retain identity; only Superseded is converted to AbortError', async () => {
  for (const error of [new Error('late decode'), new Superseded()]) {
    const h = harness({ beforeTransfer: async () => { h.controller.abort(); throw error; } });
    await assert.rejects(h.renderExport(photo('one'), { format: 'frame-png16', quality: 95 }, h.controller.signal),
      reason => error instanceof Superseded ? (reason as Error).name === 'AbortError' : reason === error);
    assert.ok(h.events.includes('frame:terminate'));
    assert.equal(h.events.at(-1), 'stop');
  }
});

test('aborted frame export waits for native IPC cleanup and preserves its fatal error', { timeout: 10_000 }, async () => {
  const rendering = Promise.withResolvers<Record<string, unknown>>();
  const cancelling = Promise.withResolvers<Record<string, unknown>>();
  const renderReply = Promise.withResolvers<never>(), cancelReply = Promise.withResolvers<never>();
  const failure = Object.assign(new Error('fatal reap'), { code: 'cleanup', fatal: true });
  const invoke = (async (command: string, args: ArrayBuffer | Record<string, unknown>) => {
    if (command === 'desktop_native_info') return { protocol: 1, wasmSha256: productWasmSha256, rendererFingerprint: 'a'.repeat(64) };
    if (command === 'desktop_native_render') {
      assert.ok(args instanceof ArrayBuffer);
      rendering.resolve(responseFrame(args).header);
      return renderReply.promise;
    }
    assert.equal(command, 'desktop_native_cancel');
    assert.ok(!(args instanceof ArrayBuffer));
    cancelling.resolve(args);
    return cancelReply.promise;
  }) as NativeInvoke;
  const h = harness({ invoke });
  const pending = h.renderExport(photo('one'), { format: 'frame-tiff16', quality: 95 }, h.controller.signal);
  const rejected = assert.rejects(pending, error => error === failure);
  const settled = trackSettlement(pending);
  const request = await Promise.race([rendering.promise, pending]);
  h.controller.abort();
  const cancel = await Promise.race([cancelling.promise, pending]);
  renderReply.reject({ code: 'cancelled', message: 'render ended', fatal: false });
  await tick();
  const duringCleanup = { settled: settled(), terminated: h.events.includes('frame:terminate') };
  cancelReply.reject(failure);
  await rejected;
  assert.deepEqual(request.operation, { kind: 'encode', format: 'rgb16', maxEdge: 8192 });
  assert.deepEqual(cancel, { requestId: request.requestId, sourceGeneration: request.sourceGeneration });
  assert.deepEqual(duringCleanup, { settled: false, terminated: false });
  assert.ok(h.events.includes('frame:terminate'));
});

test('U16 fatal failure holds later queue entries and retry skips committed files', async () => {
  const format = { format: 'frame-png16', quality: 95 } as const;
  const failure = Object.assign(new Error('fatal reap'), { fatal: true });
  let fail = true;
  const h = harness({ beforeTransfer: async id => { if (fail && id === 'b') throw failure; } });
  const run = async (job: queue.ExportJob, saving: () => void) => {
    const output = await h.renderExport(job.photo, format, h.controller.signal);
    queue.checkExportCancelled(h.controller.signal);
    saving();
    return { name: job.filename, width: output.width, height: output.height, bytes: output.blob.size };
  };
  const jobs = queue.createExportJobs(['a', 'b', 'c'].map(photo), format);
  const first = await queue.executeExportQueue(jobs, h.controller.signal, run, () => {});
  assert.deepEqual(first.map(job => job.status), ['saved', 'failed', 'held']);
  assert.equal(first[1].error, failure.message);
  fail = false;
  const retry = await queue.executeExportQueue(first, h.controller.signal, run, () => {});
  assert.deepEqual(retry.map(job => job.status), ['saved', 'saved', 'saved']);
  assert.equal(retry[0], first[0]);
  assert.deepEqual(h.events.filter(event => event.startsWith('rgb16:')), ['rgb16:a', 'rgb16:b', 'rgb16:b', 'rgb16:c']);
});
