import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pixelWindow } from './pixelViewport';
import NativeBrushOverlay from './NativeBrushOverlay';
import type { BrushBinding } from './NativeBrushOverlay';
import { detailBrushViewport } from './brushTool';

export default function PixelInspector({ pixels, exit, brush }: { pixels: ImageData | null; exit: () => void; brush?: BrushBinding }) {
  const host = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [view, setView] = useState({ width: 1, height: 1, ratio: devicePixelRatio || 1, left: 0, top: 0 });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const update = () => {
      const size = host.current?.getBoundingClientRect(), ratio = devicePixelRatio || 1;
      if (size) setView({ width: size.width, height: size.height, ratio,
        left: Math.round(size.left * ratio) / ratio - size.left, top: Math.round(size.top * ratio) / ratio - size.top });
    };
    const observer = new ResizeObserver(update); if (host.current) observer.observe(host.current);
    let media: MediaQueryList;
    const dpi = () => { media?.removeEventListener('change', dpi); update(); media = matchMedia(`(resolution: ${devicePixelRatio}dppx)`); media.addEventListener('change', dpi); };
    dpi(); window.addEventListener('resize', update); host.current?.focus();
    return () => { observer.disconnect(); media.removeEventListener('change', dpi); window.removeEventListener('resize', update); };
  }, []);
  const width = Math.max(1, Math.round(view.width * view.ratio)), height = Math.max(1, Math.round(view.height * view.ratio));
  const position = pixels ? pixelWindow(pixels.width, pixels.height, width, height, pan) : null;
  useLayoutEffect(() => {
    const target = canvas.current; if (!target) return;
    target.width = width; target.height = height;
    const context = target.getContext('2d');
    if (pixels && position && context) context.putImageData(pixels, position.offsetX, position.offsetY,
      position.sourceX, position.sourceY, position.width, position.height);
  }, [pixels, width, height, pan]);
  useEffect(() => { const target = canvas.current; return () => { if (target) target.width = target.height = 0; }; }, []);
  function shift(x: number, y: number) {
    if (!pixels) return;
    setPan(current => {
      const at = pixelWindow(pixels.width, pixels.height, width, height, current);
      const next = pixelWindow(pixels.width, pixels.height, width, height, { x: at.x + x, y: at.y + y });
      return { x: next.x, y: next.y };
    });
  }
  return <div className="pixel-inspector" ref={host} tabIndex={0} aria-label="원배율 사진. 드래그 또는 방향키로 이동, Escape로 화면 맞춤"
    onPointerDown={event => { event.stopPropagation(); if (event.button !== 0) return; event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }; }}
    onPointerMove={event => { const previous = drag.current; if (!previous || previous.id !== event.pointerId) return; shift((event.clientX - previous.x) * view.ratio, (event.clientY - previous.y) * view.ratio); drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }; }}
    onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
    onDoubleClick={event => { event.stopPropagation(); exit(); }}
    onKeyDown={event => { const delta = (event.shiftKey ? 128 : 32) * view.ratio;
      if (event.key === 'Escape') { event.preventDefault(); exit(); }
      else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) {
        event.preventDefault(); if (event.key === 'Home') setPan({ x: 0, y: 0 });
        else shift(event.key === 'ArrowLeft' ? delta : event.key === 'ArrowRight' ? -delta : 0, event.key === 'ArrowUp' ? delta : event.key === 'ArrowDown' ? -delta : 0);
      }
    }}>
    <canvas ref={canvas} role="img" aria-label="원배율 보정 사진" style={{ left: view.left, top: view.top, width: width / view.ratio, height: height / view.ratio }} />
    {brush && pixels && position && <NativeBrushOverlay {...brush} viewKey={JSON.stringify([view, position, pixels.width, pixels.height])}
      viewport={element => { const r = element.getBoundingClientRect(); return detailBrushViewport({ left: r.left, top: r.top, width: r.width, height: r.height }, pixels, position, view); }} />}
    <span className="pixel-inspector-label">1:1 · 사진만{pixels ? ` · ${pixels.width} × ${pixels.height}` : ''}</span>
  </div>;
}
