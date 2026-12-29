# 제한된 TIFF16 bridge 검증

상태: **bridge 구현·native/실제 WASM 검증 완료**. 2026-11-05. UI 제품 활성화·원본/working 분리·workspace3 결정 및 Windows E2E는 main 소유다. 앱·workspace 파일을 수정하거나 활성화하지 않았다. 커밋·재위임·다운로드·설치도 하지 않았다.

고정 엔진: `ae7ac42a109e3a18481c916d55516ed60535e49f`. 기존 공개 `LightCraftPhoto.new`, getter, render/render_settings/export_png16 API를 유지한다. runtime dependency 추가는 없고, fixture 압축 생성용 `tiff = =0.11.3` dev dependency만 기존 lock/cache에서 직접 참조했다.

## 허용 계약

`src/tiff_input.rs`의 비공개 raw reader가 generic decode 전에 검사한다. 관대한 TIFF tree parser의 성공 여부로 허용하지 않는다.

- classic TIFF LE/BE, 첫 main IFD 하나, RGB unsigned16/3채널, chunky strips. 원본 최대 **20×1024×1024 bytes / 12,000,000 pixels**. JPEG/PNG의 기존64MiB/12MP 경로와 유효 결과는 보존한다.
- IFD entry 1..128개, ID 엄격한 오름차순, 중복 금지, table/next pointer 완전성, 모든 entry의 알려진 field type·양수 count·checked span을 검사한다. tag value 길이 계산은 u64와 checked address 변환을 사용한다. 정렬되지 않은 파일은 자동 정렬하지 않고 거부한다.
- width/height(256/257)는 SHORT/LONG 단일 양수. BitsPerSample258은 SHORT[16,16,16], Photometric262는 SHORT2, SamplesPerPixel277은 SHORT3이다. 필수 태그 누락은 의미를 설명하는 한국어 오류다.
- Orientation274는 SHORT 단일1..8, 생략 시1. PlanarConfiguration284는 SHORT1, 생략 시1. Predictor317은 SHORT이며 생략 시1. SampleFormat339는 생략 또는 SHORT[1,1,1]만 허용한다. scalar1, mixed signed/float, half-float도 허용하지 않는다.
- RowsPerStrip278은 SHORT/LONG 단일 양수. StripOffsets273/StripByteCounts279는 SHORT/LONG이며 `ceil(height/rows)`와 count가 같아야 한다. 최대65,536 strips다. 각 length는 양수이고 끝이 파일 내에 있어야 한다. strip끼리 또는 header/IFD/out-of-line tag value와 겹치면 거부한다. 비압축은 실제 행 수×width×6와 byte count가 정확히 같아야 한다. 압축 payload의 decode 실패도 정상 오류로 반환한다.
- NewSubfileType254는 없거나 LONG0, 구 SubfileType255는 없거나 SHORT1이어야 한다. PageNumber297은 거부한다.

실제 native 및 WASM에서 확인한 compression/predictor 허용표:

| compression | 저장 방식 | predictor |
| ---: | --- | --- |
| 1 | 무압축 | 1 |
| 5 | LZW | 1, 2 |
| 8 | ZIP/Deflate | 1, 2 |
| 32773 | PackBits | 1 |

무압축/PackBits의 predictor2, JPEG7, legacy Deflate32946 등 표 밖 조합은 거부한다. 사용자 toast에는 숫자 조합이나 tag ID를 나열하지 않고 저장 방식·원인·다시 저장할 방법을 설명한다.

## 명시적 제외와 메타데이터

**Exif/GPS/Interop의 별도 촬영정보 IFD를 가진 스캐너 TIFF는 이번 계약에서 거부한다.** single-main-IFD보다 좁은 제한이며 main 검토 후 그대로 유지했다. 새 metadata IFD parser나 선택 기능을 추가하지 않았다.

- next-main IFD, SubIFD330, Exif34665, GPS34853, Interop40965 포인터를 거부한다. 포인터가 가리키는 이미지를 자동 선택하지 않는다.
- BigTIFF, DNG/CFA/RAW marker, reduced/page/mask, 모든 alpha/ExtraSamples, gray/CMYK, 8bit/signed/float, tile/planar/JPEG 압축은 거부한다. CFA33421/33422와 DNG 관련50706..51199를 보수적으로 제외한다.
- TIFF TransferFunction301/WhitePoint318/PrimaryChromaticities319 같은 별도 색 해석, JPEG preview513/514, tile322..325, free-block288/289도 제외한다. TIFF의 모든 확장·vendor tag 의미를 해석한다는 뜻은 아니다. 그 밖의 직접 metadata는 field type/count/span만 검사하고 색 처리를 위한 설정으로 가져오지 않는다.
- IFD0 직접 Make/Model/DateTime ASCII를 가진 `camera-metadata.tif`를 생성했다. 값은 각각 `PhotoFrame Test Camera`, `Synthetic RGB16`, `2026:11:05 12:34:56`이다. **표준 ExifIFD DateTimeOriginal·노출 태그는 넣지 않았다.** 메타 추출의 browser E2E는 main 검증 범위이며 색 검증 판정과 분리한다.
- 원본 bytes는 읽기만 한다. 경로·사용자 문자열·GPS/XMP/원본 ICC를 native 설정이나 새 PNG에 자동 복사하지 않는다. export는 기존 새 sRGB ICC만 사용한다.

