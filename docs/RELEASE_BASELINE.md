# Windows x64 빌드 · 0.1.89

저장소 루트에서 PowerShell 7로 실행합니다. Node.js 22.23.2, npm 10, Windows용 Rust 1.95.0 MSVC, Visual Studio C++ x64 도구와 Windows SDK를 기준으로 합니다. 데스크톱 앱을 실행하려면 WebView2 Runtime이 필요합니다.

## 편집기 확인

```powershell
npm ci
npm run check:version
npm test --workspace @photoframe/editor
npm run build
npm run check:docs
node --test tools/licenses/notices.test.mjs
```

## Windows 호스트와 설치 파일

[빌드 스크립트](../tools/desktop/Build.ps1)는 로컬 Rust 도구와 오프라인 Cargo 캐시를 사용합니다. `PHOTOFRAME_RUST_ROOT` 아래에 `cargo/bin`과 `rustup/toolchains`를 준비하세요. 기본 위치는 저장소의 `work/rust`입니다. 네이티브 처리는 [고정 도구 버전](../tools/native/Build.ps1)인 MSVC 14.35 계열과 Windows SDK 10.0.22000.0을 사용합니다.

아래 예시는 이미 rustup으로 구성한 도구 폴더를 사용합니다. 처음 한 번은 네트워크에서 잠금 파일에 지정된 패키지와 Git 리비전을 받아야 합니다.

```powershell
$env:PHOTOFRAME_RUST_ROOT = (Resolve-Path 'work/rust').Path
$env:CARGO_HOME = Join-Path $env:PHOTOFRAME_RUST_ROOT 'cargo'
$env:RUSTUP_HOME = Join-Path $env:PHOTOFRAME_RUST_ROOT 'rustup'
$env:PATH = (Join-Path $env:CARGO_HOME 'bin') + ';' + $env:PATH
$env:RUSTUP_TOOLCHAIN = '1.95.0-x86_64-pc-windows-msvc'
cargo fetch --locked --manifest-path apps/editor/src-tauri/Cargo.toml
cargo fetch --locked --manifest-path packages/lightcraft-native/Cargo.toml
cargo fetch --locked --manifest-path packages/lightcraft-bridge/Cargo.toml
npm run desktop:test
npm run desktop:build
```

최초 패키징에는 NSIS와 플러그인 다운로드가 필요할 수 있습니다. 로컬 도구가 `work/desktop-target/host-target/.tauri/NSIS`에 준비되어 있으면 `npm run desktop:build -- -UseLocalTools`로 실행합니다. 결과물은 `work/desktop-target/host-target/release/bundle/nsis`에 생성됩니다. 서명은 별도 단계입니다.

## 공개 전 확인

- [WASM 체크섬](../packages/lightcraft-bridge/pkg/SHA256SUMS)과 네이티브 매니페스트를 대조합니다. 호스트 빌드는 저장소에 고정된 WASM을 사용합니다.
- Rust 컴파일 시 도구와 프로젝트의 실제 경로를 치환합니다. [패키지 검사](../tools/desktop/check-package.mjs)가 Windows 바이너리와 웹 번들에서 로컬 경로 및 라이선스 원문을 확인합니다. 설치 파일을 배포하기 전에는 압축을 푼 결과도 대조합니다.
- 의존성이 바뀌면 [서드파티 고지](../THIRD_PARTY_NOTICES.md)를 갱신합니다. 저장소의 자체 코드와 개인 사진에는 별도의 재사용 허가를 명시하지 않았습니다.

[Windows 검증 기록](WINDOWS_DESKTOP.md) · [로고 등록](LOGOS.md)
