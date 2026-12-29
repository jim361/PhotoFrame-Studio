// Compare actual renderer output, including when linker output differs between builds.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { callHelper, loadHelper, sha } from '../../packages/lightcraft-bridge/tests/helper-wire.mjs';

const paths = process.argv.slice(2);
assert.equal(paths.length, 2, 'Pass the baseline and rebuilt native-manifest.json paths.');
const read = path => readFileSync(new URL('../../' + path, import.meta.url));
const wasm = sha(read('packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm'));
const helpers = paths.map(path => loadHelper(path, wasm));
const [original, rebuilt] = helpers.map(helper => helper.manifest);
assert.equal(rebuilt.rendererFingerprint, original.rendererFingerprint, 'Renderer inputs differ');
const settings = read('tools/native-runtime/settings.json').toString('utf8');
const recipes = {
  adjustments: settings,
  gold: JSON.stringify({ lutVersion: 1, settings, look: { id: 'kodak-gold-200-e7022-v1', strength: 100 } }),
};
const operations = [
  ...['preview', 'detail'].map(kind => ({ kind, maxWidth: 384, maxHeight: 384 })),
  ...['rgb16', 'jpeg', 'png16', 'tiff16'].map(format => ({ kind: 'encode', format, maxEdge: 384 })),
];
const results = [];
for (const source of ['apps/editor/src-tauri/tests/fixtures/runtime-small.png', 'apps/editor/public/demo/fronalpstock.jpg']) {
  const image = read(source);
  for (const [name, recipe] of Object.entries(recipes)) {
    for (const operation of operations) {
      const label = operation.format ?? operation.kind;
      const [a, b] = helpers.map(helper => callHelper(helper, image, recipe, operation));
      assert.ok(!a.exit && !b.exit && a.payload.length > 0, `${source} / ${name} / ${label} failed`);
      assert.deepEqual(b.header.output, a.header.output);
      assert.ok(b.payload.equals(a.payload), `${source} / ${name} / ${label} differs`);
      results.push({ source, recipe: name, operation: label, sha256: sha(a.payload) });
    }
  }
}
console.log(JSON.stringify({ original: original.exeSha256, rebuilt: rebuilt.exeSha256,
  rendererFingerprint: original.rendererFingerprint, matched: results.length, results }, null, 2));
