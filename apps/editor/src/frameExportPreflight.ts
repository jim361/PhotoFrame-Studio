import { useEffect, useState } from 'react';
import { availableExternalLut } from './externalLut.ts';
import { frameGeometry, initialEdit } from './editor.ts';
import type { Photo } from './editor';
import { isFrameExport, isFrame16Export, usesLookForPhotoJpeg } from './exportQueue.ts';
import type { ExportSettings } from './exportQueue';
import { frame16Layout } from './frame16.ts';
import { frame16MemoryPlan } from './frame16Resources.ts';
import { checkFinishedFrameSize, checkFrameOutputExport } from './frame-ui/output.ts';
import { planDesignedFrame } from './frame-ui/renderer.ts';
import { activeFrameFooterHeight, frameBackgroundColor, usesFramePlan } from './frame-ui/settings.ts';
import { missingLogo } from './frame-ui/brandCatalog.ts';
import { capturePanelEdit } from './frame-ui/captureValues.ts';
import { frameContent } from './frame-ui/content.ts';
import { detailSize } from './pixelViewport.ts';
import { compositionOf, orientedSize } from './nativeComposition.ts';
import type { NativeSettings } from './nativeSettings';
import { maxPhotoEdge, maxPhotoPixels } from './photoLimits.ts';

type OutputChoice = Pick<ExportSettings, 'format' | 'maxEdge'>;
export type ExportIssue = { reason: string; example: string };
type OutputDimensions = { width: number; height: number };

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
    const channel = Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return sum + weight * (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  }, 0);
}

// Advisory only. Missing metadata and unmatched automatic logos are normal.
export function exportFrameWarning({ edit, metadata }: Photo, format: OutputChoice['format']) {
  const { frame, frameDesign: design } = edit;
  if (!isFrameExport(format) || frame === 'none' || !design) return '';
  const logo = missingLogo(frame === 'white' ? design.whiteLogo : frame === 'instant' ? design.instantLogo : design.logo);
  const notes = logo ? [`‘${logo}’ 로고 파일이 없어 로고 없이 저장됩니다.`] : [];
  // A photo background needs pixel sampling. Only compare explicitly chosen ink on solid paper.
  if (design.textColor && design.textColor !== 'auto' && frame !== 'magazine' && frame !== 'blurred-print') {
    const { caption, author, camera, lens, film, settings, dateTime } = frameContent(capturePanelEdit(edit), metadata);
    const levels = [luminance(design.textColor), luminance(frameBackgroundColor(edit))];
    if ([caption, author, camera, lens, film, settings, dateTime].some(line => line.trim())
      && (Math.max(...levels) + .05) / (Math.min(...levels) + .05) < 4.5)
      notes.push('글자와 프레임 색이 비슷해 읽기 어려울 수 있습니다.');
  }
  return notes.join(' ');
}

class ExportPreflightError extends Error {
  readonly example: string;
  constructor(reason: string, example: string) {
    super(reason);
    this.example = example;
  }
}

const framedPngExample = '예: 프레임 포함 8비트 PNG를 선택하세요.';
const reasonText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
const maxSpatialRenderPixels = 12_000_000;
const photoLimit = `긴 변 ${maxPhotoEdge}px·6,400만 화소`;

function hasSpatialAdjustments({ controls = {}, masks }: NativeSettings) {
  // local::plane_sigmas, nr_params(scale=1), and the bridge's visible-mask guard.
  return ['light.highlights', 'light.shadows', 'effects.clarity', 'effects.texture', 'effects.dehaze', 'detail.sharpenAmount']
    .some(id => Boolean(controls[id]))
    || ['detail.nrLuminance', 'detail.nrColor'].some(id => Math.fround((controls[id] ?? 0) / 100) > 0)
    || Boolean(masks?.some(mask => mask.enabled));
}

