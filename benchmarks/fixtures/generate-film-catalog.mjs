import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import portra160NcFit from './film-reference/portra-160nc-fit.json' with { type: 'json' };
import harmanRedFit from './film-reference/harman-red-125-fit.json' with { type: 'json' };
import fp4Projection from './film-reference/ilford-fp4-projection.json' with { type: 'json' };

const publicDir = new URL('../../apps/editor/public/film-luts/', import.meta.url);
const catalogFile = new URL('../../apps/editor/src/filmCatalogData.ts', import.meta.url);
export const size = 33;
const steps = size - 1;
const clamp = (value) => Math.max(0, Math.min(1, value));
const luma = ([r, g, b]) => .2126 * r + .7152 * g + .0722 * b;
const decodeSrgb = code => code <= .04045 ? code / 12.92 : ((code + .055) / 1.055) ** 2.4;
const encodeSrgb = light => light <= .0031308 ? 12.92 * light : 1.055 * light ** (1 / 2.4) - .055;

// Uniform knots on a display-code axis, with monotone cubic Hermite interpolation.
function tone(knots) {
  const last = knots.length - 1;
  const secants = knots.slice(1).map((value, i) => value - knots[i]);
  assert.ok(knots.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  assert.ok(secants.every(slope => slope > 0));
  const tangents = [secants[0]];
  for (let i = 1; i < last; i++) {
    const left = secants[i - 1], right = secants[i];
    tangents.push(2 * left * right / (left + right));
  }
  tangents.push(secants[last - 1]);
  return value => {
    const position = clamp(value) * last;
    const i = Math.min(Math.floor(position), last - 1);
    const t = position - i, inverse = 1 - t;
    return inverse * inverse * ((1 + 2 * t) * knots[i] + t * tangents[i])
      + t * t * ((3 - 2 * t) * knots[i + 1] - inverse * tangents[i + 1]);
  };
}

function smoothstep(min, max, value) {
  const t = clamp((value - min) / (max - min));
  return t * t * (3 - 2 * t);
}

function softPositive(value, knee) {
  if (value <= 0) return 0;
  if (value >= knee) return value - knee / 2;
  return value * value / (2 * knee);
}

// Roll each channel toward its boundary without a hard clip or a jump in the other channels.
function fitGamut(base, residual, kneeFraction = .72) {
  return base.map((value, i) => {
    const offset = residual[i];
    const room = offset >= 0 ? 1 - value : value;
    const knee = kneeFraction * room;
    const magnitude = Math.abs(offset);
    if (magnitude <= knee) return value + offset;
    const span = room - knee, excess = magnitude - knee;
    return value + Math.sign(offset) * (knee + excess * span / (span + excess));
  });
}

function colorTransform(knots, chroma) {
  const shape = tone(knots);
  return rgb => {
    const guide = luma(rgb);
    const value = shape(guide);
    return fitGamut([value, value, value], chroma(rgb, guide));
  };
}

// Ridge fit to the physical-print patches of the 5600 K web fixture.
// Rows weight midtone, contrast, toe/shoulder, red chroma and blue chroma.
const vision2383Weights = [
  [-0.05674096921937599, 0.0014730576598016496, -0.048769532555450884],
  [0.06462294098363784, 0.08427572124787427, -0.005688576717802468],
  [0.040949116126700394, -0.029537942622147737, -0.05598954043127912],
  [0.032473948719517774, -0.028278018936589162, -0.024266687822361223],
  [0.08500423601728807, -0.016887235120721614, -0.0027686334146030836],
];

function vision2383Print(rgb) {
  const [r, g, b] = rgb;
  const y = luma(rgb);
  const bell = 4 * y * (1 - y);
  const features = [bell, 4 * bell * (y - .5), 12 * bell * (y - .5) ** 2, r - y, b - y];
  const offsets = rgb.map((_, channel) => features.reduce(
    (sum, value, index) => sum + value * vision2383Weights[index][channel], 0));
  const base = rgb.map(value => .004 + .992 * value);
  const print = fitGamut(base, offsets, .82);
  // Near black or white the gamut knee can reverse the interpolated neutral ramp.
  const edgeDistance = Math.min(Math.max(...rgb), 1 - Math.min(...rgb));
  const ends = .25 * (1 - smoothstep(1 / steps, 5 / steps, edgeDistance));
  // Preserve more of the source color where warm skin can pick up a green cast.
  const warm = smoothstep(.05, .135, r - g) * smoothstep(.06, .18, r - b) * smoothstep(.025, .075, g - b);
  const original = ends + (1 - ends) * .43 * warm;
  return print.map((value, channel) => value + original * (base[channel] - value));
}

// Robust ridge fit to two MACO Digibase CN 200 C-41 and E-6 plates.
const crossProcessE6Weights = [
  [-0.19775497302401954, -0.21518969689361722, -0.04943706755811218],
  [-0.04379544180489721, -0.05337895289048442, 0.03468849047021403],
  [-0.008029443564540148, -0.012514757974919223, -0.0026373046849195694],
  [-0.010878293042020658, 0.00024312155359471345, -0.0009371319223808848],
  [0.0060812598511067375, 0.007673535732155169, 0.005706432744983445],
  [0.0017043619124013985, -0.00018484312786956288, 0.001520751420378307],
  [-8.026139371706207e-06, 0.00048542140084240846, -0.00046736395053936775],
];

function crossProcessE6(rgb) {
  const [r, , b] = rgb;
  const y = luma(rgb);
  const axis = 2 * y - 1;
  const bell = 4 * y * (1 - y);
  const features = [bell, bell * axis, bell * (axis * axis - 1 / 3), r - y, b - y, (r - y) * axis, (b - y) * axis];
  const base = rgb.map(value => .005 + .99 * value);
  const offsets = base.map((_, channel) => features.reduce(
    (sum, value, index) => sum + value * crossProcessE6Weights[index][channel], 0));
  return fitGamut(base, offsets, .80);
}

function portra160Nc(rgb) {
  const [r, , b] = rgb;
  const y = luma(rgb);
  const axis = 2 * y - 1;
  const bell = 4 * y * (1 - y);
  const features = [bell, bell * axis, r - y, b - y, (r - y) * axis, (b - y) * axis];
  const offsets = rgb.map((_, channel) => features.reduce(
    (sum, value, index) => sum + value * portra160NcFit.weights[index][channel], 0));
  const exposure = luma(offsets);
  const colorWeight = smoothstep(0, .12, Math.max(...rgb) - Math.min(...rgb));
  const correction = offsets.map(offset => exposure + colorWeight * (offset - exposure));
  const base = rgb.map(value => .004 + .992 * value);
  // Use the gentler fit and preserve gray balance independently of the scan's color cast.
  return fitGamut(base, correction, .80).map((value, i) => (value + rgb[i]) / 2);
}

function twoColorPrint(rgb) {
  const [r, g, b] = rgb.map(decodeSrgb);
  // Model only the red and green capture records of the historical two-color process.
  const red = .88 * r + .10 * g + .02 * b;
  const green = .08 * r + .84 * g + .08 * b;
  const luminance = .43 * red + .57 * green;
  const light = encodeSrgb(luminance);
  const contrast = .008 + .984 * (light + .22 * light * (1 - light) * (2 * light - 1));
  const difference = (red - green) / (red + green + .055);
  const chroma = difference * 4 * light * (1 - light);
  return fitGamut([contrast, contrast, contrast], [.28 * chroma, -.09 * chroma, -.21 * chroma], .77);
}

function ilfordFp4Plus(rgb) {
  const light = rgb.reduce(
    (sum, value, channel) => sum + decodeSrgb(value) * fp4Projection.linearMix[channel], 0);
  const guide = encodeSrgb(light);
  const midtone = smoothstep(.36, .66, guide);
  const shoulder = clamp((guide - .70) / .30);
  const value = .005 + .99 * (guide + .38 * guide * (1 - guide) * (2 * guide - 1))
    + .037 * midtone * (1 - smoothstep(.70, 1, guide)) - .018 * shoulder * shoulder;
  return [value, value, value];
}

const monochromeTone = tone([.012, .099, .224, .365, .511, .654, .787, .902, .991]);
const monochromeReversalTone = tone([.008, .078, .199, .354, .518, .684, .827, .929, .994]);
const ortho400Tone = tone([.010, .087, .210, .354, .509, .668, .814, .924, .992]);
const doubleXTone = tone([.008, .070, .187, .340, .500, .650, .781, .894, .987]);
const redscaleTones = [
  tone([.018, .148, .304, .482, .644, .780, .886, .955, .990]),
  tone([.008, .065, .152, .266, .395, .537, .678, .800, .909]),
  tone([.010, .042, .082, .136, .208, .302, .427, .579, .748]),
];
const redrumTones = [
  tone([.010, .105, .251, .426, .608, .766, .887, .959, .991]),
  tone([.006, .046, .112, .205, .334, .490, .655, .813, .939]),
  tone([.009, .032, .057, .095, .182, .296, .435, .585, .778]),
];

function cinestillRedrum([r, g, b]) {
  const guide = luma([r, g, b]);
  const deepRed = softPositive(r - Math.max(g, b), .14);
  const amber = softPositive(Math.min(r, g) - b, .14) * (1 - smoothstep(.10, .27, r - g));
  const cool = softPositive(b - Math.max(r, g), .18) * smoothstep(.30, .62, guide);
  const fade = smoothstep(.03, .23, guide);
  const base = redrumTones.map(shape => shape(guide));
  return fitGamut(base, [
    fade * (.22 * (r - guide) + .26 * deepRed - .09 * cool),
    fade * (.16 * (g - guide) - .22 * deepRed + .25 * amber),
    fade * (.08 * (b - guide) - .09 * deepRed - .10 * amber + .07 * cool),
  ]);
}

function harmanRed125(rgb) {
  const [r, g, b] = rgb;
  const guide = luma(rgb);
  const axis = 2 * guide - 1;
  const bell = 4 * guide * (1 - guide);
  const green = Math.max(g - Math.max(r, b), 0);
  const features = [bell, bell * axis, bell * (axis * axis - 1 / 3), r - guide, b - guide, green];
  const base = cinestillRedrum(rgb);
  const offsets = base.map((_, channel) => features.reduce(
    (sum, value, index) => sum + value * harmanRedFit.weights[index][channel], 0));
  const fitted = fitGamut(base, offsets, .84);
  // Keep part of the prior neutral-channel slope even at the brightest grid points.
  return fitted.map((value, channel) => base[channel] + harmanRedFit.retainedCorrection * (value - base[channel]));
}

function astia100F(rgb) {
  const [r, g, b] = rgb;
  const guide = luma(rgb);
  const gray = .006 + .988 * (guide - .075 * guide * (1 - guide) * (1 - 2 * guide));
  const skin = Math.max(Math.min(r - g, g - b), 0);
  const lightSkin = Math.min(skin / .045, 1) * Math.max(guide - .49, 0) * Math.min(4 * (1 - guide), 1);
  const darkGreen = Math.max(Math.min(g - r, r - b), 0) * (1 - guide);
  const chroma = rgb.map(value => .97 * (value - guide));
  return fitGamut([gray, gray, gray], [
    chroma[0] + .025 * lightSkin + .21 * darkGreen,
    chroma[1] - .05 * lightSkin - .14 * darkGreen,
    chroma[2] + .16 * lightSkin - .22 * darkGreen,
  ], .78);
}

function lomoSunkissed(rgb) {
  const [r, g, b] = rgb;
  const guide = luma(rgb);
  const span = Math.max(r, g, b) - Math.min(r, g, b);
  const color = smoothstep(.03, .14, span);
  const blue = smoothstep(.025, .4, b - Math.max(r, g));
  const green = smoothstep(.015, .25, g - Math.max(r, b));
  const warm = smoothstep(.06, .38, Math.min(r, g) - b);
  const red = smoothstep(.02, .35, r - Math.max(g, b));
  const paleHighlight = smoothstep(.56, .88, guide) * (1 - smoothstep(.08, .32, span));
  const pink = smoothstep(.02, .28, r - g) * smoothstep(-.08, .045, b - g);
  const skin = smoothstep(.016, .19, r - b) * smoothstep(.01, .19, r - g) * (1 - smoothstep(.18, .42, span));
  const violet = smoothstep(.015, .22, b - g) * smoothstep(0, .17, r - g);
  const saturation = .81 - .29 * blue + .13 * red - .26 * pink - .16 * paleHighlight;
  const tonalRange = smoothstep(0, .12, guide) * (1 - smoothstep(.72, 1, guide));
  const tone = guide + (.46 + .09 * color) * guide * (1 - guide) * (2 * guide - 1)
    - .011 * tonalRange + .019 * skin * smoothstep(.32, .74, guide);
  const cast = tonalRange * color;
  // Apply the warm tint to chromatic pixels so the neutral ramp stays neutral.
  return [
    tone + saturation * (r - guide) + cast * (.021 + .017 * blue + .010 * green - .030 * pink),
    tone + saturation * (g - guide) + cast * (-.006 - .038 * green - .019 * warm + .037 * skin + .016 * pink),
    tone + saturation * (b - guide) + cast * (-.035 - .021 * blue - .008 * warm - .072 * violet),
  ].map(value => {
    // Match the identity slope at the knee and approach the code boundary smoothly.
    const knee = .025;
    const distance = Math.min(value, 1 - value);
    if (distance >= knee) return value;
    const softened = knee * knee / (2 * knee - distance);
    return value < .5 ? softened : 1 - softened;
  });
}

export const recipes = [
  {
    id: 'fujicolor-pro-400h-v1',
    name: 'Fujicolor PRO 400H',
    maker: 'Fujifilm',
    aliases: ['후지필름', '후지컬러 프로 400H'],
    category: 'negative',
    status: 'discontinued',
    description: '공식 단종 컬러 네거티브에서 착안한 창작 룩. 중성 회색과 부드러운 피부 계조를 살리고 채도를 낮춥니다.',
    source: 'https://www.fujifilm.com/us/en/business/professional-photography/film/pro-400h',
    transform: colorTransform([.015, .137, .267, .397, .522, .647, .768, .884, .986],
      (rgb, guide) => rgb.map(value => .88 * (value - guide))),
  },
  {
    id: 'kodak-vision3-500t-v1',
    name: 'Kodak VISION3 500T',
    maker: 'Kodak',
    aliases: ['코닥 비전3', '5219'],
    category: 'cinema',
    status: 'unspecified',
    description: '텅스텐 영화용 네거티브에서 착안한 창작 룩. 밝은 쪽을 부드럽게 눌러 주고 그림자에 푸른 기를 더합니다.',
    source: 'https://www.kodak.com/en/motion/product/camera-films/500t-5219-7219/',
    transform: colorTransform([.016, .128, .251, .383, .520, .655, .777, .888, .982],
      (rgb, guide) => {
        const shadow = 4 * guide * (1 - guide) ** 2;
        return rgb.map((value, i) => .94 * (value - guide) + [-.028, .004, .036][i] * shadow);
      }),
  },
  {
    id: 'kodak-aerochrome-iii-1443-v1',
    name: 'Kodak AEROCHROME III 1443',
    maker: 'Kodak',
    aliases: ['코닥 에어로크롬', '항공용', '적외선'],
    category: 'aerial',
    status: 'unspecified',
    description: '항공 적외선 필름의 가색에서 착안한 창작 룩. 가시광 RGB의 녹색을 붉게 바꾸며 실제 근적외선 정보가 없는 사진에 적용합니다.',
    source: 'https://www.kodak.com/content/pdfs/amc/Specifications-and-Characteristics-of-KODAK-Aerial-Films-datasheet-EN.pdf',
    transform: colorTransform([.009, .104, .230, .374, .525, .671, .797, .909, .990],
      ([r, g, b], guide) => {
        const red = r - guide, green = g - guide, blue = b - guide;
        const greenSignal = softPositive(g - .48 * r - .52 * b, .15) * smoothstep(-.12, .52, g - b);
        return [
          1.30 * greenSignal + .22 * red - .11 * blue,
          .64 * red - .53 * greenSignal + .32 * blue,
          .32 * green + .82 * blue + .40 * greenSignal,
        ];
      }),
  },
  {
    id: 'kodak-ektachrome-e100-v1',
    name: 'Kodak Ektachrome E100',
    maker: 'Kodak',
    aliases: ['코닥 엑타크롬', '슬라이드'],
    category: 'reversal',
    status: 'unspecified',
    description: '주광용 슬라이드 필름에서 착안한 창작 룩. 중성 회색을 유지하며 중간톤 대비와 색의 선명함을 높입니다.',
    source: 'https://www.kodak.com/en/still-film/product/professional/ektachrome-e100-film/',
    transform: colorTransform([.005, .100, .223, .364, .507, .650, .785, .900, .991],
      ([r, g, b], guide) => {
        const warm = smoothstep(.015, .25, r - g) * smoothstep(.015, .22, g - b);
        return [r, g, b].map(value => (1.18 - .15 * warm) * (value - guide));
      }),
  },
  {
    id: 'ilford-hp5-plus-v1',
    name: 'ILFORD HP5 Plus',
    maker: 'ILFORD',
    aliases: ['일포드 HP5 플러스'],
    category: 'monochrome',
    status: 'unspecified',
    description: 'ISO 400 흑백 네거티브에서 착안한 창작 룩. 그림자와 중간톤을 구분하는 중간 대비의 흑백입니다.',
    source: 'https://www.ilfordphoto.com/hp5-plus-sheet-film',
    transform: ([r, g, b]) => {
      const gray = monochromeTone(.28 * r + .61 * g + .11 * b);
      return [gray, gray, gray];
    },
  },
  {
    id: 'lomography-redscale-xr-v1',
    name: 'Lomography Redscale XR',
    maker: 'Lomography',
    aliases: ['로모그래피 레드스케일'],
    category: 'redscale',
    status: 'unspecified',
    description: '레드스케일에서 착안한 창작 룩. 붉은 중간톤과 주황색을 거쳐 밝은 부분을 황금빛으로 물들입니다.',
    source: 'https://shop.lomography.com/us/lomography-redscale-xr-35-mm-iso-50-200',
    transform: rgb => {
      const guide = luma(rgb);
      const base = redscaleTones.map(shape => shape(guide));
      return fitGamut(base, [0.32, 0.24, 0.13].map((weight, i) => weight * (rgb[i] - guide)));
    },
  },
  {
    id: 'lomochrome-purple-v1',
    name: 'LomoChrome Purple',
    maker: 'Lomography',
    aliases: ['로모그래피 로모크롬 퍼플'],
    category: 'lomography',
    status: 'unspecified',
    description: '색이 바뀌는 로모 필름에서 착안한 창작 룩. 녹색은 보라색으로, 노란색은 분홍으로, 밝은 파랑은 청록 쪽으로 옮깁니다.',
    source: 'https://www.lomography.com/magazine/353954-guide-to-lomography-color-shifting-film-stocks-lomochrome-purple',
    transform: colorTransform([.020, .137, .260, .388, .521, .651, .772, .883, .984],
      ([r, g, b], guide) => {
        const green = softPositive(g - .55 * r - .45 * b, .12) * smoothstep(-.02, .45, g - r);
        const yellow = softPositive((r + g) / 2 - b, .15)
          * smoothstep(-.44, .31, g - r) * smoothstep(-.45, .22, r - g);
        const blue = softPositive(b - g, .12) * smoothstep(0, .28, b - r);
        return [
          .87 * (r - guide) + .84 * green + .42 * yellow - .16 * blue,
          .82 * (g - guide) - .98 * green - .96 * yellow + .33 * blue,
          .82 * (b - guide) + 1.40 * green + 1.90 * yellow - .10 * blue,
        ];
      }),
  },
  {
    id: 'fomapan-r-100-v1',
    name: 'FOMAPAN R 100',
    maker: 'Foma',
    aliases: ['포마팬 R 100', '포마판 R 100', '흑백 슬라이드'],
    category: 'monochrome-reversal',
    status: 'unspecified',
    description: 'ISO 100 흑백 리버설에서 착안한 창작 룩. 그림자를 깊게 잡고 중간톤 대비를 높이며 밝은 부분의 계조를 남깁니다.',
    source: 'https://www.foma.cz/fr/foampan-r-100',
    transform: ([r, g, b]) => {
      const gray = monochromeReversalTone(.34 * r + .58 * g + .08 * b);
      return [gray, gray, gray];
    },
  },
  {
    id: 'kodak-kodachrome-64-v1',
    name: 'Kodak Kodachrome 64',
    maker: 'Kodak',
    aliases: ['코닥 코다크롬 64', '코다크롬', 'K-14'],
    category: 'reversal',
    status: 'discontinued',
    description: '주광용 컬러 리버설에서 착안한 창작 룩. 그림자는 깊고 피부는 은은하게 따뜻하며, 녹색은 차분하고 파란 하늘은 짙어집니다.',
    source: 'https://125px.com/docs/film/kodak/e88-2009_06.pdf',
    transform: colorTransform([.006, .074, .186, .327, .488, .649, .790, .904, .990],
      ([r, g, b], guide) => {
        const warm = smoothstep(.015, .20, r - g) * smoothstep(.01, .17, g - b);
        const foliage = smoothstep(.025, .30, g - r) * smoothstep(.02, .26, g - b);
        const sky = smoothstep(.025, .35, b - g) * smoothstep(.01, .26, g - r);
        const skinBias = .065 * warm * softPositive(r - b, .10);
        const foliageBias = .080 * foliage * softPositive(g - (r + b) / 2, .10);
        const skyBias = .070 * sky * softPositive(b - r, .10);
        const saturation = 1.10 - .13 * warm - .13 * foliage - .04 * sky;
        const boundaryChroma = (.72 + .28 * smoothstep(0, .16, guide))
          * (.84 + .16 * smoothstep(0, .12, 1 - guide));
        return [
          saturation * (r - guide) + skinBias + foliageBias - .50 * skyBias,
          saturation * (g - guide) + .10 * skinBias - .25 * foliageBias + .15 * skyBias,
          saturation * (b - guide) - .70 * skinBias - .35 * foliageBias - .30 * skyBias,
        ].map(channel => boundaryChroma * channel);
      }),
  },
  {
    id: 'fujichrome-velvia-50-v1',
    name: 'Fujichrome Velvia 50',
    maker: 'Fujifilm',
    aliases: ['후지필름', '후지크롬 벨비아 50'],
    category: 'reversal',
    status: 'unspecified',
    description: '주광용 컬러 리버설에서 착안한 창작 룩. 회색은 중성으로 유지하고 그림자를 깊게 잡으며 녹색과 파란색의 채도를 높입니다.',
    source: 'https://www.fujifilm.com/us/en/business/professional-photography/film/velvia-50',
    transform: colorTransform([.004, .076, .199, .353, .514, .674, .818, .929, .995],
      ([r, g, b], guide) => {
        const foliage = smoothstep(.01, .28, g - Math.max(r, b));
        const blue = smoothstep(.01, .30, b - Math.max(r, g));
        const warm = smoothstep(.015, .16, r - g) * smoothstep(.012, .16, g - b);
        const midtones = smoothstep(0, .20, guide) * smoothstep(0, .18, 1 - guide);
        const saturation = 1.06 + midtones * (.20 + .28 * foliage + .16 * blue - .14 * warm);
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'harman-phoenix-ii-200-v1',
    name: 'HARMAN Phoenix II 200',
    maker: 'HARMAN',
    aliases: ['하만 피닉스 II 200', '하만 피닉스 2'],
    category: 'negative',
    status: 'unspecified',
    description: '2세대 ISO 200 컬러 네거티브에서 착안한 창작 룩. 그림자와 밝은 부분의 계조를 남기고 따뜻한 색의 채도를 부드럽게 높입니다.',
    source: 'https://www.harmanphoto.co.uk/harman-phoenix-ii-35mm',
    transform: colorTransform([.019, .119, .240, .383, .529, .669, .796, .903, .981],
      ([r, g, b], guide) => {
        const warm = smoothstep(.015, .27, r - b) * smoothstep(-.05, .18, r - g);
        const blue = smoothstep(.04, .43, b - r);
        const amber = .065 * warm * softPositive(r - b, .12) * smoothstep(.25, .75, guide);
        const saturation = 1.03 + .13 * warm - .18 * blue;
        return [
          saturation * (r - guide) + .65 * amber,
          saturation * (g - guide) + .25 * amber,
          saturation * (b - guide) - amber,
        ];
      }),
  },
  {
    id: 'orwo-wolfen-nc500-v1',
    name: 'ORWO WOLFEN NC500',
    maker: 'ORWO',
    aliases: ['오르보 볼펜 NC500', '오르워 울펜 NC500'],
    category: 'negative',
    status: 'unspecified',
    description: '영화용 유제를 바탕으로 한 컬러 네거티브에서 착안한 창작 룩. 그림자의 채도를 낮추고 중간톤의 녹색을 살립니다.',
    source: 'https://orwo.shop/products/wolfen-nc500',
    transform: colorTransform([.024, .119, .239, .370, .503, .636, .765, .882, .979],
      ([r, g, b], guide) => {
        const foliage = smoothstep(.015, .32, g - Math.max(r, b));
        const midtones = smoothstep(.10, .46, guide) * (1 - smoothstep(.28, .70, guide));
        const saturation = .56 + .38 * smoothstep(.10, .50, guide);
        const green = .28 * midtones * foliage * softPositive(g - (r + b) / 2, .12);
        return [
          saturation * (r - guide) - .25 * green,
          saturation * (g - guide) + green,
          saturation * (b - guide) - .65 * green,
        ];
      }),
  },
  {
    id: 'foma-ortho-400-v1',
    name: 'FOMA Ortho 400',
    maker: 'Foma',
    aliases: ['포마 오르토 400', '포마 오쏘 400'],
    category: 'monochrome',
    status: 'unspecified',
    description: '오르토크로매틱 흑백 네거티브에서 착안한 창작 룩. 녹색은 밝게, 붉은색은 어둡게 표현합니다.',
    source: 'https://www.foma.cz/es/es/fomaortho',
    transform: ([r, g, b]) => {
      const gray = ortho400Tone(.08 * r + .73 * g + .19 * b);
      return [gray, gray, gray];
    },
  },
  {
    id: 'kodak-double-x-v1',
    name: 'Kodak Eastman Double-X',
    maker: 'Kodak',
    aliases: ['코닥 더블 엑스', '이스트만 더블 엑스', '5222', '7222'],
    category: 'monochrome',
    status: 'unspecified',
    description: '영화용 흑백 네거티브에서 착안한 창작 룩. 그림자는 깊게 잡고 중간톤 대비를 높이며 밝은 계조는 부드럽게 이어집니다.',
    source: 'https://www.kodak.com/en/motion/product/camera-films/eastman-double-x-black-white-5222-7222/',
    transform: ([r, g, b]) => {
      const gray = doubleXTone(.32 * r + .53 * g + .15 * b);
      return [gray, gray, gray];
    },
  },
  {
    id: 'lomochrome-turquoise-v1',
    name: 'LomoChrome Turquoise',
    maker: 'Lomography',
    aliases: ['로모그래피 로모크롬 터쿼이즈', '로모크롬 터콰이즈'],
    category: 'lomography',
    status: 'unspecified',
    description: '색이 바뀌는 로모 필름에서 착안한 창작 룩. 따뜻한 색은 파랑과 청록으로, 녹색은 에메랄드빛으로, 파란 하늘은 황금빛으로 옮깁니다.',
    source: 'https://www.lomography.com/school/what-are-lomochrome-films-fa-g3ebpber',
    transform: colorTransform([.017, .113, .232, .370, .519, .665, .797, .909, .985],
      ([r, g, b], guide) => {
        const warm = softPositive(r - b, .12) * (1 - smoothstep(.02, .34, g - r));
        const blue = softPositive(b - r, .12) * (1 - smoothstep(.03, .45, g - b));
        const foliage = softPositive(g - .52 * r - .48 * b, .13)
          * smoothstep(.015, .35, g - r) * smoothstep(-.10, .25, g - b);
        return [
          .45 * (r - guide) - .94 * warm + .85 * blue - .32 * foliage,
          .49 * (g - guide) + .10 * warm + .45 * blue + .34 * foliage,
          .49 * (b - guide) + 1.04 * warm - 1.04 * blue + .45 * foliage,
        ];
      }),
  },
  {
    id: 'kodak-vision3-500t-2383-v1',
    name: 'Kodak VISION3 500T - 2383 Print',
    maker: 'Kodak',
    aliases: ['코닥 비전3', '5219', '2383 인화', '2383 프린트'],
    category: 'cinema',
    status: 'unspecified',
    description: '500T를 2383에 인화한 색에서 착안한 창작 룩. 그림자를 깊게 하고 밝은 초록과 푸른 중간톤을 분리합니다.',
    source: 'https://www.kodak.com/en/motion/product/post/print-films/vision-color-2383-3383/',
    transform: vision2383Print,
  },
  {
    id: 'adox-color-implosion-v1',
    name: 'ADOX Color Implosion',
    maker: 'ADOX',
    aliases: ['아독스 컬러 임플로전', '아독스 컬러 임플로션'],
    category: 'negative',
    status: 'discontinued',
    description: '단종된 실험용 컬러 네거티브에서 착안한 창작 룩. 색을 회색에 가깝게 누르면서 청록과 노랑을 남기고 붉은색을 강조합니다.',
    source: 'https://www.adox.de/adox-color-implosion/',
    transform: colorTransform([.031, .132, .254, .381, .511, .631, .746, .857, .965],
      ([r, g, b], guide) => {
        const red = smoothstep(.12, .49, r - Math.max(g, b));
        const cyan = softPositive((g + b) / 2 - r, .15) * smoothstep(.04, .32, Math.max(g, b) - r);
        const yellow = softPositive((r + g) / 2 - b, .16)
          * smoothstep(.035, .28, Math.min(r, g) - b) * (1 - smoothstep(.11, .29, r - g));
        const saturation = .63 + .53 * red;
        return [
          saturation * (r - guide) - .35 * cyan + .20 * yellow,
          saturation * (g - guide) + .36 * cyan + .18 * yellow,
          saturation * (b - guide) + .52 * cyan - .31 * yellow,
        ];
      }),
  },
  {
    id: 'cinestill-800t-v1',
    name: 'CineStill 800T',
    maker: 'CineStill',
    aliases: ['씨네스틸 800T', '시네스틸 800T', '800Tungsten'],
    category: 'cinema',
    status: 'unspecified',
    description: '저조도 텅스텐 컬러 네거티브에서 착안한 창작 룩. 중간톤과 밝은 회색에 푸른 기를 더하고 전구빛의 따뜻한 색은 남깁니다.',
    source: 'https://help.cinestillfilm.com/hc/en-us/articles/360028874452-What-type-of-light-is-CineStill-800Tungsten-made-for',
    transform: colorTransform([.016, .103, .223, .357, .506, .651, .784, .899, .981],
      ([r, g, b], guide) => {
        const warm = smoothstep(.04, .32, r - b) * smoothstep(0, .22, r - g);
        const blue = smoothstep(.035, .42, b - r);
        const cool = 4 * guide * (1 - guide) * (1 - .78 * warm);
        const saturation = .91 + .15 * warm + .11 * blue;
        return [
          saturation * (r - guide) - .019 * cool,
          saturation * (g - guide) + .011 * cool,
          saturation * (b - guide) + .047 * cool,
        ];
      }),
  },
  {
    id: 'kodak-panatomic-x-aerographic-ii-2412-v1',
    name: 'Kodak Panatomic-X Aerographic II 2412',
    maker: 'Kodak',
    aliases: ['코닥 파나토믹-X', '파나토믹 엑스 에어로그래픽 II', '항공 흑백', '2412'],
    category: 'aerial-monochrome',
    status: 'unspecified',
    description: '항공 지도 제작과 정찰에 쓰인 흑백 필름에서 착안한 창작 룩. 붉은색은 밝게, 파란색은 어둡게 표현하고 중간톤을 뚜렷하게 구분합니다.',
    source: 'https://www.kodak.com/content/pdfs/amc/Specifications-and-Characteristics-of-KODAK-Aerial-Films-datasheet-EN.pdf',
    transform: (() => {
      const shape = tone([.010, .084, .200, .353, .525, .693, .827, .926, .991]);
      return ([r, g, b]) => {
        const gray = shape(.46 * r + .48 * g + .06 * b);
        return [gray, gray, gray];
      };
    })(),
  },
  {
    id: 'lomochrome-metropolis-2021-v1',
    name: 'LomoChrome Metropolis 2021',
    maker: 'Lomography',
    aliases: ['로모그래피 로모크롬 메트로폴리스', '메트로폴리스 2021'],
    category: 'lomography',
    status: 'unspecified',
    description: '2021년판 실험용 컬러 네거티브에서 착안한 창작 룩. 깊은 그림자와 강한 대비를 만들고 대부분의 색을 차분하게 누르면서 선명한 붉은색을 남깁니다.',
    source: 'https://shop.lomography.com/world/catalog/product/view/id/25984/s/2021-lomochrome-metropolis-120-iso-100-400/category/2421/',
    transform: colorTransform([.005, .060, .174, .325, .500, .682, .832, .933, .989],
      ([r, g, b], guide) => {
        const red = smoothstep(.12, .51, r - Math.max(g, b));
        const crimson = .075 * red * softPositive(r - g, .12);
        const saturation = .53 + .61 * red;
        return [
          saturation * (r - guide),
          saturation * (g - guide) - crimson,
          saturation * (b - guide) + .30 * crimson,
        ];
      }),
  },
  {
    id: 'kodak-aerocolor-iv-2460-v1',
    name: 'Kodak Aerocolor IV 2460',
    maker: 'Kodak',
    aliases: ['코닥 에어로컬러 IV', '에어로컬러 4', '항공 컬러', 'Aerocolor IV', '2460', 'AS-2652'],
    category: 'aerial-color',
    status: 'unspecified',
    description: '주광용 항공 컬러 네거티브에서 착안한 창작 룩. 지표의 녹색과 붉은색을 살리고 옅은 청회색의 푸른 기를 낮춥니다.',
    source: 'https://www.kodak.com/content/pdfs/amc/KODAK-AEROCOLOR-IV-Negative-Film-2460-datasheet-en.pdf',
    transform: colorTransform([.023, .148, .282, .410, .535, .657, .772, .879, .979],
      ([r, g, b], guide) => {
        const foliage = smoothstep(.025, .29, g - Math.max(r, b));
        const blueVeil = softPositive(b - r, .09) * smoothstep(.32, .67, guide)
          * (1 - smoothstep(.15, .45, b - r)) * smoothstep(-.03, .03, b - g);
        const saturation = .96 + .12 * foliage;
        return [
          saturation * (r - guide) + .16 * blueVeil,
          saturation * (g - guide) + .06 * blueVeil,
          saturation * (b - guide) - .50 * blueVeil,
        ];
      }),
  },
  {
    id: 'kodak-vision3-250d-v1',
    name: 'Kodak VISION3 250D',
    maker: 'Kodak',
    aliases: ['코닥 비전3 250D', '비전 3 주광', 'VISION3 250D', '5207', '7207', 'H-1-5207'],
    category: 'cinema',
    status: 'unspecified',
    description: '주광용 영화 네거티브에서 착안한 창작 룩. 회색과 피부색을 자연스럽게 유지하며 밝은 영역의 채도와 대비를 부드럽게 낮춥니다.',
    source: 'https://www.kodak.com/content/products-brochures/motion-picture/KODAK-VISION3-250D-5207-7207-technical-information.pdf',
    transform: colorTransform([.012, .115, .242, .377, .514, .652, .784, .895, .985],
      ([r, g, b], guide) => {
        const warm = smoothstep(.012, .20, r - g) * smoothstep(.012, .15, g - b);
        const saturation = 1.06 - .07 * warm - .10 * smoothstep(.70, 1, guide);
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'adox-scala-50-v1',
    name: 'ADOX Scala 50',
    maker: 'ADOX',
    aliases: ['아독스 스칼라 50', '스칼라 50 흑백 슬라이드', 'SCALA-50', 'ASA 50'],
    category: 'monochrome-reversal',
    status: 'unspecified',
    description: '초전정색성 흑백 리버설에서 착안한 창작 룩. 붉은 피사체를 조금 밝게 표현하고 깊은 검정과 선명한 밝은 계조를 살립니다.',
    source: 'https://www.adox.de/scala50-en/',
    transform: (() => {
      const shape = tone([.004, .066, .186, .342, .520, .695, .842, .944, .996]);
      return ([r, g, b]) => {
        const gray = shape(.405 * r + .475 * g + .120 * b);
        return [gray, gray, gray];
      };
    })(),
  },
  {
    id: 'cinestill-redrum-120-v1',
    name: 'CineStill REDRUM 120',
    maker: 'CineStill',
    aliases: ['씨네스틸 레드럼 120', '시네스틸 레드럼', 'REDRUM', 'Red Scale 200', 'EI 200'],
    category: 'redscale',
    status: 'unspecified',
    description: '800T 유제를 사용한 한정판 레드스케일에서 착안한 창작 룩. 붉은 피사체는 짙은 적색으로, 노란 조명과 밝은 부분은 호박색과 금색으로 표현합니다.',
    source: 'https://cinestillfilm.com/collections/cinestill-processing-supplies/products/redrum-red-scale-color-negative-film-iso-200-120-roll',
    transform: cinestillRedrum,
  },
  {
    id: 'ilford-xp2-super-v1',
    name: 'ILFORD XP2 SUPER',
    maker: 'ILFORD',
    aliases: ['일포드 XP2 슈퍼', '일포드 엑스피투 슈퍼', 'XP2 Super 400', 'XP2S', 'C41 흑백'],
    category: 'monochrome',
    status: 'unspecified',
    description: 'C-41 현상용 크로모제닉 흑백 네거티브에서 착안한 창작 룩. 어두운 부분의 계조를 열어 주고 밝은 회색에서 흰색까지 단계가 나뉘도록 표현합니다.',
    source: 'https://www.ilfordphoto.com/amfile/file/download/file/1909/product/703/XP2',
    transform: (() => {
      const shape = tone([.018, .126, .260, .395, .526, .650, .763, .873, .987]);
      return ([r, g, b]) => {
        const gray = shape(.27 * r + .59 * g + .14 * b);
        return [gray, gray, gray];
      };
    })(),
  },
  {
    id: 'fujifilm-instax-wide-color-v1',
    name: 'Fujifilm instax WIDE Color',
    maker: 'Fujifilm',
    aliases: ['후지필름 인스탁스 와이드', '인스탁스 와이드 컬러', 'instax WIDE', 'instax WIDE ISO 800'],
    category: 'instant',
    status: 'unspecified',
    description: '컬러 즉석 필름에서 착안한 창작 룩. 피부색을 자연스럽게 유지하고 식생의 녹색과 하늘의 파랑을 선명하게 표현합니다.',
    source: 'https://www.fujifilm.com/us/en/consumer/instax/film/wide/2-pack',
    transform: colorTransform([.024, .132, .261, .397, .535, .665, .789, .899, .985],
      ([r, g, b], guide) => {
        const foliage = smoothstep(.025, .29, g - Math.max(r, b));
        const sky = smoothstep(.03, .28, b - Math.max(r, g)) * smoothstep(.01, .24, g - r);
        const skin = smoothstep(.01, .18, r - g) * smoothstep(.008, .13, g - b);
        const saturation = 1.06 + .16 * foliage + .15 * sky - .10 * skin;
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'polaroid-color-sx-70-warm-fade-v1',
    name: 'Polaroid Color SX-70 Warm Fade',
    maker: 'Polaroid',
    aliases: ['폴라로이드 컬러 SX-70', '폴라로이드 SX-70 웜 페이드', 'Polaroid Color SX-70', 'SX70'],
    category: 'instant',
    status: 'unspecified',
    description: '따뜻한 환경에서 현상된 듯한 SX-70 색감에서 착안한 창작 룩. 검정을 들어 올리고 대비와 채도를 낮추며 중간톤과 밝은 회색에 황적색을 더합니다.',
    source: 'https://www.polaroid.com/en_us/products/color-sx70-instant-film',
    transform: colorTransform([.060, .157, .262, .366, .470, .572, .680, .792, .909],
      (rgb, guide) => {
        const warmth = 4 * guide * (1 - guide) * (.78 + .22 * smoothstep(.20, .76, guide));
        const saturation = .70 - .12 * smoothstep(.55, 1, guide);
        return [
          saturation * (rgb[0] - guide) + .051 * warmth,
          saturation * (rgb[1] - guide) + .014 * warmth,
          saturation * (rgb[2] - guide) - .051 * warmth,
        ];
      }),
  },
  {
    id: 'fujifilm-eterna-400t-v1',
    name: 'Fujicolor ETERNA 400T',
    maker: 'Fujifilm',
    aliases: ['후지필름 에테르나 400T', '후지컬러 이터나 400T', 'ETERNA 400', '8583', '8683', 'FN83'],
    category: 'cinema',
    status: 'discontinued',
    description: '단종된 텅스텐용 영화 네거티브에서 착안한 창작 룩. 그림자 계조를 열고 대비를 완만하게 하며 피부색과 회색을 자연스럽게 유지합니다.',
    source: 'https://vfxcamdb.com/wp-content/uploads/2015/06/fujifilm_motion_picture_film_manual.pdf#page=11',
    transform: colorTransform([.018, .151, .294, .422, .531, .634, .737, .848, .963],
      ([r, g, b], guide) => {
        const warm = smoothstep(.015, .19, r - g) * smoothstep(.01, .15, g - b);
        const saturation = .79 + .17 * warm - .11 * smoothstep(.55, .97, guide);
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'rollei-infrared-visible-rgb-v1',
    name: 'Rollei INFRARED Visible RGB',
    maker: 'Rollei',
    aliases: ['롤라이 인프라레드', '롤라이 적외선 400', '가시광 흑백', 'Rollei INFRARED 400', 'IR 400', 'RI4000'],
    category: 'monochrome',
    status: 'unspecified',
    description: 'Rollei INFRARED에서 착안한 가시 RGB 전용 창작 흑백 룩. 녹색 식생은 밝게, 파란 하늘은 어둡게 표현합니다.',
    source: 'https://www.rolleianalog.com/wp-content/uploads/2021/07/INFRARED_Data-Sheet_EN_R210701.pdf',
    transform: (() => {
      const shape = tone([.007, .083, .199, .342, .512, .667, .808, .911, .986]);
      return ([r, g, b]) => {
        const guide = .20 * r + .70 * g + .10 * b;
        const green = softPositive(g - Math.max(r, b), .14);
        const blue = softPositive(b - Math.max(r, g), .16);
        const value = guide + .62 * green * (1 - guide) - .70 * blue * guide;
        const gray = shape(value);
        return [gray, gray, gray];
      };
    })(),
  },
  {
    id: 'fujifilm-fp-100c-v1',
    name: 'Fujifilm FP-100C',
    maker: 'Fujifilm',
    aliases: ['후지필름 FP-100C', '에프피 100씨', '박리형 즉석 컬러', 'Peel Apart', 'FP100C'],
    category: 'instant',
    status: 'discontinued',
    description: '단종된 박리형 컬러 즉석 필름에서 착안한 창작 룩. 피부색과 중성 회색을 유지하며 하늘과 식생의 채도를 차분하게 정리하고 밝은 계조를 부드럽게 잇습니다.',
    source: 'https://asset.fujifilm.com/www/us/files/2020-03/d52487c5c6f84e7f935c299491c5c1ff/ProfessionalFilmDataGuide.pdf#page=35',
    transform: colorTransform([.016, .117, .246, .385, .514, .640, .762, .878, .978],
      ([r, g, b], guide) => {
        const warm = smoothstep(.012, .19, r - g) * smoothstep(.01, .15, g - b);
        const saturation = .91 + .06 * warm - .11 * smoothstep(.55, .96, guide);
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'bleach-bypass-v1',
    name: 'Bleach Bypass',
    maker: null,
    aliases: ['블리치 바이패스', '표백 생략', '표백 건너뛰기', '은 잔류 현상', 'Skip Bleach'],
    category: 'processing-effect',
    status: 'unspecified',
    description: '표백을 줄이거나 생략하는 현상에서 착안한 창작 룩. 그림자는 깊게, 중간톤 대비는 높게 표현하며 적색을 포함한 색 전반의 채도를 낮춥니다.',
    source: 'https://www.kodak.com/en/motion/page/processing-techniques/',
    transform: colorTransform([.003, .044, .144, .302, .494, .686, .849, .945, .991],
      (rgb, guide) => {
        const saturation = .37 + .10 * smoothstep(.60, .94, guide);
        return rgb.map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'kodak-tri-x-400-v1',
    name: 'Kodak TRI-X 400',
    maker: 'Kodak',
    aliases: ['코닥 트라이엑스 400', '코닥 트라이 X', '트라이엑스 400', 'TRI-X Pan 400', '400TX'],
    category: 'monochrome',
    status: 'unspecified',
    description: '400TX 전정색성 흑백 네거티브에서 착안한 창작 룩. 암부를 깊게 잡고 중간톤 대비와 밝은 계조의 분리를 살립니다.',
    source: 'https://kodakprofessional.com/sites/default/files/wysiwyg/pro/resources/f4017_TriX.pdf',
    transform: (() => {
      const shape = tone([.008, .087, .199, .344, .515, .691, .833, .932, .992]);
      return ([r, g, b]) => {
        const gray = shape(.27 * r + .56 * g + .17 * b);
        return [gray, gray, gray];
      };
    })(),
  },
  {
    id: 'agfacolor-ultra-50-v1',
    name: 'Agfacolor Ultra 50 Professional',
    maker: 'Agfa',
    aliases: ['아그파 울트라 50', '아그파컬러 울트라 50', 'Agfa Ultra 50', 'Ultra 50 Professional'],
    category: 'negative',
    status: 'unspecified',
    description: '고채도 컬러 네거티브에서 착안한 창작 룩. 옅은 노랑과 녹색의 채도를 살리고 피부색과 중성 회색을 유지합니다.',
    source: 'https://cacreeks.com/photos/agfaPro.pdf#page=2',
    transform: colorTransform([.021, .129, .262, .397, .540, .677, .797, .902, .983],
      ([r, g, b], guide) => {
        const spread = Math.max(r, g, b) - Math.min(r, g, b);
        const pale = smoothstep(.035, .135, spread) * (1 - smoothstep(.26, .60, spread));
        const yellow = smoothstep(.015, .32, Math.min(r, g) - b);
        const skin = smoothstep(.008, .13, r - g) * smoothstep(.008, .11, g - b)
          * (1 - smoothstep(.32, .52, spread));
        const saturation = 1.10 + .42 * pale + .12 * yellow - .43 * skin;
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'fujichrome-provia-100f-v1',
    name: 'Fujichrome Provia 100F',
    maker: 'Fujifilm',
    aliases: ['후지크롬 프로비아 100F', '후지필름 프로비아 100F', '프로비아 100에프', 'RDP III', 'RDPIII', 'RDP3'],
    category: 'reversal',
    status: 'unspecified',
    description: 'ISO 100 주광용 컬러 리버설에서 착안한 창작 룩. 채도를 적당히 유지하고 중성 회색과 밝은 계조를 고르게 이어 줍니다.',
    source: 'https://www.fujifilm.com/us/en/business/professional-photography/film/provia-100f',
    transform: colorTransform([.009, .123, .252, .380, .506, .631, .754, .877, .992],
      (rgb, guide) => {
        const midtones = smoothstep(.12, .36, guide) * (1 - smoothstep(.67, .93, guide));
        const saturation = 1.004 + .074 * midtones;
        return rgb.map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'agfachrome-rsx-ii-50-v1',
    name: 'Agfachrome RSX II 50 Professional',
    maker: 'Agfa',
    aliases: ['아그파크롬 RSX II 50', '아그파 RSX 2 50', '알에스엑스 투 50', 'RSX II 50', 'RSXII50', 'RSX 50'],
    category: 'reversal',
    status: 'unspecified',
    description: 'ISO 50 주광용 컬러 리버설에서 착안한 창작 룩. 중성 회색을 유지하며 그림자를 깊게 잡고 중간톤과 밝은 계조를 뚜렷하게 구분합니다.',
    source: 'https://125px.com/docs/film/agfa/FPD1e.pdf#page=8',
    transform: colorTransform([.005, .065, .178, .324, .504, .685, .829, .929, .991],
      ([r, g, b], guide) => {
        const spread = Math.max(r, g, b) - Math.min(r, g, b);
        const pastel = 1 - smoothstep(.11, .43, spread);
        const highlight = smoothstep(.65, .96, guide);
        const saturation = 1.10 - .14 * pastel - .10 * highlight;
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'ferrania-p30-v1',
    name: 'Ferrania P30 MkII',
    maker: 'Ferrania',
    aliases: ['페라니아 P30', '페라니아 피삼십', '페라니아 P30 마크 II', 'FILM Ferrania P30', 'P30 Mk2', 'ISO 80 P30'],
    category: 'monochrome',
    status: 'unspecified',
    description: '현대 전정색성 P30 MkII에서 착안한 창작 흑백 룩. 암부는 깊게 잡고 검정 근처의 계조와 밝은 단계의 분리를 유지합니다.',
    source: 'https://www.filmferrania.com/news/p30-vs-p30',
    transform: (() => {
      const shape = tone([.005, .056, .168, .314, .494, .677, .829, .929, .992]);
      return ([r, g, b]) => {
        const gray = shape(.26 * r + .59 * g + .15 * b);
        return [gray, gray, gray];
      };
    })(),
  },
  {
    id: 'fujicolor-superia-200-v1',
    name: 'Fujicolor Superia 200',
    maker: 'Fujifilm',
    aliases: ['후지컬러 수페리아 200', '후지필름 슈페리아 200', '슈퍼리아 200', 'Superia 200 CA', 'AF3-026E'],
    category: 'negative',
    status: 'unspecified',
    description: '주광용 컬러 네거티브에서 착안한 창작 룩. 식생의 녹색과 옷감의 보라색을 조금 더 분리하고, 회색과 피부 계열은 차분하게 남깁니다.',
    source: 'https://asset.fujifilm.com/www/ca/files/2020-09/1b80436a2e0cefe4d8348f094c345795/AF3-026E.pdf',
    transform: colorTransform([.017, .118, .243, .382, .519, .660, .795, .907, .986],
      ([r, g, b], guide) => {
        const violet = smoothstep(.025, .30, Math.min(r, b) - g) * smoothstep(-.03, .20, b - r);
        const green = smoothstep(.02, .30, g - Math.max(r, b));
        const warm = smoothstep(.015, .15, r - g) * smoothstep(.015, .15, g - b);
        const midtone = smoothstep(.06, .25, guide) * (1 - smoothstep(.65, .94, guide));
        const saturation = 1.04 + midtone * (.16 * violet + .19 * green - .12 * warm);
        return [r, g, b].map(value => saturation * (value - guide));
      }),
  },
  {
    id: 'film-washi-e-pcb-v1',
    name: 'Film Washi E PCB',
    maker: 'Film Washi',
    aliases: ['필름 와시 E', '와시 E', '와시 PCB', '회로기판 필름', 'ISO 3'],
    category: 'monochrome',
    status: 'unspecified',
    description: '회로기판 마스터용 산업 필름에서 착안한 창작 흑백 룩. 가시 RGB에서 초록을 어둡게 두고 빨강·파랑을 더 밝게 남깁니다.',
    source: 'https://filmwashi.com/datasheet/E_en.pdf',
    transform: (() => {
      const shape = tone([.005, .055, .150, .301, .502, .711, .867, .951, .993]);
      return ([r, g, b]) => {
        const gray = shape(.55 * r + .08 * g + .37 * b);
        return [gray, gray, gray];
      };
    })(),
  },
  {
    id: 'cross-process-e6-v1',
    name: 'Cross Process E6',
    maker: null,
    aliases: ['교차 현상', '크로스 프로세스 E6', '롤라이 디지베이스', 'Digibase CN 200', 'C41 to E6', 'X-Pro E6'],
    category: 'processing-effect',
    status: 'unspecified',
    description: '컬러 네거티브의 E-6 교차 현상 도판에서 착안한 창작 룩. 중간톤에 청보랏빛을 더하며 그림자를 깊게 표현합니다.',
    source: 'https://www.fotoimpex.com/shop/images/products/media/56765_5_PDF-Datasheet.pdf#page=4',
    transform: crossProcessE6,
  },
  {
    id: 'harman-switch-azure-v1',
    name: 'Harman Switch Azure',
    maker: 'HARMAN',
    aliases: ['하만 스위치 아주르', '하만 스위치 애저', '스위치 아주르', '가색', 'RGB 채널 교환', 'ISO 125'],
    category: 'color-shift',
    status: 'unspecified',
    description: '제조사가 설명한 색 채널 배치에서 착안한 가시 RGB 창작 룩. 빨강과 파랑을 서로 바꾸고 초록과 중성 회색을 유지합니다.',
    source: 'https://www.harmanphoto.co.uk/amfile/file/download/file/1969/product/2239/#page=1',
    transform: ([r, g, b]) => [b, g, r],
  },
  {
    id: 'kodak-portra-160nc-ncps-v1',
    name: 'Kodak Portra 160NC',
    maker: 'Kodak',
    aliases: ['코닥 포트라 160NC', '포트라 160 NC', 'Portra 160NC-2', 'E-4040', 'NCPS'],
    category: 'negative',
    status: 'discontinued',
    description: 'NCPS의 공개 색표 스캔에서 착안한 단종 컬러 네거티브 창작 룩. 그림자와 중간 밝기를 부드럽게 들어 올립니다.',
    source: 'https://business.kodakmoments.com/sites/default/files/files/resources/KODAK-PROFESSIONAL-PORTRA160nc160vc400nv400vc800.pdf#page=1',
    transform: portra160Nc,
  },
  {
    id: 'two-color-print-v1',
    name: 'Two-Color Print',
    maker: null,
    aliases: ['2색 인화', '이색 인화', '투 스트립', 'Two Strip', 'Technicolor 2색'],
    category: 'processing-effect',
    status: 'unspecified',
    description: '초기 영화의 빨강·초록 분리 기록에서 착안한 창작 룩. 녹색을 청록으로 옮기고 파랑은 어둡게 표현합니다.',
    source: 'https://www.eastman.org/technicolor/technology/two-color-process',
    transform: twoColorPrint,
  },
  {
    id: 'harman-red-125-v1',
    name: 'HARMAN RED 125',
    maker: 'HARMAN',
    aliases: ['하만 레드 125', '하만 레드', '레드스케일', 'Harman Phoenix Redscale', 'EI 50'],
    category: 'redscale',
    status: 'unspecified',
    description: '공개 EI 50 Noritsu 스캔에서 착안한 레드스케일 창작 룩. 중간 밝기에 주황과 호박색을 더하고 그림자는 붉게 표현합니다.',
    source: 'https://www.harmanphoto.co.uk/harman-red-125-35mm',
    transform: harmanRed125,
  },
  {
    id: 'fujichrome-astia-100f-v1',
    name: 'Fujichrome ASTIA 100F',
    maker: 'Fujifilm',
    aliases: ['후지크롬 아스티아 100F', '아스티아', 'RAP 100F', 'RAPF'],
    category: 'reversal',
    status: 'discontinued',
    description: '후지필름의 인물 도판에서 착안한 단종 리버설 창작 룩. 밝은 피부의 노란 기를 완화하고 어두운 녹색을 차분하게 표현합니다.',
    source: 'https://asset.fujifilm.com/www/jp/files/2024-04/5aabd425a442d98c30e91ca1bd12f4b8/datasheet_astia100f_01.pdf#page=1',
    transform: astia100F,
  },
  {
    id: 'lomochrome-color-92-sunkissed-v1',
    name: 'LomoChrome Color 92 Sun-kissed',
    maker: 'Lomography',
    aliases: ['로모크롬 컬러 92', '로모그래피', '선키스드', '썬키스드', 'Sun Kissed', 'ISO 400'],
    category: 'lomography',
    status: 'unspecified',
    description: '공개 주광 스캔에서 착안한 창작 룩. 회색은 중성으로 유지하고 푸른 장면과 분홍 명부에 따뜻한 색을 더합니다.',
    source: 'https://shop.lomography.com/eu/lomochrome-color-92-sun-kissed-35-mm-iso-400',
    transform: lomoSunkissed,
  },
  {
    id: 'ilford-fp4-plus-v1',
    name: 'ILFORD FP4 Plus 125',
    maker: 'ILFORD',
    aliases: ['일포드 FP4 플러스', '일포드 에프피포', 'FP4+', 'ISO 125'],
    category: 'monochrome',
    status: 'unspecified',
    description: '일포드 ISO 125 흑백 필름의 분광 감도에 착안한 창작 룩. 중간 밝기를 분리하고 밝은 부분을 부드럽게 이어 줍니다.',
    source: fp4Projection.datasheet,
    transform: ilfordFp4Plus,
  },
];

function makeCube({ name, transform }) {
  const lines = [
    'TITLE "' + name + '"',
    '# PhotoFrameStudio original creative approximation; display sRGB in/out',
    'LUT_3D_SIZE ' + size,
    'DOMAIN_MIN 0.0 0.0 0.0',
    'DOMAIN_MAX 1.0 1.0 1.0',
  ];
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const value = transform([r / steps, g / steps, b / steps]);
        assert.ok(value.length === 3 && value.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 1), name);
        lines.push(value.map(channel => channel.toFixed(9)).join(' '));
      }
    }
  }
  return Buffer.from(lines.join('\n') + '\n', 'ascii');
}

async function generate(args) {
  const check = args[0] === '--check';
  assert.ok(args.length === (check ? 1 : 0), 'Usage: node benchmarks/fixtures/generate-film-catalog.mjs [--check]');
  assert.equal(new Set(recipes.map(({ id }) => id)).size, recipes.length);
  const outputs = new Map();
  const catalog = recipes.map(({ transform, ...metadata }) => {
    const { id, name } = metadata;
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9][0-9]*$/);
    assert.match(name, /^[A-Za-z0-9 -]+$/);
    const filename = id + '.cube';
    const bytes = makeCube({ name, transform });
    outputs.set(new URL(filename, publicDir), bytes);
    // Shared skin, foliage, sky and neutral patches on the same 33³ lattice.
    const swatches = [[28, 22, 18], [7, 18, 6], [7, 14, 26], [16, 16, 16]].map(point => {
      const rgb = transform(point.map(channel => channel / steps));
      return '#' + rgb.map(channel => Math.round(Math.fround(Number(channel.toFixed(9))) * 255).toString(16).padStart(2, '0')).join('');
    });
    return { ...metadata, filename, sha256: createHash('sha256').update(bytes).digest('hex'), swatches };
  });
  outputs.set(catalogFile, Buffer.from(
    '// Generated by benchmarks/fixtures/generate-film-catalog.mjs.\n'
    + 'export const bundledFilmData = ' + JSON.stringify(catalog, null, 2) + ' as const;\n',
    'utf8',
  ));
  if (!check) await mkdir(publicDir, { recursive: true });
  for (const [url, bytes] of outputs) {
    const current = await readFile(url).catch(error => {
      if (check || error.code !== 'ENOENT') throw error;
    });
    if (check) assert.ok(bytes.equals(current), 'Unexpected bytes in ' + fileURLToPath(url));
    else if (!current?.equals(bytes)) await writeFile(url, bytes);
  }
  console.log((check ? 'Verified ' : 'Generated ') + catalog.length + ' cubes and filmCatalogData.ts.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generate(process.argv.slice(2));
}
