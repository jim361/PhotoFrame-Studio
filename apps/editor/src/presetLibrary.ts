import { readXmpPreset, xmpPresetPatch } from './xmpPreset.ts';
import type { XmpReport } from './xmpPreset.ts';
import type { NativeColorPatch } from './nativeColorPatch.ts';

export type PresetEntry =
  | { id: string; name: string; favorite: boolean; source: 'builtin'; report: null; patch: NativeColorPatch }
  | { id: string; name: string; favorite: boolean; source: 'xmp'; fileName: string; xmp: string; report: XmpReport };
type StoredEntry = { id: string; fileName: string; xmp: string; favorite: boolean };
type Document = { format: 'photoframe-preset-library'; version: 1; entries: StoredEntry[]; builtinFavorites: string[] };
type Snapshot = { entries: readonly PresetEntry[]; canWrite: boolean; error?: string };
type Lock = { request<T>(name: string, options: { mode: 'exclusive' }, task: () => T): Promise<T> };
type Environment = {
  storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  locks: () => Lock | undefined;
  id: () => string;
  observe?: (change: () => void) => () => void;
};

export const PRESET_LIBRARY_KEY = 'photoframe-preset-library';
export const PRESET_LIMIT = 20;
export const PRESET_BYTE_LIMIT = 1024 * 1024;
export const XMP_BYTE_LIMIT = 100_000;
const encoder = new TextEncoder();
const withinBytes = (value: string, limit: number) => value.length <= limit && encoder.encode(value).length <= limit;
const validId = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const builtins: { id: string; name: string; controls: Record<string, number> }[] = [
  { id: 'builtin-gentle', name: '부드럽게', controls: { 'light.exposure': .3, 'color.saturation': -8 } },
  { id: 'builtin-color', name: '선명한 색', controls: { 'color.saturation': 12 } },
  { id: 'builtin-muted', name: '차분한 색', controls: { 'color.saturation': -20 } },
];
const builtin = (id: string) => builtins.find(item => item.id === id);
const builtinPatch = (id: string): NativeColorPatch => {
  const entry = builtin(id);
  if (!entry) throw new Error('알 수 없는 기본 프리셋입니다.');
  return { format: 'photoframe-color-patch', version: 1, controls: { ...entry.controls } };
};
const empty = (): Document => ({ format: 'photoframe-preset-library', version: 1, entries: [], builtinFavorites: [] });
class LibraryError extends Error {}
function invalid(): never { throw new LibraryError('저장된 프리셋 목록을 읽을 수 없습니다. 데이터는 보존했으며 목록을 변경할 수 없습니다.'); }
const noLocks = '이 환경에서는 프리셋을 영구 저장할 수 없습니다. 기본 프리셋과 저장된 목록은 사용할 수 있습니다.';
const readError = '이 PC의 프리셋 저장소에 접근할 수 없습니다.';

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}

function requireXmp(fileName: unknown, text: unknown): XmpReport {
  if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > 255 || /[\\/\p{Cc}\p{Cf}]/u.test(fileName))
    throw new LibraryError('프리셋 파일 이름을 확인해 주세요. 경로는 저장하지 않습니다.');
  if (typeof text !== 'string' || !withinBytes(text, XMP_BYTE_LIMIT)) throw new LibraryError('XMP는 100,000 bytes 이하만 저장할 수 있습니다.');
  const report = readXmpPreset(text);
  if (report.kind !== 'preset') throw new LibraryError('일반 XMP 프리셋만 보관할 수 있습니다. sidecar·프로파일은 보관하지 않습니다.');
  return report;
}

function decode(raw: string | null): { document: Document; reports: XmpReport[] } {
  if (raw === null) return { document: empty(), reports: [] };
  if (!withinBytes(raw, PRESET_BYTE_LIMIT)) invalid();
  try {
    const data: unknown = JSON.parse(raw);
    // JSON.parse discards duplicate keys, including keys written with escape sequences.
    const stack: (Set<string> | null)[] = [];
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (c === '{' || c === '[') { stack.push(c === '{' ? new Set() : null); if (stack.length > 8) invalid(); }
      else if (c === '}' || c === ']') stack.pop();
      else if (c === '"') {
        let end = i + 1;
        while (end < raw.length && raw[end] !== '"') end += raw[end] === '\\' ? 2 : 1;
        let next = end + 1;
        while (next < raw.length && /\s/.test(raw[next])) next++;
        if (raw[next] === ':') {
          const key = JSON.parse(raw.slice(i, end + 1)) as string, keys = stack.at(-1);
          if (!keys || keys.has(key)) invalid();
          keys.add(key);
        }
        i = end;
      }
    }
    if (!exact(data, ['format', 'version', 'entries', 'builtinFavorites']) || data.format !== 'photoframe-preset-library'
      || data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > PRESET_LIMIT
      || !Array.isArray(data.builtinFavorites) || data.builtinFavorites.length > builtins.length) invalid();
    const ids = new Set<string>(), texts = new Set<string>(), favorites = new Set<string>(), reports: XmpReport[] = [];
    for (const item of data.entries) {
      if (!exact(item, ['id', 'fileName', 'xmp', 'favorite']) || !validId(item.id) || typeof item.favorite !== 'boolean'
        || typeof item.xmp !== 'string' || ids.has(item.id) || texts.has(item.xmp)) invalid();
      reports.push(requireXmp(item.fileName, item.xmp));
      ids.add(item.id); texts.add(item.xmp);
    }
    for (const id of data.builtinFavorites) {
      if (typeof id !== 'string' || !builtin(id) || favorites.has(id)) invalid();
      favorites.add(id);
    }
    return { document: data as Document, reports };
  } catch { return invalid(); }
}

