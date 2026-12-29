import './frame-ui/mockLogos.ts';
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as editor from '../src/editor.ts';
import * as design from '../src/frame-ui/settings.ts';
import * as renderer from '../src/frame-ui/renderer.ts';
import * as frameOutput from '../src/frame-ui/output.ts';
import * as frameGeometry from '../src/frame-ui/geometry.ts';
import * as photoLimits from '../src/photoLimits.ts';
import { renderFrameCard } from '../src/frame-ui/thumbnailRender.ts';
import * as framePreflight from '../src/frameExportPreflight.ts';
import * as queue from '../src/exportQueue.ts';
import * as latest from '../src/latestTask.ts';
import * as histogram from '../src/histogram.ts';
import * as filmLook from '../src/filmLook.ts';
import * as previewCapture from '../src/frame-ui/previewCapture.ts';
import { frame16Layout } from '../src/frame16.ts';
import { renderFrame16 } from '../src/frame16Export.ts';
import * as photoEffects from '../src/frame-ui/photoEffects.ts';
import { photoPalette } from '../src/frame-ui/photoTones.ts';
import { withFooterPositions } from '../src/frame-ui/footerPlacement.ts';
import { Canvas, installCanvas, rasterizeSolverText } from './fixtures/frame16Canvas.mjs';

