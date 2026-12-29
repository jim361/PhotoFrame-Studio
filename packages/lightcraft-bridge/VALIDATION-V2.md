# Native v2 보정 계약 검증

상태: 구현 및 bridge 범위 검증 완료. 2026-11-05. main의 앱 통합·최종 판단용 기록이며 기존 TS 작업실 결과를 native로 자동 변환하거나 엔진 동등성을 선언하지 않는다.

## 완료한 변경

- `control-schema.json`: 기존 47개 항목을 `minVersion:1`로 동결하고 BW 8 / grading 14 / vignette 5 / grain 3을 `minVersion:2`로 추가했다. 총 77개이며 pinned upstream `controls::find`의 min/max/default/step과 대조한다. vignette style은 upstream 기본값이다.
- `src/settings.rs`: v1/v2 자체 strict serde 계약. 새 composition/treatment/grainSeed/masks는 v2에서만 허용한다. 모든 nested 구조 필수 필드, unknown/duplicate/null/비유한 수치/범위 외/잘못된 enum/u32/oversize를 거부한다. source-aware crop/radius/linear의 1pixel 하한과 mask 8개/고유 id를 검사한다. upstream의 관대한 JSON fallback은 호출하지 않는다.
- `src/lib.rs`: 새 두 API의 box 각 변은 U8 1..4096 / U16 1..2048이다. 구도 기준 native 크기 상한 → 종횡비 fit → 실제 출력 12MP/4MP budget을 적용한다. square box 면적 자체를 거부하지 않는다. 기존 `render(exposure,w,h)` API와 valid 결과는 보존했다. U16 export는 성공·실패 모든 `Result` 경로에서 전후 cache를 비운다.
- `apps/editor/src/nativeSettings.ts`: `NativeComposition`, `NativeMask`, `NativeSettings(version:1|2 + optional fields)` export. v2 ID 사용 시 승격하며 초기값은 v1이다. main이 추가한 raw JSON parser를 유지하고 정수 필드의 소수/지수 표기 및 nested duplicate 거부를 보완했다. before helper는 version/composition 유지, color recipe helper는 composition/masks 제거다. 원본 치수 검증은 Rust가 담당한다.
- `tests/stage3.rs`, `stage3-proof.mjs`, `stage3-fixtures.mjs`, `settings-cases.json`: 절차 생성 fixture와 TS/native/실제 WASM의 공통 경계 사례. `stage3-memory.mjs`는 별도 fresh-process 선택 측정이다. `Build.ps1`에 작은 stage3 WASM proof를 추가했다. `Write-Provenance.ps1`의 입력 목록에 새 검증 소스를 포함했다.

## 실제 실행 결과

최종 `Build.ps1` 전체 실행: **PASS**. 로그 `work/engine-research/composition-v2-final-build.log`.

