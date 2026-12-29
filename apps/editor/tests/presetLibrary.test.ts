import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresetLibrary, presetLibraryPatch, PRESET_LIBRARY_KEY, PRESET_BYTE_LIMIT } from '../src/presetLibrary.ts';
import type { PresetEntry } from '../src/presetLibrary.ts';
import { applyNativeColorPatch } from '../src/nativeColorPatch.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';

const packet = (extra = '', version = '6.7') => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:c="http://ns.adobe.com/camera-raw-settings/1.0/" c:PresetType="Normal" c:ProcessVersion="${version}" c:Exposure2012="1" c:Name="테스트" ${extra}/></r:RDF></x:xmpmeta>`;
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
function harness(raw: string | null = null) {
  let value = raw, writes = 0, nextId = 1, failRead = false, failWrite = false, locked = true;
  let queue: Promise<unknown> = Promise.resolve();
  const observers = new Set<() => void>();
  const storage = {
    getItem(key: string) { assert.equal(key, PRESET_LIBRARY_KEY); if (failRead) throw Error('denied'); return value; },
    setItem(key: string, text: string) { assert.equal(key, PRESET_LIBRARY_KEY); if (failWrite) throw Error('quota'); writes++; value = text; },
  };
  const lock = { request<T>(key: string, options: {mode: 'exclusive'}, task: () => T): Promise<T> {
    assert.equal(key, PRESET_LIBRARY_KEY); assert.equal(options.mode, 'exclusive');
    const result = queue.then(task); queue = result.catch(() => {}); return result;
  } };
  const env = { storage: () => storage, locks: () => locked ? lock : undefined, id: () => uuid(nextId++),
    observe(callback: () => void) { observers.add(callback); return () => { observers.delete(callback); }; } };
  return { env, library: createPresetLibrary(env), raw: () => value, writes: () => writes,
    replace(text: string | null) { value = text; for (const callback of observers) callback(); },
    failRead() { failRead = true; }, failWrite() { failWrite = true; }, noLocks() { locked = false; },
    observers, setId(n: number) { nextId = n; },
  };
}
const document = (entries: unknown[] = [], builtinFavorites: string[] = []) => ({ format: 'photoframe-preset-library', version: 1, entries, builtinFavorites });
const stored = (n = 1, xmp = packet()) => ({ id: uuid(n), fileName: 'example.xmp', xmp, favorite: false });

test('three authored builtins have canonical patches and cannot be changed through snapshots', () => {
  const h = harness(), snapshot = h.library.getSnapshot();
  assert.equal(snapshot.entries.length, 3); assert.equal(snapshot.canWrite, true);
  assert.equal(snapshot, h.library.getSnapshot()); assert.equal(h.writes(), 0);
  assert.deepEqual(snapshot.entries.map(e => presetLibraryPatch(e, false).controls), [
    { 'light.exposure': .3, 'color.saturation': -8 }, { 'color.saturation': 12 }, { 'color.saturation': -20 },
  ]);
  assert.throws(() => { (snapshot.entries as PresetEntry[]).pop(); });
  const forged = { ...snapshot.entries[0], patch: { format: 'photoframe-color-patch', version: 1, controls: { 'light.exposure': 5, 'wb.temp': 9999 } } } as PresetEntry;
  assert.deepEqual(presetLibraryPatch(forged, false).controls, { 'light.exposure': .3, 'color.saturation': -8 });
  assert.throws(() => presetLibraryPatch({ ...forged, id: 'unknown' }, true));
});

test('exact original text, user and builtin favorites restore in a new instance without confirmation state', async () => {
  const h = harness(), xmp = '\uFEFF' + packet('c:Saturation="-10"');
  const id = await h.library.addXmp('한글.xmp', xmp);
  await h.library.setFavorite(id, true); await h.library.setFavorite('builtin-muted', true);
  const restored = createPresetLibrary(h.env).getSnapshot();
  const entry = restored.entries.find(e => e.id === id)!;
  assert.equal(entry.source, 'xmp'); if (entry.source !== 'xmp') throw Error();
  assert.equal(entry.xmp, xmp); assert.equal(entry.fileName, '한글.xmp'); assert.equal(entry.favorite, true);
  assert.equal(restored.entries.find(e => e.id === 'builtin-muted')?.favorite, true);
  const saved = JSON.parse(h.raw()!);
  assert.deepEqual(Object.keys(saved.entries[0]).sort(), ['favorite', 'fileName', 'id', 'xmp']);
  assert.throws(() => presetLibraryPatch(entry, false), /확인/);
  assert.deepEqual(presetLibraryPatch(entry, true).controls, { 'light.exposure': 1, 'color.saturation': -10 });
});

test('blocked presets can be inspected but forged reports and acknowledgement cannot bypass rejection', async () => {
  const h = harness(); await h.library.addXmp('future.xmp', packet('', '15.0'));
  const entry = h.library.getSnapshot().entries.at(-1)!;
  assert.equal(entry.source, 'xmp'); if (entry.source !== 'xmp') throw Error();
  assert.ok(entry.report.blockers.length);
  const forged = { ...entry, report: { ...entry.report, blockers: [], processVersion: '6.7' } };
  assert.throws(() => presetLibraryPatch(forged, true), /적용할 수 없/);
});

test('builtins apply only explicit controls from a fixed baseline at 0/50/100', () => {
  const entry = harness().library.getSnapshot().entries[1], patch = presetLibraryPatch(entry, false);
  const base = { ...initialNativeSettings(), controls: { 'light.exposure': 2, 'color.saturation': -20, 'wb.temp': 5500 } };
  assert.deepEqual(applyNativeColorPatch(base, patch, 0), base);
  assert.equal(applyNativeColorPatch(base, patch, 50).controls['color.saturation'], -4);
  assert.deepEqual(applyNativeColorPatch(base, patch, 100).controls, { 'light.exposure': 2, 'color.saturation': 12, 'wb.temp': 5500 });
  assert.equal(applyNativeColorPatch(base, patch, 50).controls['color.saturation'], -4);
  assert.equal(base.controls['color.saturation'], -20);
});

test('concurrent instances reread within the same lock so additions and favorites are retained', async () => {
  const h = harness(), second = createPresetLibrary(h.env);
  const [a, b] = await Promise.all([h.library.addXmp('a.xmp', packet()), second.addXmp('b.xmp', packet('c:Saturation="2"'))]);
  await Promise.all([h.library.setFavorite(a, true), second.setFavorite(b, true), second.setFavorite('builtin-color', true)]);
  const entries = createPresetLibrary(h.env).getSnapshot().entries;
  assert.equal(entries.length, 5); assert.equal(entries.filter(e => e.favorite).length, 3);
});

test('quota failure retains all previous bytes and permits a fresh read of the old list', async () => {
  const h = harness(); await h.library.addXmp('a.xmp', packet()); const previous = h.raw();
  h.failWrite(); await assert.rejects(h.library.setFavorite('builtin-color', true), /기존 목록/);
  await assert.rejects(h.library.addXmp('b.xmp', packet('c:Saturation="2"')), /기존 목록/);
  assert.equal(h.raw(), previous); assert.equal(h.library.getSnapshot().entries.length, 4);
});

test('missing locks and inaccessible storage retain available builtins and refuse writes', async () => {
  const h = harness(JSON.stringify(document([stored()]))); h.noLocks();
  assert.equal(h.library.getSnapshot().entries.length, 4); assert.equal(h.library.getSnapshot().canWrite, false);
  await assert.rejects(h.library.remove(uuid(1))); assert.equal(h.writes(), 0);
  h.failRead(); assert.equal(h.library.getSnapshot().entries.length, 3);
  assert.match(h.library.getSnapshot().error!, /접근/);
});

test('storage notifications update stable snapshots, with one observer and full unsubscription', async () => {
  const h = harness(); let a = 0, b = 0;
  const removeA = h.library.subscribe(() => a++), removeB = h.library.subscribe(() => b++);
  assert.equal(h.observers.size, 1);
  const before = h.library.getSnapshot(); h.replace(JSON.stringify(document([stored()])));
  assert.equal(a, 1); assert.equal(b, 1); assert.notEqual(before, h.library.getSnapshot());
  assert.equal(h.library.getSnapshot(), h.library.getSnapshot()); removeA(); removeB(); assert.equal(h.observers.size, 0);
});

for (const [name, raw] of Object.entries({
  malformed: '{broken', future: JSON.stringify({ ...document(), version: 2 }),
  extra: JSON.stringify({ ...document(), report: {} }),
  duplicateKey: '{"format":"photoframe-preset-library","version":1,"version":1,"entries":[],"builtinFavorites":[]}',
  escapedDuplicate: '{"format":"photoframe-preset-library","version":1,"\\u0076ersion":1,"entries":[],"builtinFavorites":[]}',
  duplicateEntryKey: JSON.stringify(document([stored()])).replace('"favorite":false', '"favorite":false,"favorite":true'),
  duplicateId: JSON.stringify(document([stored(), stored(1, packet('c:Saturation="3"'))])),
  duplicateText: JSON.stringify(document([stored(), stored(2)])),
  duplicateFavorite: JSON.stringify(document([], ['builtin-color', 'builtin-color'])),
  unknownFavorite: JSON.stringify(document([], ['elsewhere'])),
  invalidId: JSON.stringify(document([{ ...stored(), id: 'elsewhere' }])),
  invalidFavorite: JSON.stringify(document([{ ...stored(), favorite: 'yes' }])),
  path: JSON.stringify(document([{ ...stored(), fileName: 'C:\\private\\file.xmp' }])),
  xml: JSON.stringify(document([stored(1, '<broken>')])),
  profile: JSON.stringify(document([stored(1, packet().replace('Normal', 'Look'))])),
  oversized: ' '.repeat(PRESET_BYTE_LIMIT + 1),
})) test(`corrupt ${name} is read-only and preserves raw data`, async () => {
  const h = harness(raw), snapshot = h.library.getSnapshot();
  assert.equal(snapshot.entries.length, 3); assert.equal(snapshot.canWrite, false); assert.ok(snapshot.error);
  await assert.rejects(h.library.addXmp('ok.xmp', packet()));
  await assert.rejects(h.library.setFavorite('builtin-gentle', true));
  assert.equal(h.raw(), raw); assert.equal(h.writes(), 0);
});

test('mutation revalidates storage after waiting for a lock', async () => {
  const h = harness(); const pending = h.library.addXmp('a.xmp', packet());
  h.replace('{broken'); await assert.rejects(pending, /보존/); assert.equal(h.raw(), '{broken'); assert.equal(h.writes(), 0);
});

test('duplicate imports, bad IDs, non-presets, oversized UTF-8 and invalid filenames never write', async () => {
  const h = harness(); await h.library.addXmp('a.xmp', packet()); const previous = h.raw();
  await assert.rejects(h.library.addXmp('different-name.xmp', packet()), /이미/);
  h.setId(1); await assert.rejects(h.library.addXmp('b.xmp', packet('c:Saturation="3"')), /식별자/);
  await assert.rejects(h.library.addXmp('a.xmp', packet().replace('Normal', 'Look')));
  await assert.rejects(h.library.addXmp('a.xmp', '한'.repeat(40_000)));
  await assert.rejects(h.library.addXmp('../a.xmp', packet()));
  await assert.rejects(h.library.addXmp('bad\u202E.xmp', packet()));
  assert.equal(h.raw(), previous);
});

test('count and aggregate byte limits do not remove existing data', async () => {
  const h = harness();
  for (let i = 0; i < 20; i++) await h.library.addXmp(`${i}.xmp`, packet(`c:UUID="${i}"`));
  const previous = h.raw(); await assert.rejects(h.library.addXmp('21.xmp', packet('c:UUID="21"')), /20개/);
  assert.equal(h.raw(), previous);
  const large = harness();
  const padded = (i: number) => `<!--${'x'.repeat(99_000)}-->` + packet(`c:UUID="${i}"`);
  for (let i = 0; i < 10; i++) await large.library.addXmp(`${i}.xmp`, padded(i));
  const saved = large.raw(); await assert.rejects(large.library.addXmp('11.xmp', padded(11)), /1 MiB/);
  assert.equal(large.raw(), saved);
});

test('removal and favorite changes preserve other entries and authored defaults', async () => {
  const h = harness(), id = await h.library.addXmp('a.xmp', packet());
  await h.library.setFavorite(id, true); await h.library.setFavorite(id, false);
  await h.library.setFavorite('builtin-gentle', true); await h.library.setFavorite('builtin-gentle', false);
  await assert.rejects(h.library.remove('builtin-gentle')); await assert.rejects(h.library.remove(uuid(99)));
  await assert.rejects(h.library.setFavorite(uuid(99), true));
  await h.library.remove(id); assert.equal(createPresetLibrary(h.env).getSnapshot().entries.length, 3);
});
