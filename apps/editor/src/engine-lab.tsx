import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LatestTask, Superseded } from './latestTask';
import { canvasBlob, initialEdit, loadImage, renderPhoto } from './editor';
import { assertSrgbCanvas, tagSrgbCanvasPng } from './pngColor';
import { emptyHistory, recordEdit, travelHistory } from './editHistory';
import { LightcraftClient } from './lightcraftClient';
import type { NativeOutput, NativeSource } from './lightcraftClient';
import NativeSettingsControls from './NativeSettingsControls';
import { initialNativeSettings, serializeNativeSettings } from './nativeSettings';
import type { NativeSettings } from './nativeSettings';
import HistogramPanel from './HistogramPanel';
import type { Histogram } from './histogram';
import './engine-lab.css';

type Job = { source: NativeSource; settings: string; caption: string };
type Result = { output: NativeOutput; rendered: Awaited<ReturnType<typeof renderPhoto>>; key: string };
const jobKey = (job: Job) => JSON.stringify([job.source.key, job.settings, job.caption]);
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function EngineLab() {
  const [source, setSource] = useState<NativeSource | null>(null);
  const [editing, setEditing] = useState(() => ({ value: initialNativeSettings(), history: emptyHistory<NativeSettings>() }));
  const [caption, setCaption] = useState('LightCraft · PhotoFrame');
  const [status, setStatus] = useState('JPG·불투명 PNG·16비트 RGB TIFF를 열어 주세요.');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [stats, setStats] = useState<NativeOutput | null>(null);
  const [resultKey, setResultKey] = useState('');
  const [histogram, setHistogram] = useState<Histogram | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const queue = useRef<LatestTask<Job, Result> | null>(null);
  const engine = useRef<LightcraftClient | null>(null);
  const fileVersion = useRef(0);
  const gesture = useRef<string | undefined>(undefined);
  const serialized = serializeNativeSettings(editing.value);
  const currentKey = source ? jobKey({ source, settings: serialized, caption }) : '';
  const ready = !!stats && !busy && !opening && !error && !exporting && resultKey === currentKey;
  useEffect(() => {
    const client = new LightcraftClient(); engine.current = client;
    const tasks = new LatestTask<Job, Result>(async job => {
      const output = await client.request(job.source, job.settings, 'preview');
      const raw = document.createElement('canvas'); raw.width = output.width; raw.height = output.height;
      raw.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(output.buffer), output.width, output.height), 0, 0);
      const url = URL.createObjectURL(await canvasBlob(raw));
      try {
        // All image adjustments were applied by Rust. The existing renderer only composes the frame.
        const rendered = await renderPhoto(await loadImage(url), { ...initialEdit, caption: job.caption }, Infinity);
        return { output, rendered, key: jobKey(job) };
      } finally { URL.revokeObjectURL(url); }
    });
    queue.current = tasks;
    return () => { ++fileVersion.current; tasks.dispose(); client.stop(); queue.current = null; engine.current = null; };
  }, []);
  useEffect(() => {
    if (!source) return;
    let canceled = false;
    const version = fileVersion.current;
    setBusy(true); setError(false);
    queue.current!.request({ source, settings: serialized, caption }).then(({ output, rendered, key }) => {
      if (canceled || version !== fileVersion.current || !canvas.current) return;
      canvas.current.width = rendered.canvas.width; canvas.current.height = rendered.canvas.height;
      canvas.current.getContext('2d')!.drawImage(rendered.canvas, 0, 0);
      setStats(output); setHistogram(rendered.histogram); setResultKey(key); setStatus('원본 SHA-256 일치 · 렌더링 완료'); setBusy(false);
    }).catch(reason => {
      if (canceled || version !== fileVersion.current || reason instanceof Superseded) return;
      setStats(null); setHistogram(null); setResultKey('');
      setStatus(reason instanceof Error ? reason.message : String(reason)); setError(true); setBusy(false);
    });
    return () => { canceled = true; };
  }, [source, serialized, caption]);
  const update = (next: NativeSettings) => setEditing(previous => ({ value: next, history: recordEdit(previous.history, previous.value, next, gesture.current) }));
  const travel = (direction: 'undo' | 'redo') => setEditing(previous => travelHistory(previous.history, previous.value, direction));
  async function openFile(file?: File) {
    if (!file || exporting) return;
    const version = ++fileVersion.current;
    setOpening(true); setBusy(true); setError(false); setStats(null); setHistogram(null); setResultKey('');
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error('이 검증은 64MiB 이하 파일만 엽니다.');
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      if (fileVersion.current !== version) return;
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      setSource({ key: crypto.randomUUID(), file, hash });
      setEditing({ value: initialNativeSettings(), history: emptyHistory<NativeSettings>() });
      setOpening(false);
    } catch (reason) { if (fileVersion.current === version) { setStatus(String(reason)); setError(true); setBusy(false); setOpening(false); } }
  }
  async function save(kind: 'preview' | 'png16') {
    if (!canvas.current || !ready || !source) return;
    setExporting(true);
    try {
      if (kind === 'preview') {
        assertSrgbCanvas(canvas.current);
        download(await tagSrgbCanvasPng(await canvasBlob(canvas.current)), 'lightcraft-photoframe.png');
      }
      else {
        const output = await engine.current!.request(source, serialized, 'png16');
        download(new Blob([output.buffer], { type: 'image/png' }), 'lightcraft-photo-16bit.png');
        setStats(previous => previous ? { ...previous, cacheBytes: output.cacheBytes, memoryBytes: output.memoryBytes } : previous);
        setStatus(`16비트 sRGB PNG 저장 · ${output.width} × ${output.height} · 프레임 제외 · ${Math.round(output.renderMs)}ms`);
      }
    } catch (reason) { setStatus(reason instanceof Error ? reason.message : String(reason)); }
    finally { setExporting(false); }
  }
  return <main className="engine-lab">
    <header><div><small>개발 검증용 · LightCraft WASM</small><h1>사진의 빛과 색을 더 세밀하게</h1></div><a href="/">작업실</a></header>
    <p>JPG·불투명 PNG·16비트 RGB TIFF · 최대 1,200만 화소. TIFF는 20MiB 이하의 단일 이미지·무손실 스트립만 허용합니다. 기존 작업실과 별개의 엔진 검증 화면이며, 여기의 보정값은 자동 저장되지 않습니다.</p>
    <div className="lab-layout"><section className="lab-preview" aria-busy={busy || exporting}>
      <HistogramPanel value={histogram} clipping={false} toggle={() => {}} />
      <canvas ref={canvas} aria-label="LightCraft 엔진 보정 결과" style={{ visibility: error || !stats ? 'hidden' : 'visible' }} />
      <p role="status" className={error ? 'lab-error' : ''}>{exporting ? '출력 파일을 만들고 있어요…' : busy ? '사진을 처리하고 있어요…' : status}</p>
    </section><section className="lab-controls">
      <label className="lab-file">원본 사진 열기<input aria-label="엔진 검증 사진" type="file" accept=".jpg,.jpeg,.png,.tif,.tiff" disabled={exporting} onChange={e => { void openFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
      <fieldset disabled={!source || opening || exporting} onPointerDownCapture={() => { gesture.current = crypto.randomUUID(); }} onPointerUpCapture={() => { gesture.current = undefined; }} onPointerCancelCapture={() => { gesture.current = undefined; }}>
        <legend className="lab-sr-only">사진 보정</legend>
        <div className="lab-history"><button disabled={!editing.history.past.length || exporting} onClick={() => travel('undo')}>실행 취소</button><button disabled={!editing.history.future.length || exporting} onClick={() => travel('redo')}>다시 실행</button><button onClick={() => update(initialNativeSettings())}>보정 초기화</button></div>
        <NativeSettingsControls value={editing.value} onChange={update} />
        <label htmlFor="engine-caption">프레임 문구</label><input id="engine-caption" maxLength={80} value={caption} onChange={e => setCaption(e.target.value)} />
      </fieldset>
      <div className="lab-export"><button className="lab-save" disabled={!ready} onClick={() => void save('preview')}>프레임 PNG 저장</button><button disabled={!ready} onClick={() => void save('png16')}>16비트 보정본 PNG</button></div>
      <p>프레임 PNG는 현재 미리보기 크기의 8비트 출력입니다. 16비트 보정본은 프레임 없이 sRGB로 저장하며, 긴 변 2048px·400만 화소 이내입니다.</p>
      {stats && <details className="lab-diagnostics"><summary>처리 정보</summary><dl><dt>입력</dt><dd>{source?.file instanceof File ? source.file.name : ''} · {stats.sourceWidth} × {stats.sourceHeight} · {stats.bitDepth}비트</dd><dt>색 해석</dt><dd>{stats.colorSpace} · {stats.colorOrigin}</dd><dt>미리보기</dt><dd>{stats.width} × {stats.height} · EXIF 방향 {stats.orientation}</dd><dt>디코드</dt><dd>{stats.decoded ? `${Math.round(stats.decodeMs)}ms` : '원본 캐시 재사용'}</dd><dt>엔진 렌더</dt><dd>{Math.round(stats.renderMs)}ms</dd><dt>단계 캐시 / WASM 메모리</dt><dd>{(stats.cacheBytes / 1048576).toFixed(1)} / {(stats.memoryBytes / 1048576).toFixed(1)} MiB</dd></dl></details>}
    </section></div>
    <footer>LightCraft ae7ac42 · MIT / Apache-2.0 · RAW·Android 성능·화질 동등성은 아직 검증하지 않았습니다.</footer>
  </main>;
}
createRoot(document.getElementById('root')!).render(<EngineLab />);
