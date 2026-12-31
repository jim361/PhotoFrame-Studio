import { useLayoutEffect, useRef } from 'react';
import type { Photo } from './editor';
import type { ExportJob, ExportSettings } from './exportQueue';

export type ExportRetry = {
  jobs: ExportJob[]; settings: ExportSettings; outerRatio: string; excluded?: number;
};
type Original = Omit<Photo,'history'>;
type Pending = { workspace: string; originals: Map<string,Original>; data: ExportRetry };

function stillCurrent(now:Photo, then:Original) {
  return now.edit === then.edit && now.metadata === then.metadata && now.name === then.name &&
    now.engine === then.engine && now.src === then.src && now.original === then.original &&
    now.width === then.width && now.height === then.height;
}

// Compare the immutable workspace objects, never the rendered snapshot: the latter
// can include an export-only outer matte and deliberately has no edit history.
export function trackRetry(workspace: string, photos: Photo[], data: ExportRetry): Pending {
  const ids = new Set(data.jobs.filter(job => job.status !== 'saved').map(job => job.id));
  // Never keep the potentially large undo stack alive for an unfinished batch.
  const originals = new Map<string,Original>();
  for (const {history: _history, ...photo} of photos) {
    if (ids.has(photo.id)) originals.set(photo.id,photo);
  }
  return { workspace, originals, data };
}

export function checkRetry(previous: Pending | null, workspace: string, photos: Photo[]): Pending | null {
  if (!previous || previous.workspace !== workspace) return null;
  const current = new Map(photos.map(p=>[p.id,p]));
  const {data,originals} = previous;
  let excluded = data.excluded ?? 0;
  const jobs = data.jobs.filter(job => {
    // A committed result is a receipt, even if its source is later edited or removed.
    if (job.status === 'saved') return true;
    const now = current.get(job.id);
    const then = originals.get(job.id);
    if (now && then && stillCurrent(now,then)) return true;
    excluded++;
    return false;
  });
  if (!jobs.some(job => job.status !== 'saved')) return null;
  return jobs.length === data.jobs.length ? previous
    : trackRetry(workspace, photos, {...data,jobs,excluded});
}

export function useExportRetry(workspace: string, photos: Photo[]) {
  const pending = useRef<Pending | null>(null);
  useLayoutEffect(() => {
    pending.current = checkRetry(pending.current,workspace,photos);
  }, [workspace,photos]);
  return {
    read: () => pending.current?.data,
    remember(data: ExportRetry | null) {
      pending.current = data ? trackRetry(workspace,photos,data) : null;
    },
  };
}
