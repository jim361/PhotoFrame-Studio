import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { dialogKeyDown, useDialogHistory } from './useDialogHistory';
import { useDraftClose } from './DraftCloseDialog';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Crop, RotateCcw, ScanLine, Ruler, X } from 'lucide-react';
import { compositionOf, cropToRatio, orientedSize, validNativeCrop, withAngle, withComposition } from './nativeComposition';
import { hasPerspective } from './nativePerspective';
import { cropSource, cropTransform, displayRect, dragCrop, lineAngle } from './cropGeometry';
import type { Grip } from './cropGeometry';
import type { NativePoint, NativeSettings } from './nativeSettings';
import { NativePhotoRenderer } from './nativePhoto';
import type { Photo } from './editor';
import './crop.css';

type Props = {
  photo: Extract<Photo, {engine:'lightcraft'}>;
  onChange: (value: NativeSettings) => boolean | void;
};
type Drag = { pointer: number; start: NativePoint; base: NativeSettings; grip: Grip | 'line' };
const grips = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se'] as const;
const ratios = ['자유', '원본', '1:1', '4:5', '3:2', '16:9', '5:4', '2:3', '9:16'] as const;
type Ratio = typeof ratios[number];
const guides = ['없음', '삼분할', '격자'] as const;
const pct = (x: number) => (100 * x) + '%';
const messageError = '수평을 분석하지 못했습니다. 두 점으로 맞춰 보세요.';

export function CropTool(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="crop-open" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Crop size={16}/>사진에서 편집<span>자르기 · 자동 수평</span><ChevronRight size={15}/>
    </button>
    {open && createPortal(<CropDialog {...props} close={() => setOpen(false)}/>, document.body)}
  </>;
}

