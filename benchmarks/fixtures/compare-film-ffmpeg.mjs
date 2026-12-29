import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bundledFilmData } from '../../apps/editor/src/filmCatalogData.ts';
import init, { ExternalLut, LightCraftPhoto } from '../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { readRgb16, rgbPng } from '../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const repo = new URL('../../', import.meta.url);
const work = new URL('work/competitive-20261204/', repo);
const results = new URL('ffmpeg-results/', work);
const ffmpeg = new URL('ffmpeg/ffmpeg-9.1-essentials_build/bin/ffmpeg.exe', work);
const archiveName = 'ffmpeg-9.1-essentials_build.zip';
const archiveSha256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';
const archiveUrl = `https://www.gyan.dev/ffmpeg/builds/packages/${archiveName}`;
const lutDir = new URL('apps/editor/public/film-luts/', repo);
const bridgeDir = new URL('packages/lightcraft-bridge/', repo);
const fixtureDir = new URL('benchmarks/fixtures/', repo);
const ffmpegSource = 'https://github.com/FFmpeg/FFmpeg/blob/n9.1/libavfilter/vf_lut3d.c';
const [, , mode = '--accuracy', ...extra] = process.argv;
assert.ok(extra.length === 0 && ['--accuracy', '--timing'].includes(mode), 'Usage: node compare-film-ffmpeg.mjs [--accuracy|--timing]');
const stage = mode.slice(2);
const startedAt = new Date().toISOString();
const log = new URL(`${stage}.log`, results);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const [width, height] = [271, 263];
const pixels = width * height;
const size = 33;
const steps = size - 1;
const strength = 100;
const filterThreads = 1;

