import { useRef } from 'react';
import type { Edit } from './editor';
export default function MaskOverlay({ edit, update }: { edit: Edit; update: (patch: Partial<Edit>) => void }) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; pointer: number; dx: number; dy: number } | null>(null);
  return <div className="mask-overlay" ref={area}>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{edit.masks?.map(mask => mask.shape === 'radial'
      ? <ellipse key={mask.id} cx={mask.x * 100} cy={mask.y * 100} rx={mask.radiusX * 100} ry={mask.radiusY * 100} transform={`rotate(${mask.angle} ${mask.x * 100} ${mask.y * 100})`} fill="#ffb85c10" stroke="#ffcc80" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      : <line key={mask.id} x1={mask.x * 100} x2={mask.x * 100} y1="-100" y2="200" transform={`rotate(${mask.angle} ${mask.x * 100} ${mask.y * 100})`} stroke="#ffcc80" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}</svg>
    {edit.masks?.map((mask, index) => <button key={mask.id} className="mask-handle" aria-label={`마스크 ${index + 1} 중심 이동`} style={{ left: `${mask.x * 100}%`, top: `${mask.y * 100}%` }}
      onPointerDown={event => {
        event.stopPropagation(); if (!event.isPrimary || event.button !== 0 || !area.current) return;
        const r = area.current.getBoundingClientRect();
        drag.current = { id: mask.id, pointer: event.pointerId, dx: mask.x - (event.clientX - r.x) / r.width, dy: mask.y - (event.clientY - r.y) / r.height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={event => {
        event.stopPropagation(); const current = drag.current; if (!current || current.pointer !== event.pointerId || !area.current) return;
        const r = area.current.getBoundingClientRect(), clamp = (v: number) => Math.max(0, Math.min(1, v));
        update({ masks: edit.masks?.map(m => m.id === current.id ? { ...m, x: clamp((event.clientX - r.x) / r.width + current.dx), y: clamp((event.clientY - r.y) / r.height + current.dy) } : m) });
      }} onPointerUp={event => { event.stopPropagation(); drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={event => {
        const delta = event.shiftKey ? 0.1 : 0.01;
        if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const x = Math.max(0, Math.min(1, mask.x + (event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0)));
        const y = Math.max(0, Math.min(1, mask.y + (event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0)));
        update({ masks: edit.masks?.map(m => m.id === mask.id ? { ...m, x, y } : m) });
      }}><span>{index + 1}</span></button>)}
  </div>;
}
