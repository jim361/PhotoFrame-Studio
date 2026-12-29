import { ScalarControl } from './AdvancedControls';
import { maskRangeColorHex, maskRangeColorSample } from './nativeMaskRange';
import type { NativeMaskRange } from './nativeMaskRange';

export function NativeMaskRangeControls({ value, onChange }: {
  value?: NativeMaskRange; onChange: (value: NativeMaskRange | undefined) => void;
}) {
  return <div className="native-mask-range">
    <label>범위 선택<select aria-label="마스크 범위 선택" value={value?.kind ?? 'off'} onChange={event => {
      const kind = event.target.value;
      onChange(kind === 'luminance' ? { kind, min: 0, max: 1, feather: .1 }
        : kind === 'color' ? { kind, sample: { r: 1, g: 0, b: 0 }, tolerance: 50 } : undefined);
    }}><option value="off">사용 안 함</option><option value="luminance">명도 범위</option><option value="color">비슷한 색상</option></select></label>
    {value?.kind === 'luminance' && <>
      <ScalarControl label="최소 명도" value={value.min * 100} min={0} max={value.max * 100} step={.1} unit="%"
        onChange={min => onChange({ ...value, min: min / 100 })} />
      <ScalarControl label="최대 명도" value={value.max * 100} min={value.min * 100} max={100} step={.1} unit="%"
        onChange={max => onChange({ ...value, max: max / 100 })} />
      <ScalarControl label="범위 경계 부드러움" value={value.feather * 100} min={.1} max={100} step={.1} unit="%"
        onChange={feather => onChange({ ...value, feather: feather / 100 })} />
    </>}
    {value?.kind === 'color' && <>
      <label>기준 색상<input aria-label="범위 기준 색상" type="color" value={maskRangeColorHex(value.sample)}
        onChange={event => onChange({ ...value, sample: maskRangeColorSample(event.target.value) })} /></label>
      <ScalarControl label="색상 허용 범위" value={value.tolerance} min={0} max={100} step={1} unit="%"
        onChange={tolerance => onChange({ ...value, tolerance })} />
    </>}
    {value && <p>도형 안에서 {value.kind === 'luminance' ? '지정한 명도의' : '기준 색상과 색·밝기가 비슷한'} 부분만 보정합니다.
      전체 노출·화이트 밸런스를 바꾸면 선택도 달라질 수 있습니다. 마스크 표시는 도형 위치만 보여 줍니다.</p>}
  </div>;
}
