> 0.1.22까지의 개발 및 검증 기록입니다. [현재 빌드](RELEASE_BASELINE.md) · [최근 검증](WINDOWS_DESKTOP.md)

# Windows 포트폴리오 릴리스

PhotoFrameStudio는 사진마다 46종의 번들 룩 중 하나 또는 외부 3D LUT 한 개를 적용하고, EXIF·필름 프레임을 JPEG 또는 PNG로 저장하는 Windows 앱이다. 여러 사진은 같은 출력 설정으로 순차 저장한다. [조리법과 출처](FILM_LUT_CATALOG.md#조리법)

## 0.1.22 Windows 릴리스

0.1.22에는 프레임 합성이 소비한 RGBA 버퍼의 즉시 분리와 렌더링·저장용 사진 사본의 편집 이력 복제 생략을 포함한다. 작업실의 실행 취소·다시 실행은 기존 편집 이력을 사용한다. Windows에서 기존 작업과 출력 해시를 검증한 뒤 기본 시작 메뉴 앱을 0.1.21에서 0.1.22로 교체했다. [코드와 버퍼 수명](CODE_WALKTHROUGH.md#11-반복-저장의-버퍼와-편집-이력)

| 상태 | 확인 범위 |
| --- | --- |
| 0.1.21 Memory QA 반복 측정 완료 | 24MP 합성 JPEG를 4096×3059 프레임 JPEG로 3회 예열 후 100회씩 저장했다. 두 변경을 적용한 빌드의 첫 시험과 역순 재시험에서 추가 피크는 376.0MiB / 378.0MiB, 저장 p95는 1,727.2ms / 1,715.3ms였다. 예열 포함 JPEG 103개씩의 SHA-256이 기준과 일치했다. |
| 0.1.21 Memory QA 설치 검증 완료 | 두 변경을 적용한 QA EXE를 시작 메뉴에서 열어 해시를 확인했다. 기존 v10·v11 복원과 단건·배치 출력 해시 8개, 번들 룩 46종의 PNG와 FP4 Plus를 포함한 세 복원 작업의 PNG 해시가 일치했다. 24MP 벤치 JPEG 100개를 GDI+로 독립 디코딩했다. |
| 일반 0.1.22 빌드 | 소스 체크포인트 `d833691db4024ad9183fe3bc3599d928f0f4fecd`에서 편집기 947개, Rust LUT 4개, Rust 브리지 76개, Windows 호스트 34개 테스트가 통과했다. 일반 Windows x64 NSIS를 빌드하고 패키지의 실행 파일과 native 리소스 3개를 대조했다. |
| 일반 0.1.22 호환성 | 패키지에서 꺼낸 실행 파일을 새 WebView2 프로필로 열었다. 실제 Windows 폴더 선택으로 JPEG·PNG를 단건과 배치로 저장했다. v10 복원과 v11 LUT 재연결을 포함한 기준 출력 8개가 일치했다. 별도 기존 v11 작업 파일을 열어 다른 LUT를 거부하고 일치하는 LUT를 연결했을 때 그 PNG 해시도 일치했다. |
| 기본 설치본 교체 | 0.1.21 설치와 WebView2 프로필을 백업했다. 같은 시작 메뉴 바로가기로 0.1.22를 실행하고 Windows 제거 등록 버전을 확인했다. 설치 파일 4개와 작업 데이터 파일 17개의 SHA-256도 기준과 일치했다. |

설치기 `PhotoFrame Studio_0.1.22_x64-setup.exe`의 SHA-256은 `78ef212c75eb66107d2165098176fe4d8ade95393eec936c303d814af52e0d51`이다. 패키지 내부 실행 파일의 SHA-256은 `9d774f1efcee5ce5510ff6abe9940527694427c7f02bde31f79d666a4c5bede2`다.

[0.1.22 설치·호환성 근거](../benchmarks/windows-0.1.22-release-results.json) · [0.1.21 QA 성능 데이터](../benchmarks/windows-renderer-recheck-results.json) · [Windows 빌드와 검증 순서](WINDOWS_DESKTOP.md)

## 처리 경계

```mermaid
flowchart LR
    UI[React · 사진·룩·프레임] -->|원본 참조·LUT 해시·강도| Worker[렌더 Worker]
    Worker --> WASM[Rust/WASM · 디코드·보정·3D LUT]
    WASM -->|축소 미리보기| UI
    WASM -->|RGBA 전송| Frame[프레임 Worker · 합성·인코딩]
    UI -->|프레임 기하·문구 장식| Frame
    Frame -->|인코딩된 결과| Host[Tauri · 로컬 파일 저장]
```

외부 `.cube`를 고르면 Worker가 UTF-8, SHA-256, 파일 크기와 Rust 파서 규칙을 검사한다. display-sRGB 픽셀에 R축 우선·삼선형으로 적용하며, 강도만 바뀌면 같은 Worker에서 파싱한 테이블을 재사용한다. `.photoframe` v11은 이름·강도·해시를 저장한다. 외부 LUT는 같은 파일을 다시 연결해 렌더하고, 번들 LUT는 앱이 이름과 해시에 맞는 자산을 불러온다. 이전 형식의 내장 룩은 기존 저장 형식을 사용한다. 사진 전용 PNG16은 Rust에서 최종 인코딩까지 처리한다. 프레임 PNG16은 합성 Worker가 RGB16을 받아 출력한다. [RGB16 전달과 복원 코드](CODE_WALKTHROUGH.md#6-16비트-왕복을-걷어낸-이유)

## 0.1.21 SPEC-4 설치와 지원 범위

0.1.21의 SPEC-4에서 Windows x64 검증판을 NSIS로 별도 위치에 설치했다. 검증판은 폴더 선택 결과만 자동화했으며, 앱의 내보내기 버튼·큐·네이티브 파일 저장을 사용했다. 두 실사진 파생 입력에 외부 33³ LUT를 적용해 단건과 2장 배치로 저장했다. 설치 앱을 다시 열어 v11의 다른 해시를 거부하고 같은 파일을 연결했을 때 PNG 해시가 복원되는 것을 확인했다. 기존 v10 `.photoframe`을 열어 저장한 PNG는 기준 SHA-256과 일치했다. [SPEC-4 설치·복원 실행 로그](../benchmarks/windows-portfolio-release-results.json)

| 확인 항목 | 검증 범위 |
| --- | --- |
| 24MP JPEG 입력 | 6000×4000 baseline RGB8 JPEG를 설치 앱에서 열고 외부 LUT·프레임을 적용해 저장 |
| 24MP PNG 입력 | 6000×4000 불투명 팔레트 PNG를 설치 앱에서 열고 같은 저장 흐름을 확인 |
| 외부 3D `.cube` | display-sRGB, 2–65³, 강도 0–100%, 최대 32MiB. 설치 앱에서 33³의 0·37·100%를 검증 |

## 45종 Windows 검증

| 검증 | 실제 실행 범위와 결과 |
| --- | --- |
| 카탈로그 | 합성 사진과 공개 풍경·공연·실내 사진에 45종을 각각 적용해 저장했다. 장면마다 서로 다른 PNG 45개가 생성됐고, 직전 44종의 출력 해시 176개와 번들 `.cube` 해시 44개가 일치했다. |
| 내장 룩 작업 복원 | Sun-kissed를 적용한 `.photoframe`을 새 WebView2 프로필에서 다시 열어 PNG SHA-256을 재현했다. 같은 `.cube`를 수동으로 불러온 결과도 일치했다. |
| 설치 앱 호환성 | NSIS 격리 설치 앱에서 v10 내장 룩 작업 복원, v11 동일 해시 LUT 재연결, 단건 및 배치 저장 결과 8개의 SHA-256이 기존 기록과 일치했다. |
| 24MP 고정 벤치 | 합성 JPEG 6000×4000과 Gold 200으로 4096×3059 프레임을 형식마다 20회 저장했다. 빈 앱 대비 추가 피크는 JPEG 422.9MiB, PNG 429.5MiB였다. JPEG 20개는 GDI+로 디코딩했다. [설정과 반복 실행값](BENCHMARK.md#lomochrome-color-92-sun-kissed-추가-검증) |
| 12MP 응답성 벤치 | 4000×3000 JPEG를 4000×3320 PNG 프레임으로 저장했다. 최초 가져오기와 20회 미리보기·저장의 50ms 이상 메인 스레드 Long Task는 0건이었다. [12MP 관측 범위](BENCHMARK.md#lomochrome-color-92-sun-kissed-추가-검증) |
| Sun-kissed 색 | 별도 고정 WASM 렌더에서 공개 스캔 39개 패치의 평균 ΔE00는 기본 15.62, 제품 100% 12.95였다. 조정에 쓰지 않은 우산 인물의 평균은 15.10에서 15.49로 높아졌다. [색차와 스캔 조건](FILM_COLOR_REFERENCE.md#sun-kissed의-명부와-중성-계조-수정) |

벤치 프레임 치수에는 프레임 여백이 포함된다. 24MP 성능 수치는 위 합성 JPEG의 긴 변 4096px 출력에 한정된다. 46종 통합 EXE도 같은 벤치를 통과했고 기존 v10·v11, 단건 및 배치 저장 해시 8개를 재현했다. [46종 통합 EXE 기록](BENCHMARK.md#46종-통합-windows-검증)

앞선 0.1.21 A/B QA에서는 같은 사진의 두 룩을 같은 강도와 확대율에서 방향키로 비교하고, 알림에 가리지 않는 비교 버튼과 적용 룩의 제목·강도 표시, 취소·적용 후 검색창 초점을 확인했다. 24MP JPEG 두 실행의 추가 피크는 452.4MiB와 469.9MiB였고 PNG는 472.2MiB였다. 모두 512MiB 이내였으며 12MP Long Task는 0건이었다. [A/B 조작과 메모리 실측](BENCHMARK.md#ab-조작과-24mp-jpeg-디코드-재사용)

## 재현

Windows x64에 WebView2와 저장소 빌드 도구를 준비한다. `npm ci`, `npm run desktop:test`, `npm run desktop:build` 순서로 실행한다. 일반 앱의 화면과 파일 동작은 NSIS 설치 후 시작 메뉴 바로가기에서 확인한다. 고정 벤치와 자동 복원은 별도 설치 위치와 격리된 WebView2 프로필을 사용한다. [Windows 빌드 환경](WINDOWS_DESKTOP.md) · [동결 빌드와 45종 고정 벤치](BENCHMARK.md#45종-고정-벤치-재현)

검증용 24MP 사진과 LUT는 다음 명령으로 준비한다. `installed-release.mjs`의 마지막 인자는 먼저 보관해 둔 v10 `.photoframe` 파일이다. 회차별 결과와 원본 SHA-256은 `work/spec3-pipeline/` 아래에 기록한다.

```powershell
node --experimental-strip-types benchmarks/fixtures/generate.mjs
python benchmarks/pipeline/prepare-release-fixtures.py '<확인한 ISS058-E-1605 JPEG>' work/spec4-fixtures
node benchmarks/pipeline/installed-release.mjs '<격리 설치 EXE>' work/spec4-fixtures/photo24.jpg work/spec4-fixtures/photo24-indexed.png benchmarks/fixtures/generated/look-33.cube '<기준 v10.photoframe>'
```

같은 자동화 범위로 재현하려면 `pipeline-benchmark` 빌드를 별도 NSIS 이름으로 설치하고 마지막 인자 뒤에 `--benchmark-folder`를 붙인다. [벤치 전용 빌드](../benchmarks/pipeline/README.md#벤치-전용-windows-exe)

일반 0.1.22의 예상 설치기 이름은 `PhotoFrame Studio_0.1.22_x64-setup.exe`다. 설치기와 설치 EXE의 SHA-256은 실제 빌드와 설치 검증 후 기록한다. 0.1.21 SPEC-4 설치기와 Memory QA EXE의 기존 해시는 각 실행 기록에서 확인할 수 있다. [SPEC-4 설치기 로그](../benchmarks/windows-portfolio-release-results.json) · [Memory QA EXE 해시](../benchmarks/windows-renderer-recheck-results.json)

단위 검사와 문서 링크는 GitHub Actions에서 확인한다. 절대 시간·메모리 기준은 같은 Windows/WebView2 머신에서 별도로 측정한다. [포트폴리오 CI](../.github/workflows/portfolio-ci.yml)

## 사진과 파일 고지

설치 확인 사진은 **Image courtesy of the Earth Science and Remote Sensing Unit, NASA Johnson Space Center**, `ISS058-E-1605` 다. 공개 JPEG를 6000×4000으로 리샘플했고 PNG 입력은 256색 팔레트로 변환했다. 프레임의 `NASA/JSC`와 `Portfolio Sample`은 검증용으로 입력한 문구다. 출처·변환 기록 · [NASA 이미지 이용 지침](https://www.nasa.gov/nasa-brand-center/images-and-media/)

시험 `.cube`와 성능 입력은 저장소 생성기로 만든 합성 파일이다. 앱·예제·서드파티 파일의 이용 조건은 고지 문서에 기록한다. [합성 fixture 생성기](../benchmarks/fixtures/README.md) · [제3자 고지](../THIRD_PARTY_NOTICES.md)
