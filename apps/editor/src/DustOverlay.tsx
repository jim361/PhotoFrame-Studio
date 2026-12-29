import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { DustMark, NativePoint } from './nativeSettings';
import { markAt, scratchAt } from './dustSelection';

export type DrawMode = 'dot' | 'straight' | 'freehand';

type Props = {
  width:number; height:number; scale:number; radius:number;
  marks:DustMark[]; mode:DrawMode; disabled:boolean;
  remove:(index:number)=>void; add:(mark:DustMark)=>void;
};

export function DustOverlay({width,height,scale,radius,marks,mode,disabled,remove,add}: Props) {
  const drag = useRef<{id:number; points:NativePoint[]} | null>(null);
  const [stroke,setStroke] = useState<DustMark>();
  const long = Math.max(width,height);
  const drawing = mode !== 'dot' && !disabled;
  function point(e:PointerEvent<SVGSVGElement>) {
    const r=e.currentTarget.getBoundingClientRect();
    const {x,y}=markAt(e.clientX-r.left,e.clientY-r.top,r.width,r.height,radius);
    return {x,y};
  }
  function cancel() {
    drag.current=null;
    setStroke(undefined);
  }
  function extend(e:PointerEvent<SVGSVGElement>, finish=false) {
    const d=drag.current;
    if (!d || d.id!==e.pointerId) return;
    if (!drawing) {cancel();return;}
    const p=point(e), prev=d.points.at(-1)!;
    if (!finish && Math.hypot((prev.x-p.x)*width,(prev.y-p.y)*height)<.8) return;
    if (mode==='straight') d.points.length=1;
    d.points.push(p);
    if (d.points.length>1025) d.points=d.points.filter((_,i)=>i%2===0);
    const mark=scratchAt(d.points,radius);
    if (!finish) {setStroke(mark);return;}
    cancel();
    add(mark);
  }
  function path(m:DustMark) {
    return [[m.x,m.y],...m.path!].map(([x,y]) => x*width+','+y*height).join(' ');
  }
  return <>
    <svg className="dust-lines" data-drawing={drawing} viewBox={'0 0 '+width+' '+height}
      preserveAspectRatio="none" onPointerDown={e=>{
        if (!drawing || e.button!==0 || !e.isPrimary || drag.current || e.target!==e.currentTarget) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current={id:e.pointerId,points:[point(e)]};
      }}
      onPointerMove={e=>extend(e)} onPointerUp={e=>extend(e,true)}
      onLostPointerCapture={cancel} onPointerCancel={cancel}>
      {marks.map((m,i)=>m.path && <g key={i} className="dust-stroke" role="button"
        aria-label={(i+1)+'번 흠집 제외'} tabIndex={disabled?-1:0}
        onClick={()=>{if (!disabled) remove(i);}}
        onKeyDown={e=>{if (!disabled && (e.key==='Enter'||e.key===' ')){e.preventDefault();remove(i);}}}>
        <title>클릭해 제외</title>
        <polyline points={path(m)} strokeWidth={Math.max(10/scale,m.radius*2*long)} className="dust-hit"/>
        <polyline points={path(m)} strokeWidth={2*m.radius*long} className="dust-band"/>
        <polyline points={path(m)} vectorEffect="non-scaling-stroke" className="dust-trace"/>
      </g>)}
      {stroke && <polyline points={path(stroke)} strokeWidth={2*stroke.radius*long} className="dust-drawing"/>}
    </svg>
    {marks.map((m,index)=>!m.path && <button type="button" key={index}
      aria-label={(index+1)+'번 지점 제외'} title="클릭해 제외" className="dust-mark" disabled={disabled}
      style={{left:m.x*100+'%',top:m.y*100+'%',width:m.radius*long*scale*2,height:m.radius*long*scale*2}}
      onClick={()=>remove(index)}/>)}
  </>;
}
