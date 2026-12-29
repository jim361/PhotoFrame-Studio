import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Photo } from './editor';
import type { PhotoProgress, RestoredPhotos, workspaceSession as session } from './workspaceSession';
import { Superseded } from './latestTask.ts';

type Options = {
  workspaceSession: Pick<typeof session, 'boot' | 'save'>;
  restoreWorkspace: (restored: RestoredPhotos) => void;
  withSources: <T>(photos: Photo[], operation: () => Promise<T>) => Promise<T>;
  photos: Photo[]; selectedId: string; desktop: boolean;
  closing: RefObject<boolean>; isClosing: boolean; projectBusy: boolean;
};

export function useWorkspaceAutosave({ workspaceSession, restoreWorkspace, withSources, photos, selectedId,
  desktop, closing, isClosing, projectBusy }: Options) {
  const [ready, setReady] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState<PhotoProgress>();
  const [safeToSave, setSafeToSave] = useState(false);
  const [saveStatus, setSaveStatus] = useState('저장된 작업을 확인하고 있습니다.');
  const [unsaved, setUnsaved] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const previousPhotos = useRef<Photo[] | undefined>(undefined);

  useEffect(() => {
    let active = true;
    workspaceSession.boot((text, progress) => {
      if (!active) return;
      setSaveStatus(text);
      setRestoreProgress(progress);
    }).then(restored => {
      if (!active) return;
      if (restored) restoreWorkspace(restored);
      setSafeToSave(true); setSaveStatus(desktop ? '이 앱에 자동 저장 준비됨' : '자동 저장 준비됨'); setReady(true);
    }).catch(error => {
      if (!active) return;
      setSaveStatus(`작업 복원 실패: ${error instanceof Error ? error.message : '저장소를 읽지 못했습니다.'} 현재 화면을 보관하려면 복사본으로 저장해 주세요.`);
      setSafeToSave(false); setSaveError(true); setUnsaved(true); setReady(true);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!ready || !safeToSave || projectBusy || isClosing) {
      previousPhotos.current = undefined;
      return;
    }
    const previous = previousPhotos.current;
    // Flush committed desktop edits immediately. Keep browsing and bulk imports debounced.
    // The session queue permits only one write and one replaceable pending snapshot.
    const edited = desktop && previous && previous !== photos && previous.length === photos.length
      && photos.some((photo, i) => photo.id === previous[i].id && photo.edit !== previous[i].edit);
    let active = true;
    setUnsaved(true);
    const save = () => {
      if (closing.current) return;
      setSaveStatus(desktop ? '이 앱에 저장 중…' : '이 브라우저에 저장 중…');
      void withSources(photos, () => workspaceSession.save(photos, selectedId)).then(() => {
        if (active) { setSaveStatus(desktop ? '이 앱에 자동 저장됨' : '이 브라우저에 자동 저장됨'); setSaveError(false); setUnsaved(false); }
      }).catch(error => {
        if (active && !(error instanceof Superseded)) {
          setSaveError(true);
          const reason = error instanceof Error ? error.message : '저장 공간을 확인해 주세요.';
          setSaveStatus('자동 저장 실패 · ' + reason);
        }
      });
    };
    if (edited) {
      // Multiple synchronous commits (including an immediate workspace switch)
      // must not enqueue intermediate edits ahead of the final snapshot.
      queueMicrotask(() => {
        if (!active) return;
        previousPhotos.current = photos;
        save();
      });
      return () => { active = false; };
    }
    previousPhotos.current = photos;
    setSaveStatus('변경 사항 저장 대기 중…');
    const timer = setTimeout(save, 350);
    return () => { active = false; clearTimeout(timer); };
  }, [photos, selectedId, ready, safeToSave, projectBusy, isClosing, desktop]);
  useEffect(() => {
    if (desktop || !unsaved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved, desktop]);
  return { ready, restoreProgress, safeToSave, setSafeToSave, saveStatus, setSaveStatus, unsaved, setUnsaved, saveError, setSaveError };
}
