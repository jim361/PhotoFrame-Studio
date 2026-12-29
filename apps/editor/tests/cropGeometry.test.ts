import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, { level_preview, LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { rgbPng } from '../../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';
import { compositionOf, cropToRatio, nativeToOutput, orientedSize, validNativeCrop, withAngle, withComposition, withPerspective } from '../src/nativeComposition.ts';
import { cropSource, cropTransform, displayRect, dragCrop, lineAngle } from '../src/cropGeometry.ts';
import { initialNativeSettings, serializeNativeSettings, withDust } from '../src/nativeSettings.ts';

const source = { width:1200, height:800 };
const seed = initialNativeSettings(), full = compositionOf(seed);
const near = (x:number,y:number,epsilon=1e-8) => assert.ok(Math.abs(x-y)<=epsilon, [x,y].join(' ≠ '));

test('사진 위 크롭은 반전 축을 따라 움직이고 고정된 모서리와 비율을 유지한다', () => {
  for (const flipX of [false,true]) for (const flipY of [false,true]) {
    const start = withComposition(seed, {...full,flipX,flipY});
    const cropped = dragCrop(start,source,'nw',{x:.12,y:.24},false);
    const c = compositionOf(cropped), r = displayRect(c.crop,c);
    near(r.x0,.12); near(r.y0,.24); near(r.x1,1); near(r.y1,1);
    const moved = compositionOf(dragCrop(cropped,source,'move',{x:-.04,y:-.16},false));
    const box = displayRect(moved.crop,moved);
    near(box.x0,.08); near(box.x1,.96); near(box.y0,.08); near(box.y1,.84);
    const square = cropToRatio(start,1200,800,1);
    for (const grip of ['n','s','e','w','nw','sw','ne','se'] as const) {
      const dx = grip.includes('e') ? -.1 : .1, dy = grip.includes('s') ? -.1 : .1;
      const next = compositionOf(dragCrop(square,source,grip,{x:dx,y:dy},true));
      const t = displayRect(next.crop,next);
      near(1200*(t.x1-t.x0),800*(t.y1-t.y0));
      assert.ok(t.y1-t.y0<1);
      if (grip.includes('e')) near(t.x0,1/6);
      if (grip.includes('w')) near(t.x1,5/6);
      if (grip.includes('s')) near(t.y0,0);
      if (grip.includes('n')) near(t.y1,1);
    }
  }
});

test('두 점 수평은 가로·세로 모두 지원하고 반전과 현재 각도를 반영한다', () => {
  for (const flipX of [false,true]) for (const flipY of [false,true]) {
    const c = {...full, flipX, flipY, angle:3};
    const a = {x:.1,y:.1}, b = {x:.7,y:.1 + .9*Math.tan(Math.PI/36)};
    const target = flipX === flipY ? -2 : 8;
    assert.equal(lineAngle(c,source,a,b),target);
    assert.equal(lineAngle(c,source,b,a),target);
    assert.equal(lineAngle(c,source,a,{x:.1-.4*Math.tan(Math.PI/36),y:.7}),target);
    assert.equal(lineAngle(c,source,a,a),undefined);
  }
});

test('원근과 회전을 적용해도 네 모서리를 사진 안에 두고 원본 먼지와 보정을 유지한다', () => {
  const original = withDust(seed,[{x:.35,y:.8,radius:.004}]);
  for (const rotation of [0,90,180,270] as const) {
    const size = orientedSize(withComposition(original,{...full,rotation}),1200,800);
    const rotated = withComposition(original,{...full,rotation,flipX:true});
    const projected = withPerspective(rotated,{horizontal:10,vertical:-20},1200,800);
    for (const angle of [-45,-5,0,25,45]) {
      const angled = withAngle(projected,angle,1200,800);
      const uncropped = cropSource(angled);
      assert.deepEqual(uncropped.dust,original.dust);
      assert.deepEqual(compositionOf(uncropped),{...full,rotation});
      for (const grip of ['move','nw','sw','se','ne','e','n','w','s'] as const) {
        const result = dragCrop(angled,source,grip,{x:.94,y:-.79},true);
        assert.ok(validNativeCrop(compositionOf(result),size));
        assert.deepEqual(result.dust,original.dust);
        serializeNativeSettings(result);
      }
    }
  }
});

test('자르기 미리보기의 CSS 좌표가 엔진의 투영·회전·반전과 일치한다',()=>{
  const c = {...full,angle:-7,flipX:true,perspective:{horizontal:11,vertical:-18}};
  const transform = cropTransform(c,1200);
  const m = transform.split('matrix3d(')[1].slice(0,-1).split(',').map(Number);
  for (const p of [{x:.2,y:.2},{x:.6,y:.9},{x:.89,y:.55}]) {
    const x=(p.x-.5)*1200, y=(p.y-.5)*800, a=c.angle*Math.PI/180;
    const d=m[3]*x+m[7]*y+1;
    const actual=nativeToOutput(withComposition(seed,c),p,1200,800);
    near(actual.x,.5-(x*Math.cos(a)-y*Math.sin(a))/d/1200);
    near(actual.y,.5+(x*Math.sin(a)+y*Math.cos(a))/d/800);
  }
});

await init({module_or_path:readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm',import.meta.url))});
test('LightCraft 자동 수평은 근거가 없는 장면과 과도한 기울기를 거르고 실제 출력도 수평이 된다',()=>{
  const w=1000,h=640, pixels=new Uint8Array(w*h*4);
  assert.equal(level_preview(w,h,pixels),undefined);
  assert.throws(()=>level_preview(w-1,h,pixels));
  assert.throws(()=>level_preview(1500,h,pixels));
  for(const deg of [-3.2,2.4,9]){
    const slope=Math.tan(deg*Math.PI/180);
    const shade=(x:number,y:number)=>y<h*.53+(x-w*.5)*slope?210:64;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const i=(y*w+x)*4;
      pixels.fill(shade(x,y),i,i+3); pixels[i+3]=255;
    }
    const angle=level_preview(w,h,pixels);
    if(deg===9){assert.equal(angle,undefined);continue;}
    assert.ok(angle!==undefined); near(angle,-deg,.12);
    const s=withAngle(seed,angle,w,h);
    const photo=new LightCraftPhoto(rgbPng(w,h,8,(x:number,y:number)=>Array(3).fill(shade(x,y))));
    try {
      const output=photo.render_settings(serializeNativeSettings(s),w,h);
      const width=output.width,height=output.height,rgba=output.take_rgba();
      const horizon=(x:number)=>{
        for(let y=0;y<height;y++) if(rgba[(y*width+x)*4]<130)return y;
        throw Error('수평선이 없습니다.');
      };
      assert.ok(horizon(5)>height*.4);
      near(horizon(5),horizon(width-6),2);
      for(const i of [0,width-1,width*(height-1),width*height-1]) assert.ok(rgba[i*4]>45);
    } finally {photo.free();}
  }
});
