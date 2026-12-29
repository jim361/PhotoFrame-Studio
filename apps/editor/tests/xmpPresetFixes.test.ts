import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import vm from 'node:vm';
import ts from 'typescript';
import path from 'node:path';
import { readXmpPreset, xmpPresetPatch } from '../src/xmpPreset.ts';
import { readXmlSubset } from '../src/xmlSubset.ts';

const packet = (settings: string) => `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description
  xmlns:c="http://ns.adobe.com/camera-raw-settings/1.0/" c:PresetType="Normal" c:ProcessVersion="6.7" c:Exposure2012="2" ${settings}/></r:RDF>`;
test('disabled LensProfileEnable is reported but does not become a required color profile', () => {
  const report = readXmpPreset(packet('c:LensProfileEnable="0"'));
  assert.deepEqual(report.requiredProfiles, []); assert.deepEqual(report.blockers, []);
  assert.equal(report.entries.find(entry => entry.tag === 'LensProfileEnable')?.status, 'unsupported');
  assert.throws(() => xmpPresetPatch(report, false));
  assert.deepEqual(xmpPresetPatch(report, true).controls, { 'light.exposure': 2 });
});
test('enabled and malformed lens flags never silently apply; actual color dependencies still block', () => {
  const active = readXmpPreset(packet('c:LensProfileEnable="1"'));
  assert.ok(active.blockers.length); assert.throws(() => xmpPresetPatch(active, true));
  assert.deepEqual(active.requiredProfiles, []);
  for (const value of ['', 'false', 'true', 'NaN', '-1', '2', '0.0', '00']) assert.throws(() => readXmpPreset(packet(`c:LensProfileEnable="${value}"`)));
  for (const dependency of ['c:CameraProfile="Adobe Color"', 'c:Look="Missing"', 'c:CameraProfileDigest="missing"', 'c:LensProfileName="Unresolved"']) {
    const report = readXmpPreset(packet(`c:LensProfileEnable="0" ${dependency}`));
    assert.ok(report.requiredProfiles.length); assert.throws(() => xmpPresetPatch(report, true));
  }
});
test('named and numeric entities preserve XML character checks and do not recursively decode', () => {
  assert.equal(readXmlSubset('<n>&amp;&lt;&gt;&quot;&apos;&#65;&#x1F600;&amp;lt;</n>').text, '&<>"\'A😀&lt;');
  for (const body of ['&', '&&', '&amp', '&x;', '&#;', '&#x;', '&#0;', '&#xD800;', '&#x110000;', '&amp&semi;', '&amp;;bad&'])
    assert.throws(() => readXmlSubset(`<n>${body}</n>`));
});

// A test-only export observes indexed character work without a wall-clock deadline or a production counter.
const source = readFileSync(new URL('../src/xmlSubset.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source + '\nexport { decode as probeDecode };', { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} as { probeDecode(text: string): string } };
vm.compileFunction(code, ['exports'])(module.exports);
function observed(text: string) {
  let reads = 0;
  const instrumented = new Proxy({}, { get(_target, key) {
    if (typeof key === 'string' && /^\d+$/.test(key)) { reads++; return text[Number(key)]; }
    const value = Reflect.get(Object(text), key); return typeof value === 'function' ? value.bind(text) : value;
  } });
  let error = false;
  try { module.exports.probeDecode(instrumented as string); } catch { error = true; }
  return { reads, error };
}
test('entity rejection stops at the next ampersand and valid scans have bounded character work', () => {
  for (const length of [2000, 4000, 8000, 32000]) {
    const bad = observed('&'.repeat(length));
    assert.equal(bad.error, true); assert.ok(bad.reads > 0 && bad.reads <= 8);
    for (const value of ['a'.repeat(length), '&amp;'.repeat(length / 5), '&' + 'a'.repeat(length)]) {
      const run = observed(value); assert.ok(run.reads > 0 && run.reads <= value.length * 5 + 8);
    }
    assert.throws(() => readXmlSubset('<n>' + '&'.repeat(length) + '</n>'));
  }
});
test('entity timing samples are diagnostic only; acceptance never depends on absolute time', () => {
  const old = (text: string) => text.replace(/&([^;]*);|&/g, () => { throw new Error('invalid'); });
  const samples = [2000, 4000, 8000].map(length => {
    const input = '&'.repeat(length), measure = (fn: (value: string) => unknown) => {
      const values = [];
      for (let i = 0; i < 5; i++) { const start = performance.now(); try { fn(input); } catch {} values.push(performance.now() - start); }
      return values.sort((a, b) => a - b)[2];
    };
    return { length, oldMedianMs: measure(old), candidateMedianMs: measure(module.exports.probeDecode), observed: observed(input) };
  });
  if (process.env.PHOTOFRAME_OUTPUT_ROOT) writeFileSync(path.join(process.env.PHOTOFRAME_OUTPUT_ROOT, 'entity-work.json'), JSON.stringify(samples, null, 2), { flag: 'wx' });
});
