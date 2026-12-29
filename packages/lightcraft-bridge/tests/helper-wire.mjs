import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

const maxJsonBytes = 262_144;
const maxSourceBytes = 128 * 1024 * 1024;
const maxOutputBytes = 384 * 1024 * 1024;

export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function loadHelper(manifestPath,wasmSha256){
  const file=path.resolve(manifestPath),manifest=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  assert.equal(manifest.protocol,1);assert.equal(manifest.wasmSha256,wasmSha256,'Helper and tested WASM must be the same build family');
  assert.equal(manifest.identity.wasmSha256,wasmSha256);
  assert.equal(sha(JSON.stringify(manifest.identity)),manifest.rendererFingerprint,'Manifest identity fingerprint');
  assert.equal(manifest.identity.target,'x86_64-pc-windows-msvc');
  assert.equal(manifest.identity.profile,'release opt-level=2 lto=thin panic=abort');
  assert.deepEqual([...manifest.identity.features].sort(),['compat-log2','compat-exp2','compat-pow','compat-cbrt','compat-atan2','compat-exp','compat-hypot','compat-sin','compat-cos'].sort());
  assert.equal(manifest.helperFile,'native_helper.exe');
  const executable=path.join(path.dirname(file),manifest.helperFile);
  assert.equal(sha(readFileSync(executable)),manifest.exeSha256);assert.equal(statSync(executable).size,manifest.exeBytes);
  return {file,executable,manifest};
}
export function parseFrames(bytes){
  const frames=[];let at=0;
  while(at<bytes.length){
    assert.ok(bytes.length-at>=8,'partial response prefix');
    const json=bytes.readUInt32LE(at),payload=bytes.readUInt32LE(at+4);at+=8;
    assert.ok(json>0&&json<=maxJsonBytes&&payload<=maxOutputBytes,'response lengths');
    assert.ok(at+json+payload<=bytes.length,'truncated response');
    const header=JSON.parse(bytes.toString('utf8',at,at+json));at+=json;
    frames.push({header,payload:bytes.subarray(at,at+payload)});at+=payload;
  }
  return frames;
}
let serial=0;
export function callHelper(helper,source,recipe='',operation={kind:'inspect'}){
  assert.ok(source.length>0&&source.length<=maxSourceBytes);
  const request={protocol:1,requestId:`input_color_${++serial}`,sourceGeneration:serial,
    rendererFingerprint:helper.manifest.rendererFingerprint,source:{byteLength:source.length,sha256:sha(source)},
    recipe,recipeSha256:sha(recipe),operation};
  const json=Buffer.from(JSON.stringify(request)),prefix=Buffer.alloc(8);
  prefix.writeUInt32LE(json.length);prefix.writeUInt32LE(source.length,4);
  const run=spawnSync(helper.executable,[],{input:Buffer.concat([prefix,json,source]),windowsHide:true,
    timeout:120_000,maxBuffer:maxOutputBytes+4*(maxJsonBytes+8)});
  assert.ifError(run.error);assert.equal(run.signal,null);assert.equal(run.stderr.length,0,run.stderr.toString());
  const frames=parseFrames(run.stdout);assert.ok(frames.length>=2&&frames.length<=4);
  assert.equal(frames[0].header.event,'ready');assert.equal(frames[0].header.pid,run.pid);assert.equal(frames[0].payload.length,0);
  for(const {header,payload}of frames){
    assert.equal(header.protocol,1);assert.equal(header.rendererFingerprint,request.rendererFingerprint);
    if(header.event==='ready')continue;
    assert.equal(header.requestId,request.requestId);assert.equal(header.sourceGeneration,request.sourceGeneration);
    assert.equal(header.sourceSha256,request.source.sha256);assert.equal(header.recipeSha256,request.recipeSha256);
    if(header.event==='processing')assert.equal(payload.length,0);
  }
  for(const item of frames.slice(1,-1))assert.equal(item.header.event,'processing');
  const {header,payload}=frames.at(-1);
  if(header.event==='error'){
    assert.equal(run.status,2);assert.equal(payload.length,0);assert.equal(header.error.code,'decode');
  }else{
    assert.equal(header.event,'ok');assert.equal(run.status,0);
    assert.equal(header.output.byteLength,payload.length);assert.equal(header.output.sha256,sha(payload));
    assert.equal(header.metrics.retainedInputBytes,0);assert.equal(header.metrics.cacheBytes,0);
  }
  return {header,payload,exit:run.status};
}