function entries(document: Document, reports: XmpReport[]): PresetEntry[] {
  return [
    ...builtins.map(item => ({ id: item.id, name: item.name, source: 'builtin' as const, report: null,
      favorite: document.builtinFavorites.includes(item.id), patch: builtinPatch(item.id) })),
    ...document.entries.map((item, i) => ({ ...item, name: reports[i].name, source: 'xmp' as const, report: reports[i] })),
  ];
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function presetLibraryPatch(entry: PresetEntry, acknowledged: boolean): NativeColorPatch {
  if (entry.source === 'builtin') return builtinPatch(entry.id);
  if (entry.source !== 'xmp') throw new Error('알 수 없는 프리셋입니다.');
  return xmpPresetPatch(requireXmp(entry.fileName, entry.xmp), acknowledged);
}

export function createPresetLibrary(env: Environment) {
  let cache: { raw: string | null | undefined; hasLock: boolean; snapshot: Snapshot } | undefined;
  const listeners = new Set<() => void>();
  let stopObserving: (() => void) | undefined;
  const emit = () => { for (const listener of listeners) listener(); };
  const locks = () => { try { return env.locks(); } catch { return undefined; } };
  function read() {
    try { return env.storage().getItem(PRESET_LIBRARY_KEY); }
    catch { throw new LibraryError(readError); }
  }
  function getSnapshot(): Snapshot {
    let raw: string | null | undefined;
    try { raw = read(); } catch { /* Preserve the read failure for the snapshot. */ }
    const hasLock = !!locks();
    if (cache && cache.raw === raw && cache.hasLock === hasLock) return cache.snapshot;
    let snapshot: Snapshot;
    try {
      if (raw === undefined) throw new LibraryError(readError);
      const decoded = decode(raw);
      snapshot = { entries: entries(decoded.document, decoded.reports), canWrite: hasLock, ...(!hasLock ? { error: noLocks } : {}) };
    } catch (error) {
      snapshot = { entries: entries(empty(), []), canWrite: false, error: (error as Error).message };
    }
    cache = { raw, hasLock, snapshot: freeze(snapshot) };
    return cache.snapshot;
  }
  function write(document: Document) {
    if (document.entries.length > PRESET_LIMIT) throw new LibraryError('사용자 프리셋은 최대 20개까지 저장할 수 있습니다.');
    const raw = JSON.stringify(document);
    if (!withinBytes(raw, PRESET_BYTE_LIMIT)) throw new LibraryError('프리셋 목록이 저장 한도(1 MiB)를 넘었습니다.');
    try { env.storage().setItem(PRESET_LIBRARY_KEY, raw); }
    catch { throw new LibraryError('프리셋 목록을 저장하지 못했습니다. 저장 공간과 권한을 확인해 주세요. 기존 목록은 유지됩니다.'); }
  }
  async function mutate<T>(task: (document: Document) => T): Promise<T> {
    const lock = locks();
    if (!lock) throw new LibraryError(noLocks);
    try { return await lock.request(PRESET_LIBRARY_KEY, { mode: 'exclusive' }, () => task(decode(read()).document)); }
    catch (error) {
      if (error instanceof LibraryError) throw error;
      throw new LibraryError('프리셋 저장을 시작할 수 없습니다. 잠시 후 다시 시도해 주세요.');
    } finally { emit(); }
  }
  return {
    getSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) stopObserving = env.observe?.(emit);
      return () => { listeners.delete(listener); if (!listeners.size) { stopObserving?.(); stopObserving = undefined; } };
    },
    async addXmp(fileName: string, text: string): Promise<string> {
      requireXmp(fileName, text);
      return mutate(document => {
        if (document.entries.some(item => item.xmp === text)) throw new LibraryError('같은 XMP 원문이 이미 보관되어 있습니다.');
        const id = env.id();
        if (!validId(id) || document.entries.some(item => item.id === id)) throw new LibraryError('프리셋 식별자를 만들 수 없습니다.');
        document.entries.push({ id, fileName, xmp: text, favorite: false });
        write(document);
        return id;
      });
    },
    async setFavorite(id: string, favorite: boolean): Promise<void> {
      if (typeof favorite !== 'boolean') throw new LibraryError('즐겨찾기 값이 올바르지 않습니다.');
      return mutate(document => {
        if (builtin(id)) {
          document.builtinFavorites = document.builtinFavorites.filter(item => item !== id);
          if (favorite) document.builtinFavorites.push(id);
        } else {
          const item = document.entries.find(entry => entry.id === id);
          if (!item) throw new LibraryError('선택한 프리셋이 목록에 없습니다.');
          item.favorite = favorite;
        }
        write(document);
      });
    },
    async remove(id: string): Promise<void> {
      return mutate(document => {
        if (!document.entries.some(item => item.id === id)) throw new LibraryError('삭제할 사용자 프리셋이 없습니다.');
        document.entries = document.entries.filter(item => item.id !== id);
        write(document);
      });
    },
  };
}

export type PresetLibrary = ReturnType<typeof createPresetLibrary>;
export const presetLibrary = createPresetLibrary({
  storage: () => globalThis.localStorage,
  locks: () => {
    try { const locks = globalThis.navigator?.locks; return typeof locks?.request === 'function' ? locks : undefined; }
    catch { return undefined; }
  },
  id: () => globalThis.crypto.randomUUID(),
  observe(change) {
    const listener = (event: StorageEvent) => { if (event.key === PRESET_LIBRARY_KEY || event.key === null) change(); };
    window.addEventListener('storage', listener);
    return () => window.removeEventListener('storage', listener);
  },
});