function compile(name: string, deps: Record<string, unknown>, scope: Record<string, unknown> = {}) {
  deps = { './frame-ui/photoEffects': photoEffects, './frame-ui/output': frameOutput, './photoLimits': photoLimits, ...deps };
  const source = new URL('../src/' + name, import.meta.url);
  const code = ts.transpileModule(readFileSync(source, 'utf8').replaceAll('import.meta.url', JSON.stringify(source.href)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const api: any = {};
  vm.compileFunction(code, ['require', 'exports', ...Object.keys(scope)])((id: string) => {
    const key = id.replace(/\.ts$/, ''); assert.ok(key in deps, key); return deps[key];
  }, api, ...Object.values(scope));
  return api;
}
const print = { mode: 'print', widthMm: 12.8, heightMm: 9.6, dpi: 254 } as const;
const basicNative = compile('nativeFrame.ts', { './editor': editor, './histogram': histogram, './frame-ui/renderer': renderer,
  './frame-ui/previewCapture': previewCapture, './frame-ui/settings': design });
const native = compile('nativePhoto.ts', { './editor': editor, './lightcraftClient': { LightcraftClient: class { stop() {} } },
  './nativeSettings': {}, './workspaceSession': {}, './latestTask': latest, './nativeFrame': basicNative,
  './frame-ui/settings': design, './frame-ui/renderer': renderer, './pixelViewport': { detailSize: (p: any) => ({ width: p.width, height: p.height }) },
  './photoEncoding': {}, './sourceError': {}, './filmLook': filmLook, './histogram': histogram });

// Sample pixel centers to assert fully covered pixels and paint order without depending on platform antialiasing.
function installCardRaster(canvas: Canvas) {
  const ctx = canvas.ctx;
  const rect = ctx.rect.bind(ctx);
  let path: number[][] = [];
  ctx.beginPath = () => { path = []; };
  ctx.rect = (x: number, y: number, width: number, height: number) => {
    path.push([x, y, width, height, 0]);
    rect(x, y, width, height);
  };
  ctx.roundRect = (...card: number[]) => { path.push(card); };
  ctx.fill = (rule: string) => {
    assert.equal(rule, 'evenodd');
    const color = [...ctx.fillStyle.match(/[0-9a-f]{2}/gi).map(value => parseInt(value, 16)), 255];
    for (let row = 0; row < canvas.height; row++) for (let col = 0; col < canvas.width; col++) {
      let inside = false;
      for (const [x, y, width, height, r] of path) {
        const px = col + .5 - x, py = row + .5 - y;
        const dx = Math.max(r - px, px - (width - r), 0), dy = Math.max(r - py, py - (height - r), 0);
        if (dx * dx + dy * dy <= r * r) inside = !inside;
      }
      if (inside) canvas.data.set(color, (row * canvas.width + col) * 4);
    }
  };
  return canvas;
}

function harness(inputSize = { width: 64, height: 96 }, producePixels?: (width: number, height: number) => Uint8ClampedArray) {
  installCanvas();
  const create = document.createElement;
  document.createElement = ((tag: 'canvas') => installCardRaster(create(tag) as unknown as Canvas)) as typeof document.createElement;
  const requested: number[] = [], encodings: { format: string; width: number; height: number; pixels: Uint8ClampedArray }[] = [];
  const activity: string[] = [], loaded: string[] = [];
  const solid = (width: number, height: number) => {
    const pixels = new Uint8ClampedArray(width * height * 4).fill(48);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    return pixels;
  };
  const input = new Canvas(); input.width = inputSize.width; input.height = inputSize.height;
  input.data = solid(input.width, input.height);
  Object.assign(input, { naturalWidth: input.width, naturalHeight: input.height });
  const codec = (canvas: any, format: string) => {
    encodings.push({ format, width: canvas.width, height: canvas.height, pixels: canvas.data.slice() });
    return new Blob(['codec fixture'], { type: 'image/' + format });
  };
  class Native extends native.NativePhotoRenderer {
    stop() { activity.push('producer stopped'); super.stop(); }
    async output(p: any, _settings: unknown, _kind: unknown, edge: number, _encoding?: unknown, before = false,
      _measureBrightness = false, port?: MessagePort) {
      requested.push(edge);
      const scale = Math.min(1, edge / Math.max(p.width, p.height));
      const width = Math.max(1, Math.round(p.width * scale)), height = Math.max(1, Math.round(p.height * scale));
      const pixels = producePixels?.(width, height) ?? solid(width, height);
      if (p.transparent) pixels[3] = 128;
      await filmLook.applyFilmLook(pixels, 4, before ? undefined : p.edit.filmLook);
      const output = { width, height, buffer: pixels.buffer, decodeMs: 0, renderMs: 0 };
      if (port) {
        activity.push('photo sent');
        port.postMessage(output, [pixels.buffer]);
        port.close();
        return { ...output, buffer: new ArrayBuffer(0) };
      }
      return output;
    }
    async encode() { return { width: 64, height: 96, buffer: new Uint8Array([1, 2, 3]).buffer }; }
  }
  const api = compile('renderExport.ts', {
    './editor': { ...editor, loadImage: async (src: string) => { loaded.push(src); return input; }, canvasBlob: (canvas: any) => codec(canvas, 'png') },
    './nativePhoto': { NativePhotoRenderer: Native }, './pixelClient': { PixelClient: class {
      async process(get: () => any) { const pixels = get(); return { data: pixels.data, histogram: histogram.histogram(pixels.data), backend: 'fixture' }; }
      dispose() {}
    } },
    './pixelViewport': { detailSize: (p: any) => ({ width: p.width, height: p.height }), detailUnavailable: () => '' },
    './exportQueue': queue, './frameExportPreflight': framePreflight, './latestTask': latest, './frame16Export': {},
    './largeFrameExport': compile('largeFrameExport.ts', { './editor': editor, './nativePhoto': native,
      './pixelViewport': { detailSize: (p: any) => ({ width: p.width, height: p.height }) }, './frame-ui/renderer': renderer,
      './frame-ui/settings': design, './frame-ui/geometry': frameGeometry, './frame16Resources': { waitFrame16: (pending: Promise<unknown>) => pending } }),
    './pngColor': { assertSrgbCanvas() {}, tagSrgbCanvasPng: (blob: Blob) => blob },
    './frameJpeg': { encodeFrameJpeg: (canvas: any) => codec(canvas, 'jpeg'), verifyFrameJpeg: (blob: Blob) => blob },
  });
  return { ...api, requested, encodings, Native, codec, activity, loaded };
}

function installFrame8Fixture(t: TestContext, h: ReturnType<typeof harness>) {
  const jobs: any[] = [], allocations: [number, number][] = [];
  const sources: ArrayBuffer[] = [], photoBytesAtEncode: number[] = [];
  class Port {
    peer!: Port;
    queue: unknown[] = [];
    listener?: (event: { data: unknown }) => void;
    set onmessage(listener: NonNullable<Port['listener']>) { this.listener = listener; for (const data of this.queue.splice(0)) this.receive(data); }
    receive(data: unknown) { if (this.listener) queueMicrotask(() => this.listener?.({ data })); else this.queue.push(data); }
    postMessage(data: unknown) {
      if (data && typeof data === 'object' && 'buffer' in data && data.buffer instanceof ArrayBuffer) sources.push(data.buffer);
      this.peer.receive(data);
    }
    close() {}
  }
  class Channel {
    port1 = new Port(); port2 = new Port();
    constructor() { this.port1.peer = this.port2; this.port2.peer = this.port1; }
  }
  class Offscreen extends Canvas {
    constructor(width: number, height: number) {
      super(); this.width = width; this.height = height; installCardRaster(this); allocations.push([width, height]);
      const drawImage = this.ctx.drawImage.bind(this.ctx);
      this.ctx.drawImage = (source, ...args) => {
        if (!source.close || args.length !== 2) return drawImage(source, ...args);
        const [left, top] = args;
        // Decoration bitmaps in this fixture have binary alpha. Transparent pixels preserve the worker's base layer.
        this.ctx.paint(left, top, source.width, source.height, (x: number, y: number) => {
          const from = (y * source.width + x) * 4;
          if (source.data[from + 3]) return source.data.subarray(from, from + 4);
          const at = ((top + y) * this.width + left + x) * 4;
          return this.data.subarray(at, at + 4);
        });
      };
    }
    async convertToBlob(options: { type: string }) {
      photoBytesAtEncode.push(sources.at(-1)!.byteLength);
      return h.codec(this, options.type.split('/')[1]);
    }
  }
  class Worker {
    onmessage?: (event: { data: unknown }) => void;
    run: (event: { data: unknown }) => void;
    static stopped = 0;
    constructor() {
      h.activity.push('composer started');
      const self = { onmessage: (_event: { data: unknown }) => {}, postMessage: (data: unknown) => this.onmessage?.({ data }) };
      compile('frame8Worker.ts', { './pngColor': { tagSrgbCanvasPng: (blob: Blob) => blob },
        './frameJpeg': { verifyFrameJpeg: (blob: Blob) => blob }, './frame-ui/output': frameOutput }, { self });
      this.run = self.onmessage;
    }
    postMessage(data: unknown) { jobs.push(data); this.run({ data }); }
    terminate() { Worker.stopped++; }
  }
  const instrumentation = { Worker, MessageChannel: Channel, OffscreenCanvas: Offscreen,
    createImageBitmap: async (canvas: Canvas) => {
      h.activity.push('decoration prepared');
      return { width: canvas.width, height: canvas.height, data: canvas.data.slice(), close() {} };
    } };
  const originals = Object.keys(instrumentation).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => {
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const create = document.createElement;
  document.createElement = ((tag: 'canvas') => {
    const canvas = create(tag) as unknown as Canvas;
    const measure = canvas.ctx.measureText.bind(canvas.ctx);
    const rect = canvas.ctx.rect.bind(canvas.ctx);
    canvas.ctx.rect = (x: number, y: number, width: number, height: number) => rect(x + canvas.ctx.tx, y + canvas.ctx.ty, width, height);
    canvas.ctx.measureText = (text: string) => ({ ...measure(text), actualBoundingBoxAscent: 2, actualBoundingBoxDescent: 1 });
    canvas.ctx.fillText = (_text: string, x: number, y: number) => canvas.ctx.paint(x, y - 1, 1, 1, () => [90, 70, 30, 255]);
    return canvas;
  }) as typeof document.createElement;
  return { jobs, allocations, instrumentation, photoBytesAtEncode };
}

test('Canvas print PNG and JPEG decode the original and encode its print placement', async () => {
  const original = { src: 'blob:original', width: 160, height: 120 };
  const h = harness(original);
  const edit = { ...editor.initialEdit, frameOutput: print };
  const photo = { id: 'print-canvas', name: 'print.png', engine: 'canvas' as const, src: 'blob:reduced', width: 64, height: 48, original, edit };
  const signal = new AbortController().signal;
  const layout = editor.frameGeometry(original.width, original.height, edit, Infinity);
  assert.deepEqual([layout.x, layout.y, layout.imageWidth, layout.imageHeight], [7, 5, 115, 86]);
  for (const format of ['frame-png', 'frame-jpeg'] as const) {
    const result = await h.renderExport(photo, { format, quality: 95 }, signal);
    assert.deepEqual([result.width, result.height], [128, 96]);
    assert.equal(h.loaded.at(-1), original.src);
    const { width, pixels } = h.encodings.at(-1)!;
    const pixel = (x: number, y: number) => pixels[4 * (y * width + x)];
    assert.equal(pixel(layout.x - 1, layout.y), 244);
    assert.equal(pixel(layout.x, layout.y), 48);
    assert.equal(pixel(layout.x + layout.imageWidth - 1, layout.y + layout.imageHeight - 1), 48);
    assert.equal(pixel(layout.x + layout.imageWidth, layout.y + layout.imageHeight - 1), 244);
  }
});

test('matte preserves nested basic and designed card pixels in preview, Canvas export and both 8-bit Worker paths', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  const signal = new AbortController().signal;
  const pixelsAt = (data: Uint8ClampedArray, x: number, y: number) => [...data.subarray(4 * (y * 128 + x), 4 * (y * 128 + x) + 4)];
  const check = (data: Uint8ClampedArray, background: number[]) => {
    assert.deepEqual(pixelsAt(data, 64, 0), [0, 0, 0, 255]); // matte
    assert.deepEqual(pixelsAt(data, 0, 16), [0, 0, 0, 255]); // rounded card corner
    assert.deepEqual(pixelsAt(data, 7, 21), background); // original print padding
    assert.deepEqual(pixelsAt(data, 64, 64), [48, 48, 48, 255]); // photo
  };
  const photos = (['white', 'instax-mini'] as const).map(frame => ({
    id: frame, src: 'fixture', engine: 'lightcraft', width: 64, height: 96,
    edit: { ...editor.initialEdit, frame, native: {}, frameDesign: { fit: 'cover' as const, roundedCorners: true as const,
      background: 'white' as const, logo: 'none' as const, fields: [] },
    frameOutput: { mode: 'matte' as const, width: 1, height: 1, inner: print } },
  }));
  const backgrounds = [[244, 240, 230, 255], [255, 255, 255, 255]];
  const settings = { format: 'frame-png', quality: 95, maxEdge: 128 } as const;
  for (const [index, photo] of photos.entries()) {
    const preview = await new h.Native().render(photo, false, false, 128);
    assert.deepEqual([preview.canvas.width, preview.canvas.height], [128, 128]);
    check(preview.canvas.data, backgrounds[index]);
    const encoded = await h.renderExport({ ...photo, engine: 'canvas' }, settings, signal);
    assert.deepEqual([encoded.width, encoded.height], [128, 128]);
    check(h.encodings.at(-1).pixels, backgrounds[index]);
  }
  Object.assign(globalThis, instrumentation);
  for (const [index, photo] of photos.entries()) {
    for (const [source, format] of [
      [photo, 'frame-png'],
      [{ ...photo, original: { src: 'fixture', width: 6000, height: 4000 } }, 'frame-jpeg'],
    ] as const) {
      const encoded = await h.renderExport(source, { ...settings, format }, signal);
      assert.deepEqual([encoded.width, encoded.height], [128, 128]);
      check(h.encodings.at(-1).pixels, backgrounds[index]);
      assert.deepEqual(jobs.at(-1).card, { rect: { x: 0, y: 16, width: 128, height: 96 }, radius: 1.92 });
    }
  }
  assert.deepEqual(jobs.map(job => !!job.legacyPng), [true, false, true, false]);
});

test('basic previews without text and thumbnails apply rounded corners even with no output ratio', async () => {
  const h = harness();
  const edit = { ...editor.initialEdit, native: {}, frameDesign: { roundedCorners: true as const } };
  const photo = { id: 'rounded', src: 'fixture', engine: 'lightcraft', width: 100, height: 120, edit };
  const result = await new h.Native().render(photo, false, false, 160, 160, false, 256);
  const image = new Canvas();
  image.width = 100;
  image.height = 120;
  image.data.fill(255);
  Object.assign(image, { naturalWidth: 100, naturalHeight: 120 });
  const thumbnail = await renderFrameCard(image as unknown as HTMLImageElement, photo, edit);
  for (const canvas of [result.canvas, thumbnail.canvas as unknown as Canvas]) {
    assert.deepEqual([canvas.width, canvas.height], [112, 132]);
    assert.deepEqual([...canvas.data.slice(0, 4)], [0, 0, 0, 255]);
    assert.deepEqual([...canvas.data.slice(16, 20)], [244, 240, 230, 255]);
  }
});

test('legacy basic frames agree on all palette colors across thumbnails, previews and 8-bit exports', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const png = { format: 'frame-png', quality: 95, maxEdge: 128 } as const;
  const signal = new AbortController().signal;
  const image = new Canvas();
  image.width = 64; image.height = 96;
  image.data.fill(255);
  Object.assign(image, { naturalWidth: 64, naturalHeight: 96 });
  for (const frame of ['white', 'instant'] as const) for (const [basicBackground, expected] of [
    [undefined, [244, 240, 230, 255]],
    ['ivory', [244, 240, 230, 255]],
    ['white', [255, 255, 255, 255]],
    ['black', [21, 21, 21, 255]],
  ] as const) {
    const edit = { ...editor.initialEdit, frame, native: {},
      frameDesign: { background: 'black' as const, ...(basicBackground && { basicBackground }) } };
    const photo = { id: frame, src: 'fixture', engine: 'lightcraft', width: 64, height: 96, edit };
    const thumbnail = await renderFrameCard(image as unknown as HTMLImageElement, photo, edit);
    const preview = await new h.Native().render(photo, false, false, 128);
    const check = (pixels: Uint8ClampedArray) => assert.deepEqual([...pixels.slice(0, 4)], expected, frame + ' ' + basicBackground);
    check((thumbnail.canvas as unknown as Canvas).data);
    check(preview.canvas.data);
    await h.renderExport({ ...photo, engine: 'canvas' }, png, signal);
    check(h.encodings.at(-1)!.pixels);
    await h.renderExport(photo, png, signal);
    assert.ok(jobs.at(-1).legacyPng);
    check(h.encodings.at(-1)!.pixels);
    const large = { ...photo, original: { src: 'fixture', width: 6000, height: 4000 } };
    for (const format of ['frame-png', 'frame-jpeg'] as const) {
      await h.renderExport(large, { ...png, format }, signal);
      assert.equal(jobs.at(-1).legacyPng, undefined);
      check(h.encodings.at(-1)!.pixels);
    }
  }
});

test('Canvas, native preview and 8-bit workers use separate matte, border and interior colors', async t => {
  const h = harness(), { instrumentation } = installFrame8Fixture(t, h);
  const width = 64, height = 96, signal = new AbortController().signal;
  const nativeEdit = { ...editor.initialEdit, frame: 'white' as const, frameWidth: 0, native: {} };
  const png = { format: 'frame-png', quality: 95, maxEdge: 128 } as const;
  for (const output of [{ mode: 'matte', width: 1, height: 1 }, { mode: 'ratio', width: 1, height: 1 }, print] as const) {
    const edit = { ...nativeEdit, frameOutput: { ...output, color: '#134280', borderColor: '#bf6030' } };
    const photo = { id: 'matte', src: 'fixture', engine: 'lightcraft', width, height, edit };
    const large = { ...photo, original: { src: photo.src, width: 6000, height: 4000 } };
    const preview = await new h.Native().render(photo, false, false, 128, 128, false, undefined, false);
    const geometry = editor.frameGeometry(width, height, edit, 128);
    const { rect } = geometry.card!;
    const check = (pixels: Uint8ClampedArray) => {
      const at = (x: number, y: number) => Array.from(pixels.slice(4 * (y * geometry.width + x), 4 * (y * geometry.width + x) + 4));
      assert.deepEqual(at(0, 1), [19, 66, 128, 255]);
      assert.deepEqual(at(rect.x, 1), [191, 96, 48, 255]);
      assert.deepEqual(at(rect.x + 1, 1), [48, 48, 48, 255]);
      assert.deepEqual(at(rect.x + rect.width - 1, 1), [191, 96, 48, 255]);
    };
    check((preview.canvas as unknown as Canvas).data);
    const first = h.encodings.length;
    await h.renderExport({ ...photo, engine: 'canvas' }, png, signal);
    Object.assign(globalThis, instrumentation);
    await h.renderExport(photo, png, signal);
    await h.renderExport(large, png, signal);
    await h.renderExport(large, { ...png, format: 'frame-jpeg' }, signal);
    for (const encoding of h.encodings.slice(first)) {
      assert.deepEqual([encoding.width, encoding.height], [geometry.width, geometry.height]);
      check(encoding.pixels);
    }
  }
});

test('basic and designed output wait for an explicit decoration font and weight before painting', async t => {
  const h = harness(), { instrumentation } = installFrame8Fixture(t, h);
  const loaded: string[] = [];
  t.mock.method(document.fonts, 'load', async (font: string, text: string) => {
    if (font.includes('"Frame Test Font"')) {
      assert.match(font, /^700 /);
      assert.equal(text, 'CAPTION');
      loaded.push(font);
    }
    return [];
  });
  const width = 120, height = 84, signal = new AbortController().signal;
  const source = { width, height, samples: new Uint16Array(width * height * 3), colorSpace: 'srgb' as const };
  for (const frame of ['white', 'gallery'] as const) {
    const edit = { ...editor.initialEdit, frame, caption: 'CAPTION', native: {},
      frameDesign: { logo: 'none' as const, fields: [],
        decorationStyles: { caption: { font: 'windows:Frame Test Font' as const, weight: 700 as const } } } };
    const photo = { id: frame, src: 'fixture', engine: 'lightcraft', width, height, edit };
    const capture: previewCapture.FramePreviewCapture = { lines: [] };
    let count = loaded.length;
    await new h.Native().render(photo, false, false, 256, 256, false, undefined, false, capture);
    assert.ok(loaded.length > count, frame + ' preview');
    assert.deepEqual(capture.footerLayout?.elements.find(element => element.id === 'caption')?.textStyle,
      { font: 'windows:Frame Test Font', weight: 700 });
    Object.assign(globalThis, instrumentation);
    count = loaded.length;
    await h.renderExport(photo, { format: 'frame-png', quality: 95, maxEdge: 256 }, signal);
    assert.ok(loaded.length > count, frame + ' 8-bit worker');
    count = loaded.length;
    await renderFrame16(source, edit, undefined, { format: 'frame-png16' });
    assert.ok(loaded.length > count, frame + ' 16-bit');
  }
});

test('moved legacy and basic capture blocks reach thumbnails, native previews and both 8-bit decoration bands', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const calls: { text: string; y: number; height: number }[] = [];
  const create = document.createElement.bind(document);
  t.mock.method(document, 'createElement', (tag: 'canvas') => {
    const canvas = create(tag) as unknown as Canvas;
    const paint = canvas.ctx.fillText.bind(canvas.ctx);
    canvas.ctx.fillText = (text: string, x: number, y: number) => {
      calls.push({ text, y: y + canvas.ctx.ty, height: canvas.height });
      paint(text, x, y);
    };
    return canvas;
  });
  const width = 160, height = 120;
  const metadata = { status: 'present', camera: 'Camera', lens: 'Lens' } as const;
  const image = new Canvas();
  image.width = width; image.height = height;
  image.data.fill(255);
  Object.assign(image, { naturalWidth: width, naturalHeight: height });
  const png = { format: 'frame-png', maxEdge: 256, quality: 95 } as const;
  const signal = new AbortController().signal;
  async function check(render: () => Promise<unknown>, label: string, band = false) {
    calls.length = 0;
    await render();
    assert.deepEqual(calls.map(call => call.text), ['Title', 'Camera', 'Lens', 'Film'], label);
    if (band) assert.ok(calls.every(call => call.y >= 0 && call.y <= call.height), label);
  }
  for (const frame of ['white', 'instax-mini'] as const) {
    const edit = { ...editor.initialEdit, frame, caption: 'Title', filmName: 'Film', native: {},
      captureFields: ['camera', 'lens'], frameDesign: { captureBlock: true as const, logo: 'none' as const,
        fields: ['camera', 'lens', 'film'], footerHeights: { [frame]: 30 },
        captureBlockPositions: { [frame]: { x: .9, y: 1 } } } } as const;
    const item = { id: frame, src: 'fixture', engine: 'lightcraft', width, height, edit, metadata };
    await check(() => renderFrameCard(image as unknown as HTMLImageElement, item, { ...edit,
      captureFields: [...edit.captureFields], frameDesign: { ...edit.frameDesign, fields: [...edit.frameDesign.fields] } }, metadata), frame + ' thumbnail');
    const capture: previewCapture.FramePreviewCapture = { lines: [] };
    await check(() => new h.Native().render(item, false, false, 256, 256, false, undefined, false, capture), frame + ' preview');
    const { captureBlockBounds: box, captureBlockArea: area } = capture.footerLayout!;
    assert.ok(Math.abs(box!.y + box!.height - (area!.y + area!.height)) < 1e-8, frame);
    const previewBaselines = calls.map(call => call.y);
    const dimensions = await framePreflight.checkExportPhoto(item as any, png);
    const { captureBlock: _captureBlock, ...legacyDesign } = edit.frameDesign;
    assert.deepEqual(dimensions, await framePreflight.checkExportPhoto({
      ...item, edit: { ...edit, frameDesign: legacyDesign },
    } as any, png));
    await check(() => h.renderExport(item, png, signal), frame + ' legacy PNG', true);
    const legacyTop = jobs.at(-1).legacyPng.band.top;
    for (const [index, { y }] of calls.entries())
      assert.ok(Math.abs(y + legacyTop - previewBaselines[index]) < 1e-8, frame + ' legacy PNG baseline');
    const large = { ...item, original: { src: item.src, width: 6000, height: 4000 } };
    await check(() => h.renderExport(large, { ...png, format: 'frame-jpeg' }, signal), frame + ' large JPEG', true);
    assert.ok(jobs.at(-1).decoration);
    const largeTop = jobs.at(-1).decorationTop;
    for (const [index, { y }] of calls.entries())
      assert.ok(Math.abs(y + largeTop - previewBaselines[index]) < 1e-8, frame + ' large JPEG baseline');
  }
});

