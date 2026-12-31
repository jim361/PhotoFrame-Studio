import type { CaptureMetadata } from './captureMetadata';
import { readCaptureMetadata } from './captureMetadata.ts';
import { captionFontFamily, clampFrameStyleSize, frameTextLayout } from './frameText.ts';
import { activeFrameFooterHeight, designNames, designOptions, frameBackgroundColor, frameBackgrounds, frameLogoSize, frameMargins, inheritedFrameTextColor, isDarkFramePaper, isDesignedFrame, usesFramePlan } from './frame-ui/settings.ts';
import type { FrameKind, DesignFrameSettings } from './frame-ui/settings';
import { designedGeometry, framePreviewDensity, resolveFooterHeight } from './frame-ui/geometry.ts';
import type { FooterHeightMetrics } from './frame-ui/geometry.ts';
import { applyFrameOutput, checkFinishedFrameSize, hasFrameOutputColors, hasPrintFrameOutput, paintFrameCard, roundedFrameCard, validateFrameOutput } from './frame-ui/output.ts';
import type { FrameCard } from './frame-ui/output.ts';
import { composeDesignedFrame, loadBrand, logoBadge, logoPlacement, paintLogo, planDesignedFrame } from './frame-ui/renderer.ts';
import { brandCatalog, resolveCaptureBrand } from './frame-ui/brandCatalog.ts';
import { captureBlockHeight } from './frame-ui/captureBlockLayout.ts';
import { studioOptions } from './frame-ui/studio.ts';
import { defaultAdjustments } from './adjustments.ts';
import type { Adjustments } from './adjustments';
import type { ColorDetailSettings } from './colorDetails';
import type { ColorToolsSettings } from './colorTools';
import type { DetailSettings } from './detailTools';
import type { LocalSettings } from './localAdjustments';
import { getGeometry, transformedSize } from './geometry.ts';
import type { GeometrySettings } from './geometry';
import { PixelClient } from './pixelClient.ts';
import type { History } from './editHistory';
import type { NativeSettings } from './nativeSettings';
import { preflightImage } from './imagePreflight.ts';
import { applyFilmLook } from './filmLook.ts';
import type { FilmLook } from './filmLook.ts';
import type { ExternalLutReference } from './externalLut.ts';
import { histogram, showClipping } from './histogram.ts';
import { waitFrame16 } from './frame16Resources.ts';
import { canvasPhotoEffects, capturePalette, framePhotoEffects, informationFooter, paintPalette, paintPhotoBorder } from './frame-ui/photoEffects.ts';
import { captureFramePhoto, visiblePhotoBounds } from './frame-ui/previewCapture.ts';
import type { FramePreviewCapture } from './frame-ui/previewCapture.ts';
import { addDecorationHandle, captureFooterBounds, decorationDelta, offsetDecoration, placeDecorationText } from './frame-ui/decorationPlacement.ts';
import { isGroupedCaptureRole, paintLegacyCaptureBlock, setGroupedCaptureTypography, visibleTextInk } from './frame-ui/footerRenderer.ts';
import type { CaptureLogoPaint, GroupedCaptureText } from './frame-ui/footerRenderer.ts';
import { maxPhotoEdge, maxPhotoPixels } from './photoLimits.ts';

export type { Adjustments } from './adjustments';
export type Frame = FrameKind;
export type FrameSettings = DesignFrameSettings;
type LookSettings = { filmLook?: FilmLook };
export type Edit = Adjustments & ColorDetailSettings & ColorToolsSettings & DetailSettings & LocalSettings & GeometrySettings & FrameSettings & LookSettings;
export type NativeEdit = FrameSettings & LookSettings & { native: NativeSettings; cubeLook?: ExternalLutReference };
type PhotoSource = { id: string; name: string; src: string; width: number; height: number; original?: { src: string; width: number; height: number }; credit?: { label: string; url: string }; metadata?: CaptureMetadata };
export type Photo = PhotoSource & (
  { engine?: 'canvas'; edit: Edit; history?: History<Edit> } |
  { engine: 'lightcraft'; edit: NativeEdit; history?: History<NativeEdit> }
);
type PhotoSize = Pick<PhotoSource, 'width' | 'height'>;

