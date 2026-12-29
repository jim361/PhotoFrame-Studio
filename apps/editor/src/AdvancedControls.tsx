import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import './advanced-controls.css';

type Scalar = {
  key: string; label: string; value: number; min: number; max: number;
  onChange: (value: number) => void; step?: number; defaultValue?: number;
  unit?: string; disabled?: boolean; continuous?: boolean;
};
type Group = { key: string; label: string; controls: Scalar[]; content?: ReactNode };
const bound = (value: number | undefined, min: number, max: number, fallback = 0) =>
  Math.max(min, Math.min(max, Number.isFinite(value) ? value! : fallback));
const format = (value: number, unit = '', signed = false, step = 1) =>
  `${signed && value > 0 ? '+' : ''}${Number(value.toFixed(Math.max(0, Math.ceil(-Math.log10(step)))))}${unit}`;

export function ScalarControl({ label, value, min, max, onChange, step = 1, defaultValue = 0, unit = '', disabled = false, continuous = false }: Omit<Scalar, 'key'>) {
  const id = useId();
  const current = bound(value, min, max, defaultValue);
  const neutral = bound(defaultValue, min, max);
  const text = format(current, unit, min < 0, step);
  const set = (next: number) => onChange(bound(continuous ? next : Number((Math.round(next / step) * step).toFixed(4)), min, max, neutral));
  return <div className="advanced-scalar slider-control">
    <div className="slider-heading"><label htmlFor={id}>{label}</label><output htmlFor={id}>{text}</output></div>
    <input id={id} type="range" min={min} max={max} step={continuous ? 'any' : step} value={current} disabled={disabled}
      title={`${label}: ${format(min, unit)} ~ ${format(max, unit)}`} aria-valuetext={text} onChange={event => set(Number(event.target.value))} />
    <div className="advanced-extremes"><span>{format(min, unit, min < 0)}</span><span>{format(max, unit, min < 0)}</span></div>
    <div className="advanced-fine" role="group" aria-label={`${label} 미세 조절`}>
      <button type="button" aria-label={`${label} ${step}${unit} 줄이기`} disabled={disabled || current <= min} onClick={() => set(current - step)}>−</button>
      <button type="button" aria-label={`${label} ${step}${unit} 늘리기`} disabled={disabled || current >= max} onClick={() => set(current + step)}>+</button>
      <button type="button" className="advanced-reset" aria-label={`${label} 초기화`} disabled={disabled || current === neutral} onClick={() => onChange(neutral)}>초기화</button>
    </div>
  </div>;
}

export function ScalarGroups({ label, groups, compactMobile = false }: { label: string; groups: Group[]; compactMobile?: boolean }) {
  const [groupKey, setGroupKey] = useState(groups[0].key);
  const [controlKey, setControlKey] = useState('');
  const container = useRef<HTMLDivElement>(null);
  const groupTabs = useRef<Record<string, HTMLButtonElement | null>>({});
  useEffect(() => { const panel = container.current?.closest('.panel-content'); if (panel) panel.scrollTop = 0; }, [groupKey]);
  const id = useId();
  const group = groups.find(item => item.key === groupKey) ?? groups[0];
  const selected = group.controls.find(item => item.key === controlKey)?.key ?? group.controls[0]?.key;
  function moveGroup(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (index + groups.length - 1) % groups.length; break;
      case 'ArrowRight': next = (index + 1) % groups.length; break;
      case 'Home': next = 0; break;
      case 'End': next = groups.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    const key = groups[next].key;
    setGroupKey(key);
    groupTabs.current[key]?.focus();
  }
  return <div className={`advanced-controls ${compactMobile ? 'compact-mobile-groups' : ''}`} ref={container}>
    {compactMobile && <label className="advanced-mobile-group-picker">보정 도구<select aria-label={label} value={group.key} onChange={event => setGroupKey(event.target.value)}>
      {groups.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
    </select></label>}
    <div className="advanced-picker advanced-groups" role="tablist" aria-label={label}>
      {groups.map((item, index) => <button type="button" key={item.key} role="tab" id={`${id}-tab-${item.key}`}
        ref={element => { groupTabs.current[item.key] = element; }}
        aria-selected={item.key === group.key} tabIndex={item.key === group.key ? 0 : -1}
        aria-controls={`${id}-section`} onKeyDown={event => moveGroup(event, index)}
        onClick={() => setGroupKey(item.key)}>{item.label}</button>)}
    </div>
    <section id={`${id}-section`} role="tabpanel" aria-labelledby={`${id}-tab-${group.key}`} className="advanced-section">
      <h3>{group.label}</h3>
      {group.content}
      {compactMobile && group.controls.length > 0 && <label className="advanced-mobile-item-picker">조절 항목<select aria-label={`${group.label} 조절 항목`} value={selected} onChange={event => setControlKey(event.target.value)}>
        {group.controls.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>}
      <div className="advanced-picker advanced-item-picker" role="group" aria-label={`${group.label} 조절 항목`}>
        {group.controls.map(item => <button type="button" key={item.key} aria-pressed={selected === item.key}
          onClick={() => setControlKey(item.key)}>{item.label}</button>)}
      </div>
      <div className="advanced-sliders">{group.controls.map(({ key, ...control }) => <div key={key} data-active={selected === key}>
        <ScalarControl {...control} />
      </div>)}</div>
    </section>
  </div>;
}
