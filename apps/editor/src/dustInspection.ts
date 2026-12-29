import { maxScratchRadius } from './nativeSettings.ts';
import type { DustMark, NativePoint } from './nativeSettings.ts';

export type Raster = { width:number; height:number; buffer:ArrayBuffer };
export type RenderDust = (marks:DustMark[], edge:number)=>Promise<Raster>;

// The middle vertex of a curved stroke can be far from the geometric midpoint.
export function inspectionPoint(mark:DustMark | undefined, width:number, height:number):NativePoint {
  if (!mark) return {x:.5, y:.5};
  if (!mark.path) return {x:mark.x,y:mark.y};
  const path = [[mark.x,mark.y],...mark.path];
  const lengths = mark.path.map(([x,y],i)=>Math.hypot((path[i][0]-x)*width,(path[i][1]-y)*height));
  let left = lengths.reduce((s,x)=>s+x,0)/2;
  for (const [i,length] of lengths.entries()) {
    if (length>0 && left<=length) {
      const [x,y]=path[i], [u,v]=path[i+1];
      return {x:x+(u-x)*left/length,y:y+(v-y)*left/length};
    }
    left-=length;
  }
  return {x:mark.x,y:mark.y};
}

// Test only the changed neighbourhood. A cluster of RGB shadow clips on
// previously non-dark pixels is a warning sign, unlike isolated scan grain.
export function newBlackPatch(before:Raster, after:Raster, mark:DustMark) {
  const {width:w,height:h}=before;
  if (after.width!==w || after.height!==h || before.buffer.byteLength!==4*w*h || after.buffer.byteLength!==4*w*h)
    throw Error('복원 확인 이미지 크기가 다릅니다.');
  const a=new Uint8Array(before.buffer), b=new Uint8Array(after.buffer);
  const points=[[mark.x,mark.y],...(mark.path??[])];
  const xx=points.map(([x])=>x*w), yy=points.map(([,y])=>y*h);
  const r=Math.ceil(mark.radius*Math.max(w,h))+2;
  const x0=Math.max(0,Math.floor(Math.min(...xx))-r), x1=Math.min(w,Math.ceil(Math.max(...xx))+r);
  const y0=Math.max(0,Math.floor(Math.min(...yy))-r), y1=Math.min(h,Math.ceil(Math.max(...yy))+r);
  const clipped=(i:number)=> b[i]<=5 && b[i+1]<=5 && b[i+2]<=5 && a[i]>30 && a[i+1]>30 && a[i+2]>30;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++) {
    if(!clipped(4*(y*w+x)))continue;
    let hits=0;
    for(let j=y;j<=Math.min(y+3,y1-1);j++)for(let k=Math.max(x0,x-3);k<=Math.min(x+3,x1-1);k++)
      if(clipped(4*(j*w+k)) && ++hits>=4)return true;
  }
  return false;
}

// Probe both render scales, since the healing source is sampled at output resolution.
// A changed radius is a proposal only. The UI requires a fresh, explicit approval.
export async function checkStroke(marks:DustMark[], stroke:DustMark, edge:number, render:RenderDust) {
  const scales=edge>2048?[2048,edge]:[edge];
  const alternate={...stroke,radius:Math.min(maxScratchRadius,stroke.radius*1.25)};
  let proposed=stroke;
  for (let i=0;i<scales.length;i++) {
    const size=scales[i];
    const before=await render(marks,size);
    if(Math.max(before.width,before.height)!==size)throw Error('원본 크기로 확인할 수 없습니다.');
    const result=await render([...marks,proposed],size);
    if(!newBlackPatch(before,result,proposed))continue;
    if(proposed===alternate || alternate.radius===stroke.radius)return null;
    proposed=alternate;
    i=-1; // Recheck the alternate at both sizes, including the one that passed.
  }
  return proposed;
}