function CropDialog({photo, onChange, close}: Props & {close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null), stage = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const analysis = useRef<Worker | null>(null);
  const renderer = useRef<NativePhotoRenderer | null>(null);
  const [original] = useState(photo);
  const initial = original.edit.native;
  const source = original.original ?? original;
  const size = orientedSize(initial, source.width, source.height);
  // Remember the last deliberate crop along with the angle to avoid shrinking it on every turn.
  const history = useDialogHistory({draft:initial, basis:initial, ratio:'자유' as Ratio});
  const {basis,ratio} = history.current;
  const [dragPreview,setDragPreview] = useState<NativeSettings>();
  const draft = dragPreview ?? history.current.draft;
  const slider = useRef<symbol | undefined>(undefined);
  const [guide, setGuide] = useState<typeof guides[number]>('삼분할');
  const [line, setLine] = useState(false);
  const [first, setFirst] = useState<NativePoint>();
  const [end, setEnd] = useState<NativePoint>();
  const [view, setView] = useState({w:1,h:1});
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('사진 불러오는 중…');
  const c = compositionOf(draft), angle = c.angle ?? 0;
  const r = displayRect(c.crop, c);
  const cw = r.x1 - r.x0, ch = r.y1 - r.y0;
  const scale = Math.min(view.w / size.width, view.h / size.height);
  const w = size.width * scale, h = size.height * scale;
  const rect = {left:pct(r.x0), top:pct(r.y0), width:pct(cw), height:pct(ch)};
  const different = angle !== (compositionOf(initial).angle ?? 0)
    || (Object.keys(c.crop) as (keyof typeof c.crop)[]).some(k => Math.abs(c.crop[k] - compositionOf(initial).crop[k]) > 1e-12);
  const canLevel = Math.min(size.width, size.height) > 1;
  const { requestClose, confirmation } = useDraftClose(different, {
    title: '자르기와 수평 변경을 적용할까요?',
    description: '버리면 이 창에서 바꾼 구도만 사라집니다.',
    busy, close, apply,
  });

  useLayoutEffect(() => {
    const el = dialog.current!, box = stage.current!;
    el.showModal();
    const resize = () => setView({w:Math.max(1, box.clientWidth - 64), h:Math.max(1, box.clientHeight - 64)});
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    return () => {
      observer.disconnect();
      analysis.current?.terminate();
      analysis.current = null;
      renderer.current?.stop();
      el.close();
    };
  }, []);

  useEffect(() => {
    const loader = new NativePhotoRenderer();
    let active = true;
    loader.output(original, cropSource(initial), 'preview', 2048).then(result => {
      if (!active) return;
      const el = canvas.current!;
      el.width = result.width;
      el.height = result.height;
      el.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(result.buffer), result.width, result.height), 0, 0);
      setReady(true);
      setNotice('');
    }).catch(() => {
      if (active) setNotice('사진을 열 수 없습니다. 원본 연결을 확인해 주세요.');
    }).finally(() => loader.stop());
    return () => { active = false; loader.stop(); };
  }, [original, initial]);

  function changeMode(next = false) {
    setFirst(undefined); setEnd(undefined); setLine(next); setNotice('');
  }
  function selectCrop(next: NativeSettings, nextRatio = ratio) {
    if (next !== draft || nextRatio !== ratio) history.change({draft:next,basis:next,ratio:nextRatio});
    changeMode();
  }
  function chooseRatio(key: Ratio) {
    if (key === '자유') {
      if (key !== ratio) history.change({...history.current,ratio:key});
      changeMode(); return;
    }
    const [a,b] = key.split(':').map(Number);
    selectCrop(cropToRatio(draft, source.width, source.height, key === '원본' ? null : a / b), key);
  }
  function adjust(deg: number, feedback = '') {
    changeMode();
    const next = withAngle(basis, deg, source.width, source.height);
    if (Math.abs((compositionOf(next).angle ?? 0) - deg) > 1e-8) {
      setNotice('이 각도에서는 유효한 사진 영역을 만들 수 없습니다.');
      return;
    }
    if (deg !== angle) history.change({draft:next,basis,ratio},slider.current);
    setNotice(feedback);
  }
  function stopAnalysis() {
    analysis.current?.terminate();
    analysis.current = null;
    renderer.current?.stop();
    renderer.current = null;
    setBusy(false);
  }
  async function autoLevel() {
    if (!ready || busy) return;
    changeMode();
    setBusy(true);
    setNotice('수평선과 직선 분석 중…');
    try {
      const worker = new Worker(new URL('./straightenWorker.ts', import.meta.url), {type:'module'});
      analysis.current = worker;
      worker.onerror = () => {
        if (worker === analysis.current) { stopAnalysis(); setNotice(messageError); }
      };
      worker.onmessage = ({data}) => {
        if (worker !== analysis.current) return;
        stopAnalysis();
        if (data.error) { setNotice(messageError); return; }
        if (!Number.isFinite(data.angle)) {
          setNotice('뚜렷한 기준선이 없습니다. 두 점으로 직접 맞춰 보세요.');
          return;
        }
        const deg = Math.abs(data.angle) <= .1 ? 0 : Math.round(data.angle * 100) / 100;
        adjust(deg, deg === 0 ? '이미 수평입니다.' : '자동 수평 ' + deg.toFixed(2) + '°');
      };
      // Analyze the entire upright photo, never the dark surround or a previous correction.
      let image: ImageData;
      if (hasPerspective(c)) {
        const base = cropSource(initial);
        const projected = withComposition(base, {...compositionOf(base), perspective:c.perspective});
        const safe = cropToRatio(projected, source.width, source.height, null);
        const loader = new NativePhotoRenderer();
        renderer.current = loader;
        const out = await loader.output(original, safe, 'preview', 1024);
        if (analysis.current !== worker) return;
        image = new ImageData(new Uint8ClampedArray(out.buffer), out.width, out.height);
      } else {
        const el = canvas.current!, temp = document.createElement('canvas');
        const k = Math.min(1, 1024 / Math.max(el.width, el.height));
        temp.width = Math.max(1, Math.round(el.width * k));
        temp.height = Math.max(1, Math.round(el.height * k));
        const ctx = temp.getContext('2d')!;
        ctx.drawImage(el, 0, 0, temp.width, temp.height);
        image = ctx.getImageData(0, 0, temp.width, temp.height);
      }
      worker.postMessage(image, [image.data.buffer]);
    } catch {
      if (dialog.current?.open) { stopAnalysis(); setNotice(messageError); }
    }
  }

  function point(e: PointerEvent) {
    const box = area.current!.getBoundingClientRect();
    const clip = (n: number) => Math.min(1, Math.max(0, n));
    return { x: clip((e.clientX - box.left) / box.width), y: clip((e.clientY - box.top) / box.height) };
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!ready || busy || drag.current || e.button !== 0 || !e.isPrimary) return;
    const grip = line ? 'line' : (e.target as HTMLElement).closest<HTMLElement>('[data-grip]')?.dataset.grip as Grip;
    if (!grip) return;
    e.preventDefault();
    area.current!.focus({preventScroll:true});
    area.current!.setPointerCapture(e.pointerId);
    const p = point(e);
    drag.current = { pointer:e.pointerId, start:p, base:draft, grip };
    setNotice('');
    if (line) { if (!first) setFirst(p); setEnd(p); }
  }
  function move(e: PointerEvent<HTMLDivElement>, finish = false) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) {
      if (line && first && e.type === 'pointermove') setEnd(point(e));
      return;
    }
    const p = point(e);
    if (finish) drag.current = null;
    if (d.grip === 'line') {
      setEnd(p);
      const a = first ?? d.start;
      if (!finish || Math.hypot((p.x-a.x)*w, (p.y-a.y)*h) < 10) return;
      const next = lineAngle(c, size, a, p);
      if (next === undefined) {
        changeMode(true);
        setNotice('수평 조정 범위는 ±45°입니다. 기준선을 다시 지정하세요.');
      } else adjust(next);
      return;
    }
    const next = dragCrop(d.base, source, d.grip, {x:p.x-d.start.x, y:p.y-d.start.y}, ratio !== '자유' || e.shiftKey);
    if (!finish) { setDragPreview(next); return; }
    setDragPreview(undefined);
    if (next !== d.base) history.change({draft:next,basis:next,ratio});
  }
  function abortDrag(e: PointerEvent) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    setDragPreview(undefined);
    changeMode();
  }
  function keyMove(e: KeyboardEvent) {
    if (line || busy || !ready || drag.current) return;
    const step = e.shiftKey ? 10 : 1;
    const x = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const y = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    if (x || y) {
      e.preventDefault();
      selectCrop(dragCrop(draft, source, 'move', {x:x/size.width, y:y/size.height}, false));
    }
  }
  function apply() {
    if (!different || !ready || busy || drag.current) return;
    if (!validNativeCrop(c, size) || photo.edit.native !== initial) {
      setNotice('현재 구도를 적용할 수 없습니다. 창을 다시 열어 주세요.');
      return;
    }
    if (onChange(draft) === false) { setNotice('구도를 저장할 수 없습니다.'); return; }
    close();
  }
  const count = guide === '삼분할' ? 3 : guide === '격자' ? 8 : 1;
  return <dialog ref={dialog} className="crop-dialog" aria-labelledby="crop-title"
    onKeyDown={e => dialogKeyDown(e, direction => {
      if (!ready || busy || drag.current || slider.current) return;
      if (line) { changeMode(); return; }
      history.move(direction);
      setNotice('');
    })} onCancel={e => {
      e.preventDefault();
      if (line || drag.current) {
        drag.current = null;
        setDragPreview(undefined);
        changeMode();
      } else requestClose();
    }}>
    <header>
      <Crop size={17}/><h2 id="crop-title">자르기와 수평</h2><span>{original.name}</span>
      <button type="button" aria-label="구도 편집 닫기" onClick={requestClose}><X size={17}/></button>
    </header>
    <div className="crop-work">
      <div className="crop-stage" ref={stage}>
        <div ref={area} className="crop-area" style={{width:w,height:h,visibility:ready?'visible':'hidden'}}
          data-line={line} tabIndex={0} aria-label="사진 자르기 영역" role="group"
          onPointerDown={start} onPointerMove={e => move(e)} onPointerUp={e => move(e,true)}
          onPointerCancel={abortDrag} onLostPointerCapture={abortDrag} onKeyDown={keyMove}>
          <div className="crop-clip">
            <canvas ref={canvas} style={{transform:cropTransform(c,Math.max(w,h))}}/>
            <div className="crop-shade" style={rect}/>
          </div>
          <div className="crop-box" data-grip="move" style={rect}>
            {!line && Array.from({length:count - 1}, (_,i) =>
              <div key={i} className="crop-guide">
                <i style={{left:pct((i+1)/count)}}/><i style={{top:pct((i+1)/count)}}/>
              </div>)}
            {!line && grips.map(g => <i key={g} data-grip={g} className={'crop-grip crop-'+g}/>)}
          </div>
          {line && first && <svg className="crop-line" width="100%" height="100%" aria-hidden="true">
            {end && <line x1={pct(first.x)} y1={pct(first.y)} x2={pct(end.x)} y2={pct(end.y)}/>}
            {[first,end].map((p,i) => p && <circle key={i} cx={pct(p.x)} cy={pct(p.y)} r="4"/>)}
          </svg>}
        </div>
      </div>
      <div className="crop-info">
        <span>{Math.round(cw*size.width)} × {Math.round(ch*size.height)} px</span>
        <span role="status">{notice || (line ? first ? '두 번째 점을 선택하세요.' : '수평선이나 수직선 위에 두 점을 찍거나 선을 그으세요.'
          : '테두리를 끌어 자르고 안쪽을 끌어 이동하세요.')}</span>
      </div>
    </div>
    <aside>
      <fieldset disabled={!ready || busy}>
        <legend>자르기 비율</legend>
        <div className="crop-ratios">{ratios.map(key =>
          <button type="button" key={key} aria-pressed={ratio === key} onClick={() => chooseRatio(key)}>{key}</button>)}</div>
      </fieldset>
      <fieldset disabled={!ready || busy || !canLevel}>
        <legend>수평 맞추기</legend>
        <div className="crop-actions">
          <button type="button" className="crop-auto" onClick={autoLevel}><ScanLine size={15}/>자동 수평</button>
          <button type="button" aria-pressed={line} onClick={() => changeMode(!line)}><Ruler size={15}/>두 점</button>
        </div>
        <label>각도<output>{angle.toFixed(2)}°</output>
          <input type="range" min={-45} max={45} step={.01} value={angle} aria-label="수평 각도"
            onPointerDown={()=>{slider.current=Symbol();}}
            onPointerUp={()=>{slider.current=undefined;}} onLostPointerCapture={()=>{slider.current=undefined;}}
            onPointerCancel={()=>{slider.current=undefined;}} onBlur={()=>{slider.current=undefined;}}
            onChange={e => adjust(e.currentTarget.valueAsNumber)}/>
        </label>
        <div className="crop-fine">
          <button type="button" disabled={angle<=-45} onClick={() => adjust(Math.max(-45,Math.round((angle-.1)*100)/100))}>−0.1°</button>
          <button type="button" onClick={() => adjust(0)}>0°</button>
          <button type="button" disabled={angle>=45} onClick={() => adjust(Math.min(45,Math.round((angle+.1)*100)/100))}>+0.1°</button>
        </div>
      </fieldset>
      <fieldset disabled={!ready || busy}>
        <legend>안내선</legend>
        <div className="crop-options">{guides.map(key =>
          <button type="button" key={key} aria-pressed={guide === key} onClick={() => { changeMode(); setGuide(key); }}>{key}</button>)}</div>
      </fieldset>
    </aside>
    <footer>
      <button type="button" disabled={!ready || busy} onClick={() => selectCrop(initial, '자유')}>
        <RotateCcw size={14}/>편집 전으로</button>
      <button type="button" onClick={requestClose}>취소</button>
      <button type="button" className="crop-apply" disabled={!ready || busy || !different} onClick={apply}><Check size={15}/>적용</button>
    </footer>
    {confirmation}
  </dialog>;
}
