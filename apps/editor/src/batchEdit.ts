import { frameSelectionPatch, hasCaptureValues, missingCaptureValues, patchCaptureValues, validCaptureValues } from './frame-ui/captureValues.ts';
import type { CaptureValues, CaptureVisibility } from './frame-ui/captureValues';
import { curveChannels, curveInputs, hslBands } from './colorDetails.ts';
import { parseRecipe } from './editRecipe.ts';
import { emptyHistory, historyBatchHead, recordEdit, travelHistory } from './editHistory.ts';
import type { BatchTransaction } from './editHistory';
import type { Edit, NativeEdit, Photo } from './editor';
import { availableExternalLut, validExternalLut } from './externalLut.ts';
import { validFilmLook } from './filmLook.ts';
import { replaceFilmLook, sameFilmLook } from './lookEdit.ts';
import { applyNativeColorPatch } from './nativeColorPatch.ts';
import type { NativeColorPatch } from './nativeColorPatch';
import { nativeSchema, parseNativeSettings, serializeNativeSettings } from './nativeSettings.ts';
import type { NativeSettings } from './nativeSettings';
import { workspaceLimits } from './workspaceDocument.ts';
import { designOptions } from './frame-ui/settings.ts';
import { validFrameOutput } from './frame-ui/output.ts';
import { studioPatch } from './frame-ui/studio.ts';
import { coverText, extractFrameStyle, extractRollStyle, frameStylePatch } from './frame-ui/styleLibrary.ts';
import type { FrameStyle } from './frame-ui/styleLibrary';

export type BatchEngine = 'canvas' | 'lightcraft';
type Data = Record<string, unknown>;
type Direction = 'undo' | 'redo';
type Preflight = (next: Photo[]) => void;
type PreparedEdit = (batch: BatchTransaction) => Photo;
type Entry = { field: string; label: string; path: string[]; value: unknown; neutral?: unknown; minVersion?: number };
const patchBrand = Symbol('BatchPatch');
export type BatchPatch = Readonly<{ engine: BatchEngine; [patchBrand]: true }>;
const patchEntries = new WeakMap<BatchPatch, Entry[]>();

const canvasLabels: Record<string, string> = {
  exposure: '노출', contrast: '대비', highlights: '하이라이트', shadows: '그림자', whites: '흰색', blacks: '검정',
  brightness: '밝기', temperature: '온도', saturation: '채도', vibrance: '생동감',
  whiteBalance: '화이트 밸런스', warmth: '따뜻함', tint: '색조', blackWhite: '흑백 믹서', enabled: '켜기',
  grading: '색상 그레이딩', midtones: '중간톤', balance: '명암대 균형', hue: '색상', lightness: '명도',
  sharpen: '선명도', texture: '텍스처', clarity: '명료도', luminanceNoise: '휘도 노이즈 감소',
  chromaNoise: '색상 노이즈 감소', vignette: '비네팅', grain: '그레인',
  ...Object.fromEntries(hslBands.map(({ key, label }) => [key, label])),
};

function canvasEntries(text: string): Entry[] {
  parseRecipe(text);
  const doc = JSON.parse(text) as { edit: Data };
  if (Object.keys(doc).some(key => !['format', 'version', 'edit'].includes(key)))
    throw new Error('보정 레시피에 지원하지 않는 최상위 항목이 있습니다.');
  // JSON.parse validates syntax but discards duplicate keys, including escaped spellings.
  const objects: (Set<string> | null)[] = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/gs)) {
    const part = token[0];
    if (part === '{' || part === '[') {
      objects.push(part === '{' ? new Set() : null);
      if (objects.length > 20) throw new Error('보정 레시피가 너무 복잡합니다.');
    } else if (part === '}' || part === ']') objects.pop();
    else if (/^\s*:/.test(text.slice(token.index! + part.length))) {
      const key = JSON.parse(part) as string;
      const keys = objects.at(-1)!;
      if (keys.has(key)) throw new Error('중복된 보정 항목이 있습니다.');
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('허용하지 않는 보정 키입니다.');
      keys.add(key);
    }
  }
  const entries: Entry[] = [];
  function visit(input: Data, parent: string[]) {
    for (const [key, value] of Object.entries(input)) {
      const path = [...parent, key];
      if (value && typeof value === 'object' && !Array.isArray(value)) visit(value as Data, path);
      else {
        const label = path[0] === 'curves'
          ? `${curveChannels.find(channel => channel.key === key)!.label} 커브`
          : path.filter(part => !['details', 'effects'].includes(part))
            .map(part => canvasLabels[part] ?? (part === 'hsl' ? 'HSL' : part)).join(' · ');
        entries.push({ field: path.join('.'), path, label, value,
          neutral: path[0] === 'curves' ? curveInputs : typeof value === 'boolean' ? false : 0 });
      }
    }
  }
  visit(doc.edit, []);
  return entries;
}

