# Rust 3D LUT 코어 코드 해설

사용자가 선택한 룩은 RGB 색을 다른 RGB 색으로 바꾸는 규칙이다. 3D LUT는 가능한 모든 색을 저장하는 대신 공간에 드문드문 놓인 격자점에 결과 색을 적어 둔다. 사진의 임의 픽셀은 주변 격자점 사이를 보간해 새 색을 얻는다. 이번 코어는 디스플레이 sRGB 코드값을 받아 같은 색 공간의 코드값으로 돌려준다. [Rust 코어](../packages/lut-core/src/lib.rs)

0.1.22 후보의 반복 저장 변경은 RGBA 수신 버퍼와 렌더링용 사진 사본의 수명을 다룹니다. 0.1.21 Memory QA에서 24MP JPEG 100회 및 역순 재시험으로 확인했습니다. [버퍼와 편집 이력](#11-반복-저장의-버퍼와-편집-이력) · [일반 0.1.22 검증 상태](PORTFOLIO_RELEASE.md#0122-릴리스-후보)

## 1. 파서가 색상 격자를 만드는 과정

1. `Lut3d::parse_cube`는 UTF-8 텍스트의 행 번호를 따라 `TITLE`, `LUT_3D_SIZE`, `DOMAIN_MIN/MAX`와 RGB 행을 읽는다. 헤더 중복·잘못된 행·비유한 값·지원하지 않는 1D/복합 LUT는 줄 정보가 있는 오류로 반환한다.
2. 격자 크기와 행 수를 확인한다. 모든 색 축에서 최솟값은 최댓값보다 작아야 한다. 예를 들어 특정 축의 도메인이 좁으면 그 범위 밖에 있는 입력 좌표를 가장 가까운 경계로 고정한다.
3. 표의 각 행은 `[f32; 3]` 하나로 저장한다. R이 먼저 증가하므로 `r + n * (g + n * b)`로 바로 찾는다. TypeScript도 같은 순서지만 `Float32Array`에서 RGB별 인덱스를 직접 계산한다. 두 구현 모두 노드당 RGB 값이 연속 메모리에 놓인다.

## 2. 한 픽셀에 룩을 적용하는 과정

1. `Axis::locate`가 각 채널 코드값을 격자 좌표로 바꾼다. 격자 셀의 아래쪽 인덱스와 셀 안의 분수 위치를 분리한다. 최고 코드값은 마지막 셀의 끝을 선택한다.
2. `Lut3d::sample`이 R·G·B 방향으로 인접한 여덟 꼭짓점을 읽는다. R 방향으로 두 점씩 혼합하고, 그 결과를 G 방향으로 혼합한 다음 B 방향으로 섞는다. 세 방향에서 선형으로 혼합하므로 삼선형 보간이라고 부른다.
3. `quantize`가 룩 결과를 강도로 원래 코드값과 섞고, 유효 코드 범위로 제한한 뒤 반올림한다. `apply_u8`과 `apply_u16`은 호출자가 전달한 배열의 RGB만 덮어쓴다. RGBA에서 네 번째 값은 그대로 보존하고, 0%이면 형식을 확인한 뒤 루프를 건너뛴다.

## 3. 왜 비용이 달라지는가

- 기존 TS는 LUT을 캐시하고 RGB 버퍼를 제자리 수정한다. 픽셀마다 좌표와 꼭짓점 위치를 다시 계산하고, 일정량을 처리할 때마다 이벤트 루프에 실행권을 돌려준다. Rust의 U8 경로는 가능한 채널 코드의 좌표를 적용 호출 초기에 계산하고 재사용한다. U16은 입력 코드가 훨씬 많아 픽셀을 읽을 때 좌표를 구한다. [제품 TS 커널](../apps/editor/src/filmLook.ts)
- 둘 다 표를 f32로 저장하고 보간은 두 배 정밀도로 계산한다. Rust 기본 도메인 경로는 TS와 같은 좌표 곱셈 순서와 R→G→B 혼합 순서를 유지했다. 이 순서가 달라지면 반올림 경계에서 같은 표로도 다른 코드값이 나올 수 있다.
- 벤치마크의 Rust는 한 스레드에서 연속 버퍼를 처리한다. 결과에는 컴파일된 루프·좌표 계산 재사용·TS의 이벤트 루프 양보 차이가 함께 반영된다. 전체 시간 차이를 단일 요인의 효과로 해석하려면 요인을 따로 바꾸는 대조 실험이 필요하다.

## 4. 면접에서 검증 결과까지 설명하기

“먼저 원본 제품에서 내장 룩의 결과를 생성해 고정했습니다. Rust의 삼선형 계산은 별도의 f64 가중합과 대조했고, 기존 제품 룩은 실제 TS가 출력한 모든 채널을 비교했습니다. 실행 결과는 내장 룩 6종, 73개 사례에서 최대 오차 U8 0·U16 0 코드값입니다. 성능 비교도 같은 픽셀과 같은 LUT로 실행하고 출력 해시까지 확인했습니다. 앱 전체 성능은 별도로 재야 합니다.”

[측정 조건과 실제 결과](BENCHMARK.md)

<!-- product-pipeline -->

아래의 제품 코드는 45종 Windows 검증판의 처리 경계에 맞춰 읽을 수 있습니다. 독립 LUT 커널의 속도, 앱의 종단간 저장, 설치 앱의 작업 복원에는 서로 다른 실행 로그가 있습니다. [측정별 증거](BENCHMARK.md#포트폴리오-실측-찾아보기) · [45종 Windows 설치·복원](PORTFOLIO_RELEASE.md#45종-windows-검증)

## 5. UI에서 Rust 코어까지

```mermaid
flowchart LR
    File["원본 File · EXIF"] -->|"ArrayBuffer 소유권 이전"| Worker["렌더 Worker"]
    UI["React · 룩 ID와 강도 · 프레임 계획"] -->|"렌더 요청"| Worker
    Worker <-->|"wasm-bindgen 경계"| Rust["Rust/WASM · 디코드 · sRGB 양자화 · LUT"]
    Worker -->|"축소된 RGBA"| UI
    Worker -->|"RGB16 / 대형 RGBA · MessagePort"| Compose["합성 Worker · 최종 인코딩"]
    UI -->|"프레임 기하 · EXIF 문구 · 장식"| Compose
    Compose -->|"최종 Blob"| Save["Tauri · 청크 저장 · 충돌 방지 커밋"]
```

1. 가져올 때 원본 바이트를 한 번 읽어 형식과 EXIF를 검사하고, 같은 `ArrayBuffer`를 Worker로 이전합니다. 발신 쪽 배열이 분리되고 수신 쪽만 읽을 수 있습니다. 같은 불변 Blob에서 첫 Worker가 확인한 SHA-256은 다시 계산하지 않아도 됩니다. 새 Worker가 필요하면 원본을 다시 읽고 디코딩할 수 있습니다. [가져오기](../apps/editor/src/precisionImport.ts) · [Worker 클라이언트](../apps/editor/src/lightcraftClient.ts)
2. Rust는 기존 보정과 기하 계산을 끝낸 sRGB 정수 샘플에 LUT를 한 번 적용합니다. 과거 룩이 계산되던 위치와 같습니다. 저장된 내장 룩 ID와 강도를 그대로 역직렬화하고 렌더 때만 요청에 넣습니다. 원본 보기는 룩을 우회합니다. [WASM 제품 Worker](../apps/editor/src/lightcraftLabWorker.ts) · [브리지](../packages/lightcraft-bridge/src/lib.rs)
3. `postMessage`와 `MessagePort`의 transfer 목록은 JS 버퍼의 소유권을 이전합니다. 이 구간이 zero-copy입니다. WASM 선형 메모리와 브라우저 JS의 경계에는 wasm-bindgen의 복사가 있습니다. 선택형 Windows native 경로는 기존 크기 제한과 해시를 갖춘 Tauri IPC를 사용합니다. 이때 결과 프레이밍과 payload 검증에 사용하는 별도 복사가 남습니다. [native 요청·응답](../apps/editor/src/nativeHostClient.ts)
4. 화면 맞춤은 축소 픽셀을 받습니다. 기존 1:1 보기와 기존 크기의 8비트 프레임은 레거시 Canvas 동작을 보존하는 경로에 있습니다. 새 24MP 사진의 8비트 프레임은 별도 Worker가 픽셀 합성·인코딩을 맡고 화면 쪽에는 완성 Blob을 보냅니다. [대형 프레임](../apps/editor/src/largeFrameExport.ts)

## 6. 16비트 왕복을 걷어낸 이유

이전에는 사진용 PNG16을 Rust에서 만든 뒤 JavaScript에서 inflate하고 RGB16으로 복구해서 LUT와 프레임을 적용했습니다. 사진 자체 또는 프레임을 최종 형식으로 쓰려면 압축 작업이 또 필요했습니다.

- 사진 전용 PNG16·TIFF16은 Rust 브리지에서 보정 → RGB16 → LUT → 최종 인코딩으로 이어집니다. 코덱이 달라지면 압축된 파일 바이트가 달라질 수 있어 독립 디코더에서 RGB16 샘플과 ICC를 대조합니다.
- 프레임은 기존 글꼴·로고·촬영 정보 계산을 유지합니다. UI는 사진 없이 장식의 RGBA 띠만 읽습니다. WASM 렌더 Worker는 RGB16을 다른 Worker로 직접 전달하고, UI는 크기 확인 응답을 받습니다. 합성 Worker가 기존 정수 배치·보간·알파 규칙을 사용해 최종 Blob을 반환합니다.
- 큐가 취소되면 제품 렌더 요청과 합성 Worker를 정리합니다. 선택형 native 렌더에서는 취소 후 helper 종료까지 기다립니다. 부분적으로 기록한 결과와 이미 커밋한 출력의 수명을 기존 저장 계층에서 관리합니다. [16비트 출력 경계](../apps/editor/src/frame16Export.ts) · [합성 Worker](../apps/editor/src/frame16Worker.ts)

사진 전용 12MP PNG16의 Node/WASM 비교에서는 임시 PNG 2,816,513바이트가 사라졌고 독립 디코더의 RGB16 픽셀과 ICC가 일치했습니다. 압축된 최종 PNG 바이트는 인코더에 따라 달랐습니다. Windows의 프레임 PNG16 단일 회차는 별도로 RGB16 전달을 관찰했고 기존 파일의 SHA-256과 EXIF를 재현했습니다. [사진 전용 PNG16 비교](BENCHMARK.md#사진-전용-png16-경계-전후-측정) · [Windows 프레임 PNG16 비교](BENCHMARK.md#windows-png16-호환성-확인)

## 7. 외부 LUT와 작업 파일 복원

룩 탭에서 `.cube`를 선택하면 `externalLut.ts`가 사진 렌더 Worker에 파일을 전달한다. `lightcraftLabWorker.ts`는 파일의 SHA-256을 계산하고 UTF-8로 읽어 Rust의 `ExternalLut`로 파싱한다. 검증이 끝나면 화면에는 파일 이름과 해시만 돌아온다. 렌더 Worker에는 해시로 식별하는 실제 테이블을 하나 보관해 같은 LUT의 강도 조절에서 파싱을 건너뛴다.

사진의 sRGB 채널을 Rust의 `apply_external_look`으로 바꾼 다음 프레임 합성 Worker에 보낸다. RGB16 내보내기는 같은 LUT를 RGB16 샘플에 적용하고 최종 인코더로 전달한다. 내장 룩을 선택한 작업은 기존 식별값과 처리 함수를 그대로 쓴다.

작업 파일에는 외부 LUT의 이름, 강도, SHA-256이 들어간다. 앱을 다시 열었을 때 LUT 참조가 남아 있어서 같은 파일을 연결하면 출력이 재현된다. SHA-256이 다르면 기존 참조를 유지한다. 이전 `.photoframe`의 내장 룩과 24MP JPEG 작업은 기존 버전 규칙으로 읽는다. [Windows 릴리스와 재연결 검증](PORTFOLIO_RELEASE.md)

## 8. 후보 룩 미리보기와 캐시의 수명

1. `Controls.tsx`에서 미리 보기 버튼을 누르면 `App.tsx`가 기준 사진과 후보만 임시 상태로 잡습니다. `replaceFilmLook`은 렌더에 사용할 사진의 편집값을 얕게 복제하고 룩 필드만 교체합니다. 현재 룩과 비교할 때는 기준 사진을 그대로 전달합니다.
2. 사진 미리보기는 기존 렌더러와 `LatestTask`를 사용합니다. 처리 중 다른 후보를 고르면 대기 요청은 마지막 후보로 갱신됩니다. 프레임 편집으로 이동하거나 내보내기를 열면 임시 후보가 닫힙니다. 명시적으로 적용하면 기존 편집 갱신 함수를 거쳐 작업 상태와 실행 취소 기록에 들어갑니다.
3. 번들 룩의 복원에는 `파일명 + SHA-256`이 필요합니다. Worker가 로컬 앱 번들에서 바이트를 읽고 해시·UTF-8·Rust 파서 검증을 거칩니다. 작업 파일의 기존 LUT 참조 형식으로 번들 룩과 외부 파일을 모두 식별합니다. [번들 목록](../apps/editor/src/filmCatalog.ts)
4. Worker가 소유하는 작은 번들 미리보기 테이블은 최근 두 개까지만 남깁니다. A와 B를 오가는 미리보기에서 같은 파일을 반복 파싱하는 비용이 줄어듭니다. 큰 크기나 최종 인코딩 경로로 넘어가면 보관한 미리보기 테이블을 해제하고 요청에 지정된 LUT 한 개만 사용합니다. 원본이 바뀌면 이전 Worker와 WASM 선형 메모리의 수명도 끝납니다. [Worker 캐시](../apps/editor/src/lightcraftLabWorker.ts) · [Windows 계측](BENCHMARK.md#룩-미리보기)
5. 후보를 A에 고정하고 다른 룩을 고르면 B가 됩니다. 두 후보의 강도는 같이 갱신하고 화면의 확대율과 위치는 그대로 씁니다. A/B 버튼이나 좌우 방향키를 누르면 활성 후보 한 개만 기존 렌더러로 보냅니다. 적용할 때만 그 후보가 사진과 실행 취소 기록에 들어가며, A/B 상태는 작업 파일 밖에 둡니다. [룩 편집 상태](../apps/editor/src/App.tsx) · [비교 버튼과 키 입력](../apps/editor/src/Controls.tsx)

## 9. 필름 룩을 만들고 두 가지 정확도를 재는 방법

1. `generate-film-catalog.mjs`가 연속 계산식에 33개씩의 R·G·B 값을 넣어 `.cube`를 만듭니다. 기존 룩의 생성식과 파일 이름이 같으면 결과 바이트도 같습니다. 매니페스트를 만들 때 실제 파일의 SHA-256과 같은 네 가지 입력색의 견본을 기록합니다. [카탈로그 생성기](../benchmarks/fixtures/generate-film-catalog.mjs)
2. 계산식과 큐브 값을 독립적으로 대조합니다. 입력이 격자점 사이에 있을 때 계산식의 출력이 보간 결과와 얼마나 차이 나는지 봅니다. 회색 입력이 밝아질 때 출력 순서가 뒤집히는 구간도 찾습니다. 2383의 첫 후보는 일부 어두운 회색에서 이 검사에 걸렸고, 양 끝의 색을 섞는 범위를 조정해 통과했습니다. [카탈로그 시험](../benchmarks/fixtures/film-catalog.test.mjs)
3. 실물의 색과 대조할 때는 사진을 같은 밝기로 맞춰 덮어 쓰지 않습니다. 같은 패치의 중심을 각각 잡고 선형 RGB 평균을 구한 다음 D65 Lab과 ΔE00로 비교합니다. 같은 장면의 기본 출력, 기존 룩과 후보를 모두 재면 LUT 적용이 실제로 가까워졌는지 확인할 수 있습니다. [색차 도구](../tools/photo-quality/compare-film-patches.py) · [실측 예시](FILM_COLOR_REFERENCE.md)
4. 일반 JPEG는 출처와 해시를 유지하고, 룩 적용 후 대조용 이미지는 PNG로 씁니다. 동일한 기본 PNG에 외부 Hald를 적용할 때는 FFmpeg에서 삼선형 보간을 명시합니다. 항등 Hald를 먼저 비교하면 파일 해상도나 채널 순서가 잘못된 경우를 구분할 수 있습니다. [RawPedia 대조 예시](FILM_COLOR_REFERENCE.md#rawtherapee-공개-컬렉션과의-대조)
5. 실물 도판에 맞추는 후보는 배합에 쓸 장면과 평가할 장면을 먼저 고정합니다. E-6 교차 현상 연구에서는 배합에 쓰지 않은 장면으로 0·50·100%를 비교하고 평균과 중앙값을 함께 확인했습니다. 8·16비트 보간 오차는 색차와 별도로 계산합니다. PNG 비교표에서 후보가 여러 개면 각 줄에 기준 이미지와 기본 출력을 다시 표시합니다. [교차 현상 실측](FILM_COLOR_REFERENCE.md#교차-현상의-방향과-강도-대조)
6. Portra 160NC에서는 색표가 더 밝게 찍힌 효과와 색 이동을 따로 살폈습니다. 전체 ΔE00에 더해 밝기 성분 L*를 같게 둔 비교를 했습니다. 생성기의 `portra160Nc`는 스캔에서 추정한 보정량을 밝기와 채널 간 색 차이로 나눕니다. 중성 회색에는 밝기 보정만 적용하고, 입력의 채널 차이가 클수록 색 보정이 점차 적용됩니다. [입력과 계수](../benchmarks/fixtures/film-reference/portra-160nc-fit.json) · [실물과 독립 도판의 차이](FILM_COLOR_REFERENCE.md#단종-kodak-portra-160nc-색표와-별도-사진-대조)
7. `twoColorPrint`는 sRGB를 먼저 선형광으로 변환한 뒤 빨강과 초록의 가상 촬영값을 만듭니다. 계산에 두 값만 남기므로, 서로 다른 세 채널 입력도 두 촬영값이 같으면 같은 출력이 나옵니다. 합성 입력은 이 성질을 확인하고, 공개 상용 도판 두 쌍은 색 이동의 방향과 강도를 확인하는 데 씁니다. [시험 코드](../benchmarks/fixtures/film-catalog.test.mjs) · [상용 도판 대조](FILM_COLOR_REFERENCE.md#초기-영화-2색-인화와-상용-도판-대조)
8. `harmanRed125`는 기존 레드스케일의 출력에 관찰한 색 차이를 더합니다. 색표에 더 가까운 계수라도 밝은 회색에서 빨강 출력이 역전되면 밝기 단계를 보존할 만큼 보정량을 줄입니다. 같은 네거티브의 Frontier와 Noritsu 스캔은 색차를 따로 측정해 입력과 출력의 비교 조건을 명시합니다. [생성 방식](../benchmarks/fixtures/generate-film-catalog.mjs) · [레드스케일 대조](FILM_COLOR_REFERENCE.md#harman-red-125의-노출과-스캔-대조)
9. `lomoSunkissed`는 채널 차이가 있는 색에 따뜻한 색을 섞고, 분홍과 보라의 양을 입력 밝기와 채널 관계로 조정합니다. 회색 그 자체에 색을 더하지 않아도 LUT의 삼선형 보간은 회색 옆 격자점의 값까지 사용합니다. 회색에 가까운 색을 섞는 구간을 조정한 뒤 섀도와 하이라이트 경계도 부드럽게 연결했습니다. 출시용 LUT로 실제 도판을 다시 렌더해 색차를 확인했습니다. [Sun-kissed 실측과 보간](FILM_COLOR_REFERENCE.md#sun-kissed의-명부와-중성-계조-수정)

## 10. 24MP 축소와 Windows 검증 경계

1. 기본 보정, EXIF 방향 1, ICC 없는 8비트 단일 스캔 RGB JPEG의 축소에는 `CompactJpeg`를 사용합니다. JPEG 샘플은 RGB8로 두고 Mitchell 필터가 참조하는 행을 선형화합니다. 축소 출력은 128행씩 기존 색 경로에 전달합니다. 사진을 모두 선형화한 버퍼를 먼저 할당하던 비용을 줄인 지점입니다. [RGB8 축소 구현](../packages/lightcraft-bridge/src/compact_jpeg.rs) · [같은 출력의 메모리 전후](BENCHMARK.md#24mp-추가-피크-512mib-관문)
2. 큰 프레임은 사진 렌더 Worker가 보낸 픽셀을 합성 Worker에서 받아 프레임을 그리고 인코딩합니다. UI에서 만드는 장식은 필요한 띠만 전달합니다. 45종 기준의 24MP 메모리는 이 흐름과 Tauri 저장까지 포함한 프로세스 트리를 샘플링했습니다. 12MP 응답성은 PNG 프레임을 만들 때 WebView 메인 스레드에서 따로 관측했습니다. [프레임 합성 진입점](../apps/editor/src/largeFrameExport.ts) · [45종 벤치](BENCHMARK.md#lomochrome-color-92-sun-kissed-추가-검증)
3. 호환성은 출력 바이트로 확인했습니다. 새 Sun-kissed가 든 작업 파일은 번들 LUT를, v11 외부 룩은 같은 해시의 외부 파일을 연결해 결과를 재현했습니다. v10과 기존 단건·배치도 같은 입력의 이전 출력 SHA-256을 비교했습니다. [설치 복원과 결과](PORTFOLIO_RELEASE.md#45종-windows-검증)

46종 통합 빌드에서는 이전 Canvas 사진의 내장 룩 6종도 `pixelWorker.ts`가 호출하는 Rust/WASM으로 처리합니다. `packages/canvas-lut`가 LightCraft의 고정 테이블과 보간 함수를 공유하고, RGBA8을 최대 1MiB씩 넘깁니다. 이전 Canvas 작업의 디코드와 자르기·크기 변경, 프레임 글꼴 래스터화와 인코딩은 기존 경로를 사용합니다. Worker를 시작할 수 없을 때의 TypeScript 호환 경로도 남아 있습니다. [Canvas Worker](../apps/editor/src/pixelWorker.ts) · [46종 통합 실측](BENCHMARK.md#46종-통합-windows-검증)

Windows에서 미리 보고 있는 정밀 사진의 원본이 12MP를 넘으면 내보내기 창을 열 때 작업실 미리보기를 멈춥니다. 이미 같은 JPEG를 디코드한 유휴 WASM Worker가 있으면 단건 EXIF 프레임 출력에 한 번 인계합니다. 출력 크기의 새 픽셀을 렌더하고 저장된 룩을 적용한 뒤, 사진 Worker가 RGBA를 전달하고 프레임 합성 전에 종료됩니다. 다른 사진·출력 방식·배치이거나 축소를 지원하지 않으면 기존 경로로 디코드합니다. 창이 닫히면 미리보기 요청을 재개합니다. [내보내기 창의 수명](../apps/editor/src/App.tsx) · [Worker 인계](../apps/editor/src/nativePhoto.ts) · [설치판 피크 비교](BENCHMARK.md#ab-조작과-24mp-jpeg-디코드-재사용)

## 11. 반복 저장의 버퍼와 편집 이력

프레임 Worker는 `putImageData`로 받은 RGBA를 Canvas에 복사합니다. 복사가 끝나면 수신 버퍼를 분리해 길이를 0으로 만듭니다. 24MP 기준 시험에서 이 버퍼는 출력 크기로 줄인 사진 영역 4096×2731의 약 42.7MiB였습니다. [프레임 Worker](../apps/editor/src/frame8Worker.ts)

렌더링·저장용 사진 사본에는 현재 편집값을 넣습니다. 실행 취소·다시 실행 이력은 사본을 만들 때 제외하며 작업실이 원래 사진의 이력을 사용합니다. 별도 24회 진단에서 사진 사본 240개가 생성됐고, 사본에 복제된 이력 항목은 버퍼만 분리한 빌드의 7,488개에서 두 변경을 적용한 빌드의 0개로 줄었습니다. [사진 사본 구현](../apps/editor/src/editor.ts) · [24회 진단](BENCHMARK.md#24mp-jpeg-100회-렌더러-메모리)

0.1.21 Memory QA의 두 100회 시험에서는 두 변경을 적용한 빌드의 프로세스 트리 추가 피크와 저장 p95가 모두 낮았습니다. 렌더러의 61–100회 유휴 중앙값과 p95는 시험 순서를 바꿨을 때 빌드 간 순위가 바뀌었습니다. [역순 재시험](BENCHMARK.md#24mp-jpeg-두-빌드의-역순-재시험)
