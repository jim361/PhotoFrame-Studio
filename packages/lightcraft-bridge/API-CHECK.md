# 고정 API 확인 — 노출 및 독립 보정 계약

고정 SHA: `ae7ac42a109e3a18481c916d55516ed60535e49f`. 기존 작업실 UI와 연결하지 않는 독립 증명이다.

- JPEG/PNG는 기존 `lightcraft_codecs::sniff` 경로를 유지한다. classic RGB16 TIFF는 `src/tiff_input.rs`의 별도 raw preflight 후 허용한다. `decode(bytes, DecodeOptions { max_size: None, max_pixels })`는 원본 해상도로 읽고, alpha 평면은 `to_working` 호출 전에 검사한다. 원본을 축소하면 희미한 투명 픽셀을 놓칠 수 있으므로 로드 시 축소하지 않는다.
- `Decoded::orientation`은 아직 적용되지 않은 EXIF 1..8이다. `Orientation::from_exif`와 `Rgb32f::into_oriented`를 한 번만 적용한다. v1 pipeline의 설정 `orientation`은 기본 Normal을 유지한다. v2의 `composition.rotation`은 EXIF 적용 이후 별도로 적용하는 사용자 회전이다.
- `Decoded::to_working()`은 입력 ICC/primaries를 선형 Rec.2020 D65로 변환한다. 투명 입력이면 흰색에 합성하므로 alpha의 비유한 값 또는 1 미만 값이 하나라도 있으면 먼저 오류로 거부한다.
- `SourceInfo`: JPEG/PNG 및 허용된 일반 TIFF이므로 raw=false, 카메라 RAW 색 모델/렌즈/매트/톤 정보는 None. `native_long`은 실제 원본 source_width/source_height의 최댓값이다. 미리보기 요청 크기와 혼동하지 않는다.
- `Arc<Rgb32f>`와 `StageCache::default()`를 사진 객체가 소유하고, `render_cached(&Arc, &SourceInfo, &DevelopSettings, &RenderRequest, &StageCache)`를 호출한다. `StageCache::clear/bytes`도 공개되어 있다.
- `DevelopSettings::default()`는 현재 Process V2, profile `lc.color` amount=100, treatment Color, WB AsShot(6500/0), 전체 보정 0, crop 전체/기하 기본이다. JSON `{}`는 process 누락으로 V1이 될 수 있으므로 사용하지 않는다. JPG/PNG는 `for_raw()`를 호출하지 않는다: 기본 sharpen_amount, nr_luminance, nr_color가 모두 0이다. 마스크/스폿/AI/렌즈 보정은 기본 비활성이다.
- 기존 `render`는 이 기본 struct에서 `light.exposure`만 바꾼다. RAW filmic tone 대신 raw=false의 `ToneMap::display_hdr` 경로가 선택되며 중립 contrast/whites/blacks는 SDR white까지 identity 의도다. 그래도 원본 바이트 무변경과 렌더 픽셀 identity는 다르다. 디코딩/ICC→작업 공간, 방향 적용, 기하 재샘플링, scene-linear 및 색/출력 변환, gamut 처리, sRGB 인코딩/양자화, 히스토그램은 원본 엔진의 경로로 실행된다. 이미지/ICC/리샘플링 조건의 오차는 실제 테스트로 확인해야 한다.
- `RenderRequest::fit`은 Quality::Full, apply_crop=true, Overlay::None, sRGB/U8, proof/window/display=None이다. exposure는 -5..5 EV의 유한 값만 허용한다. 반환 RGBA는 `Vec<[u8;4]>::into_flattened()`로 평탄화하고 `take_rgba()`로 넘겨 추가 전체 복사를 줄인다.

소스 근거:

- https://github.com/storytold/lightcraft/blob/ae7ac42a109e3a18481c916d55516ed60535e49f/crates/codecs/src/lib.rs
- https://github.com/storytold/lightcraft/blob/ae7ac42a109e3a18481c916d55516ed60535e49f/crates/geom/src/lib.rs#L266
- https://github.com/storytold/lightcraft/blob/ae7ac42a109e3a18481c916d55516ed60535e49f/crates/develop/src/settings.rs
- https://github.com/storytold/lightcraft/blob/ae7ac42a109e3a18481c916d55516ed60535e49f/crates/pipeline/src/lib.rs#L546
- https://github.com/storytold/lightcraft/blob/ae7ac42a109e3a18481c916d55516ed60535e49f/crates/pipeline/src/finish.rs#L291