test('basic native, legacy cover and solver capture the visible photo bounds in finished canvas coordinates', async () => {
  const h = harness(), width = 96, height = 64;
  const frameOutput = { mode: 'matte', width: 1, height: 1, color: '#134280' } as const;
  for (const { frame, caption, frameDesign } of [
    { frame: 'white', caption: 'A', frameDesign: undefined },
    { frame: 'instax-mini', caption: 'A', frameDesign: { logo: 'none', fields: [], fit: 'cover', positionX: 1 } },
    { frame: 'gallery', caption: '', frameDesign: { logo: 'none', fields: [], layoutRevision: 1 } },
    { frame: 'magazine', caption: '', frameDesign: { logo: 'none', fields: [] } },
  ] as const) {
    const edit = { ...editor.initialEdit, frame, caption, frameDesign: frameDesign && { ...frameDesign, fields: [] }, frameOutput, native: {} };
    const photo = { id: frame, src: 'fixture', engine: 'lightcraft', width, height, edit };
    const capture: previewCapture.FramePreviewCapture = { lines: [] };
    const result = await new h.Native().render(photo, false, false, 128, 128, false, undefined, false, capture);
    const geometry = result.geometry;
    const plan = design.usesFramePlan(edit) ? await renderer.planDesignedFrame(width, height, edit, undefined, 128) : undefined;
    const draw = plan?.geometry.drawRect ?? { x: geometry.x, y: geometry.y, width: geometry.imageWidth, height: geometry.imageHeight };
    const clip = plan?.geometry.photoWindow ?? draw;
    const left = Math.max(0, draw.x, clip.x), top = Math.max(0, draw.y, clip.y);
    const right = Math.min(geometry.width, draw.x + draw.width, clip.x + clip.width);
    const bottom = Math.min(geometry.height, draw.y + draw.height, clip.y + clip.height);
    if (frame === 'instax-mini') assert.ok(right - left < draw.width);
    assert.deepEqual(capture.footerLayout?.photoBounds, { x: left / geometry.width, y: top / geometry.height,
      width: (right - left) / geometry.width, height: (bottom - top) / geometry.height }, frame);
  }
});

