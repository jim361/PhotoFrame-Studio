import './frame-ui/mockLogos.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as editorApi from '../src/editor.ts';
import * as photoEffects from '../src/frame-ui/photoEffects.ts';
import * as studio from '../src/frame-ui/studio.ts';
import * as socialFrame from '../src/frame-ui/socialFrame.ts';
import * as frameText from '../src/frameText.ts';
import * as geometry from '../src/geometry.ts';
import * as design from '../src/frame-ui/settings.ts';
import * as designGeometry from '../src/frame-ui/geometry.ts';
import * as frameContent from '../src/frame-ui/content.ts';
import * as footerRenderer from '../src/frame-ui/footerRenderer.ts';
import * as brandCatalog from '../src/frame-ui/brandCatalog.ts';
import * as adjustments from '../src/adjustments.ts';
import { histogram, showClipping } from '../src/histogram.ts';
import { LatestTask, Superseded } from '../src/latestTask.ts';
import * as pngColor from '../src/pngColor.ts';
import * as frame16Resources from '../src/frame16Resources.ts';
import * as frameOutput from '../src/frame-ui/output.ts';
import * as photoLimits from '../src/photoLimits.ts';
import * as filmLook from '../src/filmLook.ts';
import * as previewCapture from '../src/frame-ui/previewCapture.ts';
import * as decorationPlacement from '../src/frame-ui/decorationPlacement.ts';
import * as solverCanvas from '../src/frame-ui/solverCanvas.ts';
import * as captureBlockLayout from '../src/frame-ui/captureBlockLayout.ts';
import { checkExportPhoto } from '../src/frameExportPreflight.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';

const { designedGeometry } = designGeometry;

test('frameGeometry applies crop/rotation once, then matches shared plans for all seven designs', () => {
  for (const frame of design.designedFrames) for (const fit of ['cover', 'contain'] as const) for (const edge of [1280, 4096, Infinity]) {
    const edit = { ...editorApi.initialEdit, frame, frameDesign: { fit, positionX: 1, positionY: 0 }, geometry: { rotation: 90, crop: { x: .1, y: .2, width: .75, height: .5 } } };
    const transformed = geometry.transformedSize(2400, 1600, edit);
    const actual = editorApi.frameGeometry(2400, 1600, edit, edge);
    assert.deepEqual(actual, designedGeometry(transformed.width, transformed.height, edit, edge));
    assert.ok(actual.imageWidth <= transformed.width + 1e-6 && actual.imageHeight <= transformed.height + 1e-6);
    assert.ok(actual.width <= edge && actual.height <= edge);
  }
});

test('cover retains the entire photo draw coordinates while clipping only the visible window', () => {
  const edit = { ...editorApi.initialEdit, frame: 'instax-square' as const, frameDesign: { fit: 'cover' as const, positionX: 1 } };
  const g = designedGeometry(2400, 400, edit, 1280);
  assert.ok(g.drawRect.x < g.photoWindow.x);
  assert.equal(g.x, g.drawRect.x); assert.equal(g.imageWidth, g.drawRect.width);
  assert.ok(Math.abs(g.drawRect.x + g.drawRect.width - g.photoWindow.x - g.photoWindow.width) < 1e-6);
  assert.ok(g.scale <= 1);
});