모든 직접 LightCraft 의존성은 git SHA 고정 및 default-features=false로 선언한다. 상위 workspace 내부의 의존성은 자체 기본 feature를 다시 활성화할 수 있으므로 실제 해석 그래프를 따로 검사한다. UI/engine/GPU/AI/fonts/segmentation crate는 직접 연결하지 않는다.

## 2차 계약의 확인 지점

- v1은 `control-schema.json`의 `minVersion:1` 47개 ID만 허용한다. v2는 추가 30개 ID를 허용한다. `src/settings.rs`가 원문 JSON을 자체 serde 구조와 Map visitor로 읽어 unknown/duplicate/null/범위 외 요청을 거부한다. `DevelopSettings::from_json/from_untrusted_json/merged`는 사용하지 않는다. upstream `controls::set` 호출 전에 범위를 검증하며 native test에서 schema의 min/max/default/step을 `controls::find` 및 Rust default와 대조한다. 근거는 고정 upstream `crates/develop/src/controls.rs:174–268`이다.
- `Decoded.space.origin`/named/bit_depth를 보관한다. `cmyk`, `SpaceOrigin::IccUnsupported|Naive`는 decode 직후 오류다. upstream fallback 구현은 `crates/codecs/src/convert.rs:269–349`; 원본의 embedded ICC를 그대로 복사했다는 표시와 적용 성공을 혼동하지 않는다.
- `RenderRequest.depth=OutputDepth::U16`, `space=OutputSpace::Srgb` → `Rendered.deep`의 `DeepSamples::U16` → `encode_png(EncodeImage, EncodeMeta)`를 사용한다. ICC는 `icc::write_named(NamedSpace::Srgb)`로 새로 만든다. 근거: `crates/pipeline/src/output.rs:319–345`, `crates/pipeline/src/finish.rs:330–365`, `crates/codecs/src/encode.rs:180–196`, `crates/codecs/src/icc.rs:204–205`.
- export의 2048side/fit 후 실제 4MP 한도와 원본 구도보다 확대하지 않는 처리는 브리지의 별도 제한이다. square box의 면적으로는 거부하지 않는다. export 전후 cache를 clear하며 모든 정상 `Result` 오류 경로에도 적용한다. abort/OOM은 일반 오류 복구로 취급하지 않는다. RAW 및 계약 밖 TIFF는 계속 거부한다. 제한 TIFF의 세부 검증은 [VALIDATION-TIFF.md](VALIDATION-TIFF.md)를 따른다.

## v2 구도·부분 보정 확인 지점

- `composition`은 `DevelopSettings.orientation`, `crop.geometry.rect`, `crop.flip_h/v`에만 매핑한다. upstream `crates/pipeline/src/geometry.rs:196–247`의 `native_size/fit/out_to_oriented/out_to_norm`을 사용하며 `native_output_size`로 출력 상한을 계산한다. O 좌표는 EXIF 및 사용자 회전 후, crop/flip 전의 전체 이미지다. U8/U16은 동일 geometry 경로다.
- 마스크는 `DevelopSettings.masks`의 `Mask` 하나당 `MaskComponent::Add` 하나로 제한한다. `on_photo=true`, component invert=false, top-level invert는 wire 값이다. radial/linear 외 shape와 경로·사용자 이름·브러시·모델 데이터는 받지 않는다. `settings.rs`에서 정적 수치 및 원본 치수 기준 1pixel을 검증한다. 마스크 자체는 upstream evaluator로 실행하고 임의 JSON fallback을 사용하지 않는다.
- v1은 새 control뿐 아니라 `composition/masks/treatment/grainSeed`를 중립값으로 보내도 거부한다. 이전 노출 API는 그대로이며 새 size 정책은 `render_settings/export_png16`에만 적용한다. `tests/stage3.rs`와 실제 Node WASM이 원본 RGB16 좌표·독립 마스크 alpha 식으로 결과 영역을 대조한다. 호출자 UI 좌표 이동 및 workspace 수명 관리는 이 패키지 검사 밖이다.
