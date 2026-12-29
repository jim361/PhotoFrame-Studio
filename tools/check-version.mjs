import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const json = file => JSON.parse(read(file));
const host = 'apps/editor/src-tauri/';
const version = json(host + 'tauri.conf.json').version;
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Expected a desktop version like 0.1.68');
const lock = json('package-lock.json');
const crateName = 'photoframe-studio-desktop';
const cargo = read(host + 'Cargo.toml').split(/^\[package\]\s*$/m)[1]?.split(/^\[/m)[0];
const packages = read(host + 'Cargo.lock').split(/^\[\[package\]\]\s*$/m);
const nameOf = text => text?.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
const versionOf = text => text?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
const hostEntries = packages.filter(entry => nameOf(entry) === crateName);
assert.equal(nameOf(cargo), crateName, 'Unexpected desktop crate name');
assert.equal(hostEntries.length, 1, 'Expected one desktop crate in Cargo.lock');
const fields = {
  'Cargo.toml [package]': versionOf(cargo),
  'Cargo.lock desktop': versionOf(hostEntries[0]),
  'package.json': json('package.json').version,
  'apps/editor/package.json': json('apps/editor/package.json').version,
  'package-lock.json': lock.version,
  'package-lock.json root': lock.packages['']?.version,
  'package-lock.json editor': lock.packages['apps/editor']?.version,
};
for (const [file, actual] of Object.entries(fields)) {
  assert.equal(actual, version, `${file} has ${actual}, expected ${version} from tauri.conf.json`);
}
const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined;
const args = process.argv.slice(2);
assert.ok(args.length <= 1, 'Usage: npm run check:version -- release-X.Y.Z');
if (tag?.startsWith('release-')) assert.equal(tag, 'release-' + version, 'Release tag does not match desktop version');
if (args.length) assert.equal(args[0], 'release-' + version, 'Requested tag does not match desktop version');
console.log(`PhotoFrame Studio ${version} · Tauri, Cargo and npm versions match.`);
