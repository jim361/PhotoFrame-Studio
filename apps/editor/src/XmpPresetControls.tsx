import type { XmpReport } from './xmpPreset.ts';
import type { PresetEntry } from './presetLibrary.ts';
import './xmp-preset.css';

type Props = {
  report: XmpReport | null; builtin?: Extract<PresetEntry, { source: 'builtin' }>;
  acknowledged: boolean; intensity?: number; comparing: boolean; viewingOriginal: boolean; disabled: boolean;
  acknowledge: (value: boolean) => void; start: () => void; changeIntensity: (value: number) => void;
  compare: () => void; cancel: () => void; apply: () => void;
};
const kinds = { preset: '보정 프리셋', sidecar: '사진 보정 정보(sidecar)', profile: '프로파일', unknown: '알 수 없음' };
const statuses = { metadata: '설명 정보', candidate: '변환 후보', unsupported: '미지원 · 적용 제외' };

export function canPreviewXmp(report: XmpReport) {
  return report.kind === 'preset' && !report.blockers.length && Object.keys(report.patch.controls).length > 0;
}

export function XmpCompatibilityReport({ report }: { report: XmpReport }) {
  return <div className="xmp-report" tabIndex={0} role="region" aria-label="호환 보고 상세">
      <dl>
        <dt>종류</dt><dd>{kinds[report.kind]}</dd>
        <dt>그룹</dt><dd>{report.group || '없음'}</dd>
        <dt>ProcessVersion</dt><dd>{report.processVersion ?? '없음'}</dd>
        <dt>필수 프로파일</dt><dd>{report.requiredProfiles.length ? report.requiredProfiles.join(', ') : '없음'}</dd>
      </dl>
      {report.blockers.length > 0 && <><h3>적용할 수 없는 이유</h3><ul>{report.blockers.map(reason => <li key={reason}>{reason}</li>)}</ul></>}
      {report.warnings.length > 0 && <><h3>경고</h3><ul>{report.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></>}
      <h3>전체 항목 ({report.entries.length})</h3>
      <ul>{report.entries.map(entry => <li key={entry.tag}><strong>{entry.tag}</strong>: {entry.value}
        <br />{statuses[entry.status]} · {entry.reason}</li>)}</ul>
    </div>;
}

export default function XmpPresetControls({ report, builtin, acknowledged, intensity, comparing, viewingOriginal, disabled,
  acknowledge, start, changeIntensity, compare, cancel, apply }: Props) {
  const eligible = report ? canPreviewXmp(report) : !!builtin;
  const canApply = !disabled && eligible && (!report || acknowledged);
  return <section className="xmp-controls" aria-label={report ? 'XMP 프리셋 호환 보고' : '기본 프리셋 설정'}>
    <h2>{report?.name ?? builtin?.name}</h2>
    {report && <XmpCompatibilityReport report={report} />}
    {builtin && <div className="xmp-report">
      <h3>설정 항목</h3>
      <ul>{Object.entries(builtin.patch.controls).map(([key, value]) => <li key={key}>
        {key === 'light.exposure' ? '노출' : key === 'color.saturation' ? '채도' : key}: {value}{key === 'light.exposure' ? ' EV' : ''}
      </li>)}</ul>
    </div>}
    {report && eligible && <label className="xmp-ack"><input type="checkbox" checked={acknowledged} disabled={disabled}
      onChange={event => acknowledge(event.currentTarget.checked)} />미검증 부분 적용 확인</label>}
    {intensity !== undefined && <label className="xmp-intensity">강도 {intensity}%
      <input type="range" min={0} max={100} step={1} value={intensity} disabled={disabled}
        onChange={event => changeIntensity(event.currentTarget.valueAsNumber)} />
    </label>}
    <div className="xmp-buttons">
      <button type="button" className="secondary-button" onClick={cancel}>취소</button>
      {intensity === undefined
        ? <button type="button" className="primary-button" disabled={!canApply} onClick={start}>미리보기</button>
        : <><button type="button" className="secondary-button" disabled={disabled} onClick={compare}
            aria-pressed={comparing && !viewingOriginal}>{comparing ? '프리셋 적용 후 보기' : '프리셋 적용 전 보기'}</button>
          <button type="button" className="primary-button" disabled={!canApply} onClick={apply}>최종 적용</button></>}
    </div>
    {intensity !== undefined && <p role="status">{viewingOriginal ? '원본 보는 중' : comparing ? '프리셋 적용 전 편집 보는 중' : '프리셋 미리보기 중 · 아직 저장되지 않음'}</p>}
  </section>;
}
