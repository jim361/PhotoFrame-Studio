import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as protocol from '../src/lightcraftWorkerProtocol.ts';
import * as catalog from '../src/filmCatalog.ts';

test('worker rejects malformed transport before decode and frees each encoded result after transfer', async () => {
  const calls: string[] = [];
  const waiting = new Map<number, (reply: Record<string, any>) => void>();
  let photoFreed = 0, outputFreed = 0, decoded = 0;
  class Photo {
    width = 31; height = 17; source_width = 31; source_height = 17;
    exif_orientation = 1; bit_depth = 16; color_origin = 'IccMatrixTrc'; color_space = 'Srgb';
    constructor(_bytes: Uint8Array) { decoded++; }
    export_encoded(settings: string, options: string) {
      calls.push(settings, options);
      return { width: 31, height: 17, take_bytes: () => new Uint8Array([1, 2, 3]), free: () => { outputFreed++; } };
    }
    free() { photoFreed++; }
    cache_bytes() { return 0; }
  }
  const self: { onmessage?: (event: { data: unknown }) => void; postMessage: (data: Record<string, any>, transfer?: unknown) => void } = {
    postMessage(data) { waiting.get(data.id)?.(data); },
  };
  const dependencies: Record<string, unknown> = {
    '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js': { default: async () => ({ memory: { buffer: new ArrayBuffer(65536) } }), LightCraftPhoto: Photo },
    './lightcraftWorkerProtocol': protocol,
    './filmCatalog.ts': catalog,
  };
  const code = ts.transpileModule(readFileSync(new URL('../src/lightcraftLabWorker.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.compileFunction(code, ['require', 'exports', 'self', 'crypto', 'performance'])((name: string) => {
    assert.ok(name in dependencies, name); return dependencies[name];
  }, {}, self, crypto, performance);
  let id = 0;
  async function send(data: Record<string, unknown>) {
    const next = ++id;
    return new Promise<Record<string, any>>((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(next); reject(new Error('worker reply timed out')); }, 5000);
      waiting.set(next, reply => { clearTimeout(timer); waiting.delete(next); resolve(reply); });
      self.onmessage!({ data: { id: next, key: 'same', settings: 'settings', ...data } });
    });
  }
  for (const data of [
    { kind: 'encoded' }, { kind: 'encoded', encoding: null }, { kind: 'encoded', encoding: { format: 'jpeg', maxEdge: NaN } },
    { kind: 'encoded', maxEdge: 4096, encoding: { format: 'jpeg' } },
    { kind: 'preview', encoding: { format: 'jpeg' } }, { kind: 'png16', encoding: { format: 'png16' } },
  ]) assert.ok((await send(data)).error);
  assert.equal(decoded, 0); assert.equal(calls.length, 0);
  const reply = await send({ kind: 'encoded', buffer: new Uint8Array([7, 8, 9]).buffer, encoding: { format: 'jpeg', maxEdge: 4096, quality: 50 } });
  assert.equal(reply.error, undefined); assert.equal(reply.kind, 'encoded'); assert.equal(reply.width, 31); assert.equal(reply.height, 17);
  assert.deepEqual([...new Uint8Array(reply.buffer)], [1, 2, 3]); assert.equal(reply.cacheBytes, 0);
  assert.deepEqual(calls, ['settings', '{"format":"jpeg","maxEdge":4096,"quality":50}']);
  assert.equal(decoded, 1); assert.equal(outputFreed, 1);
  assert.ok((await send({ kind: 'encoded', encoding: { format: 'tiff16', quality: 95 } })).error);
  const recovered = await send({ kind: 'encoded', encoding: { format: 'tiff16' } });
  assert.equal(recovered.error, undefined); assert.equal(decoded, 1); assert.equal(outputFreed, 2); assert.equal(photoFreed, 0);
});

