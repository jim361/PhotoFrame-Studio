<p align="right"><strong>한국어</strong> &nbsp;·&nbsp; <a href="README.en.md">English</a> &nbsp;·&nbsp; <a href="README.ja.md">日本語</a></p>

# PhotoFrame Studio 1.0.0

필름 스캔과 디지털 사진을 다듬고, 프레임에 촬영 정보를 담는 Windows 사진 편집기

<p align="center">
  <a href="docs/assets/readme/skytree-cover.jpg"><img src="docs/assets/readme/skytree-cover.jpg" width="31.36%" alt="스카이트리 위 푸른 하늘에 TOKYO를 크게 넣은 잡지 표지"></a>
  <a href="docs/assets/readme/crossing-bar.jpg"><img src="docs/assets/readme/crossing-bar.jpg" width="28.73%" alt="은행나무 거리 사진 하단에 촬영 정보와 색 조각을 넣은 정보 바"></a>
  <a href="docs/assets/readme/tower-band.jpg"><img src="docs/assets/readme/tower-band.jpg" width="37.91%" alt="도쿄타워의 붉은 조명과 나란히 놓인 세로 띠지"></a>
</p>
<p align="center"><strong>Tokyo on film</strong> &nbsp; / &nbsp; 잡지 표지 · 정보 바 · 세로 띠지</p>

**[Windows x64 설치 파일 · 미서명](https://github.com/jim361/PhotoFrame-Studio/releases/download/release-1.0.0/PhotoFrame-Studio-1.0.0-x64-setup.exe)** · [설치 없이 프레임 편집](https://jim361.github.io/PhotoFrame-Web/ "PhotoFrame Web") · [프레임 배치 코드](apps/editor/src/frame-ui/solverCanvas.ts) · [검증 기록](docs/WINDOWS_DESKTOP.md)

## 여러 롤에서 고른 사진을 정리하는 방법

- **한 장씩** · 사진 자르기, 두 점으로 수평 맞추기, 룩 강도 조절
- **같은 롤끼리** · 카메라·렌즈·필름 조합을 프리셋으로 저장하고 선택한 사진에 일괄 적용
- **내보내기** · 사진별 프레임을 유지한 채 JPEG·PNG로 일괄 저장
- **원본 보존** · PC에서 사진을 처리하고 편집값은 원본과 분리해 저장

[![Windows용 Studio에서 상점가 사진으로 프레임을 비교하고 아이보리 테두리를 조절하는 화면](docs/assets/readme/studio-frames.png)](docs/assets/readme/studio-frames.png)

**도쿄에서 직접 찍은 다섯 장** · 다섯 가지 프레임 · 긴 변 1,600px JPEG

<p align="center">
  <a href="docs/assets/readme/sunset-blur.jpg"><img src="docs/assets/readme/sunset-blur.jpg" width="51%" alt="해 질 녘 도심의 색을 테두리까지 흐리게 이어 붙인 프레임"></a>
  <a href="docs/assets/readme/shops-ivory.jpg"><img src="docs/assets/readme/shops-ivory.jpg" width="47.38%" alt="야간 상점가의 붉은 기둥을 감싼 아이보리 테두리"></a>
</p>
<p align="center">흐린 배경 · 아이보리 테두리</p>

## 내 로고로 프레임 만들기

- **표시 → 글·로고 → 로고 폴더 열기**에서 사용 권한이 있는 `제조사명.png` 추가
- **새로고침** 후 촬영 정보에 따라 자동 연결하거나 목록에서 직접 선택
- **로고가 없는 PC**에서도 사진과 촬영 정보 출력 · [로고 등록 방법](docs/LOGOS.md)

## 먼지·흠집 제거

- **자동 찾기** · 필름 스캔에서 점 먼지와 선형 흠집·섬유를 구분해 탐색
- **100% 비교** · 원본과 복원 후보의 같은 위치를 나란히 확인하고 승인한 후보만 적용

[![하늘의 흰 선을 원본과 복원 후보에서 100%로 비교하는 Studio 화면](docs/assets/readme/studio-comparison.png)](docs/assets/readme/studio-comparison.png)

<p align="center">스카이트리 위의 흰 선 · 왼쪽은 원본, 오른쪽은 복원 미리보기 · 표지에는 복원 미적용</p>

<details>
<summary><strong>구현 기록 · 100% 비교 중 앱의 최대 전용 메모리 14% 감소</strong></summary>

- **복원 품질** · LightCraft가 사진 전체를 기준으로 복원하도록 유지
- **메모리 관리** · 큰 미리보기는 4 MiB씩 전송하고, 원본과 달라진 128×128픽셀 타일만 따로 보관
- **예외 처리** · 변경 타일이 전체 면적의 25%를 넘으면 전체 결과 사용

| Windows 앱 전용 메모리 | 0.1.87 | 0.1.88 |
| --- | ---: | ---: |
| 측정 중 최고치 | 2,092 MiB | 1,798 MiB |
| 후보 제외 후 복귀 | 1,987 MiB | 543 MiB |
| 다음 후보로 이동 | 1,629 MiB | 1,708 MiB |

- 같은 PC에서 버전별로 사진 4장을 각 5회 검토
- 마지막 두 행은 약 3천만 화소 사진의 동작별 최고치 중앙값. 다음 후보로 이동할 때는 사용량 증가
- 드래그와 후보 전환을 포함한 6개 상태에서 두 버전의 화면 픽셀 일치

[비교 화면](apps/editor/src/DustComparison.tsx) · [변경 영역 처리](apps/editor/src/dustTiles.ts)

</details>

## 기술 구성

- **편집 화면** · React · TypeScript
- **Windows 앱** · Tauri 2 · WebView2
- **사진 처리** · LightCraft 0.24.0 · Rust · WebAssembly

[프리셋 구현](apps/editor/src/frame-ui/capturePresets.ts) · [3D LUT 처리](docs/CODE_WALKTHROUGH.md) · [빌드 방법](docs/RELEASE_BASELINE.md) · [서드파티 고지](THIRD_PARTY_NOTICES.md)

[사용법과 기술 기록](docs/STUDIO_GUIDE.md)

Photography · y_stone02
