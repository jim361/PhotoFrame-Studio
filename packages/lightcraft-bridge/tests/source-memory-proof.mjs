// Compare a preserved bridge package with the current build; never regenerate its baseline.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';

assert(process.argv[2], 'Pass the preserved baseline pkg directory');
const oldRoot = resolve(process.argv[2]);
const old = await import(pathToFileURL(resolve(oldRoot, 'lightcraft_bridge.js')));
await old.default({ module_or_path: await readFile(resolve(oldRoot, 'lightcraft_bridge_bg.wasm')) });
await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const root = new URL('../../../work/engine-research/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('tiff-fixtures/manifest.json', root)));
const files = [
  ...(await readdir(new URL('fixtures/', root))).filter(f => /\.(png|jpg)$/.test(f)).map(f => `fixtures/${f}`),
  ...[...manifest.valid, ...manifest.invalid].map(c => `tiff-fixtures/${c.file}`),
];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const revision = 'ae7ac42a109e3a18481c916d55516ed60535e49f';
const settings = [1, 2].map(version => JSON.stringify({format:'photoframe-lightcraft',version,revision,process:2,
  controls: version === 1 ? {} : {'light.exposure':0.5,'effects.clarity':15,'detail.nrColor':20}}));
let accepted = 0, rejected = 0, outputs = 0;
function open(BridgePhoto, bytes) {
  try {return {photo:new BridgePhoto(bytes)};} catch(error) {return {error:String(error)};}
}
function capture(photo, json) {
  const result = [];
  const frame = photo.render_settings(json,8192,8192);
  try { result.push([frame.width,frame.height,sha(frame.take_rgba())]); } finally {frame.free();}
  for (const format of ['png16','jpeg','tiff16']) {
    const file = photo.export_encoded(json,JSON.stringify({format}));
    try {result.push([file.width,file.height,sha(file.take_bytes())]);} finally {file.free();}
    assert.equal(photo.cache_bytes(),0);
  }
  return result;
}
for (const name of files) {
  const bytes = await readFile(new URL(name,root)), before = sha(bytes);
  const a = open(old.LightCraftPhoto,bytes), b = open(LightCraftPhoto,bytes);
  try {
    assert.equal(b.error,a.error, name);
    if (a.error) {rejected++; continue;}
    for (const key of ['width','height','source_width','source_height','exif_orientation','bit_depth','color_origin','color_space'])
      assert.equal(b.photo[key],a.photo[key],`${name} ${key}`);
    for (const json of settings) {
      assert.deepEqual(capture(b.photo,json),capture(a.photo,json),name);
      outputs += 4;
    }
    accepted++;
  } finally {
    a.photo?.free();b.photo?.free();
    assert.equal(sha(bytes),before,name);
    assert.equal(sha(await readFile(new URL(name,root))),before,name);
  }
}
console.log(JSON.stringify({status:'PASS',accepted,rejected,outputs,byteIdentical:true}));
