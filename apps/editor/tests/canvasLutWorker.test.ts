import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import init from '../../../packages/canvas-lut/pkg/canvas_lut.js';
import { initialEdit } from '../src/editor.ts';
import { applyFilmLook, filmLookOptions } from '../src/filmLook.ts';
import type { FilmLookId } from '../src/filmLook.ts';
import { histogram, showClipping } from '../src/histogram.ts';
import { processPixels } from '../src/pixelPipeline.ts';

test('legacy Canvas worker matches the six frozen looks, alpha, histograms and clipping across WASM bands', async t => {
  await init({ module_or_path: await readFile(new URL('../../../packages/canvas-lut/pkg/canvas_lut_bg.wasm', import.meta.url)) });
  const worker = { onmessage: async (_event: unknown) => {}, postMessage: (_data: unknown) => {} };
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', { configurable: true, value: worker });
  t.after(() => { if (prior) Object.defineProperty(globalThis, 'self', prior); else Reflect.deleteProperty(globalThis, 'self'); });
  await import('../src/pixelWorker.ts');
  for (const id of Object.keys(filmLookOptions) as FilmLookId[]) {
    for (const strength of [0, 37, 100]) {
      const width = 521, height = strength === 37 && id === 'silver-noir-v1' ? 507 : 3;
      const source = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => (i * 73 + (i >>> 7)) & 255);
      const edit = { ...initialEdit, brightness: 7, filmLook: { id, strength } };
      const expected = processPixels(source.slice(), width, height, edit);
      await applyFilmLook(expected.data, 4, edit.filmLook);
      const expectedHistogram = histogram(expected.data);
      showClipping(expected.data);
      const reply = new Promise<any>(resolve => { worker.postMessage = resolve; });
      await worker.onmessage({ data: { id: 1, width, height, buffer: source.buffer, edit, before: false, clipping: true } });
      const actual = await reply;
      assert.equal(actual.error, undefined);
      assert.deepEqual(new Uint8ClampedArray(actual.buffer), expected.data, id + ' ' + strength);
      assert.deepEqual(actual.histogram, expectedHistogram);
      assert.deepEqual(actual.preLookHistogram, strength ? expected.histogram : undefined);
    }
  }
});
