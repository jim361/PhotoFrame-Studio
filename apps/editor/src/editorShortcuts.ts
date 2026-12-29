import type { KeyboardEvent as ReactKeyEvent } from 'react';

// React portals capture through App before a dialog's own history handler runs.
// Keep text editing and IME composition local, including in the inline frame fields.
export function workspaceCommand(event: ReactKeyEvent, dialogOpen: boolean) {
  const target = event.target as HTMLElement;
  const key = event.key.toLowerCase();
  const modifier = event.ctrlKey || event.metaKey;
  const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
  const saveDraft = composing && target.dataset?.frameDraft !== undefined && key === 'process' && event.code === 'KeyS';
  const file = modifier && !event.altKey && !event.shiftKey && (key === 'o' || key === 's' || saveDraft);
  if (dialogOpen || target.closest?.('dialog')) return file ? 'block' : undefined;
  if (file) return key === 'o' ? 'o' : 's';
  if (composing) return;
  if (modifier && !event.altKey && (key === 'z' || key === 'y')) {
    const input = target as HTMLInputElement;
    if ((!input.readOnly && ['text','search','url','tel','email','password','number'].includes(input.type))
      || target.isContentEditable || target.matches('textarea:not([readonly])')) return;
    return key === 'y' || event.shiftKey ? 'redo' : 'undo';
  }
  if (!event.repeat && target.matches('input[type=range]')) return 'slider';
}

type Point = { x: number; y: number };
export type PreviewCommand = 'larger' | 'smaller' | 'fit' | 'pixels' | 'compare' | 'tools';
export type EditorCommand = PreviewCommand | 'help' | 'export';

export function editorCommand(event: KeyboardEvent): EditorCommand | undefined {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey) return;
  const target = event.target as HTMLElement | null;
  if (target?.isContentEditable || target?.closest?.(
    'dialog, textarea, select, [role="textbox"], input:not([type="range"]):not([type="checkbox"]):not([type="radio"])',
  )) return;

  const key = event.key.toLowerCase();
  if (!event.ctrlKey) {
    if (event.shiftKey) return;
    if (key === 'f1') return 'help';
    if (key === 'f' || event.code === 'KeyF') return 'tools';
    if (key === '\\' || event.code === 'Backslash') return 'compare';
    return;
  }
  if (key === '+' || key === '=' || event.code === 'NumpadAdd') return 'larger';
  if (event.shiftKey) return key === 'e' || event.code === 'KeyE' ? 'export' : undefined;
  if (key === '-' || event.code === 'NumpadSubtract') return 'smaller';
  if (key === '0') return 'fit';
  if (key === '1') return 'pixels';
}

export function photoListWheelDelta(event: WheelEvent, list: Pick<HTMLElement, 'clientWidth' | 'scrollWidth'>) {
  if (event.defaultPrevented || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return 0;
  const { deltaMode, deltaX, deltaY } = event;
  if (Math.abs(deltaX) >= Math.abs(deltaY) || list.scrollWidth <= list.clientWidth) return 0;
  // Three wheel lines move one 90 px thumbnail plus its 6 px gap.
  return deltaY * (deltaMode === 1 ? 32 : deltaMode === 2 ? list.clientWidth : 1);
}

export const zoomStep = 0.25;
export function wheelStep(delta: number, mode: number) {
  // One mouse detent is typically 100–120 pixels. Keep trackpad deltas proportional.
  const steps = mode === 1 ? delta / 3 : mode === 2 ? delta : delta / 100;
  return -Math.max(-1, Math.min(1, steps)) * zoomStep;
}

export function panLimit(size: number, viewport: number, zoom: number) {
  // Even when a portrait is narrower than the stage, either edge can stay under the cursor.
  return zoom <= 1 ? 0 : Math.max(size * (zoom - 1) / 2, (size * zoom - viewport) / 2 + 40);
}

export function zoomAround(pan: Point, anchor: Point, from: number, to: number, limits: Point): Point {
  const scale = to / from;
  const axis = (offset: number, point: number, limit: number) =>
    Math.max(-limit, Math.min(limit, point + (offset - point) * scale));
  return to === 1 ? { x: 0, y: 0 } : {
    x: axis(pan.x, anchor.x, limits.x),
    y: axis(pan.y, anchor.y, limits.y),
  };
}
