// PHOTOFRAME_LEGACY_ROOT can point to any saved 0.1.81 checkout.
import { pathToFileURL } from 'node:url';
import { resolve, sep } from 'node:path';
import { env } from 'node:process';
const legacy = env.PHOTOFRAME_LEGACY_ROOT
  ? pathToFileURL(resolve(env.PHOTOFRAME_LEGACY_ROOT) + sep)
  : new URL('../../work/upgrade-082/before-source/', import.meta.url);
import { readFileSync } from 'node:fs';
import { rgbPng, readRgb16 } from '../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';
import assert from 'node:assert/strict';
const pixelSource = rgbPng(256, 128, 8, (x, y) => [x, y * 2, (5*x+y*3)%256]);
const samples = {
  neutral: {},
  light: {controls:{'light.exposure':0.3, 'light.contrast':12, 'color.vibrance':18}},
  denoise: {controls:{'detail.nrLuminance': 20, 'detail.nrColor':10,'detail.sharpenAmount':10}},
  crop: {version:2, composition:{rotation:0, flipX:false, flipY:false, crop:{x0:.15,y0:.1,x1:.95,y1:.8}}}
};
async function render(folder) {
  const base = new URL('packages/lightcraft-bridge/',folder);
  const {default:init, LightCraftPhoto} = await import(new URL('pkg/lightcraft_bridge.js',base));
  await init({module_or_path:readFileSync(new URL('pkg/lightcraft_bridge_bg.wasm',base))});
  const {revision,process} = JSON.parse(readFileSync(new URL('packages/lightcraft-bridge/control-schema.json',legacy)));
  const photo = new LightCraftPhoto(pixelSource.slice());
  try {
    return Object.values(samples).map(sample => readRgb16(photo.export_png16_original(JSON.stringify({
      format:'photoframe-lightcraft', revision, process, version:1, controls:{}, ...sample
    }))));
  } finally { photo.free(); }
}
const before = await render(legacy);
const after = await render(new URL('../', import.meta.url));
Object.keys(samples).forEach((name,i) => {
  const a = before[i], b = after[i];
  assert.deepEqual([a.width, a.height], [b.width,b.height]);
  let count=0, max=0, sum=0;
  for (const [j,s] of a.samples.entries()) {
    const d=Math.abs(s-b.samples[j]);
    if(d) count++;
    max=Math.max(max,d); sum+=d;
  }
  assert.equal(max <= (name === 'light' ? 1 : 0), true, name + ': RGB16 drift');
  console.log({name, samples:a.samples.length, changed:count, max, mean:sum/a.samples.length});
});