export function canvasPrintSourceSize(photo: Pick<Extract<Photo, { engine?: 'canvas' }>, 'original' | 'edit'>): PhotoSize | undefined {
  if (!hasPrintFrameOutput(photo.edit.frameOutput) || !photo.original) return;
  const { width, height } = photo.original;
  return { width, height };
}

export function snapshotPhotoForRender(photo: Extract<Photo, { engine: 'lightcraft' }>): Extract<Photo, { engine: 'lightcraft' }>;
export function snapshotPhotoForRender(photo: Photo): Photo;
export function snapshotPhotoForRender(photo: Photo): Photo {
  // Undo records belong to the editable workspace photo.
  const snapshot = { ...photo };
  delete snapshot.history;
  return structuredClone(snapshot);
}

export const initialEdit: Edit = {
  ...defaultAdjustments,
  frame: 'white', frameWidth: 6, caption: '',
};

export const frameNames: Record<Frame, string> = { none: '없음', white: '웜 화이트', instant: '즉석사진풍', ...designNames };

export const demoPhotos: Photo[] = [
  { id: 'mountains', name: '산과 호수 사이', src: '/demo/fronalpstock.jpg', width: 1280, height: 575,
    credit: { label: 'Hannes Röst · CC BY-SA 3.0', url: 'https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg' },
    edit: { ...initialEdit } },
  { id: 'dunes', name: '사막의 오후', src: '/demo/dunes.svg', width: 1400, height: 1600,
    edit: { ...initialEdit, frame: 'instant' } },
];

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('이미지를 읽을 수 없습니다. 다른 JPG·PNG를 선택해 주세요.'));
    image.src = src;
  });
}

export function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG를 만들지 못했습니다. 다시 시도해 주세요.')), 'image/png');
  });
}

type BasicFrameGeometry = { width: number; height: number; scale: number; x: number; y: number; imageWidth: number; imageHeight: number;
  outputFooter?: { x: number; y: number; width: number; height: number }; card?: FrameCard; footerHeight?: FooterHeightMetrics };

function basicLogoBrand(edit: DesignFrameSettings, metadata?: CaptureMetadata) {
  const design = edit.frameDesign;
  const logo = edit.frame === 'instant' ? design?.instantLogo : edit.frame === 'white' ? design?.whiteLogo : undefined;
  if (!logo) return;
  const id = logo === 'auto'
    ? resolveCaptureBrand(metadata, design?.acceptScannerExif, design?.metadataOverrides?.camera ?? design?.cameraLabel, design?.fields)
    : logo;
  return brandCatalog.find(brand => brand.id === id);
}

export function basicFooter(geometry: BasicFrameGeometry) {
  return informationFooter(geometry);
}

function sharesBasicLogoSpace(edit: DesignFrameSettings) {
  const position = edit.frameDesign?.decorationPositions?.logo;
  // Stored 0.1.48 positions released the stack. New drags preserve its original footprint.
  return !!position && !('keepReserve' in position && position.keepReserve === true);
}

function basicLogoHeight(width: number, shortEdge: number, brand: NonNullable<ReturnType<typeof basicLogoBrand>>) {
  return Math.min(shortEdge * .10, width * .28 * brand.height / brand.width);
}

function basicFooterMinimum(edit: DesignFrameSettings, metadata: CaptureMetadata | undefined, width: number, shortEdge: number, textSpace: number) {
  const brand = basicLogoBrand(edit, metadata);
  if (!brand) return textSpace;
  const scale = captureBlockHeight(edit) === undefined ? (edit.frameDesign?.basicLogoSizePercent ?? 100) / 100 : 1;
  const logoHeight = basicLogoHeight(width, shortEdge, brand) * scale;
  const stack = logoHeight + (sharesBasicLogoSpace(edit) ? 0 : textSpace);
  return Math.max(textSpace, Math.min(stack + shortEdge * .05, stack / .76));
}

