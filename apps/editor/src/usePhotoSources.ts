import { useRef } from 'react';
import type { Photo } from './editor';
import type { workspaceSession as session } from './workspaceSession';
import { SourceLifetime } from './sourceLifetime.ts';

function photoUrls(items: Photo[]) {
  return new Set(items.flatMap(item => [item.src, ...(item.original ? [item.original.src] : [])]));
}

export function usePhotoSources(workspaceSession: Pick<typeof session, 'register' | 'forget'>, URL: typeof globalThis.URL) {
  const urls = useRef(new Set<string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const sourceLifetime = useRef<SourceLifetime | null>(null);
  if (!sourceLifetime.current) sourceLifetime.current = new SourceLifetime(url => { URL.revokeObjectURL(url); urls.current.delete(url); });

  function registerSources(working: Blob, original: Blob, thumbnail?: string) {
    const src = URL.createObjectURL(working);
    const originalSrc = URL.createObjectURL(original);
    urls.current.add(src);
    urls.current.add(originalSrc);
    workspaceSession.register(src, working, thumbnail);
    workspaceSession.register(originalSrc, original);
    return { src, originalSrc };
  }
  function pin(items: Photo[]) {
    const sources = photoUrls(items);
    sources.forEach(src => sourceLifetime.current!.pin(src));
    return () => sources.forEach(src => sourceLifetime.current!.unpin(src));
  }
  async function withSources<T>(items: Photo[], operation: () => Promise<T>): Promise<T> {
    const release = pin(items);
    try { return await operation(); } finally { release(); }
  }
  function adopt(sources: string[]) { sources.forEach(url => urls.current.add(url)); }
  function retire(items: Photo[]) { photoUrls(items).forEach(src => sourceLifetime.current!.retire(src)); }
  function dispose() {
    urls.current.forEach(url => URL.revokeObjectURL(url));
    timers.current.forEach(timer => clearTimeout(timer));
  }
  function releasePhotoSources(removed: Photo, retained: Photo[]) {
    const used = photoUrls(retained);
    for (const src of new Set([removed.src, removed.original?.src])) {
      if (!src?.startsWith('blob:') || used.has(src)) continue;
      workspaceSession.forget(src);
      sourceLifetime.current!.retire(src);
    }
  }

  function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    urls.current.add(url);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename; document.body.appendChild(anchor); anchor.click(); anchor.remove();
    const timer = setTimeout(() => { URL.revokeObjectURL(url); urls.current.delete(url); timers.current.delete(timer); }, 60_000);
    timers.current.add(timer);
  }

  return { adopt, dispose, downloadBlob, pin, registerSources, releasePhotoSources, retire, withSources };
}
