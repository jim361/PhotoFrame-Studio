# PhotoFrame Studio 0.1.89

Windows x64에서 사진을 정리하고 촬영 정보를 담은 프레임을 만드는 앱입니다.

- 구도와 수평을 맞춘 뒤 보정과 룩을 선택합니다. 필름 스캔에서는 먼지와 선형 흠집 후보를 원본과 비교하고 승인한 항목만 적용합니다.
- 한 장씩 편집하거나 선택한 사진에 촬영 정보를 함께 적용합니다. 제조사 로고는 [로컬 PNG](LOGOS.md)로 등록합니다.
- 원본과 편집값을 분리합니다. JPEG와 PNG 내보내기에는 선택한 프레임을 적용할 수 있습니다.
- Windows 호스트는 Tauri 2와 WebView2, 편집 화면은 React와 TypeScript로 구현했습니다. LightCraft 0.24.0 Rust 처리기와 고정된 WASM 빌드를 사용합니다.

파일 형식과 해상도에 따라 입력, 미리보기와 내보내기에 서로 다른 제한이 있습니다. 전체 RAW·TIFF 형식이나 색 관리에 대한 포괄적인 호환성은 보증하지 않습니다.

[사용법](STUDIO_GUIDE.md) · [빌드](RELEASE_BASELINE.md) · [검증 기록](WINDOWS_DESKTOP.md)