export function basicLogoMark(geometry: BasicFrameGeometry, edit: DesignFrameSettings, metadata?: CaptureMetadata) {
  const brand = basicLogoBrand(edit, metadata);
  if (!brand) return;
  const footer = basicFooter(geometry);
  if (footer.height <= 0) return;
  const shortEdge = Math.min(geometry.imageWidth, geometry.imageHeight);
  const padding = Math.min(shortEdge * .025, footer.height * .12);
  const logoScale = captureBlockHeight(edit) === undefined ? (edit.frameDesign?.basicLogoSizePercent ?? 100) / 100 : 1;
  const height = Math.min(basicLogoHeight(footer.width, shortEdge, brand) * logoScale, footer.height - 2 * padding);
  const width = height * brand.width / brand.height;
  const box = { x: footer.x + (footer.width - width) / 2, y: footer.y + footer.height - padding - height, width, height };
  const position = edit.frameDesign?.decorationPositions?.logo;
  return { brand, ...offsetDecoration(box, decorationDelta(footer, box, position)), footer, frame: geometry,
    reserve: height + padding * 2, dark: isDarkFramePaper(edit) };
}

function drawBasicLogo(context: CanvasRenderingContext2D, image: HTMLImageElement,
  mark: NonNullable<ReturnType<typeof basicLogoMark>>, density: number) {
  if (mark.dark) {
    const tint = mark.brand.neutralMonochrome ? '#ffffff' : undefined;
    const badge = tint ? undefined : logoBadge(image, frameBackgrounds.black);
    paintLogo(context, image, logoPlacement(mark.brand, mark, badge), badge, tint, density);
  } else context.drawImage(image, mark.x, mark.y, mark.width, mark.height);
}

export async function paintBasicLogo(context: CanvasRenderingContext2D, mark: NonNullable<ReturnType<typeof basicLogoMark>>,
  capture?: FramePreviewCapture, signal?: AbortSignal, density = 1) {
  signal?.throwIfAborted();
  const image = await waitFrame16(loadBrand(mark.brand), signal);
  signal?.throwIfAborted();
  drawBasicLogo(context, image, mark, density);
  if (capture) capture.logo = mark.brand.label;
  addDecorationHandle(capture, mark.frame, mark.footer, 'logo', mark.brand.label, mark);
}

