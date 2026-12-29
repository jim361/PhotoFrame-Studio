param(
    [ValidateSet('build', 'dev', 'test', 'harness', 'host', 'pipeline')][string]$Mode = 'build',
    [string]$NativeArtifact,
    [string]$BuildRoot,
    [string]$FrontendDist,
    [string]$SourceRoot = (Join-Path $PSScriptRoot '../..'),
    [string]$ToolchainRoot = $env:PHOTOFRAME_RUST_ROOT,
    [switch]$UseLocalTools
)
$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path -LiteralPath $SourceRoot).Path
if (!$ToolchainRoot) { $ToolchainRoot = Join-Path $ProjectRoot 'work/rust' }
$ToolchainRoot = (Resolve-Path -LiteralPath $ToolchainRoot).Path
$CargoCache = Join-Path $ToolchainRoot 'cargo'
$RustupHome = Join-Path $ToolchainRoot 'rustup'
$Pin = Get-Content -LiteralPath (Join-Path $ProjectRoot 'packages/lightcraft-bridge/pkg/SHA256SUMS') | Where-Object { $_ -match '^[a-f0-9]{64}  lightcraft_bridge_bg[.]wasm$' }
if (@($Pin).Count -ne 1) { throw 'Expected one pinned LightCraft WASM digest.' }
$WasmSha = $Pin.Substring(0, 64)
# The helper and host have separate link graphs and target directories.
if (!$BuildRoot) { $BuildRoot = Join-Path $ProjectRoot 'work/desktop-target' }
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
if ($FrontendDist) {
    if ($Mode -ne 'pipeline') { throw 'FrontendDist is only used by the pipeline benchmark build.' }
    $FrontendDist = (Resolve-Path -LiteralPath $FrontendDist).Path
    if (!(Test-Path -LiteralPath (Join-Path $FrontendDist 'index.html') -PathType Leaf)) { throw 'Pipeline benchmark frontend is missing index.html.' }
}
New-Item -ItemType Directory -Path $BuildRoot -Force | Out-Null
if (!$NativeArtifact) {
    $NativeArtifact = Join-Path $BuildRoot ('native-' + [Guid]::NewGuid().ToString('N'))
    & (Join-Path $ProjectRoot 'tools/native/Build.ps1') -OutputDir $NativeArtifact `
        -TargetDir (Join-Path $BuildRoot 'helper-target') -CargoCache $CargoCache -RustupHome $RustupHome
}
$NativeArtifact = (Resolve-Path -LiteralPath $NativeArtifact).Path
$ManifestPath = Join-Path $NativeArtifact 'native-manifest.json'
$Artifact = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
$Helper = Join-Path $NativeArtifact 'native_helper.exe'
$Wasm = Join-Path $ProjectRoot 'packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm'
if ($Artifact.protocol -ne 1 -or $Artifact.helperFile -ne 'native_helper.exe' -or
    $Artifact.rendererFingerprint -notmatch '^[a-f0-9]{64}$' -or
    $Artifact.wasmSha256 -ne $WasmSha -or
    (Get-FileHash -LiteralPath $Wasm -Algorithm SHA256).Hash.ToLowerInvariant() -ne $WasmSha -or
    (Get-Item -LiteralPath $Helper).Length -ne $Artifact.exeBytes -or
    (Get-FileHash -LiteralPath $Helper -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Artifact.exeSha256) {
    throw 'Native artifact identity mismatch'
}
$Resource = Join-Path $ProjectRoot 'apps/editor/src-tauri/resources/native'
Copy-Item -LiteralPath $Helper -Destination (Join-Path $Resource 'native_helper.exe')
Copy-Item -LiteralPath $ManifestPath -Destination (Join-Path $Resource 'native-manifest.json')
$Notices = @(
    Get-Content -LiteralPath (Join-Path $ProjectRoot 'packages/lightcraft-bridge/NOTICE') -Raw
    Get-ChildItem -LiteralPath (Join-Path $ProjectRoot 'packages/lightcraft-bridge/licenses') -File -Recurse | Sort-Object FullName | ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw }
    Get-Content -LiteralPath (Join-Path $ProjectRoot 'packages/lightcraft-native/vendor/libm/LICENSE.txt') -Raw
    Get-Content -LiteralPath (Join-Path $ProjectRoot 'licenses/RUNTIME-NOTICES.txt') -Encoding utf8 -Raw
)
Set-Content -LiteralPath (Join-Path $Resource 'NOTICE.txt') -Value ($Notices -join "`n`n") -Encoding utf8
# Leave the pinned WASM build scripts intact. A clean checkout can use a prepared offline toolchain.
$env:PHOTOFRAME_RUST_ROOT = $ToolchainRoot
$env:PHOTOFRAME_BUILD_ROOT = Join-Path $BuildRoot 'environment'
$DesktopTargetDir = Join-Path $BuildRoot 'host-target'
. (Join-Path $ProjectRoot 'packages/lightcraft-bridge/scripts/Environment.ps1')
$env:RUSTUP_HOME = $RustupHome
$env:CARGO_HOME = $CargoCache
$env:PATH = (Join-Path $CargoCache 'bin') + ';' + $env:PATH
$env:CARGO_TARGET_DIR = $DesktopTargetDir
$env:CARGO_NET_OFFLINE = 'true'
$DesktopScratch = Join-Path (Split-Path $DesktopTargetDir -Parent) 'tmp'
New-Item -ItemType Directory -Path $DesktopScratch -Force | Out-Null
$env:TMP = $DesktopScratch
$env:TEMP = $DesktopScratch
Push-Location (Join-Path $ProjectRoot 'apps/editor')
try {
    if ($Mode -eq 'test') { Invoke-Checked 'cargo' @('test', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--offline', '--locked') }
    elseif ($Mode -eq 'harness') { Invoke-Checked 'cargo' @('build', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--offline', '--locked', '--features', 'native-harness', '--example', 'native_host_harness') }
    elseif ($Mode -eq 'host') { Invoke-Checked 'cargo' @('build', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--offline', '--locked') }
    elseif ($Mode -eq 'pipeline') {
        if ($FrontendDist) {
            # Tauri interprets a drive-qualified path as a URL and skips embedding the assets.
            $configDir = Join-Path $ProjectRoot 'apps/editor/src-tauri'
            $relativeDist = [IO.Path]::GetRelativePath($configDir, $FrontendDist)
            if ([IO.Path]::IsPathRooted($relativeDist)) { throw 'Pipeline frontend must be on the same drive as the Tauri configuration.' }
            $env:TAURI_CONFIG = @{ build = @{ frontendDist = $relativeDist.Replace('\', '/') } } | ConvertTo-Json -Compress
        }
        Invoke-Checked 'cargo' @('build', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--offline', '--locked', '--features', 'pipeline-benchmark,tauri/custom-protocol')
    }
    elseif ($Mode -eq 'dev') { Invoke-Checked 'npx' @('tauri', 'dev') }
    else {
        $options = @('tauri', 'build', '--bundles', 'nsis')
        if ($UseLocalTools) {
            if (!(Test-Path -LiteralPath (Join-Path $DesktopTargetDir '.tauri/NSIS/makensis.exe'))) {
                throw 'NSIS is missing from the selected build directory (host-target/.tauri/NSIS).'
            }
            $options += @('--config', (Join-Path $PSScriptRoot 'local-tools.json'))
        }
        Invoke-Checked 'npx' ($options + @('--', '--locked'))
        Invoke-Checked 'node' @((Join-Path $PSScriptRoot 'check-package.mjs'), $ProjectRoot,
            (Join-Path $DesktopTargetDir 'release'), $BuildRoot, $ToolchainRoot, $NativeArtifact)
    }
} finally { Pop-Location }
