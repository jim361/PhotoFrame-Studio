import { useEffect, useRef, useState } from 'react';
import { Download, Upload, Copy, X } from 'lucide-react';
import type { WorkspaceUsage, WorkspaceSummary } from './workspaceStorage';
import { readWorkspaceCard } from './workspaceStorage';
import { isDesktop } from './desktopIO';
import type { Photo } from './editor';
import { availableExternalLut } from './externalLut.ts';

type Props = {
  photoCount: number; share: () => void;
  photos?: readonly Photo[];
  capacity?: React.ReactNode;
  listState: 'loading' | 'ready' | 'failed'; listNotice: string; retry: () => void;
  cleanImages?: () => void; usage?: WorkspaceUsage; inspectStorage?: () => void;
  status: string; busy: boolean; hasPhotos: boolean; currentId: string; works: WorkspaceSummary[]; listError: string;
  close: () => void; saveFile: () => void; importFile: () => void; copy: () => void; open: (id: string) => void;
};

export function BackupLutNotice({ photos }: { photos: readonly Photo[] }) {
  // Workspace PNG embeds all referenced LUTs, even at zero strength.
  const missing = photos.flatMap((photo, index) => {
    const lut = photo.engine === 'lightcraft' && photo.edit.cubeLook;
    return lut && !availableExternalLut(lut)
      ? [<li key={photo.id}>{index + 1}번 <bdi>{photo.name}</bdi> · <bdi>{lut.name}</bdi></li>] : [];
  });
  return missing.length ? <div className="backup-lut-notice" role="alert">
    작업 PNG를 백업하려면 룩 탭에서 다음 사진의 색상 변환 파일(LUT)을 다시 연결하세요. 강도가 0%여도 파일이 필요합니다.
    <ul>{missing}</ul>
  </div> : null;
}

function storageSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1024 / 1024).toFixed(1) + ' MiB';
}

function RecentWork({ work, current, busy, open }: {
  work: WorkspaceSummary; current: boolean; busy: boolean; open: () => void;
}) {
  const key = 'photoframe.workspace.name.' + work.id;
  const [name, setName] = useState(() => {
    try { return localStorage.getItem(key)?.slice(0, 60) ?? ''; } catch { return ''; }
  });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(false);
  const [card, setCard] = useState<{ name: string; size: string; url?: string }>();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true, url: string | undefined;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void readWorkspaceCard(work).then(result => {
        if (!active) return;
        if (result.cover) url = URL.createObjectURL(result.cover);
        setCard({ name: result.name, size: '이미지 ' + storageSize(result.imageBytes), url });
      }).catch(() => {
        if (active) setCard({ name: '저장된 작업', size: '정보를 다시 불러와 주세요' });
      });
    });
    observer.observe(row.current!);
    return () => { active = false; observer.disconnect(); if (url) URL.revokeObjectURL(url); };
  }, [work]);
  const title = name || card?.name || '저장된 작업';
  return <div className="recent-work" ref={row}>
    <button disabled={busy || current || editing} onClick={open}>
      {card?.url && <img src={card.url} alt="" loading="lazy" decoding="async" />}
      <span>{title}<small>{work.photoCount}장 · {card?.size ?? '용량 확인 중…'}<br />{new Date(work.updatedAt).toLocaleString('ko-KR')}</small></span>
      <span>{current ? '편집 중' : '열기'}</span>
    </button>
    {editing ? <form onSubmit={event => {
      event.preventDefault();
      const value = String(new FormData(event.currentTarget).get('name') ?? '').trim();
      try {
        if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
        setName(value); setEditing(false); setError(false);
      } catch { setError(true); }
    }}>
      <input name="name" aria-label="이 PC의 작업 이름" placeholder="이 PC의 작업 이름" maxLength={60} defaultValue={name} autoFocus />
      <button disabled={busy}>저장</button>
      <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(false); }}>취소</button>
      {error && <span role="alert">이름을 저장할 수 없습니다.</span>}
    </form> : <button aria-label={title + ' 이름 변경'} disabled={busy} onClick={() => setEditing(true)}>이름 변경</button>}
  </div>;
}

