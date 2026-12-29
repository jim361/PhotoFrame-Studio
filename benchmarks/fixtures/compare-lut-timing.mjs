import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledFilmData } from '../../apps/editor/src/filmCatalogData.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const work = join(repo, 'work', 'competitive-20261204');
const fixtures = join(repo, 'benchmarks', 'fixtures');
const lutDir = join(repo, 'apps', 'editor', 'public', 'film-luts');
const ffmpeg = join(work, 'ffmpeg', 'ffmpeg-9.1-essentials_build', 'bin', 'ffmpeg.exe');
const target = 'x86_64-pc-windows-msvc';
const rustBin = join(repo, 'work', 'rust', 'rustup', 'toolchains', `1.95.0-${target}`, 'bin');
const rustc = join(rustBin, 'rustc.exe');
const cargo = join(rustBin, 'cargo.exe');
const crate = join(repo, 'packages', 'lut-core');
const lut = bundledFilmData.find(row => row.id === 'kodak-aerochrome-iii-1443-v1');
const cube = join(lutDir, lut.filename);
const lutGraph = `bench@lut_start=start,lut3d=file=${lut.filename}:interp=trilinear,bench@lut_stop=stop`;
const blocks = 4, warmups = 2, samples = 6;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

assert.equal(process.platform, 'win32', 'This runner uses the repository Windows binaries');
const cli = process.argv.slice(2);
assert.ok(cli.length === 0 || (cli.length === 2 && cli[0] === '--rust-baseline'),
  'Usage: node benchmarks/fixtures/compare-lut-timing.mjs [--rust-baseline <snapshot-dir>]');
const baselineDir = cli.length ? resolve(cli[1]) : undefined;
const root = join(work, 'comparable-lut-timing');
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, baselineDir ? 'rust-ab-' : 'run-'));
const log = join(out, 'timing.log');
const record = text => appendFile(log, `${text}\n`);
const startedAt = new Date().toISOString();
console.log(`Log: ${log}`);

