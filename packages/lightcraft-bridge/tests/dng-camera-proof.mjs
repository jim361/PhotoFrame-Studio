// Real-camera observations stay separate from the synthetic corpus's numeric budget.
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {createHash} from 'node:crypto';
import init, {DngLabPhoto, LightCraftPhoto} from '../../../work/engine-research/dng-pkg/lightcraft_bridge.js';
import {readRgb16} from './stage3-fixtures.mjs';

const [sourcePath, expectedHash, nativePath, destination] = process.argv.slice(2);
assert.ok(sourcePath && expectedHash && nativePath && destination, 'source SHA256 native-png output-dir required');
const out = resolve(destination);
await mkdir(out, {recursive:true});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = await readFile(sourcePath), original = sha(source);
assert.equal(original, expectedHash);
const wasmBytes = await readFile(new URL('../../../work/engine-research/dng-pkg/lightcraft_bridge_bg.wasm',import.meta.url));
const wasm = await init({module_or_path:wasmBytes});
assert.throws(() => new LightCraftPhoto(source));
const request = controls => JSON.stringify({format:'photoframe-lightcraft',version:2,
  revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls});
const shot = '{"mode":"as-shot"}', neutral = request({}), checkpoints=[];
const mark = name => checkpoints.push({name,wasmBytes:wasm.memory.buffer.byteLength,rssBytes:process.memoryUsage().rss});
let photo;
try {
  mark('before'); const start=performance.now(); photo=new DngLabPhoto(source); mark('developed');
  const facts=JSON.parse(photo.facts_json()), decodeMs=performance.now()-start;
  assert.equal(facts.jpegCodeRangeVerified,true,'Rebuild the current camera-admission WASM first');
  assert.ok(facts.tiles.every(t=>t.jpeg.padding_bits>=0 && t.jpeg.padding_bits<=7 && t.jpeg.entropy_bytes>0));
  const frame=photo.render_settings(neutral,shot,1280,1280);
  try { const rgba=frame.take_rgba(); assert.equal(rgba.length,frame.width*frame.height*4);
    await writeFile(join(out,'preview.rgba'),rgba); }
  finally {frame.free();}
  mark('preview');
  const exportStart=performance.now();
  const png=photo.export_png16(neutral,shot,2048,2048), deep=readRgb16(png);
  const exportMs=performance.now()-exportStart; mark('deep');
  assert.equal(deep.width,photo.width); assert.equal(deep.height,photo.height);
  assert.equal(photo.cache_bytes(),0); assert.ok(deep.icc.length>128);
  await writeFile(join(out,'neutral-srgb16.png'),png);
  const little=Buffer.alloc(deep.samples.length*2);
  deep.samples.forEach((v,i)=>little.writeUInt16LE(v,i*2));
  await writeFile(join(out,'neutral-srgb16.u16le'),little);
  for (const [name,settings,wb] of [['plus1',request({'light.exposure':1}),shot],
    ['without-baseline',request({'light.exposure':-facts.baselineExposure}),shot],
    ['custom',neutral,'{"mode":"custom","temperature":6500,"tint":0}']]) {
    const edited=photo.export_png16(settings,wb,2048,2048); assert.notDeepEqual(edited,png);
    await writeFile(join(out,`${name}-srgb16.png`),edited);
    if (name==='without-baseline') {
      const samples=readRgb16(edited).samples, bytes=Buffer.alloc(samples.length*2);
      samples.forEach((v,i)=>bytes.writeUInt16LE(v,i*2));
      await writeFile(join(out,`${name}-srgb16.u16le`),bytes);
    }
  }
  assert.deepEqual(photo.export_png16(neutral,shot,2048,2048),png);
  assert.throws(()=>photo.export_png16(neutral,'{"mode":"custom","temperature":6500}',2048,2048));
  assert.throws(()=>photo.export_png16(neutral,'{"mode":"custom","temperature":2000,"tint":40}',2048,2048),
    /physical positive XYZ/);
  assert.deepEqual(photo.export_png16(neutral,shot,2048,2048),png);
  const native=readRgb16(await readFile(nativePath));
  assert.equal(native.width,deep.width); assert.equal(native.height,deep.height);
  assert.deepEqual(native.icc,deep.icc);
  const histogram=new Uint32Array(65536), count=deep.samples.length;
  let worstIndex=0,sum=0,squares=0,over1=0,max=0;
  deep.samples.forEach((v,i)=>{const d=Math.abs(v-native.samples[i]);histogram[d]++;
    sum+=d;squares+=d*d;if(d>1)over1++;if(d>max){max=d;worstIndex=i;}});
  let accumulated=0,p99=0;
  for(;p99<65535;p99++){accumulated+=histogram[p99];if(accumulated>Math.floor(count*.99))break;}
  const difference={max,mean:sum/count,p99,
    over1Fraction:over1/count,rmse:Math.sqrt(squares/count),worstPixel:{x:Math.floor(worstIndex/3)%deep.width,
      y:Math.floor(worstIndex/(deep.width*3)),channel:worstIndex%3},
    scope:'Observed same-engine native/WASM error on this source; no synthetic-corpus or cross-renderer equality claim'};
  assert.equal(sha(source),original); assert.equal(sha(await readFile(sourcePath)),original);
  const result={status:'structural checks PASS; pixel differences recorded for review',sourceSha256:original,
    wasmSha256:sha(wasmBytes),facts,decodeMs,exportMs,png:{bytes:png.length,sha256:sha(png),
      width:deep.width,height:deep.height,iccBytes:deep.icc.length},nativeWasm:difference,
    originalPreserved:true,asShotRestored:true,invalidRequestRecovery:true,nonphysicalWhiteRejected:true,checkpoints};
  await writeFile(join(out,'result.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
} finally {photo?.free();}
