const root = document.getElementById('photo-lab-anatomy');
const k = { fitProjection, boxCorners, slabOf, solidSvg, depthOf, dotsSvg, iso, sideMatrix, pathOf, segment, planOutline, translateAlong, axisVector };
const validStages = ['overview','input','decode','dcp','grade','frame','save'];
const initial = { platform: 'pc', input: 'raw', stage: 'overview' };
const readState = saved => ({
  platform: saved?.platform === 'android' ? 'android' : 'pc',
  input: saved?.input === 'jpeg' ? 'jpeg' : 'raw',
  stage: validStages.includes(saved?.stage) ? saved.stage : 'overview',
});
let model = readState(window.openai?.widgetState?.modelContent || initial);
let scene;
let animation = 0;
let shownX;
const descriptions = {
  overview: ['Flutter 화면 + C++ 엔진','PC와 Android가 같은 엔진·프레임 정의를 공유합니다. 플랫폼별로 파일 선택·저장과 화면 배치를 조정합니다.','lib/ ↔ packages/photo_engine/'],
  input: ['사진 추가 · 원본 보존','묶음으로 불러오고 EXIF를 읽습니다. 확실하지 않은 정보는 숨길 수 있으며, 원본은 보존합니다.','lib/platform/ · lib/editor/'],
  decode: ['LibRaw · RAW 읽기','카메라 RAW와 현상에 필요한 메타데이터를 읽습니다. JPEG·PNG는 별도의 일반 이미지 디코딩 경로를 사용합니다.','packages/photo_engine/native/src/decode/'],
  dcp: ['DCP · 카메라 색의 기준','카메라에 맞는 행렬·색상 테이블·톤 커브를 해석합니다. LibRaw·LittleCMS2와 별도로 구현·검증할 모듈입니다.','packages/photo_engine/native/src/profiles/'],
  grade: ['C++ 보정 · LittleCMS2','XMP의 지원 설정을 내부 보정값으로 바꾸고, 보정 순서와 ICC 색공간 변환을 공통 코어에서 처리합니다.','native/src/presets/ · pipeline/ · color/'],
  frame: ['Flutter · 프레임과 촬영 정보','보정된 사진에 공통 프레임 정의·글꼴로 여백·문자·로고를 합성합니다. 미리보기와 저장의 일치가 검증 대상입니다.','lib/frames/ · assets/frames/ · assets/fonts/'],
  save: ['JPEG·PNG 저장 · C++ 인코딩','Flutter 합성 결과를 JPEG·PNG로 인코딩하고 sRGB ICC를 기록합니다. 기본 긴 변 2048px, 추가 선택 4096px입니다.','native/src/encode/ · lib/platform/'],
};
function persist() {
  if (window.openai?.setWidgetState) window.openai.setWidgetState({modelContent:{...model},privateContent:null}).catch(()=>{});
}
function render(animate = false) {
  if (model.input === 'jpeg' && ['decode','dcp'].includes(model.stage)) model.stage = 'grade';
  cancelAnimationFrame(animation);
  root.dataset.platform = model.platform;
  root.dataset.input = model.input;
  root.dataset.stage = model.stage;
  const width = Math.max(260, Math.round(root.querySelector('[data-art]').getBoundingClientRect().width));
  scene = drawPhotoLab(k,width,model);
  root.querySelector('[data-art]').innerHTML = scene.svg;
  root.dataset.partCount = String(scene.partCount);
  const activeZones = model.stage === 'overview' ? [] : model.stage === 'input' ? ['input',model.platform] : [model.stage];
  root.querySelectorAll('.part').forEach(el => el.classList.toggle('is-active',activeZones.includes(el.dataset.zone)));
  root.querySelectorAll('[data-platform-choice]').forEach(el => el.setAttribute('aria-pressed',String(el.dataset.platformChoice === model.platform)));
  root.querySelectorAll('[data-input-choice]').forEach(el => el.setAttribute('aria-pressed',String(el.dataset.inputChoice === model.input)));
  root.querySelectorAll('[data-stage-choice]').forEach(el => {
    el.setAttribute('aria-pressed',String(el.dataset.stageChoice === model.stage));
    el.disabled = model.input === 'jpeg' && ['decode','dcp'].includes(el.dataset.stageChoice);
  });
  const [title,detail,path] = descriptions[model.stage];
  root.querySelector('[data-detail-title]').textContent = title;
  root.querySelector('[data-detail]').textContent = detail;
  root.querySelector('[data-location]').textContent = path;
  root.querySelector('[data-platform-note]').textContent = model.platform === 'pc' ? 'PC: 마우스·키보드와 폴더 저장' : 'Android: 터치 화면과 사진·문서 선택';
  root.querySelector('[data-route-note]').textContent = model.input === 'raw' ? 'RAW: LibRaw → DCP → 보정 → 프레임 → 저장' : 'JPEG/PNG: ICC 입력 → 보정 → 프레임 → 저장';
  const token = root.querySelector('[data-photo-carrier]');
  const from = shownX ?? scene.currentX;
  const to = scene.currentX;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!animate || reduced || from === to) {shownX=to;return;}
  const started = performance.now();
  const run = now => {
    const t = Math.min(1,(now-started)/650);
    const eased = t*t*(3-2*t);
    shownX=from+(to-from)*eased;
    token.setAttribute('transform',k.translateAlong(scene.projection,[shownX,0,0]));
    if(t<1) animation=requestAnimationFrame(run);
  };
  token.setAttribute('transform',k.translateAlong(scene.projection,[from,0,0]));
  animation=requestAnimationFrame(run);
}
root.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button || !root.contains(button) || button.disabled) return;
  if(button.dataset.platformChoice) model.platform=button.dataset.platformChoice;
  if(button.dataset.inputChoice) model.input=button.dataset.inputChoice;
  if(button.dataset.stageChoice) model.stage=button.dataset.stageChoice;
  render(true); persist();
});
window.addEventListener('openai:set_globals', event=>{
  const state=event.detail?.globals?.widgetState?.modelContent;
  if(state) {
    const next=readState(state);
    // The host echoes optimistic saves. Redrawing an identical state would
    // cancel the carrier motion started by that same user action.
    if(next.platform===model.platform && next.input===model.input && next.stage===model.stage) return;
    model=next;render(false);
  }
});
let lastWidth=0;
new ResizeObserver(entries=>{
  const width=Math.round(entries[0].contentRect.width);
  if(width !== lastWidth) {lastWidth=width;render(false);}
}).observe(root.querySelector('[data-art]'));
render(false);