function recipeEntries(engine: BatchEngine, text: string): Entry[] {
  if (engine === 'canvas') return canvasEntries(text);
  if (engine !== 'lightcraft') throw new Error('지원하지 않는 보정 엔진입니다.');
  const recipe = parseNativeSettings(text);
  if (Object.hasOwn(recipe, 'composition') || Object.hasOwn(recipe, 'masks'))
    throw new Error('구도나 마스크를 포함한 레시피는 일괄 적용할 수 없습니다. 색감 레시피를 사용해 주세요.');
  const entries: Entry[] = [];
  for (const spec of nativeSchema.controls) if (Object.hasOwn(recipe.controls, spec.id)) {
    entries.push({ field: `controls.${spec.id}`, path: ['controls', spec.id], label: spec.label,
      value: recipe.controls[spec.id], neutral: spec.default, minVersion: spec.minVersion });
  }
  for (const [channel, points] of Object.entries(recipe.curves ?? {})) {
    entries.push({ field: `curves.${channel}`, path: ['curves', channel], value: points, neutral: [],
      label: channel === 'master' ? 'RGB 커브' : `${canvasLabels[channel]} 커브` });
  }
  if (recipe.treatment !== undefined) entries.push({ field: 'treatment', path: ['treatment'], label: '색상/흑백 처리', value: recipe.treatment, neutral: 'color', minVersion: 2 });
  if (recipe.grainSeed !== undefined) entries.push({ field: 'grainSeed', path: ['grainSeed'], label: '그레인 패턴', value: recipe.grainSeed, neutral: 0, minVersion: 2 });
  return entries;
}

export function batchRecipeFields(engine: BatchEngine, text: string): { field: string; label: string }[] {
  return recipeEntries(engine, text).map(({ field, label }) => ({ field, label }));
}

export function createBatchPatch(engine: BatchEngine, text: string, fields: readonly string[]): BatchPatch {
  if (!fields.length || new Set(fields).size !== fields.length) throw new Error('서로 다른 보정 항목을 하나 이상 선택해 주세요.');
  const available = new Map(recipeEntries(engine, text).map(entry => [entry.field, entry]));
  const entries = Array.from(fields, field => {
    const entry = available.get(field);
    if (!entry) throw new Error(`레시피에 없는 보정 항목입니다: ${field}`);
    return entry;
  });
  const patch: BatchPatch = Object.freeze({ engine, [patchBrand]: true as const });
  patchEntries.set(patch, entries);
  return patch;
}

function canvasDefaults(group: string, depth: number): Data {
  // Only a newly created container needs the neutral siblings required by workspace storage.
  if (group === 'whiteBalance') return { warmth: 0, tint: 0 };
  if (group === 'blackWhite') return { enabled: false, red: 0, green: 0, blue: 0 };
  if (depth === 1 && group === 'hsl') return { hue: 0, saturation: 0, lightness: 0 };
  if (depth === 1 && group === 'grading') return { hue: 0, saturation: 0 };
  return {};
}

function sameLeaf(left: unknown, right: unknown): boolean {
  return left === right || (Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
    left.every((value, index) => value === right[index] || (value && right[index] &&
      typeof value === 'object' && typeof right[index] === 'object' &&
      value.x === right[index].x && value.y === right[index].y)));
}

const identityNativeCurve = (value: unknown): boolean => Array.isArray(value) && value.every(point => point.x === point.y);

