import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

// No engine rebuild, browser, app state, network, or product source imports.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const [manifestPath, destination, pkgArgument, originalManifestPath] = process.argv.slice(2);
if (!manifestPath || !destination) throw new Error('Usage: node tools/photo-quality/render.mjs manifest.json NEW_OUTPUT_DIR [PKG_DIRECTORY] [ORIGINAL_MANIFEST]');
const jobs = JSON.parse(await readFile(manifestPath, 'utf8'));
const out = resolve(destination);
const inside = relative(resolve(root, 'work/photo-quality'), out);
if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error('Outputs must be inside work/photo-quality');
await mkdir(out, { recursive: false });
const sha = b => createHash('sha256').update(b).digest('hex');
const pkg = resolve(root, pkgArgument ?? 'packages/lightcraft-bridge/pkg');
const { default: init, LightCraftPhoto } = await import(pathToFileURL(resolve(pkg, 'lightcraft_bridge.js')).href);
const wasmPath = resolve(pkg, 'lightcraft_bridge_bg.wasm');
const pkgFiles = ['lightcraft_bridge.js', 'lightcraft_bridge.d.ts', 'lightcraft_bridge_bg.wasm', 'lightcraft_bridge_bg.wasm.d.ts'];
const pkgSha256 = {};
for (const file of pkgFiles) pkgSha256[file] = sha(await readFile(resolve(pkg, file)));
const wasmBytes = await readFile(wasmPath), wasmSha256 = sha(wasmBytes);
await init({ module_or_path: wasmBytes });
const schema = JSON.parse(await readFile(resolve(root, 'packages/lightcraft-bridge/control-schema.json'), 'utf8'));
const results = [];
for (const job of jobs) {
  if (!/^[a-z0-9-]+$/.test(job.id)) throw new Error('Invalid job ID');
  const source = resolve(root, job.path), input = await readFile(source), before = sha(input);
  if (input.length > 20 * 1024 * 1024) throw new Error('Baseline policy: input >20MiB');
  const photo = new LightCraftPhoto(input);
  try {
    if (photo.width > 2048 || photo.height > 2048 || photo.width * photo.height > 4_000_000) {
      throw new Error('Use an explicitly prepared <=2048/4MP fixture; this probe never silently resizes');
    }
    const metadata = { width: photo.width, height: photo.height, bitDepth: photo.bit_depth,
      colorOrigin: photo.color_origin, colorSpace: photo.color_space, orientation: photo.exif_orientation };
    for (const ev of [0, 1]) {
      const settings = { format: 'photoframe-lightcraft', version: 1, revision: schema.revision,
        process: 2, controls: ev ? { 'light.exposure': ev } : {} };
      const json = JSON.stringify(settings), prefix = `${job.id}-ev${ev}`;
      const start = performance.now(), frame = photo.render_settings(json, photo.width, photo.height);
      let rgba;
      try {
        if (frame.width !== photo.width || frame.height !== photo.height) throw new Error('Unexpected resize');
        rgba = frame.take_rgba();
      } finally { frame.free(); }
      const renderMs = performance.now() - start;
      const png16 = photo.export_png16(json, photo.width, photo.height);
      await writeFile(resolve(out, prefix + '.rgba'), rgba, { flag: 'wx' });
      await writeFile(resolve(out, prefix + '-u16.png'), png16, { flag: 'wx' });
      results.push({ id: job.id, source: job.path, inputSha256: before, ...metadata, ev, settings,
        renderMs, rgbaSha256: sha(rgba), png16Sha256: sha(png16) });
    }
    if (sha(input) !== before || sha(await readFile(source)) !== before) throw new Error('Input changed');
  } finally { photo.free(); }
}

