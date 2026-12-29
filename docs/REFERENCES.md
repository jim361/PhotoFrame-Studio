# 조사 자료와 설계에 반영한 점

기록 기준: 2026-11-03. 아래 프로젝트를 앱의 포크 기반으로 선택한 것은 아니다. 구조와 공개 문서·소스를 참고했고, 실제 앱 설치·성능·화질 비교는 수행하지 않았다.

## 기존 PhotoFrame

- [저장소](https://github.com/jim361/Photo-Frame) · [웹 도구](https://jim361.github.io/Photo-Frame/)
- 묶음 작업, 불확실한 촬영 정보 숨기기, 로컬 처리와 원본 보존을 계승한다.
- 기존 프레임·장비·배치·디자인 프리셋과 새 보정 프리셋의 역할을 구분한다.

## 참고 편집기

| 프로젝트 | 확인한 구성과 참고점 |
|---|---|
| [RawTherapee](https://github.com/RawTherapee/RawTherapee/blob/dev/rtengine/CMakeLists.txt) | LibRaw·LittleCMS2·메타데이터 라이브러리와 자체 C++ 현상/DCP 처리의 분리 |
| [ART](https://artraweditor.github.io/) | RawTherapee의 처리 능력을 바탕으로 인터페이스·파이프라인을 단순화하는 방향 |
| [darktable](https://github.com/darktable-org/darktable) | RawSpeed·LibRaw, ICC·자체 보정 모듈·OpenCL. [DCP는 공식 미지원](https://www.darktable.org/about/faq/) |
| [LightCraft](https://github.com/storytold/lightcraft/tree/ac1799db38661e07a855653f86feb3e66081102e) | 자체 Rust RAW, moxcms, wgpu, XMP 설정 매핑. 자체 프로필과 Adobe 프로필의 차이 |
| [RAWmakase](https://github.com/pch/rawmakase/tree/8f82f89fe4ac24a52b32612b252dfe1693fa0870) | 자체 Rust RAW·moxcms·wgpu, DCP/고급 XMP 프로필 처리. 일부 DCP 형태의 제한 |
| [RapidRAW](https://github.com/CyberTimon/RapidRAW/tree/25efaf173ea7a353f0fc0d47209c5479411cc965) | rawler·wgpu, 프리셋 변환과 PC/Android 구성 참고 |

Rust 구현을 C++에서 재사용하는 연결도 가능하지만, 현재는 여러 언어 경계를 늘리기보다 C/C++ 이미지 라이브러리와 공통 코어를 선택했다. 새 프로젝트들의 디코더를 그대로 새로 만드는 범위는 초기 목표에 넣지 않았다.

## 공식 기술 문서

- [Flutter FFI / build hooks](https://docs.flutter.dev/platform-integration/bind-native-code)
- [LibRaw의 역할과 범위](https://www.libraw.org/about)
- [LittleCMS2 ICC 엔진](https://www.littlecms.com/color-engine/)
- [Adobe Camera Raw XMP namespace](https://developer.adobe.com/xmp/docs/xmp-namespaces/crs/)
- [Adobe ProcessVersion](https://helpx.adobe.com/camera-raw/desktop/get-started/overview-and-setup/process-versions.html)
- [Adobe DNG 자료·SDK](https://helpx.adobe.com/camera-raw/desktop/dng-and-file-formats/digital-negative.html)
- [RawTherapee의 DCP 구현 설명](https://rawpedia.pixls.us/color_management/#third-party-dcp-support)
- [Android 문서·URI 접근](https://developer.android.com/training/data-storage/shared/documents-files)
- [ANATOMY](https://github.com/wheresryan22/anatomy/tree/1482e8469b0a9e0d8cc18ea2740a01423d29ae80): 문서의 설명 그림에 사용한 도구

조사한 코드가 존재한다는 사실과 이 앱에서 검증한 지원 범위를 구분한다. 최종 의존성 버전·메타데이터/코덱 라이브러리·라이선스 조합·배포 설정은 통합 단계에서 확정한다.