test('manual footer uses the same cropped-size plan in native preview and 8-bit and 16-bit export', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const width = 151, height = 113, maxEdge = 96, signal = new AbortController().signal;
  const rgb16 = { width, height, colorSpace: 'srgb' as const, samples: new Uint16Array(width * height * 3) };
  const nativeEdit = { ...editor.initialEdit, native: {} };
  const previewSizes: { frame: string; mode?: string; expected: number[]; actual: number[] }[] = [];
  for (const frame of ['white', 'instant', ...design.designedFrames.filter(frame => frame !== 'magazine' && !design.isSocialFrame(frame))] as const) {
    for (const frameOutput of [undefined, { mode: 'matte', width: 1, height: 1, inner: { mode: 'ratio', width: 4, height: 5 } }] as const) {
      const edit = { ...nativeEdit, frame, frameOutput, frameDesign: { logo: 'none' as const,
        fit: 'cover' as const, fields: [], instantFooterHeight: 3, footerHeights: { [frame]: 37.5 } } };
      const photo = { id: frame, src: 'fixture', engine: 'lightcraft', width, height, edit };
      const capture: previewCapture.FramePreviewCapture = { lines: [] };
      const preview = await new h.Native().render(photo, false, false, maxEdge, maxEdge, false, undefined, false, capture);
      const out8 = await h.renderExport(photo, { format: 'frame-png', maxEdge, quality: 95 }, signal);
      const out16 = await renderFrame16(rgb16, edit, undefined, { format: 'frame-png16', maxEdge });
      assert.deepEqual([out16.width, out16.height], [out8.width, out8.height], frame);
      const { width: w, height: ht, drawRect, photoWindow, card } = jobs.at(-1)!;
      assert.deepEqual(out16.layout, frame16Layout({ width: w, height: ht, drawRect, photoWindow, card }), frame);
      const large = { ...photo, original: { src: photo.src, width: 6000, height: 4000 } };
      const large8 = await h.renderExport(large, { format: 'frame-jpeg', maxEdge, quality: 95 }, signal);
      assert.deepEqual([large8.width, large8.height], [w, ht], frame);
      assert.deepEqual(jobs.at(-1)!.drawRect, drawRect, frame);
      assert.deepEqual(jobs.at(-1)!.photoWindow, photoWindow, frame);
      assert.equal(capture.footerHeightPercent, 37.5, frame);
      assert.equal(capture.minFooterHeightPercent, 0, frame);
      previewSizes.push({ frame, mode: frameOutput?.mode, expected: [w, ht], actual: [preview.canvas.width, preview.canvas.height] });
    }
  }
  assert.deepEqual(previewSizes.filter(({ expected, actual }) => actual.some((value, axis) => value !== expected[axis])), []);
});

