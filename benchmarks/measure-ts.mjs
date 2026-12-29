import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { loadFilmLookKernel } from './fixtures/film-look-source.mjs';

function readPpm(path) {
  const file = readFileSync(path);
  const newline = file.indexOf(10);
  const endDimensions = file.indexOf(10, newline + 1);
  const endHeader = file.indexOf(10, endDimensions + 1);
  assert.equal(file.toString('ascii', 0, newline), 'P6');
  assert.equal(file.toString('ascii', endDimensions + 1, endHeader), '255');
  const [width, height] = file.toString('ascii', newline + 1, endDimensions).split(' ').map(Number);
  const pixels = file.subarray(endHeader + 1);
  assert.equal(pixels.length, width * height * 3);
  return { width, height, pixels };
}

// Generated benchmark cubes use the default domain. The TS product kernel has
// no arbitrary domain or .cube support, so the harness only supplies the table.
function readTable(path, size) {
  const table = new Float32Array(size ** 3 * 3);
  let count = 0;
  let declared = 0;
  for (const original of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = original.split('#', 1)[0].trim();
    if (!line || line.startsWith('TITLE ')) continue;
    const [first, ...rest] = line.split(/\s+/);
    if (first === 'LUT_3D_SIZE') {
      declared = Number(rest[0]);
    } else if (first === 'DOMAIN_MIN' || first === 'DOMAIN_MAX') {
      const expected = first === 'DOMAIN_MIN' ? 0 : 1;
      assert.deepEqual(rest.map(Number), [expected, expected, expected]);
    } else {
      const values = [first, ...rest].map(Number);
      assert(values.length === 3 && values.every(Number.isFinite) && count + 3 <= table.length);
      table.set(values, count);
      count += 3;
    }
  }
  assert.equal(declared, size);
  assert.equal(count, table.length);
  return table;
}

const [image, cube, sizeArg, warmupArg, runsArg] = process.argv.slice(2);
const size = Number(sizeArg), warmup = Number(warmupArg), runs = Number(runsArg);
const { width, height, pixels: original } = readPpm(image);
const { applyFilmLook, setTable, gold200 } = await loadFilmLookKernel(size);
setTable(gold200, readTable(cube, size));
const pixels = new Uint8Array(original.length);
const milliseconds = [];
for (let i = 0; i < warmup + runs; i++) {
  pixels.set(original);
  const start = performance.now();
  await applyFilmLook(pixels, 3, { id: gold200, strength: 100 });
  if (i >= warmup) milliseconds.push(performance.now() - start);
}
process.stdout.write(JSON.stringify({ width, height, milliseconds }) + '\n');
const input = createInterface({ input: process.stdin });
const [request] = await once(input, 'line');
input.close();
assert.equal(request, 'pixels');
await new Promise((resolve, reject) =>
  process.stdout.write(pixels, error => error ? reject(error) : resolve()));