function compile(name: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  dependencies = { './frame-ui/studio.ts': studio, './studio.ts': studio,
    './frame-ui/photoEffects.ts': photoEffects, './photoEffects.ts': photoEffects, './socialFrame.ts': socialFrame, ...dependencies };
  const code = ts.transpileModule(readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.compileFunction(code, ['require', 'module', 'exports', ...Object.keys(globals)])((id: string) => {
    assert.ok(id in dependencies, id); return dependencies[id];
  }, module, module.exports, ...Object.values(globals));
  return module.exports as any;
}
function canvases() {
  const created: any[] = [], draws: any[][] = [];
  class Pixels {
    data: Uint8ClampedArray; width: number; height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) { Object.assign(this, { data, width, height }); }
  }
  const document = { createElement(name: string) {
    assert.equal(name, 'canvas');
    let pixels: any;
    const canvas = { width: 0, height: 0, getContext(_kind: string, options?: any) {
      return { canvas, options, save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, fillRect() {},
        font: '10px sans-serif',
        measureText(text: string) { return { width: text.length * Number(/([\d.]+)px/.exec(this.font)![1]) * .52 }; },
        drawImage(...args: any[]) { draws.push(args); },
        getImageData(_x: number, _y: number, w: number, h: number) { return { data: pixels?.data ?? new Uint8ClampedArray(w * h * 4).fill(127), width: w, height: h }; },
        putImageData(value: any) { pixels = value; },
      };
    } };
    created.push(canvas); return canvas;
  } };
  return { document, ImageData: Pixels, created, draws };
}
function canvasEditor(compose: (...args: any[]) => any, h: ReturnType<typeof canvases>) {
  const { planDesignedFrame } = compile('frame-ui/renderer.ts', {
    '../frame16Resources.ts': frame16Resources,
    '../frameText.ts': frameText,
    './output.ts': frameOutput, './decorationPlacement.ts': decorationPlacement,
    './footerRenderer.ts': footerRenderer, './previewCapture.ts': previewCapture,
    './solverCanvas.ts': solverCanvas, './captureBlockLayout.ts': captureBlockLayout,
    './brandCatalog.ts': brandCatalog, './content.ts': frameContent, './geometry.ts': designGeometry, './settings.ts': design,
  }, { document: h.document });
  return compile('editor.ts', {
    './captureMetadata.ts': {}, './frameText.ts': frameText, './adjustments.ts': adjustments,
    './frame-ui/output.ts': frameOutput, './filmLook.ts': filmLook, './histogram.ts': { histogram, showClipping },
    './geometry.ts': geometry, './pixelClient.ts': {}, './imagePreflight.ts': {}, './photoLimits.ts': photoLimits,
    './frame-ui/settings.ts': design, './frame-ui/geometry.ts': designGeometry, './frame-ui/renderer.ts': { composeDesignedFrame: compose, planDesignedFrame },
    './frame-ui/previewCapture.ts': previewCapture, './frame-ui/brandCatalog.ts': brandCatalog,
    './frame-ui/decorationPlacement.ts': decorationPlacement,
    './frame-ui/footerRenderer.ts': footerRenderer,
    './frame-ui/captureBlockLayout.ts': captureBlockLayout,
    './frame16Resources.ts': frame16Resources,
  }, { document: h.document, ImageData: h.ImageData });
}

test('Canvas print preview and output use the same original-based placement within one preview pixel', async () => {
  const h = canvases();
  const api = canvasEditor(() => assert.fail('white legacy frame needs no designed plan'), h);
  const image = { naturalWidth: 2048, naturalHeight: 1536 };
  const original = { src: 'blob:original', width: 4000, height: 3000 };
  const frameOutput = { mode: 'print', widthMm: 254, heightMm: 190.5, dpi: 300 } as const;
  const edit = { ...editorApi.initialEdit, frameOutput };
  const layoutSource = editorApi.canvasPrintSourceSize({ edit, original });
  const legacy = editorApi.frameGeometry(image.naturalWidth, image.naturalHeight, edit, 1280);
  assert.equal((legacy.imageWidth / legacy.width * 100).toFixed(1), '68.3');

  const client = { async process(get: () => ImageData) {
    const { data } = get();
    return { data, histogram: histogram(data), backend: 'test' };
  } };
  const preview = await api.renderPhoto(image, edit, 1280, false, undefined, client, false, undefined, undefined, layoutSource);
  const output = await api.renderPhoto({ naturalWidth: original.width, naturalHeight: original.height }, edit, Infinity, false, undefined, client);
  assert.deepEqual([preview.canvas.width, preview.canvas.height], [1280, 960]);
  assert.deepEqual([output.canvas.width, output.canvas.height], [3000, 2250]);
  assert.equal((output.geometry.imageWidth / output.geometry.width * 100).toFixed(1), '89.3');
  const scale = preview.geometry.width / output.geometry.width;
  for (const key of ['x', 'y', 'imageWidth', 'imageHeight']) {
    assert.ok(Math.abs(preview.geometry[key] - output.geometry[key] * scale) <= 1, key);
  }
  const { imageWidth, imageHeight } = preview.geometry;
  assert.deepEqual(h.draws[0], [image, 0, 0, 2048, 1536, -imageWidth / 2, -imageHeight / 2, imageWidth, imageHeight]);

  const small = { src: 'blob:small', width: 96, height: 64 };
  const smallImage = { naturalWidth: small.width, naturalHeight: small.height };
  const smallOutput = await api.renderPhoto(smallImage, edit, Infinity, false, undefined, client, false, undefined, undefined,
    editorApi.canvasPrintSourceSize({ edit, original: small }));
  assert.deepEqual([smallOutput.geometry.imageWidth, smallOutput.geometry.imageHeight], [96, 64]);

  assert.deepEqual(editorApi.canvasPrintSourceSize({ edit: { ...edit, frameOutput: { mode: 'matte', width: 1, height: 1, inner: frameOutput } }, original }), layoutSource);
  assert.equal(editorApi.canvasPrintSourceSize({ edit: { ...edit, frameOutput: { mode: 'matte', width: 1, height: 1 } }, original }), undefined);
  for (const output of [undefined, { mode: 'ratio', width: 1, height: 1 }] as const) {
    const ordinaryEdit = { ...edit, frameOutput: output };
    const ordinarySource = editorApi.canvasPrintSourceSize({ edit: ordinaryEdit, original });
    assert.equal(ordinarySource, undefined);
    const rendered = await api.renderPhoto(image, ordinaryEdit, 1280, false, undefined, client, false, undefined, undefined, ordinarySource);
    assert.deepEqual(rendered.geometry, editorApi.frameGeometry(image.naturalWidth, image.naturalHeight, ordinaryEdit, 1280));
  }
  assert.equal(editorApi.canvasPrintSourceSize({ edit }), undefined);
});

