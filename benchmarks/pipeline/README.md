# SPEC-3 Windows 제품 파이프라인 벤치

저장소 루트에서 Windows PowerShell과 Node 22로 실행한다. 두 PPM은 `benchmarks/fixtures/generated/`에서 읽는다. 러너는 GDI+ 품질 92의 JPEG에 고정 합성 EXIF를 넣고, 픽셀 크기와 소스·JPEG SHA-256을 검사한다. 실행마다 `work/spec3-pipeline/<label>-<랜덤>/`에 프로필, 입력, 출력, JSON, 프로세스 샘플을 만든다.

## Windows Tauri/WebView2

기준 EXE는 기본값인 `work/desktop-target/release/photoframe-studio-desktop.exe` 또는 `--exe`로 지정한 `work/` 아래 제품 EXE다. 후보 EXE와 동결 dist의 대응 관계는 빌드 기록으로 확인한다. before/after는 같은 Windows 세션에서 순서대로 실행한다.

```powershell
node benchmarks/pipeline/run.mjs --label before-smoke --probe-24 --warmup 0 --runs 1 --idle-ms 600
node benchmarks/pipeline/run.mjs --label before --format frame-png
node benchmarks/pipeline/run.mjs --label after --exe work/spec3-after/photoframe-studio-desktop.exe --format frame-png
node benchmarks/pipeline/run.mjs --label after-24mp --exe work/spec3-after/photoframe-studio-desktop.exe --mp 24 --format frame-jpeg
```

`--probe-24`는 기준 앱의 24MP 가져오기 수락 여부와 오류 원문을 별도로 기록한다. 정규 비교는 두 앱이 받아들이는 12MP JPEG와 같은 출력 설정으로 실행한다. 24MP 실행이 입력에서 거부되면 `input-rejected` 상태와 메시지를 남긴다. 입력을 수락한 뒤 크기 제한 등으로 출력에서 실패하면 `failed` 상태, 시도 중이던 단계와 제품 오류를 남긴다.

`--look`을 생략하면 기존 Gold 200으로 실행한다. 내장 필름 카탈로그의 성능은 `--look kodak-aerochrome-iii-1443-v1`처럼 해당 룩 ID를 넣어 같은 입력과 저장 설정으로 측정한다.
두 LUT가 미리보기에 올라간 상황부터 저장까지 계측하려면 `--alternate-look lomochrome-purple-v1 --look kodak-aerochrome-iii-1443-v1`을 함께 준다. 모든 회차에 대조 룩과 실제 저장할 룩을 차례로 적용한 후, 실제 저장할 룩으로만 파일을 쓴다.

같은 사진에 후보 룩 두 개를 번갈아 미리 보는 시간도 별도로 측정할 수 있다. 환경, 입력과 EXE 해시, 후보별 시간은 `work/spec3-pipeline/look-preview-timing-*/result.json`에 기록한다.

```powershell
node benchmarks/pipeline/look-preview-timing.mjs 12 work/before/photoframe-studio-desktop.exe work/after/photoframe-studio-desktop.exe
node benchmarks/pipeline/look-preview-timing.mjs 24 work/before/photoframe-studio-desktop.exe work/after/photoframe-studio-desktop.exe
```

글꼴 목록은 견본을 읽기 쉬운 크기의 로컬 JPEG 하나와 벤치 전용 EXE로 측정한다. 빌드마다 빈 WebView2 프로필에서 첫 열기를 세 번 기록한다. 매 회차의 검색은 네 번 예열한 뒤 한글·영문 검색어 및 지우기를 20회 실행한다. 입력과 EXE의 SHA-256, 개별 측정값은 `work/spec3-pipeline/font-caption-latency-*/result.json`에 기록한다.

```powershell
node benchmarks/pipeline/font-picker.mjs work/caption-fixture.jpg work/before/photoframe-studio-desktop.exe work/after/photoframe-studio-desktop.exe
```

실행은 설치 프로그램이나 시작 메뉴 바로가기를 사용하지 않는다. 매번 새 `WEBVIEW2_USER_DATA_FOLDER`를 만들고, CDP 리스너가 루프백에만 있는지 확인한다. CDP에서 합성 파일을 사진 입력에 넣는다. 폴더 선택은 실행한 앱 PID의 네이티브 대화상자에서 UI Automation으로 수행한다. GUI 세션과 `127.0.0.1` TCP 연결이 필요하다.

## 벤치 전용 Windows EXE

`pipeline-benchmark`로 빌드한 제품 EXE는 `--benchmark-folder`를 사용한다. 자식 프로세스에 새 실행 폴더인 `PHOTOFRAME_BENCHMARK_ROOT`와 그 아래의 WebView2 프로필을 전달한다. 회차마다 `.bench-output`에 새 출력 폴더의 이름만 쓴다. 제품 내보내기 버튼, 큐와 네이티브 저장을 실제 호출하고, 폴더 선택에만 벤치 호스트가 받은 경로를 사용한다. JSON 범위는 `windows-tauri-webview2-benchmark-folder-product-save`다.

