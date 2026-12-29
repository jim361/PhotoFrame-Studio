import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { rustNotices } from './rust.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = join(root, 'licenses/RUNTIME-NOTICES.txt');
const read = path => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
const json = path => JSON.parse(read(path));
const sha = data => createHash('sha256').update(data).digest('hex');
const check = (condition, message) => { if (!condition) throw new Error(message); };

// Every external supplement is a checked-in UTF-8 text. Generation never fetches data.
const supplements = {
  'MPL-2.0.txt': 'fab3dd6bdab226f1c08630b1dd917e11fcb4ec5e1e020e2c16f83a0a13863e85',
  'alloc-stdlib-0.3.0-LICENSE.txt': 'c0c56f26d9c051cac4d200c34c84e7ae9aaa853e01a982a1df08b09931e518ae',
  'webview2-rs-MIT.txt': '0dcf41516e608bbcb6cdc5229feb7b86fe4a643b85e7df251133c93408fdac73',
  'WebView2-1.0.3800.47-LICENSE.txt': '0af8f1b807512aae39c2ac1aa4d0cae65cabecb6fd554b8439a5162a0d6eca55',
  'WebView2-1.0.3800.47-NOTICE.txt': '106423785c5b7eba0a8e61d1837f2132e9c828e20ad530f565d981c1df60dd90',
  'NSIS-3.13-COPYING.txt': '6cc665347be5c84b76bf0fd6f85fbb0c33261e89b3408aa3e3e55dbe95e12d89',
  'nsis-tauri-utils-0.5.3-MIT.txt': '1c1020fa10a6bf318717e82c911bcc54ebdfb9bb280460ae332bcb2f82f57fbe',
};
function supplement(file) {
  const text = read('licenses/sources/' + file);
  check(sha(text) === supplements[file], 'Check upstream text for ' + file);
  return text;
}

const index = [];
const texts = new Map();
function entry(label, files) {
  check(files.length, 'Missing notices for ' + label);
  const refs = new Set();
  for (const file of files) {
    check(file?.trim() && !/[\0\uFFFD]/.test(file), 'Invalid notice for ' + label);
    const text = file.replaceAll('\r\n', '\n').replace(/^\n+|\n+$/g, '');
    if (!texts.has(text)) texts.set(text, '[' + (texts.size + 1) + ']');
    refs.add(texts.get(text));
  }
  index.push(label + '  ' + [...refs].join(' '));
}

