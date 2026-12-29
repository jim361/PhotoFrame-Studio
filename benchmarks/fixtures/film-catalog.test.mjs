import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { bundledFilmData } from '../../apps/editor/src/filmCatalogData.ts';
import init, { ExternalLut, LightCraftPhoto } from '../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { readRgb16, rgbPng } from '../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';
import { recipes } from './generate-film-catalog.mjs';
import approvedSha256 from './film-reference/catalog-approved-sha256.json' with { type: 'json' };

const publicDir = new URL('../../apps/editor/public/film-luts/', import.meta.url);
const bridgeDir = new URL('../../packages/lightcraft-bridge/', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const steps = 32;
const size = 33;
const spread = rgb => Math.max(...rgb) - Math.min(...rgb);
const rgb8 = rgb => Array.from(rgb, v => Math.round(v * 255));
const round = v => Number(v.toFixed(6));
const luma = ([r, g, b]) => .2126 * r + .7152 * g + .0722 * b;
const reversalPairs = [
  ['fomapan-r-100-v1', 'ilford-hp5-plus-v1'],
  ['kodak-kodachrome-64-v1', 'kodak-ektachrome-e100-v1'],
];

function index(r, g, b) {
  return 3 * (b * size ** 2 + g * size + r);
}

// Independent interpolation oracle: sum the eight corner weights directly.
function interpolate(table, rgb) {
  const position = rgb.map(v => v * steps);
  const lower = position.map(v => Math.min(steps - 1, Math.floor(v)));
  const frac = position.map((v, i) => v - lower[i]);
  const result = [0, 0, 0];
  for (let b = 0; b <= 1; b++) {
    for (let g = 0; g <= 1; g++) {
      for (let r = 0; r <= 1; r++) {
        const weight = (r ? frac[0] : 1 - frac[0])
          * (g ? frac[1] : 1 - frac[1]) * (b ? frac[2] : 1 - frac[2]);
        const i = index(lower[0] + r, lower[1] + g, lower[2] + b);
        for (let c = 0; c < 3; c++) result[c] += weight * table[i + c];
      }
    }
  }
  return result;
}

function lab([r, g, b]) {
  const toLinear = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  [r, g, b] = [r, g, b].map(toLinear);
  const f = v => v > (6 / 29) ** 3 ? Math.cbrt(v) : v / (3 * (6 / 29) ** 2) + 4 / 29;
  const x = f((.4124564 * r + .3575761 * g + .1804375 * b) / .95047);
  const y = f(.2126729 * r + .7151522 * g + .0721750 * b);
  const z = f((.0193339 * r + .1191920 * g + .9503041 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const patches = {
  skinLight: [222, 174, 148], skinMedium: [172, 115, 86], skinDeep: [102, 65, 52],
  foliage: [59, 143, 46], yellow: [209, 192, 57], sky: [69, 137, 222],
};

async function readCatalog() {
  const cubeNames = (await readdir(publicDir)).filter(name => name.toLowerCase().endsWith('.cube')).sort();
  assert.deepEqual(cubeNames, bundledFilmData.map(row => row.filename).sort());
  assert.deepEqual(bundledFilmData.map(row => row.category).sort(), [
    'aerial', 'aerial-color', 'aerial-monochrome', 'cinema', 'cinema', 'cinema', 'cinema', 'cinema', 'color-shift',
    'instant', 'instant', 'instant',
    'lomography', 'lomography', 'lomography', 'lomography',
    'monochrome', 'monochrome', 'monochrome', 'monochrome', 'monochrome', 'monochrome', 'monochrome', 'monochrome',
    'monochrome',
    'monochrome-reversal', 'monochrome-reversal',
    'negative', 'negative', 'negative', 'negative', 'negative', 'negative', 'negative',
    'processing-effect', 'processing-effect', 'processing-effect', 'redscale', 'redscale', 'redscale',
    'reversal', 'reversal', 'reversal', 'reversal', 'reversal', 'reversal',
  ]);
  assert.equal(bundledFilmData.find(row => row.id === 'fomapan-r-100-v1')?.category, 'monochrome-reversal');
  assert.equal(bundledFilmData.find(row => row.id === 'kodak-kodachrome-64-v1')?.category, 'reversal');
  assert.equal(bundledFilmData.find(row => row.id === 'kodak-vision3-500t-2383-v1')?.category, 'cinema');
  const portra160Nc = bundledFilmData.find(row => row.id === 'kodak-portra-160nc-ncps-v1');
  assert.equal(portra160Nc?.category, 'negative');
  assert.equal(portra160Nc?.status, 'discontinued');
  const makes = new Set(bundledFilmData.map(row => row.maker).filter(Boolean));
  assert.equal(new Set([...makes].map(maker => maker.toLowerCase())).size, makes.size,
    'Every manufacturer has one spelling in the catalog');
  const rows = [];
  for (const meta of bundledFilmData) {
    const { id, name, filename, sha256, status, source } = meta;
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9][0-9]*$/);
    assert.equal(filename, id + '.cube');
    const discontinued = ['adox-color-implosion-v1', 'fujicolor-pro-400h-v1', 'fujifilm-eterna-400t-v1',
      'fujifilm-fp-100c-v1', 'kodak-kodachrome-64-v1', 'kodak-portra-160nc-ncps-v1',
      'fujichrome-astia-100f-v1'];
    assert.equal(status, discontinued.includes(id) ? 'discontinued' : 'unspecified');
    assert.equal(meta.maker === null, meta.category === 'processing-effect');
    assert.equal(new URL(source).protocol, 'https:');
    const bytes = await readFile(new URL(filename, publicDir));
    assert.equal(hash(bytes), sha256);
    const text = bytes.toString('utf8');
    const lines = text.split('\n');
    assert.equal(lines.pop(), '');
    assert.deepEqual(lines.splice(0, 5), [
      'TITLE "' + name + '"',
      '# PhotoFrameStudio original creative approximation; display sRGB in/out',
      'LUT_3D_SIZE 33', 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0',
    ]);
    assert.equal(lines.length, size ** 3);
    const table = new Float32Array(3 * lines.length);
    for (const [i, line] of lines.entries()) {
      assert.match(line, /^(?:[01]\.\d{9} ){2}[01]\.\d{9}$/);
      const rgb = line.split(' ').map(Number);
      assert.ok(rgb.every(v => Number.isFinite(v) && v >= 0 && v <= 1), id + ' value out of range');
      table.set(rgb, i * 3);
    }
    const swatches = [[28, 22, 18], [7, 18, 6], [7, 14, 26], [16, 16, 16]].map(point => {
      const i = index(...point);
      return '#' + rgb8(table.subarray(i, i + 3)).map(channel => channel.toString(16).padStart(2, '0')).join('');
    });
    assert.deepEqual(meta.swatches, swatches, id + ' catalog swatches follow the shipped table');
    rows.push({ meta, text, byteCount: bytes.length, table });
  }
  assert.equal(new Set(rows.map(({ meta }) => meta.sha256)).size, rows.length);
  return rows;
}

function quality({ meta, byteCount, table }) {
  const { id, category, sha256 } = meta;
  const monochrome = ['aerial-monochrome', 'monochrome', 'monochrome-reversal'].includes(category);
  const transform = recipes.find(recipe => recipe.id === id).transform;
  const nodes = [0, 1, 7, 15, 16, 19, 25, 31, 32];
  for (const r of nodes) {
    for (const g of nodes) {
      for (const b of nodes) {
        const i = index(r, g, b);
        const expected = transform([r / steps, g / steps, b / steps]);
        assert.ok(expected.every((v, channel) => Math.abs(v - table[i + channel]) < 4e-8), id + ' grid order');
      }
    }
  }

  const errors = [];
  for (let r = 0; r < steps; r++) {
    for (let g = 0; g < steps; g++) {
      for (let b = 0; b < steps; b++) {
        const source = [r + .5, g + .5, b + .5].map(v => v / steps);
        const expected = transform(source);
        errors.push(Math.max(...interpolate(table, source).map((v, c) => Math.abs(v - expected[c]))));
      }
    }
  }
  errors.sort((a, b) => a - b);
  const error99 = errors[Math.ceil(errors.length * .99) - 1];
  const errorMax = errors.at(-1);
  assert.ok(error99 < .007 && errorMax < .016, id + ' cell-center error ' + error99 + '/' + errorMax);

  const neutral = Array.from({ length: 257 }, (_, i) => interpolate(table, [i / 256, i / 256, i / 256]));
  let minStep = Infinity;
  for (let i = 1; i < neutral.length; i++) {
    const channelStep = Math.min(...neutral[i].map((v, c) => v - neutral[i - 1][c]));
    minStep = Math.min(minStep, channelStep);
  }
  assert.ok(minStep > 0, id + ' neutral ramp reversal');
  const maxNeutralChroma = Math.max(...neutral.map(spread));
  if (id === 'cross-process-e6-v1') {
    const [r, g, b] = neutral[128];
    assert.ok(b > r + .10 && r > g + .01 && maxNeutralChroma < .19, id + ' midtone violet cast');
    assert.ok(spread(neutral[0]) < .001 && spread(neutral[256]) < .001, id + ' neutral endpoints');
  } else if (monochrome || ['negative', 'aerial', 'aerial-color', 'reversal', 'lomography', 'processing-effect'].includes(category)
    || ['kodak-vision3-250d-v1', 'fujifilm-instax-wide-color-v1', 'fujifilm-fp-100c-v1', 'fujifilm-eterna-400t-v1'].includes(id)) {
    const maxAllowed = id === 'kodak-kodachrome-64-v1' ? .001 : .003;
    assert.ok(maxNeutralChroma < maxAllowed, id + ' unexpected neutral cast');
  }
  if (id === 'kodak-vision3-500t-v1') assert.ok(neutral[64][2] > neutral[64][0] + .025);
  if (id === 'kodak-vision3-500t-2383-v1') {
    assert.ok(luma(neutral[64]) < .20 && luma(neutral[192]) > .72, '2383 print contrast');
  }
  if (category === 'redscale') assert.ok(neutral[128][0] > neutral[128][1] + .15 && neutral[128][1] > neutral[128][2] + .12);
  if (monochrome) {
    for (let i = 0; i < table.length; i += 3) assert.ok(table[i] === table[i + 1] && table[i] === table[i + 2]);
  }

  const measured = {};
  for (const [patch, codes] of Object.entries(patches)) {
    const input = codes.map(v => v / 255);
    const output = interpolate(table, input);
    const [l0, a0, b0] = lab(input), [l1, a1, b1] = lab(output);
    const deltaE76 = Math.hypot(l1 - l0, a1 - a0, b1 - b0);
    const hueDelta = (Math.atan2(b1, a1) - Math.atan2(b0, a0)) * 180 / Math.PI;
    const hueShiftDeg = Math.abs((hueDelta + 540) % 360 - 180);
    if (patch.startsWith('skin') && (['negative', 'cinema', 'reversal', 'aerial-color'].includes(category)
      || ['fujifilm-instax-wide-color-v1', 'fujifilm-fp-100c-v1'].includes(id))) {
      assert.ok(deltaE76 < 12 && hueShiftDeg < 16, id + ' skin ' + patch);
    }
    measured[patch] = { rgb8: rgb8(output), deltaE76: round(deltaE76),
      hueShiftDeg: monochrome ? null : round(hueShiftDeg) };
  }
  const [leafR, leafG, leafB] = measured.foliage.rgb8;
  if (category === 'aerial') assert.ok(leafR > leafB + 40 && leafB > leafG + 15);
  if (id === 'lomochrome-purple-v1') {
    assert.ok(leafB > leafR + 25 && leafR > leafG + 15);
    const [yellowR, yellowG, yellowB] = measured.yellow.rgb8;
    const [skyR, skyG, skyB] = measured.sky.rgb8;
    assert.ok(yellowR > yellowG + 35 && yellowB > yellowG + 20);
    assert.ok(skyB > skyG && skyG > skyR + 65);
  }
  return {
    id, sha256, byteCount, nodes: table.length / 3,
    neutral: { rgb8At0_25_50_75_100: [0, 64, 128, 192, 256].map(i => rgb8(neutral[i])),
      maxChroma: round(maxNeutralChroma), minChannelStep: round(minStep) },
    cellCenters: { count: errors.length, p99: round(error99), max: round(errorMax) },
    patches: measured,
  };
}

const rows = await readCatalog();
const byId = new Map(rows.map(row => [row.meta.id, row]));

test('catalog bytes, R-fastest order, neutral ramp, synthetic colors and interpolation', () => {
  for (const row of rows) console.log(JSON.stringify(quality(row)));
  const pairs = [];
  for (const [i, { table: a, meta: first }] of rows.entries()) {
    for (const { table: b, meta: second } of rows.slice(i + 1)) {
      const distance = a.reduce((sum, v, c) => sum + Math.abs(v - b[c]), 0) / a.length;
      assert.ok(distance > .007, first.id + ' vs ' + second.id + ': indistinct');
      pairs.push({ first: first.id, second: second.id, distance: round(distance) });
    }
  }
  pairs.sort((a, b) => a.distance - b.distance);
  console.log(JSON.stringify({ distinctPairs: pairs.length, closestPair: pairs[0] }));
});

test('six expansion LUTs have curved tones and distinct film-inspired color responses', () => {
  const velvia = 'fujichrome-velvia-50-v1', phoenix = 'harman-phoenix-ii-200-v1', wolfen = 'orwo-wolfen-nc500-v1';
  const ortho = 'foma-ortho-400-v1', doubleX = 'kodak-double-x-v1', turquoise = 'lomochrome-turquoise-v1';
  const ektachrome = 'kodak-ektachrome-e100-v1', hp5 = 'ilford-hp5-plus-v1';
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const gray = (id, code) => sample(id, [code, code, code])[0];
  for (const id of [velvia, phoenix, wolfen, ortho, doubleX, turquoise]) {
    const shadow = gray(id, 64) - gray(id, 0), highlight = gray(id, 255) - gray(id, 192);
    const middle = gray(id, 192) - gray(id, 64);
    assert.ok(middle > 2.05 * Math.max(shadow, highlight), id + ' neutral midtone contrast');
  }

  assert.ok(gray(velvia, 64) <= gray(ektachrome, 64) - 4, 'Velvia shadow density');
  for (const codes of [patches.foliage, patches.sky]) {
    assert.ok(spread(sample(velvia, codes)) > spread(sample(ektachrome, codes)) + 12, 'Velvia saturation');
  }

  assert.ok(gray(phoenix, 0) >= 3 && gray(phoenix, 255) <= 252, 'Phoenix II endpoints');
  assert.ok(gray(phoenix, 32) - gray(phoenix, 0) > 20
    && gray(phoenix, 255) - gray(phoenix, 224) > 15, 'Phoenix II end-tone separation');
  assert.ok(spread(sample(phoenix, patches.skinMedium)) > spread(patches.skinMedium) + 8, 'Phoenix II warm colors');

  const shadowColor = [82, 48, 34];
  assert.ok(spread(sample(wolfen, shadowColor)) < .72 * spread(shadowColor), 'NC500 desaturated shadows');
  const [wolfenR, wolfenG, wolfenB] = sample(wolfen, patches.foliage);
  assert.ok(wolfenG > wolfenR + 85 && wolfenG > wolfenB + 100, 'NC500 green retention');

  const red = [224, 45, 42];
  assert.ok(sample(ortho, red)[0] < sample(hp5, red)[0] - 35, 'Ortho 400 red response');
  assert.ok(sample(ortho, patches.foliage)[0] > sample(hp5, patches.foliage)[0] + 6, 'Ortho 400 green response');
  assert.ok(gray(doubleX, 64) <= gray(hp5, 64) - 7 && gray(doubleX, 255) - gray(doubleX, 224) > 20,
    'Double-X deep shadows and highlight separation');
  assert.ok(sample(doubleX, red)[0] > sample(ortho, red)[0] + 35, 'Double-X red response');

  const [warmR, warmG, warmB] = sample(turquoise, patches.skinMedium);
  const [leafR, leafG, leafB] = sample(turquoise, patches.foliage);
  const [skyR, skyG, skyB] = sample(turquoise, patches.sky);
  const [yellowR, yellowG, yellowB] = sample(turquoise, patches.yellow);
  assert.ok(warmB > warmG + 35 && warmG > warmR + 35, 'Turquoise warm-to-blue shift');
  assert.ok(leafG > leafB + 25 && leafB > leafR + 25, 'Turquoise emerald foliage');
  assert.ok(skyR > skyG + 12 && skyG > skyB + 125, 'Turquoise blue-to-gold shift');
  assert.ok(yellowB > yellowG + 20 && yellowG > yellowR + 100, 'Turquoise yellow-to-cyan shift');
});

test('archival, tungsten and aerial looks respond differently to the same colors', () => {
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const adox = 'adox-color-implosion-v1', metropolis = 'lomochrome-metropolis-2021-v1';
  const panatomic = 'kodak-panatomic-x-aerographic-ii-2412-v1', doubleX = 'kodak-double-x-v1';
  const cinestill = 'cinestill-800t-v1', vision = 'kodak-vision3-500t-v1';
  const aerocolor = 'kodak-aerocolor-iv-2460-v1', aerochrome = 'kodak-aerochrome-iii-1443-v1';
  const daylight = 'kodak-vision3-250d-v1', scala = 'adox-scala-50-v1', fomapan = 'fomapan-r-100-v1';
  const red = [220, 52, 53];
  assert.ok(sample(adox, red)[0] > red[0] && sample(adox, red)[1] < red[1]);
  assert.ok(spread(sample(adox, patches.sky)) > spread(sample(metropolis, patches.sky)) + 60);
  assert.ok(sample(metropolis, [64, 64, 64])[0] < sample(adox, [64, 64, 64])[0] - 12);
  assert.ok(sample(panatomic, red)[0] > sample(doubleX, red)[0] + 25);
  assert.ok(sample(panatomic, patches.sky)[0] < sample(doubleX, patches.sky)[0] - 12);
  const blueCast = rgb => rgb[2] - rgb[0];
  for (const code of [128, 192]) {
    const gray = [code, code, code];
    assert.ok(blueCast(sample(cinestill, gray)) > blueCast(sample(vision, gray)) + 5);
  }
  const [leafR, leafG, leafB] = sample(aerocolor, patches.foliage);
  assert.ok(leafG > leafR && leafG > leafB, 'Aerocolor preserves green foliage');
  assert.ok(sample(aerochrome, patches.foliage)[0] > leafR + 100, 'Aerochrome shifts the same foliage to red');
  const haze = [156, 174, 188];
  assert.ok(blueCast(sample(aerocolor, haze)) < blueCast(haze) - 10 && blueCast(sample(aerocolor, patches.sky)) > 130);
  assert.ok([224, 236, 248].map(code => sample(daylight, [code, code, code])[0])
    .every((value, index, codes) => index === 0 || value - codes[index - 1] >= 7), '250D highlight separation');
  assert.ok(sample(scala, red)[0] > sample(fomapan, red)[0] + 8, 'Scala brightens red compared with FOMAPAN');
});

test('REDRUM separates reds from amber and XP2 separates the ends of the gray scale', () => {
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const redrum = 'cinestill-redrum-120-v1', xr = 'lomography-redscale-xr-v1';
  const red = [218, 111, 78], amber = [173, 126, 60];
  const redGreen = ([r, g]) => r - g;
  const separation = id => redGreen(sample(id, red)) - redGreen(sample(id, amber));
  assert.ok(separation(redrum) >= separation(xr) + 8, 'REDRUM separates red from amber');
  const [r, g, b] = sample(redrum, patches.sky);
  assert.ok(r > g && g > b, 'REDRUM keeps cool inputs within a redscale palette');

  const xp2 = 'ilford-xp2-super-v1', hp5 = 'ilford-hp5-plus-v1';
  const gray = (id, code) => sample(id, [code, code, code])[0];
  assert.ok(gray(xp2, 32) >= gray(hp5, 32) + 4, 'XP2 retains dark gray detail');
  assert.ok(gray(xp2, 248) - gray(xp2, 224) >= gray(hp5, 248) - gray(hp5, 224) + 2,
    'XP2 separates light gray from white');
});

test('HARMAN RED 125 lifts the REDRUM midtones and retains redscale channel ordering', () => {
  const red = byId.get('harman-red-125-v1').table;
  const redrum = byId.get('cinestill-redrum-120-v1').table;
  for (const code of [64, 128, 192]) {
    const gray = [code, code, code].map(value => value / 255);
    const candidate = interpolate(red, gray);
    const prior = interpolate(redrum, gray);
    assert.ok(candidate.every((value, channel) => value > prior[channel]), 'each midtone channel brightens');
    assert.ok(candidate[0] > candidate[1] && candidate[1] > candidate[2], 'red remains dominant');
  }
});

test('ASTIA 100F cools bright warm skin without tinting the adjacent gray', () => {
  const astia = byId.get('fujichrome-astia-100f-v1').table;
  const brightSkin = [235, 206, 193].map(value => value / 255);
  const rendered = interpolate(astia, brightSkin);
  assert.ok(rendered[0] > rendered[1] && rendered[1] > rendered[2]);
  assert.ok(rendered[0] - rendered[2] < brightSkin[0] - brightSkin[2]);
  const adjacentGray = luma(brightSkin);
  assert.ok(spread(interpolate(astia, [adjacentGray, adjacentGray, adjacentGray])) < .003);
});

test('Sun-kissed softens pink and blue without warming neutral gray', () => {
  const table = byId.get('lomochrome-color-92-sunkissed-v1').table;
  const pink = [202, 166, 177].map(value => value / 255);
  const blue = [69, 137, 222].map(value => value / 255);
  const pinkOut = interpolate(table, pink), blueOut = interpolate(table, blue);
  assert.ok(pinkOut[0] - pinkOut[1] < pink[0] - pink[1]);
  assert.ok(blueOut[2] > blueOut[0] && blueOut[2] - blueOut[0] < blue[2] - blue[0]);
  assert.ok(spread(interpolate(table, [.65, .65, .65])) < .003);
});

test('instant looks differ in neutrals, contrast, sky and foliage', () => {
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const instax = 'fujifilm-instax-wide-color-v1';
  const polaroid = 'polaroid-color-sx-70-warm-fade-v1';
  const gray = (id, code) => sample(id, [code, code, code]);
  const [r, g, b] = gray(polaroid, 128);
  assert.ok(r > g && g > b && r - b >= 14);
  assert.ok(luma(gray(polaroid, 0)) > luma(gray(instax, 0)));
  const grayContrast = id => luma(gray(id, 192)) - luma(gray(id, 64));
  assert.ok(grayContrast(instax) >= grayContrast(polaroid) + 16);
  const blue = ([, g, b]) => b - g;
  const green = ([r, g, b]) => g - Math.max(r, b);
  assert.ok(blue(sample(instax, patches.sky)) >= blue(sample(polaroid, patches.sky)) + 12);
  assert.ok(green(sample(instax, patches.foliage)) >= green(sample(polaroid, patches.foliage)) + 12);
});

test('ETERNA lifts shadows and Rollei separates foliage from blue at similar brightness', () => {
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const eterna = 'fujifilm-eterna-400t-v1';
  const rollei = 'rollei-infrared-visible-rgb-v1';
  const grayLuma = (id, code) => luma(sample(id, [code, code, code]));
  const contrast = id => grayLuma(id, 192) - grayLuma(id, 64);
  for (const id of ['kodak-vision3-500t-v1', 'cinestill-800t-v1', 'kodak-vision3-250d-v1', 'kodak-vision3-500t-2383-v1']) {
    assert.ok(grayLuma(eterna, 64) >= grayLuma(id, 64) + 7, id + ' shadow separation');
    assert.ok(contrast(eterna) <= contrast(id) - 12, id + ' midtone contrast');
  }
  const blue = [62, 126, 207];
  assert.ok(Math.abs(luma(blue) - luma(patches.foliage)) < 1);
  const separation = id => sample(id, patches.foliage)[0] - sample(id, blue)[0];
  assert.ok(separation(rollei) >= 40);
  for (const id of ['foma-ortho-400-v1', 'kodak-panatomic-x-aerographic-ii-2412-v1', 'adox-scala-50-v1']) {
    assert.ok(separation(rollei) >= separation(id) + 35, id + ' green and blue grayscale separation');
  }
});

test('FP-100C softens saturated hues while bleach bypass restrains even strong reds', () => {
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const peel = 'fujifilm-fp-100c-v1', instax = 'fujifilm-instax-wide-color-v1';
  const polaroid = 'polaroid-color-sx-70-warm-fade-v1';
  const gray = (id, code) => luma(sample(id, [code, code, code]));
  const contrast = id => gray(id, 192) - gray(id, 64);
  for (const codes of [patches.sky, patches.foliage]) {
    assert.ok(spread(sample(peel, codes)) <= spread(sample(instax, codes)) - 12);
  }
  assert.ok(gray(peel, 0) <= gray(polaroid, 0) - 8);
  assert.ok(contrast(peel) >= contrast(polaroid) + 12);

  const bleach = 'bleach-bypass-v1', metropolis = 'lomochrome-metropolis-2021-v1';
  const red = [220, 52, 53];
  assert.ok(gray(bleach, 64) <= gray(metropolis, 64) - 5);
  assert.ok(contrast(bleach) >= contrast(metropolis) + 7);
  assert.ok(spread(sample(bleach, red)) <= .75 * spread(sample(metropolis, red)));
  assert.ok(spread(sample(bleach, patches.foliage)) <= .8 * spread(sample(metropolis, patches.foliage)));
});

test('TRI-X separates midtones and Ultra 50 emphasizes pale yellows', () => {
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const trix = 'kodak-tri-x-400-v1', hp5 = 'ilford-hp5-plus-v1', doublex = 'kodak-double-x-v1';
  const gray = (id, code) => sample(id, [code, code, code])[0];
  assert.ok(gray(trix, 64) <= gray(hp5, 64) - 4);
  assert.ok(gray(trix, 192) - gray(trix, 64) >= gray(hp5, 192) - gray(hp5, 64) + 10);
  assert.ok(gray(trix, 192) >= gray(doublex, 192) + 8);
  assert.ok(gray(trix, 236) - gray(trix, 224) >= 5 && gray(trix, 248) - gray(trix, 236) >= 5);

  const ultra = 'agfacolor-ultra-50-v1', velvia = 'fujichrome-velvia-50-v1';
  const yellow = [168, 160, 125];
  assert.ok(spread(sample(ultra, yellow)) >= spread(sample(velvia, yellow)) + 5);
  const blueMinusRed = ([r, , b]) => b - r;
  assert.ok(blueMinusRed(sample(velvia, patches.sky)) >= blueMinusRed(sample(ultra, patches.sky)) + 10);
});

test('Provia and RSX II offer separate levels of slide-film contrast', () => {
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const provia = 'fujichrome-provia-100f-v1', rsx = 'agfachrome-rsx-ii-50-v1';
  const e100 = 'kodak-ektachrome-e100-v1', velvia = 'fujichrome-velvia-50-v1';
  const gray = (id, code) => sample(id, [code, code, code])[0];
  const contrast = id => gray(id, 192) - gray(id, 64);
  assert.ok(contrast(provia) <= contrast(e100) - 10);
  assert.ok(contrast(rsx) >= contrast(provia) + 24);
  for (const id of [provia, rsx]) {
    assert.ok(spread(sample(id, patches.sky)) <= spread(sample(velvia, patches.sky)) - 14);
    assert.ok(gray(id, 236) - gray(id, 224) >= 5 && gray(id, 248) - gray(id, 236) >= 5);
  }
});

test('P30 preserves steps in deep shadows, Washi lowers green, and Superia separates foliage and violet', () => {
  const p30 = 'ferrania-p30-v1', washi = 'film-washi-e-pcb-v1', superia = 'fujicolor-superia-200-v1';
  const sample = (id, codes) => rgb8(interpolate(byId.get(id).table, codes.map(code => code / 255)));
  const gray = (id, code) => sample(id, [code, code, code])[0];
  for (const id of ['kodak-tri-x-400-v1', 'kodak-double-x-v1', 'adox-scala-50-v1']) {
    assert.ok(gray(p30, 64) <= gray(id, 64) - 4);
  }
  for (const [low, high] of [[0, 8], [8, 16], [16, 24], [24, 32], [224, 236], [236, 248]]) {
    assert.ok(gray(p30, high) - gray(p30, low) >= 2);
  }
  const red = [196, 45, 45], green = [45, 196, 45], blue = [45, 45, 196];
  assert.ok(sample(washi, red)[0] > sample(washi, blue)[0] + 30);
  assert.ok(sample(washi, blue)[0] > sample(washi, green)[0] + 30);
  for (const input of [[57, 148, 48], [106, 66, 162]]) {
    assert.ok(spread(sample(superia, input)) >= spread(input) + 7);
  }
  assert.ok(spread(sample(superia, patches.skinMedium)) <= spread(patches.skinMedium) + 2);
});

test('Switch Azure swaps red and blue at every grid node', () => {
  const { table } = byId.get('harman-switch-azure-v1');
  for (let b = 0; b <= steps; b++) {
    for (let g = 0; g <= steps; g++) {
      for (let r = 0; r <= steps; r++) {
        const at = index(r, g, b);
        assert.equal(table[at], b / steps);
        assert.equal(table[at + 1], g / steps);
        assert.equal(table[at + 2], r / steps);
      }
    }
  }
  for (const input of [patches.sky, patches.skinMedium, patches.foliage, [64, 64, 64]]) {
    const [r, g, b] = input;
    assert.deepEqual(rgb8(interpolate(table, input.map(code => code / 255))), [b, g, r]);
  }
});

function reversalBoundaries({ meta: { id }, table }) {
  let min = Infinity, max = -Infinity, clipped = 0;
  const nodeLuma = new Float64Array(table.length / 3);
  const minOwnChannelStep = [Infinity, Infinity, Infinity];
  const stride = [1, size, size ** 2];
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const i = index(r, g, b), point = [r, g, b];
        nodeLuma[i / 3] = luma(table.subarray(i, i + 3));
        for (let c = 0; c < 3; c++) {
          const value = table[i + c];
          min = Math.min(min, value);
          max = Math.max(max, value);
          clipped += Number(value === 0 || value === 1);
          if (point[c] < steps) {
            minOwnChannelStep[c] = Math.min(minOwnChannelStep[c], table[i + 3 * stride[c] + c] - value);
          }
        }
      }
    }
  }
  let minLumaDirection = Infinity;
  // The derivative along an equal RGB increase is multi-affine in each cell.
  // Its extrema occur at the eight corners, where it is the sum of three edge slopes.
  for (let b = 0; b < steps; b++) {
    for (let g = 0; g < steps; g++) {
      for (let r = 0; r < steps; r++) {
        const low = index(r, g, b) / 3;
        for (let corner = 0; corner < 8; corner++) {
          const rOffset = corner & 1, gOffset = (corner >> 1 & 1) * size, bOffset = (corner >> 2) * size ** 2;
          const at = low + rOffset + gOffset + bOffset;
          const red = at - rOffset, green = at - gOffset, blue = at - bOffset;
          const delta = nodeLuma[red + 1] - nodeLuma[red] + nodeLuma[green + size] - nodeLuma[green]
            + nodeLuma[blue + size ** 2] - nodeLuma[blue];
          minLumaDirection = Math.min(minLumaDirection, delta);
        }
      }
    }
  }
  assert.equal(clipped, 0, id + ' hard-clipped lattice channels');
  assert.ok(minOwnChannelStep.every(value => value > 0), id + ' own-channel axis reversal: ' + minOwnChannelStep);
  assert.ok(minLumaDirection > 0, id + ' equal-RGB luma reversal: ' + minLumaDirection);
  return { min: round(min), max: round(max), clipped, minOwnChannelStep: minOwnChannelStep.map(round),
    minLumaDirection: round(minLumaDirection), cellCornersChecked: 8 * steps ** 3 };
}