동일한 호스트 코드로 기존 제품과 신규 제품의 `dist`를 각각 묶는다. `-FrontendDist`에 별도로 동결한 두 빌드의 폴더를 지정한다. 첫 EXE와 `resources`를 별도 폴더로 복사한 뒤 두 번째 빌드를 실행한다. `-BuildRoot` 안의 `host-target/release/photoframe-studio-desktop.exe`가 빌드 결과다.

```powershell
pwsh -NoProfile -File tools/desktop/Build.ps1 -Mode pipeline -BuildRoot work/bench-host -FrontendDist work/baseline/dist
pwsh -NoProfile -File tools/desktop/Build.ps1 -Mode pipeline -BuildRoot work/bench-host -FrontendDist work/candidate/dist
```

```powershell
node benchmarks/pipeline/run.mjs --label before --exe '<before bench EXE>' --benchmark-folder --probe-24
node benchmarks/pipeline/run.mjs --label after --exe '<after bench EXE>' --benchmark-folder
node benchmarks/pipeline/run.mjs --label after-24mp-png --exe '<after bench EXE>' --benchmark-folder --mp 24 --format frame-png --size 4096 --worker-evidence
node benchmarks/pipeline/run.mjs --label after-24mp-jpeg --exe '<after bench EXE>' --benchmark-folder --mp 24 --format frame-jpeg --size 4096 --worker-evidence
```