if (originalManifestPath) {
  if (typeof LightCraftPhoto.prototype.export_png16_original !== 'function') throw new Error('Selected pkg has no original U16 API');
  const originalJobs = JSON.parse(await readFile(originalManifestPath, 'utf8'));
  const originalResults = [];
  let recovery;
  for (const job of originalJobs) {
    if (!/^[a-z0-9-]+$/.test(job.id)) throw new Error('Invalid original job ID');
    const source = resolve(root, job.path), input = await readFile(source), inputSha256 = sha(input);
    if (inputSha256 !== job.sha256) throw new Error('Original source SHA differs: ' + job.id);
    const photo = new LightCraftPhoto(input);
    try {
      const metadata = { width: photo.width, height: photo.height,
        sourceWidth: photo.source_width, sourceHeight: photo.source_height,
        sourceBitDepth: photo.bit_depth, colorOrigin: photo.color_origin,
        colorSpace: photo.color_space, orientation: photo.exif_orientation };
      for (const ev of [0, 1]) {
        const settings = { format: 'photoframe-lightcraft', version: 1, revision: schema.revision,
          process: 2, controls: ev ? { 'light.exposure': ev } : {} };
        const json = JSON.stringify(settings), prefix = `original-${job.id}-ev${ev}`;
        const frame = photo.render_settings(json, 8192, 8192);
        let rgba;
        try {
          if (frame.width !== photo.width || frame.height !== photo.height) throw new Error('8192 render resized original');
          rgba = frame.take_rgba();
        } finally { frame.free(); }
        const png16 = photo.export_png16_original(json), cacheAfterExport = photo.cache_bytes();
        const legacy = photo.export_png16(json, 2048, 2048);
        await writeFile(resolve(out, prefix + '.rgba'), rgba, { flag: 'wx' });
        await writeFile(resolve(out, prefix + '-u16.png'), png16, { flag: 'wx' });
        await writeFile(resolve(out, prefix + '-legacy-u16.png'), legacy, { flag: 'wx' });
        originalResults.push({ id: job.id, source: job.path, inputSha256, ...metadata, ev, settings,
          renderBox: [8192, 8192], rgbaSha256: sha(rgba), png16Sha256: sha(png16),
          legacyPng16Sha256: sha(legacy), cacheAfterExport });
        if (!recovery) {
          const warm = photo.render_settings(json, 8192, 8192);
          warm.free();
          const cacheBeforeInvalid = photo.cache_bytes();
          let rejected = false, error = '';
          const invalid = { ...settings, controls: { 'light.exposure': 6 } };
          try { photo.export_png16_original(JSON.stringify(invalid)); }
          catch (cause) { rejected = true; error = String(cause); }
          const cacheAfterInvalid = photo.cache_bytes();
          const recovered = photo.export_png16_original(json), cacheAfterRecovery = photo.cache_bytes();
          recovery = { id: job.id, ev, invalidSettings: invalid, rejected, error, cacheBeforeInvalid,
            cacheAfterInvalid, cacheAfterRecovery, expectedPng16Sha256: sha(png16), recoveredPng16Sha256: sha(recovered) };
          await writeFile(resolve(out, prefix + '-recovered-u16.png'), recovered, { flag: 'wx' });
          if (!rejected || cacheBeforeInvalid <= 0 || cacheAfterInvalid !== 0 ||
              cacheAfterRecovery !== 0 || sha(recovered) !== sha(png16)) {
            await writeFile(resolve(out, 'original-u16-failure.json'), JSON.stringify(recovery, null, 2), { flag: 'wx' });
            throw new Error('Original U16 invalid-setting/cache/recovery check failed');
          }
        }
      }
      if (sha(input) !== inputSha256 || sha(await readFile(source)) !== inputSha256) throw new Error('Original changed');
    } finally { photo.free(); }
  }
  await writeFile(resolve(out, 'original-u16-engine.json'), JSON.stringify({ results: originalResults, recovery }, null, 2), { flag: 'wx' });
}

for (const file of pkgFiles) {
  if (sha(await readFile(resolve(pkg, file))) !== pkgSha256[file]) throw new Error('pkg changed during measurement: ' + file);
}
await writeFile(resolve(out, 'engine.json'), JSON.stringify({ wasmSha256, pkgSha256, pkgPath: relative(root, pkg), results }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ wasmSha256, jobs: jobs.length, output: out }));
