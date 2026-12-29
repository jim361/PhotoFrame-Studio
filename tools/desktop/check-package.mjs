// Run against the files that will be compressed into the NSIS payload.
import assert from 'node:assert/strict';
import { readFileSync as read, readdirSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';

const [root, release, ...dirs] = process.argv.slice(2);
assert.ok(root && release, 'usage: node check-package.mjs ROOT RELEASE [LOCAL_DIRS...]');
const dist = join(root, 'apps/editor/dist');
const notices = read(join(root, 'licenses/RUNTIME-NOTICES.txt'));
assert.ok(notices.length > 10000 && read(join(release, 'native/NOTICE.txt')).includes(notices),
  'Windows bundle must contain the current notices');
assert.ok(read(join(dist, 'licenses/RUNTIME-NOTICES.txt')).equals(notices), 'Stale frontend notices');
const local = [root, ...dirs, process.env.USERPROFILE].filter(Boolean).flatMap(dir => {
  const path = resolve(dir);
  return [path, path.replaceAll('\\', '/'), path.replaceAll('\\', '\\\\'), encodeURI(path.replaceAll('\\', '/'))];
});
const userFolders = Array.from({length: 26}, (_, i) => String.fromCharCode(65 + i) + ':')
  .flatMap(drive => ['/', '\\', '\\\\'].map(sep => [drive, 'Users', ''].join(sep)));
const needles = [...new Set([...local, ...userFolders])];
const encoded = needles.flatMap(value => [Buffer.from(value), Buffer.from(value, 'utf16le')]);
const entries = readdirSync(dist, { recursive: true, withFileTypes: true }).filter(e => e.isFile());
const files = [
  join(release, 'photoframe-studio-desktop.exe'),
  ...['native_helper.exe', 'native-manifest.json', 'NOTICE.txt'].map(f => join(release, 'native', f)),
  ...entries.map(e => join(e.parentPath, e.name)),
];
for (const file of files) {
  const bytes = read(file);
  assert.ok(!encoded.some(pattern => bytes.includes(pattern)), 'Local build path in ' + basename(file));
  assert.ok(!/[\\/](logos|brands)[\\/]/i.test(file.slice(dist.length)) || !file.startsWith(dist),
    'Unexpected bundled artwork directory');
}
console.log('Package checks passed for ' + files.length + ' files.');
