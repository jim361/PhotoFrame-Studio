import { useId, useLayoutEffect, useState } from 'react';
import { defaultFrameBorderColor, defaultMatteColor, frameQuickRatios, inspectPrintOutput, matchFrameQuickRatio, maxPrintDpi, validFrameOutput } from './output.ts';
import type { FrameOutput, StoredFrameOutput } from './output';
import { frameOutputAppearance } from './frameOutputAppearance.ts';
import { maxFrameEdge } from '../photoLimits.ts';

type Colors = Pick<FrameOutput, 'color' | 'borderColor'>;
type SizedDraft = Colors & (
  | { mode: 'ratio'; width: string; height: string }
  | { mode: 'print'; widthMm: string; heightMm: string; dpi: string }
);
type Draft = { mode: 'auto' } | SizedDraft;
type Pending = { value: FrameOutput | undefined; draft: Draft; appearanceEdited: boolean }
  | { remember: StoredFrameOutput };

function colors({ color, borderColor }: Colors): Colors {
  return { ...(color !== undefined && { color }), ...(borderColor !== undefined && { borderColor }) };
}

function toDraft(output: FrameOutput | undefined): Draft {
  if (output?.mode === 'ratio') return { ...output, width: String(output.width), height: String(output.height) };
  if (output?.mode === 'print') return { ...output, widthMm: String(output.widthMm), heightMm: String(output.heightMm), dpi: String(output.dpi) };
  return { mode: 'auto' };
}

function toOutput(draft: SizedDraft): StoredFrameOutput;
function toOutput(draft: Draft): StoredFrameOutput | undefined;
function toOutput(draft: Draft): StoredFrameOutput | undefined {
  if (draft.mode === 'ratio') return { ...draft, width: Number(draft.width), height: Number(draft.height) };
  if (draft.mode === 'print') return { ...draft, widthMm: Number(draft.widthMm), heightMm: Number(draft.heightMm), dpi: Number(draft.dpi) };
}

const defaults = {
  ratio: { mode: 'ratio', width: '3', height: '2' },
  print: { mode: 'print', widthMm: '152.4', heightMm: '101.6', dpi: '300' },
} as const;

const white = '#ffffff';

function newOutputColors(value?: FrameOutput): Colors {
  return value ? colors(value) : frameOutputAppearance.read();
}

function matchesAppliedOutput(value: FrameOutput | undefined, requested: StoredFrameOutput): value is StoredFrameOutput {
  if (!value || value.color !== requested.color || value.borderColor !== requested.borderColor) return false;
  if (value.mode === 'ratio' && requested.mode === 'ratio') return value.width === requested.width && value.height === requested.height;
  return value.mode === 'print' && requested.mode === 'print'
    && value.widthMm === requested.widthMm && value.heightMm === requested.heightMm && value.dpi === requested.dpi;
}