function nativeRenderPixels(photo: Extract<Photo, { engine: 'lightcraft' }>, edge: number) {
  const source = photo.original ?? photo, settings = photo.edit.native;
  const oriented = orientedSize(settings, source.width, source.height), { crop, angle } = compositionOf(settings);
  const nw = angle ? crop.x1 * oriented.width - crop.x0 * oriented.width : oriented.width * (crop.x1 - crop.x0);
  const nh = angle ? crop.y1 * oriented.height - crop.y0 * oriented.height : oriented.height * (crop.y1 - crop.y0);
  let w = Math.min(edge, Math.max(1, Math.floor(nw + 1e-7))), h = Math.min(edge, Math.max(1, Math.floor(nh + 1e-7)));
  // Mirror bridge request() and Frame::fit; rounding the crop aspect first can cross 12MP.
  const aspect = Math.max(1, nw) / Math.max(1, nh);
  if (!((w - .5) / aspect <= h + .5 && (w + .5) / aspect >= h - .5)) {
    if (w / h > aspect) w = Math.max(1, Math.round(h * aspect));
    else h = Math.max(1, Math.round(w / aspect));
  }
  if (w * h > maxPhotoPixels) {
    const scale = Math.sqrt(maxPhotoPixels / (w * h));
    w = Math.max(1, Math.floor(w * scale)); h = Math.max(1, Math.floor(h * scale));
  }
  return w * h;
}

function checkSpatialRender(photo: Photo, edge: number, fullPhoto = false) {
  if (photo.engine === 'lightcraft' && hasSpatialAdjustments(photo.edit.native)
    && nativeRenderPixels(photo, edge) > maxSpatialRenderPixels) {
    throw new ExportPreflightError('공간 보정은 출력 1,200만 화소까지 지원합니다. 보정 사진의 크기를 줄여 주세요.', fullPhoto
      ? '예: 보정 사진을 1,200만 화소 이내로 자르거나 프레임 포함 8비트 PNG와 2048px를 선택하세요.'
      : '예: 출력 긴 변을 2048px로 선택하거나 보정 사진을 1,200만 화소 이내로 자르세요.');
  }
}

/** Validate the export and report finished dimensions when they follow from its frame plan. */
export async function checkExportPhoto(photo: Photo, { format, maxEdge }: OutputChoice, signal?: AbortSignal, workspaceCover = false): Promise<OutputDimensions | undefined> {
  signal?.throwIfAborted();
  const cube = photo.engine === 'lightcraft' ? photo.edit.cubeLook : undefined;
  if (cube?.strength && !availableExternalLut(cube)) {
    throw new ExportPreflightError(cube.name + ' LUT가 연결되지 않았습니다.',
      '룩 탭에서 같은 LUT를 다시 연결하거나 강도를 0%로 설정해 주세요.');
  }
  const framed = isFrameExport(format), frame16 = isFrame16Export(format);
  if (photo.engine !== 'lightcraft' && (!framed || frame16)) {
    throw new ExportPreflightError(frame16 ? '16비트 프레임 출력은 정밀 사진에서 사용할 수 있습니다.'
      : '사진 전용 JPEG·16비트 출력은 정밀 사진에서 사용할 수 있습니다.', framedPngExample);
  }
  if (framed && !workspaceCover) {
    try { checkFrameOutputExport(photo.edit.frameOutput, maxEdge); }
    catch (reason) {
      throw new ExportPreflightError(reasonText(reason), '예: 원본 크기를 선택하거나 프레임의 인쇄 치수·DPI를 줄이세요.');
    }
  }

  const size = detailSize(photo), { width, height } = size;
  const source = photo.original ?? photo;
  if ((frame16 || maxEdge === undefined) && (Math.max(width, height) > maxPhotoEdge || width * height > maxPhotoPixels)) {
    throw new ExportPreflightError(`보정 사진의 원본 크기는 ${photoLimit}까지 지원합니다.`, frame16
      ? '예: 보정 사진을 자르거나 프레임 포함 8비트 PNG와 4096px를 선택하세요.' : '예: 출력 긴 변을 4096px로 선택하세요.');
  }
  if (!framed) {
    const photoEdge = maxEdge ?? maxPhotoEdge;
    checkSpatialRender(photo, format === 'jpeg' && usesLookForPhotoJpeg(photo) ? Math.min(photoEdge, Math.max(width, height)) : photoEdge);
    return;
  }

  const edit = photo.engine === 'lightcraft' ? { ...initialEdit, ...photo.edit } : photo.edit;
  const edge = maxEdge ?? Infinity;
  const smaller = maxEdge === undefined && !frame16 ? '예: 출력 긴 변을 4096px로 선택하세요.'
    : edge > 2048 ? '예: 출력 긴 변을 2048px로 줄이세요.' : '예: 프레임 여백이나 출력 긴 변을 더 줄이세요.';
  try {
    const designed = usesFramePlan(edit);
    const design = designed ? (await planDesignedFrame(width, height, edit, photo.metadata, edge, signal)).geometry : undefined;
    // Unplanned legacy frames take their final dimensions from the decoded raster.
    const legacy = !frame16 && !design && !edit.frameOutput && activeFrameFooterHeight(edit) === undefined
      && photo.engine === 'lightcraft' && source.width * source.height <= 12_000_000;
    if (legacy) {
      checkSpatialRender(photo, Math.min(edge, Math.max(width, height)));
      if (edge < Math.max(width, height)) return;
    }
    const frameSource = photo.engine === 'lightcraft' ? size : source;
    const layout = design ?? frameGeometry(frameSource.width, frameSource.height, edit, edge, photo.metadata);
    checkFinishedFrameSize(layout.width, layout.height);
    if (frame16) {
      checkSpatialRender(photo, maxPhotoEdge, true);
      const rect = { x: layout.x, y: layout.y, width: layout.imageWidth, height: layout.imageHeight };
      const snapped = frame16Layout(design ?? { ...layout, drawRect: rect, photoWindow: rect });
      if (snapped.drawRect.width > width || snapped.drawRect.height > height) throw new Error('16비트 사진을 확대하지 않습니다.');
      frame16MemoryPlan(width, height, snapped.width, snapped.height, 0);
      return { width: snapped.width, height: snapped.height };
    }
    const photoEdge = Math.ceil(Math.max(layout.imageWidth, layout.imageHeight));
    if (photoEdge > maxPhotoEdge || layout.imageWidth * layout.imageHeight > maxPhotoPixels) {
      throw new ExportPreflightError(`프레임 안 보정 사진은 ${photoLimit} 이내여야 합니다.`,
        '예: 출력 크기를 줄이거나 프레임의 전체 보기(contain)를 선택하세요.');
    }
    if (!legacy) {
      checkSpatialRender(photo, photoEdge);
      return { width: layout.width, height: layout.height };
    }
  } catch (reason) {
    signal?.throwIfAborted();
    if (reason instanceof ExportPreflightError) throw reason;
    const message = reasonText(reason);
    throw new ExportPreflightError(message, /문구|글 영역/.test(message) ? '예: 문구를 짧게 하거나 하단 띠를 넓히세요.' : smaller);
  }
}

