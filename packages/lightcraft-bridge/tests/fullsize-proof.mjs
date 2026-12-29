import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { rgbPng, readRgb16 } from './stage3-fixtures.mjs';
const wasm = await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const schema = JSON.parse(await readFile(new URL('../control-schema.json', import.meta.url)));
const base = { format:'photoframe-lightcraft',version:2,revision:schema.revision,process:2,controls:{} };
const hash = b => createHash('sha256').update(b).digest('hex');
let pairs=0;
const bytes = rgbPng(6000,32,16,(x,y)=>[5000+x*9,10000+y*500,20000+x*4]), sourceHash=hash(bytes);
const p = new LightCraftPhoto(bytes);
try {
  for (const rotation of [0,90,180,270]) for (const cropped of [false,true]) {
    const s=JSON.stringify({...base,controls:{'light.exposure':.37,'effects.texture':20},
      composition:{rotation,flipX:true,flipY:false,crop:cropped?{x0:.125,y0:.125,x1:.875,y1:.875}:{x0:0,y0:0,x1:1,y1:1}},
      masks:[{id:1,enabled:true,invert:false,shape:{kind:'linear',start:{x:0,y:0},end:{x:1,y:1}},adjust:{exposure:.3,contrast:0,saturation:0,amount:100}}]});
    const f=p.render_settings(s,8192,8192); let rgba,w,h;
    try {w=f.width;h=f.height;rgba=f.take_rgba();}finally{f.free();}
    const png=p.export_png16_original(s),deep=readRgb16(png);
    assert.equal(p.cache_bytes(),0); assert.equal(deep.width,w);assert.equal(deep.height,h);
    assert.ok(Math.max(w,h)>4096);assert.ok(deep.icc);assert.equal(deep.icc.toString('ascii',36,40),'acsp');
    for(let i=0;i<deep.samples.length;i++) assert.ok(Math.abs(rgba[Math.floor(i/3)*4+i%3]-Math.round(deep.samples[i]/257))<=1);
    assert.deepEqual(p.export_png16_original(s),png);
    assert.throws(()=>p.export_png16_original('{}'));assert.equal(p.cache_bytes(),0);
    const old=p.export_png16(s,2048,2048);assert.ok(Buffer.from(old).readUInt32BE(16)<=2048);assert.ok(Buffer.from(old).readUInt32BE(20)<=2048);
    assert.throws(()=>p.render_settings(s,8193,1));assert.throws(()=>p.export_png16(s,2049,1));pairs++;
  }
  assert.equal(hash(bytes),sourceHash);
}finally{p.free();}
for(const side of [8192,8193]) {
  const photo=new LightCraftPhoto(rgbPng(side,1,8,()=>[50,100,150]));
  try {
    if(side===8192) assert.equal(readRgb16(photo.export_png16_original(JSON.stringify(base))).width,8192);
    else { assert.throws(()=>photo.export_png16_original(JSON.stringify(base)),/8192/);assert.equal(photo.cache_bytes(),0); }
  }finally{photo.free();}
}
console.log(JSON.stringify({status:'PASS',fullSizePairs:pairs,originalHash:sourceHash,originalUnchanged:true,
  longEdgeBoundary:[8192,8193],legacyDeepLimit:2048,wasmBytes:wasm.memory.buffer.byteLength}));
