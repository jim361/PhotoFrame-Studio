import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent, CSSProperties } from 'react';
import type { Photo, NativeEdit } from './editor';
import { NativeBrushGesture, brushInputPoint } from './nativeBrush';
import type { BrushViewport } from './nativeBrush';
import type { NativeSettings } from './nativeSettings';
import { compositionOf, nativeToOutput, outputToNative, orientedSize } from './nativeComposition';
import { hasPerspective } from './nativePerspective';
import { brushCssRadius, brushMaskAlpha } from './brushTool';
import type { BrushTool } from './brushTool';

export type BrushBinding = {
  photo: Photo; tool: BrushTool; selected: number | null; showMask: boolean;
  commit: (patch: Partial<NativeEdit>, expected: Photo) => boolean;
  error: (text: string) => void;
};
type Props = BrushBinding & { viewKey: string; viewport: (element: HTMLDivElement) => BrushViewport };

function inspectorHost(layer: HTMLDivElement) {
  const parent = layer.parentElement;
  return parent?.matches('.pixel-inspector') ? parent : null;
}

function insidePhoto(layer: HTMLDivElement, target: EventTarget | null) {
  const photo = inspectorHost(layer) ?? layer.parentElement?.querySelector(':scope > .canvas-wrap');
  return target instanceof Node && (layer.contains(target) || photo?.contains(target));
}

