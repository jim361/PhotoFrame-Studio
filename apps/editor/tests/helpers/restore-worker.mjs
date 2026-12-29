// Execute the actual worker with the chosen pinned WASM; only Worker transport is adapted.
import assert from 'node:assert/strict';
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const api = await import(pathToFileURL(path.join(workerData.pkg,'lightcraft_bridge.js')));
const protocol = await import(pathToFileURL(path.join(workerData.src,'lightcraftWorkerProtocol.ts')));
const catalog = await import(pathToFileURL(path.join(workerData.src,'filmCatalog.ts')));
const self = {onmessage:undefined,postMessage:(data,options)=>parentPort.postMessage(data,options?.transfer)};
const deps = {
  '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js':{...api,
    // The pinned legacy decoder predates the compact JPEG optimization.
    // Only for that package, go through its original full LightCraftPhoto decoder.
    ...(workerData.pkg === path.resolve(process.env.FILM_OLD_PKG) && !api.CompactJpeg
      ? { CompactJpeg: { open: () => undefined } } : {}),
    default:()=>api.default({module_or_path:readFileSync(path.join(workerData.pkg,'lightcraft_bridge_bg.wasm'))})},
  './lightcraftWorkerProtocol':protocol,
  './filmCatalog.ts':catalog,
};
const code=ts.transpileModule(readFileSync(path.join(workerData.src,'lightcraftLabWorker.ts'),'utf8'),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
}).outputText;
vm.compileFunction(code,['require','exports','self','crypto','performance'])(name=>{
  assert.ok(Object.hasOwn(deps,name),name);return deps[name];
},{},self,crypto,performance);
parentPort.on('message',data=>self.onmessage({data}));
