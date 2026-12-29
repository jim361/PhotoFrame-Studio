import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkStroke, inspectionPoint, newBlackPatch } from '../src/dustInspection.ts';
import { maxScratchRadius, type DustMark } from '../src/nativeSettings.ts';

const stroke:DustMark={x:.35,y:.5,path:[[.5,.5],[.65,.5]],radius:.005};
function raster(w:number,black=0) {
  const p=new Uint8Array(w*10*4).fill(140);
  for(let i=0;i<black;i++)p.fill(0,4*(w*5+Math.floor(w/2)-1+i),4*(w*5+Math.floor(w/2)+i)-1);
  return {width:w,height:10,buffer:p.buffer};
}

test('검은 영역은 원래 어두운 부분과 한두 픽셀의 입자를 제외한다',()=>{
  assert.equal(newBlackPatch(raster(100),raster(100,3),stroke),false);
  assert.equal(newBlackPatch(raster(100),raster(100,4),stroke),true);
  assert.equal(newBlackPatch(raster(100,4),raster(100,4),stroke),false);
  assert.equal(newBlackPatch(raster(100),raster(100,4),{x:.1,y:.5,radius:.005}),false);
  assert.throws(()=>newBlackPatch(raster(100),raster(99),stroke));
});

test('원본에서만 생기는 검은 얼룩도 재검사하고 기존 경로와 반경은 유지한다',async()=>{
  const sizes:number[]=[];
  const prior={x:.25,y:.7,radius:.007};
  const result=await checkStroke([prior],stroke,3000,async(draft,w)=>{
    assert.equal(draft[0],prior);
    if(draft.length===2)sizes.push(w);
    return raster(w,draft[1]===stroke && w===3000?6:0);
  });
  assert.deepEqual(sizes,[2048,3000,2048,3000]);
  assert.deepEqual(result,{...stroke,radius:.00625});
  assert.equal(stroke.radius,.005);
});

test('두 반경에서 이상이 계속되면 거부하고 깨끗한 결과는 그대로 쓴다',async()=>{
  for(const radius of [stroke.radius,maxScratchRadius]) {
    const mark={...stroke,radius};
    assert.equal(await checkStroke([],mark,100,async(m,w)=>raster(w,m.length?4:0)),null);
    assert.equal(await checkStroke([],mark,100,async(_,w)=>raster(w)),mark);
  }
  await assert.rejects(checkStroke([],stroke,3000,async()=>raster(100)));
});

test('원본 비교는 가로세로 비율과 꺾인 선의 실제 길이를 사용한다',()=>{
  assert.deepEqual(inspectionPoint(undefined,100,200),{x:.5,y:.5});
  assert.deepEqual(inspectionPoint({x:.2,y:.7,radius:.01},100,200),{x:.2,y:.7});
  assert.deepEqual(inspectionPoint({x:0,y:0,radius:.01,path:[[0,0],[1,0],[1,1]]},200,100),{x:.75,y:0});
});
