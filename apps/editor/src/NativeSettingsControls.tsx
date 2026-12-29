import { useRef, useState } from 'react';
import { ScalarControl, ScalarGroups } from './AdvancedControls';
import { atLeastV2, nativeChannels, nativeIdentityCurve, nativeSchema, setNativeControl } from './nativeSettings';
import type { NativeChannel, NativeSettings } from './nativeSettings';
import { nativeCurveGraph } from './nativeCurveGraph';
import './color-detail-controls.css';
import { NativeGeometryControls, NativeMaskControls } from './NativeCompositionControls';
import type { NativeCompositionContext } from './NativeCompositionControls';

type Props = { value: NativeSettings; onChange: (value: NativeSettings) => void; composition?: NativeCompositionContext };
const channelLabels = ['전체 RGB', '빨강', '초록', '파랑'];
const channelColors = ['#e5e5e5', '#ff8b8b', '#8cdb9c', '#8fbaff'];
const bands = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];
const bandLabels = ['빨강', '주황', '노랑', '초록', '청록', '파랑', '보라', '자홍'];

function NativeCurve({ value, onChange }: Props) {
  const [channel, setChannel] = useState<NativeChannel>('master');
  const [selected, select] = useState(2);
  const graph = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; y: number; value: number; index: number } | null>(null);
  const points = value.curves?.[channel]?.length ? value.curves[channel]! : nativeIdentityCurve();
  const index = Math.min(selected, points.length - 1);
  const point = points[index];
  const name = channelLabels[nativeChannels.indexOf(channel)];
  const color = channelColors[nativeChannels.indexOf(channel)];
  const update = (i: number, output: number) => onChange({ ...value, curves: { ...value.curves,
    [channel]: points.map((p, j) => j === i ? { x: p.x, y: Math.max(0, Math.min(1, Math.round(output * 100) / 100)) } : p),
  } });
  return <div className="native-curve">
    <div className="curve-channel-picker" role="group" aria-label="커브 채널">
      {nativeChannels.map((item, i) => <button key={item} type="button" aria-pressed={channel === item}
        style={{ color: channelColors[i] }} onClick={() => { drag.current = null; setChannel(item); }}>{channelLabels[i]}</button>)}
    </div>
    <div className="curve-graph" ref={graph} role="group" aria-label={`${name} 커브 제어점`}>
      <svg viewBox="0 0 320 144" preserveAspectRatio="none" aria-hidden="true">
        {[0, .25, .5, .75, 1].map(x => <g key={x} className="curve-grid"><line x1={28 + x * 264} x2={28 + x * 264} y1="22" y2="122" /><line x1="28" x2="292" y1={122 - x * 100} y2={122 - x * 100} /></g>)}
        <line className="curve-identity" x1="28" y1="122" x2="292" y2="22" />
        <polyline points={nativeCurveGraph(points).map(p => `${28 + p.x * 264},${122 - p.y * 100}`).join(' ')} stroke={color} strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
      {points.map((p, i) => points.length > 8 && i !== index ? null : <button key={p.x} type="button" className="curve-point" aria-pressed={index === i}
        aria-label={`${name} 입력 ${p.x * 100}% 커브 점`} style={{ left: `${(28 + p.x * 264) / 3.2}%`, top: `${(122 - p.y * 100) / 1.44}%`, color }}
        onClick={() => select(i)} onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          select(i); drag.current = { pointer: event.pointerId, y: event.clientY, value: p.y, index: i };
          event.currentTarget.setPointerCapture(event.pointerId);
        }} onPointerMove={event => {
          const active = drag.current;
          if (!active || active.pointer !== event.pointerId || !graph.current) return;
          const height = graph.current.getBoundingClientRect().height * 100 / 144;
          if (height && Math.abs(active.y - event.clientY) >= 3) update(active.index, active.value + (active.y - event.clientY) / height);
        }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}><span /></button>)}
    </div>
    <details className="context-help"><summary>커브 조절 방법</summary><p>점을 위아래로 드래그하거나 아래 슬라이더로 조절하세요.</p></details>
    <label>커브 점 선택<select aria-label={`${name} 커브 점 선택`} value={index} onChange={event => select(Number(event.target.value))}>
      {points.map((p, i) => <option value={i} key={p.x}>입력 {Number((p.x * 100).toFixed(2))}% → 출력 {Number((p.y * 100).toFixed(2))}%</option>)}
    </select></label>
    <ScalarControl key={`${channel}-${index}`} label={`${name} 입력 ${Number((point.x * 100).toFixed(2))}%의 출력`} value={point.y * 100} min={0} max={100} unit="%" defaultValue={point.x * 100} onChange={v => update(index, v / 100)} />
    {index > 0 && index < points.length - 1 && points[index + 1].x - points[index - 1].x > .000002 &&
      <ScalarControl key={`${channel}-${index}-input`} label={`${name} 선택 점의 입력`} value={point.x * 100} min={(points[index - 1].x + .000001) * 100} max={(points[index + 1].x - .000001) * 100}
        step={.1} continuous unit="%" defaultValue={(points[index - 1].x + points[index + 1].x) * 50} onChange={v => onChange({ ...value, curves: { ...value.curves, [channel]: points.map((p,i) => i === index ? { ...p, x: v / 100 } : p) } })} />}
    <div className="advanced-picker"><button disabled={points.length >= 64} onClick={() => {
      const left = Math.min(index, points.length - 2), a = points[left], b = points[left + 1], x = (a.x + b.x) / 2;
      if (x <= a.x || x >= b.x) return;
      const next = [...points]; next.splice(left + 1, 0, { x, y: (a.y + b.y) / 2 });
      onChange({ ...value, curves: { ...value.curves, [channel]: next } }); select(left + 1);
    }}>점 추가</button><button disabled={points.length <= 2 || index === 0 || index === points.length - 1} onClick={() => {
      onChange({ ...value, curves: { ...value.curves, [channel]: points.filter((_, i) => i !== index) } }); select(index - 1);
    }}>선택 점 삭제</button></div>
    <button type="button" onClick={() => onChange({ ...value, curves: { ...value.curves, [channel]: [] } })}>{name} 커브 초기화</button>
  </div>;
}

