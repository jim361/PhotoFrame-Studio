// One isolated worker per case; a parent watchdog cancels synchronous WASM work.
import { Worker } from 'node:worker_threads';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initialNativeSettings, serializeNativeSettings } from '../../apps/editor/src/nativeSettings.ts';
const dir = resolve('work/large-photo'), source = process.argv[2] ?? 'wide12';
const operation = process.argv[3] ?? 'detail', variant = process.argv[4] ?? 'pkg';
const file = resolve(dir, source + '.png');
const settings = initialNativeSettings();
if (process.argv.includes('--spatial')) Object.assign(settings.controls, { 'effects.clarity':40, 'effects.texture':35, 'effects.dehaze':20, 'detail.nrLuminance':30, 'detail.sharpenAmount':60 });
const input = await readFile(file), hash = data => createHash('sha256').update(data).digest('hex');
const originalHash = hash(input);
const boot = `const {parentPort,workerData:d}=require('node:worker_threads');
(async()=>{ const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const bridge=await import(d.bridge), wasm=await bridge.default({module_or_path:readFileSync(d.wasm)});
let p; const start=performance.now();
const memory=()=>({wasmBytes:wasm.memory.buffer.byteLength,rssBytes:process.memoryUsage().rss,cacheBytes:p?p.cache_bytes():0});
try {p=new bridge.LightCraftPhoto(readFileSync(d.file));
parentPort.postMessage({phase:'decoded',milliseconds:performance.now()-start,width:p.width,height:p.height,...memory()});
const t=performance.now(); let output,width,height;
if(d.operation==='deep'){output=p.export_png16(d.settings,p.width,p.height);width=Buffer.from(output).readUInt32BE(16);height=Buffer.from(output).readUInt32BE(20);}
else {const edge=d.operation==='fit'?1280:Math.max(p.width,p.height);
const frame=d.operation==='uncached'?p.render_uncached_settings(d.settings,edge,edge):p.render_settings(d.settings,edge,edge);
try{width=frame.width;height=frame.height;output=frame.take_rgba();}finally{frame.free();}}
parentPort.postMessage({phase:'rendered',milliseconds:performance.now()-t,width,height,bytes:output.length,sha256:createHash('sha256').update(output).digest('hex'),...memory()});
}catch(error){parentPort.postMessage({phase:'error',error:String(error),...memory()});}
finally{p?.free();p=undefined;parentPort.postMessage({phase:'done',...memory()});parentPort.close();}
})().catch(e=>{throw e;});`;
const worker = new Worker(boot,{eval:true,workerData:{file,operation,settings:serializeNativeSettings(settings),
  bridge:pathToFileURL(resolve(dir,variant,'lightcraft_bridge.js')).href,wasm:resolve(dir,variant,'lightcraft_bridge_bg.wasm')}});
const phases=[],started=performance.now();let peakProcessRss=0,canceled;
const ceiling=1536*1024*1024, deadline=60_000;
await new Promise((accept,reject)=>{
  const timer=setInterval(()=>{
    peakProcessRss=Math.max(peakProcessRss,process.memoryUsage().rss);
    if(!canceled&&(peakProcessRss>ceiling||performance.now()-started>deadline)){
      canceled=peakProcessRss>ceiling?'parent RSS budget 1.5GiB':'60 second deadline'; void worker.terminate();
    }
  },25);
  worker.on('message',row=>phases.push(row));worker.once('error',reject);worker.once('exit',()=>{clearInterval(timer);accept();});
});
if(hash(await readFile(file))!==originalHash) throw new Error('Original changed');
const report={source,operation,variant,spatial:process.argv.includes('--spatial'),settings,originalHash,originalUnchanged:true,phases,canceled,
  peakProcessRss,elapsedMs:performance.now()-started,note:'RSS samples include Node parent and worker, are not Windows app private bytes or a guaranteed peak. Lab limits are not product support.'};
await writeFile(resolve(dir,`${source}-${operation}-${variant}${report.spatial?'-spatial':''}.json`),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