export default function NativeBrushOverlay(props: Props) {
  const { photo, tool, selected, showMask, viewKey } = props;
  const element = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const active = useRef<{ gesture: NativeBrushGesture; pointer: number; token: string; view: string; photo: Photo } | null>(null);
  const [draft, setDraft] = useState<NativeSettings | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [view, setView] = useState<BrushViewport | null>(null);
  const width = photo.original?.width ?? photo.width, height = photo.original?.height ?? photo.height;
  const sourceKey = `${photo.id}:${photo.original?.src ?? photo.src}`;
  const token = JSON.stringify([sourceKey, photo.edit, tool, selected, viewKey]);
  const current = useRef(props); current.current = props;
  const cancel = () => { active.current?.gesture.cancel(); active.current = null; setDraft(null); setCursor(null); };
  useLayoutEffect(() => {
    const layer = element.current, parent = layer?.parentElement;
    cancel(); if (layer) setView(current.current.viewport(layer));
    const scrolled = () => { cancel(); if (element.current) setView(current.current.viewport(element.current)); };
    const focusout = (event: FocusEvent) => { if (active.current && layer && !insidePhoto(layer, event.relatedTarget)) cancel(); };
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('blur', cancel);
    parent?.addEventListener('focusout', focusout);
    return () => {
      active.current?.gesture.cancel(); active.current = null;
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('blur', cancel);
      parent?.removeEventListener('focusout', focusout);
    };
  }, [token]);
  const native = draft ?? (photo.engine === 'lightcraft' ? photo.edit.native : null);
  const maskId = selected ?? draft?.masks?.at(-1)?.id;
  useLayoutEffect(() => {
    const target = canvas.current;
    if (!target || !view || !native || maskId == null || !showMask) { if (target) target.width = target.height = 0; return; }
    const scale = Math.min(1, 512 / Math.max(view.photo.width, view.photo.height));
    const w = Math.max(1, Math.round(view.photo.width * scale)), h = Math.max(1, Math.round(view.photo.height * scale));
    target.width = w; target.height = h;
    const context = target.getContext('2d'); if (!context) return;
    const alpha = brushMaskAlpha(native, maskId, width, height, w, h), pixels = context.createImageData(w, h);
    for (let i = 0; i < alpha.length; i++) { pixels.data[i * 4] = 255; pixels.data[i * 4 + 1] = 120; pixels.data[i * 4 + 2] = 55; pixels.data[i * 4 + 3] = Math.round(alpha[i] * 120); }
    context.putImageData(pixels, 0, 0);
    return () => { target.width = target.height = 0; };
  }, [native, maskId, view, showMask, width, height]);

  function fresh(event: PointerEvent<HTMLDivElement>) {
    const pending = active.current;
    if (!pending || pending.pointer !== event.pointerId) return null;
    const latestView = props.viewport(event.currentTarget);
    if (pending.token !== token || pending.view !== JSON.stringify(latestView)) { cancel(); return null; }
    return pending;
  }
  function samples(event: PointerEvent<HTMLDivElement>, gesture: NativeBrushGesture) {
    for (const sample of event.nativeEvent.getCoalescedEvents?.() ?? []) gesture.move(sample);
    gesture.move(event);
  }
  function failure(reason: unknown) { cancel(); props.error(reason instanceof Error ? reason.message : '브러시 입력을 적용하지 못했습니다.'); }
  const rect = element.current?.getBoundingClientRect();
  const photoStyle: CSSProperties = view && rect ? { position: 'absolute', left: view.photo.left - rect.left, top: view.photo.top - rect.top,
    width: view.photo.width, height: view.photo.height, maxWidth: 'none', boxShadow: 'none', pointerEvents: 'none' } : { display: 'none' };
  const radius = view && native ? brushCssRadius(native, width, height, view.photo.width, tool.size) : 0;
  const warpedCursor = view && rect && native && cursor && hasPerspective(compositionOf(native)) ? (() => {
    const center = outputToNative(native, { x: (cursor.x + rect.left - view.photo.left) / view.photo.width,
      y: (cursor.y + rect.top - view.photo.top) / view.photo.height }, width, height);
    const size = orientedSize(native, width, height), r = tool.size * Math.max(size.width, size.height);
    return Array.from({ length: 65 }, (_, i) => {
      const a = i * Math.PI / 32, p = nativeToOutput(native, { x: center.x + r * Math.cos(a) / size.width,
        y: center.y + r * Math.sin(a) / size.height }, width, height);
      return `${view.photo.left - rect.left + p.x * view.photo.width},${view.photo.top - rect.top + p.y * view.photo.height}`;
    }).join(' ');
  })() : null;
  return <div ref={element} className="native-brush-overlay" tabIndex={tool.active ? -1 : undefined} aria-label="브러시 선택 영역" style={{ position: 'absolute', inset: 0, overflow: 'hidden', touchAction: 'none', pointerEvents: tool.active ? 'auto' : 'none', cursor: tool.active ? 'none' : undefined }}
    onDoubleClick={event => { if (tool.active) event.stopPropagation(); }}
    onPointerDown={event => {
      if (!tool.active || photo.engine !== 'lightcraft' || !event.isPrimary || event.button !== 0 || active.current) return;
      event.stopPropagation();
      try {
        const actual = props.viewport(event.currentTarget);
        if (!brushInputPoint(photo.edit.native, width, height, actual, event)) return;
        event.preventDefault();
        const { active: _active, ...options } = tool;
        const gesture = new NativeBrushGesture(photo.edit.native, sourceKey, width, height, actual, selected, options, event);
        const layer = event.currentTarget;
        // Keep 1:1 keyboard controls on their host; fit view needs a focus origin for Tab.
        if (!insidePhoto(layer, layer.ownerDocument.activeElement)) (inspectorHost(layer) ?? layer).focus({ preventScroll: true });
        active.current = { gesture, pointer: event.pointerId, token, view: JSON.stringify(actual), photo };
        event.currentTarget.setPointerCapture(event.pointerId); setView(actual); setDraft(gesture.preview());
      } catch (reason) { failure(reason); }
    }}
    onPointerMove={event => {
      if (!tool.active || photo.engine !== 'lightcraft') return;
      event.stopPropagation();
      const actual = props.viewport(event.currentTarget), area = event.currentTarget.getBoundingClientRect();
      setCursor(brushInputPoint(photo.edit.native, width, height, actual, event) ? { x: event.clientX - area.left, y: event.clientY - area.top } : null);
      try {
        const pending = fresh(event); if (!pending) return;
        if (!(event.buttons & 1)) { cancel(); return; }
        samples(event, pending.gesture); setDraft(pending.gesture.preview());
      }
      catch (reason) { failure(reason); }
    }}
    onPointerUp={event => {
      const pending = fresh(event); if (!pending || photo.engine !== 'lightcraft') return;
      event.preventDefault(); event.stopPropagation();
      try {
        if (event.button !== 0) { cancel(); return; }
        samples(event, pending.gesture);
        const result = pending.gesture.finish(photo.edit.native, sourceKey);
        active.current = null; setDraft(null);
        props.commit({ native: result }, pending.photo);
      } catch (reason) { failure(reason); }
      finally { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }
    }}
    onPointerCancel={event => { if (active.current?.pointer === event.pointerId) cancel(); }}
    onLostPointerCapture={event => { if (active.current?.pointer === event.pointerId) cancel(); }}
    onPointerLeave={() => { if (!active.current) setCursor(null); }}>
    <canvas ref={canvas} style={photoStyle} aria-hidden="true" />
    {tool.active && warpedCursor && <svg aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
      <polyline points={warpedCursor} fill="none" stroke={tool.erase ? '#ffaaaa' : 'white'} strokeWidth="1" /></svg>}
    {tool.active && cursor && !warpedCursor && <span aria-hidden="true" style={{ position: 'absolute', left: cursor.x - radius, top: cursor.y - radius,
      width: radius * 2, height: radius * 2, border: `1px solid ${tool.erase ? '#ffaaaa' : 'white'}`, boxShadow: '0 0 0 1px #333', borderRadius: '50%', pointerEvents: 'none' }} />}
  </div>;
}