function applyEntry<T extends Edit | NativeSettings>(source: T, entry: Entry, canvas: boolean): T {
  function replace(data: Data, depth = 0): Data {
    const key = entry.path[depth], previous = data[key];
    if (depth === entry.path.length - 1) {
      if (sameLeaf(previous ?? entry.neutral, entry.value)) return data;
      if (!canvas && entry.path[0] === 'curves' && identityNativeCurve(previous ?? entry.neutral) && identityNativeCurve(entry.value)) return data;
      const next = { ...data };
      // Native control reset follows the existing controls UI and restores engine defaults.
      if (!canvas && entry.path[0] === 'controls' && entry.value === entry.neutral) delete next[key];
      else next[key] = structuredClone(entry.value);
      return next;
    }
    const child = (previous as Data | undefined) ?? (canvas ? canvasDefaults(entry.path[0], depth) : {});
    const changed = replace(child, depth + 1);
    return child === changed ? data : { ...data, [key]: changed };
  }
  return replace(source) as T;
}

function photoIndex(photos: Photo[]): Map<string, Photo> {
  const index = new Map(photos.map(photo => [photo.id, photo]));
  if (photos.length > workspaceLimits.photos || index.size !== photos.length)
    throw new Error(`작업에는 서로 다른 사진을 최대 ${workspaceLimits.photos}장까지 열 수 있습니다.`);
  return index;
}

function commit(next: Photo[], preflight: Preflight): Photo[] {
  const result: unknown = preflight(next);
  if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(result).catch(() => {});
    throw new Error('작업 검증은 동기로 완료해야 합니다.');
  }
  return next;
}

function prepareNativeEdit(photo: Extract<Photo, { engine: 'lightcraft' }>, native: NativeSettings): PreparedEdit {
  const previous = photo.edit, history = photo.history ?? emptyHistory<NativeEdit>();
  const edit = { ...previous, native };
  return batch => ({ ...photo, edit, history: recordEdit(history, previous, edit, undefined, batch) });
}

function prepareEdit(photo: Photo, entries: Entry[]): PreparedEdit | undefined {
  if (photo.engine === 'lightcraft') {
    let native = photo.edit.native;
    for (const entry of entries) {
      const next = applyEntry(native, entry, false);
      native = next !== native && next.version === 1 && entry.minVersion === 2 ? { ...next, version: 2 } : next;
    }
    if (native === photo.edit.native) return;
    serializeNativeSettings(native);
    return prepareNativeEdit(photo, native);
  }
  const edit = entries.reduce((current, entry) => applyEntry(current, entry, true), photo.edit);
  if (edit !== photo.edit)
    return batch => ({ ...photo, edit, history: recordEdit(photo.history ?? emptyHistory(), photo.edit, edit, undefined, batch) });
}

function applySelectedBatch(photos: Photo[], targetIds: readonly string[],
  prepare: (photo: Photo, index: number) => PreparedEdit | undefined, preflight: Preflight): Photo[] {
  const index = photoIndex(photos);
  if (targetIds.length > workspaceLimits.photos)
    throw new Error(`사진을 최대 ${workspaceLimits.photos}장까지 선택할 수 있습니다.`);
  if (!targetIds.length || new Set(targetIds).size !== targetIds.length)
    throw new Error('서로 다른 사진을 한 장 이상 선택해 주세요.');
  const targets = Array.from(targetIds, id => {
    const photo = index.get(id);
    if (!photo) throw new Error('선택한 사진이 작업에서 사라졌습니다.');
    return photo;
  });
  const changed = new Map<string, PreparedEdit>();
  for (const [position, photo] of targets.entries()) {
    const prepared = prepare(photo, position);
    if (prepared) changed.set(photo.id, prepared);
  }
  if (!changed.size) return photos;
  const batch: BatchTransaction = Object.freeze({ id: crypto.randomUUID(), members: Object.freeze([...changed.keys()].sort()) });
  return commit(photos.map(photo => changed.get(photo.id)?.(batch) ?? photo), preflight);
}

export function applyBatchPatch(photos: Photo[], targetIds: readonly string[], patch: BatchPatch, preflight: Preflight): Photo[] {
  const entries = patchEntries.get(patch);
  if (!entries) throw new Error('검증된 일괄 보정 항목이 필요합니다.');
  return applySelectedBatch(photos, targetIds, photo => {
    if ((photo.engine ?? 'canvas') !== patch.engine) throw new Error('같은 보정 엔진의 사진만 일괄 적용할 수 있습니다.');
    return prepareEdit(photo, entries);
  }, preflight);
}

