param([Parameter(Mandatory)][string]$BuildRoot)
$env:PHOTOFRAME_BUILD_ROOT = [IO.Path]::GetFullPath($BuildRoot)
. (Join-Path $PSScriptRoot '../lightcraft-bridge/scripts/Environment.ps1')
$manifest = Join-Path $PSScriptRoot 'Cargo.toml'
Invoke-Checked 'cargo' @('build', '--manifest-path', $manifest, '--release', '--locked', '--offline', '--target', 'wasm32-unknown-unknown')
$wasm = Join-Path $env:CARGO_TARGET_DIR 'wasm32-unknown-unknown/release/photoframe_canvas_lut.wasm'
Invoke-Checked 'wasm-bindgen' @($wasm, '--target', 'web', '--out-name', 'canvas_lut', '--out-dir', (Join-Path $PSScriptRoot 'pkg'))