export function frameGeometry(width: number, height: number, edit: Edit, maxEdge: number, metadata?: CaptureMetadata): BasicFrameGeometry {
  ({ width, height } = transformedSize(width, height, edit));
  if (isDesignedFrame(edit.frame)) return designedGeometry(width, height, edit, maxEdge);
  const shortEdge = Math.min(width, height);
  const sides = frameMargins(edit);
  const margin = edit.frame === 'none' ? 0 : Math.round(Math.min(width, height) * edit.frameWidth / 100);
  const independent = edit.frame !== 'none' && edit.frameMargins !== undefined;
  const top = independent ? Math.round(shortEdge * sides.top / 100) : margin;
  const left = independent ? Math.round(shortEdge * sides.left / 100) : margin;
  const right = independent ? Math.round(shortEdge * sides.right / 100) : margin;
  const text = frameTextLayout(edit, metadata, shortEdge);
  const textSpace = text.lines.length ? text.height + shortEdge * 0.04 : 0;
  const logoSpace = basicLogoBrand(edit, metadata) ? shortEdge * (.06 + (edit.frameDesign?.basicLogoSizePercent ?? 100) / 1000) : 0;
  const instantFooterHeight = edit.frame === 'instant' ? edit.frameDesign?.instantFooterHeight : undefined;
  const minimumBottom = independent ? Math.round(shortEdge * sides.bottom / 100) : edit.frame === 'instant' ? margin * 2.8 : margin;
  const sharedFooter = instantFooterHeight !== undefined && sharesBasicLogoSpace(edit);
  const automatic = edit.frame === 'none' ? 0 : instantFooterHeight === undefined
    ? Math.max(minimumBottom, textSpace + logoSpace)
    : Math.max(Math.round(shortEdge * instantFooterHeight / 100), sharedFooter ? Math.max(textSpace, logoSpace) : textSpace + logoSpace);
  const requested = activeFrameFooterHeight(edit);
  const footerHeight: FooterHeightMetrics | undefined = requested === undefined ? undefined : {};
  const paletteMinimum = edit.frame !== 'none' && edit.frameDesign?.palette
    ? Math.max(3, shortEdge * .08, textSpace + logoSpace + shortEdge * .055) : 0;
  const bottom = resolveFooterHeight(shortEdge, Math.max(automatic, paletteMinimum), requested,
    requested === undefined ? 0 : Math.max(paletteMinimum, basicFooterMinimum(edit, metadata, width, shortEdge, textSpace)), footerHeight);
  const totalWidth = width + left + right;
  const totalHeight = height + top + bottom;
  const rounded = edit.frame !== 'none' && edit.frameDesign?.roundedCorners === true;
  let result: BasicFrameGeometry;
  const output = edit.frameOutput;
  if (output !== undefined) {
    if (!validateFrameOutput(output)) throw new Error('완성본 비율·mm·DPI 규격이 올바르지 않습니다.');
    const outerCard = output.mode === 'matte' ? output.inner === undefined : hasFrameOutputColors(output);
    const cardHeight = outerCard && requested === undefined ? Math.round(totalHeight) : totalHeight;
    const drawRect = { x: left, y: top, width, height };
    const layout = applyFrameOutput({ width: totalWidth, height: cardHeight, scale: 1, x: left, y: top, imageWidth: width, imageHeight: height,
      drawRect, photoWindow: drawRect, footer: { x: left, y: top + height, width, height: outerCard && requested === undefined ? cardHeight - top - height : bottom } }, output, maxEdge);
    if (layout.card) {
      const { width, height, scale, x, y, imageWidth, imageHeight, footer: outputFooter, card } = layout;
      result = { width, height, scale, x, y, imageWidth, imageHeight, outputFooter, card };
    } else {
      const x = Math.min(layout.width - 1, Math.round(layout.x)), y = Math.min(layout.height - 1, Math.round(layout.y));
      result = { width: layout.width, height: layout.height, scale: layout.scale, x, y,
        imageWidth: Math.min(width, layout.width - x, Math.max(1, Math.round(layout.imageWidth))),
        imageHeight: Math.min(height, layout.height - y, Math.max(1, Math.round(layout.imageHeight))), outputFooter: layout.footer };
      if (requested !== undefined) {
        const footerY = y + result.imageHeight;
        result.outputFooter = { x, y: footerY, width: result.imageWidth,
          height: Math.max(0, Math.min(bottom * layout.scale, layout.height - footerY)) };
      }
    }
  } else {
    const scale = Math.min(1, maxEdge / Math.max(totalWidth, totalHeight));
    result = {
      scale,
      width: Math.max(1, Math.round(totalWidth * scale)),
      height: Math.max(1, Math.round(totalHeight * scale)),
      x: Math.round(left * scale), y: Math.round(top * scale),
      imageWidth: Math.max(1, Math.round(width * scale)),
      imageHeight: Math.max(1, Math.round(height * scale)),
    };
    if (requested !== undefined) {
      result.y = Math.min(result.y, result.height - 1);
      result.imageHeight = Math.min(result.height - result.y, Math.max(1, Math.round((top + height) * scale) - result.y));
    }
  }
  checkFinishedFrameSize(result.width, result.height);
  if (footerHeight) result.footerHeight = footerHeight;
  if (rounded) result.card = roundedFrameCard(result, studioOptions(edit).radius);
  return result;
}

