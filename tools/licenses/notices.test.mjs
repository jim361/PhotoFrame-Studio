import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lightcraftLicenses } from '../../apps/editor/lightcraft-licenses.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
const notice = read('licenses/RUNTIME-NOTICES.txt');
const [index, bodies] = notice.split('========== License and notice texts ==========');
const entries = index.split('\n').filter(line => /\[\d+\]$/.test(line));
const texts = bodies.split(/^\[\d+\]$/m).map(text => text.trim());

function entry(prefix) {
  const matches = entries.filter(line => line.startsWith(prefix));
  assert.equal(matches.length, 1, prefix);
  return matches[0];
}

function hasText(prefix, file) {
  const refs = [...entry(prefix).matchAll(/\[(\d+)\]/g)];
  const expected = read(file).trim();
  assert.ok(refs.some(([, n]) => texts[n] === expected), prefix + ' missing ' + file);
}

test('every reference resolves and every text has an entry', () => {
  const refs = new Set([...index.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1])));
  assert.equal(refs.size, texts.length - 1);
  for (const ref of refs) assert.ok(texts[ref]?.length > 0, 'Missing notice ' + ref);
  assert.ok(!/(\b[a-z]:[\\/](?![\\/])|[\\/](Users|home|AppData)[\\/]|\uFFFD|\0)/i.test(notice));
});

test('web packages use locked versions and full installed notices', () => {
  const lock = JSON.parse(read('package-lock.json')).packages;
  for (const name of ['react', 'react-dom', 'scheduler', 'lucide-react', 'exifr', '@tauri-apps/api']) {
    const path = 'node_modules/' + name;
    const prefix = name + '@' + lock[path].version + ' | ';
    const files = name === '@tauri-apps/api' ? ['LICENSE-MIT', 'LICENSE-APACHE-2.0', 'LICENSE.spdx'] : ['LICENSE'];
    for (const file of files) hasText(prefix, path + '/' + file);
  }
  for (const value of ['Copyright (c) 2013-present Cole Bemis', 'ISC License', 'Microsoft tslib',
    'Fronalpstock big.jpg by Hannes Röst', 'https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg',
    'https://creativecommons.org/licenses/by-sa/3.0/']) assert.ok(notice.includes(value), value);
});

test('Cargo scope and versions match the reviewed Windows and WASM dependency sets', () => {
  const rust = entries.filter(line => /^[^ ]+@[^ ]+ \| (host|helper|wasm)\b/.test(line));
  const sets = { host: new Set(), helper: new Set(), wasm: new Set() };
  for (const line of rust) {
    const [name, scopes] = line.split(' | ');
    for (const scope of scopes.split(', ')) {
      assert.ok(!sets[scope].has(name), 'Duplicate scope for ' + name);
      sets[scope].add(name);
    }
  }
  assert.deepEqual([rust.length, sets.host.size, sets.helper.size, sets.wasm.size], [350, 245, 148, 142]);
  for (const name of ['tauri@2.12.5', 'wry@0.57.1', 'tao@0.37.2', 'webview2-com-sys@0.39.1']) {
    assert.ok(sets.host.has(name), name);
  }
  for (const name of ['libm@0.2.16', 'core_detect@1.0.0', 'cpufeatures@0.2.17', 'cpufeatures@0.3.2',
    'multiversion@0.8.1', 'multiversion-macros@0.8.1', 'simdutf8@0.1.5', 'target-features@0.1.6']) {
    assert.ok(sets.helper.has(name), name);
  }
  const bridge = 'packages/lightcraft-bridge/';
  for (const pkg of JSON.parse(read(bridge + 'dependency-sources.json'))) {
    const id = pkg.name + '@' + pkg.version;
    assert.ok(sets.wasm.has(id), id);
    for (const file of pkg.license_files) hasText(id + ' | ', bridge + file.path);
  }
  hasText('libm@0.2.16 | ', 'packages/lightcraft-native/vendor/libm/LICENSE.txt');
  const profiles = [...entry('hayro-jpeg2000@0.3.5 | ').matchAll(/\[(\d+)\]/g)].map(([, n]) => texts[n]);
  assert.ok(profiles.some(text => text.includes('saucecontrol/Compact-ICC-Profiles')));
  assert.ok(profiles.some(text => text.startsWith('CC0 1.0 Universal')));
  assert.ok(index.includes('This software is based in part on the work of the Independent JPEG Group.'));
});

test('upstream supplements and MPL sources are attached to their packages', () => {
  for (const [label, file] of [
    ['alloc-stdlib@0.3.0', 'alloc-stdlib-0.3.0-LICENSE.txt'],
    ['selectors@0.38.0', 'MPL-2.0.txt'],
    ['webview2-com@', 'webview2-rs-MIT.txt'],
    ['webview2-com-macros@', 'webview2-rs-MIT.txt'],
    ['webview2-com-sys@', 'webview2-rs-MIT.txt'],
    ['Microsoft.Web.WebView2 ', 'WebView2-1.0.3800.47-LICENSE.txt'],
    ['Microsoft.Web.WebView2 ', 'WebView2-1.0.3800.47-NOTICE.txt'],
    ['NSIS 3.13', 'NSIS-3.13-COPYING.txt'],
    ['nsis-tauri-utils 0.5.3', 'nsis-tauri-utils-0.5.3-MIT.txt'],
  ]) hasText(label, 'licenses/sources/' + file);
  const sources = entries.filter(line => line.includes(' | MPL-2.0 '));
  assert.equal(sources.length, 5);
  for (const line of sources) {
    const [name, version] = line.split(' ')[0].split('@');
    const url = 'https://crates.io/api/v1/crates/' + name + '/' + version + '/download';
    assert.ok(index.includes(line + '\n  ' + url + '\n  Source SHA-256 '), name);
  }
});

test('Vite closeBundle copies the runtime notices and preserves bridge files in an isolated directory', t => {
  const parent = realpathSync(tmpdir());
  const temp = mkdtempSync(join(parent, 'studio-notices-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(temp)), parent);
    rmSync(temp, { recursive: true });
  });
  lightcraftLicenses(pathToFileURL(temp).href).closeBundle();
  for (const file of ['licenses/RUNTIME-NOTICES.txt', 'NOTICE', 'dependency-sources.json',
    'build-provenance.json', 'licenses/lightcraft/NOTICE', 'licenses/lightcraft/LICENSE-MIT']) {
    const source = file === 'licenses/RUNTIME-NOTICES.txt' ? file : 'packages/lightcraft-bridge/' + file;
    assert.ok(readFileSync(join(temp, file)).equals(readFileSync(join(root, source))), file);
  }
});
