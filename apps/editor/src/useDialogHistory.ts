import { useState } from 'react';
import type { KeyboardEvent } from 'react';

type Direction = 'undo' | 'redo';
type Draft<T> = { past: T[]; current: T; future: T[]; group?: symbol };

// Dialog drafts share immutable settings and paths. No pixels or workspace history here.
export function recordDraft<T>(state: Draft<T>, next: T, group?: symbol): Draft<T> {
  if (state.current === next) return state;
  const grouped = group !== undefined && state.group === group;
  const past = grouped ? state.past : [...state.past.slice(-39), state.current];
  return { past, current: next, future: [], group };
}

export function moveDraft<T>(state: Draft<T>, direction: Direction): Draft<T> {
  const {past,current,future} = state;
  if (direction === 'undo') return past.length
    ? {past:past.slice(0,-1), current:past.at(-1)!, future:[...future,current]} : state;
  return future.length
    ? {past:[...past,current], current:future.at(-1)!, future:future.slice(0,-1)} : state;
}

export function useDialogHistory<T>(initial:T) {
  const [state,set] = useState<Draft<T>>({past:[],current:initial,future:[]});
  return {
    current: state.current,
    canUndo: state.past.length > 0,
    change(next:T, group?:symbol) { set(s => recordDraft(s,next,group)); },
    move(direction:Direction) { set(s => moveDraft(s,direction)); },
  };
}

export function dialogKeyDown(event:KeyboardEvent, move?:(direction:Direction)=>void) {
  event.stopPropagation();
  if (event.key === 'Escape' && event.repeat) event.preventDefault();
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.nativeEvent.isComposing) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  event.preventDefault();
  if (!event.repeat) move?.(key === 'y' || event.shiftKey ? 'redo' : 'undo');
}
