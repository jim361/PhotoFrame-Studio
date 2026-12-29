# 0.1.25 네거티브 반전 실험

Rust 명령에 필름 스캐너의 선형 투과율과 양 끝의 기준점을 입력하면 16비트 sRGB 양화 PNG를 만든다. PNG가 기존 가져오기 상한인 20MiB 이하면 Windows 작업실에서 열어 프레임과 룩을 적용하거나 `.photoframe`으로 저장할 수 있다. 작업 파일에는 가져온 양화가 들어간다. 미반전 TIFF와 반전 기준점은 원본 옆에 별도로 보관한다.

## 입력과 변환

- 일반 TIFF 한 장, 부호 없는 RGB 16비트, RGB 채널이 픽셀별로 연속인 배열, 왼쪽 위가 원점인 방향을 받는다. 비압축과 Deflate를 읽는다. 한 변은 8,192px, 전체는 1,000만 화소, 파일은 64MiB가 상한이다.
- 스캔 시 RGB가 sRGB 원색을 기준으로 하고 코드값이 빛의 투과율에 선형 비례하는지 확인한다. TIFF 헤더의 16비트 표시는 선형성을 입증하지 못한다. ICC·색변환 태그·알파·복수 이미지·DNG를 거부한다.
- `BASE`에는 같은 스캔의 노광되지 않은 필름 베이스, `DENSE`에는 양화에서 밝게 만들 고밀도 기준의 R·G·B 코드값을 넣는다. 각 채널에서 `0 < DENSE < BASE`여야 한다. TIFF 원본은 읽기 전용으로 열며, 새 PNG를 완성한 뒤 대상 이름으로 공개한다. 대상이 이미 있으면 실패한다.

