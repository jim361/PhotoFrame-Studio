import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { addCandidates, scratchAt } from '../src/dustSelection.ts';
import { initialNativeSettings, withDust, nativeColorRecipe, applyNativeColorRecipe,
  neutralNativeSettings, serializeNativeSettings, setNativeControl } from '../src/nativeSettings.ts';
import type { DustMark } from '../src/nativeSettings.ts';
import { rotateNative } from '../src/nativeComposition.ts';
import init, { detect_scratches, visualize_spots, LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { scratchFixture } from '../../../packages/lightcraft-bridge/tests/scratch-fixture.mjs';

const dot={x:.1,y:.25,radius:.01};
const line=scratchAt([dot,{x:.2,y:.3}],.002);
test('흠집이 있는 사진만 v8을 사용하며 점과 곡선은 색상 프리셋에 섞이지 않는다',()=>{
  const base=initialNativeSettings(), dots=withDust(base,[dot]);
  const path=structuredClone(line);
  const fixed=withDust(dots,[dot,path]);
  path.path![0][0]=.8;
  assert.equal(fixed.version,8);
  assert.deepEqual(JSON.parse(serializeNativeSettings(fixed)).dust,[dot,line]);
  assert.deepEqual(withDust(fixed,[dot]),dots);
  assert.equal(withDust(fixed,[]).version,6);
  assert.equal(neutralNativeSettings(fixed).dust,undefined);
  const look=nativeColorRecipe(setNativeControl(fixed,'light.exposure',1));
  assert.equal(look.dust,undefined);
  assert.deepEqual(applyNativeColorRecipe(rotateNative(fixed),look).dust,[dot,line]);
  assert.throws(()=>serializeNativeSettings({...fixed,version:7}));
  assert.throws(()=>serializeNativeSettings({...dots,version:8}));
  for (const path of [[],[[.1,.25]],[[.4]],[[2,.3]],[[.2,.1,0]],null,Array(65).fill([.3,.2])])
    assert.throws(()=>withDust(base,[{...line,path} as DustMark]));
  assert.throws(()=>withDust(base,[{...line,radius:.015}]));
  assert.throws(()=>withDust(base,Array(21).fill(line)));
  assert.throws(()=>withDust(base,[{...line,path:[[1,1],[0,0],[1,1],[0,0]]}]));
});
test('자유선은 끝점을 보존하고 같은 선을 반대로 찾아도 한 번만 추가한다',()=>{
  const curved=scratchAt(Array.from({length:301},(_,i)=>({x:i/300,y:.5+.1*Math.cos(i/45)})),.025);
  assert.equal(curved.radius,.012);
  assert.equal(curved.path!.length,64);
  assert.equal(curved.path!.at(-1)![0],1);
  const reversed=scratchAt([{x:.2,y:.3},dot],.002);
  assert.deepEqual(addCandidates([dot],[line,reversed,curved,curved],1600,1000),[dot,line,curved]);
  assert.equal(addCandidates(Array(20).fill(line),[curved,dot],1600,1000).length,21);
});

await init({module_or_path:readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm',import.meta.url))});
const {w,h,data,png}=scratchFixture();
test('강조 감도는 밝고 어두운 먼지를 보여주며 원본 버퍼를 바꾸지 않는다',()=>{
  const original=data.slice();
  const mask=visualize_spots(w,h,data,50);
  for(const [x,y,v] of [[338,527,255],[1110,161,255],[42,42,0]]) {
    const i=4*(y*w+x);
    assert.deepEqual(Array.from(mask.slice(i,i+4)),[v,v,v,255]);
  }
  const count=(s:number)=>visualize_spots(w,h,data,s).reduce((n,v,i)=>n+Number(i%4===0&&v===255),0);
  assert.ok(count(98)>count(10));
  assert.deepEqual(data,original);
  assert.throws(()=>visualize_spots(w,h,data,101));
  assert.throws(()=>detect_scratches(2049,1,data,50,false));
});
test('필름 흠집 두 종류와 굽은 섬유를 복원하고 90도 회전해도 같은 위치를 처리한다',()=>{
  const photo=new LightCraftPhoto(png);
  const base=initialNativeSettings();
  const render=(s:typeof base)=>photo.render_settings(serializeNativeSettings(s),w,w).take_rgba();
  try {
    const original=render(base);
    const scan=(bright:boolean):DustMark[]=>JSON.parse(detect_scratches(w,h,original,50,bright));
    const dark=scan(false),bright=scan(true);
    assert.equal(dark.length,2);
    assert.equal(bright.length,1);
    const lines=[...dark,...bright];
    assert.ok(lines.every(m=>m.path?.length && m.path.length<=64));
    const fixed=withDust(base,lines);
    const result=render(fixed),rotated=render(rotateNative(fixed));
    for (const [x,y] of [[420,221],[1200,656],[320,761]]) {
      const i=4*(y*w+x)+1, j=4*(x*h+h-1-y)+1;
      assert.ok(Math.abs(result[i]-original[i])>35,JSON.stringify({x,y,before:original[i],after:result[i]}));
      assert.ok(Math.abs(result[i]-140)<16);
      assert.ok(Math.abs(result[i]-rotated[j])<12);
    }
    assert.deepEqual(result.subarray(0,w*4),original.subarray(0,w*4));
    assert.deepEqual(render(withDust(fixed,[])),original);
  } finally {photo.free();}
});

test('끝점이 같은 굽은 섬유와 직선을 구분하고 역방향·추가 표본·겹친 점은 합친다',()=>{
  const curve=(JSON.parse(detect_scratches(w,h,data,50,false)) as DustMark[]).find(m=>m.y>.5)!;
  const [x,y]=curve.path!.at(-1)!;
  const chord=scratchAt([curve,{x,y}],curve.radius);
  const reverse=scratchAt([{x,y},{x,y},{x:(x+curve.x)/2,y:(y+curve.y)/2},curve],curve.radius);
  assert.deepEqual(addCandidates([chord],[curve,reverse],w,h),[chord,curve]);
  assert.deepEqual(addCandidates([curve],[chord,curve],w,h),[curve,chord]);
});
