// PHOTOFRAME_LEGACY_ROOT can point to any saved 0.1.81 checkout.
import { pathToFileURL } from 'node:url';
import { resolve, sep } from 'node:path';
import { env } from 'node:process';
const legacy = env.PHOTOFRAME_LEGACY_ROOT
  ? pathToFileURL(resolve(env.PHOTOFRAME_LEGACY_ROOT) + sep)
  : new URL('../../work/upgrade-082/before-source/', import.meta.url);
import { readFileSync, writeFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
const source = readFileSync(env.PHOTOFRAME_GOLD_FIXTURE || new URL('../../work/qa/original-12mp.png',import.meta.url));
const recipe = JSON.stringify({format:'photoframe-lightcraft',version:2,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{}});
const gold = JSON.stringify({id:'kodak-gold-200-e7022-v1',strength:37});
async function inspect(folder) {
  const base = new URL('packages/lightcraft-bridge/pkg/',folder);
  const {default:init,LightCraftPhoto}=await import(new URL('lightcraft_bridge.js',base));
  await init({module_or_path:readFileSync(new URL('lightcraft_bridge_bg.wasm',base))});
  const photo = new LightCraftPhoto(source);
  const result = {};
  for (const [name,look] of [['base',''],['gold',gold]]){
    const frame = photo.render_settings(recipe,64,64);
    if(look) frame.apply_look(look);
    result[name+'8']=frame.take_rgba();
    const image = photo.export_rgb16(recipe,64,look);
    result[name+'16']=image.take_samples();
  }
  photo.free();
  return result;
}
const a=await inspect(legacy), b=await inspect(new URL('../', import.meta.url));
if (process.argv.includes('--save-reference')) {
  if (crc32(a.gold8) !== 947056974 || crc32(source) !== 955455556) throw Error('Studio 0.1.81 reference mismatch');
  writeFileSync(new URL('../packages/lightcraft-bridge/tests/support/gold-018.rgba',import.meta.url),a.gold8,{flag:'wx'});
}
for(const name in a) {
  const x=a[name],y=b[name],delta=Array.from(x,(v,i)=>Math.abs(v-y[i]));
  if (x.length !== y.length || Math.max(...delta) > (name.endsWith('8') ? 1 : 0)) throw Error('Gold sample mismatch: '+name);
  const n=delta.filter(Boolean).length;
  console.log(name,'before',crc32(Buffer.from(x.buffer,x.byteOffset,x.byteLength)), 'after',crc32(Buffer.from(y.buffer,y.byteOffset,y.byteLength)),n,'/',x.length,'max',Math.max(...delta),'mean',delta.reduce((t,v)=>t+v,0)/delta.length, 'start',Array.from(x.slice(0,6)),Array.from(y.slice(0,6)));
}