async function fileHash(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

async function run(label, exe, args, options = {}) {
  await record(`\n${new Date().toISOString()} ${label}\n${JSON.stringify([exe, ...args])}`);
  const result = spawnSync(exe, args, { cwd: repo, windowsHide: true, timeout: 120_000,
    maxBuffer: 80 << 20, ...options });
  const stderr = result.stderr?.toString() ?? '';
  await record(stderr);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${label} failed (${result.signal ?? 'exit code'}); see ${log}`);
  return { stdout: result.stdout, stderr };
}

function checkFrames(stderr, label, count, { width, height }) {
  const frames = [...stderr.matchAll(new RegExp(`^\\[showinfo@${label} @ [^\\]]+\\]\\s+n:\\s*(\\d+)\\s+.*?\\bfmt:(\\S+)\\s+.*?\\bs:(\\d+)x(\\d+)\\b`, 'gm'))];
  assert.equal(frames.length, count, `${label}: decoded frame count`);
  for (const [index, frame] of frames.entries()) {
    assert.deepEqual(frame.slice(1), [String(index), 'rgb24', String(width), String(height)], `${label}: frame index, format, size`);
  }
}

async function ffmpegFrames(label, image, count, apply, raw = false) {
  const graph = ['showinfo@before=checksum=0', 'format=pix_fmts=rgb24', apply && lutGraph,
    'showinfo@after=checksum=0'].filter(Boolean).join(',');
  const args = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'repeat+info', '-noauto_conversion_filters',
    '-filter_threads', '1', '-f', 'image2', '-pattern_type', 'none', '-c:v', 'ppm', '-threads:v', '1',
    ...(!raw ? ['-loop', '1', '-readrate', '1'] : []), '-framerate', '2', '-i', image.path,
    '-map', '0:v:0', '-vf', graph, '-frames:v', String(count), '-fps_mode', 'passthrough',
    '-c:v', raw ? 'rawvideo' : 'wrapped_avframe', '-threads:v', '1', '-pix_fmt', 'rgb24',
    '-f', raw ? 'rawvideo' : 'null', raw ? 'pipe:1' : '-'];
  const { stdout, stderr } = await run(label, ffmpeg, args, { cwd: lutDir });
  checkFrames(stderr, 'before', count, image);
  checkFrames(stderr, 'after', count, image);
  const times = [...stderr.matchAll(/^\[bench@lut_stop @ [^\]]+\]\s+t:(\d+\.\d{6})\s+avg:\d+\.\d{6}\s+max:\d+\.\d{6}\s+min:\d+\.\d{6}\s*$/gm)]
    .map(match => Number(match[1]) * 1000);
  assert.equal(times.length, apply ? count : 0, `${label}: per-frame bench stop timestamps`);
  assert.ok(times.every(ms => Number.isFinite(ms) && ms > 0), `${label}: positive elapsed times`);
  assert.equal(stdout.length, raw ? image.rgb.length : 0, `${label}: output byte count`);
  return { times, pixels: stdout };
}

async function rustFrames(label, measure, image) {
  const { stdout } = await run(label, measure, [image.path, cube, String(warmups), String(samples)], { input: 'pixels\n' });
  const lineEnd = stdout.indexOf(10);
  assert.ok(lineEnd > 0, `${label}: timing header`);
  const { width, height, milliseconds } = JSON.parse(stdout.subarray(0, lineEnd));
  assert.deepEqual([width, height], [image.width, image.height], `${label}: P6 dimensions`);
  assert.equal(milliseconds.length, samples, `${label}: timing count`);
  assert.ok(milliseconds.every(ms => Number.isFinite(ms) && ms > 0), `${label}: positive elapsed times`);
  const pixels = stdout.subarray(lineEnd + 1);
  assert.equal(pixels.length, image.rgb.length, `${label}: packed RGB8 output byte count`);
  assert.ok(!pixels.equals(image.rgb), `${label}: LUT changed pixels`);
  return { times: milliseconds, pixels };
}

function percentiles(values) {
  const sorted = values.toSorted((a, b) => a - b);
  assert.equal(sorted.length, blocks * samples);
  const at = p => sorted[Math.ceil(p * sorted.length) - 1];
  return { min: sorted[0], p50: at(.5), p95: at(.95), max: sorted.at(-1) };
}

async function loadFixture(mp, width, height, manifest) {
  const name = `gradient-${mp}mp.ppm`;
  const path = join(fixtures, 'generated', name);
  const ppm = await readFile(path);
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  assert.ok(ppm.subarray(0, header.length).equals(header), `${name}: P6 RGB8 header`);
  const rgb = ppm.subarray(header.length);
  assert.equal(rgb.length, width * height * 3, `${name}: raster length`);
  const inputSha256 = hash(ppm);
  assert.equal(inputSha256, manifest.files[name].sha256, name);
  return { mp, path, width, height, rgb, inputSha256 };
}

async function compare(image, measure) {
  const { mp, path, width, height, rgb, inputSha256 } = image;
  const prefix = `${mp}MP`;

  async function checkRaw(stage) {
    const pass = await ffmpegFrames(`${prefix} ${stage} passthrough`, image, 1, false, true);
    assert.ok(pass.pixels.equals(rgb), `${prefix} ${stage}: decoded RGB8 equals PPM raster`);
    const filtered = await ffmpegFrames(`${prefix} ${stage} LUT output`, image, 1, true, true);
    assert.ok(!filtered.pixels.equals(rgb), `${prefix} ${stage}: LUT changed pixels`);
    return filtered.pixels;
  }

  const beforeSha256 = hash(await checkRaw('before'));
  const batches = [];
  let rustSha256, rustPixels;
  for (let block = 0; block < blocks; block++) {
    const order = (block + Number(mp === 24)) % 2 ? ['rust', 'ffmpeg'] : ['ffmpeg', 'rust'];
    const batch = { order };
    for (const method of order) {
      const label = `${prefix} block ${block + 1} ${method}`;
      if (method === 'ffmpeg') {
        const { times } = await ffmpegFrames(label, image, warmups + samples, true);
        batch.ffmpeg = { warmupMs: times.slice(0, warmups), milliseconds: times.slice(warmups) };
      } else {
        const { times, pixels } = await rustFrames(label, measure, image);
        rustPixels = pixels;
        const digest = hash(pixels);
        rustSha256 ??= digest;
        assert.equal(digest, rustSha256, `${label}: deterministic RGB8 output`);
        batch.rust = { milliseconds: times, outputSha256: digest };
        await record(JSON.stringify(batch.rust));
      }
    }
    batches.push(batch);
  }

  const after = await checkRaw('after');
  const afterSha256 = hash(after);
  assert.equal(afterSha256, beforeSha256, `${prefix}: stable FFmpeg RGB8 output before and after timing`);
  let maxAbs = 0, differingCodes = 0;
  for (let i = 0; i < after.length; i++) {
    const delta = Math.abs(after[i] - rustPixels[i]);
    maxAbs = Math.max(maxAbs, delta);
    differingCodes += Number(delta !== 0);
  }
  assert.ok(maxAbs <= 1, `${prefix}: Rust and FFmpeg RGB8 outputs within one integer code (observed ${maxAbs})`);
  const summaryMs = Object.fromEntries(['ffmpeg', 'rust'].map(method =>
    [method, percentiles(batches.flatMap(batch => batch[method].milliseconds))]));
  await record(`${prefix} ${JSON.stringify({ summaryMs, maxAbs, differingCodes, inputSha256, beforeSha256, afterSha256, rustSha256 })}`);
  console.log(`${prefix} ${JSON.stringify(summaryMs)}`);
  return { mp, width, height, path, inputSha256, batches, summaryMs,
    validation: { pixelFormat: 'rgb24', passthroughMatchesPpmBeforeAndAfter: true,
      beforeSha256, afterSha256, rustSha256, maxAbs, differingCodes, totalCodes: rgb.length } };
}

async function compareRust(image, baseline, candidate, reference) {
  const { mp, width, height, path, inputSha256 } = image;
  assert.equal(inputSha256, reference?.inputSha256, `${mp}MP: preserved PPM input`);
  const outputSha256 = reference.validation.rustSha256;
  const batches = [];
  for (let block = 0; block < blocks; block++) {
    const order = (block + Number(mp === 24)) % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
    const batch = { order };
    let firstPixels;
    for (const method of order) {
      const { times, pixels } = await rustFrames(`${mp}MP block ${block + 1} ${method}`,
        method === 'baseline' ? baseline : candidate, image);
      const digest = hash(pixels);
      assert.equal(digest, outputSha256, `${mp}MP ${method}: output SHA-256 matches preserved baseline`);
      if (firstPixels) {
        assert.ok(pixels.equals(firstPixels), `${mp}MP: baseline and candidate output bytes match`);
      } else {
        firstPixels = pixels;
      }
      batch[method] = { milliseconds: times, outputSha256: digest };
      await record(JSON.stringify(batch[method]));
    }
    batches.push(batch);
  }
  const summaryMs = Object.fromEntries(['baseline', 'candidate'].map(method =>
    [method, percentiles(batches.flatMap(batch => batch[method].milliseconds))]));
  const p50ReductionPercent = (1 - summaryMs.candidate.p50 / summaryMs.baseline.p50) * 100;
  await record(`${mp}MP ${JSON.stringify({ summaryMs, p50ReductionPercent, inputSha256, outputSha256 })}`);
  console.log(`${mp}MP ${JSON.stringify({ summaryMs, p50ReductionPercent })}`);
  return { mp, width, height, path, inputSha256, outputSha256, outputBytes: image.rgb.length,
    equalAcrossAllBlocks: true, batches, summaryMs, p50ReductionPercent };
}

try {
  const cpuList = cpus();
  const host = { platform: process.platform, arch: process.arch, release: release(), cpu: cpuList[0]?.model,
    logicalCpus: cpuList.length, node: process.version, affinity: 'Windows scheduler default' };
  await record(JSON.stringify({ startedAt, host }));
  const manifest = JSON.parse(await readFile(join(fixtures, 'golden-manifest.json'), 'utf8'));
  const cubeBytes = await readFile(cube);
  assert.equal(hash(cubeBytes), lut.sha256, lut.filename);
  assert.match(cubeBytes.toString(), /^LUT_3D_SIZE 33\r?$/m);
  let ffmpegInfo, baseline, baselineFixtures;
  if (baselineDir) {
    const reportPath = join(baselineDir, 'timing.json');
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    const executable = join(baselineDir, 'measure.exe');
    const sha256 = await fileHash(executable);
    assert.equal(sha256, report.rust.sha256, 'preserved baseline executable');
    assert.equal(report.lut.sha256, lut.sha256, 'preserved baseline LUT');
    baseline = { ...report.rust, executable, sha256, reportPath,
      sourceSha256: await fileHash(join(baselineDir, 'lib.rs')) };
    baselineFixtures = new Map(report.results.map(image => [image.mp, image]));
    await record(JSON.stringify({ baseline: executable, sha256, reportPath }));
  } else {
    const version = (await run('FFmpeg version', ffmpeg, ['-version'])).stdout.toString().trim();
    assert.match(version, /^ffmpeg version 9\.1-essentials_build/);
    await record(version);
    ffmpegInfo = { version, executable: ffmpeg, sha256: await fileHash(ffmpeg) };
  }
  const rustVersion = (await run('Rust version', rustc, ['-Vv'])).stdout.toString().trim();
  assert.match(rustVersion, /^rustc 1\.95\.0 /);
  assert.ok(rustVersion.split(/\r?\n/).includes(`host: ${target}`));
  if (baseline) assert.equal(rustVersion, baseline.version, 'same Rust compiler as baseline');
  await record(rustVersion);

  const targetDir = join(out, 'target');
  const cargoHome = join(out, 'cargo-home');
  const temp = join(out, 'temp');
  await mkdir(temp);
  const env = { ...process.env, RUSTC: rustc, RUSTC_WRAPPER: '', RUSTC_WORKSPACE_WRAPPER: '',
    CARGO_HOME: cargoHome, CARGO_ENCODED_RUSTFLAGS: '', CARGO_INCREMENTAL: '0', TEMP: temp, TMP: temp };
  await run('Build Rust release example', cargo, ['build', '--locked', '--offline', '--release', '--example', 'measure',
    '--manifest-path', join(crate, 'Cargo.toml'), '--target', target, '--target-dir', targetDir], { env });
  const measure = join(targetDir, target, 'release', 'examples', 'measure.exe');
  const measureSha256 = await fileHash(measure);
  const sourceSha256 = await fileHash(join(crate, 'src', 'lib.rs'));

  const results = [];
  for (const [mp, width, height] of [[12, 4000, 3000], [24, 6000, 4000]]) {
    const image = await loadFixture(mp, width, height, manifest);
    results.push(await (baseline ? compareRust(image, baseline.executable, measure, baselineFixtures.get(mp))
      : compare(image, measure)));
  }
  const finishedAt = new Date().toISOString();
  const rust = { version: rustVersion, executable: measure, sha256: measureSha256, sourceSha256, profile: 'release', target };
  const conditions = { blocks, warmupsPerBlock: warmups, samplesPerBlock: samples, samplesPerSizeAndMethod: blocks * samples,
    pixelFormat: 'rgb24', threadsPerLut: 1, quantiles: 'nearest rank over all retained samples',
    rustTimer: 'Instant around in-place Lut3d::apply_u8 only, including per-call coordinate tables',
    excluded: 'process startup, PPM file read and decode, LUT parse, Rust input buffer reset, output transfer, encoding, encryption, hashing and storage' };
  const report = { startedAt, finishedAt, host,
    lut: { filename: lut.filename, sha256: lut.sha256, size: 33, interpolation: 'trilinear', strength: 100 } };
  if (baseline) {
    Object.assign(report, { baseline, candidate: rust, conditions: { ...conditions,
      schedule: 'sequential alternating baseline/candidate block order; new process per block',
      validation: 'full output byte equality and preserved SHA-256 for each block' }, results });
  } else {
    Object.assign(report, { ffmpeg: ffmpegInfo, rust, conditions: { ...conditions,
      schedule: 'sequential alternating block order; new process per block; FFmpeg input paced at two PPM frames/s',
      ffmpegTimer: 'bench stop t: per-frame wall seconds converted to ms; includes filter dispatch and any LUT frame management',
      validation: 'showinfo checks every timed frame before and after LUT; separate rawvideo checks before and after each size',
      output: 'FFmpeg wrapped_avframe + null muxer during timing; Rust returns pixels after timing' }, results });
  }
  const reportPath = join(out, 'timing.json');
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  await record(`finishedAt=${finishedAt}\nreport=${reportPath}`);
  console.log(`Report: ${reportPath}`);
} catch (error) {
  await record(`failedAt=${new Date().toISOString()}\n${error.stack}`);
  throw error;
}
