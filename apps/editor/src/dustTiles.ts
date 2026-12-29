import { releaseScratch } from './releaseScratch.ts';
import type { Raster } from './dustInspection.ts';
import type { DustMark } from './nativeSettings.ts';

export type DustTile = Raster & { x:number; y:number };
type Rect = Omit<DustTile,'buffer'>;
const tileSize=128;

// One comparison dialog, one original. Revisiting a candidate after rejecting
// its neighbour often needs exactly the same ordered list of repairs.
export class RecentDustTiles {
  private readonly recent=new Map<string,DustTile[]>();
  get(marks:DustMark[]){
    return this.recent.get(JSON.stringify(marks));
  }
  remember(marks:DustMark[],tiles:DustTile[]){
    if(tiles.reduce((n,t)=>n+t.buffer.byteLength,0)>1024*1024)return false;
    if(this.recent.size===2)this.recent.delete(this.recent.keys().next().value!);
    this.recent.set(JSON.stringify(marks),tiles);
    return true;
  }
}

// A windowed heal can pick a different source patch. Use the verified full render,
// then keep only the tiles that differ, including changes outside the mark radius.
export function takeDustTiles(original:Raster, result:Raster):DustTile[] {
  const {width,height,buffer}=result;
  if(width!==original.width || height!==original.height || buffer.byteLength!==width*height*4 ||
    original.buffer.byteLength!==buffer.byteLength)throw Error('복원 확인 이미지 크기가 다릅니다.');
  if(original.buffer===buffer)return [];
  const left=new Uint32Array(original.buffer), right=new Uint32Array(buffer);
  const changed:Rect[]=[];
  let area=0;
  for(let y=0;y<height;y+=tileSize){
    const h=Math.min(tileSize,height-y);
    for(let x=0;x<width;x+=tileSize){
      const w=Math.min(tileSize,width-x);
      let differs=false;
      for(let row=0;row<h && !differs;row++){
        const start=(y+row)*width+x;
        for(let i=start;i<start+w;i++){
          if(left[i]!==right[i]){ differs=true;break; }
        }
      }
      if(!differs)continue;
      area+=w*h;
      // Dense changes are cheaper to keep in place than to duplicate in tiles.
      if(area>width*height/4)return [{x:0,y:0,width,height,buffer}];
      changed.push({x,y,width:w,height:h});
    }
  }
  const tiles=changed.map(rect=>{
    const pixels=new Uint32Array(rect.width*rect.height);
    for(let row=0;row<rect.height;row++){
      const start=(rect.y+row)*width+rect.x;
      pixels.set(right.subarray(start,start+rect.width),row*rect.width);
    }
    return {...rect,buffer:pixels.buffer};
  });
  releaseScratch(buffer);
  return tiles;
}

// Canvas coordinates are device pixels. Clip on all sides, including centered
// photos smaller than one of the panes. No resampling or alpha blending.
export function visibleTile(tile:Rect, view:{sourceX:number;sourceY:number;width:number;height:number}){
  const x=Math.max(0,view.sourceX-tile.x), y=Math.max(0,view.sourceY-tile.y);
  const w=Math.min(tile.width,view.sourceX+view.width-tile.x)-x;
  const h=Math.min(tile.height,view.sourceY+view.height-tile.y)-y;
  if(w>0 && h>0)return {x,y,w,h};
}