test('Canvas print plans and their photo raster share the original crop and rotation', async () => {
  const h = canvases();
  const image = { naturalWidth: 2048, naturalHeight: 1536 };
  const original = { src: 'blob:original', width: 4000, height: 3000 };
  const edit = { ...editorApi.initialEdit, frame: 'instax-square' as const,
    frameOutput: { mode: 'print', widthMm: 254, heightMm: 190.5, dpi: 300 } as const,
    geometry: { rotation: 90, crop: { x: .1, y: .2, width: .01, height: .02 } } };
  const size = geometry.transformedSize(original.width, original.height, edit);
  const expected = designedGeometry(size.width, size.height, edit, 1280);
  const api = canvasEditor((photo, _edit, _metadata, _edge, plan) => {
    assert.deepEqual(plan.geometry, expected);
    const scale = Math.min(1, Math.ceil(Math.max(expected.imageWidth, expected.imageHeight)) / Math.max(size.width, size.height));
    assert.deepEqual([photo.width, photo.height], [Math.round(size.width * scale), Math.round(size.height * scale)]);
    return { canvas: { width: plan.geometry.width, height: plan.geometry.height }, warnings: [] };
  }, h);
  const client = { async process(get: () => ImageData) {
    const { data } = get();
    return { data, histogram: histogram(data), backend: 'test' };
  } };
  const result = await api.renderPhoto(image, edit, 1280, false, undefined, client, false, undefined, undefined,
    editorApi.canvasPrintSourceSize({ edit, original }));
  assert.deepEqual(result.geometry, expected);
  assert.deepEqual(h.draws[0].slice(0, 5), [image, .1 * 2048, .2 * 1536, .01 * 2048, .02 * 1536]);
});

