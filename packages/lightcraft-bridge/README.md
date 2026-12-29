# LightCraft WASM 연결 증명

기존 React 작업실의 TS 레시피와 분리된 브리지다. 원본 JPEG/PNG와 제한된 RGB16 TIFF bytes를 **고정 LightCraft 소스**로 디코드한다. 기존 노출 API를 보존하며, 별도 strict 보정 계약과 sRGB 16비트 PNG 출력을 제공한다. UI/Worker 메시지 프로토콜/프레임 합성은 포함하지 않는다. RAW/모든 TIFF/전체 편집 도구 또는 다른 편집기와의 동등성을 증명하지 않는다.

LightCraft: [`ae7ac42a109e3a18481c916d55516ed60535e49f`](https://github.com/storytold/lightcraft/tree/ae7ac42a109e3a18481c916d55516ed60535e49f). API와 기본 처리 단계 확인은 [API-CHECK.md](API-CHECK.md)에 있다. 직접 LightCraft 의존성은 `default-features=false`다. pipeline은 같은 커밋을 복제한 [로컬 crate](vendor/lightcraft-pipeline/provenance.json)이고, 그 외 직접 Git 의존성은 SHA를 고정한다. PNG16 인코더는 고정 upstream 설정을 유지하면서 소유한 U16 출력 버퍼를 제자리 엔디언 변환해 추가 전체 바이트 사본을 줄인다. 원본 working image는 변경하지 않는다. 로컬 사본은 무캐시 렌더의 전체 RGB 복제 한 번과 16비트 출력의 불필요한 U8/히스토그램 생성을 제거하며, 원본 대조는 `node scripts/verify-vendored-pipeline.mjs <기존 LightCraft checkout>`으로 실행한다. 원본 workspace 내부의 raster parallel, raw JXL 기본 feature는 전이 의존성으로 활성화된다. 실제 그래프에는 UI/engine/GPU/AI/segmentation/font crate가 없다.

휘도 NR와 guided filter의 중간 mean/corr 배열은 소유 버퍼에서 a/b 계수로 재사용한다. 보정식·행별 연산 순서와 원본은 유지하며 `guided-ownership.patch` 및 출처 검사에 변경을 기록한다. 공간 보정 전체의 메모리 절감은 별도 조건별 측정으로 판단한다.

현재 제품에서 사용하는 색 NR·guided·디헤이즈의 소유 임시 흐림 입력도 재사용한다. 색 NR의 원래 chroma는 변경 전 자기 픽셀에서 같은 식으로 재계산한다. 고정 raster에서 적응한 private helper는 `owned-blur.patch`와 원본 해시로 검증한다. 마스크의 추가 noise/moire와 window airlight 경로는 이 변경 범위가 아니다.

캐시 없는 원본 크기 렌더에서는 기하 샘플링과 선형 전처리가 정확히 값을 유지하는 경우에만 원본 RGB를 읽기 전용으로 빌린다. 원본/출력 치수·normal 방향·prefilter/view 없음·실제 Copy 샘플 계획, WB 행렬 없음·실제 조기 반환 조건상 디프린지 비활성·spot/local tone/NR/눈 보정 없음, 전체 채널의 유한한 비음수 값(음수 0 제외)을 확인한다. 하나라도 다르면 기존 소유 버퍼 경로를 사용한다. 캐시된 미리보기와 원본 픽셀은 바꾸지 않는다. `src/source_borrow_memory_tests.rs`와 `render-ownership.patch`에 회귀 검사와 변경을 기록한다. 이 사본은 격리 후보이며 실제 메모리 효과와 설치 지원은 별도 검증 결과를 따른다.

PNG16의 최종 출력 sink는 실제 쓰기가 남은 용량을 초과할 때만 정확한 추가 용량과 CRC/IEND용16바이트 여유를 예약한다. 마지막 청크를 붙일 때 출력 배열이 두 배로 커지는 것을 줄이려는 변경이며 PNG 인코더·압축·필터·ICC·전체 출력 바이트는 유지한다. 주소 공간 경계에서는 선택적 여유만 생략하고 기존 필수 예약/오류 정책을 따른다. 압축 Vec과 최종 Vec의 공존은 남으며, 실제 최고점과 반복 처리 영향은 별도 격리 실측으로 판단한다.

격리 수평 조정 후보는 native settings v3에 선택적 `composition.angle`(시계 방향 양수, −45..45°)을 추가한다. v1/v2의 각도 필드는 0이어도 거부하며, 기존 편집은 일반 보정 시 v3로 올리지 않는다. crop은 각도 회전된 프레임의 정규화 좌표이며, 마스크는 그 회전 전의 방향 적용 원본 좌표에 남는다. 브리지는 원본 치수에서 crop의 1픽셀 하한과 네 모서리를 검증하고, 저장된 값을 고쳐서 수용하지 않는다. v3를 읽을 수 없는 이전 앱은 해당 작업을 거부한다. 기존 WASM 함수·출력 형식·ICC·한도는 유지한다.

별도 `experimental-dng`의 실제 카메라 수용·노출·품질·손상 입력 검증은 DNG 카메라 기록을 따른다. 기본 제품 API와 산출물에는 포함하지 않는다.

## 로컬 도구 체인과 재현 명령

저장소 루트에서 **PowerShell 7**으로 실행한다. Node 22+, 기존 Visual Studio의 MSVC x64 도구와 Windows SDK가 필요하다. 새 Visual Studio/CMake/NDK/Emscripten/WASI SDK 설치는 하지 않는다.

```powershell
# 한 번만: 공식 파일 SHA256 확인 후 work/rust에만 구성한다.
& ./packages/lightcraft-bridge/scripts/Setup-Rust.ps1

# Cargo.lock을 사용한 WASM release + web JS/타입 생성 + native/Node WASM 검사.
& ./packages/lightcraft-bridge/scripts/Build.ps1

# 실제 전이 의존성/라이선스 및 registry 압축 파일 checksum 기록 갱신.
& ./packages/lightcraft-bridge/scripts/Audit-Dependencies.ps1

# 현재 pkg와 입력 파일의 SHA256 고지 생성.
& ./packages/lightcraft-bridge/scripts/Write-Provenance.ps1

# 제공된 12MP/메타데이터 원본이 있는 경우에만 별도 실행한다.
node ./packages/lightcraft-bridge/tests/original-fixture-proof.mjs
```

**Fresh checkout의 작은 fixture 생성:** 사진 파일을 미리 내려받거나 커밋할 필요가 없다. 위 `Setup-Rust.ps1` 다음 `Build.ps1`을 실행하면 `work/bridge-proof/<새 실행 ID>/`를 만들고 실제 경로를 출력한다. `tests/proof.rs`가 작은 opaque JPG/PNG 2개, alpha 0/254 PNG 2개, EXIF 1~8의 JPG/PNG 16개(총 20개)를 생성한 뒤 검증한다. native 생산자와 이어 실행하는 WASM 검사는 같은 실행의 fixture 경로를 사용하며 보고서도 그 실행에 저장한다. 과거 `work/engine-research/` 파일로 대체하지 않으므로 `work/`가 비어 있는 checkout에서도 같은 순서로 재현할 수 있다. 별도 생성·검사만 다시 하려면 기존 `pkg/`가 있는 상태에서 다음 명령을 사용한다.

```powershell
. ./packages/lightcraft-bridge/scripts/Environment.ps1
. ./packages/lightcraft-bridge/scripts/Proof-Run.ps1
Invoke-BridgeProofRun -WorkspaceRoot $WorkspaceRoot -Action {
    Invoke-Checked 'cargo' @('test', '--manifest-path', './packages/lightcraft-bridge/Cargo.toml', '--locked', '--test', 'proof')
    Invoke-Checked 'node' @('./packages/lightcraft-bridge/tests/wasm-proof.mjs')
}
```

`BRIDGE_PROOF_RUN_DIR`로 실행 루트를 지정할 수 있다. 기본 하위 경로는 `BRIDGE_PROOF_FIXTURE_DIR=fixtures`, `BRIDGE_TIFF_FIXTURE_DIR=tiff-fixtures`, `BRIDGE_PROOF_REPORT_DIR=reports`, `FILM_RAW_RESULT_DIR=fill-order`이며 각각 절대 경로로 재지정할 수 있다. `BRIDGE_PROOF_RESULT_PATH`는 stage2 보고서의 절대 파일 경로를 지정하며 기본값은 실행 보고서 폴더의 `stage2-memory.json`이다. 명시한 디렉터리는 새 경로나 빈 디렉터리여야 한다. 실행을 원자적으로 점유하며 기존 fixture·보고서 파일을 덮어쓰지 않는다. 같은 명시 경로를 다시 쓰려면 새 경로를 지정한다. 실패한 실행은 진단을 위해 보존하고 쓰기 실패는 즉시 전달한다. 호출 전 환경 변수는 성공·실패 모두 복구한다. JS 검사만 직접 실행할 때는 해당 fixture/report 절대 경로를 설정해야 한다.

`Build-Dng.ps1 -Mode Default`가 호출하는 기본 core 검사도 같은 실행별 경로 정책을 사용한다. DNG 기능은 계속 기본 비활성이며 `BRIDGE_DNG_FIXTURE_DIR`의 기존 DNG 입력 경로와 다른 연구 모드는 바꾸지 않는다. 경로 전달·반복·동시 실행·기존 파일 보호 검사는 `node --test packages/lightcraft-bridge/tests/proof-paths.test.mjs`로 실행한다. 이 검사의 Build/DNG 호출 검증은 컴파일러 실행만 대체하며 실제 fixture 생성 검사를 대신하지 않는다.

`original-fixture-proof.mjs`는 별도의 사용자 제공 12MP/메타데이터 QA 원본이 있어야 실행하는 **선택 검사**이며 `Build.ps1`의 필수 검사에는 포함되지 않는다. 필수 native/WASM 검사는 저장소 안의 생성 코드와 잠금된 의존성만 사용한다.

`Setup-Rust.ps1`은 Rust **1.95.0**, `wasm32-unknown-unknown`, wasm-bindgen CLI **0.2.129**를 구성한다. 검증한 rustup **1.29.3** 공식 archive의 설치기와 SHA256를 고정하고 `--no-modify-path`로 실행한다. 이 버전 소스에서 PATH 수정과 제거 등록 모두 해당 옵션으로 건너뛰는 것을 확인했다. 자동 self-update는 로컬 설정에서 비활성화한다. 공식 Rust channel manifest/설치기/wasm-bindgen tarball의 SHA256를 대조하며, Rustup은 각 Rust component를 manifest checksum으로 검증한다. 기록은 `work/rust/downloads/verified-checksums.txt`에 남는다. Cargo는 registry checksum을 검사하고, 감사 스크립트도 실제 `.crate` 82개의 SHA256를 `Cargo.lock`과 독립 대조한다. Git 소스는 commit SHA로 고정한다.

`RUSTUP_HOME`, `CARGO_HOME`, `CARGO_TARGET_DIR`은 `work/rust` 아래다. PATH·MSVC 환경·Rust flags는 실행 PowerShell 프로세스와 자식 프로세스에만 적용하며 사용자/시스템 PATH·레지스트리를 변경하지 않는다. 다운로드 및 중간 빌드 파일도 `work/rust`에만 쓴다. Rust source location의 workspace 경로는 `/workspace`로 치환한다. 같은 환경에서 브리지 소스를 실제 재컴파일하고 WASM/JS/타입 4개 파일을 재생성하여 SHA256가 모두 일치함을 확인했다(`work/engine-research/rebuild-proof.log`). 다른 호스트에서 바이트까지 동일한지는 별도 검증 대상이다.

생성 파일:

- `pkg/lightcraft_bridge.js`: ES module loader와 클래스
- `pkg/lightcraft_bridge_bg.wasm`: 원본 CPU pipeline의 WASM
- `pkg/lightcraft_bridge.d.ts`, `pkg/lightcraft_bridge_bg.wasm.d.ts`: 생성 타입
- `pkg/SHA256SUMS`, `build-provenance.json`: 현재 파일 SHA256와 빌드 입력/도구 고지

## 안정된 export API

### 제한된 TIFF16 입력

생성자와 getter/render API는 그대로다. TIFF는 별도의 raw IFD 검사 후 full resolution으로 디코드한다. classic LE/BE, 단일 main IFD, RGB unsigned16/3채널, chunky strips만 허용한다. 20MiB/12MP 제한이다. 압축은 무압축/LZW/ZIP/PackBits의 검증 조합이며 정확한 숫자 표와 경계·fixture·실행 결과는 [VALIDATION-TIFF.md](VALIDATION-TIFF.md)에 있다.

**Exif/GPS/Interop 등 별도 촬영정보 IFD를 가진 스캐너 TIFF도 이번에는 거부한다.** IFD0 직접 Make/Model/DateTime은 허용한다. 추가 image IFD/SubIFD, reduced/page/mask, BigTIFF/RAW, 모든 alpha, gray/float/8bit/tile/planar/JPEG 압축은 허용하지 않는다. 정렬되지 않은 태그·중복·손상된 table/span/strip·ICC 선언 실패도 거부한다. 별도 색상 해석 태그는 지원하지 않으며, 무태그 TIFF는 명시적인 sRGB 가정이다.

단일 sRGB matrix/TRC RGB16 합성 입력은 원본 코드 보존을 확인했다. CMS ICC가 적용된 뒤의 색값은 원시 코드와 다르며 인접 코드가 합쳐질 수 있다. 기존 JPEG/PNG 유효 결과는 보존한다. TIFF의 브라우저 제품 활성화·작업 파일 버전·원본/working 분리는 이 패키지 밖의 통합 결정이다.

### 독립 보정 계약 v1 / v2

[control-schema.json](control-schema.json)이 허용 control ID·범위·기본값·step·`minVersion`의 단일 기준이다. Rust는 이 파일을 `include_str!`로 읽고, native 검사에서 고정 upstream spec과 범위·default·step 일치를 대조한다. **v1의 47개 항목은 동결**한다: light 6, color 4(WB 포함), hsl 24, detail 10, effects 3(texture/clarity/dehaze). v2는 BW 8, grading 14, vignette 5, grain 3을 추가하여 총 77개다. vignette style은 upstream 기본값으로 고정하며 profile/path/RAW/렌즈/AI/임의 upstream JSON은 허용하지 않는다. v1에서 새 ID나 v2 필드를 보내면 중립값이라도 거부한다.

```js
const settings = JSON.stringify({
  format: 'photoframe-lightcraft', version: 1,
  revision: 'ae7ac42a109e3a18481c916d55516ed60535e49f', process: 2,
  controls: { 'light.exposure': 0.5, 'wb.temp': 7000 },
  curves: { master: [{x: 0, y: 0}, {x: 0.5, y: 0.55}, {x: 1, y: 1}] }
});
const frame = photo.render_settings(settings, 1280, 960);
try { const rgba8 = frame.take_rgba(); } finally { frame.free(); }
const png16 = photo.export_png16(settings, 1600, 1200); // Uint8Array of PNG file bytes
```

- 헤더 4개와 controls는 필수다. unknown key, 중복 key(escape로 같은 키를 쓴 경우 포함), null, 문자열/boolean 수치, 범위 밖 값, 미래 버전/revision/process, 100,000 **UTF-8 bytes** 초과 JSON을 거부한다. upstream의 관대한 JSON 복원은 호출하지 않는다. step은 UI 조작 단위이며 값이 step 배수여야 한다는 제약은 아니다.
- curves는 생략 가능하지만 null은 금지다. master/red/green/blue만 받고, 각각 빈 배열(identity) 또는 2..64개 `{x,y}` 객체다. 좌표는 0..1, x는 엄격히 증가하고 첫/끝 x는 정확히 0/1이어야 한다. y 단조 증가는 요구하지 않는다. 정렬/중복 병합/범위 clamp로 입력을 고치지 않는다.
- 요청마다 Rust `DevelopSettings::default()`의 process 2에서 시작한다. 명시된 control만 적용한다. WB ID가 하나라도 있으면 Custom/Legacy로 적용하며, 없으면 기존 AsShot 기본값이다. 기존 TS recipe/workspace v1과 수치 단위를 자동 변환하지 않는다.
- `render_settings(json,w,h)`는 U8 sRGB RGBA `RenderedFrame`을 반환한다. 각 변 1..8192의 요청 영역에 구도를 반영하고, 종횡비를 유지하며 확대 없이 최대 24MP로 맞춘다. 12MP를 넘는 출력에서 하이라이트·그림자, 선명도, 노이즈 감소 등 공간 필터를 쓰거나 활성 마스크가 있으면 더 작은 출력 크기를 요청해야 한다. 기존 `render(exposure,w,h)`는 한 변 4096px 및 요청 영역 12MP 한도를 적용하며 확대할 수 있다.
- `export_png16(json,w,h)`는 **보정 이미지만** 출력한다. 프레임/문구는 포함하지 않는다. box 각 변은 1..2048이며, fit 후 실제 출력은 4,000,000 pixels 이하다. `2048×2048` 요청도 허용하고, 정사각 원본이 충분히 크면 `2000×2000`으로 낮춘다. U16 deep RGB에서 Rust PNG encoder로 만들고, sRGB output primaries/TRC에 맞는 **새 ICC**를 생성한다. 원본 ICC를 출력에 복사하거나 U8 Canvas 결과를 U16으로 포장하지 않는다.
- `export_png16_original(json)`은 자르기·회전 후 원본 해상도의 sRGB U16 PNG를 만든다. 긴 변 8192px·12MP 이내이며, 긴 변 초과는 자동 축소 대신 거부한다. 기존 `export_png16`의 2048px·4MP 계약과 설정/작업 버전은 유지한다. 큰 사진 검증, 독립 품질 대조를 따른다.
- export는 deep 할당 전에 cache를 clear하며, PNG 인코딩 전에 캐시와 사용하지 않는 U8 결과를 해제한다. 성공·설정 오류·크기 오류·인코딩 오류 등 모든 `Result` 반환 뒤에도 clear한다. WASM trap/OOM의 복구나 선형 메모리 축소까지 보장하지 않는다. 원본 working image는 photo가 계속 소유한다.
- `photo.bit_depth`: 입력 Decoded의 bits/sample. `photo.color_origin`: `Untagged|Container|IccMatrixTrc|IccCms`. `photo.color_space`: `Srgb|DisplayP3|AdobeRgb|ProPhoto|Rec2020|Custom`. 이 값은 **decode 후 source 해석**이며 working buffer는 항상 선형 Rec.2020이다. CMS가 적용되면 decoded named space가 Rec2020일 수 있으며 원본 ICC의 명칭을 추측해 표시하지 않는다.
- 생성자는 decode 직후 `IccUnsupported`, `Naive`, 모든 CMYK를 거부한다. ICC 없는 JPG/PNG의 명시적인 sRGB 가정(Untagged)은 허용한다. partial alpha는 기존과 같이 working 변환 전에 거부한다. ICC가 있다는 사실과 성공적으로 적용했다는 상태를 구별한다.

### 내장 룩과 샘플 출력

- 생성자는 바이트 시그니처로 JPEG를 구별한 뒤 헤더와 종료 마커, 긴 변 8192px와 24MP 한도를 디코드 전에 검사한다. PNG·제한 RGB16 TIFF 입력 및 U16 출력은 최대 12MP다.
- `RenderedFrame.apply_look(lookJson)`은 보정과 sRGB U8 양자화가 끝난 RGBA 픽셀에 룩을 제자리에서 적용한다. `sample_rgba(maxPixels)`는 첫 픽셀부터 `max(1, ceil(전체 픽셀 수 / maxPixels))` 픽셀마다 RGBA를 복사한다. `maxPixels`가 0이면 빈 배열을 반환한다.
- `export_encoded_look(settingsJson, optionsJson, lookJson)`은 보정·sRGB 양자화·룩 적용·인코딩 순으로 처리한다. 새 JPEG 경로의 24MP와 공간 보정 한도는 `render_settings`와 같다. 기존 `export_encoded`와 원본 JPEG export의 출력 한도는 12MP다.
- `export_rgb16(settingsJson, maxEdge, lookJson)`은 긴 변 `maxEdge`와 12MP 안에서 보정·룩 적용한 sRGB U16 RGB를 반환한다. `width`와 `height`는 픽셀 단위이며 `take_samples()`는 패딩 없는 RGB 샘플 버퍼를 한 번 전달한다.
- 룩 JSON에는 등록된 내장 `id`와 0..100 정수 `strength`가 필요하다. 미등록 ID, 중복·추가 키, 소수 표기 수치를 거부한다. 룩 없이 내보낼 때는 빈 문자열을 전달하고, 프레임에서는 `apply_look` 호출을 생략한다.
- [동결 매니페스트](../../benchmarks/fixtures/golden-manifest.json)가 TS 원본과 테이블의 SHA-256을 고정한다. `assets/table-*.f32le` 여섯 개는 생성 테이블을 그대로 복사한 33³ RGB 테이블이다. R축이 가장 빠르고 채널마다 little-endian `f32`를 사용한다. 아래 첫 명령으로 원본과 생성 파일을 검증하고, `Write-Provenance.ps1`로 브리지 asset과 동결 해시를 대조한다. 두 번째 명령은 실제 제품 WASM의 RGBA8·RGB16·PNG16 픽셀을 같은 TS 룩과 비교한다.

```powershell
node --experimental-strip-types benchmarks/fixtures/generate.mjs --check
node --experimental-strip-types packages/lightcraft-bridge/tests/look-proof.mjs
```

v2의 추가 필드는 모두 생략 가능하지만 명시한 객체의 내부 필드는 모두 필수이며 null은 허용하지 않는다.

```ts
composition?: {
  rotation: 0 | 90 | 180 | 270; flipX: boolean; flipY: boolean;
  crop: { x0: number; y0: number; x1: number; y1: number };
};
treatment?: 'color' | 'bw';
grainSeed?: number; // u32, 생략 시 upstream 기본 seed
masks?: Array<{
  id: number; enabled: boolean; invert: boolean;
  shape: { kind: 'radial'; center: {x: number; y: number}; rx: number; ry: number; angle: number; feather: number }
    | { kind: 'linear'; start: {x: number; y: number}; end: {x: number; y: number} };
  adjust: { exposure: number; contrast: number; saturation: number; amount: number };
}>;
```

- **O 좌표**는 파일 EXIF 적용 후 사용자 `rotation`을 적용한 전체 이미지다. crop/마스크 점은 O의 0..1 정규 좌표이며 crop·flip 전 기준이다. 출력에서 flip을 역적용하고 crop을 거쳐 O로 매핑한다. 기존 TS 설정·출력 좌표를 자동 변환하지 않는다.
- crop 각 축은 O의 원본 치수에서 1pixel 이상이다. radial의 `rx/ry`는 O의 긴 변을 1로 삼은 반경이며 `0 < r <= 2`, 각 반경이 원본 1pixel 이상이어야 한다. angle은 도 단위 `-180..180`, feather는 `0..100`이다. linear의 시작/끝 거리는 O의 픽셀 거리로 1pixel 이상이다. 소수 정밀오차에 한해 `1e-7 pixel` 허용 오차를 둔다.
- masks는 최대 8개이며 u32 id가 중복되면 거부한다. exposure `-4..4 EV`, contrast/saturation `-100..100`, amount `0..200`이다. 마스크마다 Add component 하나와 `on_photo=true`를 사용하고 top-level invert만 적용한다. 비활성 마스크도 입력 검증을 생략하지 않는다. 이름·사진 경로·EXIF·임의 component는 받지 않는다.
- 앱의 `neutralNativeSettings`는 version/composition을 유지하고 색감·커브·마스크·treatment·grain을 중립화한다. `nativeColorRecipe`는 composition/masks를 제거한다. `setNativeControl`은 v2 ID를 사용할 때만 v2로 승격하며, 처음 설정은 v1이다. 기존 workspace/TS recipe의 자동 마이그레이션은 없다.

### 기존 노출 API

```js
import init, { LightCraftPhoto } from './pkg/lightcraft_bridge.js';

// HTTP(S)/Vite에서 실행. Worker에서도 import/init 후 같은 API를 사용한다.
await init();
const photo = new LightCraftPhoto(originalBytes); // Uint8Array; 원본은 변경하지 않음
try {
  const frame = photo.render(1, 1280, 960); // exposure EV, 출력 bounding box
  try {
    const width = frame.width;
    const height = frame.height;
    const rgba = frame.take_rgba(); // Uint8Array, 8-bit display sRGB RGBA
    // width/height/rgba를 기존 표시·프레임 경로로 넘긴다.
  } finally { frame.free(); }
} finally { photo.free(); }
```

- `photo.width/height`: EXIF 방향 적용 후 전체 원본 크기.
- `photo.source_width/source_height`: 파일에 저장된 원본 크기. EXIF 5~8에서도 바뀌지 않는다.
- `photo.exif_orientation`: 원본 EXIF 값. 방향은 원본 working image에 한 번 적용한다.
- `photo.render(exposure, maxWidth, maxHeight)`: `RenderedFrame` 반환. 노출은 유한한 **-5..5 EV**만 허용한다. bounding box에 비율을 맞추며 원본 엔진은 작은 사진을 확대할 수도 있다.
- `frame.width/height`, `frame.take_rgba()`: 바이트는 한 번만 꺼낸다. 두 번째 호출은 빈 배열. 이후 `frame.free()`로 wrapper를 해제한다.
- `photo.cache_bytes()`, `photo.clear_cache()`: 캐시 크기는 원본 working image를 제외한다.
- `photo.free()`: 원본 working image/캐시를 해제한다. **WASM 선형 메모리의 고수위는 줄지 않는다.** 메모리 반환이 필요하면 소유 Worker를 종료하고 새 Worker/module을 만든다. 이 브리지 자체는 Worker 수명/취소를 구현하지 않는다.

오류는 JS에서 throw된다. 투명 alpha가 하나라도 있으면 `to_working`의 흰색 합성 전에 명시 거부한다. Opaque alpha 채널이 있는 PNG는 허용한다. 원본 파일의 bytes/파일을 수정하거나 외부로 보내는 동작은 없다. 모델 다운로드·클라우드 기능도 없다.

## 검증 범위와 메모리

입력 제한: JPEG/PNG 64MiB, 제한 TIFF 20MiB, 디코드 **1,200만 화소**. 로드 시 전체 해상도로 alpha를 검사한다. 새 API의 출력 box 변 제한과 fit 후 출력 면적 제한은 위 계약을 따른다. JS→WASM byte 복사 전에 호출자도 파일 크기를 확인해야 한다. 이 제한이 모바일 메모리 안전성을 보증하지 않는다.

실행 검증:

- 기존 native Rust 통합 검사 4개: JPG/PNG 원본 불변, 0/+1 EV, 단일 alpha 0/254 거부, JPG/PNG EXIF 1~8 픽셀 순서, 캐시 왕복/해제, 잘못된 입력/요청.
- 생성된 **실제 WASM**의 Node 검사: 같은 원본/노출/투명도/방향/캐시 경로.
- 제공된 `work/qa/original-12mp.png`(4000×3000) 및 `apps/editor/tests/fixtures/capture-metadata.png`: 원본 SHA256 보존, 1280×960 0/+1 EV 및 전체 크기 렌더. 12MP 중앙은 0 EV `[128,155,171,255]`, +1 EV `[176,212,233,255]`.

한 번의 Windows Node 실행에서 12MP load 뒤 WASM memory 386,138,112 bytes, 전체 크기 렌더 뒤 626,262,016 bytes, process RSS 약 744 MB를 관측했다. 이는 최고 사용량 전체 측정이나 브라우저·Android 성능 보증이 아니다. `free()` 뒤에도 WASM memory 크기는 유지됐다. 중간 단계는 `work/engine-research/*proof.log`, 빌드는 `bridge-build.log`에 기록했다.

이 패키지의 자동 검사는 브리지와 Node 범위다. 후속 React 브라우저·Worker 재생성·프레임 합성 검증은 통합 검증 기록에 있다. Android 실기기와 대표 실제 사진의 ICC/화질/성능 비교는 미완료이며, 기존 TS 기본 엔진은 교체하지 않았다. Node의 typeless ES module 경고와 증분 cache의 hardlink→copy 경고는 검사 통과에 영향을 주지 않았다.

2차 계약 검사는 `tests/stage2.rs`와 실제 WASM의 `tests/stage2-proof.mjs`다. schema 일치 unit 검사, 구 API와 새 기본/노출의 바이트 일치, light/WB/color/HSL/detail/NR/effects 및 RGB curve의 변화·원복, 잘못된 요청 뒤 정상 동작, ICC matrix/P3/CMS 처리와 broken ICC/CMYK/미지원 TIFF/RAW 거부를 확인한다. 64×32 U16 PNG는 IHDR 16bit, 2,048개 고유 샘플 및 257배수가 아닌 샘플, 새 sRGB ICC와 재디코드 상태를 검사한다. `tests/precision-proof.mjs`의 4,096단계 암부/+5EV 기존 proof도 Build.ps1에 포함한다. fixture와 보고서는 위 실행별 경로를 사용하며 과거 연구 증거를 덮어쓰지 않는다. 테스트는 외부 사진이나 대규모 다운로드를 요구하지 않는다.

추가 v2 검사는 `tests/stage3.rs`, `tests/stage3-proof.mjs`와 TS/Rust 공통 `tests/settings-cases.json`을 사용한다. 비대칭 RGB16 합성 입력에서 crop+4회전×4flip 조합, radial/linear의 같은 O 영역 적용(U8/U16), v1 픽셀 동일성, BW/grading/vignette/seeded grain의 효과·왕복, 244개 정적/3개 원본 치수 기반 거부, square box/no-upscale/4MP clamp를 native 및 실제 WASM으로 확인한다. 원본 바이트와 cache 오류 복구도 검사한다. 자세한 결과는 [VALIDATION-V2.md](VALIDATION-V2.md)에 있다.

메모리는 **1024×768** 합성 preview(`work/engine-research/stage2-memory.json`)와 별도의 fresh Node 과정에서 **12MP 합성 원본+8개 마스크**로 측정했다. 후자는 preview `1280×1280`, deep `2000×2000`이며 WASM memory는 load/preview 327,614,464 bytes, deep 후 431,947,776 bytes였다. RSS는 deep 후 519,208,960 bytes, preview 약545ms/deep 약1,885ms였다. 결과는 `work/engine-research/composition-v2-memory.json`이며 `node packages/lightcraft-bridge/tests/stage3-memory.mjs`로 별도 재현한다. 이 관측점이 순간 최고 RSS나 Android 성능을 뜻하지 않는다. 12MP deep export·Android 실측은 수행하지 않았다. 캐시 해제와 WASM heap 반환은 다르다. source bytes는 그대로 보존하고 output bytes를 별도로 반환한다.

## 라이선스

[NOTICE](NOTICE), [dependency-sources.json](dependency-sources.json), `licenses/`를 함께 보존한다. 전체 앱의 공개/배포 정책이나 법률 검토를 대신하는 문서가 아니다.
