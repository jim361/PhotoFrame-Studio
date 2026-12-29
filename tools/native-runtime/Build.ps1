$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$Bridge = Join-Path $Root 'packages/lightcraft-bridge'
$Rust = Join-Path $Root 'work/rust'
$Work = Join-Path $Root 'work/native-runtime-20261107/worker-native'
$env:RUSTUP_HOME = Join-Path $Rust 'rustup'
$env:CARGO_HOME = Join-Path $Rust 'cargo'
$env:CARGO_TARGET_DIR = Join-Path $Work 'target'
$env:RUSTUP_TOOLCHAIN = '1.95.0-x86_64-pc-windows-msvc'
$env:CARGO_ENCODED_RUSTFLAGS = '--remap-path-prefix=' + $Root + '=/workspace'

# Follow the bridge's Environment.ps1, but never regenerate its shared batch file.
$VsWhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$VsPath = & $VsWhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$VsPath) { throw 'MSVC x64 tools not found' }
$VsDevCmd = Join-Path $VsPath 'Common7/Tools/VsDevCmd.bat'
New-Item -ItemType Directory -Path $Work -Force | Out-Null
$Batch = 'msvc-env-' + [Guid]::NewGuid().ToString('N') + '.cmd'
@('@echo off', "call `"$VsDevCmd`" -no_logo -arch=x64 -host_arch=x64 >nul", 'if errorlevel 1 exit /b 1', 'set') |
    Set-Content -LiteralPath (Join-Path $Work $Batch) -Encoding ascii
Push-Location $Work
try {
    $Vars = & $env:ComSpec /d /c $Batch
    if ($LASTEXITCODE -ne 0) { throw 'MSVC environment setup failed' }
} finally {
    Pop-Location
    Remove-Item -LiteralPath (Join-Path $Work $Batch)
}
foreach ($Line in $Vars) {
    if ($Line -match '^([^=]+)=(.*)$') {
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
}
$env:PATH = (Join-Path $env:CARGO_HOME 'bin') + ';' + $env:PATH

& rustc -Vv
if ($LASTEXITCODE -ne 0) { throw 'rustc -Vv failed' }
& cargo -V
if ($LASTEXITCODE -ne 0) { throw 'cargo -V failed' }
& cargo build --manifest-path (Join-Path $Bridge 'Cargo.toml') --locked --offline --release --target x86_64-pc-windows-msvc --example native_runtime
if ($LASTEXITCODE -ne 0) { throw 'Native runtime build failed' }
