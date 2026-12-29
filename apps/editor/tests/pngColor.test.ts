import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as color from '../src/pngColor.ts';
import * as queue from '../src/exportQueue.ts';
import { canvasPrintSourceSize } from '../src/editor.ts';

function chunk(type: string, data = Buffer.alloc(0)) {
  const body = Buffer.concat([Buffer.from(type), data]), prefix = Buffer.alloc(4), crc = Buffer.alloc(4);
  prefix.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([prefix, body, crc]);
}
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ihdr = () => { const b = Buffer.alloc(13); b.writeUInt32BE(2); b.writeUInt32BE(1, 4); b[8] = 8; b[9] = 6; return b; };
const pixels = Buffer.from([0, 16, 32, 64, 255, 230, 120, 10, 255]);
const idat = chunk('IDAT', deflateSync(pixels));
const end = chunk('IEND');
const png = (extra: Buffer[] = [], tail: Buffer[] = []) => Buffer.concat([signature, chunk('IHDR', ihdr()), ...extra, idat, ...tail, end]);
const blob = (bytes: Buffer) => new Blob([bytes], { type: 'image/png' });
const bytes = async (b: Blob) => Buffer.from(await b.arrayBuffer());
function chunks(b: Buffer) {
  const out: { type: string; data: Buffer; whole: Buffer }[] = [];
  for (let p = 8; p < b.length;) {
    const n = b.readUInt32BE(p), next = p + n + 12;
    assert.equal(b.readUInt32BE(next - 4), crc32(b.subarray(p + 4, next - 4)));
    out.push({ type: b.toString('ascii', p + 4, p + 8), data: b.subarray(p + 8, next - 4), whole: b.subarray(p, next) }); p = next;
  }
  return out;
}

test('adds exactly the standard sRGB declarations without recompressing or changing PNG pixels', async () => {
  const input = png([chunk('pHYs', Buffer.from([0,0,14,196,0,0,14,196,1]))]);
  const output = await bytes(await color.tagSrgbCanvasPng(blob(input))), records = chunks(output);
  assert.deepEqual(records.map(x => x.type), ['IHDR','sRGB','gAMA','cHRM','pHYs','IDAT','IEND']);
  assert.equal(output.length, input.length + 73);
  assert.deepEqual(records[1].data, Buffer.from([0])); assert.equal(records[2].data.readUInt32BE(), 45455);
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => records[3].data.readUInt32BE(i * 4)), [31270,32900,64000,33000,30000,60000,15000,6000]);
  assert.deepEqual(Buffer.concat(records.filter(x => !['sRGB','gAMA','cHRM'].includes(x.type)).map(x => x.whole)), input.subarray(8));
  assert.deepEqual(inflateSync(records.find(x => x.type === 'IDAT')!.data), pixels);
  assert.deepEqual(await bytes(await color.tagSrgbCanvasPng(blob(output))), output);
});

test('normalizes all prior color declarations in fresh sRGB Canvas output, including HDR metadata', async () => {
  const input = png(['iCCP','cICP','sRGB','gAMA','cHRM','mDCV','cLLI'].map(type => chunk(type, Buffer.from([1, 2, 3]))));
  assert.deepEqual(await bytes(await color.tagSrgbCanvasPng(blob(input))), await bytes(await color.tagSrgbCanvasPng(blob(png()))));
});

test('does not read IDAT or the complete encoded image into a JS buffer', async () => {
  const input = blob(png()), reads: [number, number][] = [];
  Object.defineProperty(input, 'arrayBuffer', { value: () => { throw new Error('full read'); } });
  Object.defineProperty(input, 'slice', { value: (start = 0, end = input.size) => {
    const result = Blob.prototype.slice.call(input, start, end);
    const read = result.arrayBuffer.bind(result);
    result.arrayBuffer = () => { reads.push([start, end]); return read(); }; return result;
  } });
  await color.tagSrgbCanvasPng(input);
  assert.ok(reads.every(([a, b]) => b - a <= 33));
  assert.deepEqual(reads, [[0,33],[33,41],[33+idat.length,41+idat.length],[41+idat.length,45+idat.length]]);
});

test('rejects non-sRGB, unavailable and float Canvas attributes rather than guessing a profile', () => {
  for (const attributes of [undefined, {}, { colorSpace: 'display-p3' }, { colorSpace: 'srgb', colorType: 'float16' }]) {
    assert.throws(() => color.assertSrgbCanvas({ getContext: () => attributes && ({ getContextAttributes: () => attributes }) } as any), /sRGB/);
  }
  for (const attributes of [{ colorSpace: 'srgb' }, { colorSpace: 'srgb', colorType: 'unorm8' }])
    color.assertSrgbCanvas({ getContext: () => ({ getContextAttributes: () => attributes }) } as any);
});

