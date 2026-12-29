import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { bundledFilmData } from '../../apps/editor/src/filmCatalogData.ts';
import { isFilmLookId } from '../../apps/editor/src/filmLook.ts';
import init, { ExternalLut, LightCraftPhoto } from '../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { rgbPng } from '../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const { values, positionals: [input, output, ...ids] } = parseArgs({ allowPositionals: true,
  options: { strength: { type: 'string', default: '100' } } });
const strength = Number(values.strength);
assert.ok(/^\d{1,3}$/.test(values.strength) && strength <= 100, 'Strength must be an integer from 0 to 100');
assert.ok(input && output && /^(?:\.jpe?g|\.png)$/i.test(extname(input)),
  'Usage: node --experimental-strip-types render-film-proof.mjs <photo.jpg|photo.png> <new-output-dir> [film-id|file.cube ...] [--strength 0–100]');
const films = ids.length ? [...new Set(ids)].map(id => {
  if (extname(id).toLowerCase() === '.cube') return { id: basename(id, extname(id)), cubePath: id };
  const film = bundledFilmData.find(row => row.id === id);
  assert.ok(film || isFilmLookId(id), `Unknown film or creative look: ${id}`);
  return film ?? { id };
}) : bundledFilmData;
assert.ok(films.every(film => film.id !== 'neutral') && new Set(films.map(film => film.id)).size === films.length,
  'Proof image names must be distinct');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const bridge = new URL('../../packages/lightcraft-bridge/', import.meta.url);
const lutDir = new URL('../../apps/editor/public/film-luts/', import.meta.url);
const wasm = await readFile(new URL('pkg/lightcraft_bridge_bg.wasm', bridge));
const sums = await readFile(new URL('pkg/SHA256SUMS', bridge), 'utf8');
assert.ok(sums.split(/\r?\n/).includes(`${hash(wasm)}  lightcraft_bridge_bg.wasm`));
const { revision, process: pipeline } = JSON.parse(await readFile(new URL('control-schema.json', bridge), 'utf8'));
const settings = { format: 'photoframe-lightcraft', version: 2, revision, process: pipeline, controls: {} };
const source = await readFile(input);
await init({ module_or_path: wasm });
const photo = new LightCraftPhoto(source);
try {
  await mkdir(output);
  const { width, height } = photo;
  const outputs = [];
  for (const film of [undefined, ...films]) {
    const frame = photo.render_settings(JSON.stringify(settings), width, height);
    try {
      assert.deepEqual([frame.width, frame.height], [width, height]);
      let lutSha256;
      if (film?.filename || film?.cubePath) {
        const cube = await readFile(film.cubePath ?? new URL(film.filename, lutDir));
        lutSha256 = hash(cube);
        if (film.sha256) assert.equal(lutSha256, film.sha256, film.filename);
        const lut = new ExternalLut(cube.toString('utf8'));
        try { frame.apply_external_look(lut, strength); } finally { lut.free(); }
      } else if (film) frame.apply_look(JSON.stringify({ id: film.id, strength }));
      const rgba = frame.take_rgba();
      for (let i = 3; i < rgba.length; i += 4) assert.equal(rgba[i], 255);
      const png = rgbPng(width, height, 8, (x, y) => {
        const i = 4 * (y * width + x);
        return rgba.subarray(i, i + 3);
      });
      const filename = `${film?.id ?? 'neutral'}.png`;
      await writeFile(join(output, filename), png, { flag: 'wx' });
      outputs.push({ filename, sha256: hash(png), lutSha256 });
    } finally { frame.free(); }
  }
  const manifest = { sourceSha256: hash(source), sourceColorOrigin: photo.color_origin, width, height, settings,
    colorSpace: 'sRGB', bits: 8, strength, wasmSha256: hash(wasm), outputs };
  await writeFile(join(output, 'render-results.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  console.log(`Saved ${outputs.length} sRGB PNG files at ${width}×${height}.`);
} finally { photo.free(); }
