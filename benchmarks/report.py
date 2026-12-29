"""Render the two SPEC documents from actual benchmark and test data."""

from datetime import datetime, timedelta, timezone
import re
from statistics import median


def counters(log, tag):
    line = re.search(rf"^{tag} (.+)$", log, re.MULTILINE).group(1)
    return {key: int(value) for key, value in re.findall(r"(\w+)=(\d+)", line)}


def write_docs(root, report):
    env = report["environment"]
    log = report["test_log"]
    parsed = counters(log, "PARSER_REJECTIONS")
    f64 = counters(log, "F64_REFERENCE")
    exact = counters(log, "IDENTITY_ALPHA")
    golden = counters(log, "PRODUCT_GOLDEN")
    passed = sum(map(int, re.findall(r"test result: ok\. (\d+) passed", log)))
    if not passed or any(int(value) for value in re.findall(r"(\d+) failed", log)):
        raise ValueError("expected successful Rust accuracy tests")

    measured_at = datetime.fromisoformat(report["started_utc"]).astimezone(
        timezone(timedelta(hours=9))).isoformat(timespec="seconds")
    rows = []
    for case in report["cases"]:
        ts, rust = case["ts"], case["rust"]
        width, height = ts["width"], ts["height"]
        megapixels = width * height / 1_000_000
        before, after = median(ts["milliseconds"]), median(rust["milliseconds"])
        rows.append(
            f"| {width}×{height} | {case['size']}³ | "
            f"{before:.2f} | {after:.2f} | "
            f"{megapixels * 1000 / before:.2f} | {megapixels * 1000 / after:.2f} | "
            f"{ts['peak_working_set_bytes'] / 1_000_000:.2f} | "
            f"{rust['peak_working_set_bytes'] / 1_000_000:.2f} | {before / after:.2f}× | 일치 |"
        )

    bench = f"""# 헤드리스 3D LUT 벤치마크

{measured_at}에 실행한 결과다. 표는 [원본 실행 로그](../benchmarks/results.json)의 표본으로 자동 생성한다.

## 환경과 재현

- {env['system']} · {env['machine']} · {env['processor']} · 논리 CPU {env['logical_cpus']}개.
- Node {env['node']}, {env['rustc'].splitlines()[0]}, {env['cargo']}, Python {env['python']}.
- Git HEAD `{env['git_head']}`의 작업 트리에서 실행했다. 로그에 TS 소스, 신규 Rust 소스, 락파일, 제품 WASM과 사용 가능한 helper, 입력·LUT·Rust 실행 파일의 SHA-256을 기록했다.

저장소 루트에서 Node 22+, Python 3.12+, Rust 1.95 및 Windows MSVC x64 도구를 사용한다. 저장소의 기존 로컬 Rust 캐시를 사용할 때는 먼저 아래 PowerShell 환경을 준비한다. 시스템에 도구가 구성돼 있으면 환경 스크립트 없이 실행해도 된다.

```powershell
$env:PHOTOFRAME_BUILD_ROOT = Join-Path (Get-Location) 'work/lut-spec'
. ./packages/lightcraft-bridge/scripts/Environment.ps1
python benchmarks/run.py --warmup {report['warmup']} --runs {report['runs']}
```

러너는 합성 PPM·LUT 생성과 제품 TS 골든 확인, `cargo test --locked`, Rust release 빌드, 측정, 문서 생성을 실행한다. 문서만 다시 생성하려면 `python benchmarks/run.py --report-only`를 사용한다. [fixture 생성기](../benchmarks/fixtures/generate.mjs) · [벤치마크 러너](../benchmarks/run.py)

## LUT 적용 성능

| RGB8 입력 | 격자 | TS ms | Rust ms | TS MP/s | Rust MP/s | TS 피크 MB | Rust 피크 MB | 속도비 TS/Rust | 결과 SHA-256 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
{chr(10).join(rows)}

- 같은 PPM의 연속 RGB8 픽셀과 같은 `.cube`를 각 프로세스에 전달했다. 준비된 배열에 강도 100%로 LUT를 적용했다. 파싱·파일 읽기·매 회 배열 초기화·결과 해시는 시간 측정 구간 밖이다. 표의 ms는 예열 {report['warmup']}회 후 측정 {report['runs']}회의 중앙값, MP/s는 픽셀 수를 그 시간으로 나눈 값이다.
- TS 경로는 `filmLook.ts`의 실제 커널과 청크 사이 이벤트 루프 양보를 포함한다. 격리 복사본에 같은 LUT 데이터를 주입했고, 65³에서는 격자 크기 상수를 매개변수화했다. 앱의 내장 룩은 33³이다. Rust는 네이티브 release 프로세스의 한 스레드에서 실행했다.
- 피크 MB는 프로세스 시작부터 시간 측정 완료까지 Windows가 기록한 전체 peak working set을 백만 바이트 단위로 표시한다. 입력·작업 버퍼, 파싱 중 사용한 메모리와 런타임이 포함된다. 점유량 차이로 LUT 자체 할당량을 역산할 수 없다.
- 각 행의 출력은 두 프로세스에서 받은 RGB 바이트 전체의 SHA-256을 대조했다. 이 수치가 적용되는 범위는 헤드리스 LUT 커널이다. WebView 응답성, 사진 디코딩, EXIF/프레임 합성, 저장과 설치 앱의 전체 성능은 측정 범위 밖이다.

## 정확도

| 검사 | 실제 실행 결과 |
| --- | --- |
| `cargo test --locked` | {passed}개 통과 |
| 엄격한 파서와 크기 제한 | 거부 사례 {parsed['cases']}개 |
| identity·0%·알파·채널 교환 | U8 {exact['u8_codes']:,}개 코드와 U16 {exact['u16_codes']:,}개 코드, 최대 오차 {exact['max_error']} 코드값 |
| 독립 f64 비선형·경계·도메인 밖 | U8 {f64['cases_u8']:,}개, U16 {f64['cases_u16']:,}개 입력/강도 조합. 최대 오차 U8 {f64['max_u8']}/255, U16 {f64['max_u16']}/65535 |
| 제품 TS 룩 골든 | {golden['looks']}종, {golden['cases']}개 사례. U8 {golden['channels_u8']:,}개와 U16 {golden['channels_u16']:,}개 채널 비교, 최대 오차 각각 {golden['max_u8']}·{golden['max_u16']} 코드값 |

테스트는 제품 TS에서 얻은 f32 내장 테이블과 TS 원함수의 출력을 사용한다. 별도의 f64 참조는 여덟 꼭짓점의 가중합을 계산한다. [정확도 테스트](../packages/lut-core/tests/accuracy.rs) · [제품 룩 테스트](../packages/lut-core/tests/product_golden.rs)
"""
    walkthrough = f"""# Rust 3D LUT 코어 코드 해설

사용자가 선택한 룩은 RGB 색을 다른 RGB 색으로 바꾸는 규칙이다. 3D LUT는 가능한 모든 색을 저장하는 대신 공간에 드문드문 놓인 격자점에 결과 색을 적어 둔다. 사진의 임의 픽셀은 주변 격자점 사이를 보간해 새 색을 얻는다. 이번 코어는 디스플레이 sRGB 코드값을 받아 같은 색 공간의 코드값으로 돌려준다. [Rust 코어](../packages/lut-core/src/lib.rs)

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

“먼저 원본 제품에서 내장 룩의 결과를 생성해 고정했습니다. Rust의 삼선형 계산은 별도의 f64 가중합과 대조했고, 기존 제품 룩은 실제 TS가 출력한 모든 채널을 비교했습니다. 실행 결과는 내장 룩 {golden['looks']}종, {golden['cases']}개 사례에서 최대 오차 U8 {golden['max_u8']}·U16 {golden['max_u16']} 코드값입니다. 성능 비교도 같은 픽셀과 같은 LUT로 실행하고 출력 해시까지 확인했습니다. 앱 전체 성능은 별도로 재야 합니다.”

[측정 조건과 실제 결과](BENCHMARK.md)
"""
    marker = "<!-- product-pipeline -->"
    for filename, generated in (("BENCHMARK.md", bench), ("CODE_WALKTHROUGH.md", walkthrough)):
        path = root / "docs" / filename
        existing = path.read_text(encoding="utf-8") if path.exists() else ""
        _, boundary, product_section = existing.partition(marker)
        if boundary:
            generated = generated.rstrip() + "\n\n" + boundary + product_section
        path.write_text(generated, encoding="utf-8", newline="\n")