test('rejects corrupt headers, unsupported formats, invalid ordering, truncation and trailing data', async () => {
  const changed = (at: number, value: number) => { const b = png(); b[at] = value; return b; };
  const header = (edit: (b: Buffer) => void) => { const b = ihdr(); edit(b); return Buffer.concat([signature, chunk('IHDR', b), idat, end]); };
  const invalid = [changed(0, 0), changed(29, 0), png().subarray(0, 40), Buffer.concat([png(), Buffer.from([0])]),
    header(b => b[8] = 16), header(b => b[9] = 3), header(b => b.writeUInt32BE(16385)), header(b => b.writeUInt32BE(0)),
    header(b => { b.writeUInt32BE(16000); b.writeUInt32BE(8001,4); }), header(b => b[10] = 1),
    png([], [chunk('sRGB', Buffer.from([0]))]), png([chunk('IHDR', ihdr())]), png([chunk('acTL')]),
    Buffer.concat([signature, chunk('IHDR', ihdr()), end]), png([], [chunk('tEXt'), idat]),
    png([chunk('PLTE', Buffer.from([1,2,3])), chunk('gAMA', Buffer.alloc(4))]), png([chunk('ABCD')]),
    Buffer.concat([png().subarray(0, -4), Buffer.alloc(4)])];
  for (const input of invalid) await assert.rejects(color.tagSrgbCanvasPng(blob(input)), /프레임 PNG/);
  await assert.rejects(color.tagSrgbCanvasPng(new Blob([png()], { type: 'image/jpeg' })), /프레임 PNG/);
});

test('validates both maximum frame dimensions and the dimensions returned by the encoder', async () => {
  for (const [width, height] of [[16384, 7000], [16000, 8000]]) {
    const header = ihdr(); header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
    // The IDAT bytes are a small fixture. This check reads the dimensions without inflating IDAT.
    const input = blob(Buffer.concat([signature, chunk('IHDR', header), idat, end]));
    const tagged = await color.tagSrgbCanvasPng(input, undefined, { width, height });
    const records = chunks(await bytes(tagged));
    assert.deepEqual(records[0].data, header);
    assert.deepEqual(records.find(({ type }) => type === 'IDAT')?.whole, idat);
    await assert.rejects(color.tagSrgbCanvasPng(input, undefined, { width, height: height - 1 }), /프레임 PNG/);
  }
});

test('oversized inputs are rejected without reading their data', async () => {
  const input = blob(png());
  Object.defineProperty(input, 'size', { value: 512 * 1024 * 1024 + 1 });
  Object.defineProperty(input, 'slice', { value: () => { throw Error('must not read'); } });
  await assert.rejects(color.tagSrgbCanvasPng(input), /512MiB/);
});

test('abort before or during chunk reads prevents returning an output', async () => {
  const abort = new AbortController(); abort.abort();
  await assert.rejects(color.tagSrgbCanvasPng(blob(png()), abort.signal), { name: 'AbortError' });
  const during = new AbortController(), input = blob(png());
  Object.defineProperty(input, 'slice', { value: (start: number, end: number) => {
    during.abort(); return Blob.prototype.slice.call(input, start, end);
  } });
  await assert.rejects(color.tagSrgbCanvasPng(input, during.signal), { name: 'AbortError' });
});

test('both export engines tag PNG and free the output Canvas before reading encoded headers', async () => {
  for (const engine of ['canvas', 'lightcraft']) {
    const canvas = { width: 2, height: 1, getContext: () => ({ getContextAttributes: () => ({ colorSpace: 'srgb' }) }) };
    const output = blob(png()); let stopped = 0;
    Object.defineProperty(output, 'slice', { value: (start: number, end: number) => {
      assert.deepEqual([canvas.width, canvas.height], [0,0]); return Blob.prototype.slice.call(output, start, end);
    } });
    class Native { async render() { return { canvas }; } stop() { stopped++; } }
    class Pixel { dispose() { stopped++; } }
    const source = readFileSync(new URL('../src/renderExport.ts', import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const deps: Record<string, any> = { './frameExportPreflight': { checkExportPhoto: () => {} },
      './editor': { canvasPrintSourceSize, canvasBlob: async () => output, loadImage: async () => ({}), renderPhoto: async () => ({ canvas }) },
      './nativePhoto': { NativePhotoRenderer: Native }, './pixelClient': { PixelClient: Pixel }, './exportQueue': queue, './latestTask': await import('../src/latestTask.ts'),
      './pixelViewport': { detailSize: () => ({ width: 2, height: 1 }), detailUnavailable: () => '' }, './pngColor': color };
    const api: any = {};
    vm.compileFunction(compiled, ['require','exports'], { filename: 'renderExport.ts' })( (name: string) => deps[name], api);
    const result = await api.renderExport({ engine, src: 'test', edit: { native: {} } }, { format: 'frame-png', quality: 95, maxEdge: 2048 }, new AbortController().signal);
    assert.deepEqual(chunks(await bytes(result.blob)).slice(1,4).map(x => x.type), ['sRGB','gAMA','cHRM']);
    assert.equal(result.width, 2); assert.equal(result.height, 1); assert.equal(stopped, 1);
  }
});
