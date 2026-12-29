$ErrorActionPreference = 'Stop'
$BridgeRoot = Split-Path $PSScriptRoot -Parent
$WorkspaceRoot = (Resolve-Path (Join-Path $BridgeRoot '../..')).Path
$RustRoot = if ($env:PHOTOFRAME_RUST_ROOT) { [IO.Path]::GetFullPath($env:PHOTOFRAME_RUST_ROOT) } elseif (Test-Path (Join-Path $WorkspaceRoot 'work/rust/cargo')) { Join-Path $WorkspaceRoot 'work/rust' } else { (Resolve-Path (Join-Path $WorkspaceRoot '../work/rust')).Path }
$env:RUSTUP_HOME = Join-Path $RustRoot 'rustup'
$env:CARGO_HOME = Join-Path $RustRoot 'cargo'
$BridgeBuildRoot = if ($env:PHOTOFRAME_BUILD_ROOT) { [IO.Path]::GetFullPath($env:PHOTOFRAME_BUILD_ROOT) } else { $RustRoot }
$env:CARGO_TARGET_DIR = Join-Path $BridgeBuildRoot 'target'
$env:RUSTUP_TOOLCHAIN = '1.95.0-x86_64-pc-windows-msvc'
$BindgenRoot = Join-Path $RustRoot 'tools/wasm-bindgen-0.2.129-x86_64-pc-windows-msvc'
$env:PATH = (Join-Path $env:CARGO_HOME 'bin') + ';' + $BindgenRoot + ';' + $env:PATH

# Only this PowerShell process and its children receive the existing MSVC environment.
$VsWhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$VsPath = & $VsWhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$VsPath) { throw '기존 MSVC x64 도구를 찾지 못했습니다.' }
$VsDevCmd = Join-Path $VsPath 'Common7/Tools/VsDevCmd.bat'
New-Item -ItemType Directory -Path $BridgeBuildRoot -Force | Out-Null
$EnvBatch = Join-Path $BridgeBuildRoot 'msvc-env.cmd'
@('@echo off', "call `"$VsDevCmd`" -no_logo -arch=x64 -host_arch=x64 >nul", 'if errorlevel 1 exit /b 1', 'set') | Set-Content -LiteralPath $EnvBatch -Encoding ascii
Push-Location $BridgeBuildRoot
try { $VsEnv = & $env:ComSpec /d /c msvc-env.cmd; $VsExitCode = $LASTEXITCODE }
finally { Pop-Location }
if ($VsExitCode -ne 0) { throw 'MSVC 프로세스 환경을 읽지 못했습니다.' }
foreach ($Line in $VsEnv) {
    if ($Line -match '^([^=]+)=(.*)$') {
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
}
# VsDevCmd may prepend paths; keep local Rust/wasm-bindgen first.
$env:PATH = (Join-Path $env:CARGO_HOME 'bin') + ';' + $BindgenRoot + ';' + $env:PATH

. (Join-Path $PSScriptRoot 'RustPaths.ps1')
# Desktop keeps host-target and tmp alongside its environment directory.
$RemapBuildRoot = if ((Split-Path $BridgeBuildRoot -Leaf) -eq 'environment') {
    Split-Path $BridgeBuildRoot -Parent
} else { $BridgeBuildRoot }
$BridgeRustFlags = Set-RemappedRustPaths ([ordered]@{
    workspace = $WorkspaceRoot
    build = $RemapBuildRoot
    cargo = $env:CARGO_HOME
    rustup = $env:RUSTUP_HOME
})

function Invoke-Checked {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable 실패 (exit=$LASTEXITCODE)" }
}
