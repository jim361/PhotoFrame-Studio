import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { dialogKeyDown, useDialogHistory } from './useDialogHistory';
import { useDraftClose } from './DraftCloseDialog';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Eraser, Minus, Plus, ScanSearch, Undo2, X } from 'lucide-react';
import { NativePhotoRenderer } from './nativePhoto';
import { dustLimit, maxScratchRadius, scratchLimit, initialNativeSettings, withDust } from './nativeSettings';
import type { DustMark, NativeSettings } from './nativeSettings';
import { canAddStroke, markAt } from './dustSelection';
import { DustOverlay, type DrawMode } from './DustOverlay';
import type { Photo } from './editor';
import { reviewCandidates, approvalBlock } from './dustReview';
import { checkStroke, inspectionPoint, type Raster } from './dustInspection';
import { DustComparison } from './DustComparison';
import { CandidateOverlay, CandidateReview, type Proposal } from './DustCandidates';
import './dust.css';

type Props = {
  photo: Extract<Photo, {engine:'lightcraft'}>;
  onChange: (value: NativeSettings) => boolean | void;
};
type Draft = {marks:DustMark[]; queue:Proposal[]};
type View = 'marks' | 'highlight' | 'original' | 'healed' | 'detail';

export function DustTool(props: Props) {
  const [open,setOpen] = useState(false);
  const count = props.photo.edit.native.dust?.length ?? 0;
  return <>
    <button type="button" className="dust-open" onClick={() => setOpen(true)} aria-haspopup="dialog">
      <Eraser size={16}/>먼지·흠집 제거<span>{count ? count+'곳' : '자동 · 직접 선택'}</span><ChevronRight size={15}/>
    </button>
    {open && createPortal(<DustDialog {...props} close={() => setOpen(false)}/>,document.body)}
  </>;
}