const lock = json('package-lock.json').packages;
function npmPackage(name) {
  const dir = 'node_modules/' + name;
  const pkg = json(dir + '/package.json');
  const pinned = lock[dir];
  check(pkg.name === name && pinned?.version === pkg.version && pinned.license === pkg.license,
    'Installed package does not match package-lock.json: ' + name);
  const files = readdirSync(join(root, dir)).sort()
    .filter(f => /^(?:licen[cs]e|notice|third-party-license)(?:[._-]|$)/i.test(f))
    .map(f => read(dir + '/' + f));
  // Vite's modulepreload helper uses the core license. Its CLI dependencies are build tools.
  if (name === 'vite') files[0] = files[0].split('\n# Licenses of bundled dependencies')[0];
  const license = name === 'lucide-react' ? 'ISC + Feather MIT' : pkg.license;
  entry(name + '@' + pkg.version + ' | ' + license, files);
  if (name === '@tauri-apps/api') {
    const core = read(dir + '/core.js');
    const tslib = read(dir + '/external/tslib/tslib.es6.js');
    entry('  Tauri API source header', [core.match(/^\/\/ Copyright .*?(?:\n\/\/ SPDX-License-Identifier: .*)+/m)?.[0]]);
    entry('  Microsoft tslib (embedded in Tauri API)', [tslib.match(/^\/\*+([\s\S]*?)\*+ \*\//)?.[1]]);
  }
  return pinned;
}

function webNotices() {
  index.push('Web runtime');
  const dependencies = json('apps/editor/package.json').dependencies;
  check(JSON.stringify(dependencies) === JSON.stringify(lock['apps/editor'].dependencies),
    'Editor dependencies do not match package-lock.json');
  const names = new Set(Object.keys(dependencies).sort());
  for (const name of names) {
    const pkg = npmPackage(name);
    for (const dep of Object.keys(pkg.dependencies ?? {}).sort()) {
      check(!lock['node_modules/' + name + '/node_modules/' + dep], 'Review nested dependency of ' + name);
      names.add(dep);
    }
  }
  check(read('node_modules/exifr/LICENSE') === read('apps/editor/public/licenses/exifr.txt'), 'Stale exifr notice');
  index.push('\nBuild tools with possible embedded helpers or templates');
  for (const name of ['vite', 'rolldown', '@tauri-apps/cli']) npmPackage(name);

  check(sha(readFileSync(join(root, 'apps/editor/public/demo/fronalpstock.jpg'))) ===
    '5aa4bb3f5c51bc2f13ad3e7bb7f951884f355d2edc3f647295fd538476512156', 'Review demo photograph credit');
  index.push('',
    'Demo photograph — demo/fronalpstock.jpg',
    'Fronalpstock big.jpg by Hannes Röst. Wikimedia Commons thumbnail, resized to 1280 × 575.',
    'Source: https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg',
    'Creative Commons Attribution-ShareAlike 3.0 Unported (CC BY-SA 3.0)',
    'https://creativecommons.org/licenses/by-sa/3.0/',
    'When sharing an adaptation, credit the author, identify changes and keep the license link.',
    'Share adaptations under the same or a compatible license. This credit covers the photograph only.');
}

function packagingNotices() {
  check(lock['node_modules/@tauri-apps/cli'].version === '2.12.4', 'Review installer tool versions');
  index.push('\nWindows packaging and WebView2 loader');
  entry('Microsoft.Web.WebView2 1.0.3800.47 | x64 WebView2LoaderStatic.lib (SDK license and notices)',
    ['LICENSE', 'NOTICE'].map(type => supplement('WebView2-1.0.3800.47-' + type + '.txt')));
  index.push('  https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47',
    '  The separately installed Microsoft WebView2 Runtime has its own terms.');
  entry('NSIS 3.13 | installer components', [supplement('NSIS-3.13-COPYING.txt')]);
  entry('nsis-tauri-utils 0.5.3 | MIT or Apache-2.0',
    [supplement('nsis-tauri-utils-0.5.3-MIT.txt'), read('node_modules/@tauri-apps/api/LICENSE-APACHE-2.0')]);
  index.push('  https://github.com/tauri-apps/nsis-tauri-utils/tree/nsis_tauri_utils-v0.5.3');
}

function main() {
  const { values } = parseArgs({ options: { 'cargo-home': { type: 'string' }, check: { type: 'boolean' } } });
  const home = values['cargo-home'] || process.env.CARGO_HOME;
  check(home, 'Supply --cargo-home or set CARGO_HOME.');
  index.push('PhotoFrame Studio | Third-party notices', '',
    'The numbers below refer to the full texts at the end of this file.',
    'These terms cover the identified third-party materials only.',
    'No license to original PhotoFrame Studio code is granted by this notice.', '');
  webNotices();
  packagingNotices();
  rustNotices({ root, home: resolve(home), index, entry, read, json, check, sha, supplement });
  const sections = [...texts].map(([text, number]) => number + '\n' + text);
  const content = index.join('\n') + '\n\n========== License and notice texts ==========\n\n' + sections.join('\n\n') + '\n';
  check(!/(?:\b[a-z]:[\\/](?![\\/])|[\\/](?:Users|home|AppData)[\\/])/i.test(content)
    && !content.includes(root) && !content.includes(resolve(home)), 'Unexpected local path in notices');
  if (values.check) check(readFileSync(output, 'utf8') === content, 'RUNTIME-NOTICES.txt is out of date. Regenerate without --check.');
  else writeFileSync(output, content);
  console.log((values.check ? 'Verified' : 'Wrote') + ' licenses/RUNTIME-NOTICES.txt | ' + texts.size + ' texts | SHA-256 ' + sha(content));
}

try { main(); } catch (error) {
  console.error(error.code ? 'Notice generation failed: ' + error.code + ' (check local inputs)' : error.message);
  process.exitCode = 1;
}