export default function NativeSettingsControls(props: Props) {
  const [band, setBand] = useState('red');
  const [tone, setTone] = useState('shadows');
  const specs = (group: string, prefix?: string) => nativeSchema.controls.filter(item => (prefix ? item.id.startsWith(prefix) : item.group === group) && (group !== 'hsl' || item.id.startsWith(`mixer.${band}.`))).map(item => ({
    key: item.id, label: item.label, min: item.min, max: item.max, step: item.step, defaultValue: item.default,
    value: props.value.controls[item.id] ?? item.default,
    unit: item.id === 'light.exposure' ? ' EV' : item.id === 'wb.temp' ? ' K' : '',
    onChange: (value: number) => props.onChange(setNativeControl(props.value, item.id, value)),
  }));
  return <div className="native-settings-controls"><ScalarGroups label="보정 도구" compactMobile={!!props.composition} groups={[
    { key: 'light', label: '빛', controls: specs('light') },
    { key: 'color', label: '색상', content: <details className="context-help"><summary>색온도 기준</summary><p>6500 K 기준의 상대 보정입니다. 촬영 당시 색온도는 아닙니다.</p></details>, controls: specs('color') },
    { key: 'curves', label: '커브', content: <NativeCurve {...props} />, controls: [] },
    { key: 'hsl', label: 'HSL', controls: specs('hsl'), content: <div className="hsl-band-picker" role="group" aria-label="HSL 색상">{bands.map((item, i) => <button key={item} type="button" aria-pressed={band === item} onClick={() => setBand(item)}>{bandLabels[i]}</button>)}</div> },
    { key: 'bw', label: '흑백', controls: specs('bw', 'bw.').map(control => ({ ...control, disabled: props.value.treatment !== 'bw' })), content: <><label className="advanced-check"><input type="checkbox" checked={props.value.treatment === 'bw'}
      onChange={event => props.onChange({ ...props.value, version: atLeastV2(props.value), treatment: event.target.checked ? 'bw' : 'color' })} />흑백으로 변환</label><details className="context-help"><summary>흑백 색상 조절</summary><p>색상별 밝기를 조절합니다. 그레이딩으로 색조를 더할 수 있습니다.</p></details></> },
    { key: 'grading', label: '그레이딩', controls: [...specs('grading', `grading.${tone}.`), ...nativeSchema.controls.filter(item => ['grading.blending','grading.balance'].includes(item.id)).map(item => ({
      key: item.id, label: item.label, min: item.min, max: item.max, step: item.step, defaultValue: item.default, value: props.value.controls[item.id] ?? item.default,
      onChange: (value: number) => props.onChange(setNativeControl(props.value, item.id, value)),
    }))], content: <div className="advanced-picker" role="group" aria-label="그레이딩 명암대">{['shadows','midtones','highlights','global'].map((key,i) => <button key={key} aria-pressed={tone === key} onClick={() => setTone(key)}>{['그림자','중간톤','하이라이트','전체'][i]}</button>)}</div> },
    { key: 'detail', label: '디테일', controls: specs('detail') },
    { key: 'effects', label: '효과', controls: specs('effects') },
    { key: 'vignette', label: '비네팅', controls: specs('vignette', 'vignette.') },
    { key: 'grain', label: '그레인', controls: specs('grain', 'grain.'), content: <><details className="context-help"><summary>출력의 입자 모양</summary><p>패턴은 보정본에 저장됩니다. 미리보기와 큰 출력의 입자 모양은 다를 수 있습니다.</p></details><button onClick={() => props.onChange({ ...props.value, version: atLeastV2(props.value), grainSeed: crypto.getRandomValues(new Uint32Array(1))[0] })}>입자 패턴 바꾸기</button></> },
    ...(props.composition ? [
      { key: 'geometry', label: '구도', controls: [], content: <NativeGeometryControls {...props} {...props.composition} /> },
      { key: 'masks', label: '부분 보정', controls: [], content: <NativeMaskControls {...props} {...props.composition} /> },
    ] : []),
  ]} /></div>;
}
