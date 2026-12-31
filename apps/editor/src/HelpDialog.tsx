import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { workspaceLimits } from './workspaceDocument';
import { workspacePngLutTotalLimit } from './workspacePng';

export default function HelpDialog({ close, desktop }: { close: () => void; desktop: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className="workspace-menu help-dialog" aria-labelledby="help-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id="help-title">작업실 도움말</h2><button className="icon-button" aria-label="도움말 닫기" onClick={close}><X size={20} /></button></header>
    {desktop && <section className="shortcut-guide" aria-label="작업실 단축키">
      <h3>보기와 단축키</h3>
      <dl>
        <dt>포인터 위치 확대·축소</dt><dd><kbd>Ctrl + 휠</kbd></dd>
        <dt>하단 사진 목록 좌우 이동</dt><dd>목록 위에서 <kbd>휠</kbd></dd>
        <dt>화면 중심 확대·축소</dt><dd><kbd>Ctrl + ＋</kbd> <kbd>Ctrl + −</kbd></dd>
        <dt>화면 맞춤</dt><dd><kbd>Ctrl + 0</kbd></dd>
        <dt>사진만 원배율로 보기</dt><dd><kbd>Ctrl + 1</kbd></dd>
        <dt>보정 전·후 전환</dt><dd><kbd>₩</kbd> 또는 <kbd>\</kbd></dd>
        <dt>편집 도구 숨기기·보이기</dt><dd><kbd>F</kbd></dd>
        <dt>실행 취소·다시 실행</dt><dd><kbd>Ctrl + Z</kbd> <kbd>Ctrl + Shift + Z</kbd></dd>
        <dt>작업 PNG 저장·작업 열기</dt><dd><kbd>Ctrl + S</kbd> <kbd>Ctrl + O</kbd></dd>
        <dt>내보내기 설정 열기</dt><dd><kbd>Ctrl + Shift + E</kbd></dd>
      </dl>
      <p>확대한 사진은 드래그로 이동합니다. 1:1에서는 배율이 고정되고 방향키로도 이동할 수 있습니다. Ctrl + 0으로 프레임이 보이는 화면으로 돌아오세요.</p>
    </section>}
    <h3>사진 열기 → 프레임 → 내보내기</h3>
    <p>사진을 열고 바로 프레임을 고를 수 있습니다. 프레임 탭에서 <strong>사진</strong>을 누르면 현재 사진에 각 스타일을 적용한 예시가 보입니다.</p>
    <details className="context-help"><summary>구도·보정과 변경 사항 적용</summary>
      <p>구도의 <strong>사진에서 편집</strong>에서 자르기와 수평을 맞춥니다. 두 점으로 수평을 맞추는 중에는 Esc를 한 번 누르면 두 점 선택만 취소됩니다.</p>
      <p>보정의 <strong>먼지·흠집 제거</strong>에서 일반 후보와 보류한 큰 점을 각각 확인하세요. 100% 비교로 살펴본 뒤 승인하세요. 직접 표시한 곳과 승인한 곳만 적용됩니다.</p>
      <p>두 편집 창에서 Ctrl + Z는 창 안의 변경만 되돌립니다. 적용할 변경이 남은 채 Esc나 닫기, 취소를 누르면 계속 편집하거나 변경을 버리거나 적용할 수 있습니다.</p>
      <p><strong>색·밝기 등 보정값 초기화</strong>는 흑백과 빛·색상·노이즈 감소·디테일 슬라이더를 초기화합니다. 구도와 먼지·흠집 제거, 룩은 유지됩니다.</p>
    </details>
    <p>룩과 강도는 사진마다 선택합니다. 강도 0%는 룩 선택을 기억하고, 없음은 선택을 지웁니다. 예전 작업의 보정값은 사진과 함께 복원되어 미리보기와 출력에 적용됩니다.</p>
    <p>룩 검색 옆의 <strong>LUT 가져오기</strong>에서 32MiB 이하의 3D .cube 파일을 엽니다. 작업 PNG는 외부 LUT를 합계 {workspacePngLutTotalLimit / 1024 ** 2}MiB까지 함께 보관하며, 같은 LUT를 여러 사진에 사용해도 한 번만 계산합니다. 기존 .photoframe 작업에서 연결이 끊긴 LUT는 같은 파일로 다시 연결하세요.</p>
    <p>사진은 이 기기에서 처리하며 원본을 보존합니다. 작업 PNG는 한 장처럼 보여도 원본 전체를 포함합니다. 공유용 완성 이미지는 <strong>내보내기</strong>, 이어서 편집할 원본과 편집값은 <strong>작업 → 작업 PNG 저장</strong>을 사용하세요.</p>
    {desktop && <p>사진 모아보기에서 룩과 프레임을 확인하고 선택한 완성본을 모아 볼 수 있습니다. 내보내기의 ‘내 출력 설정’에 자주 쓰는 형식과 크기를 저장하세요. 출력이 일부만 끝났다면 사진을 편집하거나 작업을 바꾸거나 앱을 종료하기 전에 내보내기 창을 다시 열어 미완료 목록을 확인하세요.</p>}
    <p>작업에서 뺀 사진은 최근 20장까지 마지막에 뺀 순서로 복구합니다. 제거 직후에는 Ctrl+Z를 누르거나 복구 버튼을 사용하세요. 작업을 바꾸거나 다시 열면 복구 기록은 사라집니다.</p>
    <p>자동 저장은 {desktop ? '이 앱' : '이 브라우저'}에 남습니다. 데이터를 지우기 전에는 작업 파일을 따로 보관하세요. 실행 취소 기록은 작업을 다시 열면 새로 시작합니다.</p>
    <details className="context-help"><summary>열 수 있는 사진</summary>
      <p>Windows에서 JPG와 불투명 PNG는 최대 6,400만 화소·128MiB까지 열 수 있습니다. 1,200만 화소를 넘으면 긴 변은 12,288px 이하여야 합니다. 제한된 16비트 RGB TIFF는 최대 1,200만 화소·20MiB까지 지원합니다. 다음 묶음은 새 작업으로 열고 같은 묶음은 현재 작업에 추가하세요. 작업 메뉴에서 마지막 선택 사진과 이미지 용량을 보고 이름을 붙일 수 있습니다. 이름은 이 PC에만 저장됩니다. 한 작업에 최대 {workspaceLimits.photos}장까지 열 수 있습니다. 작업에 보관하는 원본과 편집용 사본은 합계 {workspaceLimits.totalBytes / 1024 ** 3}GiB까지입니다. 한도를 넘기면 현재 작업을 저장하고 남은 사진을 새 작업에 이어 열 수 있습니다.</p>
      <p>사진을 작업에서 빼려면 하단 사진 목록에서 해당 사진의 × 버튼을 누르세요.</p>
      <p>TIFF는 단일 이미지·무손실 압축만 지원합니다. 여러 페이지·타일·투명도·별도 EXIF/GPS 디렉터리와 RAW는 지원하지 않습니다. 색상 프로파일이 없는 RGB 사진은 sRGB로 해석합니다.</p>
    </details>
    {!desktop && <details className="context-help"><summary>보기와 단축키</summary>
      <p>1:1은 편집 사진의 원배율입니다. 드래그·방향키로 이동하고 Escape로 화면 맞춤에 돌아옵니다. 프레임은 화면 맞춤에서 볼 수 있습니다.</p>
      <p>Ctrl+Z 실행 취소 · Ctrl+Shift+Z 다시 실행 · Ctrl+S 작업 PNG 저장 · Ctrl+O 작업 파일 열기</p>
    </details>}
    <details className="context-help"><summary>개발 상태</summary>
      <p>개발 중인 검증판입니다. 내장 필름 룩은 데이터시트에서 착안한 창작 효과입니다. RAW·범용 TIFF·모니터 색관리는 검증 범위가 제한됩니다.</p>
    </details>
  </dialog>;
}
