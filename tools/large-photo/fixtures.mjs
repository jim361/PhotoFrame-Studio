import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { rgbPng } from '../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';
const root = new URL('../../work/large-photo/', import.meta.url);
await mkdir(root, { recursive: true });
const rows = [];
for (const [name, width, height] of [['wide12',6000,2000],['photo24',6000,4000],['photo45',9000,5000]]) {
  const path = new URL(`${name}.png`, root);
  let bytes;
  try { bytes = await readFile(path); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    bytes = rgbPng(width,height,8,(x,y) => [16+(x%224),16+(y%224),16+((x+y)%224)]);
    await writeFile(path, bytes, { flag: 'wx' });
  }
  if (bytes.readUInt32BE(16)!==width || bytes.readUInt32BE(20)!==height) throw new Error('Unexpected fixture dimensions');
  rows.push({ name, width, height, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), synthetic: true });
}
await writeFile(new URL('fixtures.json',root),JSON.stringify(rows,null,2)+'\n');
console.log(JSON.stringify(rows,null,2));
