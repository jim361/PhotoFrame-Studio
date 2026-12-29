import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readXmpPreset, xmpPresetPatch } from '../src/xmpPreset.ts';
import { readXmlSubset } from '../src/xmlSubset.ts';
import { applyNativeColorPatch } from '../src/nativeColorPatch.ts';
import { initialNativeSettings, serializeNativeSettings, parseNativeSettings } from '../src/nativeSettings.ts';
import { emptyHistory, recordEdit, travelHistory } from '../src/editHistory.ts';
import { writeWorkspaceFile, readWorkspaceFile } from '../src/workspaceDocument.ts';
import type { WorkspaceSnapshot } from '../src/workspaceDocument.ts';
import init, { LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const crs = 'http://ns.adobe.com/camera-raw-settings/1.0/', rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const packet = (attrs = 'c:Exposure2012="1.5" c:Saturation="-20"', children = '', extra = '') =>
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="${rdf}"><r:Description xmlns:c="${crs}" r:about="" c:PresetType="Normal" c:ProcessVersion="6.7" ${extra} ${attrs}>${children}</r:Description></r:RDF></x:xmpmeta>`;
const base = () => ({ ...initialNativeSettings(), version: 2 as const, controls: { 'light.exposure': -.5, 'light.contrast': 8, 'wb.temp': 5200 },
  composition: { rotation: 90 as const, flipX: false, flipY: true, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } },
  curves: { red: [{ x: 0, y: 0 }, { x: 1, y: .9 }] }, masks: [{ id: 1, enabled: true, invert: false,
    shape: { kind: 'linear' as const, start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }, adjust: { exposure: 1, contrast: 0, saturation: 0, amount: 100 } }] });

test('namespace-aware preset identity, localized labels and explicit partial report', () => {
  const report = readXmpPreset(packet('c:Exposure2012="+1.50" c:Saturation="-20" c:Temperature="5200"',
    '<c:Name><r:Alt><r:li xml:lang="ko-KR">한글</r:li><r:li xml:lang="x-default">Warm &amp; Soft</r:li></r:Alt></c:Name><c:Group>사용자</c:Group>'));
  assert.equal(report.kind, 'preset'); assert.equal(report.name, 'Warm & Soft'); assert.equal(report.group, '사용자');
  assert.equal(report.processVersion, '6.7'); assert.deepEqual(report.blockers, []);
  assert.equal(report.entries.find(e => e.tag === 'Temperature')?.status, 'unsupported');
  assert.match(report.warnings.join(' '), /미검증/);
  assert.throws(() => xmpPresetPatch(report, false));
  assert.deepEqual(xmpPresetPatch(report, true).controls, { 'light.exposure': 1.5, 'color.saturation': -20 });
});

test('element properties, declared UTF-8 and XMP packets remain data only', () => {
  const xml = '<?xml version="1.0" encoding="UTF-8"?><?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    packet('', '<c:Exposure2012>1</c:Exposure2012><c:Saturation>&#45;10</c:Saturation><c:Name>&lt;script&gt;</c:Name>') + '<?xpacket end="w"?>';
  assert.equal(readXmpPreset(xml).name, '<script>');
  assert.equal(readXmpPreset(xml).patch.controls['color.saturation'], -10);
});

for (const [name, text] of Object.entries({
  DTD: '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///C:/secret">]>' + packet(),
  entity: packet('c:Exposure2012="&remote;"'),
  network: packet('', '<c:Name r:resource="https://example.invalid/x"/>'),
  path: packet('', '<c:Name xml:base="file:///C:/x"/>'),
  inclusion: packet('', '<i:include xmlns:i="http://www.w3.org/2001/XInclude" href="../x"/>'),
  duplicate: packet('c:Exposure2012="1" c:Exposure2012="2"'),
  aliasDuplicate: packet('c:Exposure2012="1" alt:Exposure2012="2"', '', `xmlns:alt="${crs}"`),
  attrChildDuplicate: packet('c:Exposure2012="1"', '<c:Exposure2012>2</c:Exposure2012>'),
  childDuplicate: packet('', '<c:Exposure2012>1</c:Exposure2012><c:Exposure2012>2</c:Exposure2012>'),
  namespaceSpoof: packet().replace(`xmlns:c="${crs}"`, 'xmlns:c="evil"'),
  unbound: packet().replace(`xmlns:c="${crs}"`, ''),
  mismatch: packet().replace('</r:RDF>', '</r:Other>'),
  broken: packet().slice(0, -1),
  NaN: packet('c:Exposure2012="NaN"'), infinity: packet('c:Exposure2012="Infinity"'), exponent: packet('c:Exposure2012="1e309"'),
  range: packet('c:Exposure2012="5.01"'), integer: packet('c:Saturation="1.1"'),
  invalidReference: packet('c:Name="&#0;"'), invalidSurrogate: packet('c:Name="\uD800"'),
  cdata: packet('', '<c:Name><![CDATA[x]]></c:Name>'),
  multiple: packet() + packet(),
  extraDescription: packet().replace('</r:RDF>', '<r:Description c:Exposure2012="2"/></r:RDF>'),
})) test(`unsafe or malformed ${name} cannot change baseline`, () => {
  const before = base(), original = structuredClone(before);
  assert.throws(() => applyNativeColorPatch(before, xmpPresetPatch(readXmpPreset(text), true), 100));
  assert.deepEqual(before, original);
});

test('input byte, node, attribute, depth budgets and malformed syntax are bounded', () => {
  for (const text of ['한'.repeat(34_000), '<a>'.repeat(17) + '</a>'.repeat(17), '<a>' + '<b/>'.repeat(2048) + '</a>',
    '<a ' + Array.from({ length: 257 }, (_, i) => `x${i}="1"`).join(' ') + '/>', '<a x="1"y="2"/>', '<a/>tail', '<a><!--a--b--></a>',
    '<a xmlns:xml="bad"/>', '<a>&#x110000;</a>', '<a>]]></a>', '<?xml-stylesheet href="x"?><a/>']) assert.throws(() => readXmlSubset(text));
  assert.equal(readXmlSubset('<a x="&amp;">&#x1F600;</a>').text, '😀');
});

test('sidecar, profiles, dependency and unknown process remain blocked despite acknowledgement', () => {
  for (const [text, kind] of [
    [packet('c:Exposure2012="1" c:RawFileName="photo.dng"'), 'sidecar'],
    [packet('c:Exposure2012="1" c:ProfileName="Profile"'), 'profile'],
    [packet('c:Exposure2012="1" c:CameraProfile="Adobe Standard"'), 'preset'],
    [packet('c:Exposure2012="1"', '<c:Look><r:Description c:Name="Missing"/></c:Look>'), 'preset'],
    [packet().replace('6.7', '99.0'), 'preset'], [packet().replace('c:ProcessVersion="6.7"', ''), 'preset'],
    [packet('c:Exposure2012="1" c:SupportsNonRaw="False"'), 'preset'],
    [packet('c:Exposure2012="1" c:CameraModelRestriction="Camera"'), 'preset'],
    [packet().replace('Normal', 'Adaptive'), 'unknown'],
  ]) {
    const report = readXmpPreset(text); assert.equal(report.kind, kind); assert.ok(report.blockers.length);
    assert.throws(() => xmpPresetPatch(report, true));
  }
});

test('strength endpoints, stable baseline, absent fields and explicit zero preserve unrelated edits', () => {
  const before = base(), original = structuredClone(before), patch = xmpPresetPatch(readXmpPreset(packet()), true);
  assert.deepEqual(applyNativeColorPatch(before, patch, 0), before);
  const full = applyNativeColorPatch(before, patch, 100);
  assert.equal(full.controls['light.exposure'], 1.5); assert.equal(full.controls['color.saturation'], -20);
  assert.equal(applyNativeColorPatch(before, patch, 50).controls['light.exposure'], .5);
  for (const strength of [100, 50, 0, 75, 100]) {
    const actual = applyNativeColorPatch(before, patch, strength);
    assert.deepEqual(actual.composition, before.composition); assert.deepEqual(actual.masks, before.masks); assert.deepEqual(actual.curves, before.curves);
    assert.equal(actual.controls['light.contrast'], 8); assert.equal(actual.controls['wb.temp'], 5200);
  }
  assert.deepEqual(before, original);
  assert.equal(applyNativeColorPatch(before, xmpPresetPatch(readXmpPreset(packet('c:Exposure2012="0"')), true), 100).controls['light.exposure'], undefined);
  assert.deepEqual(parseNativeSettings(serializeNativeSettings(full)), full);
});

test('patch boundary rejects forbidden controls, nonfinite strength, shape and mutation attempts', () => {
  const patch = xmpPresetPatch(readXmpPreset(packet()), true);
  for (const strength of [-1, 101, NaN, Infinity]) assert.throws(() => applyNativeColorPatch(base(), patch, strength));
  for (const controls of [{ 'light.exposure': Infinity }, { 'color.temp': 1 }, { 'light.exposure': 6 }, JSON.parse('{"__proto__":1}')])
    assert.throws(() => applyNativeColorPatch(base(), { ...patch, controls }, 0));
  assert.throws(() => applyNativeColorPatch(base(), { ...patch, composition: {} } as any, 100));
});

test('an explicit neutral control that is already present remains a true no-op without a history step', () => {
  const before = { ...initialNativeSettings(), controls: { 'light.exposure': 0, 'color.saturation': 0 } };
  const patch = xmpPresetPatch(readXmpPreset(packet('c:Exposure2012="0" c:Saturation="0"')), true);
  const next = applyNativeColorPatch(before, patch, 100);
  assert.deepEqual(next, before);
  const history = emptyHistory<typeof before>();
  assert.equal(recordEdit(history, before, next), history);
});

test('one commit supports undo/redo; file reopening preserves original bytes and committed native settings', async () => {
  const before = { frame: 'white' as const, frameWidth: 6, caption: '사진', native: base() };
  const next = { ...before, native: applyNativeColorPatch(before.native, xmpPresetPatch(readXmpPreset(packet()), true), 80) };
  const history = recordEdit(emptyHistory<typeof before>(), before, next);
  const undo = travelHistory(history, next, 'undo'); assert.deepEqual(undo.value, before);
  const redo = travelHistory(undo.history, undo.value, 'redo'); assert.deepEqual(redo.value, next);
  const blob = new Blob([rgbPng(8, 6, 8, (x: number, y: number) => [30 + x, 40 + y, 90])], { type: 'image/png' });
  const snapshot: WorkspaceSnapshot = { format: 'photoframe-workspace', version: 2, selectedId: 'p', photos: [{ id: 'p', name: '합성.png', width: 8, height: 6,
    engine: 'lightcraft', edit: next, assetKey: 'p', original: { assetKey: 'p', width: 8, height: 6 } }] };
  const file = await writeWorkspaceFile(snapshot, new Map([['p', blob]]));
  const reopened = await readWorkspaceFile(file);
  assert.deepEqual(reopened.snapshot, snapshot);
  assert.deepEqual(await reopened.assets.get('p')!.arrayBuffer(), await blob.arrayBuffer());
  assert.deepEqual(await (await writeWorkspaceFile(reopened.snapshot, reopened.assets)).arrayBuffer(), await file.arrayBuffer());
});

test('pinned product WASM: 32×24 synthetic preset preview and reopened PNG16 output reproduce exactly', async () => {
  const wasm = readFileSync(new URL(import.meta.resolve('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm')));
  const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha(wasm), '7f137977793666da655c40ebee2f32910c418516fe3d0ae45fb2e0d54c836bf9');
  await init({ module_or_path: wasm });
  const original = rgbPng(32, 24, 8, (x: number, y: number) => [25 + x * 3, 20 + y * 4, 80 + x]);
  const sourceCopy = original.slice(), photo = new LightCraftPhoto(original);
  try {
    const baseline = initialNativeSettings(), patch = xmpPresetPatch(readXmpPreset(packet()), true);
    const render = (settings: ReturnType<typeof initialNativeSettings>) => {
      const frame = photo.render_settings(serializeNativeSettings(settings), 32, 24);
      try { assert.equal(frame.width, 32); assert.equal(frame.height, 24); return frame.take_rgba(); } finally { frame.free(); }
    };
    const before = render(baseline), final = applyNativeColorPatch(baseline, patch, 100), pixels = render(final);
    assert.deepEqual(render(applyNativeColorPatch(baseline, patch, 0)), before); assert.notDeepEqual(pixels, before);
    assert.deepEqual(render(applyNativeColorPatch(baseline, patch, 100)), pixels);
    const edit = { frame: 'none' as const, frameWidth: 6, caption: '', native: final };
    const snapshot: WorkspaceSnapshot = { format: 'photoframe-workspace', version: 2, selectedId: 'small', photos: [{ id: 'small', name: 'synthetic.png', width: 32, height: 24,
      engine: 'lightcraft', edit, assetKey: 'small', original: { assetKey: 'small', width: 32, height: 24 } }] };
    const restored = await readWorkspaceFile(await writeWorkspaceFile(snapshot, new Map([['small', new Blob([original], { type: 'image/png' })]])));
    const saved = restored.snapshot.photos[0]; assert.equal(saved.engine, 'lightcraft'); if (saved.engine !== 'lightcraft') throw Error('wrong engine');
    const output = photo.export_png16_original(serializeNativeSettings(final));
    assert.deepEqual(photo.export_png16_original(serializeNativeSettings(saved.edit.native)), output);
    assert.deepEqual(render(saved.edit.native), pixels); assert.deepEqual(original, sourceCopy);
    if (process.env.PHOTOFRAME_OUTPUT_ROOT) {
      const run = process.env.PHOTOFRAME_OUTPUT_ROOT;
      writeFileSync(path.join(run, 'synthetic-input.png'), original, { flag: 'wx' });
      writeFileSync(path.join(run, 'preset-output.png'), output, { flag: 'wx' });
      writeFileSync(path.join(run, 'pixel-evidence.json'), JSON.stringify({ width: 32, height: 24, wasmSha256: sha(wasm), inputSha256: sha(original),
        outputPng16Sha256: sha(output), beforeRgbaSha256: sha(before), afterRgbaSha256: sha(pixels), settings: final,
        checks: ['zero-equals-baseline', 'full-repeat-identical', 'workspace-reopen-rgba-png16-identical', 'source-bytes-unchanged'] }, null, 2), { flag: 'wx' });
    }
    photo.clear_cache(); assert.equal(photo.cache_bytes(), 0);
  } finally { photo.free(); }
});
