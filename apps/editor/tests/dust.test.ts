import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { addCandidates, markAt } from '../src/dustSelection.ts';
import { initialNativeSettings, withDust, nativeColorRecipe, applyNativeColorRecipe, neutralNativeSettings, serializeNativeSettings, setNativeControl } from '../src/nativeSettings.ts';
import { rotateNative } from '../src/nativeComposition.ts';
import init, { detect_dust, LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const spot = {x:.25,y:.5,radius:.01};
test('먼지는 사진에 남고 색상 복사와 원본 비교에서는 제외한다',()=>{
  const clean=initialNativeSettings();
  const settings=withDust(clean,[spot]);
  const rotated=rotateNative(settings);
  assert.deepEqual(rotated.dust,[spot]);
  const recipe=nativeColorRecipe(setNativeControl(settings,'light.exposure',1));
  assert.equal(recipe.dust,undefined);
  assert.equal(neutralNativeSettings(settings).dust,undefined);
  assert.equal(applyNativeColorRecipe(clean,settings).dust,undefined);
  assert.deepEqual(applyNativeColorRecipe(rotated,recipe).dust,[spot]);
  assert.equal(withDust(settings,[]).dust,undefined);
  assert.equal(clean.version,1);
  assert.deepEqual(JSON.parse(serializeNativeSettings(settings)),settings);
  assert.throws(()=>serializeNativeSettings({...settings,version:6}));
  assert.throws(()=>withDust(clean,[{...spot,x:-1}]));
  assert.throws(()=>withDust(clean,[{...spot,radius:1}]));
  assert.throws(()=>withDust(clean,Array(81).fill(spot)));
});
test('여러 번 찾더라도 같은 지점은 중복으로 넣지 않는다',()=>{
  const other=markAt(200,50,400,200,.01);
  assert.deepEqual(other,{x:.5,y:.25,radius:.01});
  assert.deepEqual(addCandidates([spot],[spot,{...spot,y:.501},other],800,600),[spot,other]);
  assert.equal(addCandidates(Array(80).fill(spot),[other],800,600).length,80);
});
const wasm=readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm',import.meta.url));
await init({module_or_path:wasm});
test('실제 LightCraft가 필름 입자 위의 점과 부드러운 반점을 밝기별로 구분한다',()=>{
  for (const film of [false,true]) {
    const w=1600,h=960;
    const rgba=new Uint8Array(w*h*4);
    let seed=178;
    const rand=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const disk=(cx:number,cy:number,r:number)=>film?Math.max(0,Math.min(1,r+.5-Math.hypot(x-cx,y-cy))):Math.exp(-((x-cx)**2+(y-cy)**2)/72);
      const v=Math.round(124+28*y/h+(rand()+rand()-1)*(film?6:0)-75*disk(200,175,2)-76*disk(595,355,3)+64*disk(750,225,1.5)+65*disk(380,515,2.5));
      rgba.set([v-30,v,v+6,255],(y*w+x)*4);
    }
    for(const bright of [false,true]){
      const found=JSON.parse(detect_dust(w,h,rgba,50,bright,film)) as typeof spot[];
      assert.equal(found.length,2);
      for(const [x,y] of bright?[[750,225],[380,515]]:[[200,175],[595,355]])
        assert.ok(found.some(m=>Math.hypot(m.x*w-x,m.y*h-y)<3));
    }
  }
});
test('미리보기와 16비트 결과를 복원하고 초기화하면 원래 픽셀이 돌아온다',()=>{
  const w=400,h=240;
  const source=rgbPng(w,h,8,(x:number,y:number)=>Array(3).fill(Math.hypot(x-100,y-120)<3?32:190));
  const photo=new LightCraftPhoto(source);
  try {
    const base=initialNativeSettings();
    const marks=withDust(base,[{...spot,radius:.02}]);
    const preview=(s:typeof base)=>photo.render_settings(serializeNativeSettings(s),w,h).take_rgba();
    const before=preview(base),after=preview(marks),index=120*w+100;
    assert.ok(after[index*4]>before[index*4]+80);
    const deep=photo.export_rgb16(serializeNativeSettings(marks),w,'').take_samples();
    assert.ok(deep[index*3]>28000);
    assert.deepEqual(preview(withDust(marks,[])),before);
  } finally {photo.free();}
});