export default function WorkspaceMenu(props: Props) {
  const [confirming, setConfirming] = useState<WorkspaceUsage>();
  const desktop = isDesktop();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className="workspace-menu" aria-labelledby="workspace-menu-title"
    onCancel={event => { event.preventDefault(); if (!props.busy) props.close(); }}>
    <header><h2 id="workspace-menu-title">작업 저장·열기</h2><button className="icon-button" aria-label="작업 메뉴 닫기" disabled={props.busy} onClick={props.close}><X size={20} /></button></header>
    <p className="workspace-save-status" role="status">{props.status}</p>
    <p className="workspace-storage-note">현재 작업 · 원본과 작업용 이미지 합계 4GiB까지<br />{props.capacity}</p>
    {props.photos && <BackupLutNotice photos={props.photos} />}
    <div className="workspace-file-actions">
      <button disabled={props.busy || !props.hasPhotos} onClick={props.saveFile}><Download size={20} /><span>작업 PNG 저장<small>백업용 · 원본 {props.photoCount}장 전체와 편집값 포함</small></span></button>
      <button disabled={props.busy || !props.hasPhotos} onClick={props.share}><Download size={20} /><span>완성 사진 내보내기<small>공유용 · 작업 파일 없이 저장</small></span></button>
      <button disabled={props.busy} onClick={props.importFile}><Upload size={20} /><span>작업 파일 열기<small>작업 PNG·기존 .photoframe</small></span></button>
      <button disabled={props.busy || !props.hasPhotos} onClick={props.copy}><Copy size={20} /><span>복사본으로 저장<small>현재 편집을 별도 작업으로 보관</small></span></button>
    </div>
    <h3>{desktop ? '이 앱에 저장된 작업' : '이 브라우저에 저장된 작업'}</h3>
    <p className="workspace-storage-note">{desktop ? '앱' : '브라우저'} 데이터를 지우기 전에는 작업 파일을 따로 보관하세요.</p>
    <details className="context-help"><summary>작업을 다시 열 때</summary><p>작업 PNG는 선택한 사진을 보여 주고 모든 원본과 편집값을 복원합니다. 공유할 때는 내보내기에서 PNG를 저장하세요. 실행 취소 기록은 새로 시작합니다.</p></details>
    {props.inspectStorage && <div className="workspace-storage-note">
      <button type="button" className="secondary-button" disabled={props.busy} onClick={props.inspectStorage}>현재 작업 저장 공간 확인</button>
      {props.usage && <p role="status">이미지 {storageSize(props.usage.imageBytes)} · LUT {storageSize(props.usage.lutBytes)}
        <br />정리 가능한 이미지 파일 {props.usage.unused.length}개 · {storageSize(props.usage.unusedBytes)}</p>}
      {props.usage && props.usage.unused.length > 0 && props.cleanImages && (confirming === props.usage
        ? <div role="group" aria-label="이미지 정리 확인">
          <p>현재 작업에서 쓰지 않는 내부 이미지 {props.usage.unused.length}개를 삭제할까요? 되돌릴 수 없습니다. 원본 파일과 다른 작업은 유지됩니다.</p>
          <button className="secondary-button" disabled={props.busy} onClick={() => setConfirming(undefined)}>취소</button>
          <button className="secondary-button" disabled={props.busy} onClick={() => { setConfirming(undefined); props.cleanImages?.(); }}>삭제 확인</button>
        </div>
        : <button className="secondary-button" disabled={props.busy} onClick={() => setConfirming(props.usage)}>미사용 이미지 정리</button>)}
    </div>}
    {props.listError && <p role="alert">{props.listError}</p>}
    {props.listState === 'loading' && <p role="status">저장된 작업을 불러오는 중…</p>}
    {props.listNotice && <p role="alert">{props.listNotice}</p>}
    {props.listState === 'failed' && <button className="secondary-button" disabled={props.busy} onClick={props.retry}>목록 다시 불러오기</button>}
    {props.listState === 'ready' && !props.works.length && <p role="status">{props.listNotice ? '열 수 있는 작업이 없습니다.' : '아직 저장된 작업이 없습니다.'}</p>}
    <div className="workspace-recent-list">{props.works.map(work =>
      <RecentWork key={work.id + ':' + work.revision} work={work} current={work.id === props.currentId}
        busy={props.busy} open={() => props.open(work.id)} />)}</div>
  </dialog>;
}