// A print layout can use the original dimensions while sampling the decoded preview pixels.
export async function renderPhoto(image: HTMLImageElement, edit: Edit, maxEdge: number, before = false, metadata?: CaptureMetadata, client?: PixelClient, clipping = false, previewEdge?: number,
  capturePreview?: FramePreviewCapture, layoutSource?: PhotoSize): Promise<{ canvas: HTMLCanvasElement; histogram: import('./histogram').Histogram; preLookHistogram?: import('./histogram').Histogram; backend: string; milliseconds: number; geometry: BasicFrameGeometry; warnings?: string[] }> {
  const start = performance.now();
  const { width, height } = layoutSource ?? { width: image.naturalWidth, height: image.naturalHeight };
  if (usesFramePlan(edit)) {
    const frame = structuredClone(edit), capture = metadata ? structuredClone(metadata) : undefined;
    const size = transformedSize(width, height, frame);
    const plan = await planDesignedFrame(size.width, size.height, frame, capture, maxEdge);
    const { geometry } = plan;
    const edge = Math.max(geometry.imageWidth, geometry.imageHeight);
    if (Math.ceil(edge) > maxPhotoEdge) throw new Error(`프레임 안 사진 영역의 긴 변이 ${maxPhotoEdge}px를 넘습니다. 사진을 자르거나 프레임의 전체 보기 방식을 선택해 주세요.`);
    const photo = await renderPhoto(image, { ...frame, frame: 'none', frameOutput: undefined },
      Math.ceil(edge), before, capture, client, clipping, undefined, undefined, layoutSource);
    try {
      if (capturePreview) captureFramePhoto(capturePreview, photo.canvas, 0, 0, photo.canvas.width, photo.canvas.height, frame.frame === 'vertical-band');
      const composed = await composeDesignedFrame(photo.canvas, frame, capture, maxEdge, plan, previewEdge, false, capturePreview);
      return { ...photo, ...composed, geometry, milliseconds: performance.now() - start };
    } finally { photo.canvas.width = photo.canvas.height = 0; }
  }
  const geometry = frameGeometry(width, height, edit, maxEdge, metadata);
  const { x, y, imageWidth: w, imageHeight: h } = geometry;
  if (w * h > maxPhotoPixels || Math.max(w, h) > maxPhotoEdge) throw new Error(`보정 사진은 6,400만 화소·긴 변 ${maxPhotoEdge}px까지 지원합니다. 출력 크기를 줄여 주세요.`);
  const canvas = document.createElement('canvas');
  canvas.width = geometry.width;
  canvas.height = geometry.height;
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('이 브라우저에서는 캔버스를 사용할 수 없습니다.');
    context.fillStyle = frameBackgroundColor(edit);
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (edit.frameOutput?.mode === 'matte' || hasFrameOutputColors(edit.frameOutput)) {
      // Keep the photo's pixel operations on an integer raster and draw it at the centered card's subpixel position.
      const photo = await renderPhoto(image, { ...edit, frame: 'none', frameOutput: undefined },
        Math.ceil(Math.max(w, h)), before, metadata, client, clipping, undefined, undefined, layoutSource);
      try {
        if (capturePreview) captureFramePhoto(capturePreview, photo.canvas);
        context.drawImage(photo.canvas, x, y, w, h);
        const framed = await finishBasicFrame(context, geometry, width, height, edit, metadata, previewEdge, capturePreview);
        return { ...photo, canvas: framed, geometry, milliseconds: performance.now() - start };
      } finally { photo.canvas.width = photo.canvas.height = 0; }
    }
    const transform = getGeometry(edit);
    context.save();
    context.translate(x + w / 2, y + h / 2);
    context.scale(transform.flipX ? -1 : 1, transform.flipY ? -1 : 1);
    context.rotate(transform.rotation * Math.PI / 180);
    const drawW = transform.rotation % 180 ? h : w, drawH = transform.rotation % 180 ? w : h;
    context.drawImage(image, transform.x * image.naturalWidth, transform.y * image.naturalHeight,
      transform.width * image.naturalWidth, transform.height * image.naturalHeight, -drawW / 2, -drawH / 2, drawW, drawH);
    context.restore();
    const processor = client ?? new PixelClient();
    let pixels;
    const look = before ? undefined : edit.filmLook;
    try { pixels = await processor.process(() => context.getImageData(x, y, w, h), edit, before, clipping); }
    finally { if (!client) processor.dispose(); }
    const preLookHistogram = before ? undefined : pixels.preLookHistogram ?? pixels.histogram;
    if (look?.strength && !pixels.preLookHistogram) {
      await applyFilmLook(pixels.data, 4, look);
      pixels.histogram = histogram(pixels.data);
      if (clipping) showClipping(pixels.data);
    }
    context.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), w, h), x, y);
    if (capturePreview) captureFramePhoto(capturePreview, canvas, x, y, w, h);
    const framed = await finishBasicFrame(context, geometry, width, height, edit, metadata, previewEdge, capturePreview);
    return { canvas: framed, histogram: pixels.histogram, preLookHistogram, backend: pixels.backend, geometry, milliseconds: performance.now() - start };
  } catch (error) { canvas.width = canvas.height = 0; throw error; }
}