## ICC·full decode·방향 검증

ICC34675가 있으면 BYTE/UNDEFINED, positive count, 완전한 span이어야 한다. decode 후 **IccMatrixTrc 또는 IccCms**이고 실제 decoded.icc bytes가 선언 payload와 일치해야 한다. 선언된 ICC가 있는데 Untagged가 되면 거부한다. ICC가 없으면 origin=Untagged 및 icc=None이어야 하며 명시적 sRGB 가정이다. 존재하지 않는 SpaceOrigin::Icc를 사용하지 않는다.

`decode(max_size=None,max_pixels=12_000_000)` 후 Decoded.format/TIFF, image/source dimensions, bit_depth16/float=false, alpha/gray/CMYK 없음과 orientation을 raw descriptor와 대조한다. `to_working().into_oriented(...)` 한 번 뒤에도 oriented dimensions를 다시 대조한다. 원본 전체를 소유한 뒤 preview/deep에 기존 fit/cap을 적용한다.

근거:

- 현 bridge `src/tiff_input.rs`: raw admission 및 decoded crosscheck; `src/lib.rs`: 기존 생성자와의 연결.
- 고정 upstream `crates/codecs/src/tiff_codec.rs:17–35,90–104,162–179`: 첫 이미지 full read, metadata, decoder cap. `crates/codecs/src/convert.rs:269–309`: matrix/CMS/fallback 분류.
- upstream `crates/codecs/src/sniff.rs:123–132,167–217`의 RAW heuristic 누락을 대신해 raw marker/추가 IFD를 직접 거부한다. 기존 연구 `work/engine-research/tiff-contract.md`의 page/ICC 경계와 구별한다.

## 실제 완료 검사

최종 `Build.ps1`: **PASS**. 로그 `work/engine-research/tiff-build-final.log`.

- native unit4 + 기존 proof4 + stage2 6 + stage3 5 + TIFF 통합1 = **20개 테스트 통과**. TIFF 통합 안의 유효102/거부57개를 별도로 확인했다.
- 실제 생성 WASM: 기존 JPG/PNG/alpha/EXIF smoke, +5EV precision, stage2의132 invalid, v2의244+3 invalid 및 geometry/mask/U16 회귀 전부 통과했다.
- 새 TIFF 실제 WASM corpus: **102 valid / 57 invalid PASS**, `work/engine-research/tiff-wasm-result.json`. LE/BE × orientation8 × compression/predictor6의96개 정밀도 사례를 포함한다.
- sRGB matrix/TRC 및 무태그 sRGB fixture에서 TIFF raw 코드가 U16로 정확히 읽히며 30000/30001을 구별한다. linear/working에서도 구별한다. 방향 적용 후 전체 출력 U16 코드를 원본 좌표와 비교한 최대 차이는 native/WASM 모두 **0**이었다. IHDR16, >256 고유 샘플, 257배수가 아닌 코드, source SHA 불변, 새 sRGB ICC 및 재디코드 상태도 확인했다. 허용 오차 assertion은 최대2이며 실제 관측0이다.
- P3 ICC는 DisplayP3/IccMatrixTrc, 같은 RGB 값의 무태그 입력과 다른 render 결과를 확인했다. procedural CMS fixture는 Rec2020/IccCms로 처리하고 새 sRGB PNG를 만들었다. **CMS의 30000/30001은 원시 U16에선 다르지만 decode 후 같은 float가 될 수 있다.** 이 경로에 matrix의 인접-code 보존·오차0 주장을 적용하지 않는다. wide-gamut/CMS의 ΔE 정확성은 이번 검증 범위가 아니다.
- unsupported format/layout, 실제 reduced-preview-first + full image, 실제 next-main-IFD DNG, 실제 SubIFD DNG 및 BigTIFF DNG를 거부했다. 순서/중복/missing/잘린 table/overflow/strip count·길이·overlap/손상된 Deflate/ICC 타입·offset·payload·empty 등을 거부했다. 거부 뒤 새 정상 객체와 기존 TIFF v2 crop/flip/mask/export 왕복이 정상 동작했다.
- byte cap20MiB-1/20MiB 성공 및20MiB+1 거부. pixel cap12MP-1/12MP/12MP+1은 실제 admission에 쓰는 dimension 함수로 확인했다. 12MP 실제 압축 TIFF decode/preview/deep도 아래 fresh Node에서 성공했다. JPEG/PNG 기존 원본 bytes·API 결과를 바꾸지 않았다.
- `tiff = =0.11.3`은 이미 lock에 있던 registry crate다. audit93 dependencies/82 registry checksum을 확인했고 기존 license203개 파일의 bytes가 모두 같았다. 원본 `proof.rs`의 empty env guard, `precision-proof.mjs`, `compare-legacy.mts`도 보존했다.
- Write-Provenance 후 입력25개와 pkg4개 SHA를 원문과 대조했다. Git 필터를 통과한 source bytes도 동일하며 LF 정합성을 확인했다. JS/d.ts 공개 API bytes는 이전과 같고 WASM만 갱신됐다.

