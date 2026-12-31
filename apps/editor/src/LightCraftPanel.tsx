import { ChevronDown, RotateCcw } from 'lucide-react';
import { CropTool } from './CropTool';
import { DustTool } from './DustTool';
import { NativeGeometryControls } from './NativeCompositionControls';
import { atLeastV2, nativeSchema, setNativeControl } from './nativeSettings';
import type { NativeSettings } from './nativeSettings';
import { rotateNative } from './nativeComposition';
import type { Photo } from './editor';
import { detailSize } from './pixelViewport';

const groups = [
  { title: '빛', ids: ['light.exposure', 'light.contrast', 'light.highlights', 'light.shadows', 'light.whites', 'light.blacks'] },
  { title: '색상', ids: ['wb.temp', 'wb.tint', 'color.vibrance', 'color.saturation'] },
  { title: '노이즈 감소', ids: ['detail.nrLuminance', 'detail.nrDetail', 'detail.nrColor', 'detail.nrColorDetail', 'detail.nrColorSmoothness'] },
  { title: '디테일', ids: ['detail.sharpenAmount', 'detail.sharpenMasking', 'effects.texture', 'effects.clarity', 'effects.dehaze'] },
];
const activeIds = new Set(groups.flatMap(group => group.ids));
const parameters = new Map(nativeSchema.controls.map(s => [s.id, s]));
type Props = {
  tool: 'compose' | 'develop';
  photo: Extract<Photo, {engine:'lightcraft'}>;
  onChange: (value: NativeSettings) => boolean | void;
};

export function photoToolChanged(value: NativeSettings, tool: Props['tool']) {
  if (tool === 'develop') return !!value.dust?.length || value.treatment === 'bw'
    || Object.keys(value.controls).some(id => activeIds.has(id));
  const c = value.composition;
  if (!c) return false;
  const { x0, y0, x1, y1 } = c.crop;
  return !!(c.rotation || c.flipX || c.flipY || c.angle || c.perspective?.horizontal || c.perspective?.vertical
    || x0 || y0 || x1 !== 1 || y1 !== 1);
}

export function LightCraftPanel({ tool, photo, onChange }: Props) {
  const value = photo.edit.native;
  const source = photo.original ?? photo;
  const size = detailSize(photo);
  const bw = value.treatment === 'bw';
  if (tool === 'compose') {
    function clearComposition() {
      // Reverse rotations so masks stay attached to the original pixels.
      let next = value;
      for (let i = 0; i < 3 && next.composition?.rotation; ++i) next = rotateNative(next);
      const clean = { ...next };
      delete clean.composition;
      onChange(clean);
    }
    return <div className="lc-controls lc-geometry">
      <div className="lc-row"><b>사진 영역{photoToolChanged(value, tool) && <span role="img" aria-label="구도 변경됨"> · 변경됨</span>}</b>
        <button type="button" disabled={!value.composition} onClick={clearComposition}>구도 초기화</button>
      </div>
      <CropTool photo={photo} onChange={onChange} />
      <NativeGeometryControls value={value} width={source.width} height={source.height} onChange={onChange} />
    </div>;
  }
  const changed = Object.keys(value.controls).some(id => activeIds.has(id));
  function clearDevelop() {
    const controls = Object.fromEntries(Object.entries(value.controls).filter(([id]) => !activeIds.has(id)));
    const next = { ...value, controls };
    delete next.treatment;
    onChange(next);
  }
  const big = size.width * size.height > 12_000_000;
  const hasSpatial = ['detail.nrLuminance', 'detail.nrColor', 'detail.sharpenAmount', 'effects.texture', 'effects.clarity', 'effects.dehaze', 'light.highlights', 'light.shadows'].some(id => !!value.controls[id]);
  return <div className="lc-controls">
    <div className="lc-row">
      <button type="button" aria-pressed={bw} onClick={() => onChange({ ...value, version: atLeastV2(value), treatment: bw ? 'color' : 'bw' })}>흑백</button>
      <button type="button" disabled={!changed && !bw} aria-describedby="develop-reset-scope" onClick={clearDevelop}>색·밝기 등 보정값 초기화</button>
    </div>
    <p className="lc-note" id="develop-reset-scope">흑백과 아래 슬라이더만 초기화합니다. 구도와 먼지·흠집 제거는 유지됩니다.</p>
    <DustTool photo={photo} onChange={onChange} />
    {big && hasSpatial && <p className="lc-note" role="status">현재 보정은 사진 영역 1,200만 화소 이내로 내보낼 수 있습니다.</p>}
    {groups.map(({title, ids}, i) => <details key={title} open={i === 0 || i === 2}>
      <summary><ChevronDown size={15} />{title}
        {ids.some(id => Object.hasOwn(value.controls, id)) && <span role="img" aria-label="변경됨" style={{ color: 'var(--accent)' }}>●</span>}
      </summary>
      {ids.map(id => {
        const spec = parameters.get(id)!;
        const current = value.controls[id] ?? spec.default;
        const inputId = 'lc-' + id;
        return <div className="lc-control" key={id}>
          <label htmlFor={inputId}>{spec.label}</label>
          <button type="button" className="lc-reset" title={spec.label + ' 초기화'} aria-label={spec.label + ' 초기화'}
            disabled={spec.default === current} onClick={() => onChange(setNativeControl(value, id, spec.default))}>
            {spec.default !== current && <RotateCcw size={11} />}
            <output htmlFor={inputId}>{current > 0 && spec.min < 0 ? '+' : ''}{current}{id === 'wb.temp' ? ' K' : ''}</output>
          </button>
          <input id={inputId} type="range" min={spec.min} max={spec.max} step={spec.step} value={current}
            onChange={event => onChange(setNativeControl(value, id, Number(event.target.value)))} />
        </div>;
      })}
    </details>)}
  </div>;
}