export async function readyBasicDecorationFonts(edit: FrameSettings & GeometrySettings, width: number, height: number,
  metadata?: CaptureMetadata, signal?: AbortSignal) {
  const styles = edit.frameDesign?.decorationStyles;
  const fonts = document.fonts;
  const grouped = edit.frameDesign?.captureBlock;
  if (edit.frame === 'none' || (!styles && !grouped) || !fonts) return;
  const size = transformedSize(width, height, edit);
  const lines = frameTextLayout(edit, metadata, Math.min(size.width, size.height)).lines;
  await waitFrame16(fonts.ready, signal);
  const styled = Object.entries(styles ?? {}).flatMap(([id, style]) => {
    if (!style || (style.font === undefined && style.weight === undefined)) return [];
    return lines.flatMap(line => {
      const part = line.parts?.find(part => part.id === id);
      if (!part) return [];
      const family = captionFontFamily(style.font ?? edit.captionFont);
      return [fonts.load((style.weight ?? 400) + ' ' + line.size + 'px ' + family, part.text)];
    });
  });
  if (grouped) {
    const family = captionFontFamily(edit.captionFont);
    for (const line of lines) styled.push(fonts.load('400 ' + line.size + 'px ' + family, line.text));
  }
  await waitFrame16(Promise.all(styled), signal);
}

type BasicCapturePaint = { grouped: GroupedCaptureText; occupied: ReturnType<typeof visibleTextInk>[] };
export function paintFrameText(context: CanvasRenderingContext2D, geometry: ReturnType<typeof frameGeometry>, width: number, height: number, edit: Edit,
  metadata?: CaptureMetadata, drawLine?: (text: string, x: number, y: number) => void, capture?: FramePreviewCapture, block?: BasicCapturePaint) {
  const { x, imageWidth: w } = geometry;
  if (edit.frame !== 'none') {
    const size = transformedSize(width, height, edit);
    const text = frameTextLayout(edit, metadata, Math.min(size.width, size.height));
    const footer = basicFooter(geometry);
    const logo = basicLogoMark(geometry, edit, metadata);
    const sharedFooter = (geometry.footerHeight !== undefined || (edit.frame === 'instant' && edit.frameDesign?.instantFooterHeight !== undefined))
      && sharesBasicLogoSpace(edit);
    const bottomSpace = footer.height - (sharedFooter ? 0 : logo?.reserve ?? 0);
    const textColor = inheritedFrameTextColor(edit);
    context.fillStyle = textColor;
    context.textAlign = edit.captionAlign ?? studioOptions(edit).printAlign ?? 'center';
    context.textBaseline = 'middle';
    const baseX = context.textAlign === 'left' ? x + w * 0.05 : context.textAlign === 'right' ? x + w * 0.95
      : geometry.outputFooter ? geometry.outputFooter.x + geometry.outputFooter.width / 2 : edit.frameMargins === undefined ? geometry.width / 2 : x + w / 2;
    const { textPositionX, textPositionY } = edit.frameDesign ?? {};
    let textX = baseX;
    if (textPositionX !== undefined && text.lines.length) {
      const widths = text.lines.map(line => {
        context.font = Math.max(1, line.size * geometry.scale) + 'px ' + captionFontFamily(edit.captionFont);
        return Math.min(w * .9, context.measureText(line.text).width);
      });
      const groupWidth = Math.max(...widths), freeWidth = Math.max(0, w * .9 - groupWidth);
      const anchor = context.textAlign === 'left' ? 0 : context.textAlign === 'right' ? 1 : .5;
      textX = x + w * .05 + freeWidth * textPositionX + groupWidth * anchor;
    }
    let cursor = footer.y + (bottomSpace - text.height * geometry.scale) * (textPositionY ?? .5);
    const paints = [];
    const align = context.textAlign;
    for (const line of text.lines) {
      const family = captionFontFamily(edit.captionFont);
      let fontSize = Math.max(1, line.size * geometry.scale);
      context.font = `${fontSize}px ${family}`;
      const measured = context.measureText(line.text).width;
      if (measured > w * 0.9) fontSize *= w * 0.9 / measured;
      const y = cursor + line.height * geometry.scale / 2;
      const baseSize = line.size * geometry.scale * 100 / clampFrameStyleSize(edit.captionSize ?? 100);
      paints.push({ x: textX, y, text: line.text, row: line, align, baseSize, font: `${fontSize}px ${family}` });
      cursor += line.height * geometry.scale;
    }
    for (const line of placeDecorationText(context, paints, geometry, footer, edit.frameDesign?.decorationPositions, capture, undefined, edit, block?.grouped)) {
      context.font = line.font;
      context.fillStyle = line.color ?? textColor;
      const { x, y, clip } = line;
      if (drawLine) drawLine(line.text, x, y);
      else if (clip) {
        context.save();
        context.beginPath();
        context.rect(clip.x, clip.y, clip.width, clip.height);
        context.clip();
        context.fillText(line.text, x, y);
        context.restore();
      }
      else context.fillText(line.text, x, y);
      if (block) block.occupied.push(visibleTextInk(context, line));
      capture?.lines.push({ text: line.text, align });
    }
    if (block) {
      const inherited = clampFrameStyleSize(edit.captionSize ?? 100);
      const sized = captureBlockHeight(edit) !== undefined;
      for (const [index, line] of text.lines.entries()) {
        for (const part of line.parts) {
          if (!isGroupedCaptureRole(part.id)) continue;
          const style = edit.frameDesign?.decorationStyles?.[part.id];
          if (!sized && (part.id !== 'lens' || !style)) continue;
          const size = line.size * geometry.scale;
          setGroupedCaptureTypography(block.grouped, part.id, part.text, paints[index], size * 100 / inherited, size,
            edit.captionFont ?? 'sans', 400, style);
        }
      }
    }
    context.fillStyle = textColor;
  }
}

