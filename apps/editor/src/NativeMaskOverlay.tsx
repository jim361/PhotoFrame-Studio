import { atLeastV2 } from './nativeSettings';
import { useRef } from 'react';
import type { NativeSettings } from './nativeSettings';
import { compositionOf, maskPoint, nativeToOutput, orientedSize, radialOutline } from './nativeComposition';

type Props = { value: NativeSettings; onChange: (value: NativeSettings) => void; width: number; height: number; selected: number | null };
export default function NativeMaskOverlay({ value, onChange, width, height, selected }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; dx: number; dy: number } | null>(null);
  const masks = value.masks ?? [], mask = masks.find(item => item.id === selected) ?? masks[0];
  const size = orientedSize(value, width, height);
  const handles = !mask ? [] : mask.shape.kind === 'radial' ? [{ key: 'center', label: '중심', point: mask.shape.center }]
    : mask.shape.kind === 'linear' ? [{ key: 'start', label: '시작', point: mask.shape.start }, { key: 'end', label: '끝', point: mask.shape.end }] : [];
  function move(key: string, output: { x: number; y: number }) {
    if (!mask || mask.shape.kind === 'brush') return;
    const point = maskPoint(value, { x: Math.max(0, Math.min(1, output.x)), y: Math.max(0, Math.min(1, output.y)) }, width, height);
    const shape = mask.shape;
    const next = shape.kind === 'radial' ? { ...shape, center: point } : { ...shape, [key]: point };
    if (next.kind === 'linear' && Math.hypot((next.start.x - next.end.x) * size.width, (next.start.y - next.end.y) * size.height) < 1 - 1e-9) return;
    onChange({ ...value, version: atLeastV2(value), masks: masks.map(item => item.id === mask.id ? { ...mask, shape: next } : item) });
  }
  return <div className="mask-overlay native-mask-overlay" ref={area}>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{masks.map(item => {
      if (item.shape.kind === 'brush') return null;
      const points = item.shape.kind === 'radial' ? radialOutline(value, item, width, height)
        : [nativeToOutput(value, item.shape.start, width, height), nativeToOutput(value, item.shape.end, width, height)];
      let open = false;
      const path = points.map(point => {
        if (![point.x, point.y].every(Number.isFinite)) { open = false; return ''; }
        const command = open ? 'L' : 'M'; open = true;
        return `${command}${point.x * 100},${point.y * 100}`;
      }).join(' ');
      return <path key={item.id} d={path}
        fill={item.shape.kind === 'radial' ? '#ffb85c10' : 'none'} stroke={item.id === mask?.id ? '#ffcc80' : '#ddd'}
        strokeOpacity={item.enabled ? 1 : .35} strokeWidth="1" vectorEffect="non-scaling-stroke" />;
    })}</svg>
    {handles.map(handle => {
      const point = nativeToOutput(value, handle.point, width, height);
      const eps = compositionOf(value).angle ? 1e-9 : 0;
      if (point.x < -eps || point.x > 1 + eps || point.y < -eps || point.y > 1 + eps) return null;
      return <button key={`${mask.id}-${handle.key}`} className="mask-handle" aria-label={`정밀 마스크 ${handle.label} 이동`}
        style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} onPointerDown={event => {
          event.stopPropagation(); if (!event.isPrimary || event.button !== 0 || !area.current) return;
          const r = area.current.getBoundingClientRect();
          drag.current = { pointer: event.pointerId, dx: point.x - (event.clientX - r.x) / r.width, dy: point.y - (event.clientY - r.y) / r.height };
          event.currentTarget.setPointerCapture(event.pointerId);
        }} onPointerMove={event => {
          event.stopPropagation(); const active = drag.current; if (!active || active.pointer !== event.pointerId || !area.current) return;
          const r = area.current.getBoundingClientRect();
          move(handle.key, { x: (event.clientX - r.x) / r.width + active.dx, y: (event.clientY - r.y) / r.height + active.dy });
        }} onPointerUp={event => { event.stopPropagation(); drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
        onDoubleClick={event => event.stopPropagation()} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation(); const d = event.shiftKey ? .1 : .01;
          move(handle.key, { x: point.x + (event.key === 'ArrowLeft' ? -d : event.key === 'ArrowRight' ? d : 0), y: point.y + (event.key === 'ArrowUp' ? -d : event.key === 'ArrowDown' ? d : 0) });
        }}><span>{handle.key === 'center' ? masks.indexOf(mask) + 1 : handle.key === 'start' ? '시' : '끝'}</span></button>;
    })}
  </div>;
}
