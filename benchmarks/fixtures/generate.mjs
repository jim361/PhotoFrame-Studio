import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { applyFilmLook, filmLookOptions, gold200, gold200LutSize } from '../../apps/editor/src/filmLook.ts';
import { loadFilmLookKernel } from './film-look-source.mjs';

const sourcePath = 'apps/editor/src/filmLook.ts';
const sourceUrl = new URL(`../../${sourcePath}`, import.meta.url);
const fixtureDir = new URL('./', import.meta.url);
const generatedDir = new URL('./generated/', import.meta.url);
const manifestName = 'golden-manifest.json';
const [mode, ...extraArgs] = process.argv.slice(2);
if (extraArgs.length || ![undefined, '--check', '--update-manifest'].includes(mode)) {
  throw new Error('사용법: node --experimental-strip-types benchmarks/fixtures/generate.mjs [--check | --update-manifest]');
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const source = await readFile(sourceUrl);
const files = new Map();
const cases = [];

function makeGradient(width, height) {
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
  const ppm = Buffer.allocUnsafe(header.length + width * height * 3);
  header.copy(ppm);
  const rgb = ppm.subarray(header.length);
  const gradientHeight = height * 3 / 4;
  const cubeHeight = height - gradientHeight;
  let i = 0;

  for (let y = 0; y < gradientHeight; y++) {
    const green = Math.round(255 * y / (gradientHeight - 1));
    for (let x = 0; x < width; x++) {
      const red = Math.round(255 * x / (width - 1));
      rgb[i++] = red;
      rgb[i++] = green;
      rgb[i++] = Math.round((255 - red + green) / 2);
    }
  }

  // B 슬라이스 16개를 4×4로 배치하고 각 슬라이스에서 R과 G를 16단계로 훑는다.
  for (let y = 0; y < cubeHeight; y++) {
    const tileY = Math.floor(4 * y / cubeHeight);
    const green = 17 * Math.floor(16 * (4 * y % cubeHeight) / cubeHeight);
    for (let x = 0; x < width; x++) {
      const tileX = Math.floor(4 * x / width);
      rgb[i++] = 17 * Math.floor(16 * (4 * x % width) / width);
      rgb[i++] = green;
      rgb[i++] = 17 * (4 * tileY + tileX);
    }
  }
  assert.equal(i, rgb.length);
  return { ppm, rgb };
}

function makeCube(size) {
  const lines = [`LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0'];
  const last = size - 1;
  const decimal = value => Math.fround(value).toPrecision(9);
  for (let bi = 0; bi < size; bi++) {
    const b = bi / last;
    for (let gi = 0; gi < size; gi++) {
      const g = gi / last;
      for (let ri = 0; ri < size; ri++) {
        const r = ri / last;
        const red = .8 * r * r * (3 - 2 * r) + .15 * g * b + .05 * b;
        const green = .75 * g * g + .20 * r * (1 - b) + .05 * b;
        const blue = .75 * b * (2 - b) + .20 * g * r + .05 * r;
        lines.push(`${decimal(red)} ${decimal(green)} ${decimal(blue)}`);
      }
    }
  }
  return Buffer.from(`${lines.join('\n')}\n`, 'ascii');
}

function encodeSamples(samples) {
  if (samples instanceof Uint8Array) {
    return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  }
  const bytes = Buffer.allocUnsafe(samples.byteLength);
  if (samples instanceof Float32Array) {
    for (let i = 0; i < samples.length; i++) bytes.writeFloatLE(samples[i], i * 4);
  } else {
    assert.ok(samples instanceof Uint16Array);
    for (let i = 0; i < samples.length; i++) bytes.writeUInt16LE(samples[i], i * 2);
  }
  return bytes;
}

function makeSamples(stride, ArrayType) {
  const max = ArrayType === Uint16Array ? 65535 : 255;
  const values = new Set([0, 1, max - 1, max]);
  for (const node of [1, 4, 8, 16, 24, 31]) {
    const sample = Math.round(node * max / (gold200LutSize - 1));
    values.add(sample - 1).add(sample).add(sample + 1);
  }
  const levels = [...values].sort((a, b) => a - b);
  const alphas = [0, 1, Math.floor(max / 2), max - 1, max];
  const samples = new ArrayType(levels.length ** 3 * stride);
  let i = 0;
  for (const b of levels) for (const g of levels) for (const r of levels) {
    const pixel = i / stride;
    samples[i++] = r;
    samples[i++] = g;
    samples[i++] = b;
    if (stride === 4) samples[i++] = alphas[pixel % alphas.length];
  }
  return samples;
}

for (const [label, width, height] of [['1.3mp', 1300, 1000], ['12mp', 4000, 3000], ['24mp', 6000, 4000]]) {
  const { ppm, rgb } = makeGradient(width, height);
  files.set(`gradient-${label}.ppm`, ppm);
  if (label === '1.3mp') files.set('gradient-1.3mp.rgb8', rgb);
}
for (const size of [33, 65]) files.set(`look-${size}.cube`, makeCube(size));

assert.equal(gold200LutSize, 33);
const lookIds = Object.keys(filmLookOptions);
assert.equal(lookIds.length, 6);

// 제품이 지연 생성한 실제 캐시를 읽을 수 있도록 격리 복사본에 export만 덧붙인다.
const tableSource = `${source.toString('utf8')}\nexport { tables };\n`;
const tableCode = Buffer.from(stripTypeScriptTypes(tableSource), 'utf8').toString('base64');
const { applyFilmLook: warmTable, tables } = await import(`data:text/javascript;base64,${tableCode}`);
const seam = await loadFilmLookKernel(33);
assert.equal(seam.gold200, gold200);
for (const id of lookIds) {
  await warmTable(Uint8Array.of(0, 127, 255), 3, { id, strength: 100 });
  const table = tables.get(id);
  assert.ok(table instanceof Float32Array);
  assert.equal(table.length, gold200LutSize ** 3 * 3);
  files.set(`table-${id}.f32le`, encodeSamples(table));
  seam.setTable(id, table);
}

async function addGoldenCase(id, strength, format, stride, inputName, input) {
  const look = { id, strength };
  const name = `golden-${id}-${strength}-${inputName}`;
  const output = input.slice();
  await applyFilmLook(output, stride, look);
  if (strength === 0) assert.deepEqual(output, input, name);
  if (stride === 4) {
    for (let i = 3; i < output.length; i += stride) assert.equal(output[i], input[i], name);
  }

  const copiedOutput = input.slice();
  let checkpoints = 0;
  const pending = seam.applyFilmLook(copiedOutput, stride, look, () => { checkpoints++; });
  const chunks = Math.ceil(input.length / stride / 262144);
  if (strength !== 0 && chunks > 1) assert.equal(checkpoints, 1, name);
  await pending;
  assert.equal(checkpoints, strength === 0 ? 0 : chunks + 1, name);
  assert.deepEqual(copiedOutput, output, name);

  files.set(name, encodeSamples(output));
  cases.push([id, `table-${id}.f32le`, inputName, name, format, strength].join('\t'));
}

for (const [format, stride, ArrayType] of [
  ['rgb8', 3, Uint8Array], ['rgba8', 4, Uint8Array], ['rgb16', 3, Uint16Array], ['rgba16', 4, Uint16Array],
]) {
  const input = makeSamples(stride, ArrayType);
  const inputName = `samples.${format}`;
  files.set(inputName, encodeSamples(input));
  for (const id of lookIds) {
    for (const strength of [0, 37, 100]) await addGoldenCase(id, strength, format, stride, inputName, input);
  }
}
const gradientName = 'gradient-1.3mp.rgb8';
await addGoldenCase(gold200, 100, 'rgb8', 3, gradientName, Uint8Array.from(files.get(gradientName)));

// 사용자 LUT 주입, 마지막 노드 주소, 같은 크기의 복사본 간 캐시 격리를 확인한다.
for (const size of [33, 65]) {
  const isolated = await loadFilmLookKernel(size);
  const table = new Float32Array(size ** 3 * 3);
  table.set([.25, .5, .75], table.length - 3);
  isolated.setTable(gold200, table);
  const white = Uint8Array.of(255, 255, 255, 73);
  await isolated.applyFilmLook(white, 4, { id: gold200, strength: 100 });
  assert.deepEqual(white, Uint8Array.of(64, 128, 191, 73));
}
const white = Uint8Array.of(255, 255, 255, 73);
await seam.applyFilmLook(white, 4, { id: gold200, strength: 100 });
assert.deepEqual(white, Uint8Array.of(255, 255, 255, 73));

files.set('golden-cases.tsv', Buffer.from(`id\ttable\tinput\toutput\tformat\tstrength\n${cases.join('\n')}\n`, 'utf8'));
const manifest = {
  schemaVersion: 1,
  source: { path: sourcePath, sha256: sha256(source) },
  files: Object.fromEntries([...files.keys()].sort().map(name => {
    const bytes = files.get(name);
    return [name, { bytes: bytes.length, sha256: sha256(bytes) }];
  })),
};
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;

async function ifPresent(read) {
  try {
    return await read();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function writeAtomically(dir, name, bytes) {
  const temporary = new URL(`${name}.${randomUUID()}.tmp`, dir);
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, new URL(name, dir));
  } finally {
    await rm(temporary, { force: true });
  }
}

if (mode !== '--update-manifest') {
  const pinned = await ifPresent(() => readFile(new URL(manifestName, fixtureDir), 'utf8'));
  if (pinned !== manifestText) {
    throw new Error(`${manifestName}의 고정값과 다릅니다. 의도한 변경은 --update-manifest로 반영하세요.`);
  }
}

let status;
if (mode === '--check') {
  const generated = await ifPresent(() => stat(generatedDir));
  if (generated) {
    for (const [name, expected] of files) {
      const actual = await ifPresent(() => readFile(new URL(name, generatedDir)));
      if (!actual?.equals(expected)) throw new Error(`generated/${name}의 바이트가 다르거나 파일이 없습니다.`);
    }
  }
  status = generated ? 'manifest와 디스크 파일 일치' : 'manifest와 재생성 바이트 일치';
} else {
  await mkdir(generatedDir, { recursive: true });
  for (const [name, bytes] of files) await writeAtomically(generatedDir, name, bytes);
  if (mode === '--update-manifest') await writeAtomically(fixtureDir, manifestName, manifestText);
  status = mode === '--update-manifest' ? 'manifest 및 파일 생성' : 'manifest 일치 및 파일 재생성';
}
const totalBytes = [...files.values()].reduce((total, bytes) => total + bytes.length, 0);
console.log(`${status} (${cases.length}개 골든 케이스, ${files.size}개 파일, ${totalBytes}바이트)`);