export async function paintBasicDecorations(context: CanvasRenderingContext2D, geometry: BasicFrameGeometry, width: number, height: number,
  edit: Edit, metadata?: CaptureMetadata, capture?: FramePreviewCapture, signal?: AbortSignal, density = 1) {
  if (edit.frame === 'none') return;
  const block: BasicCapturePaint | undefined = edit.frameDesign?.captureBlock ? { grouped: {}, occupied: [] } : undefined;
  paintFrameText(context, geometry, width, height, edit, metadata, undefined, capture, block);
  const mark = basicLogoMark(geometry, edit, metadata);
  if (!block) {
    if (mark) await paintBasicLogo(context, mark, capture, signal, density);
    return;
  }
  signal?.throwIfAborted();
  let logo: CaptureLogoPaint | undefined;
  if (mark) {
    const image = await waitFrame16(loadBrand(mark.brand), signal);
    logo = { box: mark, label: mark.brand.label, draw: box => drawBasicLogo(context, image, { ...mark, ...box }, density) };
    if (captureBlockHeight(edit) !== undefined) {
      const sizePercent = clampFrameStyleSize(frameLogoSize(edit));
      const height = basicLogoHeight(mark.footer.width, Math.min(geometry.imageWidth, geometry.imageHeight), mark.brand);
      logo.preferred = { height: height * sizePercent / 100, aspect: mark.brand.width / mark.brand.height, sizePercent };
    }
  }
  signal?.throwIfAborted();
  paintLegacyCaptureBlock(context, block.grouped, logo, basicFooter(geometry), geometry, block.occupied,
    Math.min(geometry.imageWidth, geometry.imageHeight), designOptions(edit).separator, inheritedFrameTextColor(edit), capture,
    geometry.card, edit.frameDesign?.captureBlockPositions?.[edit.frame], captureBlockHeight(edit));
}

