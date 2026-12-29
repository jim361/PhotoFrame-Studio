# Windows x64 빌드 · 1.0.0

[PhotoFrame Studio 1.0.0](https://github.com/jim361/PhotoFrame-Studio/releases/tag/release-1.0.0)의 Windows 빌드와 배포 파일을 다룹니다. 프레임 편집은 [PhotoFrame Web](https://jim361.github.io/PhotoFrame-Web/)에서도 사용할 수 있습니다.

저장소 루트에서 PowerShell 7로 실행합니다. Node.js 22.23.2, npm 10, Windows용 Rust 1.95.0 MSVC, Visual Studio C++ x64 도구와 Windows SDK를 기준으로 합니다. 데스크톱 앱을 실행하려면 WebView2 Runtime이 필요합니다.

## 편집기 확인

```powershell
npm ci
npm run check:version -- release-1.0.0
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

## 배포 파일 확인

- `PhotoFrame-Studio-1.0.0-x64-setup.exe`는 NSIS가 만든 `PhotoFrame Studio_1.0.0_x64-setup.exe`의 파일명만 바꾼 Windows x64 설치 파일입니다. 이 설치 파일은 미서명이며 현재 사용자용입니다. WebView2 Runtime이 없으면 설치 중 다운로드가 필요할 수 있습니다.
- `PhotoFrame-Studio-1.0.0-source.zip`은 `release-1.0.0` 태그에서 `git archive`로 만든 소스입니다. 네이티브 실행 파일과 빌드 도구는 포함하지 않습니다.
- 배포 폴더에서 다음 명령으로 두 파일의 SHA-256을 `SHA256SUMS.txt`와 대조할 수 있습니다. 서명 등으로 파일 내용이 바뀌면 체크섬도 새로 생성합니다.

```powershell
foreach ($name in 'PhotoFrame-Studio-1.0.0-x64-setup.exe', 'PhotoFrame-Studio-1.0.0-source.zip') {
    $hash = (Get-FileHash -LiteralPath $name -Algorithm SHA256 -ErrorAction Stop).Hash
    if ((Get-Content -LiteralPath 'SHA256SUMS.txt' -ErrorAction Stop) -notcontains "$hash  $name") {
        throw "체크섬 불일치 · $name"
    }
}
```

## 공개 전 확인

- [WASM 체크섬](../packages/lightcraft-bridge/pkg/SHA256SUMS)과 네이티브 매니페스트를 대조합니다. 호스트 빌드는 저장소에 고정된 WASM을 사용합니다.
- Rust 컴파일 시 도구와 프로젝트의 실제 경로를 치환합니다. [패키지 검사](../tools/desktop/check-package.mjs)가 Windows 바이너리와 웹 번들에서 로컬 경로 및 라이선스 원문을 확인합니다. 설치 파일을 배포하기 전에는 압축을 푼 결과도 대조합니다.
- 의존성이 바뀌면 [서드파티 고지](../THIRD_PARTY_NOTICES.md)를 갱신합니다. 저장소의 자체 코드와 개인 사진에는 별도의 재사용 허가를 명시하지 않았습니다.

[Windows 검증 기록](WINDOWS_DESKTOP.md) · [로고 등록](LOGOS.md)