test('the five current frame previews and all framed export preflights share the cropped solver dimensions', async () => {
  const image = { naturalWidth: 900, naturalHeight: 600 };
  for (const frame of ['white', 'instant', 'gallery', 'exif-bar', 'split-signature'] as const) {
    const h = canvases();
    const edit = { ...editorApi.initialEdit, frame, frameDesign: { layoutRevision: 1 as const, logo: 'none' as const },
      geometry: { rotation: 90 as const, crop: { x: 0, y: 0, width: .5, height: 1 } } };
    const api = canvasEditor((photo, _edit, _metadata, _edge, plan) => {
      assert.ok(plan.solver, frame);
      assert.ok(photo.width > 0 && photo.height > 0);
      return { canvas: { width: plan.geometry.width, height: plan.geometry.height }, warnings: [] };
    }, h);
    const pixels = { async process(get: () => ImageData) {
      const image = get();
      return { data: image.data, histogram: histogram(image.data), backend: 'test' };
    } };
    const result = await api.renderPhoto(image, edit, 256, false, undefined, pixels);
    const size = geometry.transformedSize(image.naturalWidth, image.naturalHeight, edit);
    const photo = { id: frame, name: 'photo.png', src: 'blob:fixture', ...size, engine: 'lightcraft' as const,
      edit: { ...editorApi.initialEdit, frame, frameDesign: edit.frameDesign, native: initialNativeSettings() } };
    for (const format of ['frame-png', 'frame-jpeg', 'frame-png16', 'frame-tiff16'] as const) {
      assert.deepEqual(await checkExportPhoto(photo, { format, maxEdge: 256 }), result.canvas, frame + ' ' + format);
    }
  }
});

test('Canvas corrects only the planned photo, reuses the plan and releases intermediate pixels after async composition', async () => {
  const h = canvases(); let ready!: () => void, finish!: (value: any) => void, args: any[] = [];
  const composing = new Promise<void>(resolve => { ready = resolve; });
  const api = canvasEditor((...values) => { args = values; ready(); return new Promise(resolve => { finish = resolve; }); }, h);
  const edit = { ...editorApi.initialEdit, frame: 'instax-square' as const, exposure: 1, frameDesign: { fit: 'cover' as const } };
  const plan = designedGeometry(2400, 1600, edit, 1280);
  let processed = false;
  const client = { async process(getPixels: any, photoEdit: any) {
    const pixels = getPixels(); processed = true;
    assert.equal(photoEdit.frame, 'none'); assert.equal(photoEdit.exposure, 1);
    assert.equal(Math.max(pixels.width, pixels.height), Math.ceil(Math.max(plan.drawRect.width, plan.drawRect.height)));
    return { data: pixels.data, histogram: histogram(pixels.data), backend: 'test' };
  } };
  const pending = api.renderPhoto({ naturalWidth: 2400, naturalHeight: 1600 }, edit, 1280, false, undefined, client);
  await composing;
  assert.equal(processed, true); assert.deepEqual(args[4].geometry, plan); assert.ok(args[0].width > 0);
  assert.ok(Math.abs(args[4].footerHeight.footerHeightPercent - plan.footer.height / plan.drawRect.height * 100) < 1e-9);
  const resultCanvas = { width: plan.width, height: plan.height };
  finish({ canvas: resultCanvas, warnings: ['sample'] }); const result = await pending;
  assert.equal(result.canvas, resultCanvas); assert.equal(h.created[0].width, 0); assert.equal(h.created[0].height, 0);
  assert.equal(result.histogram.pixels, Math.round(2400 * Math.min(1, Math.ceil(Math.max(plan.drawRect.width, plan.drawRect.height)) / 2400)) * Math.round(1600 * Math.min(1, Math.ceil(Math.max(plan.drawRect.width, plan.drawRect.height)) / 2400)));
});

