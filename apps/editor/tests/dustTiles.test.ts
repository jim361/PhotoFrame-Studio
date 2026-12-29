import assert from 'node:assert/strict';
import test from 'node:test';
import { pixelWindow } from '../src/pixelViewport.ts';
import { RecentDustTiles, takeDustTiles, visibleTile, type DustTile } from '../src/dustTiles.ts';
import type { Raster } from '../src/dustInspection.ts';

function renderWindow(base:Raster, tiles:DustTile[], view:ReturnType<typeof pixelWindow>){
  const out=new Uint32Array(view.width*view.height);
  for(const tile of [{...base,x:0,y:0},...tiles]){
    const part=visibleTile(tile,view);
    if(!part)continue;
    const px=new Uint32Array(tile.buffer);
    for(let row=part.y;row<part.y+part.h;row++){
      const pos=row*tile.width+part.x;
      out.set(px.subarray(pos,pos+part.w),
        (tile.y+row-view.sourceY)*view.width+tile.x+part.x-view.sourceX);
    }
  }
  return out;
}

test('sparse comparison preserves all channels across seams, edges and panned viewports',()=>{
  const width=1027,height=769;
  const raw=Uint32Array.from({length:width*height},(_,i)=>i*137);
  const base={width,height,buffer:raw.buffer};
  const changed=raw.slice();
  for(const [x,y] of [[0,0],[127,127],[128,127],[128,128],[495,355],[width-1,height-1]]){
    changed[y*width+x]^=0xff000000;
  }
  const scratch=changed.slice();
  const tiles=takeDustTiles(base,{...base,buffer:scratch.buffer});
  assert.equal(tiles.length,5);
  assert.ok(tiles.reduce((n,t)=>n+t.buffer.byteLength,0)<raw.byteLength/8);
  if('transfer' in ArrayBuffer.prototype)assert.equal(scratch.byteLength,0);
  for(const [w,h,x,y] of [[2000,1000,0,0],[135,97,0,0],[129,129,700,700],[165,1000,-700,-500],[221,156,363,261]]){
    const view=pixelWindow(width,height,w,h,{x,y});
    const actual=renderWindow(base,tiles,view);
    for(let j=0;j<view.height;j++){
      const src=(view.sourceY+j)*width+view.sourceX;
      assert.deepEqual(actual.subarray(j*view.width,(j+1)*view.width),changed.subarray(src,src+view.width));
    }
  }
  assert.equal(raw.byteLength,width*height*4);
  assert.equal(raw[0],0);
});

test('identical results retain no tiles and do not detach shared pixels',()=>{
  const frame={width:1024,height:512,buffer:new ArrayBuffer(1024*512*4)};
  assert.deepEqual(takeDustTiles(frame,frame),[]);
  assert.deepEqual(takeDustTiles(frame,{...frame,buffer:frame.buffer.slice(0)}),[]);
  assert.equal(frame.buffer.byteLength,1024*512*4);
});

test('candidate revisit requires the same original and repair sequence and respects both cache limits',()=>{
  const recent=new RecentDustTiles();
  const a={x:.2,y:.7,radius:.01}, b={...a,y:.5};
  const t={x:0,y:0,width:128,height:128,buffer:new ArrayBuffer(128*128*4)};
  assert.ok(recent.remember([a,b],[t]));
  assert.equal(recent.get([b,a]),undefined);
  assert.equal(recent.get([a,{...b,radius:.02}]),undefined);
  assert.ok(recent.remember([a],[]));
  assert.equal(recent.remember([b],Array(17).fill(t)),false);
  assert.equal(recent.get([{...a},b])?.[0],t);
  assert.equal(new RecentDustTiles().get([a,b]),undefined);
  assert.ok(recent.remember([b],[t]));
  assert.equal(recent.get([a,b]),undefined);
  assert.deepEqual(recent.get([a]),[]);
});

test('dense results keep the verified buffer, with no second full-size copy',()=>{
  const base={width:320,height:300,buffer:new ArrayBuffer(320*300*4)};
  const buffer=new Uint32Array(320*300).fill(0xabcdef12).buffer;
  const tiles=takeDustTiles(base,{...base,buffer});
  assert.equal(tiles.length,1);
  assert.equal(tiles[0].buffer,buffer);
  assert.deepEqual(visibleTile(tiles[0],{sourceX:317,sourceY:290,width:20,height:12}),{x:317,y:290,w:3,h:10});
  assert.equal(visibleTile(tiles[0],{sourceX:320,sourceY:0,width:1,height:1}),undefined);
  assert.throws(()=>takeDustTiles(base,{...base,width:300,height:320}));
  assert.throws(()=>takeDustTiles(base,{...base,buffer:new ArrayBuffer(100)}));
});
