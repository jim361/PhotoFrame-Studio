import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const windows = 'x86_64-pc-windows-msvc';
const bridge = 'packages/lightcraft-bridge';
const helper = 'packages/lightcraft-native';
const registry = 'registry+https://github.com/rust-lang/crates.io-index';
const key = pkg => pkg.name + '-' + pkg.version;
const inputs = [
  ['host', 'apps/editor/src-tauri', windows, ['--features', 'tauri/custom-protocol']],
  ['helper', helper, windows, ['--no-default-features', '--features',
    'compat-log2,compat-exp2,compat-pow,compat-cbrt,compat-atan2,compat-exp,compat-hypot,compat-sin,compat-cos']],
  ['wasm', bridge, 'wasm32-unknown-unknown', []],
];
const local = new Set(['photoframe-studio-desktop', 'native-helper-host', 'photoframe-lightcraft-native',
  'photoframe-lightcraft-bridge', 'photoframe-lut']);
const supplemental = {
  'alloc-stdlib-0.2.4': 'ae42d22078b98549e987d2f03d12df7b984fde47',
  'alloc-stdlib-0.3.0': '0a81fd6928ea3b33c8cd484aa4575d50ffb98012',
  'webview2-com-0.39.1': 'edc2caf886175ccaebe86078c9cfe1ae2a187328',
  'webview2-com-macros-0.8.1': 'dffa41a8a46d3f5565eefbff2de57d38d399f158',
  'webview2-com-sys-0.39.1': 'edc2caf886175ccaebe86078c9cfe1ae2a187328',
};

function collect({ root, home, read, check }, toolchain) {
  const packages = new Map();
  for (const [scope, dir, target, flags] of inputs) {
    const checksums = new Map();
    for (const block of read(dir + '/Cargo.lock').split('[[package]]')) {
      if (!block.includes('source = "' + registry + '"')) continue;
      const field = name => block.match(new RegExp('^' + name + ' = "([^"]+)"', 'm'))?.[1];
      checksums.set(field('name') + '-' + field('version'), field('checksum'));
    }
    // metadata resolves target and feature conditions without compiling or running build scripts.
    const data = execFileSync(join(toolchain, 'bin/cargo.exe'), [
      'metadata', '--offline', '--locked', '--format-version', '1', '--filter-platform', target,
      '--manifest-path', dir + '/Cargo.toml', ...flags,
    ], { cwd: root, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CARGO_HOME: home, CARGO_NET_OFFLINE: 'true', RUSTC: join(toolchain, 'bin/rustc.exe') } });
    const { packages: resolved } = JSON.parse(data);
    const names = new Set();
    for (const pkg of resolved) {
      if (!pkg.source && local.has(pkg.name)) continue;
      const id = key(pkg);
      names.add(id);
      check(pkg.license && (pkg.source || ['libm', 'lightcraft-pipeline'].includes(pkg.name)),
        'Review local dependency or missing license: ' + id);
      const checksum = checksums.get(id);
      if (pkg.source === registry) check(checksum, 'Missing lockfile checksum: ' + id);
      const previous = packages.get(id);
      if (previous) {
        const vendoredLibm = id === 'libm-0.2.16' && (!previous.source || !pkg.source);
        check(previous.license === pkg.license && (vendoredLibm ||
          (previous.source === pkg.source && previous.checksum === checksum)), 'Conflicting package identity: ' + id);
      }
      // libm is vendored in the helper. Use its registry archive for the WASM record as well.
      const source = previous?.source ? previous : pkg;
      const scopes = new Set(previous?.scopes);
      scopes.add(scope);
      packages.set(id, { ...source, checksum: previous?.checksum ?? checksum, scopes: [...scopes] });
    }
    console.log(scope + ' | ' + names.size + ' third-party names and versions');
  }
  return packages;
}