test('Canvas gallery uses the expanded cropped-source plan before requesting pixels', async () => {
  const h = canvases();
  const edit = { ...editorApi.initialEdit, frame: 'gallery' as const, caption: '긴한글작품설명'.repeat(25), captionSize: 175,
    exposure: 1, geometry: { rotation: 90, crop: { x: .1, y: 0, width: .8, height: .5 } }, frameDesign: { footerHeight: 12 } };
  const source = Object.freeze({ naturalWidth: 2400, naturalHeight: 1600 });
  const metadata = { status: 'present', lens: '렌즈' };
  const before = structuredClone({ edit, metadata });
  const base = editorApi.frameGeometry(source.naturalWidth, source.naturalHeight, edit, 256);
  const cropped = geometry.transformedSize(source.naturalWidth, source.naturalHeight, edit);
  let pixelEdge: number | undefined;
  const client = { async process(getPixels: any, photoEdit: any) {
    const pixels = getPixels();
    pixelEdge = Math.max(pixels.width, pixels.height);
    assert.equal(photoEdit.exposure, 1);
    assert.deepEqual(photoEdit.geometry, edit.geometry);
    return { data: pixels.data, histogram: histogram(pixels.data), backend: 'test' };
  } };
  const api = canvasEditor((photo, _frame, _meta, _edge, plan) => {
    assert.ok(plan.galleryText.lines.length > 2);
    assert.ok(plan.geometry.footer.height > (base as ReturnType<typeof designedGeometry>).footer.height);
    assert.equal(pixelEdge, Math.ceil(Math.max(plan.geometry.drawRect.width, plan.geometry.drawRect.height)));
    assert.equal(pixelEdge, Math.max(photo.width, photo.height));
    assert.ok(pixelEdge! < Math.ceil(Math.max(base.imageWidth, base.imageHeight)));
    assert.ok(Math.abs(plan.geometry.drawRect.width / plan.geometry.drawRect.height - cropped.width / cropped.height) < 1e-7);
    return { canvas: { width: plan.geometry.width, height: plan.geometry.height }, warnings: [] };
  }, h);
  const result = await api.renderPhoto(source, edit, 256, false, metadata, client);
  assert.equal(Math.max(result.canvas.width, result.canvas.height), 256);
  assert.deepEqual({ edit, metadata }, before);
  assert.ok(h.created.every(canvas => canvas.width === 0 && canvas.height === 0));
});

test('Canvas releases intermediate photo on compositor and processing failures', async () => {
  for (const phase of ['compose', 'process']) {
    const h = canvases(), api = canvasEditor(async () => { throw new Error('compose'); }, h);
    const client = { async process(getPixels: any) {
      if (phase === 'process') throw new Error('process');
      const p = getPixels(); return { data: p.data, histogram: histogram(p.data), backend: 'test' };
    } };
    await assert.rejects(api.renderPhoto({ naturalWidth: 8, naturalHeight: 6 }, { ...editorApi.initialEdit, frame: 'gallery' }, 1280, false, undefined, client), new RegExp(phase));
    assert.ok(h.created.every(c => c.width === 0 && c.height === 0));
  }
});

test('wide cover rejects the internal raster limit before allocating and gives a usable recovery', async () => {
  const h = canvases(), api = canvasEditor(async () => { throw new Error('must not compose'); }, h);
  const edit = { ...editorApi.initialEdit, frame: 'instax-square', frameDesign: { fit: 'cover' } };
  for (const edge of [1280, 2048, 4096, Infinity]) {
    await assert.rejects(api.renderPhoto({ naturalWidth: 15000, naturalHeight: 1000 }, edit, edge), /12288px.*사진을 자르거나.*전체 보기/);
  }
  assert.equal(h.created.length, 0);
});

test('legacy native frames release both canvases when a raster context cannot be created', async () => {
  for (const failed of [0, 1]) {
    const created: any[] = [];
    const document = { createElement() {
      const index = created.length;
      const canvas = { width: 0, height: 0, getContext() { return index === failed ? null : {}; } };
      created.push(canvas); return canvas;
    } };
    const api = compile('nativeFrame.ts', {
      './editor': editorApi, './histogram': { histogram, showClipping }, './frame-ui/renderer.ts': {}, './frame-ui/previewCapture.ts': previewCapture,
      './frame-ui/settings.ts': design, './frame-ui/output.ts': frameOutput,
    }, { document });
    await assert.rejects(api.composeNativeFrame({ width: 2, height: 1, buffer: new ArrayBuffer(8) }, editorApi.initialEdit, 1280), /프레임을 그릴 수 없습니다/);
    assert.equal(created.length, 2);
    assert.ok(created.every(canvas => canvas.width === 0 && canvas.height === 0));
  }
});