test('a designed custom footer applies the matte to the finished preview and leaves decoration layers available for compositing', async () => {
  harness();
  const photo = new Canvas();
  photo.width = 160;
  photo.height = 96;
  const edit = { ...editor.initialEdit, frame: 'split-signature' as const, caption: 'CAP',
    frameDesign: { logo: 'none' as const, fields: [], footerLayout: {}, roundedCorners: true as const },
    frameOutput: { mode: 'matte' as const, width: 1, height: 1 } };
  const plan = await renderer.planDesignedFrame(photo.width, photo.height, edit, undefined, 160);
  const capture: previewCapture.FramePreviewCapture = { lines: [] };
  const rendered = await renderer.composeDesignedFrame(photo as unknown as HTMLCanvasElement, edit, undefined, 160, plan, undefined, false, capture);
  assert.deepEqual(capture.lines.map(line => line.text), ['CAP']);
  assert.deepEqual([...(rendered.canvas as unknown as Canvas).data.slice(0, 4)], [0, 0, 0, 255]);

  const decorations = await renderer.composeDesignedDecorations(photo.width, photo.height, edit, undefined, 160, plan);
  assert.deepEqual([...(decorations.canvas as unknown as Canvas).data.slice(0, 4)], [0, 0, 0, 0]);
  const top = Math.floor(plan.geometry.footer.y), width = plan.geometry.width, height = plan.geometry.height - top;
  const band = new ImageData(new Uint8ClampedArray(width * height * 4).fill(255), width, height);
  const painted = await renderer.paintDesignedFooter(photo.width, photo.height, edit, undefined, 160, plan, new AbortController().signal, top, band);
  assert.deepEqual([...(painted.canvas as unknown as Canvas).data.slice(-4)], [255, 255, 255, 255]);
});

test('legacy PNG Worker preserves source render edges, framed pixels and DOM text placement', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  const settings = { format: 'frame-png', quality: 95, maxEdge: 128 } as const;
  const signal = new AbortController().signal;
  const photos = ['white', 'instant', 'exif-bar', 'instax-mini'].map((frame, index) => ({ id: String(index), src: 'fixture',
    engine: 'lightcraft', width: 77, height: 120, edit: { ...editor.initialEdit, frame, caption: '한글', captionFont: 'serif',
      ...(index % 2 ? { frameOutput: print } : {}), native: {}, frameDesign: { logo: 'none', fields: [], fit: 'cover' } } }));
  const expected = [];
  for (const photo of photos) expected.push(await h.renderExport(photo, settings, signal));
  Object.assign(globalThis, instrumentation);
  for (const photo of photos) await h.renderExport(photo, settings, signal);

  assert.deepEqual(h.requested.slice(photos.length), h.requested.slice(0, photos.length));
  assert.deepEqual(h.encodings.slice(photos.length), h.encodings.slice(0, photos.length));
  assert.ok(h.encodings.every(({ pixels }: { pixels: Uint8ClampedArray }) => pixels.some((value, i) => i % 4 === 0 && value === 90)));
  assert.deepEqual(jobs.map(job => [job.width, job.height]), expected.map(({ width, height }) => [width, height]));
  assert.ok(jobs.every(job => job.legacyPng.band.height < job.height));

  const abort = new AbortController();
  globalThis.createImageBitmap = (async (canvas: Canvas) => {
    abort.abort();
    return instrumentation.createImageBitmap(canvas);
  }) as unknown as typeof createImageBitmap;
  await assert.rejects(h.renderExport(photos[0], settings, abort.signal), { name: 'AbortError' });
  assert.equal(instrumentation.Worker.stopped, photos.length + 1);
  assert.equal(h.encodings.length, photos.length * 2);
});

test('large frames use the same transparent footer pixels and stop the producer before allocating the compositor', async t => {
  const h = harness(), { jobs, allocations, instrumentation, photoBytesAtEncode } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const source = { id: 'large', src: 'fixture', engine: 'lightcraft', width: 120, height: 77,
    original: { src: 'fixture', width: 6000, height: 4000 }, edit: { ...editor.initialEdit, caption: '한글', native: {},
      frameDesign: { logo: 'none' as const, fields: [] } } };
  const signal = new AbortController().signal;
  const output = { format: 'frame-png', quality: 95 } as const;
  const designEdit = { ...source.edit, frame: 'exif-bar' as const };
  const maxEdge = 117;
  const plan = await renderer.planDesignedFrame(source.width, source.height, designEdit, undefined, maxEdge);
  const full = await renderer.composeDesignedDecorations(source.width, source.height, designEdit, undefined, maxEdge, plan);
  await h.renderExport({ ...source, edit: designEdit }, { ...output, maxEdge }, signal);
  const { decoration, decorationTop, width, height, drawRect } = jobs[0];
  assert.ok(decoration.height < height && drawRect.height % 1);
  assert.equal(decoration.width, width);
  const pixels = (full.canvas as unknown as Canvas).data;
  assert.deepEqual(decoration.data, pixels.subarray(decorationTop * width * 4, (decorationTop + decoration.height) * width * 4));
  assert.ok(pixels.some(value => value === 90));
  assert.ok(pixels.subarray(0, decorationTop * width * 4).every(value => value === 0));
  assert.ok(pixels.subarray((decorationTop + decoration.height) * width * 4).every(value => value === 0));
  assert.deepEqual(h.activity.slice(0, 4), ['photo sent', 'producer stopped', 'decoration prepared', 'composer started']);
  assert.deepEqual(allocations.splice(0), [[117, 75], [width, height]]);

  const geometry = editor.frameGeometry(source.width, source.height, source.edit, Infinity);
  // The producer is a tiny raster fixture, but preflight sees the 24MP source metadata.
  const jpeg = await h.renderExport(source, { ...output, format: 'frame-jpeg', maxEdge: 256 }, signal);
  assert.equal(jpeg.blob.type, 'image/jpeg');
  assert.deepEqual(allocations.splice(0), [[geometry.width, geometry.height]]);
  assert.ok(jobs[1].decoration.height < geometry.height);
  assert.deepEqual(h.encodings[1].pixels.slice(4 * (geometry.y * geometry.width + geometry.x),
    4 * (geometry.y * geometry.width + geometry.x + 1)), new Uint8ClampedArray([48, 48, 48, 255]));

  await h.renderExport({ ...source, transparent: true }, { ...output, maxEdge: 256 }, signal);
  assert.deepEqual(allocations, [[source.width, source.height], [geometry.width, geometry.height]]);
  assert.deepEqual(photoBytesAtEncode, [0, 0, 0]);
});

test('the 8-bit worker receives the original 64MP photo and a larger frame plan, or rejects a smaller producer result', async t => {
  const h = harness(), requested: number[] = [], jobs: any[] = [];
  const source = { id: 'limit', src: 'fixture', name: 'limit.jpg', engine: 'lightcraft', width: 10000, height: 6400,
    edit: { ...editor.initialEdit, native: {} } };
  const output = { width: source.width, height: source.height };
  t.mock.method(h.Native.prototype, 'output', async (_photo: unknown, _settings: unknown, _kind: unknown, edge: number) => {
    requested.push(edge);
    return output;
  });
  class Worker {
    onmessage?: (event: { data: unknown }) => void;
    postMessage(job: any) {
      jobs.push(job);
      job.port.close();
      this.onmessage?.({ data: { width: job.width, height: job.height, blob: new Blob(['codec fixture']) } });
    }
    terminate() {}
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: Worker, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, 'Worker', previous) : Reflect.deleteProperty(globalThis, 'Worker'));
  const signal = new AbortController().signal;
  for (const format of ['frame-png', 'frame-jpeg'] as const) {
    const info = await h.renderExport(source, { format, quality: 95 }, signal);
    assert.deepEqual([info.width, info.height], [10768, 7168]);
    assert.deepEqual(jobs.at(-1).drawRect, { x: 384, y: 384, width: 10000, height: 6400 });
  }
  output.height--;
  await assert.rejects(h.renderExport(source, { format: 'frame-png', quality: 95 }, signal), /10000×6400px.*10000×6399px/);
  assert.deepEqual(requested, [10000, 10000, 10000]);
  assert.equal(jobs.length, 2);
});

