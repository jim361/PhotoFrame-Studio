# Third-party notices

The [runtime notices](licenses/RUNTIME-NOTICES.txt) identify the third-party software and sample photograph used by PhotoFrame Studio. The numbered entries point to the original license and notice texts. These notices grant no license to PhotoFrame Studio's own code or to user-supplied assets.

## Distribution

- The web bundle includes `licenses/RUNTIME-NOTICES.txt` alongside the [LightCraft notices](packages/lightcraft-bridge/NOTICE), [dependency records](packages/lightcraft-bridge/dependency-sources.json) and [build provenance](packages/lightcraft-bridge/build-provenance.json).
- For Windows, append the UTF-8 runtime notices to the existing LightCraft and [native libm](packages/lightcraft-native/vendor/libm/LICENSE.txt) notices in `apps/editor/src-tauri/resources/native/NOTICE.txt`. The [Tauri resource mapping](apps/editor/src-tauri/tauri.conf.json) installs this file as `native/NOTICE.txt`.
- The Rust index covers the resolved Windows x64 host, native helper and WASM bridge graphs, including build dependencies. Entries from several graphs can share the same license text. Some upstream notices cover additional targets, optional code and assets outside this distribution.

## Editor and image processing

| Component | Included notice |
| --- | --- |
| React 19.3.1, React DOM 19.3.1 and scheduler 0.28.0 | MIT, Meta Platforms, Inc. and affiliates |
| Lucide React 1.68.0 | ISC, Lucide Icons and Contributors. The full package notice lists the Feather-derived icons and includes the MIT license from Cole Bemis. |
| exifr 7.1.3 | [MIT, Mike Kovařík, Mutiny.cz](apps/editor/public/licenses/exifr.txt) |
| Tauri JavaScript API 2.12.4 | Apache-2.0 OR MIT, upstream SPDX information and the Microsoft tslib notice |
| Tauri 2.12.5 and the Windows dependency graph | Package-specific terms from [Cargo.lock](apps/editor/src-tauri/Cargo.lock) and the matching crates |
| LightCraft, craft-libs and codec dependencies | [Bridge and source adaptations](packages/lightcraft-bridge/NOTICE), [WASM lock](packages/lightcraft-bridge/Cargo.lock) and [helper lock](packages/lightcraft-native/Cargo.lock) |

This software is based in part on the work of the Independent JPEG Group.

Source archives for the unmodified MPL-2.0 packages are available at the versioned URLs beside each package in the runtime notices. The corresponding SHA-256 values come from the host lockfile. See the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/).

## Demo photograph

[`fronalpstock.jpg`](apps/editor/public/demo/fronalpstock.jpg) is the 1280 × 575 Wikimedia Commons thumbnail of [Fronalpstock big.jpg](https://commons.wikimedia.org/wiki/File:Fronalpstock_big.jpg), a stitched panorama by **Hannes Röst**. Wikimedia resized the image. The bundled file has no additional color edit.

The selected license is [Creative Commons Attribution-ShareAlike 3.0 Unported](https://creativecommons.org/licenses/by-sa/3.0/). When distributing an edited version of this photograph, retain attribution and the license link, describe the changes and share the adaptation under the same or a compatible license. This license covers the photograph only.

## Supplemental sources

- The `alloc-stdlib` archives omit the repository license. The [0.2.4 copy](packages/lightcraft-bridge/licenses/alloc-stdlib-0.2.4/UPSTREAM-LICENSE) and [0.3.0 copy](licenses/sources/alloc-stdlib-0.3.0-LICENSE.txt) correspond to the Dropbox repository commits [ae42d22](https://github.com/dropbox/rust-alloc-no-stdlib/blob/ae42d22078b98549e987d2f03d12df7b984fde47/LICENSE) and [0a81fd6](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE).
- `selectors` 0.38.0 provides an MPL header in `lib.rs`. Its entry includes that header and the [MPL-2.0 text](licenses/sources/MPL-2.0.txt) from the matching `cssparser` 0.37.0 dependency.
- The [webview2-rs MIT license](licenses/sources/webview2-rs-MIT.txt) is identical at the upstream commits for [webview2-com and webview2-com-sys](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) and [webview2-com-macros](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE).
- The x64 static loader in `webview2-com-sys` 0.39.1 matches [Microsoft.Web.WebView2 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) by SHA-256. The [SDK license](licenses/sources/WebView2-1.0.3800.47-LICENSE.txt) and [SDK notices](licenses/sources/WebView2-1.0.3800.47-NOTICE.txt) come from that package. The WebView2 Runtime is installed separately.
- The installer notices include [NSIS 3.13 COPYING](licenses/sources/NSIS-3.13-COPYING.txt) from the prepared [NSIS distribution](https://github.com/tauri-apps/binary-releases/releases/tag/nsis-3.13) and the [MIT](licenses/sources/nsis-tauri-utils-0.5.3-MIT.txt) and Apache-2.0 texts for [nsis-tauri-utils 0.5.3](https://github.com/tauri-apps/nsis-tauri-utils/tree/nsis_tauri_utils-v0.5.3). The plugin's Apache text matches the Tauri API copy. The release tag omits its lockfile, so the plugin's transitive dependency versions are unverified.
- Rust standard library notices come from the 1.95.0 toolchain's `share/doc/rust/COPYRIGHT-library.html` and license directory. The text rendition omits author contact lists.

## Reproducing the notices

Use the installed packages matching [package-lock.json](package-lock.json), the prepared offline Cargo cache and the adjacent Rust 1.95.0 Windows x64 toolchain. From the repository root, point `--cargo-home` at that cache. The commands below use the default project layout.

```powershell
node tools/licenses/generate.mjs --cargo-home work/rust/cargo
node tools/licenses/generate.mjs --cargo-home work/rust/cargo --check
node --test tools/licenses/notices.test.mjs
```

The [generator](tools/licenses/generate.mjs) checks installed versions, [resolves the Cargo graphs offline](tools/licenses/rust.mjs) and verifies archive and notice hashes. Review source headers, embedded libraries, installer inputs and demo credits when updating dependencies. The checks do not inspect a linked executable or an installed application.

## ANATOMY documentation tool

The documentation illustration uses geometry helpers from [wheresryan22/anatomy](https://github.com/wheresryan22/anatomy), revision `1482e8469b0a9e0d8cc18ea2740a01423d29ae80`.

- Vendored source: `tools/architecture/vendor/anatomy/iso-kit.mjs`
- License: MIT, Copyright (c) 2026 Ryan
- License text: [tools/architecture/vendor/anatomy/LICENSE](tools/architecture/vendor/anatomy/LICENSE)
- The generated interactive document also retains the upstream notice.
