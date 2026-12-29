import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {Worker as NodeWorker} from 'node:worker_threads';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as jsxRuntime from 'react/jsx-runtime';
import {createRoot} from 'react-dom/client';

export const src = fileURLToPath(new URL('../../src/',import.meta.url));
export const tick=()=>new Promise(resolve=>setImmediate(resolve));

export async function harness(t,pkg,initial,strict=false,bootFailure=false) {
  const created=[],revoked=[],writes=[],pointerWrites=[],events=[],workers=[],exits=[],exports=[];
  const ipcCalls=[];
  const documents=new Map([['current',{...initial,id:'current',revision:7,updatedAt:1,luts:new Map()}]]);
  let pointer='current',current,root,urlIndex=0;
  class URLs extends URL {
    static createObjectURL(){const url=`blob:https://restore.test/${++urlIndex}`;created.push(url);return url;}
    static revokeObjectURL(url){revoked.push(url);}
  }
  class WorkerAdapter {
    constructor(url){
      assert.ok(url.pathname.endsWith('/lightcraftLabWorker.ts'));
      this.thread=new NodeWorker(new URL('./restore-worker.mjs',import.meta.url),{workerData:{pkg,src}});
      this.stopped=false;workers.push(this);
      this.thread.on('message',data=>this.onmessage?.({data}));
      this.thread.on('messageerror',()=>this.onmessageerror?.());
      this.thread.on('error',error=>{this.error=error;this.onerror?.(error);});
      exits.push(new Promise(resolve=>this.thread.once('exit',resolve)));
    }
    postMessage(data,transfer){this.thread.postMessage(data,transfer);}
    terminate(){if(!this.stopped){this.stopped=true;void this.thread.terminate();}}
  }
  const modules=new Map(),overrides=new Map();
  const resolve=(name,from)=>{
    const base=path.resolve(path.dirname(from),name);
    return [base,base+'.ts',base+'.tsx'].find(p=>existsSync(p))??base;
  };
  const noop=()=>null;
  const globals={
    URL:URLs,Worker:WorkerAdapter,location:{search:'',href:'https://restore.test/',origin:'https://restore.test'},
    localStorage:{getItem:key=>key.endsWith(':starter-checked')?'1':pointer,setItem:(key,id)=>{pointer=id;pointerWrites.push({key,id});}},
    sessionStorage:{getItem:()=>{throw Error('desktop must not use sessionStorage');}},
    fetch:async()=>{throw Error('unexpected network request');},
    createImageBitmap:async blob=>{
      assert.equal(blob.type,'image/png','TIFF must reach WASM, not browser decoding');
      const size=load(path.join(src,'imagePreflight.ts')).encodedDimensions(new Uint8Array(await blob.arrayBuffer()));
      return {...size,close(){}};
    },
    __probe:value=>{current=value;return null;},HTMLInputElement:class{},
  };
  function load(file){
    if(overrides.has(file))return overrides.get(file);
    if(modules.has(file))return modules.get(file).exports;
    if(file.endsWith('.json'))return JSON.parse(readFileSync(file,'utf8'));
    let source=readFileSync(file,'utf8').replaceAll('import.meta.url',JSON.stringify(pathToFileURL(file).href));
    if(file.endsWith('App.tsx')){
      source=source.replaceAll('import.meta.hot','undefined');
      const start=source.indexOf('  return <><div className={`app ');assert.ok(start>0);
      source=source.slice(0,start)+'  return __probe({photos,selectedId,ready,safeToSave,projectBusy,message,listError,unsaved,saveStatus,saveError,workspaceAction,updateNative,updateFrame,select,travel,updateFilmLook});\n}';
    }
    const code=ts.transpileModule(source,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
    const module={exports:{}};modules.set(file,module);
    const external={react:React,'react-dom':ReactDOM,'react/jsx-runtime':jsxRuntime,'lucide-react':new Proxy({},{get:()=>noop}),
      '@tauri-apps/api/core':{isTauri:()=>false,invoke:async command=>{
        ipcCalls.push(command);throw Error(`unexpected Tauri IPC in WASM test: ${command}`);
      }}};
    vm.compileFunction(code,['require','module','exports',...Object.keys(globals)],{filename:file})(name=>{
      if(Object.hasOwn(external,name))return external[name];
      assert.ok(name.startsWith('.'),`unmapped dependency: ${name}`);
      return load(resolve(name,file));
    },module,module.exports,...Object.values(globals));
    return module.exports;
  }
  const initialEdit={...load(path.join(src,'adjustments.ts')).defaultAdjustments,frame:'white',frameWidth:6,caption:''};
  overrides.set(path.join(src,'editor.ts'),{initialEdit,snapshotPhotoForRender:photo=>structuredClone(photo),demoPhotos:[{
    id:'placeholder',name:'placeholder',width:1,height:1,src:'blob:https://restore.test/placeholder',edit:initialEdit,
  }],loadImage:async()=>{throw Error('unexpected image fallback');},prepareImport:async()=>{throw Error('not an image import test');}});
  for(const file of ['Controls.tsx','Preview.tsx','WorkspaceMenu.tsx','ExportDialog.tsx','HelpDialog.tsx','XmpPresetControls.tsx'])overrides.set(path.join(src,file),{default:noop});
  overrides.set(path.join(src,'editing-workspace.css'),{});
  overrides.set(path.join(src,'nativeFrame.ts'),{composeNativeFrame:()=>{throw Error('not a canvas render test');},composeNativeDesignedFrame:()=>{throw Error('not a frame test');}});
  overrides.set(path.join(src,'precisionImport.ts'),{preparePrecisionImport:async()=>{throw Error('not an image import test');}});
  overrides.set(path.join(src,'desktopIO.ts'),{isDesktop:()=>true,confirmDesktopDiscard:async()=>false,listenForDesktopClose:()=>()=>{},
    saveOutput:async(blob,name)=>{exports.push({blob,name});return {name};}});
  // The headless adapter supplies only the cover pixels. The real project encoder
  // and decoder must preserve the complete PFSTUDIO document in that PNG.
  overrides.set(path.join(src,'renderExport.ts'),{renderExport:async()=>({
    blob:new Blob([readFileSync(new URL('../fixtures/base.png',import.meta.url))],{type:'image/png'}),
  })});
  const documentApi=load(path.join(src,'workspaceDocument.ts'));
  class Conflict extends Error{}
  // I/O seam only: real document validation, hashes, PFSTUDIO bytes, save queue, session and App run.
  overrides.set(path.join(src,'workspaceStorage.ts'),{
    WorkspaceConflictError:Conflict,listWorkspaces:async()=>[],
    openWorkspace:async id=>{events.push(`open:${id}`);const doc=documents.get(id);return doc?{luts:new Map(),...doc}:null;},
    saveWorkspace:async(id,revision,snapshot,fresh)=>{
      const old=documents.get(id);assert.equal(old?.revision??0,revision);
      const assets=new Map(old?.assets??[]);for(const [key,blob]of fresh)assets.set(key,blob);
      const keys=documentApi.workspaceAssetKeys(snapshot);for(const key of assets.keys())if(!keys.has(key))assets.delete(key);
      const file=await documentApi.writeWorkspaceFile(snapshot,assets);
      const parsed=await documentApi.readWorkspaceFile(file);
      const next={...parsed,id,revision:revision+1,updatedAt:1,luts:new Map()};documents.set(id,next);
      events.push(`save:${id}`);writes.push({id,revision:next.revision,file});return next.revision;
    },
  });
  const sessionApi=load(path.join(src,'workspaceSession.ts'));
  const nativeApi=load(path.join(src,'nativePhoto.ts'));
  const app=load(path.join(src,'App.tsx'));
  const restores=[];
  const doc={nodeType:9,addEventListener(){},removeEventListener(){},querySelector:()=>null,activeElement:null};
  const win={document:doc,HTMLIFrameElement:class{},addEventListener(){},removeEventListener(){}};
  const container={nodeType:1,nodeName:'DIV',tagName:'DIV',namespaceURI:'http://www.w3.org/1999/xhtml',ownerDocument:doc,addEventListener(){},removeEventListener(){},textContent:''};
  Object.assign(doc,{documentElement:container,body:container,defaultView:win});
  for(const [key,value]of Object.entries({window:win,document:doc})){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    restores.push(()=>previous?Object.defineProperty(globalThis,key,previous):Reflect.deleteProperty(globalThis,key));
  }
  t.after(async()=>{
    root?.unmount();await tick();await tick();workers.forEach(w=>w.terminate());await Promise.all(exits);restores.forEach(restore=>restore());
    assert.deepEqual(ipcCalls,[],'WASM restore must not call Tauri IPC');
  });
  root=createRoot(container);
  ReactDOM.flushSync(()=>root.render(strict?React.createElement(React.StrictMode,null,React.createElement(app.default)):React.createElement(app.default)));
  // The boot validator really uses a Worker/WASM; do not infer readiness from a fixed number of ticks.
  for(let i=0;!current?.ready&&i<500;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(current?.ready,'boot timed out');
  if(!bootFailure&&!current.safeToSave)await sessionApi.workspaceSession.boot();
  assert.equal(current.safeToSave,!bootFailure,current.saveStatus);
  return {get current(){return current;},get pointer(){return pointer;},created,revoked,writes,pointerWrites,events,exports,documents,workers,
    session:sessionApi.workspaceSession,restorePhotos:sessionApi.restorePhotos,documentApi,nativeApi,
    flush:fn=>ReactDOM.flushSync(fn),drain:()=>Promise.all(exits),release:restored=>restored.urls.forEach(url=>URLs.revokeObjectURL(url))};
}
