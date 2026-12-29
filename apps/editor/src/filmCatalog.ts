import { bundledFilmData } from './filmCatalogData.ts';
import type { ExternalLutReference } from './externalLut.ts';
import { filmLookOptions } from './filmLook.ts';
import type { FilmLook, FilmLookId } from './filmLook.ts';

export const filmCatalog = bundledFilmData;
export type CatalogFilm = (typeof filmCatalog)[number];

export const filmCategories = {
  negative: '컬러 네거티브', cinema: '영화용', 'aerial-color': '항공 컬러', aerial: '항공 가색', 'aerial-monochrome': '항공 흑백',
  reversal: '컬러 리버설', instant: '즉석 필름',
  monochrome: '흑백 네거티브', 'monochrome-reversal': '흑백 리버설', redscale: '레드스케일', lomography: '로모',
  'color-shift': '가색 컬러', 'processing-effect': '현상 효과',
} as const;

export function bundledFilmFor(ref?: Pick<ExternalLutReference, 'sha256' | 'name'>) {
  return ref ? filmCatalog.find(film => film.sha256 === ref.sha256 && film.filename === ref.name) : undefined;
}

export type LookSelection = FilmLook | ExternalLutReference;
export function lookSelectionId(look?: LookSelection) {
  if (!look) return '';
  return 'id' in look ? look.id : bundledFilmFor(look)?.id ?? look.name + ':' + look.sha256;
}

export type LookOption = {
  id: string;
  name: string;
  maker: string | null;
  family: string;
  variant?: string;
  print?: boolean;
  category?: keyof typeof filmCategories;
  discontinued?: boolean;
  description: string;
  aliases?: readonly string[];
  swatches?: readonly string[];
  reference?: Omit<FilmLook, 'strength'> | Omit<ExternalLutReference, 'strength'>;
};

const makerAliases: Record<string, string[]> = {
  ADOX: ['아독스'], Agfa: ['아그파'], CineStill: ['시네스틸', '씨네스틸'], Ferrania: ['페라니아'],
  'Film Washi': ['필름 와시'], Foma: ['포마'], Fujifilm: ['후지', '후지필름'], HARMAN: ['하만'],
  ILFORD: ['일포드'], Kodak: ['코닥'], Lomography: ['로모그래피'], ORWO: ['오르보', '오르워'],
  Polaroid: ['폴라로이드'], Rollei: ['롤라이'],
};
const builtInAliases: Record<string, string[]> = {
  Gold: ['골드 200'], Portra: ['포트라 400'], Ektar: ['엑타 100', '엑타르 100'],
};

function filmName(name: string, maker: string | null) {
  return maker && name.startsWith(maker + ' ') ? name.slice(maker.length + 1) : name;
}

function filmFamily(name: string) {
  const stock = /^(.+?)\s+(\d{2,3}[a-z]{0,2})(?:\s*[-+–]\s*(\d{4})\s*Print)?$/i.exec(name);
  if (!stock) return { family: name };
  const [, family, speed, printCode] = stock;
  return { family, variant: printCode ? speed + ' + ' + printCode : speed, print: Boolean(printCode) };
}

const builtInLooks: LookOption[] = (Object.keys(filmLookOptions) as FilmLookId[]).map(id => {
  const look = filmLookOptions[id];
  const maker = look.group === 'film' ? 'Kodak' : null;
  const name = look.name;
  const display = filmFamily(filmName(name, maker));
  return {
    id, name, maker, ...display, description: look.hint, reference: { id },
    category: maker ? 'negative' : undefined,
    aliases: look.group === 'film' ? [look.source, ...(builtInAliases[display.family] ?? [])] : undefined,
  };
});

const bundledLooks: LookOption[] = filmCatalog.map(film => {
  const display = filmFamily(filmName(film.name, film.maker));
  const stockCodes = film.category === 'cinema'
    ? film.source.match(/\d{2,3}[dt]-(\d{4})-(\d{4})\/?$/i)?.slice(1) ?? [] : [];
  return {
    id: film.id, name: film.name, maker: film.maker, ...display,
    description: film.description, category: film.category, discontinued: film.status === 'discontinued',
    aliases: [...film.aliases, ...stockCodes], swatches: film.swatches,
    reference: { name: film.filename, sha256: film.sha256 },
  };
});

export const noLook: LookOption = { id: '', name: '없음', maker: null, family: '없음', description: '룩 효과 없이 보기' };
export const creativeLooks = builtInLooks.filter(look => !look.maker);
export const builtInFilmLooks = builtInLooks.filter(look => look.maker);
export const filmLooks = [...builtInFilmLooks, ...bundledLooks];

export function groupFilmLooks(looks: readonly LookOption[]) {
  const groups = new Map<string | null, Map<string, LookOption[]>>();
  for (const look of looks) {
    const families = groups.get(look.maker) ?? new Map<string, LookOption[]>();
    const variants = families.get(look.family) ?? [];
    variants.push(look);
    families.set(look.family, variants);
    groups.set(look.maker, families);
  }
  const nameOrder = new Intl.Collator('en', { numeric: true });
  return [...groups].sort(([a], [b]) => a === null ? 1 : b === null ? -1 : nameOrder.compare(a, b))
    .map(([maker, families]) => ({
      maker,
      families: [...families].sort(([a], [b]) => nameOrder.compare(a, b)).map(([name, variants]) => ({
        name, variants: variants.sort((a, b) => Number(Boolean(a.print)) - Number(Boolean(b.print))
          || nameOrder.compare(a.variant ?? a.name, b.variant ?? b.name)),
      })),
    }));
}

const searchKey = (value: string) => value.normalize('NFKC').toLowerCase()
  .replace(/[\s\p{P}+]+/gu, '').replaceAll('리버셜', '리버설');

export function searchFilmLooks(looks: readonly LookOption[], query: string) {
  const key = searchKey(query);
  const tokens = query.normalize('NFKC').split(/\s+/u).map(searchKey).filter(Boolean);
  return looks.flatMap(look => {
    const names = [look.name, filmName(look.name, look.maker), look.family, look.variant ?? '', ...(look.aliases ?? [])].map(searchKey);
    const makers = look.maker ? [look.maker, ...(makerAliases[look.maker] ?? [])] : [];
    const fields = [...names, ...makers.map(searchKey), look.description, look.category ? filmCategories[look.category] : '',
      look.print ? '인화 변형' : '', look.discontinued ? '단종' : ''].map(searchKey);
    if (!tokens.every(token => fields.some(field => field.includes(token)))) return [];
    const rank = names.includes(key) ? 0 : names.some(name => name.startsWith(key)) ? 1
      : names.some(name => name.includes(key)) ? 2 : 3;
    return [{ look, rank }];
  }).sort((a, b) => a.rank - b.rank || Number(Boolean(a.look.print)) - Number(Boolean(b.look.print))).map(({ look }) => look);
}
