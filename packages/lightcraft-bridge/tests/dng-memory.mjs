// Exactly one fresh Node process; no other photos, measurements, or servers are opened.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import init,{DngLabPhoto} from '../../../work/engine-research/dng-pkg/lightcraft_bridge.js';
const wasm=await init({module_or_path:await readFile(new URL('../../../work/engine-research/dng-pkg/lightcraft_bridge_bg.wasm',import.meta.url))});
const input=await readFile(new URL('../../../work/engine-research/dng-fixtures/sensor4mp.dng',import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex'),before=hash(input),marks=[];
const mark=stage=>marks.push({stage,wasmBytes:wasm.memory.buffer.byteLength,...process.memoryUsage()});
mark('loaded input');const t=performance.now(),p=new DngLabPhoto(input);mark('full AHD developed');assert.equal(p.width,2000);assert.equal(p.height,2000);
const settings=JSON.stringify({format:'photoframe-lightcraft',version:2,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{}}),wb='{"mode":"as-shot"}';
const frame=p.render_settings(settings,wb,1000,1000);assert.equal(frame.width,1000);assert.equal(frame.height,1000);frame.take_rgba();frame.free();mark('1MP preview');
const cacheBytes=p.cache_bytes(),png=p.export_png16(settings,wb,2048,2048);mark('4MP deep PNG');assert.equal(p.cache_bytes(),0);
assert.equal(png[24],16);assert.equal(png[25],2);assert.equal(new DataView(png.buffer,png.byteOffset,png.byteLength).getUint32(16),2000);
assert.equal(hash(input),before);p.free();mark('freed photo');
const result={status:'PASS',pid:process.pid,sensorPixels:4_000_000,elapsedMs:performance.now()-t,inputSha256:before,inputBytes:input.length,pngBytes:png.length,
  pngSha256:hash(png),previewCacheBytes:cacheBytes,marks,resourceUsage:process.resourceUsage(),limitations:'single Node run; WASM memory does not shrink on free; not an Android/browser safety guarantee'};
await writeFile(new URL('../../../work/engine-research/dng-memory-result.json',import.meta.url),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
