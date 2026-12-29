import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as settings from '../src/nativeSettings.ts';
import { Superseded } from '../src/latestTask.ts';
import * as geometry from '../src/frame-ui/geometry.ts';
import { planDesignedFrame } from '../src/frame-ui/renderer.ts';
import * as frameSettings from '../src/frame-ui/settings.ts';
import * as viewport from '../src/pixelViewport.ts';
import * as photoEncoding from '../src/photoEncoding.ts';
import * as photoLimits from '../src/photoLimits.ts';
import * as sourceErrors from '../src/sourceError.ts';
import * as filmLook from '../src/filmLook.ts';
import { histogram } from '../src/histogram.ts';
import { snapshotPhotoForRender } from '../src/editor.ts';

const compiled = ts.transpileModule(readFileSync(new URL('../src/nativePhoto.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function harness(compose?: (...args: any[]) => any, sourceBlob = async () => new Blob(['original']), rejectOnStop = true) {
  const requests: { resolve: (value: any) => void; reject: (error: Error) => void; edge: number | undefined; kind: unknown; encoding: unknown;
    input?: { look?: filmLook.FilmLook; measureBrightness?: boolean }; stopped: boolean }[] = [];
  let stops = 0;
  const listeners: (() => void)[] = [];
  const waitRequest = (count: number) => requests.length >= count ? Promise.resolve() : new Promise<void>(resolve => {
    listeners.push(() => { if (requests.length >= count) resolve(); });
  });
  class Client {
    request(_source: unknown, _settings: unknown, kind: unknown, edge?: number, encoding?: unknown, input?: typeof requests[number]['input']) {
      return new Promise((resolve, reject) => { requests.push({ resolve, reject, edge, kind, encoding, input, stopped: false }); listeners.forEach(listener => listener()); });
    }
    stop(error = new Error('stopped')) {
      stops++;
      for (const request of requests) {
        request.stopped = true;
        if (rejectOnStop) request.reject(error);
      }
    }
  }
  const dependencies: Record<string, unknown> = {
    './editor': { initialEdit: { frame: 'white', frameWidth: 6, caption: '' }, snapshotPhotoForRender },
    './photoEncoding': photoEncoding, './photoLimits.ts': photoLimits, './lightcraftClient': { LightcraftClient: Client }, './nativeSettings': settings,
    './workspaceSession': { workspaceSession: { sourceBlob } }, './sourceError.ts': sourceErrors, './filmLook.ts': filmLook, './histogram.ts': { histogram },
    './frame-ui/settings.ts': frameSettings, './frame-ui/renderer.ts': { planDesignedFrame }, './pixelViewport.ts': viewport,
    './latestTask': { Superseded }, './nativeFrame': { composeNativeFrame: compose ?? (() => { throw new Error('not a detail operation'); }), composeNativeDesignedFrame: compose },
  };
  const module = { exports: {} as typeof import('../src/nativePhoto') };
  vm.compileFunction(compiled, ['require', 'module', 'exports'])((name: string) => {
    assert.ok(name in dependencies, name); return dependencies[name];
  }, module, module.exports);
  const renderer = new module.exports.NativePhotoRenderer();
  const photo = { id: 'source', src: 'original', engine: 'lightcraft' as const, name: 'source', width: 8, height: 6, edit: module.exports.initialNativeEdit() };
  return { copyFrame: module.exports.copyFrame, renderer, photo, requests, waitRequest, get stops() { return stops; } };
}

test('only the last small native fit is reused across frame edits, with fresh composition each time', async t => {
  const captions: string[] = [];
  const h = harness((_pixels, frame) => { captions.push(frame.caption); return { canvas: {}, milliseconds: 1 }; });
  async function render(expected: number, options: {
    caption?: string; clipping?: boolean; exporting?: boolean; edge?: number; src?: string; size?: number;
    before?: boolean; brightness?: boolean; wasm?: boolean; look?: boolean;
  } = {}) {
    const photo = { ...h.photo, src: options.src ?? h.photo.src, edit: { ...h.photo.edit, caption: options.caption ?? '',
      ...(options.look ? { filmLook: { id: filmLook.gold200, strength: 100 } } : {}) } };
    const previous = h.requests.length;
    const pending = h.renderer.render(photo, !!options.before, !!options.clipping, options.edge ?? 1280,
      undefined, !!options.brightness, undefined, !!options.exporting);
    if (expected > previous) {
      await t.waitFor(() => assert.equal(h.requests.length, expected), { interval: 1, timeout: 1000 });
      h.requests.at(-1)!.resolve({ kind: 'preview', width: 1, height: 1, buffer: new ArrayBuffer(options.size ?? 4),
        runtime: options.wasm ? 'wasm' : 'native-helper', decodeMs: 1, renderMs: 2 });
    } else {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.requests.length, expected);
    }
    await pending;
  }
  await render(1); await render(1, { caption: '서명 변경' });
  assert.deepEqual(captions, ['', '서명 변경']);
  await render(2, { look: true });
  await render(3, { before: true });
  await render(4, { brightness: true });
  await render(5, { edge: 960 });
  await render(6, { src: 'replacement' });
  await render(7, { src: 'replacement', clipping: true });
  await render(8, { src: 'replacement' });
  await render(9, { src: 'replacement', exporting: true });
  await render(10, { size: 1280 * 1280 * 4 + 4 });
  await render(11, { wasm: true });
  await render(12);
  h.renderer.stop();
  await render(13);
});

test('native frame snapshots detach independent sides and preserve absent legacy properties', () => {
  const h = harness(), source = { ...h.photo.edit, frameMargins: { top: 0, right: 4, bottom: 8, left: 12 } };
  const copied = h.copyFrame(source);
  source.frameMargins.left = 40;
  assert.equal(copied.frameMargins!.left, 12);
  assert.equal(Object.hasOwn(h.copyFrame(h.photo.edit), 'frameMargins'), false);
});

test('detail completion releases the large worker while retaining returned pixel bytes', async () => {
  const h = harness(), pending = h.renderer.detail(h.photo, false); await h.waitRequest(1);
  const output = { buffer: new Uint8Array([1, 2, 3, 255]).buffer, width: 1, height: 1 };
  assert.equal(h.requests[0].edge, 8192); h.requests[0].resolve(output);
  assert.equal(await pending, output); assert.equal(h.stops, 1);
  assert.deepEqual([...new Uint8Array(output.buffer)], [1, 2, 3, 255]);
});

for (const id of [filmLook.gold200, filmLook.portra400, filmLook.ektar100]) test(`${id} reaches fit and detail pixels, while before bypasses it`, async () => {
  const raw = [120, 50, 30, 255], expected = Uint8ClampedArray.from(raw);
  const look = { id, strength: 75 };
  await filmLook.applyFilmLook(expected, 4, look);
  assert.notDeepEqual([...expected], raw);
  const h = harness((output: { buffer: ArrayBuffer }) => ({ canvas: {}, milliseconds: 0, pixels: [...new Uint8Array(output.buffer)] }));
  const photo = { ...h.photo, edit: { ...h.photo.edit, filmLook: look } };
  const reply = (before: boolean) => {
    const request = h.requests.at(-1)!;
    assert.deepEqual(request.input?.look, before ? undefined : look);
    assert.equal(request.input?.measureBrightness, !before);
    request.resolve({ width: 1, height: 1, buffer: Uint8Array.from(before ? raw : expected).buffer,
      preLookRgba: before ? undefined : Uint8Array.from(raw), decodeMs: 0, renderMs: 0 });
  };
  for (const before of [false, true]) {
    const fit = h.renderer.render(photo, before, false, 1280, 1280, true);
    await h.waitRequest(h.requests.length + 1); reply(before);
    const rendered = await fit;
    assert.deepEqual((rendered as unknown as { pixels: number[] }).pixels, before ? raw : [...expected]);
    assert.deepEqual(rendered.preLookHistogram, before ? undefined : histogram(Uint8ClampedArray.from(raw)));
    const detail = h.renderer.detail(photo, before, true);
    await h.waitRequest(h.requests.length + 1); reply(before);
    const pixels = await detail;
    assert.deepEqual([...new Uint8Array(pixels.buffer)], before ? raw : [...expected]);
    assert.deepEqual(pixels.preLookHistogram, before ? undefined : histogram(Uint8ClampedArray.from(raw)));
  }
});

test('cancelled detail cannot terminate a newer fit worker in its finally handler', async () => {
  const h = harness(), detail = h.renderer.detail(h.photo, false); await h.waitRequest(1);
  const canceled = assert.rejects(detail, Superseded);
  h.requests[0].resolve({ buffer: new ArrayBuffer(4), width: 1, height: 1 });
  h.renderer.stop();
  const fit = h.renderer.output(h.photo, h.photo.edit.native, 'preview', 1280);
  await canceled; await h.waitRequest(2);
  assert.equal(h.stops, 1); assert.equal(h.requests[1].stopped, false);
  h.requests[1].resolve({ width: 8, height: 6 }); await fit;
});

test('an already-resolved encode becomes stale on original replacement, then the new photo encodes normally', async () => {
  const h = harness(), options = { format: 'png16' as const };
  const old = h.renderer.encode(h.photo, h.photo.edit.native, options);
  const canceled = assert.rejects(old, Superseded); await h.waitRequest(1);
  h.requests[0].resolve({ kind: 'encoded', buffer: Uint8Array.of(1).buffer, width: 8, height: 6 });
  const photo = { ...h.photo, original: { src: 'replacement', width: 8, height: 6 } };
  const next = h.renderer.encode(photo, photo.edit.native, options);
  await canceled; await h.waitRequest(2);
  const fresh = { kind: 'encoded', buffer: Uint8Array.of(2).buffer, width: 8, height: 6 };
  h.requests[1].resolve(fresh);
  assert.equal(await next, fresh);
});

test('a source error arriving after stop is preserved; a fresh detail still succeeds', async () => {
  let fail!: (error: Error) => void;
  const unreadable = new Promise<Blob>((_, reject) => { fail = reject; });
  let reads = 0;
  const h = harness(undefined, () => ++reads === 1 ? unreadable : Promise.resolve(new Blob(['replacement'])));
  const old = h.renderer.detail(h.photo, false);
  const failure = new Error('old original is gone');
  const rejected = assert.rejects(old, { name: 'PhotoSourceError', message: failure.message, cause: failure });
  h.renderer.stop(); fail(failure);
  await rejected; assert.equal(h.requests.length, 0);
  const next = h.renderer.detail(h.photo, false); await h.waitRequest(1);
  const fresh = { buffer: new ArrayBuffer(4), width: 1, height: 1 };
  h.requests[0].resolve(fresh);
  assert.equal(await next, fresh);
});

test('a client cleanup failure after stop remains visible to the caller', async () => {
  const h = harness(undefined, undefined, false);
  const old = h.renderer.output(h.photo, h.photo.edit.native, 'preview');
  const failure = new Error('client cleanup failed');
  const rejected = assert.rejects(old, error => error === failure);
  await h.waitRequest(1);
  h.renderer.stop(); h.requests[0].reject(failure);
  await rejected;
});

test('failed detail releases its worker and suspension prevents another allocation', async () => {
  const h = harness(), pending = h.renderer.detail(h.photo, false);
  const failure = assert.rejects(pending, /render failed/); await h.waitRequest(1);
  h.requests[0].reject(new Error('render failed')); await failure; assert.equal(h.stops, 1);
  h.renderer.suspend(); await assert.rejects(h.renderer.detail(h.photo, false), Superseded);
  assert.equal(h.requests.length, 1);
});

test('switching photos releases the previous source worker; same-source edits reuse it', async () => {
  const h = harness(), first = h.renderer.output(h.photo, h.photo.edit.native, 'preview');
  const canceled = assert.rejects(first, Superseded); await h.waitRequest(1);
  const nextPhoto = { ...h.photo, id: 'next', src: 'next-original' };
  const next = h.renderer.output(nextPhoto, nextPhoto.edit.native, 'preview'); await h.waitRequest(2);
  assert.equal(h.stops, 1); assert.equal(h.requests[0].stopped, true); assert.equal(h.requests[1].stopped, false);
  h.requests[1].resolve({ width: 8, height: 6 }); await next; await canceled;
  const edit = h.renderer.output(nextPhoto, nextPhoto.edit.native, 'preview'); await h.waitRequest(3);
  assert.equal(h.stops, 1); h.requests[2].resolve({ width: 8, height: 6 }); await edit;
});

test('detail for a different source releases both the previous fit and the completed large worker', async () => {
  const h = harness(), fit = h.renderer.output(h.photo, h.photo.edit.native, 'preview'); await h.waitRequest(1);
  h.requests[0].resolve({ width: 8, height: 6 }); await fit;
  const detail = h.renderer.detail({ ...h.photo, id: 'next', src: 'next-original' }, false); await h.waitRequest(2);
  assert.equal(h.stops, 1); assert.equal(h.requests[1].edge, 8192);
  h.requests[1].resolve({ buffer: new ArrayBuffer(4), width: 1, height: 1 }); await detail;
  assert.equal(h.stops, 2);
});

test('encode uses the original source with validated options and stop/suspend cancel the pending export', async () => {
  const h = harness(), options = { format: 'jpeg' as const, maxEdge: 4096, quality: 50 };
  const pending = h.renderer.encode(h.photo, h.photo.edit.native, options);
  options.quality = 100;
  const canceled = assert.rejects(pending, Superseded); await h.waitRequest(1);
  assert.equal(h.requests[0].kind, 'encoded'); assert.equal(h.requests[0].edge, undefined);
  assert.deepEqual(h.requests[0].encoding, { format: 'jpeg', maxEdge: 4096, quality: 50 });
  h.renderer.stop(); await canceled;
  const retry = h.renderer.encode(h.photo, h.photo.edit.native, { format: 'png16' });
  await h.waitRequest(2); h.requests[1].resolve({ kind: 'encoded', width: 8, height: 6 });
  assert.equal((await retry).kind, 'encoded');
  h.renderer.suspend(); await assert.rejects(h.renderer.encode(h.photo, h.photo.edit.native, { format: 'tiff16' }), Superseded);
  await assert.rejects(h.renderer.encode(h.photo, h.photo.edit.native, { format: 'png16', quality: 95 }), /JPEG/);
  assert.equal(h.requests.length, 2);
});


test('copyFrame deeply detaches design fields while preserving legacy shape', () => {
  const h = harness();
  // Exercise the real export through the same module dependency boundary.
  const source = { ...h.photo.edit, frameDesign: { fields: ['iso'], author: 'original' } };
  const copy = h.copyFrame(source as any);
  source.frameDesign.fields.push('camera'); source.frameDesign.author = 'changed';
  assert.deepEqual(copy.frameDesign, { fields: ['iso'], author: 'original' });
  assert.equal(Object.hasOwn(h.copyFrame(h.photo.edit), 'frameDesign'), false);
});


test('designed render requests planned photo edge and reuses the full-source layout', async () => {
  let received: any[] = [];
  const canvas = { width: 100, height: 100 };
  const h = harness(async (...args) => { received = args; return { canvas, milliseconds: 1 }; });
  h.photo.width = 2400; h.photo.height = 1600;
  const photo = { ...h.photo, edit: { ...h.photo.edit, frame: 'instax-square' as const, frameDesign: { fit: 'cover' as const, positionX: 1 } } };
  const plan = geometry.designedGeometry(2400, 1600, photo.edit, 1280);
  const pending = h.renderer.render(photo, false, true, 1280); await h.waitRequest(1);
  assert.equal(h.requests[0].edge, Math.ceil(Math.max(plan.drawRect.width, plan.drawRect.height)));
  photo.edit.frameDesign.positionX = 0;
  h.requests[0].resolve({ buffer: new ArrayBuffer(4), width: 1200, height: 800, decodeMs: 2, renderMs: 3 });
  const result = await pending;
  assert.deepEqual(received[5].geometry, plan); assert.equal(received[1].frameDesign.positionX, 1);
  assert.ok(Math.abs(received[5].footerHeight.footerHeightPercent - plan.footer.height / plan.drawRect.height * 100) < 1e-9);
  assert.equal(received[4], true); assert.deepEqual(result.geometry, plan);
});

test('native gallery measures the source crop before requesting pixels and ignores a stopped font wait', async () => {
  let ready!: () => void;
  const fontsReady = new Promise<void>(resolve => { ready = resolve; });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let received: any[] = [];
  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: {
      fonts: { ready: fontsReady, load: async () => [] },
      createElement: () => ({ width: 0, height: 0, getContext: () => ({
        font: '10px sans-serif',
        measureText(this: { font: string }, text: string) { return { width: text.length * Number(/([\d.]+)px/.exec(this.font)![1]) * .52 }; },
      }) }),
    } });
    const h = harness((...args) => { received = args; return { canvas: { width: 100, height: 100 }, milliseconds: 1 }; });
    const photo = { ...h.photo, width: 100, height: 100, original: { width: 2400, height: 1600, src: 'original' },
      metadata: { status: 'present' as const, lens: '긴렌즈이름'.repeat(25) },
      edit: { ...h.photo.edit, frame: 'gallery' as const, caption: '긴작품명'.repeat(30), captionSize: 175,
        frameDesign: { fields: ['lens' as const], footerHeight: 12 },
        native: { ...h.photo.edit.native, version: 2 as const, composition: { rotation: 90 as const, flipX: false, flipY: false, crop: { x0: .25, y0: 0, x1: 1, y1: 1 } } } } };
    const before = structuredClone(photo);
    const canceled = assert.rejects(h.renderer.render(photo, false, false, 256), Superseded);
    h.renderer.stop(); ready(); await canceled;
    assert.equal(h.requests.length, 0);
    const size = viewport.detailSize(photo);
    const base = geometry.designedGeometry(size.width, size.height, photo.edit, 256);
    const pending = h.renderer.render(photo, false, false, 256); await h.waitRequest(1);
    assert.ok(h.requests[0].edge! < Math.ceil(Math.max(base.drawRect.width, base.drawRect.height)));
    h.requests[0].resolve({ buffer: new ArrayBuffer(4), width: 120, height: 240, decodeMs: 0, renderMs: 0 });
    const result = await pending;
    const plan = received[5];
    assert.ok(plan.galleryText.lines.length > 2);
    assert.equal(h.requests[0].edge, Math.ceil(Math.max(plan.geometry.drawRect.width, plan.geometry.drawRect.height)));
    assert.equal(result.geometry, plan.geometry);
    assert.ok(Math.abs(plan.geometry.drawRect.width / plan.geometry.drawRect.height - size.width / size.height) < 1e-7);
    assert.deepEqual(photo, before);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('stop during async composition rejects stale output and releases its canvas', async () => {
  let ready!: () => void, finish!: (value: any) => void;
  const composing = new Promise<void>(resolve => { ready = resolve; });
  const h = harness(() => { ready(); return new Promise(resolve => { finish = resolve; }); });
  const photo = { ...h.photo, edit: { ...h.photo.edit, frame: 'gallery' as const } };
  const pending = h.renderer.render(photo, false, false, 1280);
  const rejected = assert.rejects(pending, Superseded); await h.waitRequest(1);
  h.requests[0].resolve({ buffer: new ArrayBuffer(4), width: 8, height: 6, decodeMs: 0, renderMs: 0 });
  await composing; h.renderer.stop();
  const canvas = { width: 8, height: 8 }; finish({ canvas, milliseconds: 1 });
  await rejected; assert.deepEqual(canvas, { width: 0, height: 0 });
});

test('new same-source edit supersedes composition without stopping its worker', async () => {
  let ready!: () => void, finish!: (value: any) => void;
  const composing = new Promise<void>(resolve => { ready = resolve; });
  let calls = 0;
  const h = harness(() => ++calls === 1 ? (ready(), new Promise(resolve => { finish = resolve; })) : { canvas: { width: 8, height: 8 }, milliseconds: 1 });
  const photo = { ...h.photo, edit: { ...h.photo.edit, frame: 'gallery' as const } };
  const first = h.renderer.render(photo, false, false, 1280), rejected = assert.rejects(first, Superseded);
  await h.waitRequest(1); h.requests[0].resolve({ buffer: new ArrayBuffer(4), width: 8, height: 6, decodeMs: 0, renderMs: 0 });
  await composing; const second = h.renderer.render(photo, false, false, 1280);
  const canvas = { width: 8, height: 8 }; finish({ canvas, milliseconds: 1 });
  await rejected; assert.equal(canvas.width, 0); await h.waitRequest(2);
  h.requests[1].resolve({ buffer: new ArrayBuffer(4), width: 8, height: 6, decodeMs: 0, renderMs: 0 });
  await second; assert.equal(h.stops, 0);
});

test('only source retrieval failure is relinkable, and a reconnected source retries normally', async () => {
  let missing = true;
  const failure = new Error('original unavailable');
  const h = harness(undefined, async () => { if (missing) throw failure; return new Blob(['original']); });
  await assert.rejects(h.renderer.output(h.photo, h.photo.edit.native, 'preview'), error => {
    assert.ok(error instanceof sourceErrors.PhotoSourceError);
    assert.equal(error.cause, failure); assert.equal(error.message, failure.message); return true;
  });
  assert.equal(h.requests.length, 0);
  missing = false;
  const retry = h.renderer.output({ ...h.photo, src: 'reconnected' }, h.photo.edit.native, 'preview');
  await h.waitRequest(1); h.requests[0].resolve({ width: 8, height: 6 }); await retry;
  const render = h.renderer.output(h.photo, h.photo.edit.native, 'preview');
  const rejected = assert.rejects(render, error => {
    assert.ok(error instanceof Error); assert.equal(error instanceof sourceErrors.PhotoSourceError, false); return true;
  });
  await h.waitRequest(2); h.requests[1].reject(new Error('render failed')); await rejected;
});

test('source Superseded stays cancellation and original size limits stay non-relinkable', async () => {
  const canceled = harness(undefined, async () => { throw new Superseded(); });
  await assert.rejects(canceled.renderer.output(canceled.photo, canceled.photo.edit.native, 'preview'), Superseded);
  const large = harness(undefined, async () => ({ size: 128 * 1024 * 1024 + 1 } as Blob));
  await assert.rejects(large.renderer.output(large.photo, large.photo.edit.native, 'preview'), error => {
    assert.ok(error instanceof Error); assert.match(error.message, /128MiB/);
    assert.equal(error instanceof sourceErrors.PhotoSourceError, false); return true;
  });
  assert.equal(large.requests.length, 0);
});

test('wide legacy input above the Windows photo edge recommends crop or contain and contain fits', async () => {
  const h = harness(() => ({ canvas: { width: 100, height: 100 }, milliseconds: 1 }));
  const photo = { ...h.photo, width: 16000, height: 750, edit: { ...h.photo.edit, frame: 'instax-square' as const, frameDesign: { fit: 'cover' as const } } };
  for (const frameEdge of [1280, 4096]) {
    await assert.rejects(h.renderer.render(photo, false, false, 1280, frameEdge), error => {
      assert.ok(error instanceof Error); assert.match(error.message, /12288.*사진을 자르거나.*contain/);
      assert.equal(error instanceof sourceErrors.PhotoSourceError, false); return true;
    });
  }
  assert.equal(h.requests.length, 0);
  const pending = h.renderer.render({ ...photo, edit: { ...photo.edit, frameDesign: { fit: 'contain' } } }, false, false, 1280, 4096);
  await h.waitRequest(1); assert.ok(h.requests[0].edge! <= 12288);
  h.requests[0].resolve({ buffer: new ArrayBuffer(4), width: 4000, height: 188, decodeMs: 0, renderMs: 0 }); await pending;
  assert.equal(photo.edit.frameDesign.fit, 'cover');
});
