import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const base=fileURLToPath(new URL('.',import.meta.url));
const files=new Map([
 ['/',[resolve(base,'index.html'),'text/html; charset=utf-8']],
 ['/app.mjs',[resolve(base,'app.mjs'),'text/javascript']],
 ['/worker.mjs',[resolve(base,'worker.mjs'),'text/javascript']],
 ['/sample-2433.dng',[resolve(base,'../../work/engine-research/camera-dng/sample-2433.dng'),'application/octet-stream']],
 ...['lightcraft_bridge.js','lightcraft_bridge_bg.wasm'].map(name=>['/pkg/'+name,[resolve(base,'../../work/engine-research/dng-pkg',name),name.endsWith('.wasm')?'application/wasm':'text/javascript']]),
]);
createServer(async(req,res)=>{
 const file=files.get(new URL(req.url,'http://127.0.0.1').pathname);
 if(req.method!=='GET'||!file){res.writeHead(404);res.end();return;}
 try{const body=await readFile(file[0]);res.writeHead(200,{'Content-Type':file[1],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body);}catch{res.writeHead(404);res.end('검증 산출물을 준비 중입니다.');}
}).listen(5175,'127.0.0.1',()=>console.log('Local RAW verification: http://127.0.0.1:5175'));