function saturationRamps(table) {
  const hues = [[1, 0, 0], [1, .5, 0], [1, 1, 0], [.5, 1, 0], [0, 1, 0], [0, 1, .5],
    [0, 1, 1], [0, .5, 1], [0, 0, 1], [.5, 0, 1], [1, 0, 1], [1, 0, .5]];
  const bands = [[0, .30], [0, 1], [.32, .72], [.67, 1]];
  let minStep = Infinity;
  for (const [low, high] of bands) {
    for (const hue of hues) {
      const anchor = hue.map(v => low + (high - low) * v), neutral = luma(anchor);
      let previous = spread(interpolate(table, [neutral, neutral, neutral]));
      for (let i = 1; i <= 256; i++) {
        const rgb = anchor.map(v => neutral + (v - neutral) * i / 256);
        const chroma = spread(interpolate(table, rgb));
        minStep = Math.min(minStep, chroma - previous);
        assert.ok(chroma > previous, 'Kodachrome saturation reversal at ' + [low, high, ...hue, i]);
        previous = chroma;
      }
    }
  }
  return { ramps: bands.length * hues.length, stepsPerRamp: 256, minStep: round(minStep) };
}

test('two-color print compresses the blue record and preserves gray', () => {
  const look = byId.get('two-color-print-v1');
  const output = rgb => interpolate(look.table, rgb);
  const blue = output([0, 0, 1]);
  const green = output([0, 1, 0]);
  const red = output([1, 0, 0]);
  assert.ok(blue[2] < .4 && blue[2] > blue[1] && blue[1] > blue[0]);
  assert.ok(green[2] > green[1] && green[1] > green[0]);
  assert.ok(red[0] > red[1] && red[1] > red[2]);
  const encoding = value => 1.055 * value ** (1 / 2.4) - .055;
  // These different RGB inputs have matching red and green filter responses in linear light.
  const neutral = rgb8(output([.35, .35, .35].map(encoding)));
  const moreBlue = rgb8(output([.3478, .3328, .5328].map(encoding)));
  assert.ok(spread(neutral) <= 1);
  assert.ok(moreBlue.every((channel, i) => Math.abs(channel - neutral[i]) <= 1));
});

