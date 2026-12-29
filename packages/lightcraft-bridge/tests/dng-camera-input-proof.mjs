import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import init, { DngLabPhoto } from '../../../work/engine-research/dng-pkg/lightcraft_bridge.js';
import { readRgb16 } from './stage3-fixtures.mjs';
await init({module_or_path:await readFile(new URL('../../../work/engine-research/dng-pkg/lightcraft_bridge_bg.wasm',import.meta.url))});
const root=new URL('../../../work/engine-research/dng-fixtures/camera-input/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',root)));
const settings=JSON.stringify({format:'photoframe-lightcraft',version:2,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{}});
const shot='{"mode":"as-shot"}',invalid='{"mode":"custom","temperature":2000,"tint":40}';
const sha=b=>createHash('sha256').update(b).digest('hex');
let accepted=0,rejected=0;const custom=[];
function invalidWhiteAndRecover(p,label){
 const before=p.export_png16(settings,shot,2048,2048);
 assert.throws(()=>p.export_png16(settings,invalid,2048,2048),/physical positive XYZ/);
 assert.throws(()=>p.render_settings(settings,invalid,2048,2048),/physical positive XYZ/);
 assert.equal(p.cache_bytes(),0);assert.deepEqual(p.export_png16(settings,shot,2048,2048),before);
 custom.push({label,temperature:2000,tint:40,rejected:true,asShotRecovered:true});return before;
}
for(const c of manifest.valid){
 const b=await readFile(new URL(c.file,root)),before=sha(b),p=new DngLabPhoto(b);
 try{
  const f=JSON.parse(p.facts_json());assert.equal(f.bits,12);assert.equal(f.compression,7);assert.equal(f.linearized,true);assert.equal(f.tiles.length,2);assert.equal(f.colorModel.dualIlluminant,true);
  assert.deepEqual(f.tiles,c.facts.tiles);assert.equal(f.sensor.width,32);assert.equal(f.sensor.height,16);
  const png=invalidWhiteAndRecover(p,c.file),rgb=readRgb16(png);assert.deepEqual([rgb.width,rgb.height],[32,16]);assert.ok(rgb.icc.length>128);
  assert.equal(sha(b),before);accepted++;
 }finally{p.free();}
}
for(const c of manifest.invalid){const b=await readFile(new URL(c.file,root)),before=sha(b);assert.throws(()=>new DngLabPhoto(b),c.file);assert.equal(sha(b),before);rejected++;}
const result={status:'PASS',runtime:'actual wasm32 Node',accepted,rejected,customWhite:custom};
if(process.env.BRIDGE_DNG_CAMERA_INPUT){
 const b=await readFile(process.env.BRIDGE_DNG_CAMERA_INPUT),before=sha(b),p=new DngLabPhoto(b);
 try{
  const png=invalidWhiteAndRecover(p,'env-real-camera');
  const out=process.env.BRIDGE_DNG_CAMERA_OUTPUT;assert.ok(out);await mkdir(out,{recursive:true});
  await writeFile(new URL('wasm-neutral.png',pathToFileURL(out+'/')),png);await writeFile(new URL('wasm-facts.json',pathToFileURL(out+'/')),p.facts_json());
  const changed=Buffer.from(b),le=changed.toString('ascii',0,2)==='II';
  const u16=p=>le?changed.readUInt16LE(p):changed.readUInt16BE(p),u32=p=>le?changed.readUInt32LE(p):changed.readUInt32BE(p);
  const off=u32(4);let lastOffset,lastLengthEntry;
  for(let i=0;i<u16(off);i++){const p=off+2+i*12,tag=u16(p);if(tag===324||tag===325){assert.equal(u16(p+2),4);const last=u32(p+8)+(u32(p+4)-1)*4;if(tag===324)lastOffset=u32(last);else lastLengthEntry=last;}}
  const n=u32(lastLengthEntry),end=lastOffset+n-1;changed[end-2]=255;changed[end-1]=217;
  if(le)changed.writeUInt32LE(n-1,lastLengthEntry);else changed.writeUInt32BE(n-1,lastLengthEntry);
  assert.throws(()=>new DngLabPhoto(changed),/entropy/);
  result.camera={oneByteEntropyTruncationRejected:true,sha256:before,accepted:true,originalPreserved:before===sha(b),facts:JSON.parse(p.facts_json()),customWhiteRejected:true,asShotRecovered:true};
 }finally{p.free();}
 if(process.env.BRIDGE_DNG_CAMERA_REJECT_DIR){for(const name of ['public-raw/sample-7278.dng','public-raw/sample-2649.dng','camera-dng/sample-1327.dng']){const b=await readFile(new URL(name,pathToFileURL(process.env.BRIDGE_DNG_CAMERA_REJECT_DIR+'/')));assert.throws(()=>new DngLabPhoto(b),name);}}
}
await writeFile(new URL('../../../work/engine-research/dng-camera-probe/implementation-wasm-input-result.json',import.meta.url),JSON.stringify(result,null,2)+'\n');
console.log('DNG camera-input WASM PASS',JSON.stringify({accepted,rejected,realCamera:!!result.camera,customWhiteCounterexamples:custom.length}));