test('native histogram and clipping use photo RGBA before composition, raw CPU canvas is released', async () => {
  const h = canvases(); const frame = { ...editorApi.initialEdit, frame: 'gallery' as const };
  const plan = designedGeometry(2, 1, frame, 1280);
  const data = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
  let raw: any;
  const api = compile('nativeFrame.ts', {
    './editor': editorApi, './histogram': { histogram, showClipping },
    './frame-ui/previewCapture.ts': previewCapture,
    './frame-ui/settings.ts': design, './frame-ui/output.ts': frameOutput,
    './frame-ui/renderer.ts': { composeDesignedFrame: async (photo: any, _edit: any, _meta: any, _edge: any, actual: any) => {
      raw = photo; assert.deepEqual(actual, { geometry: plan });
      assert.deepEqual([...photo.getContext('2d').getImageData(0, 0, 2, 1).data], [40, 100, 255, 255, 255, 40, 40, 255]);
      return { canvas: { width: plan.width, height: plan.height }, warnings: [] };
    } },
  }, { document: h.document, ImageData: h.ImageData });
  const result = await api.composeNativeDesignedFrame({ buffer: data.buffer, width: 2, height: 1 }, frame, 1280, undefined, true, { geometry: plan });
  assert.equal(result.histogram.pixels, 2); assert.equal(result.histogram.red[0], 1); assert.equal(result.histogram.red[255], 1);
  assert.equal(raw.width, 0); assert.equal(raw.height, 0);
});

test('LatestTask discards completed stale Canvas work while preserving Superseded and the next result', async () => {
  let release!: (value: any) => void;
  const stale = { width: 10, height: 10 };
  const queue = new LatestTask<number, typeof stale>(async value => value === 1 ? new Promise(resolve => { release = resolve; }) : { width: 20, height: 20 }, canvas => { canvas.width = canvas.height = 0; });
  const first = queue.request(1), rejected = assert.rejects(first, Superseded), second = queue.request(2);
  release(stale); await rejected;
  assert.deepEqual(stale, { width: 0, height: 0 }); assert.deepEqual(await second, { width: 20, height: 20 }); queue.dispose();
});

test('legacy frame geometry retains the preintegration none/white/instant results exactly', () => {
  const expected = {
    none: { scale: 1, width: 1200, height: 800, x: 0, y: 0, imageWidth: 1200, imageHeight: 800 },
    white: { scale: 1280 / 1296, width: 1280, height: 885, x: 47, y: 47, imageWidth: 1185, imageHeight: 790 },
    instant: { scale: 1280 / 1296, width: 1280, height: 970, x: 47, y: 47, imageWidth: 1185, imageHeight: 790 },
  };
  for (const frame of ['none', 'white', 'instant'] as const) assert.deepEqual(editorApi.frameGeometry(1200, 800, { ...editorApi.initialEdit, frame }, 1280), expected[frame]);
});

test('composition errors block frame PNG while photo-only encoding keeps its existing contract', async () => {
  const formats = await import('../src/exportQueue.ts');
  let stopped = 0, encoded = 0, png = 0;
  class Native {
    async render() { throw new Error('프레임 문구가 여백을 넘습니다.'); }
    async encode(_photo: unknown, _settings: unknown, options: any) {
      encoded++; assert.equal(options.format, 'jpeg');
      return { buffer: new Uint8Array([255, 216, 255]).buffer, width: 2, height: 1 };
    }
    stop() { stopped++; }
  }
  const api = compile('renderExport.ts', {
    './editor': { canvasBlob() { png++; throw new Error('must not encode'); } },
    './nativePhoto': { NativePhotoRenderer: Native }, './pixelClient': {},
    './pixelViewport': { detailSize: () => ({ width: 2, height: 1 }), detailUnavailable: () => '' },
    './exportQueue': formats,
    './frameExportPreflight': { checkExportPhoto: () => {} },
    './pngColor': pngColor,
    './frame16Export': {}, './frameJpeg': await import('../src/frameJpeg.ts'),
    './latestTask': await import('../src/latestTask.ts'),
  });
  const photo = { engine: 'lightcraft', name: 'test', edit: { frame: 'gallery', native: {} } };
  await assert.rejects(api.renderExport(photo, { format: 'frame-png', maxEdge: 1280, quality: 95 }, new AbortController().signal), /프레임 문구/);
  assert.equal(png, 0); assert.equal(stopped, 1);
  const output = await api.renderExport(photo, { format: 'jpeg', maxEdge: 1280, quality: 95 }, new AbortController().signal);
  assert.equal(encoded, 1); assert.equal(stopped, 2); assert.equal(output.kind, 'jpeg');
  assert.equal(output.blob.type, 'image/jpeg'); assert.equal(output.width, 2); assert.equal(output.height, 1);
});