export function applyNativePresetBatch(photos: Photo[], targets: readonly { id: string; strength: number }[],
  patch: NativeColorPatch, preflight: Preflight): Photo[] {
  return applySelectedBatch(photos, targets.map(({ id }) => id), (photo, index) => {
    if (photo.engine !== 'lightcraft') throw new Error('같은 보정 엔진의 사진만 일괄 적용할 수 있습니다.');
    const previous = photo.edit.native;
    const { controls } = applyNativeColorPatch(previous, patch, targets[index].strength);
    const ids = Object.keys(patch.controls);
    if (!ids.length) throw new Error('적용할 프리셋 보정 항목이 없습니다.');
    if (ids.some(id => previous.controls[id] !== controls[id])) return prepareNativeEdit(photo, { ...previous, controls });
  }, preflight);
}

function styleForTarget(style: FrameStyle, edit: Photo['edit']): FrameStyle {
  if (style.roll) return style;
  const frameEdit = edit.frameDesign?.frameMemory || edit.frameDesign?.studio || style.studio
    ? { ...edit, ...frameSelectionPatch(edit, style.frame) }
    : { ...edit, frame: style.frame };
  const targetOptions = designOptions(frameEdit);
  const fields = [...targetOptions.fields];
  if (style.frame !== 'magazine' && !frameEdit.frameDesign?.fields && edit.filmName?.trim() && !fields.includes('film')) fields.push('film');
  const targetStyle = { ...style, captureFields: [...(frameEdit.captureFields ?? [])] };
  if (style.frameDesign) targetStyle.frameDesign = { ...style.frameDesign, fields, logo: targetOptions.logo, focalLength: targetOptions.focalLength };
  const logoKey = style.frame === 'white' ? 'whiteLogo' : style.frame === 'instant' ? 'instantLogo' : undefined;
  if (logoKey) {
    const layout = { ...style.frameLayout };
    const logo = frameEdit.frameDesign?.[logoKey];
    if (logo === undefined) delete layout[logoKey];
    else layout[logoKey] = logo;
    if (Object.keys(layout).length) targetStyle.frameLayout = layout;
    else delete targetStyle.frameLayout;
  }
  return targetStyle;
}

function prepareFrameBatch(source: Photo, includeRoll: boolean, includePlace: boolean, includeOutput: boolean) {
  const extract = includeRoll ? extractRollStyle : extractFrameStyle;
  const style = extract(source.edit, includePlace);
  const text = includePlace && style.frame === 'magazine' ? coverText(source.edit) : undefined;
  const output = source.edit.frameOutput;
  if (includeOutput && output !== undefined && !validFrameOutput(output, false)) {
    throw new Error('적용할 수 없는 출력 규격입니다.');
  }
  return (edit: Photo['edit']) => {
    const patch = frameStylePatch(styleForTarget(style, edit), edit, includeOutput);
    if (includeOutput && !includeRoll) patch.frameOutput = output && { ...output };
    if (text?.caption) patch.caption = text.caption;
    if (text?.subtitle) {
      Object.assign(patch, studioPatch({ ...edit, ...patch }, { subtitle: text.subtitle }));
    }
    const next = { ...edit, ...patch };
    // Text and output dimensions are not necessarily part of the extracted style.
    if (next.caption !== edit.caption
      || next.frameDesign?.studio?.magazine?.subtitle !== edit.frameDesign?.studio?.magazine?.subtitle
      || (includeOutput && !includeRoll && JSON.stringify(next.frameOutput) !== JSON.stringify(edit.frameOutput))
      || (style.frame === 'instant' && next.frameDesign?.instantFooterHeight !== edit.frameDesign?.instantFooterHeight)
      || JSON.stringify(extract(next)) !== JSON.stringify(extract(edit))) return patch;
  };
}

export function previewFrameBatch(source: Photo, targets: Photo[], includeRoll = false, includePlace = false, includeOutput = includeRoll): Photo[] {
  const patchFor = prepareFrameBatch(source, includeRoll, includePlace, includeOutput);
  return targets.map(photo => {
    const patch = patchFor(photo.edit);
    if (!patch) return photo;
    const preview = { ...photo };
    preview.edit = { ...photo.edit, ...patch };
    return preview;
  });
}