const emptyIssues: ReadonlyMap<string, ExportIssue> = new Map();
const emptyDimensions: ReadonlyMap<string, OutputDimensions> = new Map();

export function useExportPreflight(photos: Photo[], format: OutputChoice['format'], maxEdge: number | undefined, enabled: boolean) {
  const [checked, setChecked] = useState<{ photos: Photo[]; format: OutputChoice['format']; maxEdge?: number;
    issues: ReadonlyMap<string, ExportIssue>; dimensions: ReadonlyMap<string, OutputDimensions>; warnings: ReadonlyMap<string, string> }>();
  useEffect(() => {
    if (!enabled || !photos.length) return;
    const abort = new AbortController();
    void (async () => {
      const issues = new Map<string, ExportIssue>();
      const warnings = new Map<string, string>();
      const dimensions = new Map<string, OutputDimensions>();
      for (const photo of photos) {
        try {
          const result = await checkExportPhoto(photo, { format, maxEdge }, abort.signal);
          if (result) dimensions.set(photo.id, result);
          const warning = exportFrameWarning(photo, format);
          if (warning) warnings.set(photo.id, warning);
        }
        catch (reason) {
          if (abort.signal.aborted) return;
          issues.set(photo.id, { reason: reasonText(reason), example: reason instanceof ExportPreflightError ? reason.example : '예: 출력 형식과 크기를 다시 확인하세요.' });
        }
        if (abort.signal.aborted) return;
      }
      setChecked({ photos, format, maxEdge, issues, dimensions, warnings });
    })();
    return () => abort.abort();
  }, [photos, format, maxEdge, enabled]);
  const current = enabled && checked?.photos === photos && checked.format === format && checked.maxEdge === maxEdge;
  return { pending: enabled && photos.length > 0 && !current, issues: current ? checked.issues : emptyIssues,
    dimensions: current ? checked.dimensions : emptyDimensions, warnings: current ? checked.warnings : undefined };
}