function registryFiles(pkg, { home, sha, check, read, supplement }) {
  const id = key(pkg);
  const dir = dirname(pkg.manifest_path);
  const archive = readFileSync(join(home, 'registry/cache', basename(dirname(dir)), id + '.crate'));
  check(sha(archive) === pkg.checksum, 'Archive does not match Cargo.lock: ' + id);
  const unpacked = gunzipSync(archive);
  function file(name) {
    const bytes = readFileSync(join(dir, name));
    check(unpacked.includes(bytes), 'Cache content does not match archive: ' + id + '/' + name);
    return bytes.toString('utf8');
  }
  const files = readdirSync(dir).sort()
    .filter(name => /^(licen[cs]e|copyright|copying|notice|unlicense|third[-_]party)([._-]|$)/i.test(name)).map(file);
  if (supplemental[id]) {
    const commit = JSON.parse(file('.cargo_vcs_info.json')).git.sha1;
    check(commit === supplemental[id], 'Review upstream license revision for ' + id);
    if (pkg.name === 'alloc-stdlib') {
      files.push(pkg.version === '0.2.4' ? read(bridge + '/licenses/' + id + '/UPSTREAM-LICENSE')
        : supplement('alloc-stdlib-0.3.0-LICENSE.txt'));
    } else files.push(supplement('webview2-rs-MIT.txt'));
  }
  if (id === 'selectors-0.38.0') {
    const header = file('lib.rs').match(/^\/\*[\s\S]*?\*\//)?.[0];
    check(pkg.license === 'MPL-2.0' && header?.includes('mozilla.org/MPL/2.0/'), 'Review selectors MPL header');
    files.push(header, supplement('MPL-2.0.txt'));
  }
  if (id === 'webview2-com-sys-0.39.1') {
    check(sha(readFileSync(join(dir, 'x64/WebView2LoaderStatic.lib'))) ===
      '89c6b872783b8f6c3cedbff618adb42082d455c615453ae10cfc753f1e8f25d8', 'Review WebView2 SDK version');
  }
  // Additional notices in runtime source trees, outside package-level LICENSE files.
  if (pkg.name === 'regex-syntax') files.push(file('src/unicode_tables/LICENSE-UNICODE'));
  if (pkg.name === 'tracing-core') files.push(file('src/spin/LICENSE'));
  if (id === 'hayro-jpeg2000-0.3.5') files.push(file('assets/README.md'), file('assets/LICENSE.txt'));
  const headers = {
    'color_quant-1.1.0': 'src/lib.rs',
    'image-0.25.10': 'src/codecs/jpeg/transform.rs',
    'jpeg-encoder-0.7.1': 'src/fdct.rs',
  };
  if (headers[id]) files.push(file(headers[id]).match(/^\/\*([\s\S]*?)\*\//)?.[1]);
  if (['schemars-0.9.0', 'schemars-1.2.3', 'schemars_derive-0.8.22'].includes(id)) {
    const path = pkg.name === 'schemars' ? 'src/_private/regex_syntax.rs' : 'src/regex_syntax.rs';
    files.push(file(path).match(/^\/\/ Copied from regex_syntax.*(?:\n\/\/.*)+/m)?.[0]);
  }
  if (id === 'libm-0.2.16') {
    check(file('LICENSE.txt') === read(helper + '/vendor/libm/LICENSE.txt'), 'Review vendored libm');
    for (const name of ['acos', 'pow', 'k_tanf', 'cbrt', 'exp2']) {
      const src = read(helper + '/vendor/libm/src/math/' + name + '.rs');
      files.push(name === 'exp2' ? src.match(/^\/\/ Copyright.*(?:\n\/\/.*)+/m)?.[0]
        : src.match(/\/\*(?:(?!\*\/)[\s\S])*?Copyright[\s\S]*?\*\//)?.[0]);
    }
  }
  return files;
}

function standardLibrary({ check, entry }, toolchain) {
  const dir = join(toolchain, 'share/doc/rust');
  // Preserve the distribution's copyright statements and license bodies, excluding author directories.
  const html = readFileSync(join(dir, 'COPYRIGHT-library.html'), 'utf8');
  const plain = html.slice(html.indexOf('<h1>'))
    .replace(/<p><b>Authors:<\/b>[\s\S]*?<\/p>/g, '')
    .replace(/<details>\s*<summary><code>AUTHORS<\/code><\/summary>[\s\S]*?<\/details>/g, '')
    .replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/^[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  check(plain.includes('Copyright notices for The Rust Standard Library') && plain.includes('library/backtrace')
    && plain.includes('Out-of-tree dependencies'), 'Review updated Rust copyright document');
  entry('Rust 1.95.0 standard library | toolchain-wide notices including other targets', [
    plain, ...['MIT', 'Apache-2.0', 'BSD-2-Clause', 'Unicode-3.0'].map(name => readFileSync(join(dir, 'licenses', name + '.txt'), 'utf8')),
  ]);
}

export function rustNotices(context) {
  const { home, read, json, check, sha, entry, index, root } = context;
  const toolchain = join(home, '../rustup/toolchains/1.95.0-' + windows);
  const packages = collect(context, toolchain);
  const records = new Map(json(bridge + '/dependency-sources.json').map(record => [key(record), record]));
  check(packages.has('webview2-com-sys-0.39.1'), 'Review WebView2 loader notice');
  index.push('\nRust dependencies | host = Windows x64 Tauri, helper = Windows x64 native helper, wasm = LightCraft bridge',
    'The resolved sets include build dependencies and optional paths selected by Cargo metadata.',
    'Inclusion does not establish that a component or every upstream asset is linked or shipped.',
    'This software is based in part on the work of the Independent JPEG Group.',
    'For MPL-2.0 components, obtain the corresponding unmodified source from the download URL shown with each entry.',
    'The source is governed by the Mozilla Public License 2.0, https://www.mozilla.org/MPL/2.0/.', '');
  entry('LightCraft integration and modifications', [read(bridge + '/NOTICE')]);
  for (const id of [...packages.keys()].sort()) {
    const pkg = packages.get(id);
    const files = [];
    if (pkg.scopes.includes('wasm')) {
      const record = records.get(id);
      check(record?.spdx === pkg.license && (pkg.source ? pkg.source === record.source :
        record.source === 'path+vendor/lightcraft-pipeline'), 'WASM source mismatch: ' + id);
      if (pkg.source === registry) check(pkg.checksum === record.registry_archive_sha256, 'WASM checksum mismatch: ' + id);
      for (const f of record.license_files) {
        check(f.path.startsWith('licenses/' + id + '/') && !f.path.includes('..'), 'Unexpected WASM license path');
        const data = readFileSync(join(root, bridge, f.path));
        check(sha(data) === f.sha256, 'WASM license changed: ' + f.path);
        files.push(data.toString('utf8'));
      }
      records.delete(id);
    }
    if (pkg.source === registry) files.push(...registryFiles(pkg, context));
    else check(pkg.scopes.includes('wasm'), 'Review non-registry dependency: ' + id);
    entry(pkg.name + '@' + pkg.version + ' | ' + pkg.scopes.join(', ') + ' | ' + pkg.license, files);
    if (supplemental[id]) index.push('  ' + pkg.repository + '/blob/' + supplemental[id] + '/LICENSE');
    if (pkg.license === 'MPL-2.0') {
      index.push('  https://crates.io/api/v1/crates/' + pkg.name + '/' + pkg.version + '/download');
      index.push('  Source SHA-256 ' + pkg.checksum);
    }
  }
  check(records.size === 0, 'Unused WASM source records: ' + [...records.keys()].join(', '));
  standardLibrary(context, toolchain);
}