export function applyCaptureBatch(photos: Photo[], targetIds: readonly string[], values: CaptureValues,
  show: boolean | CaptureVisibility, preflight: Preflight, fillMissing = false): Photo[] {
  if (!validCaptureValues(values) || !hasCaptureValues(values)) throw new Error('적용할 촬영 정보를 선택해 주세요.');
  return applySelectedBatch(photos, targetIds, photo => {
    const changes = fillMissing ? missingCaptureValues(photo.edit, photo.metadata, values) : values;
    if (fillMissing && !hasCaptureValues(changes)) return;
    const patch = patchCaptureValues(photo.edit, changes, show);
    if (JSON.stringify({ ...photo.edit, ...patch }) === JSON.stringify(photo.edit)) return;
    if (photo.engine === 'lightcraft') {
      const edit = { ...photo.edit, ...patch };
      return batch => ({ ...photo, edit,
        history: recordEdit(photo.history ?? emptyHistory<NativeEdit>(), photo.edit, edit, undefined, batch) });
    }
    const edit = { ...photo.edit, ...patch };
    return batch => ({ ...photo, edit,
      history: recordEdit(photo.history ?? emptyHistory<Edit>(), photo.edit, edit, undefined, batch) });
  }, preflight);
}

export function applyFrameBatch(photos: Photo[], sourceId: string, targetIds: readonly string[], preflight: Preflight, includeRoll = false, includePlace = false, includeOutput = includeRoll): Photo[] {
  const source = photos.find(photo => photo.id === sourceId);
  if (!source || source.edit.frame === 'none' || targetIds.includes(sourceId)) throw new Error('기준 사진과 다른 사진을 선택해 주세요.');
  const patchFor = prepareFrameBatch(source, includeRoll, includePlace, includeOutput);
  return applySelectedBatch(photos, targetIds, photo => {
    const patch = patchFor(photo.edit);
    if (!patch) return;
    if (photo.engine === 'lightcraft') {
      const edit = { ...photo.edit, ...patch };
      return batch => ({ ...photo, edit,
        history: recordEdit(photo.history ?? emptyHistory<NativeEdit>(), photo.edit, edit, undefined, batch) });
    } else {
      const edit = { ...photo.edit, ...patch };
      return batch => ({ ...photo, edit,
        history: recordEdit(photo.history ?? emptyHistory<Edit>(), photo.edit, edit, undefined, batch) });
    }
  }, preflight);
}

export function applyFilmLookBatch(photos: Photo[], sourceId: string, targetIds: readonly string[], preflight: Preflight): Photo[] {
  const source = photos.find(photo => photo.id === sourceId);
  if (!source) throw new Error('기준 사진이 작업에서 사라졌습니다.');
  if (targetIds.includes(sourceId)) throw new Error('기준 사진과 다른 사진을 선택해 주세요.');
  const look = (source.engine === 'lightcraft' ? source.edit.cubeLook : undefined) ?? source.edit.filmLook;
  if (!look) throw new Error('기준 사진에 적용된 룩이 없습니다.');
  const external = 'sha256' in look;
  if (external) {
    if (!validExternalLut(look)) throw new Error('룩 설정이 올바르지 않습니다.');
    if (!availableExternalLut(look)) throw new Error(`${look.name} LUT를 다시 연결해 주세요.`);
  } else if (!validFilmLook(look)) throw new Error('룩 설정이 올바르지 않습니다.');

  return applySelectedBatch(photos, targetIds, photo => {
    if (external && photo.engine !== 'lightcraft') throw new Error('3D LUT는 LightCraft 사진에만 적용할 수 있습니다.');
    if (sameFilmLook(photo, look)) return;
    if (photo.engine === 'lightcraft') {
      const edit = replaceFilmLook(photo.edit, look);
      return batch => ({ ...photo, edit,
        history: recordEdit(photo.history ?? emptyHistory<NativeEdit>(), photo.edit, edit, undefined, batch) });
    }
    const edit = replaceFilmLook(photo.edit, look);
    return batch => ({ ...photo, edit,
      history: recordEdit(photo.history ?? emptyHistory<Edit>(), photo.edit, edit, undefined, batch) });
  }, preflight);
}

function movePhoto(photo: Photo, direction: Direction, batchId?: string): Photo {
  if (photo.engine === 'lightcraft') {
    const { history, value } = travelHistory(photo.history!, photo.edit, direction, batchId);
    return { ...photo, history, edit: value };
  }
  const { history, value } = travelHistory(photo.history!, photo.edit, direction, batchId);
  return { ...photo, history, edit: value };
}

