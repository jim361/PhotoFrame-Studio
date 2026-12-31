import assert from 'node:assert/strict';
import test from 'node:test';
import { dialogKeyDown, moveDraft, recordDraft } from '../src/useDialogHistory.ts';
import { workspaceCommand } from '../src/editorShortcuts.ts';

test('창 안의 Ctrl+Z와 다시 실행은 전체 작업으로 넘어가지 않는다',()=>{
  for(const [key,shiftKey,direction] of [['z',false,'undo'],['y',false,'redo'],['Z',true,'redo']] as const){
    let stopped=false,prevented=false;
    const e={key,ctrlKey:true,shiftKey,target:{closest:()=>({})},nativeEvent:{},
      stopPropagation(){stopped=true;},preventDefault(){prevented=true;}} as unknown as Parameters<typeof dialogKeyDown>[0];
    assert.equal(workspaceCommand(e,false),undefined);
    const moves:string[]=[];
    dialogKeyDown(e,d=>moves.push(d));
    assert.deepEqual(moves,[direction]);
    assert(stopped && prevented);
  }
});
test('닫기 확인 중에는 실행 취소와 반복 Esc가 부모 창으로 전달되지 않는다',()=>{
  for (const key of ['z','y','Escape']) {
    let stopped=false,prevented=false;
    const e={key,ctrlKey:key!=='Escape',repeat:key==='Escape',nativeEvent:{},
      stopPropagation(){stopped=true;},preventDefault(){prevented=true;}} as unknown as Parameters<typeof dialogKeyDown>[0];
    dialogKeyDown(e);
    assert(stopped && prevented);
  }
});
test('열린 대화상자는 작업 열기와 저장을 차단한다',()=>{
  for(const key of ['s','o']){
    const e={key,ctrlKey:true,nativeEvent:{},target:{}} as Parameters<typeof workspaceCommand>[0];
    assert.equal(workspaceCommand(e,true),'block');
    assert.equal(workspaceCommand(e,false),key);
  }
});
test('각도 조절 한 번을 한 단계로 묶고 실행 취소 후 다시 편집하면 이후 기록만 지운다',()=>{
  const group=Symbol();
  const start={past:[] as number[],current:0,future:[] as number[]};
  const adjusted=recordDraft(recordDraft(start,1,group),2,group);
  const back=moveDraft(adjusted,'undo');
  assert.equal(back.current,0);
  assert.equal(moveDraft(back,'undo'),back);
  assert.equal(moveDraft(back,'redo').current,2);
  assert.equal(moveDraft(recordDraft(back,3),'redo').current,3);
  let s=adjusted;
  for(let i=3;i<=100;i++) s=recordDraft(s,i);
  assert.equal(s.past.length,40);
  assert.equal(s.past[0],60);
});