test('reversal LUT boundaries, patch differences and published LUT hashes', () => {
  const preserved = Object.fromEntries(Object.keys(approvedSha256).map(id => [id, byId.get(id)?.meta.sha256]));
  assert.deepEqual(preserved, approvedSha256);
  console.log(JSON.stringify({ approvedSha256Verified: preserved }));

  const comparisonPatches = { gray25: [64, 64, 64], gray50: [128, 128, 128], gray75: [191, 191, 191], ...patches };
  for (const [id, reference] of reversalPairs) {
    const look = byId.get(id), baseline = byId.get(reference);
    const comparison = Object.fromEntries(Object.entries(comparisonPatches).map(([name, codes]) => {
      const input = codes.map(v => v / 255);
      const output = interpolate(look.table, input), ref = interpolate(baseline.table, input);
      const [l, a, b] = lab(output), [refL, refA, refB] = lab(ref);
      const lookRgb8 = rgb8(output), referenceRgb8 = rgb8(ref);
      return [name, { inputRgb8: codes, lookRgb8, referenceRgb8,
        deltaRgb8: lookRgb8.map((value, c) => value - referenceRgb8[c]),
        deltaLStar: round(l - refL), deltaChroma: round(Math.hypot(a, b) - Math.hypot(refA, refB)),
        deltaE76: round(Math.hypot(l - refL, a - refA, b - refB)) }];
    }));
    const boundaries = reversalBoundaries(look);
    if (look.meta.category === 'monochrome-reversal') {
      assert.ok(comparison.gray25.deltaRgb8[0] <= -4 && comparison.gray75.deltaRgb8[0] >= 7);
      assert.ok(comparison.skinLight.deltaRgb8[0] >= 8 && comparison.foliage.deltaRgb8[0] <= -2
        && comparison.sky.deltaRgb8[0] <= -4);
    } else {
      assert.ok(comparison.gray25.deltaRgb8[0] <= -6 && comparison.gray50.deltaRgb8[0] <= -3);
      assert.ok(comparison.skinLight.deltaE76 < 6 && comparison.foliage.deltaChroma < -7 && comparison.sky.deltaLStar < -1);
      boundaries.saturation = saturationRamps(look.table);
    }
    console.log(JSON.stringify({ id, reference, boundaries, comparison }));
  }
});

