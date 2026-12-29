export type BatchTransaction = Readonly<{ id: string; members: readonly string[] }>;
type Markers = (BatchTransaction | null)[];
type Direction = 'undo' | 'redo';
export type History<T> = { past: T[]; future: T[]; group?: string; batches?: { past: Markers; future: Markers } };
export const emptyHistory = <T>(): History<T> => ({ past: [], future: [] });

const limit = 60;
const marks = (history: History<unknown>, side: 'past' | 'future'): Markers =>
  history.batches?.[side] ?? Array<null>(history[side].length).fill(null);
const metadata = (past: Markers, future: Markers) =>
  past.some(Boolean) || future.some(Boolean) ? { batches: { past, future } } : {};
export const historyBatchHead = (history: History<unknown> | undefined, direction: Direction) =>
  history?.batches?.[direction === 'undo' ? 'past' : 'future'].at(-1);

export function recordEdit<T>(history: History<T>, previous: T, next: T, group?: string, batch?: BatchTransaction): History<T> {
  if (JSON.stringify(previous) === JSON.stringify(next)) return history;
  const grouped = !batch && group && history.group === group && !historyBatchHead(history, 'undo');
  const past = grouped ? history.past : [...history.past, structuredClone(previous)].slice(-limit);
  const batches = history.batches || batch
    ? metadata(grouped ? marks(history, 'past') : [...marks(history, 'past'), batch ?? null].slice(-limit), [])
    : {};
  return { past, future: [], group: batch ? undefined : group, ...batches };
}

export function travelHistory<T>(history: History<T>, current: T, direction: Direction, batchId?: string): { history: History<T>; value: T } {
  const from = direction === 'undo' ? 'past' : 'future';
  const source = history[from];
  if (!source.length) return { history, value: current };
  const batch = historyBatchHead(history, direction);
  if (batch?.id !== batchId) throw new Error('일괄 보정 기록은 참여 사진과 함께 이동해야 합니다. 후속 편집을 먼저 취소해 주세요.');
  const previous = structuredClone(current), value = structuredClone(source.at(-1)!);
  const moved = history.batches ? direction === 'undo'
    ? metadata(marks(history, 'past').slice(0, -1), [...marks(history, 'future'), batch ?? null])
    : metadata([...marks(history, 'past'), batch ?? null].slice(-limit), marks(history, 'future').slice(0, -1))
    : {};
  return direction === 'undo'
    ? { history: { past: history.past.slice(0, -1), future: [...history.future, previous], ...moved }, value }
    : { history: { past: [...history.past, previous].slice(-limit), future: history.future.slice(0, -1), ...moved }, value };
}
