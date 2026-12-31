import { ChevronLeft, ChevronRight, Check, X } from 'lucide-react';
import type { Candidate } from './dustReview';

export type Proposal=Candidate & { adjusted?:boolean; blocked?:boolean };

type Props={
  list:Proposal[]; selected?:Proposal; disabled:boolean;
  choose:(item:Proposal)=>void;
};

export function CandidateOverlay({list,selected,disabled,choose,width,height,scale}:Props & {width:number;height:number;scale:number}) {
  return <svg className="dust-candidates" viewBox={'0 0 '+width+' '+height} preserveAspectRatio="none">
    {list.map((item,i)=>{
      const {mark:m}=item;
      const r=m.radius*Math.max(width,height);
      const line=m.path && [[m.x,m.y],...m.path].map(([x,y])=>x*width+','+y*height).join(' ');
      return <g key={i} className="dust-candidate" data-active={selected===item} data-held={item.held}
        role="button" tabIndex={disabled?-1:0} aria-label={(i+1)+'번 후보 보기'}
        onKeyDown={e=>{if(!disabled && (e.key==='Enter'||e.key===' ')){e.preventDefault();choose(item);}}}
        onClick={()=>{if(!disabled)choose(item);}}>
        {line ? <>
          <polyline points={line} strokeWidth={Math.max(12/scale,2*r)} className="dust-hit"/>
          <polyline points={line} vectorEffect="non-scaling-stroke" className="dust-outline"/>
        </> : <circle className="dust-outline" cx={m.x*width} cy={m.y*height} r={Math.max(r,(selected===item?10:6)/scale)}
          vectorEffect="non-scaling-stroke"/>}
      </g>;
    })}
  </svg>;
}

export function CandidateReview({list,selected,disabled,choose,total,held,sourceLong,block,filter,finish,approve,reject}:Props & {
  total:number;held:boolean;sourceLong:number;block:string;
  filter:(held:boolean)=>void;finish:()=>void;approve:()=>void;reject:()=>void;
}) {
  const index=selected?list.indexOf(selected):-1;
  const count=held?list.length:total-list.length;
  return <div className="dust-review">
    <div className="dust-review-head"><h3>후보 검토</h3><button type="button" disabled={disabled} onClick={finish}
      title="승인한 곳만 남기고 검토를 마칩니다">검토 종료</button></div>
    <div className="dust-switch">
      <button type="button" aria-pressed={!held} disabled={disabled||total===count} onClick={()=>filter(false)}>일반 {total-count}</button>
      <button type="button" aria-pressed={held} disabled={disabled||!count} onClick={()=>filter(true)}>보류 {count}</button>
    </div>
    {selected ? <>
      <div className="dust-pager">
        <button type="button" disabled={disabled||list.length<2} onClick={()=>choose(list[(index+list.length-1)%list.length])} aria-label="이전 후보"><ChevronLeft size={16}/></button>
        <strong aria-live="polite">{index+1} / {list.length}</strong>
        <button type="button" disabled={disabled||list.length<2} onClick={()=>choose(list[(index+1)%list.length])} aria-label="다음 후보"><ChevronRight size={16}/></button>
      </div>
      <div className="dust-kind">{selected.adjusted?'반경 조정안':(selected.bright?'밝은 ':'어두운 ')+(selected.mark.path?'선':'점')}
        <output>반경 {Math.round(selected.mark.radius*sourceLong)} px</output></div>
      {held && <p className="dust-warning">큰 점입니다. 피사체가 지워지지 않는지 확인하세요.</p>}
      {block && <p className="dust-warning">{block}</p>}
      <div className="dust-decisions">
        <button type="button" disabled={disabled} onClick={reject}><X size={15}/>제외</button>
        <button type="button" className="dust-approve" disabled={disabled||!!block} onClick={approve}><Check size={15}/>{selected.adjusted?'조정안 승인':'승인'}</button>
      </div>
    </> : <p role="status">{held
      ? `보류 후보가 없습니다. 일반 목록에서 남은 후보 ${total-count}곳을 확인하세요.`
      : `일반 후보가 없습니다. 보류 목록에서 큰 점 ${count}곳을 확인하세요.`}</p>}
    <p>승인한 곳만 적용됩니다.</p>
  </div>;
}