export function OutputControls({ value, onApply, openExport }: { value?: FrameOutput; onApply: (output: FrameOutput | undefined) => void; openExport?: () => void }) {
  const id = useId();
  const [pending, setPending] = useState<Pending>();
  const editing = pending && 'draft' in pending ? pending : undefined;
  const active = editing?.value === value ? editing : undefined;
  if (editing && !active) setPending(undefined);
  useLayoutEffect(() => {
    // The parent can reject an edit during workspace preflight. Only remember an accepted appearance.
    if (!pending || !('remember' in pending)) return;
    if (matchesAppliedOutput(value, pending.remember)) frameOutputAppearance.remember(value);
    setPending(undefined);
  }, [pending, value]);
  const applied = toDraft(value);
  const draft = active?.draft ?? applied;
  const output = toOutput(draft);
  const print = output?.mode === 'print' ? inspectPrintOutput(output) : undefined;
  const pixels = print?.pixels;
  const suggestedDpi = print?.suggestedDpi;
  const invalid = !!print?.warning || (output !== undefined && !validFrameOutput(output));
  const change = (next: Draft, appearanceEdited = active?.appearanceEdited ?? false) => setPending({ value, draft: next, appearanceEdited });
  const currentRatio = value?.mode === 'ratio' ? matchFrameQuickRatio(value) : undefined;
  const customLabel = value?.mode === 'print' ? '인쇄 크기 적용 중'
    : value?.mode === 'ratio' && !currentRatio ? `${value.width}:${value.height} 적용 중` : undefined;

  function apply(next?: StoredFrameOutput, remember = false) {
    onApply(next);
    setPending(remember && next ? { remember: next } : undefined);
  }

  function selectMode(mode: string) {
    if (mode === 'auto') {
      if (applied.mode === 'auto') setPending(undefined);
      else change({ mode }, false);
    } else if (mode === 'ratio' || mode === 'print') {
      if (mode === applied.mode && !active?.appearanceEdited) {
        setPending(undefined);
        return;
      }
      const appearance = draft.mode === 'auto' ? newOutputColors(value) : colors(draft);
      const size: SizedDraft = mode === applied.mode ? applied : defaults[mode];
      const { color: _color, borderColor: _borderColor, ...dimensions } = size;
      change({ ...dimensions, ...appearance });
    }
  }

  function applyQuickAppearance(next: SizedDraft) {
    if (active || invalid) {
      change(next, true);
      return;
    }
    const output = toOutput(next);
    if (matchesAppliedOutput(value, output)) frameOutputAppearance.remember(value);
    else apply(output, true);
  }

  function numberField(label: string, input: string, min: number, max: number, onChange: (text: string) => void, integer = false) {
    const number = Number(input);
    const outOfRange = !Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number));
    return <label className="caption-label">{label}
      <input type="number" min={min} max={max} step={integer ? 1 : 'any'} value={input}
        aria-invalid={outOfRange || (integer && !!suggestedDpi) || undefined} aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={event => onChange(event.target.value)} />
    </label>;
  }

  return <section className="frame-output-controls" data-output-pending={!!active || undefined} aria-label="프레임 출력 규격">
    <h3>완성본 비율</h3>
    <div className="frame-strip-choices frame-output-quick ratio-choices" role="group" aria-label="완성본 비율 빠른 선택">
      <button type="button" className="frame-action" aria-pressed={!value} onClick={() => {
        if (!value) setPending(undefined); else apply();
      }}>자동</button>
      {frameQuickRatios.map(({ label, width, height }) => <button key={label} type="button" className="frame-action" style={{ '--ratio-width': width / height * 26 + 'px' } as React.CSSProperties}
        aria-pressed={currentRatio?.label === label} onClick={() => {
          if (active?.appearanceEdited && draft.mode !== 'auto') {
            apply({ mode: 'ratio', width, height, ...colors(draft) }, true);
          } else if (currentRatio?.label === label) setPending(undefined);
          else apply({ mode: 'ratio', width, height, ...newOutputColors(value) });
        }}>{label}</button>)}
    </div>
    {currentRatio && !active && <p className="control-note">사진을 자르지 않고 바깥 여백으로 비율을 맞춥니다.</p>}
    <details className="frame-output-advanced frame-design-section">
      <summary>직접 비율·인쇄 크기{customLabel ? ` · ${customLabel}` : ''}</summary>
      <label className="frame-design-label frame-inline">출력 규격
        <select value={draft.mode} onChange={event => selectMode(event.target.value)}>
          <option value="auto">자동</option>
          <option value="ratio">완성본 비율</option><option value="print">인쇄 크기 (mm·DPI)</option>
        </select>
      </label>
      {draft.mode !== 'auto' && <p className="control-note">사진을 확대하지 않고 기존 프레임을 축소하거나 바깥 여백을 더해 가운데 배치합니다.</p>}
      {draft.mode === 'ratio' && <>
        {numberField('가로 비율', draft.width, .01, 100, width => change({ ...draft, width }))}
        {numberField('세로 비율', draft.height, .01, 100, height => change({ ...draft, height }))}
      </>}
      {draft.mode === 'print' && <>
        {numberField('가로 (mm)', draft.widthMm, .1, 2000, widthMm => change({ ...draft, widthMm }))}
        {numberField('세로 (mm)', draft.heightMm, .1, 2000, heightMm => change({ ...draft, heightMm }))}
        {numberField('DPI', draft.dpi, 1, maxPrintDpi, dpi => change({ ...draft, dpi }), true)}
        {pixels && <p className="control-note">계산 크기: {pixels.width} × {pixels.height} px</p>}
        <p className="control-note">DPI는 픽셀 크기를 계산하는 데만 사용합니다. 파일에 DPI 태그를 기록하거나 사진을 인쇄하지 않습니다.</p>
        <p className="control-note">출력 시 원본 크기를 선택해 규격을 유지하세요. 8비트와 16비트 완성 프레임은 긴 변 {maxFrameEdge}px, 1억 2,800만 화소까지 지원합니다.</p>
      </>}
    </details>
    {invalid && <p className="frame-warning" role="status" id={`${id}-error`}>
      {draft.mode === 'ratio' ? '가로와 세로 비율을 각각 0.01~100 사이로 입력해 주세요.'
        : print?.warning ?? '출력 규격을 확인해 주세요.'}
      {' 기존 규격은 그대로 유지됩니다.'}
    </p>}
    {draft.mode === 'print' && suggestedDpi !== undefined &&
      <button type="button" className="frame-action" onClick={() => change({ ...draft, dpi: String(suggestedDpi) })}>
        {`추천값 ${suggestedDpi} DPI로 변경`}
      </button>}
    {draft.mode !== 'auto' && <>
      <div className="matte-choice" role="group" aria-label="바깥 여백 색">
        <h3>바깥 여백</h3>
        <div className="frame-strip-choices frame-output-quick">
          {([['검정', defaultMatteColor], ['흰색', white]] as const).map(([label, color]) =>
            <button key={color} type="button" className="frame-action" aria-pressed={draft.color?.toLowerCase() === color}
              onClick={() => applyQuickAppearance({ ...draft, color })}>{label}</button>)}
        </div>
        <label className="matte-custom" style={{ '--matte': draft.color } as React.CSSProperties} data-custom={!!draft.color && ![white, defaultMatteColor].includes(draft.color.toLowerCase())}>사용자 색
          <input type="color" value={draft.color?.toLowerCase() ?? defaultMatteColor}
            onChange={event => change({ ...draft, color: event.target.value }, true)} />
        </label>
      </div>
      <div className="border-choice" role="group" aria-label="안쪽 프레임 경계선">
        <label className="border-toggle">
          <input type="checkbox" checked={draft.borderColor !== undefined} onChange={event => {
            if (event.target.checked) {
              change({ ...draft, borderColor: defaultFrameBorderColor }, true);
            } else {
              const { borderColor, ...rest } = draft;
              applyQuickAppearance({ ...rest, color: draft.color ?? defaultMatteColor });
            }
          }} />
          프레임 경계선
        </label>
        {draft.borderColor !== undefined && <label className="frame-design-label frame-inline">경계선 색
          <input type="color" value={draft.borderColor.toLowerCase()}
            onChange={event => change({ ...draft, borderColor: event.target.value }, true)} />
        </label>}
      </div>
    </>}
    {active && <div className="frame-metadata-actions">
      <button type="button" disabled={invalid} onClick={() => {
        if (invalid) return;
        apply(output, active.appearanceEdited);
      }}>출력 규격 적용</button>
      <button type="button" onClick={() => setPending(undefined)}>변경 취소</button>
      {!invalid && <p className="control-note">적용하면 변경 사항이 미리보기에 반영됩니다.</p>}
    </div>}
    <div className="output-next">
      <p>{active ? '출력 규격을 적용하거나 변경을 취소하면 내보내기 설정을 열 수 있습니다.'
        : '저장 크기와 촬영 정보 포함 여부는 내보낼 때 정합니다.'}</p>
      <button type="button" className="secondary-button" aria-label="내보내기 설정 열기" disabled={!openExport || !!active} onClick={openExport}>
        내보내기 설정 <span aria-hidden="true">→</span>
      </button>
    </div>
  </section>;
}