function compareToOracle(actual, baseline, table, max, stride, strength, label) {
  assert.equal(actual.length, baseline.length, label);
  let maxCodeError = 0, offByOne = 0;
  for (let i = 0; i < baseline.length; i += stride) {
    const rgb = Array.from(baseline.subarray(i, i + 3), v => v / max);
    const lookup = interpolate(table, rgb);
    for (let c = 0; c < 3; c++) {
      const expected = baseline[i + c] + (lookup[c] * max - baseline[i + c]) * strength / 100;
      const error = Math.abs(actual[i + c] - Math.round(expected));
      // Mathematically equal interpolation orders can round opposite ways only at a code midpoint.
      assert.ok(error === 0 || (error === 1 && Math.abs(expected % 1 - .5) < 1e-8),
        label + ' channel ' + (i + c) + ': ' + actual[i + c] + ' vs ' + expected);
      offByOne += error;
      maxCodeError = Math.max(maxCodeError, error);
    }
    if (stride === 4) assert.equal(actual[i + 3], baseline[i + 3], label + ' alpha');
  }
  if (strength === 0) assert.deepEqual(actual, baseline, label);
  if (strength === 100) assert.notDeepEqual(actual, baseline, label);
  return { maxCodeError, offByOne };
}

function boundaryCoverage(samples, stride, codes) {
  const max = codes.at(-1);
  const seen = [new Set(), new Set(), new Set()];
  const corners = new Set();
  for (let i = 0; i < samples.length; i += stride) {
    const rgb = samples.subarray(i, i + 3);
    rgb.forEach((value, c) => seen[c].add(value));
    if (rgb.every(value => value === 0 || value === max)) corners.add(rgb.join(','));
  }
  for (const axis of seen) assert.ok(codes.every(code => axis.has(code)), 'rendered boundary code coverage');
  return { codesPerAxis: codes, corners: [...corners] };
}

