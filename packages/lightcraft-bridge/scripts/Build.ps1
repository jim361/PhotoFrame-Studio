. (Join-Path $PSScriptRoot 'Proof-Run.ps1')
Invoke-BridgeProofRun -WorkspaceRoot ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))) -Action {
. (Join-Path $PSScriptRoot 'Environment.ps1')
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'scripts/verify-vendored-pipeline.mjs'))
$ManifestPath = Join-Path $BridgeRoot 'Cargo.toml'
Invoke-Checked 'cargo' @('build', '--manifest-path', $ManifestPath, '--locked', '--offline', '--target', 'wasm32-unknown-unknown', '--release', '--lib')
$Wasm = Join-Path $env:CARGO_TARGET_DIR 'wasm32-unknown-unknown/release/photoframe_lightcraft_bridge.wasm'
$OutputRoot = Join-Path $BridgeRoot 'pkg'
Invoke-Checked 'wasm-bindgen' @($Wasm, '--target', 'web', '--out-dir', $OutputRoot, '--out-name', 'lightcraft_bridge')
# range_output.rs creates its own directory exclusively inside this proof run.
$PreviousRangeFixtures = $env:PHOTOFRAME_RANGE_FIXTURES
try {
    if (!$PreviousRangeFixtures) { $env:PHOTOFRAME_RANGE_FIXTURES = Join-Path $env:BRIDGE_PROOF_RUN_DIR 'range' }
    Invoke-Checked 'cargo' @('test', '--manifest-path', $ManifestPath, '--locked', '--offline', '--lib', '--tests')
} finally { $env:PHOTOFRAME_RANGE_FIXTURES = $PreviousRangeFixtures }
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/wasm-proof.mjs'))
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/precision-proof.mjs'))
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/stage2-proof.mjs'))
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/stage3-proof.mjs'))
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/tiff-proof.mjs'))
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/fullsize-proof.mjs'))
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/export-formats-proof.mjs'))
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'tests/encoded-options-proof.mjs'))
}
