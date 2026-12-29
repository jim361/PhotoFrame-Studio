import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../vendor/lightcraft-pipeline/', import.meta.url));
const [checkout] = process.argv.slice(2);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (name) => readFileSync(join(root, name));
const { revision, upstream, vendored, adapted } = JSON.parse(read('provenance.json'));

function files(prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return files(name + '/');
    assert(entry.isFile(), name);
    return [name];
  });
}

assert.deepEqual(files().filter((name) => name !== 'provenance.json').sort(), Object.keys(vendored).sort());
for (const [name, sha256] of Object.entries(vendored)) {
  assert.equal(hash(read(name)), sha256, 'vendored SHA-256: ' + name);
}

// Validate every hunk against the current bytes, then reconstruct the pinned original.
function reversePatch(name, patch, oldName = name) {
  const [oldHeader, newHeader, ...lines] = read(patch).toString('utf8').split('\n');
  assert.equal(oldHeader, '--- a/' + oldName);
  assert.equal(newHeader, '+++ b/' + name);
  assert.equal(lines.pop(), '');
  const current = read(name).toString('utf8').split('\n');
  const original = [];
  let cursor = 0, hunks = 0;
  while (lines.length) {
    const header = lines.shift();
    const match = header.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/);
    assert(match, 'invalid hunk header: ' + patch);
    const oldCount = Number(match[2] ?? 1), newCount = Number(match[4] ?? 1);
    const oldAt = Number(match[1]) - (oldCount ? 1 : 0);
    const newAt = Number(match[3]) - (newCount ? 1 : 0);
    assert(newAt >= cursor && newAt <= current.length, 'overlapping or invalid hunk: ' + patch);
    assert.equal(oldAt - original.length, newAt - cursor, 'hunk offset mismatch: ' + patch);
    original.push(...current.slice(cursor, newAt));
    const body = [];
    while (lines.length && !lines[0].startsWith('@@ ')) body.push(lines.shift());
    assert(body.every((line) => /^[ +\-]/.test(line)), 'invalid patch body: ' + patch);
    const oldLines = body.filter((line) => !line.startsWith('+')).map((line) => line.slice(1));
    const newLines = body.filter((line) => !line.startsWith('-')).map((line) => line.slice(1));
    assert.equal(oldLines.length, oldCount, 'old hunk length: ' + patch);
    assert.equal(newLines.length, newCount, 'new hunk length: ' + patch);
    assert.deepEqual(current.slice(newAt, newAt + newCount), newLines, 'patch does not match vendored ' + name);
    original.push(...oldLines);
    cursor = newAt + newCount;
    hunks++;
  }
  assert(hunks > 0, 'missing patch hunks: ' + patch);
  original.push(...current.slice(cursor));
  return hash(original.join('\n'));
}

const originals = {
  'src/geometry.rs': reversePatch('src/geometry.rs', 'geometry.patch'),
  'src/masks.rs': reversePatch('src/masks.rs', 'masks.patch'),
};
assert.equal(revision, '3fce8cc399e982319f362c7d819221fd1b379562');
const sources = Object.keys(upstream).filter(n => n.startsWith('src/') && n.endsWith('.rs'));
assert.equal(sources.length, 67);
for (const [name, {path, sha256}] of Object.entries(upstream)) {
  assert.equal(originals[name] ?? vendored[name], sha256, 'upstream SHA-256: ' + name);
  if(checkout) assert.equal(hash(readFileSync(join(checkout,path))),sha256,'checkout SHA-256: '+path);
}
const legacy = '../legacy-test/owned_blur.rs';
const blur = adapted[legacy];
assert.equal(hash(read(legacy)),blur.local);
assert.equal(reversePatch(legacy,blur.patch,blur.path),blur.sha256);
if(checkout) assert.equal(hash(readFileSync(join(checkout,blur.path))),blur.sha256);
console.log('Verified LightCraft 0.24.0, 67 pipeline sources, 2 Studio patches and test reference.');
