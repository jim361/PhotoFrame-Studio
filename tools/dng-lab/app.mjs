const $ = id => document.getElementById(id);
const worker = new Worker('/worker.mjs', {type:'module'});
let sequence=0, currentName='', pendingName='', loaded=false, busy=false, baselineExposure=0, asShotWhiteBalance;
const report = (text, error=false) => { $('status').textContent=text; $('status').classList.toggle('error',error); };
function lock(value) {
  busy=value;
  $('file').disabled=value;
  $('sample').disabled=value;
  $('controls').disabled=value || !loaded;
  const custom=$('mode').value==='custom';
  $('temperature').disabled=!custom;
  $('tint').disabled=!custom;
  $('baseline').disabled=value || !loaded || Math.abs(baselineExposure)>5;
}
function request(kind, extra={}) {
  if(busy) return;
  lock(true);
  report(kind==='load'?'원본을 검사하고 전체 센서값에서 현상 중…':kind==='export'?'16비트 PNG 생성 중…':'보정 적용 중…');
  const data={id:++sequence,kind,...extra};
  worker.postMessage(data,data.buffer?[data.buffer]:[]);
}
function parameters() {
  const exposure=Number($('exposure').value);
  if (!Number.isFinite(exposure) || exposure < -5 || exposure > 5) throw new Error('노출은 -5~5 EV 범위여야 합니다.');
  let wb={mode:'as-shot'};
  if($('mode').value==='custom') {
    const temperature=Number($('temperature').value), tint=Number($('tint').value);
    if(!Number.isFinite(temperature) || !Number.isFinite(tint) || temperature<2000 || temperature>50000 || tint< -150 || tint>150) throw new Error('화이트밸런스 범위를 확인하세요.');
    wb={mode:'custom',temperature,tint};
  }
  return {settings:JSON.stringify({format:'photoframe-lightcraft',version:2,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{'light.exposure':exposure}}),wb:JSON.stringify(wb)};
}
$('file').onchange=async()=>{
  const file=$('file').files?.[0]; $('file').value='';
  if(!file || busy) return;
  if(file.size>20*1024*1024){report('20MiB 이하의 검증 DNG를 선택하세요.',true);return;}
  lock(true);
  try {
    const buffer=await file.arrayBuffer(); pendingName=file.name; lock(false); request('load',{buffer});
  } catch(error) {lock(false);report(String(error),true);}
};
$('mode').onchange=()=>{
  if($('mode').value==='as-shot' && asShotWhiteBalance) {
    $('temperature').value=String(asShotWhiteBalance.temperature);
    $('tint').value=String(asShotWhiteBalance.tint);
  }
  lock(busy);
};
$('sample').onclick=async()=>{
  if(busy) return;
  lock(true);report('로컬 공개 검증 사진을 읽는 중…');
  try {
    const response=await fetch('/sample-2433.dng');
    if(!response.ok) throw new Error('공개 검증 사진이 준비되지 않았습니다. DNG_CAMERA_QUALITY 문서의 원본 준비 절차를 확인하세요.');
    const buffer=await response.arrayBuffer();
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!=='0ce97c657f9f1084cc25f313854bd1d1d8579a76f6b6bde2d2f19b5bceede4c4') throw new Error('공개 검증 사진 해시가 다릅니다.');
    pendingName='Blackmagic-2433.dng';lock(false);request('load',{buffer});
  } catch(error){lock(false);report(String(error),true);}
};
$('baseline').onclick=()=>{
  $('exposure').value=String(-baselineExposure);
  try{request('preview',parameters());}catch(error){report(String(error),true);}
};
for(const id of ['render','export']) $(id).onclick=()=>{
  try{request(id==='render'?'preview':'export',parameters());}catch(error){report(String(error),true);}
};
worker.onmessage=({data})=>{
  if(data.id!==sequence) return;
  if(data.error){lock(false);report(`${data.error}${data.retainedPhoto?' · 이전 원본과 미리보기를 유지했습니다.':''}`,true);return;}
  if(data.kind==='load') {
    loaded=true;currentName=pendingName;
    $('mode').value='as-shot';$('exposure').value='0';
    $('temperature').value=String(data.facts.asShot.temperature);
    $('tint').value=String(data.facts.asShot.tint);
    baselineExposure=data.facts.baselineExposure;
    asShotWhiteBalance=data.facts.asShot;
    $('baseline-info').textContent=`파일의 기본 노출 보정: ${baselineExposure>=0?'+':''}${baselineExposure.toFixed(2)} EV. 노출 조절은 이 값에 추가로 적용됩니다.`;
  }
  if(data.kind==='export') {
    const url=URL.createObjectURL(new Blob([data.buffer],{type:'image/png'}));
    const link=document.createElement('a');link.href=url;link.download=currentName.replace(/\.dng$/i,'')+'-dng-lab-16bit.png';
    link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  } else {
    const canvas=$('preview');canvas.width=data.width;canvas.height=data.height;canvas.hidden=false;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer),data.width,data.height),0,0);
  }
  const {buffer,...info}=data;
  $('facts').textContent=JSON.stringify({file:currentName,...info},null,2);
  lock(false);
  report(`${data.kind==='export'?'16비트 PNG 저장 완료':'현상 완료'} · ${data.width}×${data.height} · 원본 해시 유지 · WASM ${(data.memoryBytes/1024/1024).toFixed(1)}MiB`);
};
worker.onerror=()=>{loaded=false;lock(false);report('검증 Worker 실행에 실패했습니다. 산출물을 확인하고 새로고침하세요.',true);};
lock(false);