function DustDialog({photo,onChange,close}: Props & {close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null), viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scan = useRef<Worker | null>(null);
  const [base] = useState(photo);
  const checking=useRef<NativePhotoRenderer | null>(null);
  const [held,setHeld]=useState(false);
  const [selected,setSelected]=useState<Proposal>();
  const [image,setImage] = useState<Raster>();
  const [healed,setHealed] = useState<Raster>();
  const [highlight,setHighlight] = useState<Raster & {level:number}>();
  const [level,setLevel] = useState(50);
  const [view,setView] = useState<View>('marks');
  const [viewportSize,setViewportSize] = useState({w:1,h:1});
  const [zoom,setZoom] = useState(1);
  const [film,setFilm] = useState(!!base.edit.native.dust?.some(m=>m.path)), [polarity,setPolarity] = useState<'both'|'dark'|'light'>('both');
  const [sensitivity,setSensitivity] = useState(50);
  const [scratch,setScratch] = useState(film);
  const [mode,setMode] = useState<DrawMode>(scratch?'straight':'dot');
  const [dotRadius,setDotRadius] = useState(6);
  const [lineRadius,setLineRadius] = useState(2);
  const radius = mode==='dot' ? dotRadius : lineRadius;
  const [busy,setBusy] = useState<'load'|'find'|'heal'|'guard'|''>('load');
  const [message,setMessage] = useState('');
  const [initial] = useState(() => base.edit.native.dust ?? []);
  const history = useDialogHistory<Draft>({marks:initial,queue:[]});
  const {marks,queue}=history.current;
  const reviewing=!!queue.length;
  const list=useMemo(()=>queue.filter(c=>c.held===held),[queue,held]);
  const candidate=selected && list.includes(selected)?selected:list[0];
  const changed = useMemo(()=>marks!==initial && JSON.stringify(marks)!==JSON.stringify(initial),[marks,initial]);
  const { requestClose, confirmation } = useDraftClose(changed, {
    title: '먼지·흠집 제거 변경을 적용할까요?',
    description: `확정한 ${marks.length}곳만 적용합니다. 미승인 후보는 제외됩니다. 버리면 이 창에서 바꾼 내용이 사라집니다.`,
    busy: !!busy, close, apply,
  });
  const editing = view==='marks'||view==='highlight';
  const inspecting = view==='highlight';
  const pending = inspecting && highlight?.level!==level;
  const shown = inspecting && highlight ? highlight : view==='healed' && healed ? healed : image;
  const lines = marks.filter(m=>m.path).length;
  const full = marks.length>=dustLimit;
  const lineFull = lines>=scratchLimit;
  const width = image?.width ?? 1, height = image?.height ?? 1;
  const scale = Math.min(viewportSize.w/width,viewportSize.h/height)*zoom;
  const source = base.original ?? base;
  const sourceLong = Math.max(source.width,source.height);
  const block = candidate?.blocked ? '검은 얼룩이 남아 승인할 수 없습니다. 제외 후 직접 표시해 주세요.'
    : candidate ? approvalBlock(marks,candidate.mark,width,height) : '';
  const proposed=useMemo(()=>candidate && !block ? [...marks,candidate.mark]:marks,[marks,candidate,block]);
  const detail=view==='detail';
  const focus=candidate?.mark??marks.at(-1);

  useLayoutEffect(()=>{
    if(detail||!viewport.current||zoom===1||!focus)return;
    const box=viewport.current, p=inspectionPoint(focus,width,height);
    box.scrollLeft=p.x*width*scale-box.clientWidth/2;
    box.scrollTop=p.y*height*scale-box.clientHeight/2;
  },[focus,zoom,width,height,scale,detail]);

  useLayoutEffect(() => {
    const el=dialog.current!, box=viewport.current!;
    el.showModal();
    const resize=()=>setViewportSize({w:Math.max(1,box.clientWidth-28),h:Math.max(1,box.clientHeight-28)});
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(box);
    return () => { observer.disconnect(); scan.current?.terminate(); scan.current=null; checking.current?.stop(); checking.current=null; el.close(); };
  },[]);

  useEffect(() => {
    const renderer=new NativePhotoRenderer();
    let alive=true;
    const settings=initialNativeSettings();
    renderer.output(base,settings,'preview',2048,undefined,true).then(result=>{
      if(alive) setImage(result);
    }).catch(()=>{ if(alive) setMessage('원본 미리보기를 열 수 없습니다. 사진 연결을 확인해 주세요.'); })
      .finally(()=>{renderer.stop(); if(alive)setBusy('');});
    return ()=>{alive=false;renderer.stop();};
  },[base]);

  useEffect(()=>{
    // Avoid running two WASM instances on separate copies of the same preview.
    if(!pending || !image || busy==='find')return;
    let worker:Worker|undefined;
    let active=true;
    const fail=()=>{
      if(!active)return;
      setView('marks');
      setMessage('강조 화면을 만들 수 없습니다.');
    };
    const timer=setTimeout(()=>{
      try {
        worker=new Worker(new URL('./dustWorker.ts',import.meta.url),{type:'module'});
        worker.onerror=fail;
        worker.onmessage=({data})=>{
          if(!active)return;
          if(data.error){fail();return;}
          setHighlight({level,width:image.width,height:image.height,buffer:data.buffer});
        };
        const rgba=image.buffer.slice(0);
        worker.postMessage({action:'highlight',rgba,width:image.width,height:image.height,sensitivity:level},[rgba]);
      }catch{fail();}
    },90);
    return ()=>{active=false;clearTimeout(timer);worker?.terminate();};
  },[pending,image,level,busy]);

  useEffect(()=>{
    if(view!=='healed' || healed || !proposed.length) return;
    let alive=true;
    const renderer=new NativePhotoRenderer();
    setBusy('heal');
    renderer.output(base,withDust(initialNativeSettings(),proposed),'preview',2048,undefined,true)
      .then(result=>{if(alive)setHealed(result);})
      .catch(()=>{if(alive){setView('marks');setMessage('복원 미리보기를 만들 수 없습니다.');}})
      .finally(()=>{renderer.stop();if(alive)setBusy('');});
    return ()=>{alive=false;renderer.stop();};
  },[view,healed,proposed,base]);

  useLayoutEffect(()=>{
    if(!shown || !canvas.current)return;
    const ctx=canvas.current.getContext('2d')!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(shown.buffer),shown.width,shown.height),0,0);
  },[shown,detail]);

  function editView() {
    if(!editing)setView('marks');
  }
  function chooseDetection(isFilm:boolean,lines:boolean) {
    setFilm(isFilm);setScratch(lines);setMode(lines?'straight':'dot');setMessage('');editView();
  }
  function resetPreview() {
    setHealed(undefined);
    setMessage('');
    editView();
  }
  function change(next:DustMark[],rest:Proposal[]=[]) {
    history.change({marks:next,queue:rest});
    setSelected(undefined);
    if(!rest.length)setHeld(false);
    if(detail && rest.length){
      setHealed(undefined);
      setMessage('');
    }else resetPreview();
  }
  function move(direction:'undo'|'redo') {
    if(busy)return;
    history.move(direction);
    setHeld(false);setSelected(undefined);
    resetPreview();
  }
  function choose(item?:Proposal) {
    setSelected(item);
    setMessage('');
    setHealed(undefined);
    if(view==='healed'||view==='original')setView('marks');
  }
  function decide(approve:boolean) {
    if(!candidate || busy || (approve && block))return;
    if(!approve){change(marks,queue.filter(c=>c!==candidate));return;}
    void add(candidate.mark,candidate);
  }
  async function add(mark:DustMark, item?:Proposal) {
    if(busy||full||checking.current||(!item && reviewing))return;
    if(mark.path && !canAddStroke(marks,mark)) {
      setMessage(lineFull?'흠집은 최대 20개까지 선택할 수 있습니다.':'선이 너무 짧거나 총길이 한도에 도달했습니다.');
      return;
    }
    if(mark.path){
      const renderer=new NativePhotoRenderer();
      checking.current=renderer;
      setBusy('guard');setMessage('');setView('marks');setHealed(undefined);
      try{
        const verified=await checkStroke(marks,mark,sourceLong,async (draft,edge)=>{
          if(checking.current!==renderer)throw Error('취소');
          if(!draft.length && image && Math.max(image.width,image.height)===edge)return image;
          return renderer.output(base,withDust(initialNativeSettings(),draft),'preview',edge,undefined,true);
        });
        if(checking.current!==renderer)return;
        if(verified!==mark){
          const replacement:Proposal={mark:verified??mark,bright:item?.bright??false,held:false,
            adjusted:!!verified,blocked:!verified};
          if(item || verified){
            change(marks,[replacement,...queue.filter(c=>c!==item)]);
            setSelected(replacement);setHeld(false);
          }
          if(verified){
            setView('detail');
            setMessage('검은 얼룩을 줄이기 위해 반경을 넓혔습니다. 결과를 확인한 뒤 승인하세요.');
          }else if(!item)setMessage('검은 얼룩이 생겨 추가하지 않았습니다. 반경이나 위치를 바꿔 주세요.');
          return;
        }
      }catch{
        if(checking.current===renderer)setMessage('원본 크기로 흠집을 확인할 수 없어 추가하지 않았습니다.');
        return;
      }finally{
        renderer.stop();
        if(checking.current===renderer){checking.current=null;setBusy('');}
      }
    }
    change([...marks,mark],queue.filter(c=>c!==item));
  }
  function cancelFind() {
    scan.current?.terminate();scan.current=null;setBusy('');
  }
  function find() {
    if(!image||busy||reviewing)return;
    editView();setBusy('find');setMessage('');
    const fail=()=>{cancelFind();setMessage('자동 찾기를 완료하지 못했습니다. 직접 표시할 수 있습니다.');};
    try {
      const worker=new Worker(new URL('./dustWorker.ts',import.meta.url),{type:'module'});
      scan.current=worker;
      worker.onerror=()=>{if(scan.current===worker)fail();};
      worker.onmessage=({data})=>{
        if(scan.current!==worker)return;
        cancelFind();
        if(data.error){setMessage(data.error);return;}
        const found=reviewCandidates(marks,data.dark,data.light,width,height,sourceLong);
        if(found.length){
          setHeld(false);
          change(marks,found);
          setMessage(found.length+'곳을 찾았습니다.');
        }else setMessage(scratch?'새로 찾은 흠집이 없습니다.':'새로 찾은 먼지가 없습니다.');
      };
      const rgba=image.buffer.slice(0);
      worker.postMessage({action:scratch?'scratch':'dust',rgba,width,height,film,polarity,sensitivity},[rgba]);
    } catch {fail();}
  }
  function apply() {
    if(!changed||busy)return;
    if(photo.id!==base.id || photo.edit.native!==base.edit.native){setMessage('사진 보정이 바뀌었습니다. 창을 다시 열어 주세요.');return;}
    try{
      const updated=withDust(photo.edit.native,marks);
      if(onChange(updated)===false){setMessage('편집을 저장할 수 없습니다. 적용할 지점을 줄여 주세요.');return;}
      close();
    }catch{setMessage('먼지 설정을 적용하지 못했습니다. 지점을 줄여 주세요.');}
  }

  return <dialog ref={dialog} className="dust-dialog" aria-labelledby="dust-heading"
    onKeyDown={e=>dialogKeyDown(e,move)} onCancel={e=>{e.preventDefault();requestClose();}}>
    <header><Eraser size={17}/><h2 id="dust-heading">먼지·흠집 제거</h2><span title={base.name}>{base.name}</span>
      <button type="button" aria-label="먼지·흠집 제거 닫기" onClick={requestClose}><X size={17}/></button></header>
    <div className="dust-work">
      <div className="dust-viewport" ref={viewport}>
        {detail && <DustComparison photo={base} marks={proposed} candidate={!!candidate&&!block}/>}
        {!detail && image && <div className="dust-image" style={{width:width*scale,height:height*scale}}>
          <canvas ref={canvas} width={width} height={height} aria-label="프레임을 제외한 원본 사진"
            className={editing && !reviewing && mode==='dot' && !busy && !full?'dust-marking':''}
            onClick={e=>{
              if(!editing||reviewing||mode!=='dot'||busy||full)return;
              const r=e.currentTarget.getBoundingClientRect();
              add(markAt(e.clientX-r.left,e.clientY-r.top,r.width,r.height,radius/1000));
            }}/>
          {editing && <DustOverlay width={width} height={height} scale={scale} radius={radius/1000}
            marks={marks} mode={mode} disabled={!!busy||reviewing} add={add} remove={index=>change(marks.filter((_,i)=>i!==index))}/>}
          {editing && reviewing && <CandidateOverlay list={list} selected={candidate} width={width} height={height}
            disabled={!!busy} scale={scale} choose={choose}/>}
        </div>}
      </div>
      <div className="dust-bar">
        {!detail && <><button type="button" aria-label="축소" disabled={zoom===1} onClick={()=>setZoom(zoom/2)}><Minus size={14}/></button>
        <button type="button" onClick={()=>setZoom(1)} title="화면에 맞추기">{zoom===1?'맞춤':zoom+'×'}</button>
        <button type="button" aria-label="확대" disabled={zoom>=8} onClick={()=>setZoom(zoom*2)}><Plus size={14}/></button></>}
        <button type="button" className="dust-pixel" aria-pressed={detail} disabled={!image||!!busy} onClick={()=>setView(detail?'marks':'detail')}>100% 비교</button>
        {detail && <small>드래그로 이동</small>}
        {inspecting && <label className="dust-level">강조 감도
          <input type="range" aria-label="강조 감도" min={0} max={100} value={level} onChange={e=>setLevel(+e.target.value)}/>
          <output>{level}</output></label>}
        <div className="dust-switch">{([['marks','위치'],['highlight','먼지 강조'],['original','원본'],['healed','복원 결과']] as const).map(([key,label])=>
          <button type="button" key={key} aria-pressed={view===key} disabled={!!busy||!image||(key==='healed'&&!proposed.length)} onClick={()=>setView(key)}>{label}</button>)}</div>
      </div>
    </div>
    <aside>
      {reviewing ? <CandidateReview list={list} selected={candidate} total={queue.length} held={held} sourceLong={sourceLong}
        disabled={!!busy} block={block} choose={choose} filter={value=>{setHeld(value);choose();}}
        finish={()=>change(marks)} approve={()=>decide(true)} reject={()=>decide(false)}/> : <>
      <h3>자동 찾기</h3>
      <fieldset disabled={!!busy || !image}>
        <div className="dust-switch"><button type="button" aria-pressed={!film} onClick={()=>chooseDetection(false,false)}>일반 사진</button>
          <button type="button" aria-pressed={film} onClick={()=>chooseDetection(true,scratch)}>필름 스캔</button></div>
        {film && <div className="dust-switch">
          <button type="button" aria-pressed={!scratch} onClick={()=>chooseDetection(true,false)}>점 먼지</button>
          <button type="button" aria-pressed={scratch} onClick={()=>chooseDetection(true,true)}>흠집·섬유</button>
        </div>}
        <div className="dust-switch">
          <button type="button" aria-pressed={polarity==='both'} onClick={()=>setPolarity('both')}>모두</button>
          <button type="button" aria-pressed={polarity==='dark'} onClick={()=>setPolarity('dark')}>어두운 쪽</button>
          <button type="button" aria-pressed={polarity==='light'} onClick={()=>setPolarity('light')}>밝은 쪽</button>
        </div>
        <label>감도<output>{sensitivity}</output><input aria-label={scratch?'흠집 감도':'먼지 감도'} type="range" min={0} max={100} value={sensitivity} onChange={e=>setSensitivity(+e.target.value)}/></label>
      </fieldset>
      <button type="button" className="dust-find" disabled={(!image||!!busy)&&busy!=='find'} onClick={busy==='find'?cancelFind:find}>
        <ScanSearch size={16}/>{busy==='find'?'찾기 중지':scratch?'흠집 찾기':'먼지 찾기'}</button>
      <h3>직접 선택</h3>
      <div className="dust-switch">{([['dot','점'],['straight','직선'],['freehand','자유선']] as const).map(([key,label])=>
        <button key={key} type="button" disabled={!!busy} aria-pressed={mode===key}
          onClick={()=>{setMode(key);setMessage('');editView();}}>{label}</button>)}</div>
      <label>반경<output>약 {Math.max(1,Math.round(radius*sourceLong/1000))} px</output>
        <input aria-label={mode==='dot'?'먼지 반경':'흠집 반경'} type="range" min={.5} max={mode==='dot'?25:maxScratchRadius*1000} step={.5} value={radius} disabled={!!busy} onChange={e=>{(mode==='dot'?setDotRadius:setLineRadius)(+e.target.value);editView();}}/></label>
      <p>{mode==='dot'?'사진을 눌러 추가하세요.':'흠집을 따라 드래그하세요.'} 표시를 누르면 제외됩니다.</p>
      </>}
      <div className="dust-total"><strong>확정 {marks.length}곳</strong><small> / {dustLimit}</small>
        <button type="button" disabled={!!busy || !history.canUndo} onClick={()=>move('undo')} aria-label="선택 되돌리기" title="되돌리기"><Undo2 size={15}/></button>
        <button type="button" disabled={!!busy||!marks.length} onClick={()=>change([],queue)}>모두 지우기</button></div>
      <p role="status">{busy==='guard'?'검은 얼룩 확인 중…':busy==='load'?'원본 불러오는 중…':busy==='heal'?'복원 결과 만드는 중…':busy==='find'?'찾는 중…':pending?'강조 화면 만드는 중…':message||(full?'최대 80곳까지 선택할 수 있습니다.':lineFull?'흠집은 최대 20개까지 선택할 수 있습니다.':'')}</p>
    </aside>
    <footer><span>{reviewing?'승인한 곳만 적용 · 나머지 후보 제외':'원본 기준 · 구도와 프레임 적용 전'}</span>
      <button type="button" onClick={requestClose}>취소</button>
      <button type="button" className="dust-apply" onClick={apply} disabled={!!busy||!changed}><Check size={15}/>적용</button>
    </footer>
    {confirmation}
  </dialog>;
}
