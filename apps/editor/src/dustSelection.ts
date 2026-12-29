import { dustLimit, scratchLimit, scratchLengthLimit, strokeLength, maxScratchRadius } from './nativeSettings.ts';
import type { DustMark, NativePoint } from './nativeSettings';

export function canAddStroke(marks: DustMark[], mark: DustMark) {
  const length = strokeLength(mark);
  return length >= .0001 && marks.filter(m => m.path).length < scratchLimit
    && marks.reduce((sum, m) => sum + strokeLength(m), length) <= scratchLengthLimit + 1e-9;
}

export function addCandidates(current: DustMark[], found: DustMark[], width: number, height: number) {
  return mergeCandidates(current, found, width, height).marks;
}

// Compare the full centre lines in image pixels. Reversed and differently
// sampled traces can describe the same defect even if their vertex counts differ.
function sameStroke(a:DustMark, b:DustMark, width:number, height:number, radius:number) {
  const points = (m:DustMark) => [[m.x,m.y],...m.path!].map(([x,y])=>({x:x*width,y:y*height}));
  const left=points(a), right=points(b);
  const near=(p:NativePoint,q:NativePoint)=>Math.hypot(p.x-q.x,p.y-q.y)<=radius;
  if (!(near(left[0],right[0]) && near(left.at(-1)!,right.at(-1)!) ||
        near(left[0],right.at(-1)!) && near(left.at(-1)!,right[0]))) return false;
  function follows(path:NativePoint[], other:NativePoint[]) {
    return path.every(p=>other.some((end,i)=>{
      if (!i) return false;
      const start=other[i-1], dx=end.x-start.x, dy=end.y-start.y;
      const length2=dx*dx+dy*dy;
      const t=length2 ? Math.max(0,Math.min(1,((p.x-start.x)*dx+(p.y-start.y)*dy)/length2)) : 0;
      return near(p,{x:start.x+dx*t,y:start.y+dy*t});
    }));
  }
  return follows(left,right) && follows(right,left);
}

export function isDuplicateMark(marks: DustMark[], mark: DustMark, width: number, height: number): boolean {
  const long = Math.max(width, height);
  return marks.some(m => {
    const r = Math.max(m.radius, mark.radius)*long;
    if (mark.path && m.path) return sameStroke(m,mark,width,height,r);
    return !mark.path && !m.path && Math.hypot((m.x-mark.x)*width,(m.y-mark.y)*height)<=r;
  });
}

export function mergeCandidates(current: DustMark[], found: DustMark[], width: number, height: number) {
  let capped = false;
  const list = current.slice();
  for (const mark of found) {
    if (list.length >= dustLimit) break;
    if (isDuplicateMark(list, mark, width, height)) continue;
    if (mark.path && !canAddStroke(list, mark)) { capped = true; continue; }
    list.push(mark);
  }
  return {marks:list, capped};
}

export function markAt(x: number, y: number, width: number, height: number, radius: number): DustMark {
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  return { x: clamp(x / width), y: clamp(y / height), radius: Math.min(.025, Math.max(.0005, radius)) };
}

export function scratchAt(points: NativePoint[], radius: number): DustMark {
  const first = points[0];
  const count = Math.min(64,points.length-1);
  const path: [number,number][] = Array.from({length:count},(_, i) => {
    const p = points[Math.round((i+1)*(points.length-1)/count)];
    return [p.x,p.y];
  });
  return {x:first.x, y:first.y, radius:Math.max(.0005,Math.min(maxScratchRadius,radius)),path};
}
