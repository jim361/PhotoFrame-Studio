// Opt-in portable headless proof: point the environment at pinned old/strict pkgs and generated fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {harness,tick} from './helpers/restore-harness.mjs';
import {readPortableWorkspace} from '../src/workspacePng.ts';
import {readWorkspaceFile,writeWorkspaceFile} from '../src/workspaceDocument.ts';

const env=name=>{assert.ok(process.env[name],`set ${name}`);return path.resolve(process.env[name]);};
const fixtures=env('FILM_WORKSPACE_FIXTURES'),oldPkg=env('FILM_OLD_PKG'),strictPkg=env('FILM_STRICT_PKG');
const out=env('FILM_RESTORE_RESULTS');
const names=['fill-order-2','wrong-type','wrong-count'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const bytes=async name=>readFile(path.join(fixtures,`${name}.photoframe`));
const parse=async name=>readWorkspaceFile(new Blob([await bytes(name)]));
const packed=async doc=>Buffer.from(await (await writeWorkspaceFile(doc.snapshot,doc.assets)).arrayBuffer());
const report=async(name,value)=>writeFile(path.join(out,`${name}.json`),JSON.stringify(value,null,2)+'\n');
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

for(const strict of [false,true])for(const name of names){
  test(`boot rejects ${name} without replacing its stored workspace; StrictMode=${strict}`,{timeout:15_000},async t=>{
    const input=await bytes(name),document=await parse(name);
    const h=await harness(t,strictPkg,document,strict,true);
    const photos=h.current.photos,selected=h.current.selectedId;
    assert.equal(h.session.id,'current');assert.equal(h.session.revision,0);
    assert.equal(h.session.initialized,false);assert.equal(h.pointer,'current');
    assert.equal(h.current.saveError,true);assert.equal(h.current.unsaved,true);
    assert.deepEqual(photos,[]);assert.equal(selected,'');
    assert.match(h.current.saveStatus,/문제 스캔 원본.jpg.*TIFF 원본.*비트 순서/);
    assert.equal(h.created.length,3);assert.deepEqual(h.revoked,h.created);
    // Wait past the actual App autosave delay; failure must not overwrite the damaged workspace.
    await new Promise(resolve=>setTimeout(resolve,400));
    assert.equal(h.current.photos,photos);assert.equal(h.current.selectedId,selected);
    assert.equal(h.writes.length,0);assert.equal(h.pointerWrites.length,0);
    assert.deepEqual(await packed(h.documents.get('current')),input);
    assert.deepEqual(await bytes(name),input);
    await h.drain();assert.ok(h.workers.every(w=>w.stopped&&!w.error));
    await report(`boot-${name}-${strict}`,{status:'PASS',strict,error:h.current.saveStatus,
      failedWorkspaceBytesPreserved:true,automaticSaveBlocked:true,partialUrlsReclaimed:3,
      allWorkersStopped:true,fixtureSha256:sha(input)});
  });
}

test('old WASM accepts the complete legacy workspaces through real settings and native validator',async t=>{
  const h=await harness(t,oldPkg,await parse('normal'));
  const cases=[];
  for(const name of names){
    const input=await bytes(name),doc=await readWorkspaceFile(new Blob([input]));
    const restored=await h.restorePhotos(doc,h.nativeApi.validateNativeSource);
    assert.equal(restored.photos.length,2);
    assert.deepEqual(restored.photos[1].edit.native,doc.snapshot.photos[1].edit.native);
    assert.deepEqual(await packed(doc),input);
    h.release(restored);
    cases.push({name,accepted:true,sha256:sha(input),wholeWorkspaceBytesEqual:true});
  }
  await h.drain();assert.ok(h.workers.every(w=>w.stopped&&!w.error));
  await report('legacy-restore',{status:'PASS',cases,workers:h.workers.length,allWorkersStopped:true});
});

for(const strict of [false,true])for(const operation of ['open','import'])for(const name of names){
  test(`${operation} rejects ${name}, keeps current work and recovers; StrictMode=${strict}`,async t=>{
    const normal=await parse('normal'),h=await harness(t,strictPkg,normal,strict);
    const input=await bytes(name),incoming=await readWorkspaceFile(new Blob([input]));
    h.documents.set('incoming',{...incoming,id:'incoming',revision:3,updatedAt:1});
    const incomingBefore=await packed(incoming),normalDiskBefore=await bytes('normal');
    h.flush(()=>{
      h.current.updateNative({caption:'실패해도 남길 편집',native:{...h.current.photos[1].edit.native,controls:{'light.exposure':1.25}}});
      h.current.select('photo-0');
    });
    const photosBefore=h.current.photos,selectedBefore=h.current.selectedId;
    const fileBefore=Buffer.from(await (await h.session.file(photosBefore,selectedBefore)).arrayBuffer());
    const activeUrls=photosBefore.flatMap(p=>[p.src,p.original.src]);
    const createdBefore=h.created.length,revokedBefore=h.revoked.length,pointersBefore=h.pointerWrites.length;
    const reached=gate(),release=gate();let calls=0;
    h.session.setNativeSourceValidator(async(blob,settings)=>{
      h.events.push(`validate:${++calls}`);
      assert.deepEqual(settings,incoming.snapshot.photos[calls-1].edit.native);
      if(calls===2){reached.resolve();await release.promise;}
      return h.nativeApi.validateNativeSource(blob,settings);
    });
    const pending=h.current.workspaceAction(operation,operation==='open'?'incoming':new File([input],`${name}.photoframe`));
    await reached.promise;
    // The current edit has been saved, but the second source is not yet validated or activated.
    assert.equal(h.session.id,'current');assert.equal(h.session.revision,8);assert.equal(h.pointer,'current');
    assert.equal(h.writes.length,1);assert.equal(h.writes[0].id,'current');
    assert.ok(h.events.indexOf('save:current')<h.events.indexOf('validate:1'));
    assert.equal(h.current.photos,photosBefore);assert.equal(h.current.selectedId,selectedBefore);
    assert.equal(h.current.projectBusy,true);assert.equal(h.created.length-createdBefore,3);
    assert.equal(h.pointerWrites.length,pointersBefore);
    release.resolve();await pending;await tick();
    assert.equal(h.current.photos,photosBefore);assert.equal(h.current.selectedId,selectedBefore);
    assert.equal(h.session.id,'current');assert.equal(h.session.revision,8);assert.equal(h.pointer,'current');
    assert.equal(h.current.safeToSave,true);assert.equal(h.current.projectBusy,false);
    assert.equal(h.exports.length,0);assert.equal(h.writes.length,1);
    assert.deepEqual(h.revoked.slice(revokedBefore),h.created.slice(createdBefore));
    assert.ok(activeUrls.every(url=>!h.revoked.includes(url)));
    assert.deepEqual(Buffer.from(await (await h.session.file(h.current.photos,h.current.selectedId)).arrayBuffer()),fileBefore);
    assert.deepEqual(await packed(h.documents.get('current')),fileBefore);
    assert.deepEqual(await packed(h.documents.get('incoming')),incomingBefore);
    assert.deepEqual(await bytes(name),input);assert.deepEqual(await bytes('normal'),normalDiskBefore);
    const error=h.current.message.text;
    assert.equal(h.current.message.error,true);assert.match(error,/비트 순서/);
    // A failed restore does not leave the App locked; explicit backup still serializes the current work.
    await h.current.workspaceAction('file');assert.equal(h.exports.length,1);
    assert.deepEqual(await packed((await readPortableWorkspace(h.exports[0].blob)).document),fileBefore);
    h.session.setNativeSourceValidator(h.nativeApi.validateNativeSource);
    h.documents.set('recovery',{...normal,id:'recovery',revision:4,updatedAt:1});
    await h.current.workspaceAction(operation,operation==='open'?'recovery':new File([normalDiskBefore],'normal.photoframe'));
    await tick();assert.notEqual(h.session.id,'current');assert.equal(h.pointer,h.session.id);
    assert.equal(h.current.selectedId,'photo-1');assert.equal(h.current.photos.length,2);
    assert.ok(activeUrls.every(url=>h.revoked.includes(url)),'old URLs retire only after successful activation');
    const restored=h.current.photos[0],renderer=new h.nativeApi.NativePhotoRenderer();
    let rendered;
    try{rendered=await renderer.output(restored,restored.edit.native,'png16');}finally{renderer.stop();}
    assert.deepEqual(Buffer.from(rendered.buffer),Buffer.from(await normal.assets.get('working-0').arrayBuffer()));
    await h.drain();assert.ok(h.workers.every(w=>w.stopped&&!w.error));
    const photoErrorContextPresent=error.includes('문제 스캔 원본.jpg')&&/TIFF 원본/.test(error);
    await report(`${operation}-${name}-${strict}`,{status:photoErrorContextPresent?'PASS':'ERROR_CONTEXT_MISSING',photoErrorContextPresent,error,operation,strict,
      partialUrlsReclaimed:3,currentEditSelectionSessionAndFilesPreserved:true,
      savedBeforeValidation:true,noPartialWorkspaceWrite:true,backupAfterFailure:true,
      recoveryOutputSha256:sha(Buffer.from(rendered.buffer)),allWorkersStopped:true,
      fixtureSha256:sha(input),storage:'in-memory I/O seam; no real IndexedDB or desktop dialog'});
    // New regression: users need the source photo and verified format, despite its misleading .jpg name.
    assert.ok(error.includes('문제 스캔 원본.jpg'),error);
    assert.match(error,/TIFF 원본/);
  });
}
