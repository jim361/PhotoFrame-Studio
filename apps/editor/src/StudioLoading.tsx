import { useLayoutEffect, useState } from 'react';
import type { PhotoProgress } from './workspaceSession';
import './studio-loading.css';

type Props = { restoring: boolean; progress?: PhotoProgress; opened: number };

const outline = 'M38 2H64Q74 2 74 12V76Q74 86 64 86H12Q2 86 2 76V12Q2 2 12 2Z';

// The loader is outside the inert editor. The final stroke is visual only and
// never delays a successful import or covers a partial result or error.
export default function StudioLoading({ restoring, progress, opened }: Props) {
  const [lastTotal, setLastTotal] = useState(0);
  const total = progress?.total ?? 0;
  const finished = !restoring && !progress && lastTotal > 0 && opened === lastTotal;
  useLayoutEffect(() => {
    if (!finished) { setLastTotal(total); return; }
    const timer = window.setTimeout(() => setLastTotal(0), 440);
    return () => window.clearTimeout(timer);
  }, [total, finished]);

  if (!restoring && !progress && !finished) return null;
  const count = finished ? lastTotal : progress?.completed;
  const maximum = finished ? lastTotal : total;
  const percent = maximum && count !== undefined ? count * 100 / maximum : 0;
  const label = finished ? '사진 불러오기 완료' : !progress ? '작업 확인 중' : restoring ? '사진 복원 중' : '사진 불러오는 중';
  return <div className="workspace-loading" data-phase={finished ? 'done' : progress ? 'photos' : 'check'}>
    <svg width="76" height="88" viewBox="0 0 76 88" aria-hidden="true" fill="none">
      <path d={outline} stroke="var(--line)" strokeWidth="4" />
      <path className="loading-outline" d={outline} stroke="currentColor" pathLength={100}
        strokeDashoffset={100 - percent} strokeWidth="4" strokeLinecap="round" />
      <path className="loading-matte" d="M16 16H60V72H16ZM20 20V60H56V20Z"
        fill="currentColor" fillRule="evenodd" opacity={count === undefined ? .68 : .46 + percent * .0054} />
    </svg>
    <div className="loading-brand"><strong>PhotoFrame</strong> Studio</div>
    <div className="loading-status" role="progressbar" aria-label={label}
      aria-valuenow={count} aria-valuemax={maximum || undefined}
      aria-valuetext={count === undefined ? undefined : `${maximum}장 중 ${count}장`}>
      {label}{count !== undefined && <span>{count} / {maximum}</span>}
      {!!progress?.failed && <span>{progress.completed - progress.failed}장 열림 · {progress.failed}장 실패</span>}
    </div>
  </div>;
}
