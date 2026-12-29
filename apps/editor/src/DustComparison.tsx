import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NativePhotoRenderer } from './nativePhoto';
import { initialNativeSettings, withDust, type DustMark, type NativePoint } from './nativeSettings';
import type { Photo } from './editor';
import { pixelWindow } from './pixelViewport';
import { inspectionPoint, type Raster } from './dustInspection';
import { releaseScratch } from './releaseScratch';
import { RecentDustTiles, takeDustTiles, visibleTile, type DustTile } from './dustTiles';

type Props = {
  photo:Extract<Photo,{engine:'lightcraft'}>;
  marks:DustMark[];
  candidate:boolean;
};

function pixels(image:Raster) {
  return new ImageData(new Uint8ClampedArray(image.buffer),image.width,image.height);
}

export function DustComparison({photo,marks,candidate}:Props) {
  const left=useRef<HTMLCanvasElement>(null), right=useRef<HTMLCanvasElement>(null);
  const source=photo.original??photo;
  const [base,setBase]=useState<{photo:Props['photo']; raster:Raster; pixels:ImageData; recent:RecentDustTiles}>();
  const original=base?.photo===photo?base:undefined;
  const [result,setResult]=useState<{base:typeof original; marks:DustMark[]; tiles:DustTile[]}>();
  const [failed,setFailed]=useState(false);
  const [pan,setPan]=useState({x:0,y:0});
  const current=useRef<NativePoint>(pan);
  const drag=useRef<{id:number; x:number; y:number} | null>(null);
  const focus=marks.at(-1);
  const edge=Math.max(source.width,source.height);
  const output=result?.marks===marks && result.base===original?result.tiles:undefined;
  const ready=!!original && (!marks.length || !!output);

  // A candidate change must not cancel or restart the original render.
  useEffect(()=>{
    let live=true;
    let owned:ArrayBuffer|undefined;
    const renderer=new NativePhotoRenderer();
    setFailed(false);
    renderer.output(photo,initialNativeSettings(),'preview',edge,undefined,true).then(frame=>{
      if(!live){releaseScratch(frame.buffer);return;}
      owned=frame.buffer;
      if(frame.width!==source.width || frame.height!==source.height)throw Error('원본 크기 불일치');
      setBase({photo,raster:frame,pixels:pixels(frame),recent:new RecentDustTiles()});
    }).catch(()=>{if(live)setFailed(true);}).finally(()=>renderer.stop());
    return ()=>{live=false;renderer.stop();if(owned)releaseScratch(owned);};
  },[photo,edge,source.width,source.height]);

  useEffect(()=>{
    setResult(undefined);
    if(!original)return;
    setFailed(false);
    if(!marks.length)return;
    const cached=original.recent.get(marks);
    if(cached){
      setResult({base:original,marks,tiles:cached});
      return;
    }
    let live=true;
    let owned:DustTile[]=[];
    const renderer=new NativePhotoRenderer();
    const load=async()=>{
      const frame=await renderer.output(photo,withDust(initialNativeSettings(),marks),'preview',edge,undefined,true);
      if(!live){releaseScratch(frame.buffer);return;}
      const tiles=takeDustTiles(original.raster,frame);
      if(!original.recent.remember(marks,tiles))owned=tiles;
      setResult({base:original,marks,tiles});
    };
    load().catch(()=>{if(live)setFailed(true);}).finally(()=>renderer.stop());
    return ()=>{
      live=false;renderer.stop();
      for(const tile of owned)releaseScratch(tile.buffer);
    };
  },[photo,marks,edge,original]);

  useLayoutEffect(()=>{
    drag.current=null;
    const p=inspectionPoint(focus,source.width,source.height);
    setPan({x:(.5-p.x)*source.width,y:(.5-p.y)*source.height});
  },[focus,source]);

  useLayoutEffect(()=>{
    const a=left.current!, b=right.current!;
    function paint() {
      const width=Math.max(1,Math.round(a.clientWidth*window.devicePixelRatio));
      const height=Math.max(1,Math.round(a.clientHeight*window.devicePixelRatio));
      const windowRect=pixelWindow(source.width,source.height,width,height,pan);
      current.current=windowRect;
      for(const canvas of [a,b]){
        if(canvas.width!==width)canvas.width=width;
        if(canvas.height!==height)canvas.height=height;
        const ctx=canvas.getContext('2d')!;
        ctx.clearRect(0,0,width,height);
        if(!original || (canvas===b && !ready))continue;
        ctx.putImageData(original.pixels,windowRect.offsetX,windowRect.offsetY,
          windowRect.sourceX,windowRect.sourceY,windowRect.width,windowRect.height);
        if(canvas===b && output)for(const tile of output){
          const rect=visibleTile(tile,windowRect);
          if(rect)ctx.putImageData(pixels(tile),windowRect.offsetX+tile.x,windowRect.offsetY+tile.y,
            rect.x,rect.y,rect.w,rect.h);
        }
      }
    }
    const observer=new ResizeObserver(paint);
    observer.observe(a);
    window.addEventListener('resize',paint);
    paint();
    return ()=>{observer.disconnect();window.removeEventListener('resize',paint);};
  },[source,original,output,ready,pan]);

  return <div className="dust-compare" aria-label="원본 크기 비교" onPointerDown={e=>{
    if(e.button!==0 || !e.isPrimary)return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={id:e.pointerId,x:e.clientX,y:e.clientY};
  }} onPointerMove={e=>{
    const d=drag.current;
    if(!d || d.id!==e.pointerId)return;
    const scale=window.devicePixelRatio;
    setPan({x:current.current.x+(e.clientX-d.x)*scale,y:current.current.y+(e.clientY-d.y)*scale});
    d.x=e.clientX;d.y=e.clientY;
  }} onLostPointerCapture={()=>{drag.current=null;}}>
    <div><canvas ref={left} aria-label="원본 100%"/><span>원본 · 100%</span></div>
    <div><canvas ref={right} aria-label="복원 100%"/><span>{candidate?'후보 포함':'승인 결과'} · 100%</span></div>
    {(failed || !ready) && <p role="status">{failed?'원본 크기 비교를 열지 못했습니다.':'원본 크기로 불러오는 중…'}</p>}
  </div>;
}
