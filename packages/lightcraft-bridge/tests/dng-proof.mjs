import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import init, { DngLabPhoto, LightCraftPhoto } from '../../../work/engine-research/dng-pkg/lightcraft_bridge.js';
import { readRgb16 } from './stage3-fixtures.mjs';
const dir=new URL('../../../work/engine-research/dng-fixtures/',import.meta.url);
const wasm=await init({module_or_path:await readFile(new URL('../../../work/engine-research/dng-pkg/lightcraft_bridge_bg.wasm',import.meta.url))});
const manifest=JSON.parse(await readFile(new URL('manifest.json',dir)));
const hash=b=>createHash('sha256').update(b).digest('hex');
const neutral={format:'photoframe-lightcraft',version:2,revision:manifest.revision,process:2,controls:{}};
const text=JSON.stringify(neutral),shot='{"mode":"as-shot"}',custom='{"mode":"custom","temperature":6500,"tint":0}';
let maximumError=0,unique=0,sourceHashes=[],normalBase,phaseBase;const precisionComparisons=[];
// Stage trace proves equal decode/normalization and small AHD cbrt/threshold differences.
// For this corpus require <1/4096 full scale, mean <0.1 code, and p99 <=1; no bit-exact claim.
function compare(a,b,budget=16,label=''){assert.equal(a.length,b.length);const errors=[];for(let i=0;i<a.length;i++){const d=Math.abs(a[i]-b[i]);maximumError=Math.max(maximumError,d);errors.push(d);assert.ok(d<=budget,`native/WASM U16 code error ${d} at ${i}`);}errors.sort((a,b)=>a-b);const mean=errors.reduce((a,b)=>a+b,0)/errors.length,p99=errors[Math.floor(errors.length*.99)];assert.ok(mean<.1);assert.ok(p99<=1);precisionComparisons.push({label,samples:a.length,max:errors.at(-1),mean,p99});}
for(const c of manifest.valid){
  const bytes=await readFile(new URL(c.file,dir)),before=hash(bytes);assert.equal(before,c.sha256);
  const p=new DngLabPhoto(bytes);
  try{
    assert.throws(()=>new LightCraftPhoto(bytes));
    const f=JSON.parse(p.facts_json()),o=c.orientation,[w,h]=o>=5?[44,60]:[60,44];
    assert.equal(p.width,w);assert.equal(p.height,h);
    assert.deepEqual(f.sensor,{width:68,height:52});assert.deepEqual(f.activeArea,c.activeArea??{x:2,y:2,width:64,height:48});
    assert.equal(f.blackLevel,f.declaredBlackLevel);assert.equal(f.appliedBlackLevel,Math.fround(f.declaredBlackLevel));
    if(c.kind==='fractionalBlack')assert.notEqual(f.appliedBlackLevel,f.declaredBlackLevel);
    assert.deepEqual(f.defaultCrop,{x:2,y:2,width:60,height:44,relativeTo:'activeArea'});
    assert.deepEqual(f.developedBase,{width:60,height:44});assert.deepEqual(f.orientedBase,{width:w,height:h});assert.equal(f.nativeLong,60);
    assert.equal(f.demosaic,'AHD');assert.equal(f.orientation,o);assert.ok(Number.isFinite(f.asShot.temperature)&&Number.isFinite(f.asShot.tint));
    assert.ok(f.asShot.roundtripXyError.x<=1e-4&&f.asShot.roundtripXyError.y<=1e-4&&f.asShot.maxMatrixDelta<=2e-4);
    const frame=p.render_settings(text,shot,4096,4096);let rgba;
    try{assert.equal(frame.width,w);assert.equal(frame.height,h);rgba=frame.take_rgba();assert.equal(frame.take_rgba().length,0);}finally{frame.free();}
    assert.ok(p.cache_bytes()>0);
    const png=p.export_png16(text,shot,2048,2048),deep=readRgb16(png);assert.equal(p.cache_bytes(),0);
    assert.equal(deep.width,w);assert.equal(deep.height,h);assert.ok(deep.icc.length>128);assert.equal(Buffer.from(deep.icc).toString('ascii',36,40),'acsp');
    unique=Math.max(unique,new Set(deep.samples).size);assert.ok(deep.samples.some(x=>x%257));
    const q=new LightCraftPhoto(png);try{assert.equal(q.bit_depth,16);assert.equal(q.color_space,'Srgb');assert.equal(q.color_origin,'IccMatrixTrc');}finally{q.free();}
    if(c.file==='le-o1.dng')normalBase=deep.samples;
    if(c.kind==='phase'){
      phaseBase??=deep.samples;
      compare(deep.samples,phaseBase,1,c.file+'-active-phase');
      compare(deep.samples,readRgb16(await readFile(new URL(`native-${c.file}.png`,dir))).samples,1,c.file+'-native-channel-oracle');
    }
    if(/^(le|be)-o/.test(c.file)){
      assert.ok(normalBase);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const [sx,sy]=o===1?[x,y]:o===2?[59-x,y]:o===3?[59-x,43-y]:o===4?[x,43-y]:o===5?[y,x]:o===6?[y,43-x]:o===7?[59-y,43-x]:[59-y,x];
        for(let ch=0;ch<3;ch++)assert.ok(Math.abs(deep.samples[(y*w+x)*3+ch]-normalBase[(sy*60+sx)*3+ch])<=1,'EXIF applied once');
      }
      const native=readRgb16(await readFile(new URL(`native-${c.file}.png`,dir)));compare(deep.samples,native.samples,16,c.file);assert.deepEqual(deep.icc,native.icc);
    }
    assert.equal(hash(bytes),before);sourceHashes.push({file:c.file,sha256:before});
  }finally{p.free();}
}
assert.ok(unique>256);
const wbBoundary=[];
for(const c of JSON.parse(await readFile(new URL('wb-boundary-manifest.json',dir)))){
 const bytes=await readFile(new URL(c.file,dir)),sha=hash(bytes);
 if(!c.accepted){assert.throws(()=>new DngLabPhoto(bytes));wbBoundary.push({file:c.file,accepted:false});continue;}
 const p=new DngLabPhoto(bytes);
 try{
  const f=JSON.parse(p.facts_json()),base=p.export_png16(text,shot,60,60),baseline=readRgb16(base).samples;
  compare(baseline,readRgb16(await readFile(new URL(c.nativeFile,dir))).samples,16,c.file+'-native-WASM');
  const nearby=[];
  for(const native of c.nearby){
    assert.equal(native.rebalanceUsed,true);
    const wb=JSON.stringify({mode:'custom',temperature:f.asShot.temperature+native.deltaTemperature,tint:f.asShot.tint+native.deltaTint});
    const output=readRgb16(p.export_png16(text,wb,60,60)).samples,errors=Array.from(output,(v,i)=>Math.abs(v-baseline[i])).sort((a,b)=>a-b);
    nearby.push({deltaTemperature:native.deltaTemperature,deltaTint:native.deltaTint,nativeRebalanceUsed:true,maxU16:errors.at(-1),
      meanU16:errors.reduce((a,b)=>a+b,0)/errors.length,p99U16:errors[Math.floor(errors.length*.99)]});
  }
  assert.equal(hash(bytes),sha);wbBoundary.push({file:c.file,accepted:true,sha256:sha,asShot:f.asShot,nearby,interpretation:'observed change from editing WB, not native/WASM error or a universal continuity guarantee'});
 }finally{p.free();}
}
const bytes=await readFile(new URL('le-o6.dng',dir)),p=new DngLabPhoto(bytes),before=hash(bytes);
let invalidWb=0,invalidSettings=0;
try{
  const base=p.export_png16(text,shot,2048,2048);
  for(const [label,s,wb] of [['custom',text,custom],['exposure',JSON.stringify({...neutral,controls:{'light.exposure':1}}),shot],
    ['edited',JSON.stringify({...neutral,composition:{rotation:90,flipX:true,flipY:false,crop:{x0:.1,y0:.1,x1:.9,y1:.9}}}),custom]]){
    const png=p.export_png16(s,wb,2048,2048);assert.notDeepEqual(png,base);compare(readRgb16(png).samples,readRgb16(await readFile(new URL(`native-${label}.png`,dir))).samples,16,label);
  }
  const f=JSON.parse(p.facts_json());compare(readRgb16(base).samples,readRgb16(p.export_png16(text,JSON.stringify({mode:'custom',temperature:f.asShot.temperature,tint:f.asShot.tint}),2048,2048)).samples,1,'as-shot/custom-roundtrip');
  for(const wb of ['{}','null','[]','{"mode":"custom","temperature":6500}','{"mode":"custom","tint":20}',
    '{"mode":"as-shot","tint":null}','{"mode":"as-shot","temperature":6500}','{"mode":"custom","temperature":6500,"tint":0,"extra":1}',
    '{"mode":"as-shot","mode":"as-shot"}','{"mode":"custom","temperature":6500,"temperature":6500,"tint":0}',
    '{"mode":"custom","temperature":6500,"tint":151}','{"mode":"custom","temperature":null,"tint":0}']){
    assert.throws(()=>p.render_settings(text,wb,44,60));assert.throws(()=>p.export_png16(text,wb,44,60));assert.equal(p.cache_bytes(),0);invalidWb++;
    assert.deepEqual(p.export_png16(text,shot,2048,2048),base);
  }
  for(const s of ['{}',JSON.stringify({...neutral,version:1}),...['wb.temp','wb.tint'].map(k=>JSON.stringify({...neutral,controls:{[k]:20}}))]){
    assert.throws(()=>p.render_settings(s,shot,44,60));invalidSettings++;
  }
  for(const [w,h] of [[0,1],[1,0],[4097,1]])assert.throws(()=>p.render_settings(text,shot,w,h));
  assert.throws(()=>p.export_png16(text,shot,2049,2048));assert.equal(p.cache_bytes(),0);
  for(const c of manifest.invalid){const b=await readFile(new URL(c.file,dir));assert.throws(()=>new DngLabPhoto(b),c.file);}
  // The two public samples remain outside admission; constructor failure must preserve the live photo.
  for(const name of ['sample-2649.dng','sample-7278.dng']){
    const b=await readFile(new URL(`../../../work/engine-research/public-raw/${name}`,import.meta.url));const sha=hash(b);
    assert.throws(()=>new DngLabPhoto(b));assert.equal(hash(b),sha);
  }
  assert.deepEqual(p.export_png16(text,shot,2048,2048),base);assert.equal(hash(bytes),before);p.clear_cache();assert.equal(p.cache_bytes(),0);
}finally{p.free();}
assert.throws(()=>p.facts_json());
for(let i=0;i<12;i++){const q=new DngLabPhoto(bytes);q.clear_cache();q.free();}
const result={status:'PASS',runtime:'actual wasm32 Node WebAssembly',valid:manifest.valid.length,invalid:manifest.invalid.length,publicSamplesRejected:2,
  invalidWb,invalidSettings,maxNativeWasmU16Error:maximumError,precisionComparisons,wbBoundary,nativeWasmBudget:{max:16,meanLessThan:.1,p99:1,scope:'this synthetic corpus only; AHD differs across platforms'},maxUniqueU16:unique,orientation1to8:true,inputSha256Preserved:sourceHashes,heapBytes:wasm.memory.buffer.byteLength};
await writeFile(new URL('../../../work/engine-research/dng-wasm-result.json',import.meta.url),JSON.stringify(result,null,2)+'\n');
console.log('DNG actual WASM PASS',JSON.stringify({...result,inputSha256Preserved:sourceHashes.length,precisionComparisons:precisionComparisons.length,wbBoundary:wbBoundary.length}));