function historyTarget(photos: Photo[], selectedId: string, direction: Direction) {
  const index = photoIndex(photos), selected = index.get(selectedId);
  if (!selected) throw new Error('선택한 사진이 작업에서 사라졌습니다.');
  const side = direction === 'undo' ? 'past' : 'future';
  if (!selected.history?.[side].length) return;
  const batch = historyBatchHead(selected.history, direction);
  if (!batch) return { members: new Set([selectedId]), id: undefined };
  const members = new Set(batch.members);
  function disconnected(reason: string): never {
    throw new Error(`일괄 보정 기록을 함께 이동할 수 없습니다. ${reason} 보정 항목을 다시 적용해 주세요.`);
  }
  for (const id of members) {
    const photo = index.get(id);
    if (!photo) disconnected('참여 사진이 작업에서 사라졌습니다.');
    if (historyBatchHead(photo.history, direction)?.id !== batch.id) {
      if (photo.history?.batches?.[side].some(mark => mark?.id === batch.id)) {
        throw new Error(direction === 'undo'
          ? photo.name + ' 사진에 후속 편집이 있습니다. 후속 편집을 먼저 취소해 주세요.'
          : photo.name + ' 사진에 먼저 다시 실행할 편집이 있습니다. 그 편집을 먼저 다시 실행해 주세요.');
      }
      disconnected('다른 참여 사진의 기록이 갈라졌거나 만료됐습니다.');
    }
  }
  return { members, id: batch.id };
}

export function historyTravelIssue(photos: Photo[], selectedId: string, direction: Direction): string | undefined {
  try {
    if (selectedId && historyTarget(photos, selectedId, direction)) return;
    return direction === 'undo' ? '실행 취소할 편집이 없습니다.' : '다시 실행할 편집이 없습니다.';
  } catch (error) {
    return error instanceof Error ? error.message : '편집 기록을 확인하지 못했습니다.';
  }
}

export function travelPhotoHistory(photos: Photo[], selectedId: string, direction: Direction, preflight: Preflight): Photo[] {
  const target = historyTarget(photos, selectedId, direction);
  if (!target) return photos;
  return commit(photos.map(photo => target.members.has(photo.id) ? movePhoto(photo, direction, target.id) : photo), preflight);
}

function mapBatches(photo: Photo, change: (mark: BatchTransaction, side: 'past' | 'future') => BatchTransaction | null): Photo {
  const previous = photo.history?.batches;
  if (!previous) return photo;
  let changed = false;
  const side = (key: 'past' | 'future') => previous[key].map(mark => {
    const next = mark && change(mark, key);
    changed ||= next !== mark;
    return next;
  });
  const batches = { past: side('past'), future: side('future') };
  if (!changed) return photo;
  return photo.engine === 'lightcraft'
    ? { ...photo, history: { ...photo.history!, batches } }
    : { ...photo, history: { ...photo.history!, batches } };
}

/** Only explicit removal may change membership. Missing participants elsewhere still block undo. */
export function withoutBatchParticipant(photos: Photo[], removedId: string): Photo[] {
  const replacements = new Map<string, BatchTransaction>();
  return photos.filter(photo => photo.id !== removedId).map(photo => mapBatches(photo, mark => {
    if (!mark.members.includes(removedId)) return mark;
    // A single-member batch behaves like an independent edit but keeps the ID for removal undo.
    if (!replacements.has(mark.id)) replacements.set(mark.id, {
      id: mark.id, members: mark.members.filter(id => id !== removedId),
    });
    return replacements.get(mark.id)!;
  }));
}

/** Rejoin a batch only if every other member still has the matching edit on the same side. */
export function restoreBatchParticipant(photos: Photo[], removed: Photo, position: number): Photo[] {
  const index = photoIndex(photos);
  if (index.has(removed.id)) throw new Error('이미 작업에 포함된 사진입니다.');
  const joined = new Map<string, BatchTransaction>();
  const restored = mapBatches(removed, (mark, side) => {
    const others = mark.members.filter(id => id !== removed.id);
    const intact = others.every(id => {
      const entry = index.get(id)?.history?.batches?.[side].find(item => item?.id === mark.id);
      return entry && entry.members.length === others.length && entry.members.every((value, i) => value === others[i]);
    });
    if (!intact) return null;
    joined.set(mark.id, mark);
    return mark;
  });
  const next = photos.map(photo => mapBatches(photo, mark => joined.get(mark.id) ?? mark));
  next.splice(position, 0, restored);
  return next;
}
