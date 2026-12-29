import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const base=new URL('../../../work/engine-research/',import.meta.url),records=[];
for(const pkg of ['dng-default-pkg','../../../packages/lightcraft-bridge/pkg']){
 const url=pkg.startsWith('dng-')?new URL(`${pkg}/`,base):new URL('../pkg/',import.meta.url);
 const js=await import(new URL('lightcraft_bridge.js',url));
 assert.ok(!('DngLabPhoto'in js));
 const bytes=await readFile(new URL('lightcraft_bridge_bg.wasm',url)),module=await WebAssembly.compile(bytes);
 assert.ok(WebAssembly.Module.exports(module).every(x=>!/dnglabphoto/i.test(x.name)));
 await js.default({module_or_path:bytes});
 const dng=await readFile(new URL('dng-fixtures/le-o6.dng',base));assert.throws(()=>new js.LightCraftPhoto(dng));
 records.push({pkg,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
}
const equality={};
for(const name of ['lightcraft_bridge.js','lightcraft_bridge_bg.wasm','lightcraft_bridge.d.ts','lightcraft_bridge_bg.wasm.d.ts']){
 const a=await readFile(new URL(name,new URL('../pkg/',import.meta.url))),b=await readFile(new URL(`dng-default-pkg/${name}`,base));
 equality[name]=a.equals(b);
}
const result={status:'PASS',defaultHasNoExperimentalExport:true,productHasNoExperimentalExport:true,productDngAdmission:false,records,equality};
await writeFile(new URL('dng-default-result.json',base),JSON.stringify(result,null,2)+'\n');console.log('default isolation PASS',JSON.stringify(result));
