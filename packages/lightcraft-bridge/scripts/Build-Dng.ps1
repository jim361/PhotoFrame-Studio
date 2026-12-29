param([ValidateSet('Native','Wasm','Default','Memory','Audit','Diagnostic','Regression','CameraNative')][string]$Mode='Native')
$ErrorActionPreference='Stop'
$DngBridge=Split-Path $PSScriptRoot -Parent
$DngWorkspace=(Resolve-Path -LiteralPath (Join-Path $DngBridge '../..')).Path
$DngResearch=Join-Path $DngWorkspace 'work/engine-research'
$DngRoot=Join-Path $DngResearch 'dng-build'
$DngRust=Join-Path $DngWorkspace 'work/rust'
$DngHome=Join-Path $DngResearch 'dng-cargo'
$DngToolchain=Join-Path $DngRust 'rustup/toolchains/1.95.0-x86_64-pc-windows-msvc/bin'
$DngRegistry='index.crates.io-1949cf8c6b5b557f'
New-Item -ItemType Directory -Force -Path $DngRoot,(Join-Path $DngRoot 'tmp'),(Join-Path $DngResearch 'dng-fixtures') | Out-Null
# Copy immutable cached archives and git databases; Cargo mutates only the experiment's home.
if (!(Test-Path -LiteralPath (Join-Path $DngHome 'prepared-v1'))) {
    New-Item -ItemType Directory -Force -Path (Join-Path $DngHome 'registry/cache'),(Join-Path $DngHome "registry/index/$DngRegistry"),(Join-Path $DngHome 'git') | Out-Null
    Copy-Item -LiteralPath (Join-Path $DngRust 'cargo/git/db') -Destination (Join-Path $DngHome 'git/db') -Recurse -Force
    Copy-Item -LiteralPath (Join-Path $DngRust "cargo/registry/index/$DngRegistry/config.json") -Destination (Join-Path $DngHome "registry/index/$DngRegistry/config.json")
    $DngLock=Get-Content -LiteralPath (Join-Path $DngBridge 'Cargo.lock') -Raw
    foreach ($DngBlock in ($DngLock -split '\[\[package\]\]')) {
        if ($DngBlock -notmatch 'source = "registry\+') {continue}
        $DngName=[regex]::Match($DngBlock,'(?m)^name = "([^"]+)"').Groups[1].Value
        $DngVersion=[regex]::Match($DngBlock,'(?m)^version = "([^"]+)"').Groups[1].Value
        $DngArchive=Join-Path $DngRust "cargo/registry/cache/$DngRegistry/$DngName-$DngVersion.crate"
        if (Test-Path -LiteralPath $DngArchive) {
            New-Item -ItemType Directory -Force -Path (Join-Path $DngHome "registry/cache/$DngRegistry") | Out-Null
            Copy-Item -LiteralPath $DngArchive -Destination (Join-Path $DngHome "registry/cache/$DngRegistry/$DngName-$DngVersion.crate")
        }
        $DngPart=if ($DngName.Length -eq 1) {"1/$DngName"} elseif ($DngName.Length -eq 2) {"2/$DngName"} elseif ($DngName.Length -eq 3) {"3/$($DngName[0])/$DngName"} else {"$($DngName.Substring(0,2))/$($DngName.Substring(2,2))/$DngName"}
        $DngIndexTarget=Join-Path $DngHome "registry/index/$DngRegistry/.cache/$DngPart"
        New-Item -ItemType Directory -Force -Path (Split-Path $DngIndexTarget -Parent) | Out-Null
        Copy-Item -LiteralPath (Join-Path $DngRust "cargo/registry/index/$DngRegistry/.cache/$DngPart") -Destination $DngIndexTarget
    }
    Set-Content -LiteralPath (Join-Path $DngHome 'prepared-v1') -Value 'offline cached inputs only'
}
$env:CARGO_HOME=$DngHome
$env:CARGO_TARGET_DIR=Join-Path $DngResearch $(if ($Mode -eq 'Default') {'dng-default-target'}else{'dng-target'})
$env:RUSTUP_HOME=Join-Path $DngRust 'rustup'
$env:RUSTUP_TOOLCHAIN='1.95.0-x86_64-pc-windows-msvc'
$env:RUSTC=Join-Path $DngToolchain 'rustc.exe'
$env:CARGO_ENCODED_RUSTFLAGS='--remap-path-prefix='+$DngWorkspace+'=/workspace'
$env:CARGO_NET_OFFLINE='true'
$env:CARGO_INCREMENTAL='0'
$env:TMP=Join-Path $DngRoot 'tmp';$env:TEMP=$env:TMP
$DngVsEnv=& $env:ComSpec /d /c (Join-Path $DngRust 'msvc-env.cmd')
if ($LASTEXITCODE -ne 0) {throw 'Existing MSVC environment failed'}
foreach ($DngLine in $DngVsEnv) {if ($DngLine -match '^([^=]+)=(.*)$') {[Environment]::SetEnvironmentVariable($Matches[1],$Matches[2],'Process')}}
$env:PATH=$DngToolchain+';'+(Join-Path $DngRust 'tools/wasm-bindgen-0.2.129-x86_64-pc-windows-msvc')+';'+$env:PATH
function Invoke-DngChecked([string]$Exe,[string[]]$ArgList) {& $Exe @ArgList;if ($LASTEXITCODE -ne 0) {throw "$Exe failed exit=$LASTEXITCODE"}}
$DngManifest=Join-Path $DngBridge 'Cargo.toml'
$env:BRIDGE_DNG_FIXTURE_DIR=Join-Path $DngResearch 'dng-fixtures'
if ($Mode -eq 'Native') {
    Invoke-DngChecked 'python' @((Join-Path $DngBridge 'tests/dng-fixtures.py'),$env:BRIDGE_DNG_FIXTURE_DIR)
    # Updating the root package's dependency list does not replace pinned versions.
    Invoke-DngChecked 'cargo' @('test','--manifest-path',$DngManifest,'--offline','--features','experimental-dng','--lib','--test','dng','--test','dng-camera-input')
} elseif ($Mode -eq 'CameraNative') {
    if (!$env:BRIDGE_DNG_CAMERA_INPUT -or !$env:BRIDGE_DNG_CAMERA_OUTPUT) {throw 'Set BRIDGE_DNG_CAMERA_INPUT and BRIDGE_DNG_CAMERA_OUTPUT for opt-in camera proof'}
    Invoke-DngChecked 'cargo' @('test','--manifest-path',$DngManifest,'--offline','--locked','--features','experimental-dng','--test','dng-camera-input','real_camera_env_optin_acceptance','--','--nocapture')
} elseif ($Mode -in @('Wasm','Default')) {
    $DngArgs=@('build','--manifest-path',$DngManifest,'--offline','--locked','--target','wasm32-unknown-unknown','--release','--lib')
    if ($Mode -eq 'Wasm') {$DngArgs+=@('--features','experimental-dng')}
    Invoke-DngChecked 'cargo' $DngArgs
    $DngOutput=Join-Path $DngResearch $(if ($Mode -eq 'Default') {'dng-default-pkg'}else{'dng-pkg'})
    Invoke-DngChecked 'wasm-bindgen' @((Join-Path $env:CARGO_TARGET_DIR 'wasm32-unknown-unknown/release/photoframe_lightcraft_bridge.wasm'),'--target','web','--out-dir',$DngOutput,'--out-name','lightcraft_bridge')
    if ($Mode -eq 'Default') {
        . (Join-Path $PSScriptRoot 'Proof-Run.ps1')
        Invoke-BridgeProofRun -WorkspaceRoot $DngWorkspace -Action {
            Invoke-DngChecked 'cargo' @('test','--manifest-path',$DngManifest,'--locked','--offline','--lib','--tests')
        }
    }
} elseif ($Mode -eq 'Regression') {
    Invoke-DngChecked 'python' @((Join-Path $DngBridge 'tests/dng-regression.py'),$DngWorkspace)
} elseif ($Mode -eq 'Memory') {
    Invoke-DngChecked 'python' @((Join-Path $DngBridge 'tests/dng-fixtures.py'),$env:BRIDGE_DNG_FIXTURE_DIR,'--memory')
    Invoke-DngChecked 'node' @((Join-Path $DngBridge 'tests/dng-memory.mjs'))
} elseif ($Mode -eq 'Diagnostic') {
    $DngDiag=Join-Path $DngResearch 'dng-diagnostic'
    $DngDiagManifest=Join-Path $DngDiag 'Cargo.toml'
    Invoke-DngChecked 'cargo' @('run','--offline','--manifest-path',$DngDiagManifest,'--',(Join-Path $env:BRIDGE_DNG_FIXTURE_DIR 'le-o1.dng'),(Join-Path $DngDiag 'native.json'))
    Invoke-DngChecked 'cargo' @('build','--offline','--manifest-path',$DngDiagManifest,'--target','wasm32-unknown-unknown','--release','--lib')
    Invoke-DngChecked 'wasm-bindgen' @((Join-Path $env:CARGO_TARGET_DIR 'wasm32-unknown-unknown/release/dng_stage_diagnostic.wasm'),'--target','web','--out-dir',(Join-Path $DngDiag 'pkg'),'--out-name','dng_diagnostic')
    Invoke-DngChecked 'node' @((Join-Path $DngDiag 'compare.mjs'))
} elseif ($Mode -eq 'Audit') {
    Invoke-DngChecked 'python' @((Join-Path $DngBridge 'tests/dng-audit.py'),$DngWorkspace)
}
