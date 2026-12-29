import test from 'node:test';
import assert from 'node:assert/strict';
import { frame16Limits, frame16MemoryPlan } from '../src/frame16Resources.ts';
import { composeFrame16Async } from '../src/frame16.ts';
import { renderFrame16 } from '../src/frame16Export.ts';
import { encodeFrame16 } from '../src/frame16Encoding.ts';
import { installCanvas } from './fixtures/frame16Canvas.mjs';

test('the legacy 12MP PNG budget includes both encoded and decoded copies', () => {
  const plan = frame16MemoryPlan(4000, 3000, 4000, 3000, frame16Limits.legacyPngBytes);
  assert.equal(plan.photoBytes, 72_000_000); assert.equal(plan.outputBytes, 72_000_000);
  assert.ok(plan.decorationBytes <= 65536 * 4); assert.ok(plan.peak < frame16Limits.managedBytes);
  assert.equal(plan.stages.decode, 2 * frame16Limits.legacyPngBytes + 144_000_000 + 3000 + 16 * 1024 * 1024);
  for (const bytes of [-1, NaN, Infinity, frame16Limits.legacyPngBytes + 1]) assert.throws(() => frame16MemoryPlan(1, 1, 1, 1, bytes), /80MiB/);
  assert.throws(() => frame16MemoryPlan(4001, 3000, 1, 1, 1), /1,200만/);
});

test('raw 64MP RGB16 composes a 128MP frame under the working budget', () => {
  const plan = frame16MemoryPlan(10_000, 6_400, 16_000, 8_000, 0);
  assert.equal(plan.photoBytes, 384_000_000);
  assert.equal(plan.outputBytes, 768_000_000);
  assert.equal(plan.stages.decode, 0);
  assert.ok(plan.decorationBytes <= frame16Limits.bandPixels * 4);
  assert.ok(plan.peak < 480 * 1024 * 1024);
  assert.ok(plan.peak - plan.photoBytes < 32 * 1024 * 1024);
  assert.throws(() => frame16MemoryPlan(10_001, 6_400, 1, 1, 0), /6400만/);
  assert.throws(() => frame16MemoryPlan(12_289, 1, 1, 1, 0), /12288px/);
  assert.throws(() => frame16MemoryPlan(1, 1, 16_001, 8_000, 0), /12800만/);
  assert.throws(() => frame16MemoryPlan(1, 1, 16_385, 1, 0), /16384px/);
});

test('cooperative composition reads bounded bands, preserves U16 samples and stops before the next band', async () => {
  const photo = { width: 256, height: 256, colorSpace: 'srgb' as const,
    samples: Uint16Array.from({ length: 256 * 256 * 3 }, (_, i) => i % 65536) };
  const layout = { width: 258, height: 258, drawRect: { x: 1, y: 1, width: 256, height: 256 }, photoWindow: { x: 1, y: 1, width: 256, height: 256 } };
  const bands: number[] = [], before = photo.samples.slice();
  const result = await composeFrame16Async(photo, layout, '#ffffff', (_y, rows) => {
    bands.push(rows); return new Uint8ClampedArray(258 * rows * 4);
  });
  assert.ok(bands.length >= 2); assert.ok(bands.every(rows => rows * 258 <= frame16Limits.bandPixels));
  for (let y = 0; y < 256; y++) assert.deepEqual(result.samples.subarray(((y + 1) * 258 + 1) * 3, ((y + 1) * 258 + 257) * 3), before.subarray(y * 256 * 3, (y + 1) * 256 * 3));
  const controller = new AbortController(); let reads = 0;
  await assert.rejects(composeFrame16Async(photo, layout, '#ffffff', (_y, rows) => {
    reads++; setTimeout(() => controller.abort(), 0); return new Uint8ClampedArray(258 * rows * 4);
  }, controller.signal), { name: 'AbortError' });
  assert.equal(reads, 1); assert.deepEqual(photo.samples, before);
});

test('abort during font wait rejects promptly and does not allocate a late decoration canvas', async () => {
  installCanvas(); let finish!: (fonts: FontFaceSet) => void, allocated = 0;
  const pending = new Promise<FontFaceSet>(resolve => { finish = resolve; });
  Object.defineProperty(document.fonts, 'ready', { configurable: true, value: pending });
  const create = document.createElement;
  document.createElement = ((...args: any[]) => { allocated++; return (create as any)(...args); }) as typeof create;
  const controller = new AbortController();
  const output = renderFrame16({ width: 8, height: 4, colorSpace: 'srgb', samples: new Uint16Array(96) },
    { frame: 'gallery', frameWidth: 6, caption: '빛', frameDesign: { logo: 'none' } }, undefined,
    { format: 'frame-png16' }, controller.signal);
  controller.abort(); await assert.rejects(output, { name: 'AbortError' });
  finish(document.fonts); await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(allocated, 0);
});

test('TIFF conversion yields to cancellation and never modifies input samples', async () => {
  const image = { width: 256, height: 257, samples: Uint16Array.from({ length: 256 * 257 * 3 }, (_, i) => i % 65536) };
  const original = image.samples.slice(), controller = new AbortController();
  const pending = encodeFrame16(image, 'frame-tiff16', undefined, controller.signal);
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(pending, { name: 'AbortError' }); assert.deepEqual(image.samples, original);
});
