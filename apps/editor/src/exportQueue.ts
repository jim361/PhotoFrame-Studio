import type { Photo } from './editor';
import { frameNames, snapshotPhotoForRender } from './editor.ts';
import { workspaceLimits } from './workspaceDocument.ts';
import { maxFrameEdge, maxFramePixels, maxPhotoEdge, maxPhotoPixels, maxSourceBytes } from './photoLimits.ts';
import { fitsNativePhotoSize, maxLegacySourceBytes } from './imagePreflight.ts';

type Frame16Format = 'frame-png16' | 'frame-tiff16';
type FrameFormat = 'frame-png' | 'frame-jpeg' | Frame16Format;
export type ExportFormat = FrameFormat | 'jpeg' | 'png16' | 'tiff16';
export const isFrame16Export = (format: ExportFormat): format is Frame16Format => format === 'frame-png16' || format === 'frame-tiff16';
export const isFrameExport = (format: ExportFormat): format is FrameFormat => format === 'frame-png' || format === 'frame-jpeg' || isFrame16Export(format);
export const maxExportEdge = maxFrameEdge;
export const exportEdgeLimit = (format: ExportFormat) => isFrameExport(format) ? maxExportEdge : maxPhotoEdge;
export const exportPixelLimit = (format: ExportFormat) => isFrameExport(format) ? maxFramePixels : maxPhotoPixels;
export const usesLookForPhotoJpeg = (photo: Photo) =>
  photo.engine === 'lightcraft' && Boolean(photo.edit.filmLook?.strength || photo.edit.cubeLook?.strength);
export type ExportSettings = { format: ExportFormat; maxEdge?: number; quality: number; metadataPolicy?: 'omit' | 'original-capture' };
export type ExportResult = { name: string; width: number; height: number; bytes: number };
export function exceedsImportLimits({ name, width, height, bytes }: ExportResult) {
  if (/\.tiff?$/i.test(name)) return bytes > maxLegacySourceBytes || width * height > 12_000_000;
  return bytes > maxSourceBytes || !fitsNativePhotoSize(width, height);
}
export type ExportJob = {
  id: string; photo: Photo; filename: string;
  status: 'pending' | 'rendering' | 'saving' | 'saved' | 'failed' | 'cancelled' | 'held';
  result?: ExportResult; error?: string;
};

export function validateExportSettings(value: ExportSettings): ExportSettings {
  const { format, metadataPolicy } = value;
  if (!isFrameExport(format) && !['jpeg', 'png16', 'tiff16'].includes(format)) throw new Error('출력 형식을 선택해 주세요.');
  if (metadataPolicy !== undefined && metadataPolicy !== 'omit' && metadataPolicy !== 'original-capture')
    throw new Error('촬영 정보 포함 설정이 올바르지 않습니다.');
  if (metadataPolicy === 'original-capture' && !isFrame16Export(format))
    throw new Error('원본 촬영 정보는 16비트 프레임 출력에만 포함할 수 있습니다.');
  const edgeLimit = exportEdgeLimit(format);
  if (value.maxEdge !== undefined && (!Number.isInteger(value.maxEdge) || value.maxEdge < 1 || value.maxEdge > edgeLimit))
    throw new Error(`출력 긴 변은 1~${edgeLimit}px의 정수로 입력해 주세요.`);
  if (!Number.isInteger(value.quality) || value.quality < 1 || value.quality > 100) throw new Error('JPEG 품질은 1~100의 정수로 입력해 주세요.');
  return { ...value };
}

export function createExportJobs(photos: Photo[], settings: ExportSettings): ExportJob[] {
  validateExportSettings(settings);
  if (!photos.length || photos.length > workspaceLimits.photos || new Set(photos.map(p => p.id)).size !== photos.length)
    throw new Error(`서로 다른 사진 1~${workspaceLimits.photos}장을 선택해 주세요.`);
  const { format } = settings;
  const frame16 = isFrame16Export(format);
  if ((!isFrameExport(format) || frame16) && photos.some(p => p.engine !== 'lightcraft'))
    throw new Error(frame16 ? '16비트 프레임 출력은 정밀 사진에서 사용할 수 있습니다.' : '사진 전용 JPEG·16비트 출력은 정밀 사진에서 사용할 수 있습니다.');
  const extension = format === 'jpeg' || format === 'frame-jpeg' ? 'jpg' : format === 'tiff16' || format === 'frame-tiff16' ? 'tif' : 'png';
  return photos.map((source, index) => {
    const photo = snapshotPhotoForRender(source);
    // A fixed numeric prefix also avoids Windows device names and duplicate source names.
    const stem = Array.from(photo.name.replace(/\.[^.]+$/, '').replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '-')).slice(0, 100).join('').trim().replace(/[. ]+$/, '') || '사진';
    const frameName = photo.edit.frame === 'none' ? '프레임 없음' : frameNames[photo.edit.frame];
    const variant = isFrameExport(format) && frameName ? frameName + (frame16 ? '-16bit' : '') : format;
    return { id: photo.id, photo, filename: `${String(index + 1).padStart(2, '0')}-${stem}-${variant}.${extension}`, status: 'pending' };
  });
}

export const exportCancelled = () => new DOMException('출력을 취소했습니다.', 'AbortError');
export function checkExportCancelled(signal: AbortSignal) { if (signal.aborted) throw exportCancelled(); }

/** One decoded photo/output at a time. A successful commit always wins a late cancellation. */
export async function executeExportQueue(
  previous: ExportJob[], signal: AbortSignal,
  run: (job: ExportJob, saving: () => void) => Promise<ExportResult>,
  changed: (jobs: ExportJob[]) => void,
): Promise<ExportJob[]> {
  let jobs = previous.map(job => job.status === 'saved' ? job : { ...job, status: 'pending' as const, error: undefined, result: undefined });
  const publish = () => changed([...jobs]);
  const update = (index: number, patch: Partial<ExportJob>) => { jobs = jobs.map((job, i) => i === index ? { ...job, ...patch } : job); publish(); };
  publish();
  for (let index = 0; index < jobs.length; index++) {
    if (jobs[index].status === 'saved') continue;
    if (signal.aborted) {
      jobs = jobs.map(job => job.status === 'pending' ? { ...job, status: 'cancelled' } : job); publish(); break;
    }
    update(index, { status: 'rendering' });
    try {
      const result = await run(jobs[index], () => update(index, { status: 'saving' }));
      update(index, { status: 'saved', result });
    } catch (reason) {
      const error = reason instanceof Error ? reason : new Error(String(reason));
      const cancelled = error.name === 'AbortError';
      update(index, { status: cancelled ? 'cancelled' : 'failed', error: error.message });
      if (cancelled || ('fatal' in error && error.fatal === true)) {
        jobs = jobs.map(job => job.status === 'pending' ? { ...job, status: cancelled ? 'cancelled' : 'held' } : job);
        publish(); break;
      }
    }
  }
  return jobs;
}