## 최종 pkg

WASM **2,785,254 bytes**.

SHA256 **`9e9818b1672a1195192458e3d449b02035529cb9149faf17f7e6209b6dbfd49c`**.

위 해시는 TIFF 통합 당시 산출물이다. 후속 DNG 실험의 기본 비활성 빌드를 정규 재생성하여 현재 해시는 변경되었고 기존 TIFF 회귀는 다시 통과했다. 최신 제품 산출물과 출처는 `build-provenance.json` 및 재개 문서를 따른다.

`pkg/SHA256SUMS`, `build-provenance.json`, `dependency-sources.json`을 갱신했다. runtime/public API 추가는 없다. main의 최종 재번들에는 이 SHA를 사용한다.

## 12MP RGB16 TIFF fresh Node — 한 번 실행

`node packages/lightcraft-bridge/tests/tiff-memory.mjs`. 4000×3000, RGB16, ZIP+predictor2, 264,023 bytes의 자체 생성 TIFF다. 입력20MiB/12MP 한도 안이며 사용자 사진이 아니다. 전체 원본 decode 후 3000×3000 crop을 preview1280×1280 / deep2000×2000으로 요청했다. 12MP deep export는 실행하지 않았다.

| 관측점 | WASM memory bytes | process RSS bytes | cache bytes |
| --- | ---: | ---: | ---: |
| load 후 | 362,151,936 | 427,499,520 | 0 |
| preview 후 | 362,151,936 | 428,404,736 | 45,875,200 |
| 4MP deep 후 | 422,510,592 | 488,828,928 | 0 |

load 약229ms, preview 약271ms, deep 약1,213ms, output PNG20,115,727 bytes. 원본 SHA256=`43b632e2e8f06ef7756155f71f5f5d2148de16e4d43acc1f2010505c924de373`가 유지됐다. OOM이나 재시도는 없었다. 결과 `work/engine-research/tiff-memory.json`/`.log`.

이 수치는 Windows Node의 **관측점**이다. 순간 최고 RSS, Android·브라우저 성능 또는 메모리 안전선이 아니다. 512MiB를 안전선으로 제시하지 않으며 Worker가 탭 OOM을 막는다고 보장하지 않는다. cache clear와 WASM 선형 메모리 반환은 다르다.

## Browser import fixture / 재현

`Build.ps1`이 `BRIDGE_TIFF_FIXTURE_DIR=<workspace>/work/engine-research/tiff-fixtures`를 설정한다. 새 native 생성 코드는 `tests/tiff.rs`/`tests/support/tiff_fixture.rs`이며 empty/nonabsolute 경로로 root fixture를 만들지 않는다. 다운로드나 probe의 기존 binary fixture에 의존하지 않는다.

- `work/engine-research/tiff-fixtures/camera-metadata.tif`: 작은 정상 sRGB TIFF + IFD0 Make/Model/DateTime.
- `.../le-o6-c8-p2.tif`, `.../be-o6-c8-p2.tif`: 90도 방향/LE·BE/ZIP+predictor2.
- `.../p3.tif`, `.../cms.tif`, `.../untagged.tif`, `.../icc-byte.tif`.
- `.../invalid-forbidden-34665.tif`: 추가 촬영정보 IFD 표시로 거부하는 UI 사례. 실제 스캐너 파일의 지원을 증명하는 fixture는 아니다.
- `.../invalid-icc-0.tif`, `.../invalid-actual-preview-first.tif` 등; 분류는 `manifest.json`에 있다.
- `.../memory12mp.tif`: 위 메모리 측정 전용 12MP 입력.

## 실패·미실행

최초 native 검사에서 ICC 타입 오류가 뒤의 strip overlap 오류로 먼저 표시돼 메시지 assertion1개가 실패했다(`tiff-native-first.log`). ICC 타입을 먼저 확인하도록 고친 뒤 통과했다. 이후 CMS fixture에 matrix와 같은 인접-code 구별 assertion을 잘못 적용해 한 번 실패했다. raw U16 보존과 CMS 변환 후 값을 분리하고 그 한계를 위에 기록한 뒤 최종 전체 검사에 통과했다. 미해결 실패는 없다. hardlink→copy 및 Node module-type 경고는 비치명적이다.

이 작업에서 Windows browser E2E/portable/workspace3/제품 활성화를 실행하거나 판정하지 않았다. main 검증과 구별한다. Android 실기기, 실제 스캐너 corpus, wide-gamut/CMS ΔE, 손상 TIFF 전수·fuzz, UI의 ExifIFD 미지원 안내는 별도 범위다. 일반 TIFF·RAW·모든 metadata·TIFF 네거티브 반전 지원 완료로 표시하지 않는다.
