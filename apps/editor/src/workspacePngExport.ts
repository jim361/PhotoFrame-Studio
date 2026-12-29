import type { Photo } from './editor';
import { snapshotPhotoForRender } from './editor';
import { workspaceSession } from './workspaceSession';
import { writeWorkspaceFile } from './workspaceDocument';
import { writeWorkspacePng } from './workspacePng';
import { renderExport } from './renderExport';

export async function createWorkspacePng(photos: Photo[], selected: string, progress?: (percent: number) => void) {
  const snapshot = photos.map(snapshotPhotoForRender);
  const cover = snapshot.find(photo => photo.id === selected);
  if (!cover) throw new Error('작업 PNG에 표시할 사진을 선택해 주세요.');
  const { snapshot: workspace, assets } = await workspaceSession.capture(snapshot, selected);
  const legacyFile = await writeWorkspaceFile(workspace, assets);
  const output = await renderExport(cover, { format: 'frame-png', maxEdge: 2048, quality: 100 },
    new AbortController().signal, undefined, undefined, true);
  const base = Array.from(cover.name.replace(/\.[^.]+$/, '').replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '-'))
    .slice(0, 100).join('').trim().replace(/[. ]+$/, '') || '사진';
  return { blob: await writeWorkspacePng(output.blob, legacyFile, workspace, progress), filename: `작업-${base}.png` };
}