test('fixed LightCraft WASM generic external cube: preview, U16, PNG16 and JPEG', async () => {
  const wasm = await readFile(new URL('pkg/lightcraft_bridge_bg.wasm', bridgeDir));
  const { revision, process } = JSON.parse(await readFile(new URL('control-schema.json', bridgeDir), 'utf8'));
  await init({ module_or_path: wasm });
  console.log(JSON.stringify({ node: globalThis.process.version, wasmSha256: hash(wasm) }));
  const settings = JSON.stringify({ format: 'photoframe-lightcraft', version: 2, revision, process, controls: {} });
  const width = 71, height = 59;
  const boundaryCodes = [0, 1, 257, 2047, 2048, 2049, 65278, 65534, 65535];
  const boundaryPixels = boundaryCodes.flatMap(r => boundaryCodes.flatMap(g => boundaryCodes.map(b => [r, g, b])));
  const source = rgbPng(width, height, 16, (x, y) => boundaryPixels[y * width + x] ?? [
    (x * 1091 + y * 107) & 65535, (x * 751 + y * 1451) & 65535, (x * 2411 + y * 391) & 65535,
  ]);
  const sourceHash = hash(source);
  const photo = new LightCraftPhoto(source);
  function preview(lut, strength) {
    const frame = photo.render_settings(settings, width, height);
    try {
      assert.deepEqual([frame.width, frame.height], [width, height]);
      if (lut) frame.apply_external_look(lut, strength);
      return frame.take_rgba();
    } finally { frame.free(); }
  }
  function rgb16(lut, strength) {
    const frame = lut ? photo.export_rgb16_external(settings, width, lut, strength) : photo.export_rgb16(settings, width, '');
    try {
      assert.deepEqual([frame.width, frame.height], [width, height]);
      return frame.take_samples();
    } finally { frame.free(); }
  }
  function encoded(format, lut, strength) {
    const options = JSON.stringify({ format, maxEdge: width });
    const frame = lut ? photo.export_encoded_external(settings, options, lut, strength) : photo.export_encoded(settings, options);
    try {
      assert.deepEqual([frame.width, frame.height], [width, height]);
      return frame.take_bytes();
    } finally { frame.free(); }
  }
  try {
    const baseline8 = preview(), baseline16 = rgb16();
    const boundary8Length = boundaryPixels.length * 4;
    const boundary16Length = boundaryPixels.length * 3;
    const boundary8 = baseline8.subarray(0, boundary8Length), boundary16 = baseline16.subarray(0, boundary16Length);
    // The LUT receives rendered sRGB codes; the pre-LUT render can shift mixed RGB16 primaries.
    const rgba8Coverage = boundaryCoverage(boundary8, 4, [...new Set(boundaryCodes.map(v => Math.round(v / 257)))]);
    const rgb16Coverage = boundaryCoverage(boundary16, 3, boundaryCodes);
    assert.equal(rgba8Coverage.corners.length, 8);
    console.log(JSON.stringify({ renderedBoundaryCoverage: { rgba8: rgba8Coverage, rgb16: rgb16Coverage } }));
    const baselinePng = encoded('png16'), baselineJpeg = encoded('jpeg');
    const baseDeep = readRgb16(baselinePng);
    assert.deepEqual(baseDeep.samples, baseline16);
    assert.ok(baseDeep.icc?.length, 'baseline PNG16 has sRGB ICC');
    for (const { meta: { id }, text, table } of rows) {
      const lut = new ExternalLut(text);
      const checks = [];
      try {
        for (const strength of [0, 37, 100]) {
          const output8 = preview(lut, strength), output16 = rgb16(lut, strength);
          const png = encoded('png16', lut, strength);
          const deep = readRgb16(png);
          assert.deepEqual(deep.samples, output16, id + ' PNG16');
          assert.deepEqual(deep.icc, baseDeep.icc, id + ' PNG16 ICC');
          const jpeg = encoded('jpeg', lut, strength);
          if (strength === 0) {
            assert.deepEqual(png, baselinePng, id + ' PNG16 0% bytes');
            assert.deepEqual(jpeg, baselineJpeg, id + ' JPEG 0% bytes');
          }
          if (strength === 100) {
            assert.notDeepEqual(jpeg, baselineJpeg, id + ' JPEG 100% changes');
            assert.deepEqual(Array.from(jpeg.slice(0, 3)), [255, 216, 255]);
          }
          checks.push({ strength,
            rgba8: compareToOracle(output8, baseline8, table, 255, 4, strength, id + ' RGBA8'),
            rgb16: compareToOracle(output16, baseline16, table, 65535, 3, strength, id + ' RGB16'),
            boundaryRgba8: compareToOracle(output8.subarray(0, boundary8Length), boundary8,
              table, 255, 4, strength, id + ' boundary RGBA8'),
            boundaryRgb16: compareToOracle(output16.subarray(0, boundary16Length), boundary16,
              table, 65535, 3, strength, id + ' boundary RGB16') });
        }
      } finally { lut.free(); }
      console.log(JSON.stringify({ id, pixels: width * height, boundaryPixels: boundaryPixels.length,
        checks, png16SampleParity: true, jpeg0Bytes: true }));
    }
    assert.equal(hash(source), sourceHash, 'source PNG changed');
  } finally { photo.free(); }
});