JPEG의 독립 디코드 검사는 타이밍 실행이 끝난 뒤 수행한다. 실제 파일의 형식, 크기, 해시를 확인하고 GDI+ 디코드 결과와 메타데이터 태그 번호를 JSON으로 남긴다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File benchmarks/pipeline/verify-jpeg.ps1 -ResultPath '<벤치 실행 폴더>/result.json'
```

`run.mjs --release-to '<작은 .photoframe 작업>'`는 저장 타이밍 구간을 닫은 뒤 다른 작업을 연다. 마지막 저장 직후 유휴 샘플과 작업 전환 후 10초 유휴 구간의 마지막 샘플을 비교한다. `result.json`의 `release.recoveredPrivateBytes`는 두 private bytes 값을 뺀 값이다.

장시간 저장은 `--runs 60` 또는 `--runs 100`으로 같은 순서를 반복한다. `node benchmarks/pipeline/idle-memory.mjs '<벤치 실행 폴더>/result.json'`은 예열을 제외한 트리와 PID별 유휴 샘플을 10회 단위로 집계하고, 처음·마지막 5회의 프로세스별 중앙값을 보여 준다. WebView2의 프로세스 역할은 타이밍 구간을 닫은 뒤 조회한다.

`--renderer-trace`는 별도 진단 실행에서 사용한다. 루프의 지정된 유휴 시점에 페이지 힙과 DOM 카운터, 대상 Worker, Chromium MemoryInfra 덤프를 요청한다. 결과와 원시 이벤트는 실행 폴더의 `renderer-trace.json`에 남는다. [Chromium MemoryInfra](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/docs/memory-infra/README.md)

`node benchmarks/pipeline/look-preview-timing.mjs 12 '<A/B 지원 벤치 EXE>' --ab`는 A/B 방향키 전환, 공통 강도·확대율, 후보별 미리보기 픽셀과 적용·취소를 확인한다. 실행 폴더에 Windows 화면과 타이밍을 저장한다.

## 동결 dist 대체 실행

네이티브 폴더 선택 자동화를 할 수 없는 세션에서는 같은 모양의 제품 UI를 격리 Edge에서 실행한다. 로컬 HTTP로 동결 JS/WASM을 제공하며 Edge 다운로드로 디스크에 쓴다. 이 실행 범위는 `edge-headless-product-dist-browser-download`로 기록한다.

```powershell
node benchmarks/pipeline/run.mjs --label before-dist-smoke --dist work/lut-product-20261203-105900537/before/dist --probe-24 --warmup 0 --runs 1 --idle-ms 600
node benchmarks/pipeline/run.mjs --label before-dist --dist work/lut-product-20261203-105900537/before/dist
node benchmarks/pipeline/run.mjs --label after-dist --dist work/spec3-after/dist
```

## frame16 경계 관측

같은 호스트 유형과 출력 옵션으로 양쪽에 `--format frame-png16 --size 2048 --frame16-evidence`를 지정한다. 카메라는 원본 EXIF에서 읽고 원필름 이름은 별도 입력한다. 출력에 원본 촬영 정보 포함 옵션을 선택한다. 기존 Worker의 실제 U16 사진 PNG 응답에서 바이트 수, 크기, SHA-256을 기록한다. 새 경로에서는 Worker의 `rgb16` 요청과 0바이트 응답, 프레임 Worker가 반환한 Blob을 확인한다. 24MP 프레임의 8비트 전달 경계와 Blob은 `--worker-evidence`로 확인한다. 실제 저장 파일의 PNG 헤더, 청크, 바이트 수, SHA-256도 기록하며 `eXIf`를 해석해 넣어 둔 카메라, 촬영 시각, ISO, 조리개, 셔터 속도와 대조한다. 관측 모드는 Worker 메시지 리스너와 해시 계산이 타이밍에 영향을 줄 수 있으므로 성능 실행과 별도로 돌린다. 요청한 Worker 경계가 보이지 않으면 결과는 `worker-boundary-unobserved`다.

브라우저 없이 두 동결 빌드의 Worker를 확인할 수 있다.

```powershell
node --experimental-strip-types benchmarks/pipeline/headless-workers.mjs work/lut-product-20261203-105900537/before work/spec3-pipeline/after-dist-20261203
```

Node Worker에서 동결된 JS/WASM을 실행한다. 12MP 기준 PNG16을 동결된 디코더와 룩 함수로 처리해 중립과 Gold 200 100%의 RGB16 SHA-256을 각각 비교한다. 24MP는 실제 WASM의 RGBA 전달을 확인한다. 12MP는 실제 프레임 Worker까지 연결해 고정 배치와 빈 장식으로 PNG16을 저장한다. 이 검증 범위는 `node-worker-threads-frozen-dist-headless-smoke`다.

## JSON과 샘플

```powershell
node benchmarks/pipeline/compare.mjs '<before의 result.json>' '<after의 result.json>' | Set-Content -Encoding utf8 '<벤치 실행 폴더>/comparison.json'
```

- 한 실행에서 JPEG를 한 번 가져오며, 가져오기 시작부터 첫 미리보기까지의 시간과 프레임 설정 시간을 각각 보존한다. 예열 3회와 측정 20회는 같은 사진에서 Gold 200 100% 미리보기와 EXIF/필름 프레임 저장을 반복한다. 출력은 회차별 새 폴더에 쓴다.
- p50/p95는 측정 회차의 최근접 순위다. 미리보기는 룩 전환부터 캔버스와 상태가 준비될 때까지다. 렌더·인코딩 및 저장·IPC는 제품 큐 상태 경계로 잰다. 브라우저의 디스크 완료 시간은 다운로드 파일이 관측된 시점이다. 버튼 클릭부터 디스크 파일 확인까지의 시간에는 자동 폴더 선택이 포함된다. 큐 상태 경계를 관측하지 못하면 해당 값은 `null`이다.
- 메모리는 루트와 자손 프로세스의 같은 샘플 안에서 private bytes와 working set을 각각 합산한다. `processes.ndjson`에 시각, 소요 시간, PID별 원본 값을 기록한다. 보고하는 최고값은 샘플링한 최고값이다. 회차별 idle은 대기 끝의 마지막 샘플이며, 비교 가능한 측정 회차가 10회 이상이면 처음 5회와 마지막 5회의 private bytes 중앙값 차이를 낸다.
- Long Tasks API의 50ms 이상 메인 스레드 항목과 지원 여부를 기록한다. 지정한 작업 구간과 겹친 항목이므로 LUT 자체의 비용으로 귀속할 수 없다. 가져오기, 미리보기, 출력에서 제품 UI로 관측한 시간과 원본 샘플을 남긴다.
- `--diagnostics`를 추가하면 메인 스레드 Canvas의 픽셀 읽기·쓰기·그리기 호출과 Worker의 생성, 종료 요청, 디코드 여부, WASM 선형 메모리를 시각과 함께 기록한다. 예를 들어 `--warmup 0 --runs 3 --diagnostics`로 수명을 확인하고, 정규 성능 반복에서는 이 옵션을 끈다.
- 비교기는 범위, 실행 설정, 머신, 렌더러 버전·화면, 입력 SHA-256과 촬영 정보가 일치한 완료 실행에만 수치 차이를 계산한다. 프레임16 출력과 Worker 경계의 SHA-256을 각각 비교한다. PNG 해시가 다른 경우 픽셀 단위 차이는 별도로 확인해야 한다.

## SPEC-4 설치 앱 검사

`prepare-release-fixtures.py`는 로컬에 받은 사진의 기존 SHA-256을 확인하고 6000×4000 JPEG와 불투명 팔레트 PNG를 만든다. `installed-release.mjs`는 별도 위치에 설치한 EXE에서 외부 LUT의 강도, 단건·배치 출력, v11 LUT 재연결 및 v10 출력 해시를 확인한다. `--benchmark-folder`는 `pipeline-benchmark`로 만든 검증판에서만 사용한다. 폴더 선택 결과를 제공하고 설치 앱의 내보내기 버튼·렌더러·네이티브 저장을 그대로 호출한다. [입력 출처와 명령](../../docs/PORTFOLIO_RELEASE.md)
