import { useState } from 'react';
import { exportPreset, readExportPresets, saveExportPresets } from './exportPresets';
import type { ExportPreset } from './exportPresets';

export default function ExportPresetControls({ settings, apply }: {
  settings: Omit<ExportPreset, 'name'>; apply: (preset: ExportPreset) => void;
}) {
  const [presets, setPresets] = useState(() => {
    try { return readExportPresets(localStorage); } catch { return null; }
  });
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  if (!presets) return <p className="export-note">저장한 출력 설정을 읽지 못했습니다. 직접 설정해 주세요.</p>;
  function update(remove?: string) {
    try {
      const current = readExportPresets(localStorage);
      const next = remove ? current.filter(p => p.name !== remove) : [...current, exportPreset({ name, ...settings })];
      setPresets(saveExportPresets(localStorage, next));
      if (!remove) setName('');
      setError('');
    } catch (reason) {
      setError(reason instanceof Error && !(reason instanceof DOMException) ? reason.message : '출력 설정을 저장하지 못했습니다.');
    }
  }
  return <details className="output-presets">
    <summary>내 출력 설정 · {presets.length}개</summary>
    {presets.map(p => <div key={p.name}>
      <button type="button" className="secondary-button" onClick={() => { apply(p); setError(''); }}>
        {p.name} · {p.format} · {p.maxEdge ? p.maxEdge + 'px' : '원본'}{p.outerRatio && ' · ' + p.outerRatio}
        {p.format.endsWith('jpeg') && ' · 품질 ' + p.quality}
      </button>
      <button type="button" aria-label={p.name + ' 설정 삭제'} onClick={() => update(p.name)}>삭제</button>
    </div>)}
    <div><input type="text" aria-label="출력 설정 이름" placeholder="예시  인화용" maxLength={48} value={name} onChange={e => setName(e.target.value)} />
      <button type="button" className="secondary-button" disabled={!name.trim()} onClick={() => update()}>현재 설정 저장</button></div>
    <p className="export-note">형식·긴 변·여백 비율·품질을 이 PC에 저장합니다. 촬영 정보 포함은 매번 직접 선택하세요.</p>
    {error && <p role="alert" className="export-field-error">{error}</p>}
  </details>;
}