test('vertical-band decorations use a narrow layer instead of the complete frame raster', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const source = { id: 'vertical', src: 'fixture', name: 'vertical.jpg', engine: 'lightcraft', width: 120, height: 77,
    original: { src: 'fixture', width: 10000, height: 6400 },
    edit: { ...editor.initialEdit, native: {}, frame: 'vertical-band', caption: '빛' } };
  await h.renderExport(source, { format: 'frame-png', quality: 95 }, new AbortController().signal);
  const { decoration, drawRect, width, height } = jobs[0];
  assert.ok(decoration.width <= drawRect.x + 1 && decoration.width < width / 2);
  assert.equal(decoration.height, height);
  assert.deepEqual(h.encodings[0].pixels.slice(4 * drawRect.x, 4 * (drawRect.x + 1)), new Uint8ClampedArray([48, 48, 48, 255]));
});

test('the maximum frame edge never becomes the photo request edge for a small legacy PNG', async t => {
  const h = harness(), { instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const source = { id: 'legacy', src: 'fixture', name: 'legacy.jpg', engine: 'lightcraft', width: 120, height: 80,
    edit: { ...editor.initialEdit, native: {} } };
  const options = { format: 'frame-png', quality: 95 } as const;
  const signal = new AbortController().signal;
  const original = await h.renderExport(source, options, signal);
  const explicit = await h.renderExport(source, { ...options, maxEdge: 16384 }, signal);
  assert.deepEqual([explicit.width, explicit.height], [original.width, original.height]);
  assert.deepEqual(h.requested, [120, 120]);
});

test('the moved capture block handed to both JPEG encoders matches the native preview handles', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const create = document.createElement.bind(document);
  const marks = new Map([['Camera', 97], ['Lens', 98], ['Film', 99], ['Title', 100], ['Author', 101], ['RICOH', 102]]);
  t.mock.method(document, 'createElement', (tag: 'canvas') => {
    const canvas = rasterizeSolverText(create(tag) as unknown as Canvas, [90, 70, 30, 255]);
    const measure = canvas.ctx.measureText.bind(canvas.ctx);
    canvas.ctx.measureText = text => {
      const size = Number(/([\d.]+)px/.exec(canvas.ctx.font)![1]);
      return { ...measure(text), actualBoundingBoxAscent: size * .8, actualBoundingBoxDescent: size * .2 };
    };
    const mark = (code: number, x: number, y: number) => {
      // Quantize in raster space so removing an integer band origin cannot flip a floating-point tie.
      const px = Math.ceil(x + canvas.ctx.tx - 1e-8), py = Math.ceil(y + canvas.ctx.ty - 1e-8);
      const clip = canvas.ctx.crop;
      if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height
        || (clip && (px < clip.x || py < clip.y || px >= clip.x + clip.width || py >= clip.y + clip.height))) return;
      canvas.data.set([code, 70, 30, 255], (py * canvas.width + px) * 4);
    };
    const drawImage = canvas.ctx.drawImage.bind(canvas.ctx);
    canvas.ctx.drawImage = (image, ...args) => {
      if (image.logo) {
        const [x, y, width, height] = args;
        mark(marks.get('RICOH')!, x + width / 2, y + height / 2);
      } else drawImage(image, ...args);
    };
    canvas.ctx.fillText = (text, x, y) => mark(marks.get(text) ?? 90, x, y - 1);
    return canvas;
  });
  const width = 1200, height = 1000, maxEdge = 1200;
  const edit = { ...editor.initialEdit, frame: 'split-signature' as const, caption: 'Title', filmName: 'Film', native: {},
    frameDesign: { layoutRevision: 1 as const, captureBlock: true as const, logo: 'ricoh' as const, author: 'Author',
      fields: ['camera', 'lens', 'film'] as const, textColor: '#123456',
      captureBlockPositions: { 'split-signature': { x: .85, y: .95 } } } };
  const source = { id: 'capture-jpeg', src: 'fixture', engine: 'lightcraft' as const, width, height,
    edit: { ...edit, frameDesign: { ...edit.frameDesign, fields: [...edit.frameDesign.fields] } },
    metadata: { status: 'present' as const, camera: 'Camera', lens: 'Lens' } };
  const capture: previewCapture.FramePreviewCapture = { lines: [] };
  const preview = await new h.Native().render(source, false, false, maxEdge, maxEdge, false, undefined, false, capture);
  const plan = await renderer.planDesignedFrame(width, height, source.edit, source.metadata, maxEdge);
  const divider = plan.solver!.captureDivider!;
  const { captureBlockPositions: _positions, ...defaultDesign } = source.edit.frameDesign;
  const defaultPlan = await renderer.planDesignedFrame(width, height,
    { ...source.edit, frameDesign: defaultDesign }, source.metadata, maxEdge);
  assert.notDeepEqual(divider, defaultPlan.solver!.captureDivider);
  const options = { format: 'frame-jpeg' as const, maxEdge, quality: 100 };
  const signal = new AbortController().signal;
  const small = await h.renderExport(source, options, signal);
  const large = await h.renderExport({ ...source, original: { src: source.src, width: 6000, height: 5000 } }, options, signal);
  assert.equal(jobs.length, 1);
  assert.ok(jobs[0].decorationTop > 0);
  assert.equal(small.blob.type, 'image/jpeg');
  assert.equal(large.blob.type, 'image/jpeg');
  const outputWidth = preview.canvas.width, outputHeight = preview.canvas.height;
  const locate = (encoding: typeof h.encodings[number]) => {
    assert.deepEqual([encoding.width, encoding.height], [outputWidth, outputHeight]);
    const indices = new Map<number, number>();
    for (let i = 0; i < encoding.pixels.length; i += 4)
      if (encoding.pixels[i + 1] === 70 && encoding.pixels[i + 2] === 30) indices.set(encoding.pixels[i], i / 4);
    const dividerOffset = (Math.ceil(divider.y) * outputWidth + Math.ceil(divider.x)) * 4;
    assert.deepEqual([...encoding.pixels.slice(dividerOffset, dividerOffset + 4)], [0x12, 0x34, 0x56, 255]);
    return indices;
  };
  const smallPositions = locate(h.encodings[0]);
  const largePositions = locate(h.encodings[1]);
  const { decoration, decorationTop } = jobs[0];
  for (const [code, pixel] of smallPositions) {
    const index = (pixel - decorationTop * outputWidth) * 4;
    assert.deepEqual([...decoration.data.slice(index, index + 4)], [code, 70, 30, 255], 'band input pixel ' + code);
  }
  for (const text of ['Camera', 'Lens', 'Film', 'RICOH'])
    assert.equal(largePositions.get(marks.get(text)!), smallPositions.get(marks.get(text)!), text);
  for (const element of capture.footerLayout!.elements) {
    const code = marks.get(element.text);
    if (code === undefined) continue;
    const pixel = smallPositions.get(code)!;
    const x = pixel % outputWidth, y = Math.floor(pixel / outputWidth);
    assert.ok(x >= Math.floor(element.box.x * outputWidth) && x <= Math.ceil((element.box.x + element.box.width) * outputWidth), element.id);
    assert.ok(y >= Math.floor(element.box.y * outputHeight) && y <= Math.ceil((element.box.y + element.box.height) * outputHeight), element.id);
  }
  assert.equal(smallPositions.size, marks.size);
});

