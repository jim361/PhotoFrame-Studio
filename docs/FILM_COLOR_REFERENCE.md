# 실물 필름 결과와 색 대조

45종 번들 LUT 가운데 공개 자료로 색을 대조한 사례와 보류한 실험을 기록한다. 룩마다 적용한 조리법과 제조사·연구 출처는 카탈로그에서 찾을 수 있다. 장면별 입력, 해시와 패치 수치를 보존했으며, 색차는 해당 공개본의 표시색이 얼마나 가까운지 보여 준다. [룩별 조리법과 출처](FILM_LUT_CATALOG.md#조리법) · [색 대조 결과 JSON](../benchmarks/film-color-reference-results.json)

## 어떤 자료를 비교했나

| 기준 자료 | 찾을 수 있는 비교 | 결과가 적용되는 범위 |
| --- | --- | --- |
| 제조사 기술 문서와 공정 도판 | [Switch Azure의 7개 패치](#harman-switch-azure의-빨강과-파랑-교환) · [Bleach Bypass](#bleach-bypass-현상-도판) · [E-6 교차 현상](#교차-현상의-방향과-강도-대조) · [VERITA와 250D 농도](#kodak-verita-200d의-표준-현상-농도-곡선) | PDF 렌더의 표시색이나 문서에 기록된 현상·측정 조건. 네거티브 농도 곡선은 디지털 표시색과 단위가 다르다. |
| 연구 보고서와 색표 | [FILM2PAINT의 Velvia·Kodachrome](#컬러-리버설의-공개-도판-대조) · [Fujifilm의 ASTIA 인물](#fujichrome-astia-100f의-인물-색-대조) · [EPFL 가시광·근적외선](#가시-rgb-흑백과-근적외선-촬영-비교) | 논문의 촬영·도판 조건과 선택한 영역. 가시 RGB만으로 근적외선 반사율을 얻을 수 없다. |
| 실물 스캔과 인화 | [500T·2383](#500t와-2383-인화-룩) · [CineStill 800T](#cinestill-800t-스캔-원본과-비교) · [instax·SX-70](#즉석-필름의-동일-피사체-비교) · [Provia](#provia-100f의-실물-스캔과-dxo-대조) · [Superia](#superia-200의-dxo-인물과-실물-스튜디오-대조) · [Portra 160NC](#단종-kodak-portra-160nc-색표와-별도-사진-대조) · [RED 125](#harman-red-125의-노출과-스캔-대조) · [Sun-kissed](#sun-kissed의-명부와-중성-계조-수정) | 같은 피사체의 대응 패치. 별도 노출, 현상, 스캐너, 스캔 보정 및 웹 변환의 영향이 함께 들어갈 수 있다. |
| 상용·공개 소프트웨어 룩 | [FilmMatch](#기존-룩과-첫-후보) · [DxO FilmPack](#tri-x-400-후보와-dxo-filmpack-화면-비교) · [DxO PhotoLab](#dxo-photolab-컬러-룩과-같은-입력-대조) · [RawPedia Hald](#rawtherapee-공개-컬렉션과의-대조) · [darktable 스타일](#ferrania-p30-mkii와-film-washi-e의-흑백-대조) · [2색 인화 공개본](#초기-영화-2색-인화와-상용-도판-대조) | 공개 렌더 또는 Hald의 색. FP-100C처럼 대응 스캔 자료가 없는 사례에서는 소프트웨어 출력끼리의 비교로 해석한다. |

근거가 엇갈리는 경우 장면별 결과를 함께 기록했다. Velvia는 ClarkVision 실물 풍경의 평균이 기본 3.95에서 2.99로 낮아졌지만, 다른 DxO 인물의 공개본에는 기본 출력이 더 가까웠다. Ektar의 명부 후보와 50D 후보는 별도 장면에서 기본 출력보다 일관되게 가까워지지 않아 실험에 남겼다. [Velvia 실물 풍경](#rawtherapee-공개-컬렉션과의-대조) · [DxO 인물](#dxo-photolab-컬러-룩과-같은-입력-대조) · [Ektar 후보](#ektar-100-명부-후보와-실물-스캔) · [ASC의 50D 자료](#asc의-kodak-5203-실촬영-자료)

## 계산과 재현

FilmMatch의 동일 장면에서는 디지털 Rec.709 변환본을 앱의 입력으로 사용하고 실물 필름·인화 웹본과 FilmMatch 적용본을 대조했다. PhotoFrameStudio는 기본 출력과 룩 적용 출력을 RGB8 PNG로 생성했다. 공개 JPEG에는 ICC가 없어 화면용 sRGB로 해석했다. 원본 RAW, 스캔 원본과 변환 설정은 공개본에서 확인할 수 없었다. [FilmMatch 비교 장면과 인화 공정](https://www.film-match.com/)

각 이미지에서 같은 색표 칸의 중심을 독립적으로 지정했다. 주요 차트는 한 패치마다 24×24 픽셀을 쓰고, 작은 색표와 인물은 기록된 더 좁은 영역을 쓴다. 컵에 가려진 2383 차트의 마지막 검정 칸과 소품에 가려진 Portra 정물의 아래 두 줄을 제외했다. 패치의 평균은 선형 RGB에서 구하고 D65 CIELAB로 변환해 CIEDE2000을 계산했다. 수식 구현은 Sharma 등의 34개 예제를 모두 소수 넷째 자리 허용 오차 안에서 재현했다. 최대 절대차는 0.00004950이었다. [공개 수식 예제](https://www.hajim.rochester.edu/ece/sites/gsharma/ciede2000/) · [로컬 색차 비교 도구](../tools/photo-quality/compare-film-patches.py)

입력 URL, SHA-256 및 패치 사각형은 장면별 매니페스트와 색 대조 결과 JSON에 기록한다. 원본 웹 이미지와 그 이미지를 담은 비교표는 작업 폴더에 두고 제품이나 저장소에 배포하지 않는다. 공개 원본은 바이트를 그대로 보관하고 실제 형식에 따라 `.jpg`나 `.webp` 확장자를 쓴다. 색을 비교하는 출력과 견본은 추가 압축 오차를 피하도록 `.png`로 저장한다. 제품의 JPEG와 PNG 저장 경로는 같은 사진으로 따로 검증한다.

장면별 원본 지문, 패치 수, 평균·중앙값·최대 색차와 감마 민감도는 한 JSON으로 묶었다. 평균 ΔE00는 패치 전체에서, 중앙값은 개별 패치 값의 중간에서 읽는다. 두 수치가 반대 방향으로 움직일 수 있으므로 장면별 결과도 함께 확인한다. 합성 회색 램프와 33³ 보간 오차는 LUT 자체의 계조와 수치 안정성 지표다. [색 대조 실행 결과](../benchmarks/film-color-reference-results.json) · [카탈로그 합성 검사](FILM_LUT_CATALOG.md#검증-결과)

```powershell
# 매니페스트의 URL에서 digital.jpg, reference.jpg, filmmatch.jpg를 준비한다.
$scene = 'work/film-expansion-20261204/filmmatch-5600'
node --experimental-strip-types benchmarks/fixtures/render-film-proof.mjs `
  "$scene/digital.jpg" "$scene/photo-frame" kodak-vision3-500t-v1
python tools/photo-quality/compare-film-patches.py `
  benchmarks/fixtures/film-reference/filmmatch-5600.json "$scene/comparison" --images $scene
```

비교 도구는 새 출력 디렉터리에 `color-comparison.png`와 `color-comparison.json`을 쓴다. JPEG나 PNG 입력을 받아 EXIF 방향을 적용하고 ICC가 있으면 sRGB로 변환한다. PNG16은 8비트 비교에서 제외한다. 실행 환경은 Windows x64, Node 22.23.2, Pillow 12.0.0, LittleCMS 2.17이다. [PNG 생성 러너](../benchmarks/fixtures/render-film-proof.mjs) · [5600 K 매니페스트](../benchmarks/fixtures/film-reference/filmmatch-5600.json)

## 기존 룩과 첫 후보

기존 룩은 100%로 적용했다. 표는 동일 장면의 필름 또는 인화 웹본을 기준으로 삼은 패치 평균 ΔE00이다. 낮을수록 해당 패치의 표시색과 가깝다. 500T 룩은 네거티브의 인상에서 착안했고 기준 자료에는 2383 인화 공정도 포함되어 있다.

| 장면 | 패치 수 | 기본 출력 | 기존 룩 | FilmMatch 공개본 |
| --- | ---: | ---: | ---: | ---: |
| 500T → 2383, 5600 K 차트 | 23 | 7.95 | 8.49 | 1.76 |
| Portra 400 정물 | 12 | 5.61 | 5.93 | 1.73 |

탐색용 두 차트의 디지털·실물 패치로 후보 계수를 계산했다. 밝기와 색차를 나타내는 다섯 기저의 계수를 릿지 회귀로 제한했다. FilmMatch가 적용된 이미지는 비교 열로만 사용했다. Portra 후보는 별도로 둔 인물 장면에서 평균 ΔE00가 기존 9.27에서 10.05로 커져 보류했다. [Portra 인물 매니페스트](../benchmarks/fixtures/film-reference/filmmatch-portra-portrait.json)

## 500T와 2383 인화 룩

첫 2383 후보에서는 저휘도 회색의 일부 채널이 33³ 격자 사이에서 역전됐다. 검정과 흰색 가까이에서 기준 출력을 섞고, 피부색 범위에서 원래 색의 비중을 높였다. 최종 표의 3200 K 세 조건은 이 수정 후 다시 측정했다. 인물 장면은 수정을 고정한 뒤 처음 열었다. 257개 중성 입력의 모든 채널이 증가했고, 직접 계산과 셀 중심 보간의 최대 차는 0.010702였다. 밝은 피부 합성 패치의 ΔE76은 8.93, 색상각 차이는 15.59°였다.

| 장면 | 패치 수 | 기본 출력 | 기존 500T | 새 500T·2383 인화 | FilmMatch 공개본 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3200 K | 23 | 8.42 | 9.10 | 3.45 | 1.36 |
| 3200 K, 두 스톱 부족 | 23 | 8.25 | 7.52 | 4.90 | 1.14 |
| 3200 K, 두 스톱 과다 | 23 | 10.47 | 10.61 | 4.69 | 0.96 |
| 별도 촬영일의 인물 | 26 | 6.65 | 7.39 | 6.57 | 4.02 |

인물 장면의 새 룩은 왼쪽 뺨에서 기존 28.14보다 낮은 25.35를 냈다. 왼쪽 뺨은 상용 공개본에서도 29.17로 편차가 컸다. 두 인물 웹 자료에서 표정·조명·프레이밍이 달라 얼굴 영역과 차트의 숫자를 함께 해석해야 한다. 참조 JPEG의 디코딩 가정만 감마 2.2 및 2.4의 거듭제곱으로 바꿔도 네 장면 모두에서 새 룩의 평균 색차가 기본 출력과 기존 룩보다 낮았다. [3200 K 사각형](../benchmarks/fixtures/film-reference/filmmatch-3200.json) · [인물 사각형](../benchmarks/fixtures/film-reference/filmmatch-cinema-portrait.json) · [공개 감마 민감도 측정 `gamma`](../benchmarks/film-color-reference-results.json) · [FilmMatch 참조](https://www.film-match.com/)

별도 제작사의 같은 세트에서 한 번 더 확인했다. Dehancer는 실물 16mm 500T를 촬영·스캔하고 2383 인화 변환을 소프트웨어에서 적용했다. 별도 테이크의 RED Epic Rec.709와 Dehancer 룩 화면도 제공한다. 세 화면에서 sRGB ICC가 확인됐고, 움직이는 인물을 피해서 램프·벽·소파·탁자 등 고정 영역 7개를 비교했다. 평균 ΔE00는 기본 10.60, 기존 500T 11.81, 새 인화 룩 9.84, Dehancer 공개본 2.87이었다. 새 인화 룩의 중앙값은 10.70으로 기본 출력 10.54보다 높았다. 이 비교는 디지털 인화된 화면 캡처의 해당 영역을 대상으로 하며, 자료는 로컬에서만 분석했다. [촬영·현상·스캔 과정](https://www.dehancer.com/learn/articles/dehancer-vs-16-mm-film) · [OmniScope 비교 화면](https://www.dehancer.com/learn/articles/dehancer-omniscope-practical-workflow) · [영역별 실행값](../benchmarks/film-color-reference-results.json)

같은 계산식의 학습 입력을 5600 K 한 장면에서 네 차트의 92패치로 늘리는 실험도 했다. 계수를 고정한 뒤 기존 비교용 인물 장면 두 곳에 적용했다. FilmMatch 인물의 평균은 6.57로 소수 둘째 자리에서 같고 중앙값은 4.71에서 5.31로 커졌다. Dehancer 영역의 평균은 9.84에서 11.80으로 커졌다. 추가 차트를 학습에 넣은 후보는 보류하고, 기존에 검증한 2383 룩을 유지했다.

2383 룩의 강도를 바꿔 기존 세 장면의 영역을 다시 측정했다. 각 칸은 평균 ΔE00 / 중앙값이다. 차트와 별도 인물·세트의 최저 평균이 서로 다른 강도에서 나왔고, 인물과 세트 각각에서 평균과 중앙값을 최소화한 지점도 달랐다. 제품 기본 강도를 유지했다. [강도별 비교 로그와 패치 수](../benchmarks/film-color-reference-results.json)

| 장면 | 0% | 25% | 50% | 75% | 100% |
| --- | ---: | ---: | ---: | ---: | ---: |
| FilmMatch 3200 K 차트 | 8.42 / 7.36 | 6.64 / 5.95 | 5.26 / 4.98 | 4.10 / 4.00 | 3.45 / 2.85 |
| FilmMatch 인물 | 6.65 / 5.04 | 6.14 / 5.18 | 6.00 / 5.26 | 6.09 / 4.89 | 6.57 / 4.71 |
| Dehancer 세트, 고정 영역 | 10.60 / 10.54 | 10.19 / 9.16 | 9.92 / 9.70 | 9.74 / 10.42 | 9.84 / 10.70 |

## CineStill 800T 스캔 원본과 비교

`800t-emulation` 연구 노트북이 대응을 기록한 Panasonic G81 `.RW2` 원본과 CineStill 800T 필름 스캔 `.TIF`를 두 쌍 확보했다. 두 TIFF는 5456×3649 RGB8이고 sRGB ICC가 들어 있다. RAW는 카메라 화이트밸런스와 기록된 선형 노출 배율을 적용해 sRGB로 현상했다. 현상 랩과 광원의 정보가 제한적이므로, 측정은 이 현상 조건과 두 장면에 대한 비교다. 파일은 작업 폴더에만 저장했다. [연구 코드와 원본 링크](https://github.com/cs-413-cinestill/800t-emulation) · [대응 프레임과 패치 위치](https://github.com/cs-413-cinestill/800t-emulation/blob/main/color_transfer_calculator.ipynb)

| CineStill 800T 스캔 기준 평균 ΔE00 | 패치 수 | 기본 출력 | 새 CineStill 800T 룩 | 기존 VISION3 500T 룩 |
| --- | ---: | ---: | ---: | ---: |
| 역광 투과 차트 TE226 | 45 | 12.00 | 12.05 | 11.87 |
| 청색 조명을 쓴 종이 차트 | 24 | 13.45 | 13.19 | 12.14 |

새 CineStill 룩의 푸른 기는 실제 스캔에 대한 평균 색차를 두 장면에서 일관되게 줄이지 않았다. 이 룩의 제품 설명은 저조도 텅스텐에서 착안한 색 표현에 한정한다. 준비 도구는 연구팀이 지정한 차트의 네 점을 사용해 각 이미지에서 중심 사각형을 잡는다. RAW와 TIFF를 유지하고, 패치 대조에는 PNG를 사용했다. [원본 쌍 준비 도구](../tools/photo-quality/prepare-cinestill-reference.py)

같은 디렉터리에 RAW, TIFF, 대응하는 `.ccr` 두 파일을 둔다. 준비 도구는 원본 SHA-256, 차트 좌표, RAW 현상 옵션과 결과 비교 매니페스트를 기록한다. 실제 실행에 사용한 rawpy는 0.28.0이다. [연구팀 원본 다운로드](https://drive.google.com/drive/folders/1o8s59JwpYBfTTskVF3c7DCLGVQAuGsFa) · [차트 위치 파일](https://github.com/cs-413-cinestill/800t-emulation/tree/main/color_transfer_data/patches)

```powershell
$source = 'work/film-expansion-20261204/800t-reference'
$run = "$source/te226-replay"
python tools/photo-quality/prepare-cinestill-reference.py $source $run te226
node --experimental-strip-types benchmarks/fixtures/render-film-proof.mjs `
  "$run/digital.png" "$run/proof" cinestill-800t-v1 kodak-vision3-500t-v1
python tools/photo-quality/compare-film-patches.py "$run/chart.json" "$run/comparison"
```

TE226의 45패치로 계산한 별도 스캔 후보를 고정한 뒤, 다른 조명의 종이 차트 세 장면에서 확인했다. 후보는 세 장면 모두에서 현재 제품의 800T 룩보다 평균 색차가 커서 보류했다. 부드러운 곡선이라는 제약을 두어도 한 장면의 카메라 현상과 실물 스캔 관계를 다른 조명에 그대로 적용하기는 어려웠다.

| 별도 종이 차트 | 패치 수 | 기본 출력 | 현재 800T | 스캔 후보 |
| --- | ---: | ---: | ---: | ---: |
| 2 | 24 | 11.37 | 9.66 | 10.87 |
| 3 | 24 | 15.96 | 12.31 | 22.10 |
| 4 | 24 | 17.21 | 15.78 | 22.89 |

후보 계수를 유지하고 RAW 현상의 화이트밸런스만 TE226 촬영의 계수로 맞췄다. 같은 세 장면에서 평균 ΔE00는 기본 출력 → 스캔 후보 순으로 12.33 → 9.52, 12.01 → 10.26, 20.13 → 14.48이었다. 일반 sRGB 사진은 이미 각 카메라 또는 편집기의 화이트밸런스를 거친다. 이 후보의 개선은 현상 조건을 고정한 연구 실행에 한정되어 있어 제품의 범용 선택지는 기존 800T 룩으로 유지했다. [고정 화이트밸런스 결과](../benchmarks/film-color-reference-results.json)

FilmConvert Nitrate도 필름을 고르기 전에 카메라 기종과 영상 프로파일을 지정한다. 현상 조건을 모르는 일반 JPG·PNG에 바로 적용하는 창작 LUT와, 입력 프로파일이 고정된 스캔 후보의 검증값은 각각의 입력 조건에서 읽어야 한다. [FilmConvert Nitrate 카메라 설정](https://www.filmconvert.com/tutorials?Product=nitrate)

실물 필름과 디지털 원본의 대응을 검증하려면 조명과 노출이 기록된 병행 RAW 촬영, 고정 현상·스캔, 별도 검증 프레임이 필요하다. 오픈소스 M-Film은 같은 타깃과 독립 프레임 분할을 명시한다. CineStill 800T 짝 촬영 연구는 시차를 포함하는 영상 정렬 문제를 보여 준다. 두 곳 모두 이번 실행에 투입할 실제 공개 데이터는 확인되지 않았다. [M-Film 촬영 명세](https://github.com/HNGSeries/mfilm-canon-film-simulation/blob/main/docs/paired-shot.md) · [Sillystill 연구](https://arxiv.org/abs/2411.15967)

Fotufilm은 분광 감도와 염료 밀도, 현상, 인화지, 입자를 단계별로 모델링한다. PhotoFrameStudio의 sRGB 3D LUT는 입력 픽셀에 이미 담긴 색에 적용하므로 카메라 프로파일에서 사라진 분광 정보나 공간적 할레이션을 복원할 수 없다. 경쟁 서비스의 동일한 장면 비교 방식은 이번 차트·정물·인물 검증에 반영했다. [Fotufilm 모델 설명](https://fotufilm.com/) · [FilmMatch 촬영과 인화](https://www.film-match.com/)

## 컬러 리버설의 공개 도판 대조

FILM2PAINT의 그림 7에 실린 140패치 기준 색표 PNG를 입력으로 사용했다. 그림 1의 Velvia 50 사진과 그림 2의 Kodachrome 촬영본에서 같은 패치를 읽었다. 페이지 전체를 다시 이미지로 변환하지 않고 PDF에 포함된 그림 바이트를 추출했다. 도판의 DeviceRGB는 sRGB로 해석했고, Kodachrome의 정확한 감도는 논문 도판에서 확인되지 않았다. 두 촬영본의 패치 중앙을 눈으로 확인하고 작은 사각형을 사용했다. 결과는 압축된 도판과 촬영 조건에 한정된다. [FILM2PAINT 연구와 도판](https://library.imaging.org/admin/apis/public/api/ist/website/downloadArticle/archiving/21/1/4)

| 기준 도판 | 패치 수 | 강도 0% | 25% | 50% | 75% | 100% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Velvia 50, Velvia 룩 | 140 | 10.49 | 10.62 | 10.83 | 11.17 | 11.37 |
| Kodachrome, Kodachrome 64 룩 | 140 | 9.02 | 9.12 | 9.23 | 9.40 | 9.58 |

두 도판에서 평균 ΔE00는 0%가 가장 낮았다. Kodachrome 도판에 구형 Kodachrome 64 창작 룩을 올리면 개별 패치 최대 차는 19.89에서 18.46으로 낮아졌지만 전체 평균은 올라갔다. 공개 도판 하나씩으로 필름 자체에 맞춘 후보를 내기에는 촬영 샘플과 색공간 정보가 더 필요하다. 다음 대조에서도 `render-film-proof.mjs --strength 0`부터 `--strength 100`까지 같은 계산으로 PNG를 저장할 수 있다. [강도별 실행값](../benchmarks/film-color-reference-results.json)

## 즉석 필름의 동일 피사체 비교

Bruce Varner가 공개한 정물·벽화·곡물 창고를 사용했다. 각 장면에서 Canon 5D Mark III가 찍은 디지털 화면을 입력으로, 별도 카메라의 instax WIDE 및 SX-70 Color 인화 스캔을 기준으로 사용했다. 참조판은 Epson ET-3750의 기본 설정으로 스캔했다. 디지털 JPEG의 Adobe RGB 정보와 첫 장면 스캔의 sRGB ICC를 읽어 sRGB로 변환했다. 두 야외 스캔의 색공간은 sRGB로 가정했다. 룩을 적용하기 전에 각 피사체의 대응 영역을 잡았고, 다른 카메라의 기하와 노출 차이를 감안해 결과는 고른 영역의 화면색으로 한정했다. SX-70의 현상 온도는 확인되지 않았다. [카메라와 촬영 조건](https://www.brucevarner.com/SX-70CameraComparisons2.html) · [원본 세트](https://www.brucevarner.com/SX-70CameraComparisons3.html) · [입력 해시와 패치 좌표](../benchmarks/fixtures/film-reference/bruce-varner-instant.json)

아래는 강도 100%에서 패치 평균 ΔE00를 비교한 결과다. 기존 룩은 같은 계열에서 선택할 만한 Velvia 50 또는 Amber Fade를 비교에 썼다. [전체 데이터와 중앙값](../benchmarks/film-color-reference-results.json)

| 실제 스캔 / 장면 | 패치 수 | 기본 출력 | 새 즉석 필름 룩 | 기존 룩 |
| --- | ---: | ---: | ---: | ---: |
| instax / 유리 정물 | 5 | 15.12 | 15.95 | 16.94 |
| instax / 벽화 | 4 | 22.48 | 22.21 | 22.86 |
| instax / 곡물 창고 | 5 | 10.34 | 10.02 | 10.57 |
| SX-70 / 유리 정물 | 5 | 19.18 | 15.12 | 14.55 |
| SX-70 / 벽화 | 4 | 27.64 | 23.45 | 27.17 |
| SX-70 / 곡물 창고 | 5 | 10.52 | 10.63 | 15.97 |

instax와 SX-70 후보 모두 기본 출력보다 두 장면의 평균이 낮았지만 개선이 일관되지는 않았다. SX-70은 벽화에서 Amber Fade보다 실물 화면색에 가까웠고 유리 정물에서는 Amber Fade가 앞섰다. 두 선택지는 의도한 색 방향과 합성 검사를 근거로 창작 룩으로 표시한다. Chobial의 공개 카탈로그에서도 즉석 필름을 제공하며 동일 장면의 룩 비교를 활용한다. 이번 표는 실물 스캔을 기준으로 계산했다. [Chobial 공개 카탈로그](https://chobial.app/films/)

## 가시 RGB 흑백과 근적외선 촬영 비교

EPFL의 정렬된 가시광·근적외선 공개 예시 네 장면으로 Rollei 창작 룩의 범위를 확인했다. 데이터셋의 적외선 필터 경계는 약 750nm이며 서로 다른 필터로 노출한 영상이다. 공개 JPG의 왼쪽 가시광 사진으로 흑백 룩을 렌더링하고 오른쪽 근적외선 영상은 대조에 사용했다. 장면마다 12×12 픽셀 영역 중 질감 변화가 작고 RGB 평균이 각 채널 3코드 이내인 두 곳을 찾았다. 아래 표는 이 조건을 만족한 영역 중 NIR 평균 차가 가장 큰 경우다. [EPFL 촬영·정렬 설명](https://ivrlwww.epfl.ch/supplementary_material/cvpr11/index.html) · [입력 SHA-256과 패치별 평균](../benchmarks/film-color-reference-results.json)

| 공개 예시 | 가시 RGB 평균의 최대 채널 차 | Rollei 룩 평균의 차 | NIR 영상 평균의 차 |
| --- | ---: | ---: | ---: |
| `country_0000` | 2.71 | 2.26 | 44.85 |
| `field_0001` | 2.28 | 0.57 | 49.13 |
| `forest_0001` | 2.71 | 1.17 | 34.33 |
| `water_0001` | 2.81 | 2.10 | 35.49 |

예를 들어 `field_0001`의 두 패치는 Rollei 룩의 표시값이 평균 0.57코드 차이인 반면, NIR 영상은 49.13코드 차이였다. 네 값은 각 JPG 프리뷰 안의 8비트 코드 차이며 분광 반사율 단위와 구분된다. 제품 설명은 RGB에서 식생과 하늘의 명암을 바꾸는 창작 룩에 한정한다. [Rollei 필름 감도 자료](https://www.rolleianalog.com/rollei-infrared/?lang=en)

## Bleach Bypass 현상 도판

Kodak의 정상 ECN-2와 스킵 현상 비교 도판 두 쌍으로 후보 강도를 확인했다. 5274는 무용수의 동작이 달라 고정된 배경 영역을 골랐다. 5218의 85 필터 사용 장면에서는 다리의 돌·교각·그림자·수면·식생을 골랐다. PDF의 두 쪽은 출력 프로파일 없는 DeviceCMYK이므로 PDFium 기본 변환으로 RGB PNG를 만들고 sRGB로 해석했다. 장면·현상 단계 전체의 프로파일과 원본 스캔이 공개 도판에 들어 있지 않아 이 값은 해당 페이지의 화면색에 한정된다. [Kodak 현상 도판 보존본](https://125px.com/docs/motionpicture/kodak_guides/US_plugins_acrobat_en_motion_newsletters_filmEss_17_Processing.pdf#page=4) · [변환 조건, 후보 해시, 영역별 통계](../benchmarks/film-color-reference-results.json)

| 도판 | 패치 수 | 기본 출력 | 후보 25% | 50% | 75% | 100% | Metropolis 100% |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5274 | 6 | 12.87 | 11.51 | 10.35 | 9.67 | 9.56 | 9.70 |
| 5218 | 8 | 7.92 | 7.03 | 6.77 | 7.60 | 8.99 | 7.32 |

강도 50%에서는 두 도판 모두 기본 출력보다 평균 ΔE00가 낮았다. 5274는 100%에서, 5218은 50%에서 후보 평균이 가장 낮았다. 기존 Metropolis와의 순위도 도판에 따라 달랐다.

## RawTherapee 공개 컬렉션과의 대조

RawPedia에서 배포하는 HaldCLUT을 FFmpeg `haldclut`의 삼선형 보간으로 적용했다. PhotoFrameStudio와 같은 sRGB 기본 출력 PNG를 입력으로 썼다. Velvia 50·Kodachrome 64·Portra 400의 Hald는 1728×1728 RGB PNG였다. 컬렉션의 항등 TIFF는 실제 차트의 186,180채널에서 입력과 최대 1코드 차였다. RawTherapee 앱의 RAW 현상이나 다른 편집 기능을 비교하는 실험과는 범위가 다르다. [RawPedia 컬렉션과 색공간](https://rawpedia.pixls.us/film_simulation/) · [Hald 해시와 실행 데이터 `rawPediaHald`](../benchmarks/film-color-reference-results.json)

| 실물 이미지 / 장면 | 패치 수 | 기본 출력 | PhotoFrameStudio | RawPedia Hald | FilmMatch 공개본 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Velvia 50 차트 | 140 | 10.49 | 11.37 | 10.24 | — |
| Kodachrome 차트, 감도 미기재 | 140 | 9.02 | 9.58 | 9.38 | — |
| Portra 400 인물 | 26 | 9.63 | 9.27 | 14.14 | 3.86 |

값은 해당 실물 이미지와의 평균 ΔE00다. 공개 Hald는 리버설 도판 두 개에서 현재 룩보다 가까웠고, Portra 인물에서는 PhotoFrameStudio가 Hald보다 가까웠다. 같은 Portra 인물에서 가장 낮은 평균은 FilmMatch 공개본이었다.

ClarkVision의 같은 풍경에서 Canon 5D Mark II JPEG와 Epson V750으로 스캔한 Velvia ISO 50을 짝지었다. 원본 세 장의 ICC를 확인해 sRGB로 변환했다. 하늘, 나무, 얼음, 풀 등 10개 영역을 대응시킨 결과는 기본 출력 3.95, PhotoFrameStudio Velvia 2.99, RawPedia Velvia 6.74, 저자가 공개한 RAW 보정본 10.41이었다. 수치는 해당 풍경의 패치 평균 ΔE00다. 차트와 풍경의 결과 순위가 달랐고 검증된 기존 Velvia 룩은 유지했다. [ClarkVision 원본과 촬영 조건](https://www.clarkvision.com/articles/post_processing.1/index.html)

같은 방식으로 Kodak 현상 도판 두 쌍을 RawPedia의 `BleachBypass1`~`4`와 비교했다. RawPedia 50%는 16비트 Hald 출력과 기본 출력을 RGB 코드 공간에서 절반씩 섞었다. 5274와 5218에서 PhotoFrameStudio 50%의 평균 ΔE00는 10.35와 6.77이었다. 같은 50%에서 RawPedia 네 변형은 각각 10.45~11.59와 6.93~8.72를 기록했다. RawPedia 100% 범위는 각각 10.72~12.50과 11.86~13.30이었다.

FP-100C는 실물 스캔과 디지털 원본이 대응하는 자료를 확보하지 못했다. 정물·벽화·곡물 창고의 동일 입력에 RawPedia `Fuji FP-100c 3`을 적용한 결과를 디지털 비교 기준으로 사용했다. 각 칸은 해당 공개 Hald 출력과의 패치 평균 ΔE00다. [실행값과 Hald 자산 해시](../benchmarks/film-color-reference-results.json)

| 디지털 입력 | 패치 수 | 기본 출력 | PhotoFrameStudio FP-100C | 기존 instax WIDE |
| --- | ---: | ---: | ---: | ---: |
| 유리 정물 | 5 | 2.86 | 2.44 | 3.65 |
| 벽화 | 4 | 2.24 | 1.86 | 2.21 |
| 곡물 창고 | 5 | 5.76 | 5.22 | 4.69 |

새 FP-100C는 기본 출력보다 세 장면에서 RawPedia 결과에 가까웠고, 기존 instax가 더 가까운 장면도 있었다. VSCO의 전후 사진은 이미지 서버가 403을 반환해 수치 대조에 포함하지 않았다. [VSCO 공개 전후 예시 페이지](https://vsco.co/vsco/journal/preset-picks-au5)

## TRI-X 400 후보와 DxO FilmPack 화면 비교

Roy Fochtman의 동일 디지털 인물 사진을 DxO FilmPack에서 적용 전후로 캡처한 JPEG를 사용했다. 후처리 화면에는 `Kodak Tri-X 400` 선택이 표시된다. 도구 UI를 제외한 같은 804×533 영역을 잘라 sRGB로 다뤘다. 기본 회색은 선형 sRGB 휘도를 구해 다시 sRGB 회색으로 변환한 결과다. 배경·피부·머리카락·옷에서 10개 영역을 같은 좌표로 비교했다. [촬영자와 DxO 공개 화면](https://emulsive.org/articles/experiments/is-there-really-a-difference-between-real-and-simulated-film-photographs) · [TRI-X 원본 해시와 분석 결과 `dxoTrix`](../benchmarks/film-color-reference-results.json)

| 비교 룩 | 평균 ΔE00 | 중앙값 |
| --- | ---: | ---: |
| 기본 회색 | 4.03 | 4.20 |
| TRI-X 400 후보 | 2.05 | 1.83 |
| HP5 Plus | 2.38 | 2.82 |
| Double-X | 2.22 | 1.58 |
| RawPedia TRI-X 400 | 3.46 | 3.15 |

TRI-X 후보에서 평균 색차가 가장 작았고 Double-X의 중앙값은 더 작았다. 이 측정은 DxO 화면의 색에 대한 비교다. A.B. Watson의 실물 TRI-X·RAW·VSCO 공개 자료는 서로 다른 가로 영역을 합친 도판이어서 해당 이미지에서 동일한 패치의 실물 색차를 계산하기 어려웠다. [Watson의 실물·디지털 비교](https://petapixel.com/2017/08/30/film-vs-digital-lets-put-test/)

## DxO PhotoLab 컬러 룩과 같은 입력 대조

Acabashi가 공개한 한 장면의 기본 JPEG와 DxO PhotoLab 2 Elite의 룩 적용 JPEG를 사용했다. 기본 사진을 적용본과 같은 960×640px로 줄여 세 룩에 공통 입력으로 넣었다. 적용본은 촬영자의 DxO 공개 결과이며, 피부·모자·옷감·회색 등 11개 영역에서 평균 ΔE00를 비교했다. 각 원본과 비교 PNG의 출처는 Acabashi, CC BY-SA 4.0이다. 비교 PNG에는 크기 조절, 룩 적용, 위치 표시가 들어 있다. [Acabashi의 공개 비교 모음](https://commons.wikimedia.org/wiki/Category:DxO_PhotoLab_FilmPack_color_positive_film_emulation) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) · [실행 데이터](../benchmarks/film-color-reference-results.json)

| DxO 공개 룩 | 기본 출력 | PhotoFrameStudio |
| --- | ---: | ---: |
| Fuji Velvia 50 | 5.26 | 6.19 |
| Fuji FP-100C | 6.96 | 5.81 |
| Fuji Instax | 14.20 | 12.63 |

FP-100C와 instax의 적용 결과는 각각의 DxO 출력에 가까워졌다. Velvia는 이 장면의 DxO 출력에는 기본 사진이 더 가까웠고, ClarkVision 풍경에서는 PhotoFrameStudio Velvia가 실물 스캔에 더 가까웠다. [공개 Velvia 결과](https://commons.wikimedia.org/wiki/File:Fuji_Velvia_50_-_DXO_PhotoLab.jpg) · [공개 FP-100C 결과](https://commons.wikimedia.org/wiki/File:Fuji_FP_100C_-_DXO_PhotoLab.jpg) · [공개 Instax 결과](https://commons.wikimedia.org/wiki/File:Fuji_Instax_-_DXO_PhotoLab.jpg)

## Velvia의 녹색 계열 보정 실험

FILM2PAINT 차트에서 기존 Velvia를 적용할 때 녹색 계열 일부의 색차가 커졌다. 녹색 우세의 정도를 나타내는 두 항을 넣고 차트 140개 가운데 112개로 계수를 맞췄다. 나머지 28개는 계수를 고정한 뒤 대조했다. 이 28개의 평균 ΔE00는 기본 출력 10.73, 기존 Velvia 11.59, 실험 후보 10.61이었다. 후보가 바꾼 RGB8 패치 평균은 28개 중 4개였다. [Velvia 후보 해시와 학습·평가 패치 `velviaFoliageStudy`](../benchmarks/film-color-reference-results.json)

독립된 ClarkVision 풍경 10개 패치와 DxO 컬러 인물 11개 패치의 RGB8 평균은 전부 기존 룩과 같았다. 녹색이 충분한 별도 촬영에서는 보정 효과를 확인할 자료가 부족해 기존 Velvia를 제품에 유지했다.

## Provia 100F의 실물 스캔과 DxO 대조

Michael Reichmann이 같은 렌즈로 촬영한 토론토 건물의 Canon D30 JPEG와 Provia 100F 스캔 JPEG에서 같은 구조물 10개 영역을 골랐다. 두 사진은 별도 노출이고 공개본 제작 때 자동 레벨, 샤프닝, Imacon 스캔을 거쳤다. Acabashi의 DxO PhotoLab 2 Elite 결과는 같은 RAW에서 나온 별도의 비교이며, 기존 표와 같은 인물 사진 11개 패치를 썼다. RawPedia Provia 100F Hald의 입력도 같은 기본 PNG다. [Reichmann의 촬영·스캔 설명](https://luminous-landscape.com/d30-vs-film/) · [Acabashi의 DxO 결과, CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:Fuji_Provia_100F_-_DXO_PhotoLab.jpg) · [RawPedia 필름 시뮬레이션](https://rawpedia.pixls.us/film_simulation/)

| 입력에 적용한 룩 | 실제 토론토 스캔 ΔE00 평균 / 중앙값 | DxO 인물 결과 ΔE00 평균 / 중앙값 |
| --- | ---: | ---: |
| 기본 출력 | 5.07 / 5.46 | 4.75 / 4.74 |
| Provia 25% | 5.00 / 5.44 | 4.68 / 4.76 |
| Provia 50% | 5.36 / 5.77 | 4.64 / 4.69 |
| Provia 75% | 5.22 / 5.59 | 4.54 / 4.60 |
| Provia 100% | 5.42 / 5.74 | 4.52 / 4.61 |
| RawPedia Provia 100F | 5.32 / 5.79 | 6.22 / 6.58 |
| Ektachrome E100 | 5.86 / 6.31 | 4.82 / 4.74 |
| Velvia 50 | 6.58 / 6.99 | 4.85 / 5.05 |
| Agfachrome RSX II 50 | 6.05 / 6.40 | 5.15 / 4.90 |

Provia는 DxO 공개본에서 모든 강도의 평균 색차가 기본 출력보다 낮았다. 100%에서는 11개 중 9개 패치가 개선됐다. 토론토 스캔은 25%에서 10개 중 5개 패치와 평균·중앙값이 소폭 개선됐고, 100%에서는 10개 모두 색차가 커졌다. 각 장면에서 패치를 하나씩 빼고 평균을 다시 계산해도 100%의 평가 방향은 같았다. 계수는 두 사진을 대조하기 전에 고정했다. RSX II는 같은 입력에서의 리버설 간 색과 계조 차이를 보여 주며, RSX II 실물 대조에 필요한 대응 디지털 사진은 아직 확보하지 못했다. [측정 데이터](../benchmarks/film-color-reference-results.json)

같은 촬영자의 별도 D60 비교에서는 EOS 1V의 35mm Provia 스캔을 기준으로 건물과 지면의 10개 패치를 확인했다. 기본 출력, Provia, RawPedia의 평균 ΔE00는 각각 16.74, 17.08, 16.14였다. 두 카메라의 명목 노출은 같았고 화이트밸런스, 촬영 시점과 스캔 처리가 달랐다. [촬영과 스캔 설명](https://luminous-landscape.com/d60/)

## Ektar 100 명부 후보와 실물 스캔

같은 장소의 별도 촬영 두 곳과 같은 RAW의 DxO 공개본 한 곳에 기본 출력, 기존 Ektar, 명부 롤오프를 추가한 후보, RawPedia를 적용했다. 수치는 고정 패치의 평균 ΔE00다. 호수는 Sony A7C II와 Ektar의 별도 노출이고, 일몰은 iPhone XR과 Ektar 사진에서 같은 피사체의 패치를 맞췄다. 하늘과 물의 시간차, 스캔과 디지털 현상 차이가 포함된다. DxO 사례의 원본과 비교 PNG는 Acabashi, CC BY-SA 4.0이다. [Moraine Lake 촬영](https://www.anthonyintraversato.com/blog/kodak-ektar-100-review-the-best-film-for-landscapes) · [일몰 연속 촬영](https://www.35mmc.com/15/05/2022/1-sunset-2-mediums-4-cameras-by-charlie-bierwirth/) · [DxO 공개본](https://commons.wikimedia.org/wiki/File:Kodak_Ektar_100_-_DXO_PhotoLab.jpg)

| 기준 사진 | 패치 | 기본 출력 | 기존 Ektar | 명부 후보 | RawPedia |
| --- | ---: | ---: | ---: | ---: | ---: |
| Moraine Lake 실물 스캔 | 10 | 18.47 | 19.66 | 19.00 | 19.10 |
| 일몰 실물 스캔 | 10 | 13.00 | 13.66 | 13.00 | 12.99 |
| DxO 인물 공개본 | 11 | 4.87 | 6.51 | 5.51 | 5.72 |

세 장소 모두 후보의 평균 색차가 기존 Ektar보다 낮았다. 기본 출력을 앞선 일관된 결과가 없어 후보는 실험으로 남겼다.

## Ferrania P30 MkII와 Film Washi E의 흑백 대조

The Grain Archive가 darktable에서 같은 숲 사진에 P30 스타일을 적용한 공개 전후 이미지를 비교했다. 기준은 그 사이트의 스타일 결과다. 기본 흑백은 선형 sRGB 휘도를 다시 sRGB 회색으로 변환했다. 숲의 나무껍질, 수관, 낙엽 등 12개 영역을 같은 위치에서 측정했다. [darktable 스타일과 범위](https://thegrainarchive.com/styles/ferrania-p30/)

| 룩 | 평균 ΔE00 | 중앙값 |
| --- | ---: | ---: |
| 기본 흑백 | 7.68 | 9.27 |
| Ferrania P30 MkII | 4.51 | 4.07 |
| TRI-X 400 | 5.95 | 5.80 |
| Double-X | 4.68 | 4.86 |
| HP5 Plus | 6.63 | 7.47 |
| Film Washi E PCB | 2.64 | 2.43 |

녹색이 많은 숲 한 곳에서는 Film Washi E가 가장 가까웠다. 이 룩은 회로기판용 필름의 낮은 녹색 감도에서 착안한 별도 흑백 변환이다. 두 후보의 실물 스캔과 대응 디지털 입력은 확보하지 못했다. [Film Washi E 데이터시트](https://filmwashi.com/datasheet/E_en.pdf) · [Ferrania P30 판형 비교](https://www.filmferrania.com/news/p30-vs-p30)

## Superia 200의 DxO 인물과 실물 스튜디오 대조

DxO의 Karim Roland 인물 도판은 같은 사진의 JPEG와 RAW 처리 예시로 공개됐으며, 도구 설명에 Superia 200이 표시된다. Gary Friedman의 스튜디오 도판은 곡선을 조정한 디지털 촬영과 별도 Superia 200 노출을 스캔한 원본 JPEG 두 장을 사용했다. 흰 배경과 검은 털 대조는 해당 자료의 암부·명부 경향을 보여 준다. [DxO 공개 비교](https://www-stag.dxo.com/en/technology/start-with-raw) · [Minolta Image 2003년 여름호 27쪽](https://www.iconpublications.com/subscriptioncontent/ImageSummer2003.pdf#page=27) · [측정 데이터](../benchmarks/film-color-reference-results.json)

| 기준 사진 | 패치 | 기본 출력 | Superia 200 | PRO 400H | Gold 200 | Ultra 50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| DxO 인물 공개본 | 12 | 5.69 | 4.58 | 5.36 | 5.37 | 4.51 |
| 스튜디오 실물 스캔 | 10 | 11.63 | 11.45 | 11.67 | 11.44 | 11.90 |

평균 ΔE00에서 Superia는 두 장면의 기본 출력보다 낮았다. DxO 인물에서 Ultra 50이 조금 더 가까웠고, 스튜디오 장면에서 Superia의 중앙값은 기본 11.38에서 11.40으로 소폭 높아졌다. 실제 Superia의 녹색이나 보라색 재현을 확인하려면 그 색이 들어 있는 별도 실물 대조가 필요하다.

## 교차 현상의 방향과 강도 대조

Digibase CN 200은 MACO가 공개한 정상 C-41 도판을 입력으로 삼고 E-6 도판을 색 목표로 삼았다. 만료된 Precisa CT는 Sandeep Sumal의 정상 E-6 스캔을 입력, C-41 스캔을 색 목표로 사용했다. 두 방향을 각각 배합했다. Digibase는 도판 두 장면 16패치, Precisa는 세 장면 30패치를 학습에 썼다. 아래 여덟 장면의 패치는 후보 출력 전에 고정하고 배합에서 제외했다. Digibase는 PDFium의 RGB 렌더를, Precisa는 ICC가 없는 공개 스캔을 sRGB로 다뤘다. 만료 상태와 다른 촬영일·자동 노출의 영향이 포함된다. [MACO 원 기술 자료](https://www.fotoimpex.com/shop/images/products/media/56765_5_PDF-Datasheet.pdf#page=4) · [Sumal의 촬영 기록](https://emulsive.org/articles/opinion/stop-cross-processing-your-slide-film-saynotoxpro) · [고정 장면과 패치](../benchmarks/fixtures/film-reference/cross-process-scenes.json)

| 현상 방향과 별도 검증 장면 | 패치 | 기본 평균 / 중앙값 | 50% 평균 / 중앙값 | 100% 평균 / 중앙값 |
| --- | ---: | ---: | ---: | ---: |
| C-41용 필름을 E-6로, 담쟁이 문 | 8 | 23.39 / 22.27 | 15.21 / 14.87 | 8.33 / 7.90 |
| C-41용 필름을 E-6로, 연못 | 7 | 18.45 / 18.35 | 12.16 / 12.16 | 7.62 / 8.28 |
| C-41용 필름을 E-6로, 폭포 | 7 | 25.25 / 25.10 | 21.16 / 18.78 | 17.76 / 16.42 |
| C-41용 필름을 E-6로, 돌벽 | 6 | 29.71 / 31.80 | 21.39 / 21.11 | 16.75 / 15.39 |
| E-6용 필름을 C-41로, 놀이터 | 9 | 14.89 / 13.34 | 13.36 / 12.25 | 12.45 / 13.82 |
| E-6용 필름을 C-41로, 공원 | 8 | 15.07 / 14.35 | 14.08 / 13.36 | 13.58 / 11.63 |
| E-6용 필름을 C-41로, 골대 | 8 | 13.21 / 10.26 | 10.83 / 7.66 | 8.89 / 5.51 |
| E-6용 필름을 C-41로, 그네 | 7 | 10.41 / 9.13 | 9.67 / 8.75 | 9.61 / 9.58 |

평균 ΔE00가 0.50 이상, 중앙값이 0.25 이상 낮아진 곳이 네 장면 중 세 곳 이상이고 평균의 최대 악화가 2.00 이내인 경우를 통과로 정했다. C-41용 필름의 E-6 교차 룩은 50%와 100% 모두 네 장면이 통과했다. E-6용 필름의 C-41 교차 후보는 50%에서 네 장면이 통과했고, 100%에서는 놀이터와 그네의 중앙값이 높아져 실험으로 남겼다. Digibase의 공개 도판에 대한 근사이며 다른 컬러 네거티브는 비교 범위 밖이다.

### Super 8 영화용 슬라이드 별도 대조

Super8 Reversal Lab이 공개한 Kodak Ektachrome 7280의 E-6와 C-41 도판을 같은 피사체끼리 대조했다. 배합에 쓰지 않은 다섯 장면에서 장면당 8개 영역을 맞췄다. 도판의 구도, 광량과 입자가 달라 14×14 픽셀 패치의 평균색으로 비교했다. [실험실 촬영 도판](https://super8.nl/en/knowledge-base/chemical-experiments/test-6-cross-process/)

| 장면 | 기본 평균 / 중앙값 ΔE00 | C-41 교차 후보 50% | C-41 교차 후보 100% |
| --- | ---: | ---: | ---: |
| 인물 | 22.36 / 18.12 | 21.78 / 16.40 | 21.53 / 15.07 |
| Fujifilm 상자 | 21.53 / 19.00 | 22.87 / 20.81 | 24.39 / 23.16 |
| Kodak 상자 | 12.72 / 10.05 | 13.66 / 10.86 | 14.91 / 12.98 |
| 줄자 | 19.98 / 17.54 | 19.50 / 18.14 | 19.47 / 19.27 |
| Nizo 상자 | 15.77 / 18.24 | 16.29 / 17.97 | 17.16 / 17.62 |

두 강도에서 평균과 중앙값이 함께 줄어든 장면은 인물이었다. Fujifilm·Kodak 상자에서는 기본 출력보다 멀어졌다. Agfa 스틸 사진에서 얻은 설정을 다른 영화용 유제에 그대로 적용한 결과이므로 범용 후보는 실험으로 유지했다.

## 주광 영화용 후보의 첫 대조

Kodak VISION3 50D의 C-41과 ECN-2 스캔은 같은 모델 카메라를 같은 노출로 맞춰 별도로 촬영한 세 장면이다. 촬영자가 Epson 자동 색관리를 끄고 다시 스캔한 결과와 그 자료에 Photoshop Auto Tone을 적용한 결과를 구분했다. 측정의 입력은 C-41 스캔이다. 여기서의 색차는 동일한 유제를 다른 현상으로 처리한 표시용 결과 사이의 차이를 나타낸다. The Grain Archive는 같은 RAW 숲 사진을 darktable의 50D 스타일로 처리한 별도 디지털 대조다. [촬영자 원문과 스캔 조건](https://beyondtheaperture.com/2023/07/side-by-side-ecn-2-vs-c-41-processing-for-kodak-vision3-film/) · [darktable 전후 자료](https://thegrainarchive.com/styles/kodak-vision3-50d/)

| 공개 기준 결과 | 패치 | 기본 평균 ΔE00 | 50D 초안 | 기존 VISION3 250D |
| --- | ---: | ---: | ---: | ---: |
| 플라스틱·정상 ECN-2, Auto Tone | 8 | 4.97 | 7.81 | 5.68 |
| 차단봉·정상 ECN-2, Auto Tone | 8 | 10.18 | 12.06 | 10.56 |
| 비포장 도로·정상 ECN-2, Auto Tone | 8 | 5.71 | 9.41 | 6.82 |
| 숲의 darktable 50D | 12 | 2.27 | 2.97 | 2.17 |

Auto Tone 전 스캔에서도 50D 초안의 평균은 세 장면 모두 높아졌다. ETERNA Vivid 250D 초안은 AFC가 ETERNA 250D와 Vivid 시뮬레이션으로 표시한 도판에서 기본 0.48 대비 평균 4.61이었다. 촬영자의 실제 Vivid 테스트와 공개 시뮬레이션 도판은 출처가 구분된다. 두 초안은 합성 계조 기준은 통과했지만 첫 공개본 대조가 악화돼 추가 실험으로 남겼다. [AFC 원문](https://www.aoassocies.com/afc-test-fuji-250d-vivid/)

### ASC의 Kodak 5203 실촬영 자료

50D 수정안은 먼저 darktable 숲과 기공개 현상 비교의 플라스틱·차단봉 장면으로 고정했다. 그 후 ASC의 Alexa 35와 Kodak 5203 비교 JPEG에서 세 색온도의 LED 벽과 실물 색표를 분리했다. 각 조건에서 24개 패치의 원본 64×64픽셀을 PNG로 옮겨 색을 비교했다. 마지막 행은 같은 장면을 두 카메라로 따로 촬영한 스틸의 9개 영역이다. 구도, 조명, 그레이딩이 공개본에 반영돼 있다. 각 셀은 평균 ΔE00다. [ASC 촬영과 색표](https://theasc.com/article/film-capture-for-led-wall-shoots/)

| ASC 비교 조건 | 기본 | 50D 초안 | 50D 수정안 | 기존 250D |
| --- | ---: | ---: | ---: | ---: |
| LED 색표 6500 K | 6.87 | 8.16 | 6.94 | 7.17 |
| LED 색표 5600 K | 6.58 | 6.51 | 7.21 | 6.36 |
| LED 색표 3200 K | 8.41 | 7.36 | 8.77 | 7.75 |
| 실물 색표 6500 K | 5.03 | 5.47 | 5.48 | 4.85 |
| 실물 색표 5600 K | 5.30 | 4.69 | 6.06 | 4.75 |
| 실물 색표 3200 K | 6.08 | 5.29 | 6.92 | 5.49 |
| 배우가 등장하는 스틸 | 7.03 | 7.68 | 7.99 | 7.20 |

수정안은 일곱 조건 모두 기본보다 평균 색차가 컸다. 초안은 여러 색표에서 기본보다 가까웠지만 따로 촬영한 스틸에서는 색차가 커졌다. 두 후보는 실험으로 유지했다.

## Harman Switch Azure의 빨강과 파랑 교환

HARMAN B26의 일반 RGB 도식과 Switch Azure 도식에서 글자와 원 테두리를 피한 7개 영역을 같은 위치에서 뽑았다. PDFium으로 렌더한 표시 RGB를 사용했다. Switch Azure LUT는 빨강과 파랑을 교환하고 초록과 회색은 보존한다. 아래 색차는 제조사 도식과의 비교다. 실제 필름 스캔은 별도의 색 보정과 노출 영향을 받는다. [HARMAN B26 기술 자료](https://www.freestylephoto.com/static/pdf/product_pdf/harman/Azure_data_sheet_B26.pdf#page=1)

| 룩 | 평균 ΔE00 | 중앙값 |
| --- | ---: | ---: |
| 기본 출력 | 26.15 | 40.47 |
| Harman Switch Azure | 4.42 | 3.67 |
| LomoChrome Turquoise | 13.47 | 6.48 |
| LomoChrome Purple | 43.10 | 51.83 |

## Kodak ColorPlus 200 초안과 Gold 200 스캔 대조

Analog.Cafe의 보통 노출 실내 도판 두 각도에서 Gold 200 스캔을 입력, ColorPlus 200 스캔을 목표로 삼았다. 촬영자는 같은 계열 카메라로 두 필름을 촬영하고 Arista C-41, Nikon SUPER COOLSCAN 500ED, VueScan, film Q 및 회색 기준 화이트밸런스로 처리했다. 야외에서 왼쪽은 Kodacolor 200이고 오른쪽은 Gold 200이다. 촬영자가 두 포장의 현상 결과와 엣지 마킹을 비교한 근거로 야외 Kodacolor를 보조 기준으로 썼다. 별도 darktable 사진에서는 같은 디지털 원본의 스타일 전후를 비교했다. [실내·야외 촬영과 스캔 기록](https://www.analog.cafe/r/kodak-colorplus-vs-kodacolor-200-vs-kodak-gold-200-my93) · [darktable 전후 원본](https://thegrainarchive.com/styles/kodak-colorplus-200/)

| 대조 장면 | 패치 | 기본 평균 / 중앙값 | ColorPlus 초안 평균 / 중앙값 | 기존 Gold 200 평균 / 중앙값 |
| --- | ---: | ---: | ---: | ---: |
| 야외 꽃 | 8 | 8.79 / 4.58 | 12.29 / 8.53 | 9.32 / 5.57 |
| 야외 오토바이 | 8 | 17.22 / 5.75 | 17.65 / 6.58 | 17.79 / 6.42 |
| 야외 집 | 8 | 9.30 / 6.11 | 13.47 / 12.51 | 9.55 / 6.42 |
| darktable 숲 | 12 | 3.64 / 4.11 | 9.46 / 9.59 | 3.25 / 3.28 |
| 실내 −2 EV, 별도 민감도 | 7 | 16.43 / 12.44 | 13.25 / 9.22 | 17.38 / 15.74 |

야외 꽃과 집, darktable 숲은 각각 패치를 하나씩 빼도 초안의 평균 ΔE00가 더 컸다. 오토바이의 평균 악화는 어느 패치를 빼는지에 따라 방향이 바뀌었다. 실내 저노출에서의 개선은 같은 촬영 설정 내 결과다. 별도 야외와 디지털 기준을 통과하지 못해 초안을 실험으로 뒀다.

## 초대 HARMAN Phoenix 200 대조

WonderLab가 공개한 같은 강가 화분의 Phoenix II 스캔을 입력으로 쓰고 초대 Phoenix 200 스캔을 목표로 삼았다. Ashigrain 합성 색표와 The Grain Archive의 darktable 오두막 사진은 별도 디지털 대조다. 표는 각 원본의 목표에 대한 평균 / 중앙값 ΔE00다. [WonderLab의 두 필름 사진](https://analoguewonderland.co.uk/blogs/film-photography-blog/introducing-harman-phoenix-ii-a-leap-forward-in-the-future-of-uk-colour-film-production) · [Ashigrain](https://ashigrain.com/films/harman_phoenix_200/) · [The Grain Archive](https://thegrainarchive.com/styles/harman-phoenix-200/)

| 대조 | 패치 | 기본 출력 | 기존 Phoenix II | 초대 Phoenix 후보 |
| --- | ---: | ---: | ---: | ---: |
| WonderLab 실물 스캔 | 12 | 10.15 / 7.45 | 11.36 / 9.39 | 11.62 / 9.71 |
| Ashigrain 합성 색표 | 14 | 9.20 / 7.12 | 10.35 / 7.99 | 11.24 / 9.42 |
| darktable 오두막 | 10 | 11.59 / 12.49 | 11.39 / 12.36 | 8.45 / 8.73 |

실물 사진에서는 후보가 그림자의 색차를 줄였고 두 주황 꽃의 적색은 목표와 반대 방향으로 움직였다. 하나의 실물 장면과 두 디지털 대조에서 개선이 일관되지 않아 실험으로 뒀다.

## 단종 Kodak Portra 160NC 색표와 별도 사진 대조

2005년 ColorChecker의 D50 L*a*b*를 Bradford 적응으로 표시용 sRGB로 바꾼 값과 Tim Gray가 촬영한 실제 Portra 160NC-2 스캔을 같은 색표 위치에서 짝지었다. 0 EV의 24개 색 중 12개만 배합에 썼다. 아래 세 추가 노출은 같은 촬영 설정의 검증 자료다. NCPS가 스캔을 보정했으므로 값에는 필름과 미니랩 처리 영향이 함께 들어 있다. [촬영자 자료](https://125px.com/articles/photography/film/kodak-film-comp/) · [2005년 ColorChecker 데이터](https://babelcolor.com/index_htm_files/ColorChecker24_Before_Nov2014.txt) · [고정 입력 좌표와 계수](../benchmarks/fixtures/film-reference/portra-160nc-fit.json)

| 기준 | 패치 | 기본 평균 ΔE00 | 초안 평균 ΔE00 | 중성 보정본 평균 ΔE00 | 밝기 일치 후 기본 / 중성 보정본 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 실물 0 EV의 별도 색 | 12 | 13.95 | 5.29 | 8.60 | 4.54 / 3.97 |
| 실물 −1 EV의 같은 색 | 12 | 10.61 | 6.08 | 6.35 | 4.21 / 3.74 |
| 실물 +1 EV의 같은 색 | 12 | 17.03 | 6.71 | 11.33 | 5.70 / 5.15 |
| 실물 +2 EV의 같은 색 | 12 | 19.35 | 8.61 | 13.55 | 6.52 / 6.02 |
| DxO PhotoLab의 별도 인물 | 11 | 5.83 | 7.98 | 4.28 | 3.95 / 3.36 |
| DxO 논문의 실제 필름 중간 회색 | 9 영역 | 7.33 | 13.93 | 7.65 | 6.70 / 5.84 |

초안은 NCPS 스캔과의 전체 색차를 더 낮췄지만 별도 인물과 독립 회색 도판의 전체 색차가 커졌다. 적용량을 절반으로 낮추고 회색에 색 편향을 제거한 번들 보정본은 DxO 인물에서 기본보다 가까웠다. 연구 도판에서 회색의 색상 차는 줄었고 밝기를 포함한 평균은 소폭 높아졌다. 마지막 열은 출력과 목표의 L*를 같게 둔 민감도 검사다. DxO 인물과 그 비교 출력은 Acabashi, CC BY-SA 4.0이다. [독립 인물 도판](https://commons.wikimedia.org/wiki/File:Kodak_Portra_160_NC_-_DXO_PhotoLab.jpg) · [DxO 논문 10쪽](https://corp.dxomark.com/wp-content/uploads/2017/11/2012-Film_vs_Digital_final_copyright.pdf#page=10) · [Portra 160NC 후보와 번들 LUT 실측 `kodakPortra160Nc`](../benchmarks/film-color-reference-results.json)

## 초기 영화 2색 인화와 상용 도판 대조

George Eastman Museum과 BFI 자료에서 초기 공정의 두 촬영 기록과 착색 인화를 확인했다. 보존·복원 화면은 당시 인화에 드러난 색을 살피는 데 사용했다. 제품 LUT의 계산식은 두 가상 기록만 사용하도록 먼저 고정했다. 이후 Boris Optics Sapphire와 Digital Film Tools Film Stocks가 문서에 실은 서로 다른 농장 사진 두 쌍을 열어 대조했다. [Eastman 공정 자료](https://www.eastman.org/technicolor/technology/two-color-process) · [BFI 복원 기록](https://www.bfi.org.uk/features/technicolor-fragments-louise-brooks) · [Boris Optics 686쪽](https://cdn.borisfx.com/borisfx/store/optics/2024-0-1/Optics-2024-UserGuide.pdf#page=686) · [Film Stocks 93쪽](https://cdn.borisfx.com/borisfx/store/dft-film-stocks/FilmStocks-v3-UserGuide-Photo.pdf#page=93)

| 공개 기준 | 패치 | 기본 평균 / 중앙값 ΔE00 | 50% 평균 / 중앙값 | 100% 평균 / 중앙값 |
| --- | ---: | ---: | ---: | ---: |
| Boris Optics의 숲과 붉은 헛간 | 12 | 13.40 / 11.27 | 11.85 / 8.82 | 10.40 / 9.62 |
| Film Stocks의 파란 하늘과 농장 | 12 | 17.67 / 16.90 | 15.51 / 12.86 | 15.45 / 14.19 |

100%는 두 장면 각각에서 12개 중 8개 패치를 기본 출력보다 가깝게 만들었다. 50%는 두 장면에서 100%보다 중앙값이 작았다. 합성 순수 파랑은 RGB8 `41/69/78`로 낮아지고 회색 50%는 `128/128/128`이었다. 보존 자료의 색은 원래 피사체의 대응 디지털 RGB 없이 공개됐으므로 이 수치의 직접 목표는 각 제품의 웹 도판이다.

## HARMAN RED 125의 노출과 스캔 대조

Jared Poole의 iPhone 15 Pro JPEG와 Leica M6로 따로 노출한 C-41·Noritsu HS-1800 스캔을 사용했다. 거리의 EI 50 스캔에서 하늘·벽·식생·보도의 8개 영역으로 계수를 맞췄다. 같은 장면의 나머지 3개 영역, EI 25와 EI 100의 추가 촬영, 다른 복도의 EI 50 사진은 배합에서 제외했다. 계수는 기존 REDRUM을 기준으로 보정하고 밝은 회색에서 세 채널의 계조가 계속 증가하도록 보정량을 제한했다. [촬영·현상과 비교 사진](https://jaredpoole.photography/blog/harman-red-125) · [고정 좌표와 계수](../benchmarks/fixtures/film-reference/harman-red-125-fit.json)

별도로 Jose Carvajal의 패션 사진 세 프레임에서 Carmencita Film Lab Barcelona의 Frontier와 Noritsu 스캔을 맞대어 비교했다. 근사 정렬한 10×10 픽셀 영역을 사진마다 8개씩 비교했다. 같은 네거티브에서 두 공개 스캔 사이 평균 ΔE00는 25.67, 31.59, 26.11이었다. 스캐너, 보정, 잘라낸 영역의 영향이 합쳐진 차이다. 룩의 직접 비교 기준은 Poole의 Noritsu 웹 스캔이다. [Frontier·Noritsu 공개 비교](https://www.disparafilm.com/blog/harman-red-125-redscale-phoenix)

| Noritsu 기준 | 패치 | 기본 평균 ΔE00 | HARMAN RED 125 | CineStill REDRUM | Lomography Redscale XR |
| --- | ---: | ---: | ---: | ---: | ---: |
| 거리 EI 50, 배합에 쓰지 않은 영역 | 3 | 28.08 | 16.15 | 20.93 | 18.47 |
| 거리 EI 25 | 11 | 28.61 | 13.74 | 17.62 | 15.42 |
| 거리 EI 100 | 11 | 29.66 | 17.52 | 15.84 | 18.18 |
| 다른 복도 EI 50 | 10 | 30.02 | 14.67 | 15.31 | 16.11 |

번들 LUT를 100% 적용한 별도 복도에서는 평균과 중앙값이 기존 두 레드스케일보다 작았다. 거리 EI 100에서는 REDRUM이 더 가까웠다. 같은 복도에서도 RED 125는 녹색 문의 색차를 REDRUM보다 줄였고 녹색 통은 REDRUM이 더 가까웠다. 이 결과에 따라 목록에는 밝게 노출한 EI 50 스캔에서 착안한 창작 룩으로 표시한다. [HARMAN 제품 자료](https://www.harmanphoto.co.uk/harman-red-125-35mm)

## 단종 Ektachrome E100VS의 실물·상용 대조

Kodak E-163의 높은 채도와 중성 회색을 바탕으로 첫 커브를 만들었다. Dehancer가 공개한 동일 촬영 설정의 Provia 100F·E100VS 인물과 Marco Frigerio가 공개한 Velvia 50·E100VS 풍경 두 장면을 참고했다. 수정안은 이 세 장면의 RGB 차이에서 밝기 성분을 뺀 값만 반영했다. 별도 가을 장면은 frest0n의 Nikon N80 촬영이며, Velvia 50은 EI 40으로, E100VS는 박스 감도로 노출했다. The Grain Archive의 숲은 동일 RAW를 darktable에서 처리한 디지털 대조다. [Kodak E-163](https://filmcolors.org/wp-content/uploads/2025/12/Kodak_Professional-Ektachrome-Film-E100VS_E-163.pdf#page=1) · [Dehancer 인물](https://blog.dehancer.com/lifelike-book/chapter-12-the-kodak-reds/) · [Frigerio의 풍경](https://www.effeunoequattro.net/htdocs/freecontent/VS_Velvia/index.php) · [가을 실물 도판](https://www.flickr.com/photos/frest0n/11317483836) · [The Grain Archive](https://thegrainarchive.com/films/kodak-ektachrome-e100vs/)

| 비교 기준 | 패치 | 기본 평균 / 중앙값 ΔE00 | 초안 100% | 수정안 100% | 기존 Velvia 50 100% |
| --- | ---: | ---: | ---: | ---: | ---: |
| 인물, Provia 스캔 입력 | 12 | 7.43 / 7.14 | 7.73 / 7.35 | 7.57 / 6.97 | 8.46 / 8.23 |
| 석화목, Velvia 스캔 입력 | 10 | 7.82 / 8.24 | 7.54 / 7.78 | 7.29 / 7.41 | 9.25 / 9.56 |
| 자이언 협곡, Velvia 스캔 입력 | 10 | 11.81 / 13.36 | 11.60 / 13.28 | 11.46 / 12.66 | 11.95 / 13.39 |
| 가을, 별도 Velvia 스캔 입력 | 10 | 15.79 / 14.58 | 16.66 / 15.26 | 15.61 / 12.86 | 16.47 / 14.37 |
| 너도밤나무 숲, 별도 상용 스타일 | 12 | 5.28 / 5.79 | 3.75 / 3.61 | 3.83 / 3.67 | 2.92 / 2.91 |

수정안은 별도 가을 장면에서 평균과 중앙값을 줄였다. 목표 패치를 가로·세로 2픽셀 이내로 옮긴 아홉 위치에서도 평균이 0.15~0.50 줄었다. 중심 위치에서 패치를 하나씩 제외하면 평균 변화는 −0.53에서 +0.15까지 바뀌었다. 인물의 평균은 높아졌고 상용 숲에서는 기존 Velvia가 더 가까워 두 레시피를 실험으로 유지했다.

## ORWO Wolfen NC400과 공개 디지털 룩 대조

The Grain Archive가 동일 RAW로 만든 오두막의 darktable 전후에서 중간 밝기의 녹색 편향과 낮은 채도를 참고해 초안을 만들었다. 별도 Ashigrain의 차트와 인물은 시뮬레이션이다. Ashigrain은 NC400의 노출·농도 곡선과 다른 필름에서 가져온 분광 감도 및 염료 데이터를 포함한다. 실물 스캔 예시에는 대응 디지털 원본이 없어 패치 수치에서 제외했다. [The Grain Archive 전후](https://thegrainarchive.com/films/wolfen-nc400/) · [Ashigrain 도판과 모델](https://ashigrain.com/films/orwo_nc400/) · [InovisCoat NC400 자료](https://cdn.shopify.com/s/files/1/0549/7205/5650/files/Data_sheet_Wolfen_NC400.pdf?v=1674152708) · [실물 공개 스캔](https://pratique.photo/orwo-nc500-et-cie/)

| 공개 대조 | 패치 | 기본 평균 / 중앙값 ΔE00 | NC400 후보 | 기존 NC500 | Metropolis |
| --- | ---: | ---: | ---: | ---: | ---: |
| 오두막, 설계 참고 | 16 | 7.63 / 7.77 | 1.09 / 0.87 | 7.69 / 7.39 | 8.78 / 8.67 |
| Ashigrain 합성 차트 | 18 | 5.59 / 4.60 | 8.66 / 6.63 | 6.90 / 4.45 | 9.31 / 9.13 |
| Ashigrain 인물 사진 | 14 | 10.35 / 10.91 | 14.41 / 13.53 | 10.29 / 10.48 | 9.03 / 7.62 |

인물 피부 6개 영역의 중앙값 Δa*는 Ashigrain에서 +7.50이었고 후보는 −8.10이었다. 오두막에 맞춘 녹색 이동이 다른 장면의 피부까지 바꿨고 별도 차트에서도 NC500보다 색차가 커 실험으로 유지했다. [NC400 색차와 비교 조건 `orwoNc400Study`](../benchmarks/film-color-reference-results.json)

## Fujichrome Astia 100F의 인물 색 대조

후지필름 연구 보고서의 형광등과 일반 인물 도판에서 구형 ASTIA를 입력으로, ASTIA 100F를 목표로 삼았다. 원문 PDF에 삽입된 RGB 이미지를 나눠 PNG로 옮겨 얼굴과 옷, 배경의 대응 영역을 잡았다. 실물 사진의 스캔과 인쇄 준비에 쓰인 색관리 설정은 공개본에서 확인되지 않는다. 수정안은 첫 실험의 전체 채도 저하를 줄인 뒤 밝은 피부의 파랑 성분과 어두운 녹색의 색 균형을 개별적으로 바꿨다. Ashigrain 인물·정물과 The Grain Archive 숲은 같은 디지털 원본에 시뮬레이션을 적용한 별도 자료다. [후지필름 형광등 도판](https://asset.fujifilm.com/www/jp/files/2019-10/d2a435c2e3c6481447ecdbc0c29d75f0/rd_report_ff_rd049_003.pdf#page=5) · [일반 인물 도판](https://asset.fujifilm.com/www/jp/files/2019-10/d2a435c2e3c6481447ecdbc0c29d75f0/rd_report_ff_rd049_003.pdf#page=7) · [Ashigrain](https://ashigrain.com/films/fuji_astia_100f/) · [The Grain Archive](https://thegrainarchive.com/films/fujifilm-astia-100f/)

| 비교 기준 | 패치 | 기본 평균 / 중앙값 ΔE00 | 초안 100% | 수정안 100% |
| --- | ---: | ---: | ---: | ---: |
| 후지필름 형광등 인물 | 8 | 8.82 / 8.38 | 6.83 / 6.31 | 6.62 / 4.98 |
| 후지필름 일반 인물 | 9 | 4.89 / 4.09 | 5.69 / 5.05 | 4.07 / 1.90 |
| Ashigrain 인물 | 12 | 6.70 / 6.59 | 9.10 / 9.51 | 7.87 / 7.41 |
| Ashigrain 정물 | 12 | 6.39 / 5.85 | 8.28 / 8.27 | 6.51 / 6.18 |
| The Grain Archive 숲 | 10 | 3.66 / 3.56 | 4.90 / 5.46 | 3.26 / 3.09 |

수정안은 첫 초안보다 두 인물 도판 모두에서 평균과 중앙값을 줄였다. 따뜻한 반사광이 있는 Ashigrain 인물과 채도를 높인 Ashigrain 정물에서는 기본 출력과 기존 Provia가 더 가까웠다.

수정안을 고정한 뒤 Paul Turgeon의 별도 실물 호숫가와 ANDP의 거리 도판을 대조했다. 실물 호숫가는 다른 필름 스캔을 입력으로 삼았으며 촬영 시점에 구도와 구름이 달랐다. 촬영자의 공개 파일에는 입력 필름이 `Velvia 50F`로 표기돼 있어 Velvia의 정확한 유제는 확인하지 못했다. ANDP는 같은 디지털 사진에 상용 룩을 적용한 전후 도판이다. [호숫가 촬영 비교](https://paulturgeon.com/FilmTest/) · [ANDP 공개 도판](https://www.andpfilmstyles.com/product/fuji-astia-100f/)

| 후속 검증 | 패치 | 기본 평균 / 중앙값 ΔE00 | 수정안 100% | 기존 PRO 400H 100% |
| --- | ---: | ---: | ---: | ---: |
| 호숫가 실물 | 10 | 10.85 / 11.19 | 11.28 / 11.51 | 10.03 / 10.26 |
| ANDP 노점 | 12 | 5.15 / 5.39 | 5.19 / 5.12 | 4.34 / 4.07 |
| ANDP 고가도로 | 12 | 3.56 / 3.34 | 3.35 / 3.02 | 3.96 / 3.23 |
| ANDP 야간 택시 | 12 | 7.44 / 6.70 | 7.09 / 6.35 | 7.05 / 6.55 |

두 실물 인물 도판에서 확인한 피부색 방향을 설명에 담아 ASTIA 100F를 인물에서 착안한 창작 룩으로 추가했다. ANDP 고가도로와 야간 택시의 평균과 중앙값은 기본보다 낮았고, 호숫가와 Ashigrain 결과에서는 선택한 기존 룩이 더 가까웠다. 번들 LUT의 RGB 격자 35,937개는 수정안과 일치했다. [35mm 판매 종료 발표 보도](https://dc.watch.impress.co.jp/docs/news/414598.html) · [120·220 및 시트 종료 발표 보도](https://dc.watch.impress.co.jp/docs/news/475396.html)

## Fujichrome Velvia 100F의 꽃·식생·파랑 대조

후지필름 연구 보고서의 Velvia와 Velvia 100F 실물 도판에서 공개 PNG를 만들었다. 초안은 녹색과 보라·청록을 색상별로 조정했다. 수정안은 보라색 꽃, 식생과 푸른 유리 도판의 24개 패치로 계수를 맞췄다. 장미와 산·하늘은 배합에서 제외했다. 각 표값은 입력 Velvia에서 목표 Velvia 100F의 표시색까지 평균 / 중앙값 ΔE00다. [후지필름 실물 도판](https://asset.fujifilm.com/www/jp/files/2019-10/d2a435c2e3c6481447ecdbc0c29d75f0/rd_report_ff_rd049_003.pdf#page=6) · [일본 출하 종료 공지](https://www.fujifilm.com/jp/ja/consumer/support/films/negative-and-reversal)

| 장면 | 패치 | 기본 | 초안 100% | 수정안 100% | 기존 Velvia 50 100% |
| --- | ---: | ---: | ---: | ---: | ---: |
| 보라색 꽃 | 8 | 12.08 / 12.21 | 12.38 / 12.40 | 10.66 / 11.26 | 13.10 / 13.08 |
| 식생 | 8 | 5.99 / 4.05 | 6.27 / 5.00 | 5.01 / 2.88 | 7.50 / 6.00 |
| 붉은 장미 | 8 | 5.12 / 4.72 | 5.94 / 6.62 | 3.55 / 3.22 | 6.47 / 6.26 |
| 산과 파란 하늘 | 6 | 2.17 / 1.77 | 2.43 / 1.81 | 2.95 / 2.92 | 4.48 / 4.57 |
| 푸른 유리 | 8 | 8.44 / 5.05 | 9.52 / 5.69 | 8.35 / 4.41 | 11.50 / 7.61 |

수정안은 배합에서 제외한 장미에서 가까워졌고 산과 하늘에서는 기본보다 색차가 커졌다. 그 장면의 기존 Provia는 1.97 / 1.65였다. 두 레시피는 실험으로 유지했다.

## Kodak VISION Premier 2393 인화의 공개 소프트웨어 도판 대조

Kodak 기술 자료는 2393 인화 필름의 짙은 그림자와 색 농도를 설명한다. 초안에는 암부 대비와 완만한 채널 압축을 넣었다. Juan Melara의 RED Epic 세 장면은 같은 원본의 첫 조정본과 2393 인화 에뮬레이션을 대조했다. Ashigrain 세 장면은 공개 500T·2393 시뮬레이션과 해당 입력을 대조했다. 픽셀 형식을 확인한 공개 WebP를 비교용 PNG로 변환했다. 수치는 상이한 두 소프트웨어의 도판과 고정 WASM 출력 간 평균 / 중앙값 ΔE00다. [Kodak 기술 자료](https://125px.com/docs/motionpicture/kodak/lab/lab_h12393t.pdf) · [Melara 공개 도판](https://juanmelara.com.au/blog/print-film-emulation-luts-for-download-old) · [Ashigrain 공개 도판](https://ashigrain.com/films/kodak_5219/)

| 장면 | 패치 | 기본 | 초안 50% | 초안 100% | 기존 500T + 2383 50% |
| --- | ---: | ---: | ---: | ---: | ---: |
| Melara 공원 | 12 | 4.13 / 3.88 | 3.60 / 3.00 | 3.70 / 2.78 | 5.16 / 4.91 |
| Melara 시장 | 12 | 4.26 / 4.02 | 3.68 / 3.38 | 3.65 / 3.70 | 5.33 / 5.23 |
| Melara 두 인물 | 12 | 4.45 / 4.29 | 4.52 / 4.30 | 5.00 / 5.23 | 5.48 / 5.67 |
| Ashigrain 혼합 조명 인물 | 12 | 7.49 / 6.67 | 6.92 / 6.30 | 6.50 / 5.72 | 7.21 / 6.22 |
| Ashigrain 산과 마을 | 12 | 5.73 / 5.89 | 5.66 / 5.12 | 5.88 / 5.48 | 6.17 / 6.50 |
| Ashigrain 돌집 | 12 | 5.51 / 5.79 | 5.45 / 5.28 | 5.59 / 4.63 | 6.94 / 6.35 |

50%는 여섯 장면 중 다섯 곳에서 기본보다 평균과 중앙값이 낮았다. 두 인물 장면에서는 기본과 기존 500T가 더 가까웠다. 실제 2393 영사본과의 통제된 대조는 남아 있다. 카메라 로그에서 프린터 광원과 영사까지 시뮬레이션하는 Lamphouse와 입력 및 출력 조건도 다르다. [Lamphouse 처리 단계](https://github.com/Nicowelgemoed/lamphouse#how-its-built)

수정안은 어두운 피부의 톤 감소를 줄이고 녹색 암부와 밝은 부분의 반응을 조절했다. Ashigrain의 마을과 돌집은 100%에서 평균이 각각 5.88 → 4.46, 5.59 → 4.25로 줄었다. Melara의 공원과 시장에서는 초안이 더 가까웠다. 수정안을 만든 뒤 MostGrade의 오렌지 과수원 한 장면을 별도로 대조했다. 이 서비스의 2383·2393 페이지가 제공하는 무보정 JPEG 두 개는 바이트가 같았다. [MostGrade 2393](https://www.mostgrade.com/film-stocks/kodak-2393) · [MostGrade 2383](https://www.mostgrade.com/film-stocks/kodak-2383)

| MostGrade 2393 기준 15패치 | 평균 / 중앙값 ΔE00 |
| --- | ---: |
| 기본 | 5.57 / 5.27 |
| 초안 50% | 5.72 / 5.91 |
| 수정안 50% | 5.54 / 5.67 |
| 수정안 100% | 5.64 / 4.88 |
| PhotoFrameStudio의 기존 500T + 2383 50% | 4.41 / 4.74 |
| MostGrade의 2383 도판 | 2.03 / 2.00 |

별도 도판에서 두 통계량이 동시에 줄어드는 강도는 확인하지 못했다. 같은 장면에서 기존 2383이 더 가까웠다. 두 2393 후보는 실험으로 유지한다.

## LomoChrome Color ’92 Sun-kissed의 실물 스캔 대조

Hodachrome의 해바라기 비교에서 디지털과 실제 Sun-kissed 0 EV 사이의 색 방향을 확인해 첫 후보를 고정했다. 세 후속 장면의 공개 JPEG 판에서는 위쪽의 디지털과 가운데의 0 EV 실물 스캔을 비교했다. 노출과 스캔 조건 및 촬영 시점의 차이가 남는다. 각 표값은 평균 / 중앙값 ΔE00이며 같은 영역에서 무보정과 두 LUT를 비교했다. [Lomography 촬영 비교](https://www.lomography.jp/magazine/355411-lomochrome-color-92-sun-kissed-review-by-hodachrome)

| 실물 검증 | 패치 | 기본 | 초안 100% | 기존 Metropolis 100% |
| --- | ---: | ---: | ---: | ---: |
| 시부야 교차로 | 10 | 12.10 / 11.22 | 8.95 / 7.19 | 10.28 / 9.08 |
| 기모노 인물 | 9 | 16.89 / 17.32 | 14.99 / 15.98 | 15.17 / 16.92 |
| 노을 | 10 | 18.53 / 19.98 | 15.77 / 18.16 | 16.04 / 16.66 |
| 세 장면 합산 | 29 | 15.80 / 15.56 | 13.18 / 14.55 | 13.79 / 12.73 |

초안은 세 장면 합산에서 기존 Metropolis보다 평균 색차가 낮았고, 중앙값과 기모노 인물의 이마·볼 색차는 더 높았다. Ashigrain의 합성 차트에서는 5.71 → 8.86, 디지털 인물에서는 7.09 → 4.14로 방향이 갈렸다. Blue Moon의 두 실물 필름 스캔 비교에서 Sun-kissed의 중앙값 b*는 기존 ’92보다 각각 7.43, 19.57 높았고, 밝기 변화의 부호는 달랐다. 해바라기와 별도 촬영 비교에서 보인 따뜻한 방향을 첫 후보의 기준으로 삼았고, 공개 스캔의 차이를 고려해 첫 후보는 실험으로 유지했다. [Ashigrain 시뮬레이션](https://ashigrain.com/films/lomochrome_color92_sunkissed/) · [Blue Moon 스캔](https://bluemooncamera.squarespace.com/film-fridays/lomochrome-color-92-sun-kissed)

## Sun-kissed의 명부와 중성 계조 수정

기모노의 밝은 분홍·피부와 노을의 보라색에서 초안의 색 이동을 조정했다. 새 우산 인물 도판은 이 조정에 쓰지 않았다. 연속 함수의 회색축은 중성이었지만 처음 생성한 33³ 격자는 중성축 옆 색점과 보간할 때 회색에 색을 더했다. 색이 섞이기 시작하는 간격을 넓히고 채널 경계를 완만하게 연결했다. 중성 램프의 정규화 채널 차이 최대값은 0.006561에서 0.000776, 격자 보간의 99백분위 오차는 0.007101에서 0.006784로 낮아졌다. 45종에 번들된 파일을 고정 WASM에서 적용해 같은 패치를 다시 측정했다. 표는 평균 / 중앙값 ΔE00이며 합산은 39개 패치 전체로 계산했다. [새 우산 인물 도판](https://note.com/hodachrome/n/n98290592dd1d) · [번들 해시와 패치별 결과의 `lomoColor92SunkissedStudy`](../benchmarks/film-color-reference-results.json)

| 실물 검증 | 패치 | 기본 | 제품 50% | 제품 100% | Metropolis 100% |
| --- | ---: | ---: | ---: | ---: | ---: |
| 시부야 교차로 | 10 | 12.10 / 11.22 | 10.31 / 9.13 | 8.99 / 7.85 | 10.28 / 9.08 |
| 기모노 인물 | 9 | 16.89 / 17.32 | 15.07 / 15.78 | 13.47 / 15.21 | 15.17 / 16.92 |
| 노을 | 10 | 18.53 / 19.98 | 16.20 / 18.84 | 13.89 / 15.63 | 16.04 / 16.66 |
| 우산 인물 | 10 | 15.10 / 15.00 | 15.29 / 14.79 | 15.49 / 14.55 | 15.08 / 13.27 |
| 네 장면 합산 | 39 | 15.62 / 15.56 | 14.19 / 13.90 | 12.95 / 12.47 | 14.12 / 12.73 |

기모노의 이마와 볼은 초안 16.19 / 17.31에서 제품 9.42 / 12.47로 낮아졌다. 배합에 쓰지 않은 우산 인물은 100%에서 평균이 15.10에서 15.49로 높아졌고 중앙값은 15.00에서 14.55로 낮아졌다. Ashigrain의 차트·인물에서는 기본 출력보다 제품 100%의 평균이 높았다. 노을의 구름은 제품 적용 후에도 ΔE00 28.08이었다. 이 수치는 네 실물 장면의 공개 도판과 별도의 Ashigrain 디지털 도판에 대한 결과다. Windows 저장과 작업 복원은 같은 번들 룩을 사용해 별도로 확인했다. [45종 저장·복원](PORTFOLIO_RELEASE.md#45종-windows-검증)

우산 인물을 다시 측정할 때는 디지털·실물 원본에서 보관한 크롭과 패치 좌표를 사용한다. `render-film-proof.mjs`에 디지털 크롭, 새 출력 폴더, 룩 ID `lomochrome-color-92-sunkissed-v1`과 `--strength 100`을 넘긴다. 로컬에 보관한 매니페스트 사본의 제품 룩 이미지 경로를 새 PNG로 지정하고 입력 경로를 맞춘 뒤 `compare-film-patches.py`를 실행한다. 기존 초안 및 Metropolis 비교 열까지 재현하려면 매니페스트에 있는 나머지 입력도 함께 준비한다. [우산 인물의 패치별 결과 `lomoColor92SunkissedStudy.product.results.umbrella`](../benchmarks/film-color-reference-results.json)

## Kodak VERITA 200D의 표준 현상 농도 곡선

Kodak의 VERITA 200D 5206과 VISION3 250D 5207 기술자료를 대조했다. 두 그래프의 조건은 주광 5500K, 1/50초, ECN-2, Status M이었다. 5206의 곡선은 PDF 벡터에서 직접 읽었고 5207은 내장 래스터 도판의 실선을 추적했다. 그래프 축을 기준으로 두 곡선에서 31점을 추출했다. 아래 값은 인접 구간의 종점 차이를 스톱 수로 나눈 **네거티브 농도 변화 / 스톱**이며 채널 순서는 R / G / B다. [Kodak H-1-5206 4쪽](https://www.kodak.com/content/pdfs/motion/KODAK-VERITA-200D-5206-7206-technical-information.pdf#page=4) · [Kodak H-1-5207 3쪽](https://www.kodak.com/content/products-brochures/motion-picture/KODAK-VISION3-250D-5207-7207-technical-information.pdf#page=3) · [농도 추출 좌표와 원본 해시 `kodakVerita200DSensitometry`](../benchmarks/film-color-reference-results.json)

| 카메라 스톱 | VERITA 5206 | VISION3 250D 5207 |
| --- | ---: | ---: |
| −7 ~ −4 | 0.106 / 0.098 / 0.097 | 0.052 / 0.058 / 0.051 |
| −4 ~ 0 | 0.159 / 0.150 / 0.179 | 0.138 / 0.161 / 0.159 |
| 0 ~ +4 | 0.150 / 0.143 / 0.179 | 0.142 / 0.167 / 0.161 |
| +4 ~ +7 | 0.097 / 0.073 / 0.118 | 0.108 / 0.134 / 0.125 |

공개 5207 직접 비교 영상은 두 필름 모두 C-41로 처리했다. Film Garden 갤러리에서 같은 번호로 표시된 C-41과 ECN-2 JPEG는 촬영 인물과 구도가 달라 대응 패치 측정에서 제외했다. Photrio의 별도 도판은 파일 요청에 HTTP 403을 반환했다. 표준 현상에서 두 필름을 같은 장면으로 검증할 공개 입력은 아직 확보하지 못했다. 네거티브 농도를 화면 RGB로 변환하려면 스캔과 색 조정 조건도 필요하므로, 이 기록에는 VERITA의 디지털 색차나 제품 LUT를 포함하지 않았다. [5207 비교 촬영](https://www.youtube.com/watch?v=yYnsiK6OOVI) · [Film Garden 현상 갤러리](https://www.filmgardenstore.com/p/album-anh-test-film-kodak-verita-200d.html) · [Photrio 촬영자 기록](https://www.photrio.com/forum/threads/new-motion-picture-film-eastman-kodak-verita-200d-color-negative-film-5206-7206.219832/page-5#post-3009950)

## ILFORD FP4 Plus의 분광 감도와 흑백 계조

ISO 125 흑백 필름의 2850K 감도 도표에서 파장별 정규화 높이를 읽었다. 텅스텐 상대 분포로 보정한 세 대역의 평균을 sRGB 휘도 가중치와 섞어 선형 RGB용 흑백 혼합을 만들었다. 첫 후보는 숲 계조가 가까웠지만 별도 DxO 인물 장면에서 녹색 잔디와 수풀이 어두워졌다. 제품 LUT는 대역 감도 반영량과 암부 대비를 줄이고 명부의 밝기 변화를 완만하게 연결했다. 스캔, 입자, 렌즈와 노출 조건에 따라 달라지는 실제 필름 결과는 별도 검증 대상이다. Elmslie의 실제 FP4·HP5 비교는 현상과 노출이 달라 디지털 색차 시험에 넣지 않았다. [ILFORD 분광 감도](https://www.ilfordphoto.com/amfile/file/download/file/1919/product/690/product_datasheet_fp4plus.pdf#page=1) · [실제 노출·현상 비교](https://www.scotty-elmslie.com/uploads/5/6/3/3/56337819/a_practical_guide_to_film_characteristic_curves__3_.pdf#page=2)

| 소프트웨어 공개 도판 | 패치 | 단순 흑백 평균 / 중앙값 ΔE00 | 초안 100% | 제품 100% |
| --- | ---: | ---: | ---: | ---: |
| darktable 숲 | 10 | 5.37 / 5.49 | 2.15 / 1.67 | 3.82 / 3.47 |
| DxO 크리켓 인물 | 16 | 2.92 / 1.73 | 4.49 / 4.72 | 2.42 / 2.56 |

제품 출력과 기존 HP5 Plus의 색차는 숲에서 각각 3.82 / 3.47과 4.12 / 4.09, 인물에서 2.42 / 2.56과 2.57 / 2.29였다. 숲에서는 기존 P30의 색차가 더 낮았다. 인물 도판의 출처는 Acabashi의 Wikimedia Commons 사진 쌍이며 CC BY-SA 4.0이다. 두 사진을 같은 크기로 줄이고 표준 sRGB로 변환한 사본에 동일 패치를 적용했다. [darktable 도판](https://thegrainarchive.com/styles/ilford-fp4-plus/) · [DxO 인물 도판](https://commons.wikimedia.org/wiki/File:Dunmow_Cricket_Club_1st_XI,_Essex,_England_(1)_Ilford_FP4_Plus_125.jpg)

## Kodak UltraMax 400의 주광·스캔 조건 대조

Kodak E-7023과 공개 비교에 착안해 푸른 피사체의 채도와 중간 밝기를 조정했다. 촬영자가 공개한 Gold 200·UltraMax 400 네 쌍은 서로 다른 카메라로 찍은 두 필름 스캔이다. Gold 스캔을 시작점으로 적용한 후보는 주광 바닷가 두 장면에서 평균과 중앙값이 함께 낮아졌고, 일몰에서는 두 값 모두 높아졌다. Jennifer Stamps의 별도 촬영에서는 +1 현상한 Gold, 정격 UltraMax와 필름별 스캐너 설정이 쓰였다. 두 장면의 평균은 후보 적용 뒤 각각 11.09 → 11.25, 10.60 → 11.01이었다. 같은 디지털 RAW를 쓴 숲에서는 기존 Gold 200이 공개 UltraMax 스타일에 더 가까웠다. 현재 초안은 실험으로 유지한다. [Kodak E-7023](https://kodakprofessional.com/sites/default/files/wysiwyg/KodakUltraMax400TechSheet-1.pdf) · [두 필름 주광과 저녁 촬영](https://note.com/neko_camera/n/n89cd864fc433?hl=en) · [Stamps 현상 비교](https://shootitwithfilm.com/film-comparison-kodak-ultramax-400-vs-kodak-gold-200-pushed-one-stop/)


## 0.1.24 후보 검증

두 초안은 공통 sRGB 가중합, 9점 단조 커브와 기존 색역 압축을 사용한다. 색차는 sRGB 코드값을 선형화한 뒤 D65 CIELAB에서 ΔE00으로 계산했다. 도판에서는 100% 삼선형 LUT를 입력 패치의 각 픽셀에 적용하고 선형 RGB 평균을 비교했다. 사용한 파일의 SHA-256, 입력 RGB, 대응 좌표와 패치별 결과를 기록했다. 공개 비교 파일은 로컬 실험에 사용했다. [재현용 지문과 측정값](../benchmarks/fixtures/film-reference/film-candidates-0.1.24.json)

### Kodak Portra 800

E-4040은 C-41 컬러 네거티브의 피부색, 채도와 노출 관용도를 설명한다. 이를 바탕으로 중성 회색을 유지하고 그림자를 조금 들며 명부 끝을 완만하게 만드는 커브를 설계했다. 9점은 `0.012, 0.141, 0.278, 0.401, 0.522, 0.644, 0.765, 0.883, 0.982`이고 계조 기준에서 뺀 채널 차는 0.95배다. 두 값은 공개 룩 대조 전에 고정한 창작 설계값이다. 현상 농도, 스캐너, 반전과 인화 조건은 별개의 변수다. Hildebrand가 공개한 여러 Portra 800 롤의 보정 스캔과 각 롤에서 한 장씩 다시 받은 무조정 스캔도 그 차이를 보여 준다. 해당 실촬영 자료는 비교용 디지털 입력이 없어 ΔE00 표에서 제외했다. [Kodak E-4040](https://kodakprofessional.com/sites/default/files/2025-07/e4040.pdf) · [Hildebrand의 Portra 800 촬영·재스캔](https://www.kimhildebrand.com/kodak-portra-800-film-rated-4-ways/)

G’MIC의 기본 Portra 800 ZIP 속 13³ `.cube`를 기준으로 자체 합성 패치 25개를 비교했다. 같은 페이지의 64³ Hald PNG는 RGB16으로 읽어 형식 간 차이도 쟀다. 색 공간 태그가 없는 두 자료에는 디스플레이 sRGB를 가정했다. 두 자료는 같은 배포처의 디지털 변환이며 그 결과를 조리법에 사용하지 않았다. [G’MIC 공개 Portra 800](https://gmic.eu/color_presets/negative_new_sample_1.html)

| 합성 패치 | 수 | 무효과 | 기존 Portra 400 | 기존 Portra 160NC | 초안 | G’MIC Hald |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 중성 | 11 | 3.96 / 3.08 | 4.31 / 4.00 | 2.65 / 2.20 | 3.27 / 2.86 | 1.09 / 0.95 |
| 피부 예시색 | 6 | 7.89 / 7.82 | 8.43 / 8.02 | 5.54 / 5.45 | 7.02 / 6.76 | 1.19 / 1.05 |
| 기타 유채색 | 8 | 6.46 / 5.96 | 7.43 / 6.45 | 5.26 / 5.18 | 6.01 / 5.22 | 1.13 / 1.20 |

각 셀은 기준 `.cube`에 대한 평균 / 중앙값 ΔE00이다. 초안의 중성 11점은 RGB 채널 차가 0이었고 피부 6점의 최대 색상각 이동은 0.49°였다. G’MIC `.cube`의 피부 표본은 최대 12.86° 움직였으며 128 회색은 초안 L* 55.77, G’MIC L* 62.62였다. 초안과 기존 PRO 400H의 평균 색차는 중성 0.24, 피부 1.08이었다.

별도 확인에서는 The Grain Archive의 같은 RAW에서 나온 darktable 적용 전후 해변 오두막 도판을 사용했다. 지붕, 구름, 오두막, 울타리, 바다, 풀과 모래 10패치에서 무효과 평균 / 중앙값은 4.77 / 5.26, 초안은 4.94 / 5.37이었다. 이 도판에는 피부가 없다. G’MIC에서는 기존 Portra 160NC가 초안보다 세 그룹 모두 가까웠고, 별도 도판에서는 초안이 무효과보다 멀었다. Portra 800 초안은 실험으로 보류했다. [The Grain Archive의 darktable 전후 도판](https://thegrainarchive.com/films/kodak-portra-800/)

### Kodak VISION3 200T

Kodak H-1-5213은 3200 K에서 EI 200, 85 필터를 쓴 주광에서 EI 125, ECN-2 현상을 지정한다. 노출·농도 도표와 스캔 설명을 검토했다. 표시 RGB 쌍은 별도로 찾아 Valvula의 텅스텐 실내 컷을 확보했다. 원자료 설명은 5213을 표준 ECN-2로 현상해 Scanity로 2K 10비트 로그 스캔하고, 같은 장면의 Alexa XT를 3200 K로 설정했다고 기록한다. 웹 도판은 카메라별 1차 색보정과 채도가 반영된 320×180 PNG다. [Kodak H-1-5213](https://www.kodak.com/content/products-brochures/motion-picture/KODAK-VISION3-200T-5213-7213-technical-information.pdf) · [Valvula의 대응 촬영과 후반 작업](https://www.cinematography.net/Valvula/valvula-2014.html)

초안은 광원 색을 임의로 더하지 않고 명부 끝의 경사를 낮췄다. 커브 9점은 `0.006, 0.119, 0.246, 0.377, 0.507, 0.637, 0.765, 0.884, 0.981`이며 채널 차는 0.97배다. 색 공간 태그가 없는 웹 PNG는 디스플레이 sRGB로 가정했다. 같은 세팅에서 자세와 카메라 프레이밍이 다른 두 프레임에 이마·볼과 밝은 블라인드 등 대응 부위를 지정했다. 각 셀은 5213 웹 도판에 대한 평균 / 중앙값 ΔE00이다. [패치 위치·파일 지문](../benchmarks/fixtures/film-reference/film-candidates-0.1.24.json)

| Alexa XT → 5213 웹 도판 | 패치 | 무효과 | 초안 | 기존 250D | 기존 500T |
| --- | ---: | ---: | ---: | ---: | ---: |
| 휴대폰 든 인물 | 6 | 3.60 / 3.34 | 3.69 / 3.32 | 3.52 / 3.18 | 6.15 / 5.80 |
| 정면 인물 | 6 | 8.47 / 8.10 | 8.60 / 8.38 | 8.73 / 8.24 | 9.80 / 9.65 |

밝은 블라인드는 두 프레임에서 가까워졌고 이마와 볼은 모두 멀어졌다. 웹 도판 한 세팅과 두 카메라의 개별 색보정으로는 5213의 고유 색과 명암을 분리하기 어려워 보류했다. 링크 확인에서 필름·Alexa RAW ZIP은 HTTP 200, 측정한 첫 쌍의 고해상도 5213 DPX는 404, Alexa TIFF는 200이었다. 측정에는 확보한 웹 PNG를 사용했다. UltraMax 400의 보류 근거는 앞 절에 기록했다. [Valvula 자료](https://www.cinematography.net/Valvula/valvula-2014.html) · [UltraMax 400의 기존 대조](#kodak-ultramax-400의-주광스캔-조건-대조)
