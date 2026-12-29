import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { proofOutputDirectory } from './proof-paths.mjs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { rgbPng, readRgb16 } from './stage3-fixtures.mjs';
const wasm = await init({ module_or_path: await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
const schema = JSON.parse(await readFile(new URL('../control-schema.json', import.meta.url)));
const base = { format:'photoframe-lightcraft', version:2, revision:schema.revision, process:2, controls:{} };
const sha = b => createHash('sha256').update(b).digest('hex');
const out = await proofOutputDirectory('export-formats'), results=[];
const inputs = [{id:'ramp',bytes:rgbPng(6000,32,16,(x,y)=>[3000+x*9,10000+y*500,20000+x*4])}];
for (const [id,path] of [['landscape','work/assets/fronalpstock.jpg'],['large','work/large-photo/wide12.png']]) {
  if (process.argv.includes('--photos')) inputs.push({id,path,bytes:await readFile(path)});
}
for (const input of inputs) {
  const before=sha(input.bytes), p=new LightCraftPhoto(input.bytes);
  try {
    for (const rotation of (input.id==='ramp'?[0,90,180,270]:[0])) {
      const settings=JSON.stringify({...base,controls:{'light.exposure':.37},composition:{rotation,flipX:true,flipY:false,crop:{x0:.125,y0:.125,x1:.875,y1:.875}}});
      const png=p.export_png16_original(settings), deep=readRgb16(png), id=`${input.id}-${rotation}`;
      const raw=p.render_settings(settings,8192,8192);let rgba;
      try {assert.equal(raw.width,deep.width);assert.equal(raw.height,deep.height);rgba=raw.take_rgba();}finally{raw.free();}
      await writeFile(join(out,id+'.rgba'),rgba,{flag:'wx'});
      await writeFile(join(out,id+'-u16.png'),png,{flag:'wx'});
      const samples=Buffer.alloc(deep.samples.length*2);
      deep.samples.forEach((sample,i)=>samples.writeUInt16LE(sample,i*2));
      const row={id,inputSha256:before,width:deep.width,height:deep.height,samplesSha256:sha(samples),files:{},settings:JSON.parse(settings)};
      for(const [method,ext] of [['export_jpeg_original','jpg'],['export_tiff16_original','tif']]) {
        const start=performance.now(), output=p[method](settings); let bytes;
        try {assert.equal(output.width,deep.width);assert.equal(output.height,deep.height);bytes=output.take_bytes();assert.equal(output.take_bytes().length,0);}finally{output.free();}
        assert.equal(p.cache_bytes(),0);
        if(ext==='jpg'){assert.deepEqual([...bytes.slice(0,3)],[255,216,255]);assert.ok(Buffer.from(bytes).includes(Buffer.from('ICC_PROFILE\0')));}
        const reopened=new LightCraftPhoto(bytes);
        try{assert.equal(reopened.width,deep.width);assert.equal(reopened.height,deep.height);assert.equal(reopened.bit_depth,ext==='tif'?16:8);}finally{reopened.free();}
        await writeFile(join(out,id+'.'+ext),bytes,{flag:'wx'});
        row.files[ext]={bytes:bytes.length,sha256:sha(bytes),milliseconds:performance.now()-start,wasmBytes:wasm.memory.buffer.byteLength};
        assert.throws(()=>p[method]('{}'));assert.equal(p.cache_bytes(),0);
        const retry=p[method](settings);try{assert.deepEqual(retry.take_bytes(),bytes);}finally{retry.free();}
      }
      assert.deepEqual(p.export_png16_original(settings),png);
      results.push(row);
    }
    assert.equal(sha(input.bytes),before);if(input.path)assert.equal(sha(await readFile(input.path)),before);
  } finally {p.free();}
}
const tooWide=new LightCraftPhoto(rgbPng(8193,1,8,()=>[50,100,150]));
try{for(const method of ['export_jpeg_original','export_tiff16_original']){assert.throws(()=>tooWide[method](JSON.stringify(base)),/8192/);assert.equal(tooWide.cache_bytes(),0);}}finally{tooWide.free();}
const report={status:'PASS',wasmSha256:sha(await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm',import.meta.url))),results};
await writeFile(join(out,'manifest.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS',conditions:results.length,output:out}));
