import { useEffect, useRef, useState } from 'react';
import type { Photo } from './editor';
import type { NativeColorPatch } from './nativeColorPatch';
import { applyNativeColorPatch } from './nativeColorPatch';
import { nativeSchema } from './nativeSettings';
import type { XmpReport } from './xmpPreset';
import { XmpCompatibilityReport } from './XmpPresetControls';
import './batch-adjust.css';

type Target = { id: string; strength: number };
type Props = {
  name: string; photos: Extract<Photo, { engine: 'lightcraft' }>[]; patch: NativeColorPatch;
  report?: XmpReport; initialStrength: number;
  apply: (targets: Target[], acknowledged: boolean) => void; close: () => void;
};

export default function PresetBatchDialog(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef(true);
  const [targets, setTargets] = useState<Target[]>(() => props.photos.map(photo => ({ id: photo.id, strength: props.initialStrength })));
  const [allStrength, setAllStrength] = useState(props.initialStrength);
  const [acknowledged, setAcknowledged] = useState(!props.report);
  const [error, setError] = useState('');
  const valid = targets.every(({ strength }) => Number.isFinite(strength) && strength >= 0 && strength <= 100);
  const blocked = !!props.report && (props.report.kind !== 'preset' || props.report.blockers.length > 0);
  useEffect(() => {
    active.current = true;
    const element = dialog.current!; element.showModal();
    return () => { active.current = false; element.close(); };
  }, []);
  function close() { active.current = false; props.close(); }
  function apply() {
    if (!active.current || !valid || blocked || !acknowledged) return;
    try { props.apply(targets.map(target => ({ ...target })), acknowledged); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '선택 사진에 프리셋을 적용하지 못했습니다.'); }
  }
  return <dialog ref={dialog} className="batch-dialog preset-batch-dialog" aria-labelledby="preset-batch-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id="preset-batch-title">{props.name} · 선택 {props.photos.length}장</h2><button onClick={close} aria-label="프리셋 일괄 적용 취소">닫기</button></header>
    <p>각 사진의 현재 보정에서 강도를 계산합니다. 프리셋에 없는 값과 프레임·구도·부분 보정은 유지됩니다.</p>
    {props.report && <section aria-label="일괄 적용 XMP 호환 보고">
      <XmpCompatibilityReport report={props.report} />
      <label><input type="checkbox" checked={acknowledged} disabled={blocked} onChange={event => setAcknowledged(event.target.checked)} />미지원 항목의 제외와 Lightroom 색 재현 미검증을 확인했습니다.</label>
    </section>}
    <label className="preset-batch-strength">전체 강도 {allStrength}%<input aria-label="전체 사진 프리셋 강도" type="range" min={0} max={100} step={1} value={allStrength}
      onChange={event => { const strength = event.currentTarget.valueAsNumber; setAllStrength(strength); setTargets(current => current.map(target => ({ ...target, strength }))); }} /></label>
    <fieldset><legend>사진별 강도 · 적용 전 → 적용 후 값</legend>{props.photos.map((photo, index) => {
      const strength = targets[index].strength;
      const next = Number.isFinite(strength) && strength >= 0 && strength <= 100 ? applyNativeColorPatch(photo.edit.native, props.patch, strength) : null;
      return <div className="preset-batch-photo" key={photo.id}>
        <label>{photo.name}<input type="number" min={0} max={100} step="any" aria-label={`${photo.name} 프리셋 강도`} value={Number.isNaN(strength) ? '' : strength}
          onChange={event => { const value = event.currentTarget.valueAsNumber; setTargets(current => current.map(target => target.id === photo.id ? { ...target, strength: value } : target)); }} />%</label>
        {next && <p>{Object.keys(props.patch.controls).map(id => {
          const spec = nativeSchema.controls.find(control => control.id === id)!;
          const format = (value: number) => Number(value.toFixed(3));
          return `${spec.label} ${format(photo.edit.native.controls[id] ?? spec.default)} → ${format(next.controls[id] ?? spec.default)}`;
        }).join(' · ')}</p>}
      </div>;
    })}</fieldset>
    {!valid && <p role="alert">사진별 강도는 0~100 사이의 숫자여야 합니다.</p>}
    {error && <p role="alert">{error}</p>}
    <p>아직 편집을 저장하지 않았습니다. 적용하면 한 번의 실행 취소로 함께 되돌릴 수 있습니다.</p>
    <footer><button onClick={close}>취소</button><button className="primary-button" disabled={!valid || blocked || !acknowledged} onClick={apply}>{props.photos.length}장에 프리셋 적용</button></footer>
  </dialog>;
}
