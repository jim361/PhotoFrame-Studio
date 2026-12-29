import { atLeastV2, setNativeMaskRange } from './nativeSettings';
import { NativeMaskRangeControls } from './NativeMaskRangeControls';
import { useState } from 'react';
import { ScalarControl } from './AdvancedControls';
import type { NativeMask, NativeSettings } from './nativeSettings';
import type { BrushTool } from './brushTool';
import { compositionOf, createNativeMask, cropToRatio, orientedSize, rotateNative, withAngle, withComposition, withNativeCrop, withPerspective } from './nativeComposition';

export type NativeCompositionContext = {
  width: number; height: number; overlay: boolean; toggleOverlay: () => void;
  selected: number | null; select: (id: number | null) => void;
  brush: BrushTool; setBrush: (value: BrushTool) => void;
};
type Props = { value: NativeSettings; onChange: (value: NativeSettings) => void } & NativeCompositionContext;

export function NativeGeometryControls({ value, onChange, width, height }: Pick<Props, 'value' | 'onChange' | 'width' | 'height'>) {
  const [parameter, setParameter] = useState('width');
  const composition = compositionOf(value), { crop } = composition, size = orientedSize(value, width, height);
  const w = crop.x1 - crop.x0, h = crop.y1 - crop.y0;
  const setCrop = (next: typeof crop) => onChange(withNativeCrop(value, next, width, height));
  const controls = [
    { key: 'width', label: '크롭 너비', value: w * 100, min: 100 / size.width, max: 100, defaultValue: 100, onChange: (v: number) => {
      const next = v / 100, x0 = Math.max(0, Math.min(1 - next, (crop.x0 + crop.x1 - next) / 2));
      setCrop({ ...crop, x0, x1: x0 + next });
    } },
    { key: 'height', label: '크롭 높이', value: h * 100, min: 100 / size.height, max: 100, defaultValue: 100, onChange: (v: number) => {
      const next = v / 100, y0 = Math.max(0, Math.min(1 - next, (crop.y0 + crop.y1 - next) / 2));
      setCrop({ ...crop, y0, y1: y0 + next });
    } },
    { key: 'x', label: '크롭 가로 위치', value: crop.x0 * 100, min: 0, max: Math.max(0, (1 - w) * 100), defaultValue: (1 - w) * 50, onChange: (v: number) =>
      setCrop({ ...crop, x0: v / 100, x1: v / 100 + w }) },
    { key: 'y', label: '크롭 세로 위치', value: crop.y0 * 100, min: 0, max: Math.max(0, (1 - h) * 100), defaultValue: (1 - h) * 50, onChange: (v: number) =>
      setCrop({ ...crop, y0: v / 100, y1: v / 100 + h }) },
  ];
  const { key: controlKey, ...control } = controls.find(item => item.key === parameter) ?? controls[0];
  return <div className="native-geometry advanced-controls">
    <div className="advanced-picker"><button onClick={() => onChange(rotateNative(value))}>시계 방향 90°</button>
      <button aria-pressed={composition.flipX} onClick={() => onChange(withComposition(value, { ...composition, flipX: !composition.flipX }))}>좌우 반전</button>
      <button aria-pressed={composition.flipY} onClick={() => onChange(withComposition(value, { ...composition, flipY: !composition.flipY }))}>상하 반전</button></div>
    <div className="native-straighten"><ScalarControl label="수평 조정" value={composition.angle ?? 0} min={-45} max={45} step={.1} unit="°"
      disabled={Math.min(width, height) === 1} onChange={angle => onChange(withAngle(value, angle, width, height))} /></div>
    <div className="native-perspective">{(['horizontal', 'vertical'] as const).map((axis, i) =>
      <ScalarControl key={axis} label={i === 0 ? '가로 원근' : '세로 원근'} value={composition.perspective?.[axis] ?? 0}
        min={-25} max={25} step={.1} disabled={Math.min(width, height) === 1}
        onChange={strength => onChange(withPerspective(value, { horizontal: composition.perspective?.horizontal ?? 0,
          vertical: composition.perspective?.vertical ?? 0, [axis]: strength }, width, height))} />)}</div>
    <details className="context-help"><summary>자르기와 회전</summary><p>선택 영역도 사진과 함께 회전합니다. 원근 조정 시 빈 가장자리가 생기면 자르기 영역을 줄입니다. 결과를 보며 크기와 위치를 조절하세요.</p></details>
    <div className="advanced-picker" role="group" aria-label="자르기 비율">
      {([{ label: '전체', ratio: null }, { label: '1:1', ratio: 1 }, { label: '4:5', ratio: .8 }, { label: '3:2', ratio: 1.5 }, { label: '16:9', ratio: 16 / 9 }]).map(item =>
        <button key={item.label} onClick={() => onChange(cropToRatio(value, width, height, item.ratio))}>{item.label}</button>)}
    </div>
    <label>크롭 조절<select aria-label="자르기 항목" value={parameter} onChange={event => setParameter(event.target.value)}>{controls.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
    <ScalarControl key={controlKey} {...control} step={.1} continuous unit="%" disabled={control.max === control.min} />
    <p>사진 영역 약 {Math.round(size.width * w)} × {Math.round(size.height * h)}px · 원본 유지</p>
  </div>;
}

export function NativeMaskControls(props: Props) {
  const { value, onChange, width, height, overlay, toggleOverlay, selected, select, brush, setBrush } = props;
  const [parameter, setParameter] = useState('exposure');
  const [addError, setAddError] = useState('');
  const masks = value.masks ?? [], mask = brush.active && selected === null ? undefined : masks.find(item => item.id === selected) ?? masks[0];
  const size = orientedSize(value, width, height), longest = Math.max(size.width, size.height);
  const change = (next: NativeMask) => onChange({ ...value, version: atLeastV2(value), masks: masks.map(item => item.id === next.id ? next : item) });
  const shapePoint = (key: 'center' | 'start' | 'end', axis: 'x' | 'y', position: number) => {
    if (!mask || !(key in mask.shape)) return;
    const shape = mask.shape;
    if (shape.kind === 'radial' && key === 'center') change({ ...mask, shape: { ...shape, center: { ...shape.center, [axis]: position / 100 } } });
    else if (shape.kind === 'linear' && key !== 'center') {
      const next = { ...shape, [key]: { ...shape[key], [axis]: position / 100 } };
      if (Math.hypot((next.start.x - next.end.x) * size.width, (next.start.y - next.end.y) * size.height) >= 1 - 1e-9) change({ ...mask, shape: next });
    }
  };
  const controls = mask ? [
    ...([{ key: 'exposure', label: '부분 노출', min: -4, max: 4, step: .01, unit: ' EV', defaultValue: 0 },
      { key: 'contrast', label: '부분 대비', min: -100, max: 100, step: 1, defaultValue: 0 },
      { key: 'saturation', label: '부분 채도', min: -100, max: 100, step: 1, defaultValue: 0 },
      { key: 'amount', label: '마스크 강도', min: 0, max: 200, step: 1, unit: '%', defaultValue: 100 }] as const).map(item => ({ ...item,
        value: mask.adjust[item.key], onChange: (v: number) => change({ ...mask, adjust: { ...mask.adjust, [item.key]: v } }) })),
    ...(mask.shape.kind === 'radial' ? [
      ...(['rx', 'ry', 'angle', 'feather'] as const).map((key, i) => ({ key, label: ['가로 반경', '세로 반경', '마스크 각도', '경계 부드러움'][i],
        value: mask.shape.kind === 'radial' ? mask.shape[key] : 0, min: key === 'angle' ? -180 : key === 'feather' ? 0 : 1 / longest,
        max: key === 'angle' ? 180 : key === 'feather' ? 100 : 2, step: key === 'angle' || key === 'feather' ? 1 : .01,
        defaultValue: key === 'feather' ? 50 : key === 'angle' ? 0 : .22,
        onChange: (v: number) => { if (mask.shape.kind === 'radial') change({ ...mask, shape: { ...mask.shape, [key]: v } }); },
      })),
      ...(['x', 'y'] as const).map(axis => ({ key: `center-${axis}`, label: `원본 ${axis === 'x' ? '가로' : '세로'} 위치`,
        value: mask.shape.kind === 'radial' ? mask.shape.center[axis] * 100 : 0, min: 0, max: 100, step: .1, defaultValue: 50, unit: '%', onChange: (v: number) => shapePoint('center', axis, v) })),
    ] : mask.shape.kind === 'linear' ? (['start', 'end'] as const).flatMap(key => (['x', 'y'] as const).map(axis => ({ key: `${key}-${axis}`, label: `${key === 'start' ? '시작' : '끝'} ${axis === 'x' ? '가로' : '세로'} 위치`,
      value: mask.shape.kind === 'linear' ? mask.shape[key][axis] * 100 : 0, min: 0, max: 100, step: .1, unit: '%', defaultValue: axis === 'x' ? 50 : key === 'start' ? 0 : 100,
      onChange: (v: number) => shapePoint(key, axis, v) }))) : []),
  ] : [];
  const control = controls.find(item => item.key === parameter) ?? controls[0];
  let slider = null;
  if (control) {
    const { key, ...scalar } = control;
    slider = <ScalarControl key={`${mask?.id}-${key}`} {...scalar} />;
  }
  const add = (kind: 'radial' | 'linear') => {
    let next: NativeMask;
    try { next = createNativeMask(value, kind, width, height); }
    catch (error) { setAddError(error instanceof Error ? error.message : String(error)); return; }
    setAddError(''); setBrush({ ...brush, active: false });
    onChange({ ...value, version: atLeastV2(value), masks: [...masks, next] }); select(next.id); if (!overlay) toggleOverlay();
  };
  const paint = (erase: boolean) => { setBrush({ ...brush, active: true, erase, size: Math.max(1 / longest, brush.size) }); if (!overlay) toggleOverlay(); };
  return <div className="native-masks mask-controls advanced-controls">
    <div className="mask-actions"><button disabled={masks.length >= 8} onClick={() => add('radial')}>원형 마스크 추가</button><button disabled={masks.length >= 8} onClick={() => add('linear')}>선형 마스크 추가</button></div>
    {addError && <p role="alert">{addError}</p>}
    <button disabled={masks.length >= 8 || longest < 4} onClick={() => { select(null); paint(false); }}>브러시 마스크 추가</button>
    <div className="mask-list">{masks.map((item, i) => <button key={item.id} aria-pressed={mask?.id === item.id} onClick={() => { select(item.id); if (item.shape.kind === 'brush') paint(false); else setBrush({ ...brush, active: false }); }}>{i + 1} · {item.shape.kind === 'radial' ? '원형' : item.shape.kind === 'linear' ? '선형' : '브러시'}</button>)}</div>
    {(brush.active || mask?.shape.kind === 'brush') && <div className="brush-controls">
      <div className="mask-actions"><button aria-pressed={brush.active && !brush.erase} onClick={() => paint(false)}>그리기</button>
        <button aria-pressed={brush.active && brush.erase} disabled={mask?.shape.kind !== 'brush'} onClick={() => paint(true)}>지우개</button>
        <button aria-pressed={!brush.active} onClick={() => setBrush({ ...brush, active: false })}>사진 이동</button>
        <button aria-pressed={overlay} onClick={toggleOverlay}>선택 영역 {overlay ? '숨기기' : '보기'}</button></div>
      <ScalarControl label="브러시 반경" value={brush.size * 100} min={100 / longest} max={25} step={.1} unit="%" defaultValue={2.5} onChange={size => setBrush({ ...brush, size: size / 100 })} />
      {(['feather', 'flow', 'density'] as const).map((key, index) => <ScalarControl key={key} label={['경계 부드러움', '흐름', '최대 농도'][index]} value={brush[key]} min={0} max={100} step={1} unit="%" defaultValue={key === 'feather' ? 50 : 100} onChange={v => setBrush({ ...brush, [key]: v })} />)}
      <p>{selected === null ? '사진에 그리면 새 마스크를 만듭니다. ' : ''}획을 놓으면 적용됩니다. 원배율에서 둘러보려면 사진 이동을 선택하세요.</p>
    </div>}
    {mask && control ? <>
      <label>조절 항목<select aria-label="부분 보정 항목" value={control.key} onChange={event => setParameter(event.target.value)}>{controls.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
      {slider}
      <div className="mask-actions"><button aria-pressed={overlay} onClick={toggleOverlay}>마스크 위치 {overlay ? '숨기기' : '보기'}</button>
        <button onClick={() => { setBrush({ ...brush, active: false }); select(null); onChange({ ...value, version: atLeastV2(value), masks: masks.filter(item => item.id !== mask.id) }); }}>선택 마스크 삭제</button></div>
      <label className="advanced-check"><input type="checkbox" checked={mask.enabled} onChange={event => change({ ...mask, enabled: event.target.checked })} />선택 마스크 적용</label>
      <label className="advanced-check"><input type="checkbox" checked={mask.invert} onChange={event => change({ ...mask, invert: event.target.checked })} />도형 영역 반전</label>
      <NativeMaskRangeControls value={mask.range} onChange={range => onChange(setNativeMaskRange(value, mask.id, range))} />
      <details className="context-help"><summary>선택 영역 조절 방법</summary><p>손잡이를 움직여 위치를 조절합니다. 선형은 시작점에서 강하고 끝점에서 약합니다. 자르거나 회전해도 영역은 사진에 붙어 있습니다. 최대 8개까지 추가할 수 있습니다.</p></details>
    </> : <p>선택 영역을 만든 다음 노출·대비·채도를 조절하세요.</p>}
  </div>;
}