for (const outerMatte of [true, false]) test(`magazine text in Canvas and the 8-bit workers, outer matte: ${outerMatte}`, async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  const create = document.createElement.bind(document);
  const ink = [90, 70, 30, 255];
  t.mock.method(document, 'createElement', (tag: 'canvas') => rasterizeSolverText(create(tag) as unknown as Canvas, ink));
  const source = { id: 'cover', src: 'fixture', engine: 'lightcraft', width: 120, height: 76,
    edit: { ...editor.initialEdit, frame: 'magazine' as const, caption: 'COVER', native: {},
      frameOutput: { mode: outerMatte ? 'matte' as const : 'ratio' as const, width: 1, height: 1, color: '#000000' },
      frameDesign: { logo: 'none' as const, fields: [], author: 'BYLINE', roundedCorners: true,
        regionPositions: { magazine: { caption: { x: .5, y: .5 }, author: { x: .1, y: .05 } } } } } };
  const signal = new AbortController().signal;
  const png = { format: 'frame-png', quality: 95, maxEdge: 120 } as const;
  const { width, height } = await h.renderExport(source, png, signal);
  assert.deepEqual([width, height], [120, 120]);
  const textPixels = (pixels: Uint8ClampedArray) => {
    const indices: number[] = [];
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === ink[0]) indices.push(i / 4);
    return indices;
  };
  const expected = textPixels(h.encodings[0].pixels);
  assert.equal(expected.length, 2);
  const [authorRow, titleRow] = expected.map(offset => Math.floor(offset / width));
  assert.equal(authorRow >= 22, outerMatte);
  assert(titleRow >= 22 && titleRow < 98);

  Object.assign(globalThis, instrumentation);
  await h.renderExport(source, png, signal);
  const large = { ...source, original: { src: source.src, width: 6000, height: 4000 } };
  await h.renderExport(large, png, signal);
  await h.renderExport(large, { ...png, format: 'frame-jpeg' }, signal);
  for (const encoding of h.encodings.slice(1)) {
    assert.deepEqual([encoding.width, encoding.height], [width, height]);
    assert.deepEqual(textPixels(encoding.pixels), expected);
  }
  for (const band of [jobs[0].legacyPng.band, ...jobs.slice(1).map(job => ({
    top: job.decorationTop, height: job.decoration.height,
  }))]) {
    assert(band.top <= authorRow && band.top + band.height > titleRow);
  }
});

test('legacy and large 8-bit worker bands include independently positioned basic text at both footer edges', async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  const signal = new AbortController().signal;
  const settings = { format: 'frame-png', quality: 95, maxEdge: 240 } as const;
  const photo = { id: 'basic', src: 'fixture', engine: 'lightcraft', width: 192, height: 112, edit: {
    ...editor.initialEdit, frame: 'instant' as const, native: {}, caption: 'TOKYO', filmName: 'Kodak Vision3 500T',
    frameDesign: { basicCapture: true as const, fields: ['camera', 'film', 'lens'] as ('camera' | 'film' | 'lens')[],
      author: 'y_stone02', metadataOverrides: { camera: 'Nikon F5', lens: '50mm' }, footerHeights: { instant: 72 },
      decorationPositions: { author: { x: .2, y: 0 }, camera: { x: .7, y: .6 }, film: { x: .5, y: 1 } } },
  } };
  const { width, height } = await h.renderExport(photo, settings, signal);
  const full = h.encodings.at(-1).pixels;
  const textPixels = (pixels: Uint8ClampedArray) => {
    const offsets: number[] = [];
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === 90) offsets.push(i / 4);
    return offsets;
  };
  const expected = textPixels(full), textRows = expected.map(offset => Math.floor(offset / width));
  const geometry = editor.frameGeometry(photo.width, photo.height, photo.edit, settings.maxEdge);
  assert.equal(textRows[0], geometry.y + geometry.imageHeight + 1);
  assert.equal(textRows.at(-1), height - 2);
  Object.assign(globalThis, instrumentation);
  await h.renderExport(photo, settings, signal);
  await h.renderExport({ ...photo, original: { src: 'fixture', width: 6000, height: 4000 } }, { ...settings, format: 'frame-jpeg' }, signal);
  assert.equal(h.encodings[1].pixels.length, full.length);
  assert.ok(full.every((value: number, index: number) => value === h.encodings[1].pixels[index]));
  assert.deepEqual(textPixels(h.encodings[2].pixels), expected);
  for (const band of [jobs[0].legacyPng.band, { top: jobs[1].decorationTop, height: jobs[1].decoration.height }]) {
    assert.ok(band.top <= textRows[0] && band.top + band.height > textRows.at(-1)! && band.height < height);
  }
});

for (const frame of ['white', ...design.socialFrames] as const) test(`both 8-bit worker paths take palette and sheet settings from ${frame}`, async t => {
  const h = harness(), { jobs, instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const palettePosition = { x: .25, y: .125 };
  const edit = { ...editor.initialEdit, frame, native: {}, caption: 'TOKYO',
    frameDesign: { logo: 'none' as const, fields: [], palette: 'chips' as const, palettePositions: { [frame]: palettePosition } } };
  const source = { id: 'one', src: 'fixture', engine: 'lightcraft', width: 240, height: 360, edit };
  const signal = new AbortController().signal;
  const settings = { format: 'frame-png', quality: 95, maxEdge: 240 } as const;
  await h.renderExport(source, settings, signal);
  await h.renderExport({ ...source, original: { src: source.src, width: 4000, height: 6000 } }, settings, signal);
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    assert.equal(job.effects.palette, 'chips');
    assert.deepEqual(job.effects.palettePosition, palettePosition);
    assert.equal(!!job.effects.background, frame === 'blurred-print');
    assert.equal(Object.hasOwn(job.effects, 'swatches'), false);
  }
  if (frame === 'vertical-band') {
    assert.equal(jobs[0].legacyPng.band.top, 0);
    assert.equal(jobs[0].legacyPng.band.height, jobs[0].height);
    assert.equal(jobs[1].decorationTop, 0);
    assert.equal(jobs[1].decoration.height, jobs[1].height);
  }
  if (frame === 'blurred-print') assert.ok(jobs[1].decorationTop > 0);
});

