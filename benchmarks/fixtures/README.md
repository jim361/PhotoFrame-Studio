# SPEC-0 룩 fixture

```powershell
node --experimental-strip-types benchmarks/fixtures/generate.mjs
node --experimental-strip-types benchmarks/fixtures/generate.mjs --check
```

기본 실행은 `golden-manifest.json`과 재생성한 결과가 일치할 때 `generated/`에 파일을 씁니다. `--check`는 같은 비교를 수행하고 `generated/`가 있으면 디스크 파일도 확인합니다. 골든을 의도적으로 갱신하려면 `--update-manifest`를 사용합니다.

- `golden-manifest.json`의 `schemaVersion`은 `1`입니다. `source`에는 저장소 기준 `path`와 TS 파일 원본 바이트의 `sha256`이 들어갑니다. `files`는 `generated/` 기준 상대 경로를 키로 사용하며 각 값에 `bytes`와 `sha256`이 들어갑니다.
- `generated/golden-cases.tsv`는 UTF-8/LF이며 열 순서는 `id`, `table`, `input`, `output`, `format`, `strength`입니다. 파일 열은 `generated/` 기준 상대 경로입니다. 강도는 `0`, `37`, `100`입니다.
- 입력과 출력은 헤더나 패딩 없이 RGB(A) 샘플을 픽셀 단위로 저장합니다. `rgb8`, `rgba8`은 채널당 U8, `rgb16`, `rgba16`은 채널당 U16LE입니다. `gradient-1.3mp.rgb8`은 같은 이름의 P6 PPM에서 헤더를 제외한 바이트입니다.
- 테이블은 헤더 없이 R 입력축이 가장 빠른 33³ 순서로 각 노드의 출력 RGB를 F32LE 3개로 저장합니다. 합성 `.cube`는 이와 같은 축 순서와 0–1 입력 도메인을 사용하며 33³와 65³에 같은 비선형 함수를 적용합니다.
- 골든 출력은 제품 `applyFilmLook`을 직접 호출해 생성합니다. 생성기는 33³ 벤치 복사본의 출력 바이트와 큰 입력에서의 청크 양보를 함께 확인합니다.
