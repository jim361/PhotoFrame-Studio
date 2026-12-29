import assert from 'node:assert/strict';
import test from 'node:test';
import { exportPreset, readExportPresets, saveExportPresets } from '../src/exportPresets.ts';

test('output presets survive restart without photo identity, folder or metadata opt-in', () => {
  let value = '';
  const storage = { getItem: () => value || null, setItem: (_key: string, data: string) => { value = data; } } as Storage;
  const preset = { name: '인화용', format: 'frame-jpeg', maxEdge: 3590, quality: 91, outerRatio: '4:5' } as const;
  const input = { ...preset, photoId: 'private', folder: 'private', metadataPolicy: 'original-capture', format: 'frame-png16' as const };
  saveExportPresets(storage, [preset, { ...input, name: '보관용' }]);
  assert.doesNotMatch(value, /private|original-capture|metadataPolicy/);
  assert.deepEqual(readExportPresets(storage)[0], preset);
  assert.throws(() => saveExportPresets(storage, [preset, preset]), /이름/);
  assert.equal(readExportPresets(storage).length, 2);
  assert.throws(() => exportPreset({ ...preset, quality: 101 }));
  assert.throws(() => exportPreset({ ...preset, maxEdge: 0 }));
  assert.throws(() => exportPreset({ ...preset, outerRatio: 'invalid' }));
  assert.equal(exportPreset({ ...preset, format: 'jpeg' }).outerRatio, '');
  value = '{broken';
  assert.throws(() => readExportPresets(storage));
});
