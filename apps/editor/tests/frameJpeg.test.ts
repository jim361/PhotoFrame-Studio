import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jpeg from '../src/frameJpeg.ts';
import * as queue from '../src/exportQueue.ts';
import * as latestTask from '../src/latestTask.ts';
import { PixelClient } from '../src/pixelClient.ts';
import * as png from '../src/pngColor.ts';
import { canvasPrintSourceSize } from '../src/editor.ts';
import type { Photo } from '../src/editor';

const signal = () => new AbortController().signal;
const segment = (marker: number, body: number[]) => [255, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
function profile() {
  const bytes = new Uint8Array(160), view = new DataView(bytes.buffer);
  for (const [offset, value] of [[0,160], [8,0x04300000], [16,0x52474220], [20,0x58595a20], [36,0x61637370],
    [128,1], [132,0x77747074], [136,144], [140,16], [144,0x58595a20]]) view.setUint32(offset, value);
  return bytes;
}
const app2 = (bytes: Uint8Array, sequence = 1, total = 1) =>
  segment(0xe2, [...new TextEncoder().encode('ICC_PROFILE\0'), sequence, total, ...bytes]);
// Structural parser fixtures only: the ICC payload and dummy entropy are NOT a decodable sRGB JPEG.
// Real Canvas encoding, color interpretation and WIC decoding need the separate browser checks.
function structuralJpeg(parts = [app2(profile())], width = 2, height = 1) {
  const sof = 2 + parts.flat().length, sos = sof + 19;
  const header = [255,216, ...parts.flat(), ...segment(0xc0, [8,height >> 8,height & 255,width >> 8,width & 255,3,1,0x11,0,2,0x11,0,3,0x11,0]),
    ...segment(0xda, [3,1,0,2,0,3,0,0,63,0])];
  const bytes = Uint8Array.from([...header, ...new Uint8Array(4096), 255,217]);
  return { bytes, sof, sos, scan: header.length, blob: new Blob([bytes], { type: 'image/jpeg' }) };
}

test('fresh JPEG validation preserves the Blob and reads only bounded headers and the final EOI', async () => {
  const icc = profile(), fixture = structuralJpeg([app2(icc.slice(80), 2, 2), app2(icc.slice(0,80), 1, 2)]);
  const reads: number[] = [];
  fixture.blob.arrayBuffer = async () => assert.fail('must not copy the complete JPEG');
  fixture.blob.slice = (start = 0, end = fixture.blob.size) => {
    assert.ok(end <= fixture.scan || (start === fixture.blob.size - 2 && end === fixture.blob.size));
    reads.push(end - start); return Blob.prototype.slice.call(fixture.blob, start, end);
  };
  assert.equal(await jpeg.verifyFrameJpeg(fixture.blob, 2, 1, signal()), fixture.blob);
  assert.ok(reads.reduce((a,b) => a+b, 0) < 512);
  const storm = structuralJpeg(Array.from({ length: 257 }, () => segment(0xfe, []))).blob;
  let count = 0;
  storm.slice = (start, end) => { count++; return Blob.prototype.slice.call(storm, start, end); };
  await assert.rejects(jpeg.verifyFrameJpeg(storm, 2, 1, signal()), /프레임 PNG/);
  assert.ok(count <= 258, 'stop after bounded marker work, including SOI and EOI reads');
});

test('missing, duplicate or damaged ICC, wrong MIME, dimensions and JPEG markers reject with a PNG alternative', async () => {
  const icc = profile(), corrupt = profile(); corrupt[36] = 0;
  const badTag = profile(); new DataView(badTag.buffer).setUint32(136, 160);
  for (const parts of [[], [app2(icc,1,2)], [app2(icc),app2(icc)], [app2(icc,0,1)],
    [app2(icc,1,2),app2(icc,2,3)], [app2(corrupt)], [app2(badTag)]])
    await assert.rejects(jpeg.verifyFrameJpeg(structuralJpeg(parts).blob, 2, 1, signal()), /ICC.*프레임 PNG/);
  const { bytes, sof, sos } = structuralJpeg();
  for (const offset of [1, bytes.length - 1, sof + 4, sof + 9, sos + 5]) {
    const broken = bytes.slice(); broken[offset] = 0;
    await assert.rejects(jpeg.verifyFrameJpeg(new Blob([broken], { type: 'image/jpeg' }), 2, 1, signal()), /프레임 PNG/);
  }
  await assert.rejects(jpeg.verifyFrameJpeg(structuralJpeg().blob, 3, 1, signal()), /프레임 PNG/);
  await assert.rejects(jpeg.verifyFrameJpeg(new Blob([bytes], { type: 'image/png' }), 2, 1, signal()), /프레임 PNG/);
  const oversized = Object.defineProperty(structuralJpeg().blob, 'size', { value: 512 * 1024 * 1024 + 1 });
  oversized.slice = () => assert.fail('size check must precede reads');
  await assert.rejects(jpeg.verifyFrameJpeg(oversized, 2, 1, signal()), /512MiB.*프레임 PNG/);
});

test('fresh JPEG validation uses the finished frame edge and pixel boundaries', async () => {
  for (const [width, height] of [[16384, 7000], [16000, 8000]]) {
    const { blob } = structuralJpeg(undefined, width, height);
    assert.equal(await jpeg.verifyFrameJpeg(blob, width, height, signal()), blob);
  }
  for (const [width, height] of [[16385, 7000], [16000, 8001]]) {
    const { blob } = structuralJpeg(undefined, width, height);
    blob.slice = () => assert.fail('dimensions must be checked before reads');
    await assert.rejects(jpeg.verifyFrameJpeg(blob, width, height, signal()), /프레임 PNG/);
  }
});

function canvasFixture() {
  const prior = { fillStyle: '#123456', globalAlpha: .25, globalCompositeOperation: 'source-over', transform: 'scaled' };
  const calls: unknown[][] = [], blob = structuralJpeg().blob;
  let saved: typeof prior;
  const ctx = { ...prior, getContextAttributes: () => ({ colorSpace: 'srgb', colorType: 'unorm8' }),
    save() { saved = { ...this }; }, restore() { Object.assign(this, saved); }, resetTransform() { this.transform = 'identity'; },
    fillRect(...bounds: number[]) { calls.push([this.fillStyle, this.globalAlpha, this.globalCompositeOperation, this.transform, ...bounds]); },
  };
  const canvas = { width: 2, height: 1, getContext: () => ctx,
    toBlob(callback: BlobCallback, type: string, quality: number) { calls.push([type, quality]); callback(blob); },
  } as unknown as HTMLCanvasElement;
  return { canvas, ctx, prior, calls, blob };
}
test('mocked canvas encoder uses white behind remaining alpha, restores drawing state and scales quality', async () => {
  for (const quality of [1,95,100]) {
    const f = canvasFixture();
    assert.equal(await jpeg.encodeFrameJpeg(f.canvas, quality, signal()), f.blob);
    assert.deepEqual(f.calls, [['#ffffff',1,'destination-over','identity',0,0,2,1], ['image/jpeg',quality/100]]);
    for (const key of Object.keys(f.prior) as (keyof typeof f.prior)[]) assert.equal(f.ctx[key], f.prior[key]);
  }
  for (const output of [null, new Blob(['fallback'], { type: 'image/png' })]) {
    const f = canvasFixture(); f.canvas.toBlob = callback => callback(output);
    await assert.rejects(jpeg.encodeFrameJpeg(f.canvas, 95, signal()), /프레임 PNG/);
  }
  for (const attributes of [{ colorSpace: 'display-p3', colorType: 'unorm8' },
    { colorSpace: 'srgb', colorType: 'float16' }, { colorSpace: 'srgb' }]) {
    const f = canvasFixture(); Object.assign(f.ctx, { getContextAttributes: () => attributes });
    await assert.rejects(jpeg.encodeFrameJpeg(f.canvas, 95, signal()), /8비트 sRGB.*프레임 PNG/);
    assert.deepEqual(f.calls, []);
  }
  const f = canvasFixture(); f.ctx.fillRect = () => { throw new Error('paint failed'); };
  await assert.rejects(jpeg.encodeFrameJpeg(f.canvas, 95, signal()), /paint failed/);
  for (const key of Object.keys(f.prior) as (keyof typeof f.prior)[]) assert.equal(f.ctx[key], f.prior[key]);
});

const compiled = ts.transpileModule(readFileSync(new URL('../src/renderExport.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function renderService(canvas: HTMLCanvasElement, outcome?: (processor?: PixelClient) => Promise<unknown>, realPixels = false) {
  let stops = 0, renders = 0;
  const requestedEdges: number[][] = [];
  const render = async (processor?: PixelClient) => { renders++; await outcome?.(processor); return { canvas }; };
  const deps: Record<string, unknown> = {
    './editor': { canvasPrintSourceSize, loadImage: async () => ({}), renderPhoto: (...args: unknown[]) => render(args[5] as PixelClient) },
    './nativePhoto': { NativePhotoRenderer: class {
      render = (_photo: Photo, _before: boolean, _clip: boolean, photoEdge: number, frameEdge: number) => {
        requestedEdges.push([photoEdge, frameEdge]);
        return render();
      };
      stop() { stops++; }
    } },
    './pixelClient': { PixelClient: realPixels ? PixelClient : class {
      private disposed = false;
      dispose() { if (!this.disposed) { this.disposed = true; stops++; } }
    } },
    './pixelViewport': { detailSize: () => ({ width: 2, height: 1 }), detailUnavailable: () => false },
    './exportQueue': queue, './pngColor': png, './frame16Export': {}, './frameJpeg': jpeg, './latestTask': latestTask,
    './frameExportPreflight': { checkExportPhoto: () => {} },
  };
  const api = {} as { renderExport: typeof import('../src/renderExport').renderExport };
  vm.compileFunction(compiled, ['require','exports'])((id: string) => { assert.ok(id in deps, id); return deps[id]; }, api);
  return { ...api, requestedEdges, get stops() { return stops; }, get renders() { return renders; } };
}
const photo = (engine: 'canvas' | 'lightcraft') => ({ engine, src: 'test', edit: { native: {} } }) as Photo;
const settings = { format: 'frame-jpeg' as const, quality: 95, maxEdge: 2048 };

test('a large frame limit is separate from the native source render size', async () => {
  const service = renderService(canvasFixture().canvas);
  await service.renderExport(photo('lightcraft'), { ...settings, maxEdge: 16384 }, new AbortController().signal);
  assert.deepEqual(service.requestedEdges, [[2, 16384]]);
});

test('both real render service branches free Canvas before header reads and detach their abort listener', async () => {
  for (const engine of ['canvas','lightcraft'] as const) {
    const f = canvasFixture(), service = renderService(f.canvas), abort = new AbortController();
    f.blob.slice = (start, end) => {
      assert.deepEqual([f.canvas.width,f.canvas.height], [0,0]); return Blob.prototype.slice.call(f.blob, start, end);
    };
    const result = await service.renderExport(photo(engine), settings, abort.signal);
    assert.deepEqual(result, { blob: f.blob, width: 2, height: 1, kind: 'jpeg' });
    assert.equal(service.renders, 1); assert.equal(service.stops, 1);
    abort.abort(); assert.equal(service.stops, 1);
  }
});

test('service cancellation before render, during toBlob or header reads rejects and releases Canvas', async () => {
  for (const phase of ['before','encode','read'] as const) {
    const f = canvasFixture(), service = renderService(f.canvas), abort = new AbortController();
    if (phase === 'before') abort.abort();
    if (phase === 'encode') f.canvas.toBlob = callback => { abort.abort(); callback(f.blob); };
    if (phase === 'read') f.blob.slice = (start, end) => {
      const part = Blob.prototype.slice.call(f.blob, start, end);
      const read = part.arrayBuffer.bind(part);
      part.arrayBuffer = async () => { const bytes = await read(); abort.abort(); return bytes; }; return part;
    };
    await assert.rejects(service.renderExport(photo('canvas'), settings, abort.signal), { name: 'AbortError' });
    assert.equal(service.renders, phase === 'before' ? 0 : 1);
    if (phase !== 'before') {
      assert.deepEqual([f.canvas.width,f.canvas.height], [0,0]);
      assert.ok(service.stops > 0);
    }
  }
});

test('render service releases its output on encoder fallback, null or missing ICC', async () => {
  for (const blob of [null, new Blob(['fallback'], { type: 'image/png' }), structuralJpeg([]).blob]) {
    const f = canvasFixture(), service = renderService(f.canvas);
    f.canvas.toBlob = callback => callback(blob);
    await assert.rejects(service.renderExport(photo('canvas'), settings, signal()), /프레임 PNG/);
    assert.deepEqual([f.canvas.width,f.canvas.height], [0,0]); assert.equal(service.stops, 1);
  }
});

test('an abort during Canvas processing does not replace an actual render failure', async () => {
  const f = canvasFixture(), abort = new AbortController(), failure = new Error('canvas processing failed');
  let entered!: () => void, reject!: (reason: unknown) => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const service = renderService(f.canvas, () => new Promise((_resolve, fail) => { reject = fail; entered(); }));
  const pending = service.renderExport(photo('canvas'), settings, abort.signal);
  const rejected = assert.rejects(pending, error => error === failure);
  await ready; abort.abort(); reject(failure); await rejected;
  assert.equal(service.stops, 1);
});

for (const first of ['abort', 'worker failure'] as const) {
  test(`Canvas export preserves ${first} when the other outcome races it`, async () => {
    const previous = globalThis.Worker;
    const abort = new AbortController();
    let worker!: WorkerDouble, posted!: () => void;
    const ready = new Promise<void>(resolve => { posted = resolve; });
    class WorkerDouble {
      onmessage?: (event: { data: { id: number; error: string } }) => void;
      terminated = false;
      constructor() { worker = this; }
      postMessage() { posted(); }
      terminate() { this.terminated = true; }
      fail() { this.onmessage?.({ data: { id: 1, error: 'pixel worker failed' } }); }
    }
    globalThis.Worker = WorkerDouble as unknown as typeof Worker;
    const f = canvasFixture(), service = renderService(f.canvas, processor => {
      assert.ok(processor);
      return processor.process(() => ({ data: Uint8ClampedArray.of(1, 2, 3, 255), width: 1, height: 1 }) as ImageData,
        photo('canvas').edit as import('../src/editor').Edit, false, false);
    }, true);
    const pending = service.renderExport(photo('canvas'), settings, abort.signal);
    const rejected = assert.rejects(pending, first === 'abort' ? { name: 'AbortError' } : { message: 'pixel worker failed' });
    try {
      await ready;
      if (first === 'worker failure') worker.fail();
      abort.abort();
      if (first === 'abort') {
        assert.equal(worker.terminated, true, 'abort terminates the worker before any late reply');
        worker.fail();
      }
      await rejected;
      assert.equal(worker.terminated, true);
    } finally {
      if (worker && !worker.terminated) worker.fail();
      await Promise.allSettled([rejected]);
      globalThis.Worker = previous;
    }
  });
}