export async function finishBasicFrame(context: CanvasRenderingContext2D, geometry: ReturnType<typeof frameGeometry>, width: number, height: number, edit: Edit,
  metadata?: CaptureMetadata, previewEdge?: number, capture?: FramePreviewCapture) {
  const { canvas } = context;
  const density = edit.frame === 'none' ? 1 : framePreviewDensity(geometry, previewEdge);
  const effects = framePhotoEffects(edit, geometry);
  if (capture && edit.frame !== 'none') {
    const footer = basicFooter(geometry);
    captureFooterBounds(capture, geometry, footer);
    if (capture.footerLayout) {
      const { x, y, imageWidth, imageHeight } = geometry;
      capture.footerLayout.photoBounds = visiblePhotoBounds(geometry, { x, y, width: imageWidth, height: imageHeight });
    }
    const size = transformedSize(width, height, edit);
    capture.footerHeightPercent = geometry.footerHeight?.footerHeightPercent
      ?? Math.max(0, footer.height) / (Math.min(size.width, size.height) * geometry.scale) * 100;
    capture.minFooterHeightPercent = geometry.footerHeight?.minFooterHeightPercent;
  }
  const area = { x: geometry.x, y: geometry.y, width: geometry.imageWidth, height: geometry.imageHeight };
  const resolved = effects && canvasPhotoEffects(effects, canvas, area, area, area);
  const swatches = resolved?.swatches;
  paintPhotoBorder(context, resolved?.photoBorder);
  const finish = (target: CanvasRenderingContext2D, scale = 1) => {
    paintPalette(target, swatches);
    capturePalette(capture, geometry, effects?.paletteArea, swatches);
    paintFrameCard(target, geometry.card, scale);
    return target.canvas;
  };
  await readyBasicDecorationFonts(edit, width, height, metadata);
  if (density === 1) {
    await paintBasicDecorations(context, geometry, width, height, edit, metadata, capture);
    return finish(context);
  }
  if (!swatches?.length && !basicLogoMark(geometry, edit, metadata)
    && !frameTextLayout(edit, metadata, Math.min(width, height)).lines.length) return finish(context);
  const display = document.createElement('canvas');
  try {
    display.width = Math.round(geometry.width * density); display.height = Math.round(geometry.height * density);
    const target = display.getContext('2d');
    if (!target) throw new Error('프레임을 그릴 수 없습니다.');
    target.imageSmoothingQuality = 'high';
    target.drawImage(canvas, 0, 0, display.width, display.height);
    target.scale(density, density);
    await paintBasicDecorations(target, geometry, width, height, edit, metadata, capture, undefined, density);
    finish(target, density);
    canvas.width = canvas.height = 0;
    return display;
  } catch (error) { display.width = display.height = 0; throw error; }
}

/** A small list image, owned by the session and never used for editing or export. */
export function libraryThumbnail(source: ImageBitmap | HTMLCanvasElement): string | undefined {
  const scale = 192 / Math.max(source.width, source.height);
  if (scale >= 1 || typeof document === 'undefined') return;
  const canvas = document.createElement('canvas');
  try {
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/png');
    if (url.startsWith('data:image/png;base64,')) return url;
  } catch { /* The original working image remains a valid list source. */ }
  finally { canvas.width = canvas.height = 0; }
}

export async function prepareImport(file: File): Promise<{ blob: Blob; thumbnail?: string; width: number; height: number; originalWidth: number; originalHeight: number; metadata: CaptureMetadata }> {
  if (!/\.(jpe?g|png)$/i.test(file.name) || (file.type && !['image/jpeg', 'image/png'].includes(file.type))) {
    throw new Error(`${file.name}: JPG·PNG만 지원합니다. TIFF·RAW는 아직 열 수 없습니다.`);
  }
  if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name}: 시제품에서는 파일당 20MB까지 열 수 있습니다.`);
  await preflightImage(file);
  const inputUrl = URL.createObjectURL(file);
  let bitmap: ImageBitmap | undefined;
  try {
    const image = await loadImage(inputUrl);
    const pixels = image.naturalWidth * image.naturalHeight;
    if (!pixels || pixels > 40_000_000) throw new Error(`${file.name}: 시제품에서는 4,000만 화소 이하만 지원합니다.`);
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('이미지를 준비하지 못했습니다.');
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high', imageOrientation: 'from-image' });
      context.drawImage(bitmap, 0, 0, width, height);
    } else {
      context.drawImage(image, 0, 0, width, height);
    }
    const [blob, metadata] = await Promise.all([canvasBlob(canvas), readCaptureMetadata(file)]);
    return { blob, width, height, originalWidth: image.naturalWidth, originalHeight: image.naturalHeight, metadata };
  } finally {
    bitmap?.close();
    URL.revokeObjectURL(inputUrl);
  }
}
