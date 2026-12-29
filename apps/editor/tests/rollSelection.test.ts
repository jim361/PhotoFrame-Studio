// Run with node --experimental-strip-types. Only synthetic records are used.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { applyFrameBatch, previewFrameBatch } from '../src/batchEdit.ts';
import { historyBatchHead } from '../src/editHistory.ts';
import { initialNativeSettings } from '../src/nativeSettings.ts';
import * as queue from '../src/exportQueue.ts';
import * as output from '../src/frame-ui/output.ts';
const dialog = new URL('../src/ExportDialog.tsx',import.meta.url);
const local = createRequire(dialog), ts = local('typescript');
const code = ts.transpileModule(readFileSync(dialog,'utf8'), {
  compilerOptions:{ target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
}).outputText;
const photos = Array.from({length:36},(_,i)=>({
  id:String(i+1).padStart(2,'0'), name:'roll-'+(i+1)+'.jpg', engine:'lightcraft',
  src:'blob:work',width:32,height:32,original:{src:'blob:original',width:64,height:64},
  edit:{frame:'white',frameWidth:i===0?12:6,caption:'spot'+i,native:initialNativeSettings()}
}));
const selected=photos.slice(0,12).map(p=>p.id), targets=selected.slice(1);
const ready=applyFrameBatch(photos,'01',targets.slice(0,2),()=>{});
const preview=previewFrameBatch(ready[0],ready.slice(1,12));
const updated=applyFrameBatch(ready,'01',targets,()=>{});
const changed=updated.filter((p,i)=>p!==ready[i]);
const members=historyBatchHead(changed[0].history,'undo').members;
assert.ok(updated.every((p,i)=>p.edit.caption===photos[i].edit.caption));
assert.ok(updated.slice(0,12).every(p=>p.edit.frameWidth===12));
assert.ok(updated.slice(12).every((p,i)=>p===photos[i+12]));
// Follow frame16Dialog.test.ts to inspect rendered checkbox state without I/O.
function probe(initialPhotoIds) {
  const slots=[], api={};
  let index=0;
  const deps={
    react:{useState(value){ const slot=slots[index++]??={value};
      return [slot.value,next=>{slot.value=typeof next==='function'?next(slot.value):next}]; },
      useMemo:f=>f(),useRef:current=>({current}),useEffect:()=>{}},
    'react/jsx-runtime':local('react/jsx-runtime'),'lucide-react':{X:()=>null},
    './exportQueue':queue,'./frame-ui/output':output,'./desktopIO':{},'./renderExport':{},
    './frame-ui/frameOutputAppearance.ts':{},'./frame-ui/ExportFramePreviews':{default:()=>null},
    './frameExportPreflight':{useExportPreflight:()=>({dimensions:new Map(),issues:new Map(),pending:false})},
    './export-dialog.css':{},'./ExportPresetControls':{default:()=>null}
  };
  vm.compileFunction(code,['require','exports'])(id=>{assert.ok(id in deps,id);return deps[id]},api);
  const flatten=node=>Array.isArray(node)?node.flatMap(flatten):node?.props?[node,...flatten(node.props.children)]:[];
  function draw(){
    index=0;
    return flatten(api.default({desktop:true,photos:updated,selectedId:changed[0].id,batchPhotoIds:selected,initialPhotoIds,frameSummary:{sourceId:"01",changed:members},canStart:()=>true}));
  }
  const checked=nodes=>nodes.filter(n=>n.type==='input'&&n.props.name==='export-photos')
    .flatMap((n,i)=>n.props.checked?[updated[i].id]:[]);
  const ui=draw(), first=checked(ui);
  ui.find(n=>n.type==='button'&&n.props['aria-describedby']==='export-batch-count').props.onClick();
  const afterChooseSelection=checked(draw());
  function scope(name){
    ui.find(n=>n.type==='button'&&n.props['aria-describedby']==='export-'+name+'-count').props.onClick();
    return checked(draw());
  }
  assert.deepEqual(scope('current'),['04']);
  assert.deepEqual(scope('changed'),selected.slice(3));
  return {initial:first,afterChooseSelection};
}
const header=probe(undefined), toast=probe(members);
assert.deepEqual(header.initial,selected);
assert.deepEqual(toast.initial,selected.slice(3));
assert.deepEqual(header.afterChooseSelection,selected);
assert.deepEqual(toast.afterChooseSelection,selected);
const jobs=queue.createExportJobs(updated.filter(p=>header.initial.includes(p.id)),{format:'frame-png',quality:95});
assert.deepEqual(jobs.map(j=>j.id),selected);
assert.deepEqual(jobs.map(j=>j.photo.edit.caption),photos.slice(0,12).map(p=>p.edit.caption));
