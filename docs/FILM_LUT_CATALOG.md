# 필름 LUT 카탈로그

번들 LUT 46개의 조리법과 출처다. 필름과 현상 공정에서 착안한 창작 룩이며, 디지털 사진과 양화 스캔에 적용한다. 실물 필름의 색은 노출, 광원, 현상, 인화 및 스캔 조건에 따라 달라진다. [룩별 조리법](#조리법) · [실물 결과와 색 대조](FILM_COLOR_REFERENCE.md) · [45종 Windows 기준선](#45종-windows-기준선)

## 형식과 재생성

- 입출력은 디스플레이용 sRGB 코드값 `[0, 1]`이다. 3D 격자는 축당 33개, 파일당 RGB 표본 35,937개다. 행은 B 바깥, G 중간, R 안쪽 순서다. 제품의 외부 LUT 경로는 격자 사이에 삼선형 보간을 사용한다.
- ASCII `.cube`의 줄 끝은 LF이고 마지막 줄 뒤에도 LF가 있다. 카탈로그는 `apps/editor/src/filmCatalogData.ts`의 `bundledFilmData`다. 각 항목의 SHA-256은 헤더와 줄 끝을 포함한 실제 `.cube` 바이트에서 계산한다. Git에서도 이 바이트를 그대로 보존한다. 통합 이후 룩 바이트를 바꾸면 버전 식별자를 올린다.
- Windows 저장과 복원을 확인한 룩의 SHA-256은 버전별로 고정한다. 생성 결과와 매니페스트의 해시가 같이 바뀌어도 시험이 과거 바이트 변경을 검출한다. [검증된 카탈로그 해시](../benchmarks/fixtures/film-reference/catalog-approved-sha256.json)
- `discontinued`는 제조사 자료와 발표 기록을 통해 단종을 확인한 PRO 400H, Kodachrome 64, Portra 160NC, ADOX Color Implosion, ETERNA 400T, FP-100C, ASTIA 100F에 표시했다. 다른 항목의 `unspecified`는 판매 상태에 대한 판단을 유보한 값이다. [Fujifilm PRO 400H 단종 공지](https://asset.fujifilm.com/master/americas/files/2021-01/d9e17c996c1e3529f4405227a1525628/WebnoticeDiscontinuation2.pdf) · [Fujifilm 영화용 촬영 필름 출하 종료](https://www.fujifilm.com/jp/ja/news/list/3339) · [Fujifilm USA FP-100C 단종 답변 전재](https://photographybay.com/2016/02/29/fujifilm-fp-100c-ends-production-peel-apart-film-is-officially-dead/) · [ASTIA 100F 35mm 판매 종료 발표](https://dc.watch.impress.co.jp/docs/news/414598.html) · [ASTIA 100F 120·220 및 시트 판매 종료 발표](https://dc.watch.impress.co.jp/docs/news/475396.html) · [Kodak 연혁](https://www.kodak.com/en/company/page/milestones/) · [Kodak Portra 160NC 교체 발표](https://www.prnewswire.com/news-releases/kodak-continues-to-bring-new-professional-films-to-market-with-kodak-professional-portra-160-film-116589713.html) · [ADOX 단종 제품](https://www.adox.de/discontinued-products/)
- 목록의 색 견본은 같은 피부색·식생·하늘·회색 격자점의 출력이다. 한글 별칭과 견본은 선택 화면의 메타데이터이며 작업 파일의 LUT 이름과 SHA-256은 같은 `.cube` 바이트를 가리킨다.

저장소 루트에서 일치 검사와 카탈로그 시험을 실행한다. 생성이 필요하면 `--check`를 빼고 실행한다. 이 경우 번들 `.cube`와 카탈로그 매니페스트를 갱신한다. [생성기](../benchmarks/fixtures/generate-film-catalog.mjs) · [고정 해시와 수치 시험](../benchmarks/fixtures/film-catalog.test.mjs)

```powershell
node benchmarks/fixtures/generate-film-catalog.mjs --check
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test benchmarks/fixtures/film-catalog.test.mjs
```

## 조리법

대부분의 룩은 sRGB 코드의 가중합 `0.2126 R + 0.7152 G + 0.0722 B`를 계조 기준으로 쓴다. 코드값에 대한 가중합이며 선형광의 휘도는 별도 계산이다. 0부터 1까지 같은 간격으로 둔 9개 점을 단조 3차 Hermite 보간으로 연결한다. 원래 채널에서 기준값을 뺀 차에 룩별 계수를 주고 커브 출력과 합친다. 채널의 경계까지 남은 범위 중 72%부터 완만하게 압축한다. 이 압축은 고채도에서 색상에도 영향을 줄 수 있다. 점과 계수는 아래의 특성을 구현하기 위해 정한 설계값이다.

표의 설계 근거는 제조사 기술 자료, 연구 보고서 또는 공정 설명이다. 공개 색 대조의 ‘비교 열’은 다른 필름이나 디지털 룩을 목표로 삼은 같은 표에서의 결과를 뜻한다. ‘—’는 해당 룩의 공개 패치 실측 기록이 없는 항목이다. 45종의 합성 LUT 검증과 Windows 저장 근거는 아래에 있다. [색 대조의 범위와 한계](FILM_COLOR_REFERENCE.md#어떤-자료를-비교했나) · [45종 검증 결과](#45종-windows-기준선)

| 룩 | 조리법 | 설계 근거 | 공개 색 대조 |
| --- | --- | --- | --- |
| Fujicolor PRO 400H | 제조사가 설명한 중성 회색과 매끄러운 피부 계조를 따라 양 끝의 기울기를 완만하게 두고, 세 채널의 차를 같은 비율 0.88로 줄였다. | [Fujifilm 제품 자료](https://www.fujifilm.com/us/en/business/professional-photography/film/pro-400h) | [Superia 실물·DxO 비교 열](FILM_COLOR_REFERENCE.md#superia-200의-dxo-인물과-실물-스튜디오-대조) · [ASTIA 실물·상용 비교 열](FILM_COLOR_REFERENCE.md#fujichrome-astia-100f의-인물-색-대조) |
| Kodak VISION3 500T | Kodak이 설명한 여유 있는 밝은 계조에서 착안해 밝은 끝의 기울기를 낮췄다. 채널 차는 0.94배로 두고, 그림자 쪽에서 파랑을 늘리고 빨강을 줄이는 창작 색을 추가했다. 색 이동은 밝은 쪽으로 갈수록 약해진다. | [Kodak 500T 자료](https://www.kodak.com/en/motion/product/camera-films/500t-5219-7219/) | [실물 2383 인화·FilmMatch](FILM_COLOR_REFERENCE.md#500t와-2383-인화-룩) |
| Kodak AEROCHROME III 1443 | 항공 가색의 명암 분리를 표현하기 위해 S형 커브를 썼다. 녹색 우세를 부드럽게 찾아 빨강을 높이고 초록을 낮춘다. 원래의 빨강 성분 일부를 초록으로, 파랑 성분 일부를 청록과 파랑으로 보낸다. 녹색 페인트와 식생처럼 가시광 RGB가 같은 입력은 같은 색으로 처리된다. 실제 근적외선 반사율을 판독하려면 적외선 데이터가 필요하다. | [Kodak 항공 필름 자료 AS-57](https://www.kodak.com/content/pdfs/amc/Specifications-and-Characteristics-of-KODAK-Aerial-Films-datasheet-EN.pdf) · [Kodak AS-77 보관본](https://125px.com/docs/unsorted/kodak/EN_ti2562.pdf) | [가시 RGB와 근적외선의 한계](FILM_COLOR_REFERENCE.md#가시-rgb-흑백과-근적외선-촬영-비교) |
| Kodak Ektachrome E100 | Kodak이 설명한 중성 회색과 적당히 높인 채도에서 착안했다. 가운데 기울기를 키운 S형 커브와 채널 차의 최대 1.18배 증폭을 썼다. 주황·갈색 쪽은 증폭을 줄여 피부 예시의 색상이 크게 움직이지 않도록 했다. | [Kodak E100 자료](https://www.kodak.com/en/still-film/product/professional/ektachrome-e100-film/) | [Provia 실물·DxO 비교 열](FILM_COLOR_REFERENCE.md#provia-100f의-실물-스캔과-dxo-대조) |
| ILFORD HP5 Plus | 중간 대비를 위해 완만한 S형 커브를 썼다. 가시 RGB를 `0.28 R + 0.61 G + 0.11 B`로 합쳐 중간톤을 분리하고, 한 커브의 결과를 세 채널에 똑같이 기록한다. 가중치는 디지털 흑백 혼합용이다. | [ILFORD HP5 PLUS 자료](https://www.ilfordphoto.com/hp5-plus-sheet-film) | [DxO TRI-X 비교 열](FILM_COLOR_REFERENCE.md#tri-x-400-후보와-dxo-filmpack-화면-비교) · [P30 스타일 비교 열](FILM_COLOR_REFERENCE.md#ferrania-p30-mkii와-film-washi-e의-흑백-대조) |
| Lomography Redscale XR | 공식 예시의 빨강·주황·노랑 방향을 택했다. 같은 계조 기준에 빨강을 먼저 올리고 초록과 파랑은 밝을수록 따라오는 세 커브를 적용한다. 입력 고유색의 차는 R/G/B에 0.32/0.24/0.13배 남겼다. | [Lomography Redscale XR 자료](https://shop.lomography.com/us/lomography-redscale-xr-35-mm-iso-50-200) | [RED 125 실물 스캔 비교 열](FILM_COLOR_REFERENCE.md#harman-red-125의-노출과-스캔-대조) |
| LomoChrome Purple | 공식 가이드에 따라 녹색은 보라, 노랑은 분홍, 파랑은 청록 방향으로 옮긴다. 회색 커브 위에 녹색 우세, 노랑, 파랑의 성분을 완만한 색상 범위에서 분리해 각각의 R/G/B 차에 더한다. | [Lomography Purple 가이드](https://www.lomography.com/magazine/353954-guide-to-lomography-color-shifting-film-stocks-lomochrome-purple) | [Switch Azure 제조사 도식 비교 열](FILM_COLOR_REFERENCE.md#harman-switch-azure의-빨강과-파랑-교환) |
| FOMAPAN R 100 | ISO 100 전정색성 흑백 리버설에서 착안했다. `0.34 R + 0.58 G + 0.08 B`를 단조 커브에 통과시켜 세 채널을 같은 값으로 쓴다. HP5 Plus와 비교해 중간톤의 경사를 높이고 명부의 구분을 남겼다. | [Foma 기술 자료](https://www.foma.cz/fr/foampan-r-100) | — |
| Kodak Kodachrome 64 | 주광용 K-14 컬러 리버설에서 착안했다. 짙은 암부와 색상별 채도 변화를 주고 암부·명부의 양 끝으로 갈수록 색차를 줄인다. | [Kodak E-88 기술 자료](https://125px.com/docs/film/kodak/e88-2009_06.pdf) | [연구 도판, 감도 미기재](FILM_COLOR_REFERENCE.md#컬러-리버설의-공개-도판-대조) · [RawPedia Hald](FILM_COLOR_REFERENCE.md#rawtherapee-공개-컬렉션과의-대조) |
| Fujichrome Velvia 50 | 짙은 그림자와 강한 중간톤 대비를 주고 녹색과 파랑의 채도를 높였다. | [Fujifilm Velvia 50](https://www.fujifilm.com/us/en/business/professional-photography/film/velvia-50) | [연구 도판](FILM_COLOR_REFERENCE.md#컬러-리버설의-공개-도판-대조) · [실물 풍경과 RawPedia](FILM_COLOR_REFERENCE.md#rawtherapee-공개-컬렉션과의-대조) · [DxO](FILM_COLOR_REFERENCE.md#dxo-photolab-컬러-룩과-같은-입력-대조) |
| Harman Phoenix II 200 | 어둡고 밝은 계조를 나눠 두고 주황과 빨강 계열의 색차를 강조했다. | [Harman Phoenix II](https://www.harmanphoto.co.uk/harman-phoenix-ii-35mm) | — |
| ORWO Wolfen NC500 | 어두운 곳의 채도를 낮추고 중간톤에서 녹색을 구분하기 쉽게 남겼다. | [ORWO NC500](https://orwo.shop/products/wolfen-nc500) | [NC400 공개 룩의 비교 열](FILM_COLOR_REFERENCE.md#orwo-wolfen-nc400과-공개-디지털-룩-대조) |
| FOMA Ortho 400 | 가시 RGB에서 초록에 높은 비중을 두고 빨강의 비중을 낮추어 흑백 명암으로 바꾼다. | [FOMA Ortho 기술 자료](https://www.foma.cz/es/es/fomaortho) | — |
| Kodak Eastman Double-X | 중간 밝기 이하의 대비를 높이고 밝은 부분을 서서히 연결하는 흑백 룩이다. | [Kodak Double-X](https://www.kodak.com/en/motion/product/camera-films/eastman-double-x-black-white-5222-7222/) | [DxO TRI-X 비교 열](FILM_COLOR_REFERENCE.md#tri-x-400-후보와-dxo-filmpack-화면-비교) · [P30 스타일 비교 열](FILM_COLOR_REFERENCE.md#ferrania-p30-mkii와-film-washi-e의-흑백-대조) |
| LomoChrome Turquoise | 따뜻한 색은 파랑과 청록, 녹색은 에메랄드, 파란색은 황금빛으로 이동시킨다. | [Lomography 색 이동 가이드](https://www.lomography.com/school/what-are-lomochrome-films-fa-g3ebpber) | [Switch Azure 제조사 도식 비교 열](FILM_COLOR_REFERENCE.md#harman-switch-azure의-빨강과-파랑-교환) |
| Kodak VISION3 500T - 2383 Print | 화면용 2383 인화 웹본의 색표로 계수를 맞추고 암부·명부와 피부색의 급격한 변화를 줄였다. 기존 500T와 별도의 룩이다. | [Kodak 2383](https://www.kodak.com/en/motion/product/post/print-films/vision-color-2383-3383/) | [실물 인화·FilmMatch](FILM_COLOR_REFERENCE.md#500t와-2383-인화-룩) · [2393 상용 도판 비교 열](FILM_COLOR_REFERENCE.md#kodak-vision-premier-2393-인화의-공개-소프트웨어-도판-대조) |
| ADOX Color Implosion | 단종된 실험용 컬러 네거티브에서 착안했다. 차분한 회색 축에 청록과 노랑의 색 이동을 주고 빨강을 선별해 강조한다. | [ADOX Color Implosion](https://www.adox.de/adox-color-implosion/) | — |
| CineStill 800T | 저조도 텅스텐용 필름의 색에서 착안해 중간톤과 밝은 회색에 푸른 기를 더하고 따뜻한 광원의 색을 남긴다. 할레이션은 이 픽셀별 변환의 범위 밖이다. | [CineStill 광원 가이드](https://help.cinestillfilm.com/hc/en-us/articles/360028874452-What-type-of-light-is-CineStill-800Tungsten-made-for) | [TE226·종이 차트 실물 스캔](FILM_COLOR_REFERENCE.md#cinestill-800t-스캔-원본과-비교) |
| Kodak Panatomic-X Aerographic II 2412 | 항공 흑백으로 분류한다. 적색까지 감도가 확장된 필름 설명을 참고해 가시 RGB에서 빨간 지붕은 밝게, 파란 하늘은 어둡게 표현한다. | [Kodak 항공 필름 자료](https://www.kodak.com/content/pdfs/amc/Specifications-and-Characteristics-of-KODAK-Aerial-Films-datasheet-EN.pdf) | — |
| LomoChrome Metropolis 2021 | 짙은 그림자와 낮은 기본 채도를 두고 붉은 계열을 살린다. | [Lomography 2021년판](https://shop.lomography.com/world/catalog/product/view/id/25984/s/2021-lomochrome-metropolis-120-iso-100-400/category/2421/) | [Kodak 현상 도판 비교 열](FILM_COLOR_REFERENCE.md#bleach-bypass-현상-도판) · [Sun-kissed 실물 스캔 비교 열](FILM_COLOR_REFERENCE.md#sun-kissed의-명부와-중성-계조-수정) |
| Kodak Aerocolor IV 2460 | 항공 컬러 분류에 추가했다. 지표의 녹색과 붉은색을 남기고 옅은 청회색의 푸른 기를 줄인다. | [Kodak AS-2652](https://www.kodak.com/content/pdfs/amc/KODAK-AEROCOLOR-IV-Negative-Film-2460-datasheet-en.pdf) | — |
| Kodak VISION3 250D | 주광용 영화 네거티브에서 착안했다. 회색과 피부의 색상각을 유지하고 밝은 쪽의 대비를 완만하게 낮춘다. | [Kodak H-1-5207](https://www.kodak.com/content/products-brochures/motion-picture/KODAK-VISION3-250D-5207-7207-technical-information.pdf) | [ASC 50D 실촬영 비교 열](FILM_COLOR_REFERENCE.md#asc의-kodak-5203-실촬영-자료) · [VERITA와 네거티브 농도 비교](FILM_COLOR_REFERENCE.md#kodak-verita-200d의-표준-현상-농도-곡선) |
| ADOX Scala 50 | 초전정색성 흑백 리버설에서 착안해 붉은 피사체의 회색을 밝히고 깊은 검정과 높은 중간톤 대비를 둔다. | [ADOX Scala 50](https://www.adox.de/scala50-en/) | — |
| CineStill REDRUM 120 | 800T 유제를 사용한 한정판 레드스케일을 참고했다. 짙은 적색과 호박색 영역의 녹색 채널을 다르게 처리해 붉은 피사체와 노란 조명을 구분한다. | [CineStill REDRUM](https://cinestillfilm.com/collections/cinestill-processing-supplies/products/redrum-red-scale-color-negative-film-iso-200-120-roll) | [RED 125 실물 스캔 비교 열](FILM_COLOR_REFERENCE.md#harman-red-125의-노출과-스캔-대조) |
| ILFORD XP2 SUPER | C-41 크로모제닉 흑백 필름에서 착안했다. HP5 Plus보다 어두운 회색을 밝게 만들고 밝은 회색과 흰색 사이의 출력 간격을 넓혔다. | [ILFORD XP2 SUPER](https://www.ilfordphoto.com/amfile/file/download/file/1909/product/703/XP2) | — |
| Fujifilm instax WIDE Color | 주광용 컬러 즉석 필름에서 착안했다. 회색과 피부색을 가깝게 유지하고 파란 하늘과 초록 식생의 채도를 선택적으로 높인다. | [Fujifilm WIDE 자료](https://www.fujifilm.com/us/en/consumer/instax/film/wide/2-pack) · [데이터시트](https://asset.fujifilm.com/master/apac/files/2020-06/acf110878e2c263a1a0c13b762fb1cbe/instax_datasheet.pdf) | [동일 피사체의 실물 스캔](FILM_COLOR_REFERENCE.md#즉석-필름의-동일-피사체-비교) · [DxO Instax](FILM_COLOR_REFERENCE.md#dxo-photolab-컬러-룩과-같은-입력-대조) |
| Polaroid Color SX-70 Warm Fade | 따뜻한 환경에서 현상한 SX-70의 발색에서 착안했다. 검정을 밝히고 대비를 낮추며 중간톤에서 황적색이 보이도록 설계했다. | [Polaroid SX-70 자료](https://www.polaroid.com/en_us/products/color-sx70-instant-film) · [높은 온도에서 촬영한 예시](https://support.polaroid.com/hc/en-us/articles/360001773028-Hot-weather-shooting-tips) | [동일 피사체의 실물 스캔](FILM_COLOR_REFERENCE.md#즉석-필름의-동일-피사체-비교) |
| Fujicolor ETERNA 400T | 8583·8683 텅스텐용 네거티브에서 착안했다. 밝은 계조의 간격을 남기고 그림자를 들어 올리며 회색은 중성으로 유지한다. | [Fujifilm 영화 필름 매뉴얼 보존본](https://vfxcamdb.com/wp-content/uploads/2015/06/fujifilm_motion_picture_film_manual.pdf#page=11) · [Fujifilm 원 기술 연구](https://asset.fujifilm.com/www/jp/files/2019-10/a8547a4ff58d5402b2c3e0fa146b05af/rd_report_ff_rd051_004.pdf) | — |
| Rollei INFRARED Visible RGB | 가시 RGB를 받는 흑백 창작 룩이다. 녹색의 비중을 높이고 파란 하늘의 회색값을 낮춘다. 근적외선 반사율을 얻으려면 별도 촬영 데이터가 필요하다. | [Rollei 데이터시트](https://www.rolleianalog.com/wp-content/uploads/2021/07/INFRARED_Data-Sheet_EN_R210701.pdf) | [EPFL 가시광·근적외선 촬영](FILM_COLOR_REFERENCE.md#가시-rgb-흑백과-근적외선-촬영-비교) |
| Fujifilm FP-100C | 박리형 컬러 즉석 필름에서 착안했다. 중성 회색과 피부색을 유지하고 instax WIDE보다 하늘과 식생의 채도를 낮춘다. | [Fujifilm 기술 자료](https://asset.fujifilm.com/www/us/files/2020-03/d52487c5c6f84e7f935c299491c5c1ff/ProfessionalFilmDataGuide.pdf#page=35) | [RawPedia Hald](FILM_COLOR_REFERENCE.md#rawtherapee-공개-컬렉션과의-대조) · [DxO](FILM_COLOR_REFERENCE.md#dxo-photolab-컬러-룩과-같은-입력-대조) |
| Bleach Bypass | `현상 효과` 분류에 표시한다. 은이 일부 남는 현상에서 착안해 그림자를 어둡게 하고 중간톤 대비를 높이며 색의 채도를 낮춘다. Kodak 도판 두 장면에서 50% 적용 시 기본 출력보다 평균 색차가 낮았다. | [Kodak 현상 자료](https://www.kodak.com/en/motion/page/processing-techniques/) | [Kodak 현상 도판](FILM_COLOR_REFERENCE.md#bleach-bypass-현상-도판) · [RawPedia Hald](FILM_COLOR_REFERENCE.md#rawtherapee-공개-컬렉션과의-대조) |
| Kodak TRI-X 400 | 400TX 전정색성 흑백 네거티브에서 착안했다. HP5보다 어두운 중간톤을 깊게 두고 밝은 회색을 분리한다. | [Kodak F-4017](https://kodakprofessional.com/sites/default/files/wysiwyg/pro/resources/f4017_TriX.pdf) | [DxO·RawPedia](FILM_COLOR_REFERENCE.md#tri-x-400-후보와-dxo-filmpack-화면-비교) |
| Agfacolor Ultra 50 Professional | Agfa-Gevaert 자료의 높은 채도와 옅은 색 강조에서 착안했다. 옅은 노랑·녹색의 채도를 높이고 피부와 중성은 안정적으로 유지한다. | [Agfa 기술 자료 보존본](https://cacreeks.com/photos/agfaPro.pdf#page=2) | [Superia 실물·DxO 비교 열](FILM_COLOR_REFERENCE.md#superia-200의-dxo-인물과-실물-스튜디오-대조) |
| Fujichrome Provia 100F | RDP III 주광용 리버설에서 착안했다. E100보다 어두운 회색을 밝히고 회색 중간톤의 대비를 완만하게 두며, Velvia보다 파란색의 채도를 낮췄다. | [Fujifilm Provia 100F](https://www.fujifilm.com/us/en/business/professional-photography/film/provia-100f) | [실물 스캔·DxO·RawPedia](FILM_COLOR_REFERENCE.md#provia-100f의-실물-스캔과-dxo-대조) |
| Agfachrome RSX II 50 Professional | 주광용 저감도 리버설에서 착안했다. Provia보다 깊은 그림자와 높은 중간톤 대비를 주고, 밝은 쪽은 부드럽게 연결하며 피부색의 색상 변화를 줄였다. | [Agfa RSX II 기술 자료 보존본](https://125px.com/docs/film/agfa/FPD1e.pdf#page=8) | [Provia 실물·DxO 비교 열](FILM_COLOR_REFERENCE.md#provia-100f의-실물-스캔과-dxo-대조) |
| Ferrania P30 MkII | 재출시 전정색성 흑백 필름의 깊은 암부와 계조 전이에서 착안했다. TRI-X, Double-X, Scala 50보다 어두운 회색을 낮추고 검정 근처와 밝은 회색에 단계 차이를 남겼다. | [Ferrania의 판형 비교](https://www.filmferrania.com/news/p30-vs-p30) | [The Grain Archive의 darktable 스타일](FILM_COLOR_REFERENCE.md#ferrania-p30-mkii와-film-washi-e의-흑백-대조) |
| Fujicolor Superia 200 | 주광용 컬러 네거티브 자료에서 언급한 녹색과 보라색에 채도를 선별 적용했다. 중성 회색과 피부에 가까운 주황은 변화폭을 줄였다. | [Fujifilm AF3-026E](https://asset.fujifilm.com/www/ca/files/2020-09/1b80436a2e0cefe4d8348f094c345795/AF3-026E.pdf) | [실물 스튜디오·DxO](FILM_COLOR_REFERENCE.md#superia-200의-dxo-인물과-실물-스튜디오-대조) |
| Film Washi E PCB | 회로기판용 산업 필름의 낮은 녹색 감도에서 착안했다. 가시 RGB를 `0.55 R + 0.08 G + 0.37 B`로 합성하고 중간톤 대비를 높였다. | [Film Washi E 데이터시트](https://filmwashi.com/datasheet/E_en.pdf) | [darktable P30 스타일 비교 열](FILM_COLOR_REFERENCE.md#ferrania-p30-mkii와-film-washi-e의-흑백-대조) |
| Cross Process E6 | Digibase CN 200의 C-41과 E-6 비교 도판에서 배합했다. 중간톤에서 B와 R이 G보다 높고, 검정과 흰색 끝은 중성으로 둔다. | [MACO 기술 자료](https://www.fotoimpex.com/shop/images/products/media/56765_5_PDF-Datasheet.pdf#page=4) | [정상·교차 현상 도판](FILM_COLOR_REFERENCE.md#교차-현상의-방향과-강도-대조) |
| Harman Switch Azure | `가색 컬러` 목록에 표시한다. 빨강과 파랑을 교환하고 초록과 회색을 유지한다. HARMAN 색 도식에서 Turquoise 및 Purple의 결과와 별도로 대조했다. | [HARMAN B26 기술 자료](https://www.freestylephoto.com/static/pdf/product_pdf/harman/Azure_data_sheet_B26.pdf#page=1) | [제조사 도식의 7패치](FILM_COLOR_REFERENCE.md#harman-switch-azure의-빨강과-파랑-교환) |
| Kodak Portra 160NC | 형식 변환을 거친 2005년 ColorChecker 기준색과 NCPS의 160NC-2 스캔 12패치로 보정 계수를 만들었다. 계수의 적용량을 절반으로 낮추고 회색에서 색 이동을 억제한다. 제품 목록의 단종 필터로 찾을 수 있다. | [Kodak E-4040](https://business.kodakmoments.com/sites/default/files/files/resources/KODAK-PROFESSIONAL-PORTRA160nc160vc400nv400vc800.pdf#page=1) | [NCPS 스캔·DxO 연구와 인물](FILM_COLOR_REFERENCE.md#단종-kodak-portra-160nc-색표와-별도-사진-대조) |
| Two-Color Print | 선형 RGB를 빨강과 초록의 두 가상 촬영 기록으로 축소한다. 평균 신호로 명암을 정하고 두 기록의 차이로 따뜻한 빨강과 청록을 만든다. 같은 두 기록에 떨어지는 색 쌍은 보간 후에도 한 코드 안에서 같은 출력을 냈다. | [George Eastman Museum의 공정 설명](https://www.eastman.org/technicolor/technology/two-color-process) | [두 상용 제품의 공개 도판](FILM_COLOR_REFERENCE.md#초기-영화-2색-인화와-상용-도판-대조) |
| HARMAN RED 125 | EI 50 Noritsu 스캔의 8개 영역에 맞춰 REDRUM의 빨강 우세 계조를 밝힌다. 각 채널의 밝은 회색 단계를 보존하도록 보정량을 제한했다. 별도 EI 50 장면에서 기존 레드스케일 두 종보다 평균 색차가 낮았다. | [HARMAN 제품 자료](https://www.harmanphoto.co.uk/harman-red-125-35mm) | [노출별 실물과 Frontier·Noritsu](FILM_COLOR_REFERENCE.md#harman-red-125의-노출과-스캔-대조) |
| Fujichrome ASTIA 100F | 후지필름이 공개한 인물 도판에서 착안했다. 밝은 피부색에 파랑을 소폭 더해 노란 기를 완화하고, 어두운 녹색의 색차를 조절한다. 단종과 리버설 필터 검색을 지원한다. | [후지필름 자료](https://asset.fujifilm.com/www/jp/files/2024-04/5aabd425a442d98c30e91ca1bd12f4b8/datasheet_astia100f_01.pdf#page=1) | [후지필름 연구·실물·상용 도판](FILM_COLOR_REFERENCE.md#fujichrome-astia-100f의-인물-색-대조) |
| LomoChrome Color 92 Sun-kissed | 공개 주광 스캔에서 착안해 푸른색을 부드럽게 줄이고 분홍과 보라에 따뜻한 방향의 색 이동을 준다. 회색은 중성에 가깝게 유지한다. 로모그래피 분류에서 `선키스드`와 `썬키스드`로 검색할 수 있다. | [Lomography 제품 자료](https://shop.lomography.com/eu/lomochrome-color-92-sun-kissed-35-mm-iso-400) | [실물 스캔·Metropolis·Ashigrain](FILM_COLOR_REFERENCE.md#sun-kissed의-명부와-중성-계조-수정) |
| ILFORD FP4 Plus 125 | 분광 감도 그래프에서 읽은 세 밴드의 상대 응답을 선형 RGB 혼합에 반영한다. 중간 밝기를 나누고 명부의 기울기를 완만하게 줄인다. | [ILFORD 데이터시트 1쪽](https://www.ilfordphoto.com/amfile/file/download/file/1919/product/690/product_datasheet_fp4plus.pdf#page=1) · [추출 좌표와 혼합 계수](../benchmarks/fixtures/film-reference/ilford-fp4-projection.json) | [darktable 숲·DxO 인물](FILM_COLOR_REFERENCE.md#ilford-fp4-plus의-분광-감도와-흑백-계조) |

상업용 Dehancer는 노출별 필름 타깃을 촬영하고 네거티브를 광학 인화해 프로파일을 만든다고 설명한다. 이 작업은 공개 제조사 자료의 정성적 설명으로부터 표시용 커브와 계수를 직접 설계했다. [Dehancer 프로파일 제작 방식](https://www.dehancer.com/learn/articles/how-we-build-film-profiles)

오픈소스 darktable의 LUT 3D 모듈은 LUT 적용 색공간을 선택하고 사면체·삼선형·피라미드 보간을 제공한다. 여기서는 이식 시 구분할 수 있도록 sRGB 입출력을 명시하고 PhotoFrameStudio의 기존 삼선형 경로를 검사했다. 양쪽 제품의 공개 문서는 입력 조건과 제작 방식 비교에 활용했다. [darktable LUT 3D 매뉴얼](https://docs.darktable.org/usermanual/5.8/en/module-reference/processing-modules/lut-3d/)

## 검증 결과

2026-12-04 KST 첫 일곱 룩은 Node v22.23.2와 고정 LightCraft WASM에서 두 차례 연속 재생성 및 시험했다. 8개 생성 파일의 바이트와 16개 계측 기록이 두 실행에서 각각 일치했다. 후속 비교에서 리버설 룩 두 종을 추가할 때 기존 일곱 LUT의 SHA-256을 모두 유지했다. [첫 실행 로그](../benchmarks/film-catalog-validation.log)

| 룩 | 회색 50% 출력 RGB8 | 피부 패치 최대 ΔE76 | 격자 셀 중심 보간 오차 p99 / 최대 |
| --- | --- | ---: | ---: |
| PRO 400H | 133 / 133 / 133 | 4.77 | 0.001980 / 0.003124 |
| VISION3 500T | 129 / 133 / 137 | 5.76 | 0.002387 / 0.003705 |
| AEROCHROME III 1443 | 134 / 134 / 134 | 29.60 | 0.005894 / 0.010663 |
| Ektachrome E100 | 129 / 129 / 129 | 4.90 | 0.003396 / 0.006456 |
| HP5 Plus | 130 / 130 / 130 | 31.61 | 0.000222 / 0.000245 |
| Redscale XR | 164 / 101 / 53 | 25.39 | 0.000251 / 0.001136 |
| LomoChrome Purple | 133 / 133 / 133 | 15.20 | 0.004177 / 0.007895 |

- 무결성 검사에서 전체 251,559개 RGB 표본이 유한한 `[0, 1]` 범위로 확인됐다. 회색 램프 257점은 각 채널이 계속 증가했다. HP5 Plus는 모든 격자점에서 R/G/B가 같았다. 룩 21쌍 중 가장 가까운 PRO 400H와 500T의 평균 절대 채널 차는 0.014320이었다.
- 패치는 합성 sRGB8이다. 피부 패치 입력은 `222/174/148`, `172/115/86`, `102/65/52`다. ΔE76은 D65 CIELAB에서 입력과 LUT 출력의 거리를 잰다. 원판과의 일치도를 평가하려면 촬영·현상 조건이 기록된 필름 스캔이 필요하다. 같은 녹색 패치 `59/143/46`는 AEROCHROME에서 `199/30/97`, Purple에서 `125/79/157`로 변했다.
- 셀 중심 오차는 룩마다 32,768개 셀에서 연속 조리법과 33³ 삼선형 보간값을 비교한 최대 채널 절대차다. 초안에서 전 채널을 함께 제한하자 일부 포화색에서 곡선 변화가 급했다. 채널별 압축과 넓은 색 전환 범위를 적용해 셀 중심 최대 오차를 AEROCHROME 0.05353에서 0.01066으로, Purple 0.02852에서 0.00789로 낮췄다. 최종 후보에서는 AEROCHROME의 일부 고채도 셀이 가장 민감했고 최대 오차는 8비트 환산 약 2.72 코드였다.
- 합성 PNG16 4,189픽셀을 고정 WASM에 넣어 7종 모두 0%, 37%, 100%를 시험했다. RGBA8·RGB16은 독립 삼선형 및 강도 혼합 계산과 모든 코드에서 일치했다. PNG16 출력 샘플은 RGB16과 일치했다. 0% PNG16·JPEG는 무룩 파일과 바이트 단위로 같았고, 100% JPEG는 유효한 JPEG 헤더와 출력 바이트 변화를 확인했다.
- 격리한 Windows 앱에서 같은 합성 사진에 일곱 룩을 각각 적용해 다른 미리보기와 저장 PNG를 확인했다. 같은 실사진 풍경에도 일곱 룩을 적용해 각기 다른 저장 PNG를 확인했다. HP5 Plus는 동일 바이트의 수동 `.cube` 적용과 내장 선택의 출력 해시가 일치했다. 새 WebView2 프로필에서 작업 파일을 열어 사용자 파일 재연결 없이 같은 해시를 재현했다. [Hannes Röst, Fronalpstock, CC BY-SA 3.0](https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg)
- 원판과의 색차 및 경쟁 제품 사이의 처리 시간 비교에는 동일한 촬영·스캔 샘플과 경쟁 제품 실행 환경이 필요하다.

### 리버설 룩 비교와 보정

| 입력 | ILFORD HP5 Plus → FOMAPAN R 100 | Ektachrome E100 → Kodachrome 64 |
| --- | --- | --- |
| 회색 25%·50%·75% | 57·131·200 → 51·133·211 | 57·130·200 → 48·125·201 |
| 중간 피부 | 131 → 138 | (179, 115, 83) → (172, 111, 80) |
| 식생 | 108 → 105 | (49, 148, 34) → (61, 135, 40) |
| 하늘 | 130 → 123 | (60, 140, 233) → (58, 136, 222) |

합성 sRGB 패치의 출력 RGB8 코드값이다. 흑백과 회색은 세 채널이 같은 코드 하나로 표시했다. Kodachrome 초안의 어두운 끝과 밝은 끝에서 색차를 완화해 중성 램프 최대 채널 편차를 0.002482에서 0.000829로, 셀 중심 최대 보간 오차를 0.006139에서 0.004724로 줄였다. 두 LUT의 검사 범위에서 하드 클리핑과 톤 역전은 0건이었다. 고정 WASM의 룩당 4,189픽셀과 0·37·100% 강도에서 RGBA8·RGB16 최대 오차는 독립 보간 기준 대비 0코드였다. Rust에서도 큐브 모서리 8개를 직접 확인했다.

FFmpeg 9.1과 고정 LightCraft WASM에 같은 사전 렌더 RGB8·RGB16과 9개 `.cube`를 넣어 검증했다. 71,273픽셀에서 비트 깊이별 1,924,371개 채널을 비교했고, 최대 차이는 각 1코드였다. LightCraft의 반올림과 FFmpeg의 절삭을 재현한 기준은 각 엔진과 전 채널 일치했다. [FFmpeg 비교 스크립트](../benchmarks/fixtures/compare-film-ffmpeg.mjs) · [FFmpeg 9.1 LUT 소스](https://github.com/FFmpeg/FFmpeg/blob/n9.1/libavfilter/vf_lut3d.c)

Windows에서 같은 Fronalpstock 풍경을 아홉 룩으로 각각 내보냈다. 흑백 두 룩은 중간톤과 구름의 밝기에서 차이가 났다. Kodachrome은 E100에 비해 식생이 차분했고, AEROCHROME의 가색은 넓게 드러났다. 청록과 회색이 많은 이 풍경에서는 Purple의 보라 변화가 단색 식생 패치에 비해 약했다. [Hannes Röst, CC BY-SA 3.0](https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg)

공개 공연 사진과 실내 손·팔 사진의 sRGB 파생본도 Windows에서 각 아홉 룩으로 저장했다. AEROCHROME과 Purple은 두 사진의 피부색과 조명에 눈에 띄는 가색 변화를 보였다. PRO 400H·500T·E100·Kodachrome의 차이는 같은 사진에서 나란히 비교할 때 더 잘 보였다. 원본은 이미 처리된 공개 JPEG이며 촬영과 스캔 조건을 통제한 필름 원판 비교는 별도로 남아 있다. [Martin Kraft, CC BY-SA 3.0](https://commons.wikimedia.org/wiki/File:MJK04151_BOY.jpg) · [Pablo Moratinos, CC0](https://wordpress.org/photos/photo/67761b1e1e/)

### 제조사별 확장과 Windows 저장 대조

Velvia 50, Phoenix II, NC500, Ortho 400, Double-X, Turquoise를 추가한 시점에 Windows x64·WebView2에서 합성 사진과 공개 풍경·공연·실내 사진을 각각 15개 룩으로 미리 보고 PNG로 저장했다. 네 입력의 기존 룩 9개 출력 해시 36개가 직전 빌드와 일치했다. 새 프로필에서 `.photoframe`으로 복원한 HP5 Plus PNG는 최초 저장과 같은 SHA-256이었다. 같은 LUT를 외부 파일로 가져오거나 번들 목록에서 적용했을 때도 출력 해시가 같았다.

풍경에서는 Velvia의 푸른 하늘과 식생 채도가 E100보다 높고, NC500은 어두운 산기슭의 채도가 더 낮았다. Turquoise는 파란 하늘을 노란빛으로 바꿨다. Ortho 400과 Double-X는 흑백에서도 산 너머 암부와 구름 계조가 달랐다. 합성 사진과 공개 사진은 창작 룩의 색 차이와 Windows 저장 결과를 살피는 데 사용했다. 실물 필름 또는 인화 웹본과의 비교는 별도 표에서 다룬다. [색 대조 절차와 실측](FILM_COLOR_REFERENCE.md)

### 45종 Windows 기준선

45종 제품 LUT에서 기존 `.cube` 44개의 SHA-256을 유지했다. 고정 LightCraft WASM과 FFmpeg의 삼선형 출력은 RGB8과 RGB16 각각 9,621,855채널에서 최대 1코드 차였다. 이 시험은 같은 LUT를 적용하는 구현의 계산 차이를 잰다. Sun-kissed의 33³ 격자는 50% 회색 입력을 RGB8 `125/125/125`로 출력했고, 회색 램프의 정규화 채널 차이는 최대 0.000776이었다. [Sun-kissed 색차와 보간](FILM_COLOR_REFERENCE.md#sun-kissed의-명부와-중성-계조-수정)

Windows 앱에서 합성·풍경·공연·실내의 네 입력에 각 45종을 적용해 PNG를 저장했다. 각 입력의 결과 45개가 서로 달랐고, 기존 44종과의 비교 해시 176개가 일치했다. Sun-kissed는 번들 선택, 같은 `.cube` 수동 연결, 새 프로필의 작업 재열기에서 같은 PNG 해시를 얻었다. 이 실행은 저장과 작업 호환성을 확인한다. 개별 필름의 색 대조 자료는 위 조리법 표에서 찾을 수 있다. [45종 설치와 복원](PORTFOLIO_RELEASE.md#45종-windows-검증)

설치 앱에서 대표 동작을 재현하려면 사진을 열고 룩 탭의 Lomography 제조사·로모그래피 분류에서 `선키스드`를 검색한다. 룩을 적용해 PNG와 `.photoframe`을 저장하고, 앱을 다시 열어 같은 설정으로 PNG를 저장한다. 두 PNG의 `Get-FileHash -Algorithm SHA256` 결과를 비교한다. 당시 Windows 자동 검사는 같은 네 입력과 45종 검증 EXE로 저장·해시 대조를 반복했다. [45종 고정 벤치 재현](BENCHMARK.md#45종-고정-벤치-재현)


## 0.1.24 필름 룩 후보 검증

0.1.23 기준 커밋 `ed031df`의 번들 LUT 46종을 유지했다. 기존 `.cube` 전체의 SHA-256, 목록 순서와 생성 매니페스트 바이트가 기준 커밋과 일치했다. Portra 800은 두 독립 디지털 룩에서 일관된 개선이 확인되지 않아 실험으로 보류했다. VISION3 200T는 5213 실촬영 대응 자료를 확보했으나 한 실내 세팅의 웹 도판에서 기존 무효과 출력보다 평균 색차가 컸다. UltraMax 400의 기존 보류도 유지했다. [후보 조리법과 실측](FILM_COLOR_REFERENCE.md#0124-후보-검증) · [입력·기준 SHA-256과 측정 결과](../benchmarks/fixtures/film-reference/film-candidates-0.1.24.json)