for (const frame of ['white', 'vertical-band', 'none'] as const) test(`both 8-bit workers confine palette pixels to frame decorations: ${frame}`, async t => {
  const size = { width: 192, height: 144 };
  const producePixels = (width: number, height: number) => {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      pixels.set([24 + x, 35 + y, 170 - Math.floor(x / 2), 255], (y * width + x) * 4);
    }
    return pixels;
  };
  const samples = producePixels(size.width, size.height);
  const expected = new Set(photoPalette({ ...size, samples }).map(rgb => [...rgb, 255].join(',')));
  assert.equal(expected.size, 5);
  const h = harness(size, producePixels), { jobs, instrumentation } = installFrame8Fixture(t, h);
  Object.assign(globalThis, instrumentation);
  const edit: editor.Edit = { ...editor.initialEdit, frame, native: {}, captureFields: ['camera'],
    frameDesign: { logo: 'none', fields: ['camera'] } };
  const metadata = { status: 'present', camera: 'Camera' } as const;
  const signal = new AbortController().signal;
  const settings = { format: 'frame-png', quality: 95, maxEdge: 512 } as const;

  for (const original of [undefined, { src: 'fixture', width: 4000, height: 6000 }]) {
    const source = { id: 'palette', name: 'palette.png', src: 'fixture', engine: 'lightcraft' as const, ...size, original, metadata, edit };
    const render = async (next: editor.Edit) => {
      await h.renderExport({ ...source, edit: next }, settings, signal);
      return { output: h.encodings.at(-1)!, job: jobs.at(-1)! };
    };
    const { output: baseline, job: plainJob } = await render(edit);
    assert.equal(Boolean(plainJob.legacyPng), original === undefined);

    for (const palette of ['chips', 'strip'] as const) {
      const withPalette = { ...edit, frameDesign: { ...edit.frameDesign, palette } };
      if (frame === 'none') {
        const { output, job } = await render(withPalette);
        assert.equal(job.effects, undefined);
        assert.deepEqual(output, baseline);
        continue;
      }
      const renderAt = async (x: number, y: number) => {
        const position = { x, y };
        const placed = { ...withPalette, frameDesign: withFooterPositions(withPalette, { palette: position }) };
        const { output, job } = await render(placed);
        const label = `${original ? 'large' : 'legacy'} ${palette}`;
        const { photoWindow } = job;
        assert.deepEqual(photoWindow, plainJob.photoWindow, label);
        for (let row = photoWindow.y; row < photoWindow.y + photoWindow.height; row++) {
          const start = (row * output.width + photoWindow.x) * 4;
          const plainStart = (row * baseline.width + photoWindow.x) * 4;
          assert.deepEqual(output.pixels.subarray(start, start + photoWindow.width * 4),
            baseline.pixels.subarray(plainStart, plainStart + photoWindow.width * 4), `${label} photo row ${row}`);
        }
        assert.deepEqual(job.effects?.palettePosition, position);
        const moveArea = job.effects?.paletteArea;
        assert.ok(moveArea && [moveArea.x, moveArea.y, moveArea.width, moveArea.height].every(Number.isInteger));
        const area = frame === 'vertical-band'
          ? { x: 0, y: 0, width: photoWindow.x, height: output.height }
          : editor.basicFooter(editor.frameGeometry(size.width, size.height, placed, settings.maxEdge, metadata));
        const colors = new Set<string>();
        let left = Infinity, top = Infinity;
        for (let row = 0; row < output.height; row++) for (let col = 0; col < output.width; col++) {
          if (col >= photoWindow.x && col < photoWindow.x + photoWindow.width
            && row >= photoWindow.y && row < photoWindow.y + photoWindow.height) continue;
          const offset = (row * output.width + col) * 4, color = output.pixels.subarray(offset, offset + 4).join(',');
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
      assert.ok(moved.left > start.left && moved.top > start.top, `${palette} follows the edited position`);
    }
  }
});

test('real Canvas/native composition sends identical requested dimensions to PNG/JPEG codec fixtures', async () => {
  for (const engine of ['canvas', 'lightcraft']) for (const frame of ['none', 'white', 'instant', ...design.designedFrames]) {
    const h = harness();
    const p = { id: 'one', src: 'fixture', width: 64, height: 96, engine,
      edit: { ...editor.initialEdit, frame, frameOutput: print, native: {}, frameDesign: { logo: 'none', fields: [], fit: 'cover' } } };
    const original = structuredClone(p);
    for (const format of ['frame-png', 'frame-jpeg']) {
      const output = await h.renderExport(p, { format, quality: 95 }, new AbortController().signal);
      assert.deepEqual([output.width, output.height], [128, 96]);
    }
    assert.equal(h.encodings.length, 2);
    assert.deepEqual(h.encodings[0].pixels, h.encodings[1].pixels);
    assert.ok(h.requested.every(edge => edge <= 96));
    assert.deepEqual(p, original);
  }
});

test('native print preview plans from original geometry once and retains caption scale', async () => {
  const h = harness(), instance = new h.Native();
  const p = { id: 'one', width: 64, height: 96, engine: 'lightcraft', src: 'fixture',
    edit: { ...editor.initialEdit, caption: '한글', frameOutput: print, native: {} } };
  const expected = editor.frameGeometry(64, 96, p.edit, 64);
  const result = await instance.render(p, false, false, 64, 64);
  assert.deepEqual(result.geometry, expected);
  assert.deepEqual([result.canvas.width, result.canvas.height], [64, 48]);
  assert.equal(h.requested[0], Math.max(expected.imageWidth, expected.imageHeight));
  const text = result.canvas.ctx.ops.filter((op: any) => op.kind === 'fillText');
  assert.ok(text.some((op: any) => op.args[0] === '한글'));
  instance.stop();
});

for (const id of [filmLook.gold200, filmLook.portra400, filmLook.ektar100]) test(`${id} sends styled photo-only pixels to JPEG and leaves the Canvas frame unchanged`, async () => {
  const h = harness(), signal = new AbortController().signal;
  const look = { id, strength: 100 };
  const photo = { id: 'one', src: 'fixture', width: 64, height: 96, engine: 'lightcraft',
    edit: { ...editor.initialEdit, caption: '유지', native: {}, filmLook: look } };
  const jpeg = await h.renderExport(photo, { format: 'jpeg', quality: 95 }, signal);
  assert.deepEqual([jpeg.width, jpeg.height], [64, 96]);
  const expected = new Uint8ClampedArray([48, 48, 48, 255]);
  await filmLook.applyFilmLook(expected, 4, look);
  assert.notDeepEqual([...expected], [48, 48, 48, 255]);
  assert.deepEqual(h.encodings[0].pixels.slice(0, 4), expected);
  const canvas = { ...photo, engine: 'canvas' };
  await h.renderExport(canvas, { format: 'frame-png', quality: 95 }, signal);
  await h.renderExport({ ...canvas, edit: { ...canvas.edit, filmLook: undefined } }, { format: 'frame-png', quality: 95 }, signal);
  const [styled, plain] = h.encodings.slice(1);
  assert.deepEqual(styled.pixels.slice(0, 4), plain.pixels.slice(0, 4));
  const inside = (4 * styled.width + 4) * 4;
  assert.deepEqual(styled.pixels.slice(inside, inside + 4), expected);
  assert.notDeepEqual(styled.pixels.slice(inside, inside + 4), plain.pixels.slice(inside, inside + 4));
  assert.deepEqual(photo.edit.filmLook, look);
});

test('print export edge conflict is rejected before producer/codec and photo-only ignores frame settings', async () => {
  const h = harness();
  const p = { id: 'one', src: 'fixture', width: 64, height: 96, engine: 'lightcraft', edit: { ...editor.initialEdit, frameOutput: print, native: {} } };
  // Product output edge starts at 256; use a 512px target to test the conflict.
  const large = { ...p, edit: { ...p.edit, frameOutput: { ...print, widthMm: 51.2 } } };
  for (const format of ['frame-png', 'frame-jpeg', 'frame-png16', 'frame-tiff16'])
    await assert.rejects(h.renderExport(large, { format, quality: 95, maxEdge: 256 }, new AbortController().signal), /출력 긴 변이 작/);
  assert.equal(h.requested.length, 0); assert.equal(h.encodings.length, 0);
  const output = await h.renderExport(large, { format: 'jpeg', quality: 95, maxEdge: 256 }, new AbortController().signal);
  assert.deepEqual([output.width, output.height], [64, 96]);
});

test('gallery text layout is unchanged when only the outside canvas gains padding', async () => {
  installCanvas();
  const edit = { ...editor.initialEdit, frame: 'gallery' as const, caption: '긴한글설명과👩‍👩‍👧‍👦', frameDesign: { fields: [], logo: 'none' as const } };
  const plain = await renderer.planDesignedFrame(64, 96, edit, undefined, Infinity);
  const padded = await renderer.planDesignedFrame(64, 96, { ...edit, frameOutput: print }, undefined, Infinity);
  const a = await renderer.composeDesignedDecorations(64, 96, edit, undefined, Infinity, plain);
  const b = await renderer.composeDesignedDecorations(64, 96, { ...edit, frameOutput: print }, undefined, Infinity, padded);
  const lines = (canvas: any) => canvas.ctx.ops.filter((op: any) => op.kind === 'fillText').map((op: any) => op.args[0]);
  assert.deepEqual(lines(a.canvas), lines(b.canvas));
  assert.deepEqual(padded.galleryText?.lines.map(line => line.text), plain.galleryText?.lines.map(line => line.text));
});