채널별로 `ln(BASE / code) / ln(BASE / DENSE)`를 계산하고 0부터 1까지로 제한한다. 필름 베이스의 채널 차이는 여기에서 기준점에 반영된다. 세 채널의 로그 밀도 범위를 평균하여 공통 노출 범위 `S`를 만든 뒤, 정규화한 밀도 `d`를 `expm1(d * S) / expm1(S)`로 선형 밝기로 바꾼다. 이 단계에서 같은 상대 밀도는 같은 밝기에 대응한다. sRGB 전달 함수를 적용해 16비트 PNG로 기록한다. 전체 이미지에는 채널별 코드값 표를 조회하며, PNG용 바이트는 한 행씩 변환한다. [Rust 코드](../packages/negative-scan/src/lib.rs) · [필름 베이스와 선형 스캔을 설명한 darktable 문서](https://docs.darktable.org/usermanual/4.0/en/module-reference/processing-modules/negadoctor/)

다음 명령의 코드값은 아래 BlueNeg 시험 샘플에만 해당한다.

```powershell
cargo test --locked --manifest-path packages/negative-scan/Cargo.toml -- --nocapture
cargo run --release --locked --manifest-path packages/negative-scan/Cargo.toml -- --linear-srgb linear-negative.tif positive.png 12119,10153,8829 1701,792,3819
```

## BlueNeg 동일 프레임 비교

연구팀의 blue-intact 프레임 `19960812D-14-las-vegas`의 메타데이터는 필름을 **Fuji NPH400**으로 식별한다. 공개 DNG의 LinearRaw RGB 디렉터리에 든 세 채널을 읽고 적외선 디렉터리는 제외했다. 전달된 RGB 배열은 정수 16비트였고 상위 디렉터리 색행렬은 XYZ에서 sRGB 원색으로의 행렬과 같은 방향이었다. 이를 실험에서 선형 sRGB 기저로 가정하고, RGB를 면적 보간으로 축소해 테스트 TIFF를 만들었다. 동봉 ICC를 적용한 색관리 검증과 스캐너가 직접 기록한 TIFF의 검증은 별도 범위다. 2,526 × 1,704px로 먼저 변환한 PNG는 22,137,559바이트로 작업실에서 열리지 않았다. 동일 프레임을 2,020 × 1,363px로 다시 구성해 14,146,417바이트 PNG를 생성했다. [BlueNeg 논문](https://openaccess.thecvf.com/content/ICCV2025/papers/Liu_BlueNeg_A_35mm_Negative_Film_Dataset_for_Restoring_Channel-Heterogeneous_Deterioration_ICCV_2025_paper.pdf#page=4) · [데이터와 이용 조건](https://huggingface.co/datasets/ttgroup/blueneg-release/raw/main/LICENSE)

이 프레임에 미노광 필름 테두리가 없어 네거티브 내부의 채널별 99·1백분위를 대체 기준으로 썼다. 인화물은 공간 정렬 후 겹치는 영역에서 대조했다. 인화물 스캔의 RGB는 비교에서 표시 sRGB로 해석했다. 인화 공정과 스캐너의 색 보정이 포함된 참조이며, 하나의 장면에서 얻은 색차는 제품의 필름 색 재현 오차나 다른 스캐너의 예상 오차로 일반화할 수 없다. 측정상 인화물과 색·명암 차이가 커서 NPH400 전용 프로파일 도입은 보류했다. 아래 수치의 목적은 수식 구현의 정확도와 물리적 인화물에 대한 근사 수준을 구분하는 데 있다.

| 검증 항목 | 결과 |
|---|---:|
| 시험 TIFF | 2,020 × 1,363px |
| Rust와 독립 NumPy 계산 최대 오차 | 0 sRGB16 코드값 |
| 파일 읽기부터 PNG 저장까지, 1회 | 468.094ms |
| 인화물 정렬 특징점과 중앙 잔차 | 179개, 0.746px |
| 인화물과 비교한 겹침 영역 | 2,081,074픽셀 |
| 인화 스캔 RGB MAE, 8비트 코드값 환산 | 99.16 |
| 인화 스캔 PSNR | 7.60dB |
| 인화 스캔 ΔE76 중앙값 / p95 | 45.29 / 59.65 |

[실행 결과와 원본·양화 SHA-256](../benchmarks/negative-scan/blueneg-windows-results.json) · [검증 소스](../benchmarks/negative-scan/verify_blueneg.py)

동일 Windows 실험의 합성 중성 램프 1,027픽셀은 단조성, 끝점, 정수 입력의 양자화 범위를 확인했다. RGB16 양화에서 역산한 선형 밝기와 독립 계산의 최대 차이는 선형 16비트 간격으로 환산해 1.123칸이었다. 역전 기준점, 출력 덮어쓰기, 잘못된 전송 태그·방향·깊이·복수 이미지 거부를 포함한 Rust 테스트 3개를 통과했다. [회귀 테스트](../packages/negative-scan/tests/conversion.rs)

### 재현

공개 [BlueNeg DNG](https://huggingface.co/datasets/ttgroup/blueneg-release/resolve/b038a1a/negative-16bit/blue-intact/19960812D-14-las-vegas.dng)와 [같은 프레임의 인화 TIFF](https://huggingface.co/datasets/ttgroup/blueneg-release/resolve/b038a1a/printed-16bit/blue-intact/19960812D-14-las-vegas.tif)를 `work/` 아래 로컬 폴더에 받는다. 배포된 원본과 파생 이미지의 표기는 **Copyrighted by Tien-Tsin Wong**이다. Rust 실행 파일과 검증 도구를 준비하고 아래 네 인자로 실행한다. 출력 디렉터리는 새 경로를 넘긴다.

```powershell
cargo build --release --locked --manifest-path packages/negative-scan/Cargo.toml
python -m pip install numpy==2.2.6 tifffile==2025.5.10 opencv-python-headless==4.12.0.88
python benchmarks/negative-scan/verify_blueneg.py <Rust-exe> <negative.dng> <print.tif> <new-directory>
```

### Windows 작업실 왕복

Windows 0.1.25 검증 실행 파일과 WebView2 `158.0.4370.61`에서 위 16비트 양화를 사진으로 열고 `.photoframe`으로 저장했다. 가져올 때 사용한 PNG의 임시 사본을 삭제하고 새 WebView2 프로필에서 작업 파일만 열었다. 원본 크기 2,020 × 1,363px, 16비트 PNG 내보내기 두 파일의 SHA-256은 `f6ca96c6bf5ab7f0180401e4df39f080393f9ff665c384fa411dc57fbdb0389e`로 일치했다. [작업 파일과 내보내기 SHA-256](../benchmarks/negative-scan/windows-roundtrip-results.json)

같은 검증은 `tools/desktop/Build.ps1 -Mode pipeline`으로 만든 Windows 실행 파일과 변환된 PNG 경로를 다음 도구에 넘겨 재현한다. Windows 작업실과 격리된 테스트 데이터 디렉터리를 사용한다. [Windows 검증 러너](../benchmarks/negative-scan/windows-roundtrip.mjs) · [기존 작업 호환성](BENCHMARK.md#0124--0125-windows-출력-호환성)

```powershell
node benchmarks/negative-scan/windows-roundtrip.mjs <pipeline-exe> <converted-positive.png>
```