- native unit 2 + 기존 proof 4 + stage2 6 + stage3 5 = **17개 통과**.
- 실제 생성 WASM: 기존 JPG/PNG/alpha/EXIF smoke, 16bit 암부/+5EV precision, stage2, stage3 전부 통과했다. stage2의 기존 132개 invalid JSON을 유지했다. 미래 버전 거부는 이제 version 3으로 검사한다. 새 API의 square box 면적 거부 사례를 허용·fit 검증으로 교체했으며, 구 노출 API의 기존 면적 거부는 유지했다.
- 비대칭 96×64 RGB16 합성 입력: crop + 4회전 × flipX/flipY 4조합의 출력 원본 좌표를 직접 대조했다. U16 원본 코드 최대 허용 오차 2, U8 대 U16의 sRGB 8bit 환산 차이 최대 허용 1을 통과했다. neutral v2 필드/새 control 기본값은 기존 결과와 일치했다. v1의 서로 다른 유효 축소 box 6개 × EV 3개는 구 API와 크기·RGBA 바이트가 같았다.
- radial/linear 각 형태는 **모든 16개 구도 조합과 invert false/true**에서 독립 alpha 식으로 원본 O 영역을 대조했다. 충분한 weight 영역은 U8/U16 모두 변화하고, weight 0 영역은 두 depth 모두 불변이었다. disabled 왕복 및 cache clear 후 정상 렌더도 통과했다.
- 공통 corpus: 유효 6개, 정적 invalid 244개, 원본 치수 기준 invalid 3개. TS는 정적 경계만 검사하며 동적 3개는 Rust가 거부한다. native/WASM render와 export 양쪽에서 거부 후 정상 렌더·export cache=0을 확인했다. 정확히 1pixel인 crop/radius도 native에서 통과했다.
- BW/grading/vignette/grain 각각 관측 가능한 변화, grain seed 반복 출력 동일, 원본 바이트 불변을 확인했다. 출력 IHDR16, 고유 샘플 >256, 257배수가 아닌 코드, 새 sRGB ICC와 재디코드 `Srgb/IccMatrixTrc/16bit`를 확인했다. 기존 P3/matrix/CMS 및 broken ICC/CMYK/TIFF/RAW 거부도 비회귀 통과했다.
- square box: 2048×2048 원본의 U8 4096×4096 요청은 확대 없이 2048×2048, deep 2048×2048 요청은 2000×2000으로 반환했다. 0/side 초과는 양쪽 API 모두 거부했다.
- `node --experimental-strip-types --test apps/editor/tests/nativeSettings.test.ts`: **9개 통과**. `tsc -p apps/editor/tsconfig.json --noEmit`: **통과**. 다른 작업자의 UI/Worker 파일은 수정하지 않았다.
- `Audit-Dependencies.ps1`: 의존성 93개, registry checksum 82개 검증. 기존 `licenses/` 203개 파일의 SHA가 전부 유지됐다. Cargo.toml/lock, 기존 proof.rs의 empty env guard, compare-legacy.mts, precision-proof.mjs는 변경하지 않았다. 새 의존성·다운로드·설치가 없다.
- `Write-Provenance.ps1`: 입력 20개와 생성 pkg 4개 SHA 대조 통과. 입력 원문과 Git 필터를 통과한 바이트의 hash가 동일하다. 감사/provenance 스크립트가 생성하는 JSON과 SHA256SUMS도 UTF-8/LF로 고정하고 실제 재실행했다. 재생성 후 라이선스 203개 및 모든 hash/Git 바이트 일치를 재확인했다. 새 WASM **2,748,480 bytes**, SHA256 **`c198982cc43493c9730fec02cc95e33dcbe3ed32ef92d31afcbe212e14ddd7b7`**.
- fixture 출력은 nonempty absolute `BRIDGE_PROOF_FIXTURE_DIR`의 `work/engine-research/fixtures`에만 생성했다. workspace root의 opaque/orientation/transparent fixture는 현재 없다. 이번 구현에서 root 파일을 이동하거나 타인 원본을 건드리지 않았다.

## 12MP 원본·8개 마스크 메모리

fresh Node + 최종과 같은 WASM 바이트, RGB8 합성 4000×3000 원본, crop 후 3000×3000, 활성 radial/linear 각 4개. 사용자 사진은 사용하지 않았다. preview는 1280 square, deep는 2048 square 요청이 2000×2000으로 fit됐다. **12MP deep export는 실행하지 않았다.**

| 관측점 | WASM memory bytes | process RSS bytes | cache bytes |
| --- | ---: | ---: | ---: |
| load | 327,614,464 | 396,312,576 | 0 |
| preview 후 | 327,614,464 | 397,586,432 | 45,875,200 |
| clear 후 | 327,614,464 | 397,590,528 | 0 |
| 4MP deep 후 | 431,947,776 | 519,208,960 | 0 |

decode 약119ms, preview 약545ms, deep 약1,885ms, PNG 17,282,738 bytes. OOM/실행 실패는 없었다. 원본 SHA 불변. 이는 Windows Node 한 번의 관측이며 순간 최고 RSS·기기별 속도·Android 안전성 보장이 아니다. WASM heap 고수위는 clear/free로 줄어들지 않는다. 기록: `work/engine-research/composition-v2-memory.json`, `.log`.

## 실패·미실행·남은 경계

- 새 stage3 테스트 초안에서 Rust 소수 리터럴을 `.5`로 작성해 한 번 컴파일 실패했다. `0.5` 등으로 고친 뒤 native 및 최종 전체 검사를 통과했다. 기능 실패나 미해결 실패는 없다.
- 로컬 Rust toolchain에 `rustfmt` component가 없어 자동 포맷 명령은 실행하지 못했다. 설치하지 않았다. 실행 검증에는 영향이 없다. 기존 incremental hardlink→copy 및 Node module type 경고는 비치명적이었다.
- 브라우저의 새 v2 UI/Worker 연결, 원본 전환/저장 수명, deep Worker의 2048 square 전환은 main 및 해당 소유자의 검증 범위다. 최종 pkg는 이 전환과 재번들에 사용할 수 있다. `photo.width/height`는 EXIF 적용 전체 원본이며, composition 이후 실제 출력 크기와 구별해야 한다.
- Android 실기기·실제 사진의 화질/성능·극단 crop/모든 보정 조합의 시각 품질·OOM 복구는 미검증이다. TIFF/RAW, alpha 합성, 임의 profile/path는 계속 거부한다. 기존 TS 설정의 자동 변환과 workspace 마이그레이션은 구현하지 않았다.