async function hashFile(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

function run(args, input) {
  const start = performance.now();
  const result = spawnSync(fileURLToPath(ffmpeg), args, {
    cwd: fileURLToPath(lutDir), input, windowsHide: true, timeout: 120_000, maxBuffer: 4 << 20,
  });
  return { ...result, wallMs: performance.now() - start, stderr: result.stderr?.toString() ?? '' };
}

async function checkedRun(label, args, input) {
  const result = run(args, input);
  await appendFile(log, `\n${label}\n${JSON.stringify(args)}\n${result.stderr}`);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${label}: ${result.stderr}`);
  return result;
}

function filter(pixelFormat, filename) {
  return [`format=pix_fmts=${pixelFormat}`, filename && `lut3d=file=${filename}:interp=trilinear`]
    .filter(Boolean).join(',');
}

const ffmpegFlags = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'verbose', '-noauto_conversion_filters',
  '-filter_threads', String(filterThreads)];

async function ffmpegRgb(input, pixelFormat, filename) {
  const args = [...ffmpegFlags, '-f', 'rawvideo', '-pixel_format', pixelFormat,
    '-video_size', `${width}x${height}`, '-framerate', '1', '-i', 'pipe:0',
    '-vf', filter(pixelFormat, filename), '-frames:v', '1', '-c:v', 'rawvideo', '-threads:v', '1',
    '-pix_fmt', pixelFormat, '-f', 'rawvideo', 'pipe:1'];
  const { stdout } = await checkedRun(`${pixelFormat} ${filename ?? 'passthrough'}`, args, input);
  assert.equal(stdout.length, input.length, 'one packed RGB result frame');
  return stdout;
}

function sourceRgb(x, y) {
  const i = y * width + x;
  if (i < 256) return [i * 257, i * 257, i * 257];
  if (i < 264) return [1, 2, 4].map(mask => ((i - 256) & mask) ? 65535 : 0);
  const gridIndex = i - 264;
  if (gridIndex < steps ** 3) {
    return [1, steps, steps ** 2].map(stride => Math.round(((Math.floor(gridIndex / stride) % steps + .5) / steps) * 65535));
  }
  return [(x * 1091 + y * 107) & 65535, (x * 751 + y * 1451) & 65535, (x * 2411 + y * 391) & 65535];
}

function packRgb(samples, bits) {
  if (bits === 8) return Buffer.from(samples);
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) out.writeUInt16LE(samples[i], i * 2);
  return out;
}

function deltaStats(reference, actual) {
  assert.equal(reference.length, actual.length);
  const channels = Array.from({ length: 3 }, () => ({}));
  let absSum = 0, squareSum = 0, maxAbs = 0, unequal = 0;
  for (let i = 0; i < reference.length; i++) {
    const delta = actual[i] - reference[i];
    const hist = channels[i % 3];
    hist[delta] = (hist[delta] ?? 0) + 1;
    absSum += Math.abs(delta);
    squareSum += delta ** 2;
    maxAbs = Math.max(maxAbs, Math.abs(delta));
    unequal += Number(delta !== 0);
  }
  const samples = reference.length;
  const [r, g, b] = channels;
  return { samples, unequal, equal: samples - unequal, maxAbs, mae: absSum / samples,
    rmse: Math.sqrt(squareSum / samples), signedCountsByChannel: { r, g, b } };
}

function rgbFromRgba(rgba) {
  assert.equal(rgba.length, pixels * 4);
  const rgb = new Uint8Array(pixels * 3);
  for (let i = 0, p = 0; i < rgba.length; i += 4, p += 3) {
    rgb.set(rgba.subarray(i, i + 3), p);
    assert.equal(rgba[i + 3], 255, 'opaque preview');
  }
  return rgb;
}

function cubeTable(cube) {
  const lines = cube.trimEnd().split(/\r?\n/);
  assert.deepEqual(lines.slice(2, 5), ['LUT_3D_SIZE 33', 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0']);
  const table = Float32Array.from(lines.slice(5).join(' ').split(' '), Number);
  assert.equal(table.length, size ** 3 * 3);
  assert.ok(table.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  return table;
}

function quantizationCheck(input, lightcraft, ffmpegOutput, table, max) {
  const { fround: f32 } = Math;
  const lerpF32 = (a, b, t) => f32(a + f32(f32(b - a) * t));
  const clamp = value => Math.max(0, Math.min(max, value));
  const expected = { float64Nearest: 0, float64Truncate: 0, float32Truncate: 0,
    float32ChangesTruncationPrediction: 0, firstFloat32TruncationChanges: [] };
  for (let i = 0; i < input.length; i += 3) {
    const codes = input.subarray(i, i + 3);
    const pos = Array.from(codes, code => code * (steps / max));
    const pos32 = Array.from(codes, code => Math.min(steps, f32(f32(code * f32(1 / max)) * steps)));
    const lower = pos.map(Math.floor), lower32 = pos32.map(Math.floor);
    const upper = lower.map(value => Math.min(steps, value + 1));
    const upper32 = lower32.map(value => Math.min(steps, value + 1));
    const frac = pos.map((value, axis) => value - lower[axis]);
    const frac32 = pos32.map((value, axis) => f32(value - lower32[axis]));
    for (let c = 0; c < 3; c++) {
      const at = (r, g, b) => table[3 * (r + size * (g + size * b)) + c];
      let weighted = 0;
      for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) {
        const weight = (r ? frac[0] : 1 - frac[0]) * (g ? frac[1] : 1 - frac[1]) * (b ? frac[2] : 1 - frac[2]);
        weighted += weight * at(r ? upper[0] : lower[0], g ? upper[1] : lower[1], b ? upper[2] : lower[2]);
      }
      const [r0, g0, b0] = lower32, [r1, g1, b1] = upper32, [dr, dg, db] = frac32;
      const row = (g, b) => lerpF32(at(r0, g, b), at(r1, g, b), dr);
      const near = lerpF32(row(g0, b0), row(g1, b0), dg);
      const far = lerpF32(row(g0, b1), row(g1, b1), dg);
      const code64 = clamp(weighted * max);
      const code32 = clamp(f32(lerpF32(near, far, db) * max));
      const nearest64 = Math.round(code64), trunc64 = Math.trunc(code64), trunc32 = Math.trunc(code32);
      expected.float64Nearest += Number(lightcraft[i + c] === nearest64);
      expected.float64Truncate += Number(ffmpegOutput[i + c] === trunc64);
      expected.float32Truncate += Number(ffmpegOutput[i + c] === trunc32);
      if (trunc32 !== trunc64) {
        expected.float32ChangesTruncationPrediction++;
        if (expected.firstFloat32TruncationChanges.length < 3) {
          expected.firstFloat32TruncationChanges.push({ pixel: i / 3, input: Array.from(codes), channel: 'RGB'[c],
            code64, code32, lightcraft: lightcraft[i + c], ffmpeg: ffmpegOutput[i + c] });
        }
      }
    }
  }
  return expected;
}

async function verify(file, manifestHash) {
  const bytes = await readFile(file);
  assert.equal(hash(bytes), manifestHash, fileURLToPath(file));
  return bytes;
}

async function accuracy() {
  const names = (await readdir(lutDir)).filter(name => name.endsWith('.cube')).sort();
  assert.deepEqual(names, bundledFilmData.map(row => row.filename).sort());
  const pkg = new URL('pkg/', bridgeDir);
  const manifest = await readFile(new URL('SHA256SUMS', pkg), 'utf8');
  const pin = name => manifest.split(/\r?\n/).find(line => line.endsWith(`  ${name}`))?.split(' ')[0];
  const wasmName = 'lightcraft_bridge_bg.wasm', glueName = 'lightcraft_bridge.js';
  const wasm = await verify(new URL(wasmName, pkg), pin(wasmName));
  await verify(new URL(glueName, pkg), pin(glueName));
  const { revision, process: pipeline } = JSON.parse(await readFile(new URL('control-schema.json', bridgeDir), 'utf8'));
  await init({ module_or_path: wasm });
  const settings = JSON.stringify({ format: 'photoframe-lightcraft', version: 2, revision, process: pipeline, controls: {} });
  const source = rgbPng(width, height, 16, sourceRgb);
  const sourceSamples = readRgb16(source).samples;
  assert.deepEqual(Array.from(sourceSamples.subarray(256 * 3, 264 * 3)),
    [0, 0, 0, 65535, 0, 0, 0, 65535, 0, 65535, 65535, 0, 0, 0, 65535, 65535, 0, 65535, 0, 65535, 65535, 65535, 65535, 65535]);
  const photo = new LightCraftPhoto(source);
  function render(bits, lut) {
    const frame = bits === 8 ? photo.render_settings(settings, width, height) : lut
      ? photo.export_rgb16_external(settings, width, lut, strength) : photo.export_rgb16(settings, width, '');
    try {
      assert.deepEqual([frame.width, frame.height], [width, height]);
      if (bits === 16) return frame.take_samples();
      if (lut) frame.apply_external_look(lut, strength);
      return rgbFromRgba(frame.take_rgba());
    } finally { frame.free(); }
  }
  try {
    const formats = [[8, 'rgb24'], [16, 'rgb48le']];
    const inputs = [];
    for (const [bits, pixelFormat] of formats) {
      const samples = render(bits);
      const packed = packRgb(samples, bits);
      const passthrough = await ffmpegRgb(packed, pixelFormat);
      assert.deepEqual(passthrough, packed, pixelFormat + ' FFmpeg passthrough');
      const originalAtDepth = bits === 16 ? sourceSamples : Uint8Array.from(sourceSamples, code => Math.round(code / 257));
      inputs.push({ bits, pixelFormat, samples, packed, passthroughSha256: hash(passthrough),
        sourceToPreLut: deltaStats(originalAtDepth, samples) });
    }
    const cubes = [];
    for (const { id, filename, sha256 } of bundledFilmData) {
      const bytes = await verify(new URL(filename, lutDir), sha256);
      const cube = bytes.toString('utf8');
      const table = cubeTable(cube);
      const lut = new ExternalLut(cube);
      const comparisons = [];
      try {
        for (const { bits, pixelFormat, samples, packed } of inputs) {
          const lightcraft = render(bits, lut);
          const lightcraftBytes = packRgb(lightcraft, bits);
          const ffmpegBytes = await ffmpegRgb(packed, pixelFormat, filename);
          const ffmpegOutput = bits === 8 ? ffmpegBytes
            : Uint16Array.from({ length: samples.length }, (_, index) => ffmpegBytes.readUInt16LE(index * 2));
          assert.equal(lightcraft.length, pixels * 3);
          assert.ok(!lightcraftBytes.equals(packed) && !ffmpegBytes.equals(packed), `${id} ${bits}-bit LUT changes the input`);
          const difference = deltaStats(lightcraft, ffmpegOutput);
          const quantizationMatches = quantizationCheck(samples, lightcraft, ffmpegOutput, table, 2 ** bits - 1);
          comparisons.push({ bits, pixelFormat, outputBytes: ffmpegBytes.length, lightcraftSha256: hash(lightcraftBytes),
            ffmpegSha256: hash(ffmpegBytes), difference, quantizationMatches });
          console.log(`${id} ${pixelFormat}: max ${difference.maxAbs}, unequal ${difference.unequal}/${difference.samples}, ` +
            `F64 nearest ${quantizationMatches.float64Nearest}, F64 truncate ${quantizationMatches.float64Truncate}, ` +
            `F32 truncate ${quantizationMatches.float32Truncate}`);
        }
      } finally { lut.free(); }
      cubes.push({ id, filename, sha256, comparisons });
    }
    return {
      width, height, pixels, lut: { size, domain: [0, 1], interpolation: 'trilinear', strength },
      source: { definition: 'RGB16 PNG; 256 grays, 8 RGB corners, all 32³ cell centers, then procedural mixed RGB',
        pngSha256: hash(source), samplesSha256Rgb48le: hash(packRgb(sourceSamples, 16)) },
      conditions: { settings: JSON.parse(settings), lightcraft8: 'render_settings → apply_external_look; RGB extracted from opaque RGBA',
        lightcraft16: 'export_rgb16_external', ffmpegInput: 'LightCraft neutral pre-LUT RGB at the same bit depth',
        ffmpegOutput: 'packed rawvideo on stdout; no automatic conversion filters; no YUV or ICC transform', filterThreads,
        hashBytes: 'row-major packed RGB24 or RGB48LE with no headers or padding',
        errorSign: 'FFmpeg minus LightCraft, integer RGB codes', sourceToPreLutSign: 'LightCraft pre-LUT minus fixture code' },
      lightcraft: { revision, pipeline, wasmSha256: hash(wasm), glueSha256: pin(glueName) },
      inputs: inputs.map(({ bits, pixelFormat, packed, passthroughSha256, sourceToPreLut }) => ({
        bits, pixelFormat, preLutSha256: hash(packed), passthroughSha256, sourceToPreLut,
      })),
      quantizationReference: { ffmpegSource, lightcraftSource: 'packages/lut-core/src/lib.rs',
        details: 'Matches are sample counts out of difference.samples. Float64 nearest uses independent eight-corner weights and Float32 LUT nodes; Float64 truncate isolates the quantizer; Float32 truncate models FFmpeg packed C arithmetic without fused multiply-add.' },
      cubes,
    };
  } finally { photo.free(); }
}

function timingStats(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return { p50: sorted[Math.ceil(sorted.length * .5) - 1], p95: sorted[Math.ceil(sorted.length * .95) - 1] };
}

async function timing() {
  const warmups = 2, repetitions = 7, pixelFormat = 'rgb24';
  const { filename, sha256 } = bundledFilmData.find(row => row.id === 'kodak-aerochrome-iii-1443-v1');
  await verify(new URL(filename, lutDir), sha256);
  const manifest = JSON.parse(await readFile(new URL('golden-manifest.json', fixtureDir), 'utf8'));
  const fixtures = [];
  for (const [mp, w, h] of [[12, 4000, 3000], [24, 6000, 4000]]) {
    const name = `gradient-${mp}mp.ppm`;
    const file = new URL(`generated/${name}`, fixtureDir);
    const bytes = await verify(file, manifest.files[name].sha256);
    const header = Buffer.from(`P6\n${w} ${h}\n255\n`);
    assert.deepEqual(bytes.subarray(0, header.length), header);
    assert.equal(bytes.length, header.length + w * h * 3);
    const runs = { formatOnly: [], lut3d: [] };
    for (let i = 0; i < warmups + repetitions; i++) {
      const methods = i % 2 === 0 ? ['formatOnly', 'lut3d'] : ['lut3d', 'formatOnly'];
      for (const method of methods) {
        const args = [...ffmpegFlags, '-benchmark', '-f', 'image2', '-c:v', 'ppm', '-threads:v', '1',
          '-framerate', '1', '-i', fileURLToPath(file), '-vf', filter(pixelFormat, method === 'lut3d' ? filename : undefined),
          '-frames:v', '1', '-c:v', 'wrapped_avframe', '-pix_fmt', pixelFormat, '-f', 'null', '-'];
        const warmup = i < warmups;
        const { stdout, stderr, wallMs } = await checkedRun(`${mp}MP ${method} ${warmup ? 'warmup' : 'sample'} ${i + 1}`, args);
        assert.equal(stdout.length, 0);
        const match = stderr.match(/bench:\s+utime=([\d.]+)s stime=([\d.]+)s rtime=([\d.]+)s/);
        assert.ok(match, 'FFmpeg benchmark line');
        const [, user, system, real] = match.map(Number);
        runs[method].push({ warmup, wallMs, ffmpegRealMs: real * 1000, ffmpegUserMs: user * 1000, ffmpegSystemMs: system * 1000 });
      }
    }
    const summary = Object.fromEntries(Object.entries(runs).map(([method, samples]) => [method, Object.fromEntries(
      ['wallMs', 'ffmpegRealMs', 'ffmpegUserMs', 'ffmpegSystemMs'].map(key => [key, timingStats(samples.slice(warmups).map(sample => sample[key]))]),
    )]));
    fixtures.push({ mp, width: w, height: h, filename: name, inputSha256: hash(bytes), runs, summary });
    console.log(`${mp}MP: ${JSON.stringify(summary)}`);
  }
  return { conditions: { scope: 'FFmpeg one-frame PPM read/decode, packed RGB24, optional LUT and null sink',
    pixelFormat, filterThreads, warmups, repetitions, quantiles: 'nearest rank',
    runOrder: 'alternating format-only and LUT within consecutive pairs, new process each run',
    wallTime: 'includes process startup, input/output setup and LUT loading; FFmpeg -benchmark also recorded',
    output: 'wrapped_avframe + null muxer; no saved or image-encoded output' },
  lut: { filename, sha256, interpolation: 'trilinear' }, fixtures };
}

await mkdir(results, { recursive: true });
await writeFile(log, `startedAt=${startedAt}\nstage=${stage}\ncwd=${fileURLToPath(lutDir)}\nffmpeg=${fileURLToPath(ffmpeg)}\n`);
try {
  const version = (await checkedRun('FFmpeg version', ['-version'])).stdout.toString().trim();
  await appendFile(log, version + '\n');
  const ffmpegSha256 = await hashFile(ffmpeg);
  let archive;
  if (stage === 'accuracy') {
    const sha256 = await hashFile(new URL(`ffmpeg/${archiveName}`, work));
    assert.equal(sha256, archiveSha256, 'Gyan release ZIP SHA-256');
    archive = { filename: archiveName, sha256, url: archiveUrl, checksumUrl: `${archiveUrl}.sha256` };
  }
  const result = stage === 'accuracy' ? await accuracy() : await timing();
  const finishedAt = new Date().toISOString();
  const report = { stage, startedAt, finishedAt, host: { platform: process.platform, arch: process.arch,
    release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, node: process.version },
    ffmpeg: { version, executable: fileURLToPath(ffmpeg), sha256: ffmpegSha256, archive }, ...result };
  await writeFile(new URL(`${stage}.json`, results), JSON.stringify(report, null, 2) + '\n');
  await appendFile(log, `\nfinishedAt=${finishedAt}\n`);
} catch (error) {
  await appendFile(log, `\nfailedAt=${new Date().toISOString()}\n${error.stack}\n`);
  throw error;
}
