import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { batchRecipeFields, createBatchPatch } from './batchEdit';
import type { BatchEngine, BatchPatch } from './batchEdit';
import './batch-adjust.css';

type Props = {
  engine: BatchEngine; names: string[]; recipe: string; copiedRecipe: string | null;
  apply: (patch: BatchPatch) => void; close: () => void;
};

export default function BatchAdjustDialog(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const generation = useRef(0);
  const readingRef = useRef(false);
  const sourceRef = useRef(props.recipe);
  const [text, setText] = useState(props.recipe);
  const [fields, setFields] = useState(() => batchRecipeFields(props.engine, props.recipe));
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [source, setSource] = useState('현재 사진의 보정');
  useEffect(() => {
    const element = dialog.current!; element.showModal();
    return () => { ++generation.current; element.close(); };
  }, []);
  function choose(next: string, label: string) {
    ++generation.current; readingRef.current = false; setReading(false);
    try {
      const nextFields = batchRecipeFields(props.engine, next);
      sourceRef.current = next;
      setFields(nextFields); setText(next); setSelected([]); setError(''); setSource(label);
    } catch (reason) {
      // An invalid replacement must never leave the old recipe silently applicable.
      sourceRef.current = '';
      setFields([]); setSelected([]); setText(''); setSource(label);
      setError(reason instanceof Error ? reason.message : '레시피를 읽지 못했습니다.');
    }
  }
  async function read(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file) return;
    const request = ++generation.current;
    readingRef.current = true; setReading(true); setSelected([]); setError('');
    try {
      if (file.size > 100_000) throw new Error('보정 레시피는 100KB 이하만 지원합니다.');
      const next = await file.text();
      if (request === generation.current) choose(next, file.name);
    } catch (reason) {
      if (request === generation.current) {
        sourceRef.current = ''; setFields([]); setText(''); setSource(file.name);
        setError(reason instanceof Error ? reason.message : '레시피를 읽지 못했습니다.');
      }
    } finally { if (request === generation.current) { readingRef.current = false; setReading(false); } }
  }
  function apply() {
    if (readingRef.current || text !== sourceRef.current) return;
    try { props.apply(createBatchPatch(props.engine, text, selected)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '일괄 보정을 적용하지 못했습니다.'); }
  }
  return <dialog ref={dialog} className="batch-dialog" aria-labelledby="batch-title"
    onCancel={event => { event.preventDefault(); props.close(); }}>
    <header><h2 id="batch-title">선택 사진 일괄 보정</h2><button onClick={props.close} aria-label="일괄 보정 취소">닫기</button></header>
    <p>{props.names.length}장 · {props.names.join(', ')}</p>
    <p>체크한 보정값만 같은 값으로 적용합니다. 프레임·구도·부분 보정은 유지됩니다.</p>
    <div className="batch-sources">
      <button onClick={() => choose(props.recipe, '현재 사진의 보정')}>현재 사진</button>
      <button disabled={!props.copiedRecipe} onClick={() => props.copiedRecipe && choose(props.copiedRecipe, '복사한 보정')}>복사한 보정</button>
      <label>JSON 레시피 열기<input type="file" accept=".json,application/json" aria-label="일괄 보정 JSON 레시피" onChange={read} /></label>
    </div>
    <p role="status">{reading ? '레시피를 읽는 중…' : `${source} · ${selected.length}개 항목 선택`}</p>
    <fieldset disabled={reading}>
      <legend>적용할 항목</legend>
      <div className="batch-choices"><button onClick={() => setSelected(fields.map(item => item.field))}>항목 전체 선택</button><button onClick={() => setSelected([])}>선택 해제</button></div>
      <div className="batch-fields">{fields.map(item => <label key={item.field}>
        <input type="checkbox" checked={selected.includes(item.field)} onChange={event => setSelected(current => event.target.checked ? [...current, item.field] : current.filter(field => field !== item.field))} />{item.label}
      </label>)}</div>
      {!fields.length && !error && <p>이 레시피에 적용할 보정값이 없습니다.</p>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <footer><button onClick={props.close}>취소</button><button className="primary-button" disabled={reading || !selected.length || !!error} onClick={apply}>{props.names.length}장에 적용</button></footer>
  </dialog>;
}
