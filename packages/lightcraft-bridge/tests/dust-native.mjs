// node packages/lightcraft-bridge/tests/dust-native.mjs <native-manifest.json>
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { callHelper, loadHelper, sha } from './helper-wire.mjs';
import { rgbPng, readRgb16 } from './stage3-fixtures.mjs';
import init, { detect_dust } from '../pkg/lightcraft_bridge.js';

const wasm = readFileSync(new URL('../pkg/lightcraft_bridge_bg.wasm',import.meta.url));
await init({module_or_path:wasm});
const helper=loadHelper(process.argv[2],sha(wasm));
const w=720,h=480;
const image=rgbPng(w,h,8,(x,y)=>{
  const v=Math.round(128-60*Math.exp(-((x-210)**2+(y-140)**2)/32)+60*Math.exp(-((x-550)**2+(y-300)**2)/32));
  return [v,v,v];
});
const settings={format:'photoframe-lightcraft',version:1,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{}};
function render(recipe,operation){
  const result=callHelper(helper,image,JSON.stringify(recipe),operation);
  assert.equal(result.exit,0,JSON.stringify(result.header.error));
  return result.payload;
}
const fit={kind:'preview',maxWidth:w,maxHeight:h};
const base=render(settings,fit);
const dust=[false,true].flatMap(bright=>JSON.parse(detect_dust(w,h,base,50,bright,false)));
assert.equal(dust.length,2);
const recipe={...settings,version:7,dust};
const dark=140*w+210,bright=300*w+550;
for(const kind of ['preview','detail']){
  const corrected=render(recipe,{...fit,kind});
  assert.ok(corrected[4*dark] > base[4*dark]+25);
  assert.ok(corrected[4*bright] < base[4*bright]-25);
  assert.ok(corrected.subarray(0,w*4).equals(base.subarray(0,w*4)));
}
for(const format of ['rgb16','jpeg','png16','tiff16']){
  const op={kind:'encode',format,maxEdge:w};
  const raw=render(settings,op), fixed=render(recipe,op);
  assert.ok(fixed.length>0&&!fixed.equals(raw),format);
  if(format==='png16'){
    const a=readRgb16(raw),b=readRgb16(fixed);
    assert.deepEqual(b.icc,a.icc);
    assert.ok(b.samples[3*dark]>a.samples[3*dark]+6000);
    assert.ok(b.samples[3*bright]<a.samples[3*bright]-6000);
    assert.deepEqual(b.samples.slice(0,3*w),a.samples.slice(0,3*w));
  }
}
assert.deepEqual(render(settings,fit),base);
console.log('Dust verified on light and dark marks: preview, detail, RGB16, JPEG, PNG16, TIFF16 and reset.');
