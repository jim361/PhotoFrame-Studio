// node packages/lightcraft-bridge/tests/scratches-native.mjs <native-manifest.json>
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { callHelper, loadHelper, sha } from './helper-wire.mjs';
import { readRgb16 } from './stage3-fixtures.mjs';
import { scratchFixture } from './scratch-fixture.mjs';
import init, { detect_scratches, detect_dust, visualize_spots, LightCraftPhoto } from '../pkg/lightcraft_bridge.js';

const wasm=readFileSync(new URL('../pkg/lightcraft_bridge_bg.wasm',import.meta.url));
await init({module_or_path:wasm});
const helper=loadHelper(process.argv[2],sha(wasm));
const {w,h,png}=scratchFixture();
const settings={format:'photoframe-lightcraft',version:1,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{}};
function render(recipe,operation){
  const result=callHelper(helper,png,JSON.stringify(recipe),operation);
  assert.equal(result.exit,0,JSON.stringify(result.header.error));
  return result.payload;
}
const fit={kind:'preview',maxWidth:w,maxHeight:h};
const base=render(settings,fit);
const mask=visualize_spots(w,h,base,50);
assert.equal(mask[4*(527*w+338)],255);
const dust=[false,true].flatMap(bright=>JSON.parse(detect_scratches(w,h,base,50,bright)));
assert.equal(dust.length,3);
dust.push(...JSON.parse(detect_dust(w,h,base,50,false,true)));
assert.equal(dust.length,4);
const recipe={...settings,version:8,dust};
const samples=[221*w+420,656*w+1200,761*w+320,527*w+338];
for(const kind of ['preview','detail']){
  const fixed=render(recipe,{...fit,kind});
  for(const i of samples){
    assert.ok(Math.abs(fixed[4*i+1]-140)<16);
    assert.ok(Math.abs(fixed[4*i+1]-base[4*i+1])>35);
  }
  assert.ok(fixed.subarray(0,w*4).equals(base.subarray(0,w*4)));
  if(kind==='preview'){
    const photo=new LightCraftPhoto(png);
    try {
      const wasmResult=photo.render_settings(JSON.stringify(recipe),w,h).take_rgba();
      for(const i of samples)assert.ok(Math.abs(fixed[4*i+1]-wasmResult[4*i+1])<=1);
    } finally {photo.free();}
  }
}
for(const format of ['rgb16','jpeg','png16','tiff16']){
  const op={kind:'encode',format,maxEdge:w};
  const raw=render(settings,op),fixed=render(recipe,op);
  assert.ok(fixed.length>0&&!fixed.equals(raw),format);
  if(format!=='rgb16'){
    const reopened=new LightCraftPhoto(fixed);
    try {
      const view=reopened.render_settings(JSON.stringify(settings),w,h);
      assert.deepEqual([view.width,view.height],[w,h]);
      const pixels=view.take_rgba();
      for(const i of samples)assert.ok(Math.abs(pixels[4*i+1]-140)<16,format+' reopened');
      assert.ok(Math.abs(pixels[4*(w*20+15)+1]-base[4*(w*20+15)+1])<6,format+' background');
    } finally {reopened.free();}
  }
  if(format==='png16'){
    const a=readRgb16(raw),b=readRgb16(fixed);
    assert.deepEqual(b.icc,a.icc);
    for(const i of samples)assert.ok(Math.abs(b.samples[3*i+1]-a.samples[3*i+1])>6000);
    assert.deepEqual(b.samples.slice(0,3*w),a.samples.slice(0,3*w));
  }
}
assert.deepEqual(render(settings,fit),base);
console.log('Native scratches OK. Preview, detail, RGB16, JPEG, PNG16, TIFF16, reopened files and reset.');