test('only small bundled previews keep two LUTs and export never applies a previous candidate', async () => {
  const films = catalog.filmCatalog.slice(0, 3);
  const reference = (index: number) => ({ name: films[index].filename, sha256: films[index].sha256, strength: 37 });
  const bytes = films.map(film => readFileSync(new URL(`../public/film-luts/${film.filename}`, import.meta.url)));
  const texts = bytes.map(file => file.toString('utf8'));
  const fetched: number[] = [], freed: number[] = [];
  const live = new Set<Cube>();
  const mockFetch = async (url: URL) => {
    const index = films.findIndex(film => url.pathname === '/film-luts/' + film.filename);
    assert.ok(index >= 0, url.href);
    fetched.push(index);
    return new Response(bytes[index]);
  };
  class Cube {
    readonly index: number;
    constructor(text: string) {
      this.index = texts.indexOf(text);
      assert.ok(this.index >= 0);
      live.add(this);
      assert.ok(live.size <= 2);
    }
    free() { assert.ok(live.delete(this)); freed.push(this.index); }
  }
  const pixel = (tag = 0, strength = 0) => new Uint8Array([tag, strength, 0, 255]);
  class Photo {
    width = 1; height = 1; source_width = 1; source_height = 1;
    exif_orientation = 1; bit_depth = 8; color_origin = 'Srgb'; color_space = 'Srgb';
    render_settings() {
      let value = pixel();
      return {
        apply_external_look: (table: Cube, strength: number) => { assert.ok(live.has(table)); value = pixel(table.index + 1, strength); },
        width: 1, height: 1, take_rgba: () => value, free() {},
      };
    }
    export_encoded() { return { width: 1, height: 1, take_bytes: () => pixel(), free() {} }; }
    export_encoded_external(_settings: string, _encoding: string, table: Cube, strength: number) {
      assert.equal(live.size, 1); assert.ok(live.has(table));
      return { width: 1, height: 1, take_bytes: () => pixel(table.index + 1, strength), free() {} };
    }
    cache_bytes() { return 0; }
  }
  const worker = { location: new URL('http://localhost/assets/worker.js'), onmessage: undefined as undefined | ((event: { data: unknown }) => void),
    postMessage: (_data: { buffer: ArrayBuffer; error?: string }) => {} };
  const modules: Record<string, unknown> = {
    '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js': {
      default: async () => ({ memory: { buffer: new ArrayBuffer(0) } }), CompactJpeg: { open() {} }, ExternalLut: Cube, LightCraftPhoto: Photo,
    },
    './lightcraftWorkerProtocol': protocol,
    './filmCatalog.ts': catalog,
  };
  const code = ts.transpileModule(readFileSync(new URL('../src/lightcraftLabWorker.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.compileFunction(code, ['require', 'exports', 'self', 'crypto', 'performance', 'fetch'])((name: string) => modules[name],
    {}, worker, crypto, performance, mockFetch);
  function send(patch: Record<string, unknown>) {
    return new Promise<{ buffer: ArrayBuffer; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker reply timed out')), 5000);
      worker.postMessage = data => { clearTimeout(timer); resolve(data); };
      worker.onmessage!({ data: { id: 1, kind: 'preview', key: 'same', settings: '{}', ...patch } });
    });
  }
  async function check(patch: Record<string, unknown>, index?: number) {
    const result = await send(patch);
    assert.equal(result.error, undefined);
    assert.deepEqual(new Uint8Array(result.buffer), index === undefined ? pixel() : pixel(index + 1, 37));
  }
  await check({ buffer: new Uint8Array([7, 8, 9]).buffer, cubeLook: reference(0) }, 0);
  await check({ cubeLook: reference(1) }, 1);
  await check({ cubeLook: reference(0) }, 0);
  await check({ cubeLook: reference(2) }, 2);
  assert.deepEqual(fetched, [0, 1, 2]);
  assert.deepEqual(freed, [1]);
  assert.equal(live.size, 2);
  const differentName = { ...reference(0), name: 'manual-copy.cube' };
  assert.match((await send({ cubeLook: differentName })).error!, /연결된 LUT를 찾지 못했습니다/);
  assert.match((await send({ cubeLook: differentName, cubeFile: new File(['bad'], differentName.name) })).error!, /SHA-256/);
  assert.equal(live.size, 0);
  await check({ cubeLook: differentName, cubeFile: new File([bytes[0]], differentName.name) }, 0);
  await check({ cubeLook: reference(1) }, 1);
  await check({ cubeLook: reference(2) }, 2);
  const encoding = { format: 'jpeg', maxEdge: 4096, quality: 95 };
  await check({ kind: 'encoded', encoding, cubeLook: reference(1) }, 1);
  await check({ kind: 'encoded', encoding });
  assert.equal(live.size, 1);
  assert.deepEqual(fetched, [0, 1, 2, 1, 2, 1]);
});
