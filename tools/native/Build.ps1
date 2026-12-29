# Run in a fresh PowerShell 7 process. All Cargo cache writes go to CargoCache.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutputDir,
    [Parameter(Mandatory)][string]$TargetDir,
    [Parameter(Mandatory)][string]$CargoCache,
    [string]$WorkspaceRoot = (Join-Path $PSScriptRoot '../..'),
    [string]$RustupHome
)
$ErrorActionPreference = 'Stop'
$Target = 'x86_64-pc-windows-msvc'
$WasmSha = '7f137977793666da655c40ebee2f32910c418516fe3d0ae45fb2e0d54c836bf9'
$Features = 'compat-log2','compat-exp2','compat-pow','compat-cbrt','compat-atan2','compat-exp','compat-hypot','compat-sin','compat-cos'
$Symbols = 'log2f','exp2f','powf','cbrtf','atan2f','expf','_hypotf','sinf','cosf'

function Sha([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function TextSha([string]$Text) { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($Text))).ToLowerInvariant() }
function Json($Value) { ConvertTo-Json -InputObject $Value -Depth 20 -Compress -WarningAction Stop }
function WriteNew([string]$Path, [string]$Content) {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Content)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
}
function Full([string]$Path) {
    if (![IO.Path]::IsPathFullyQualified($Path)) { throw "Absolute path required: $Path" }
    [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Path))
}
function Run([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Exe failed (exit $LASTEXITCODE)" }
}
function FileHashes([string]$Base, [IO.FileInfo[]]$Files) {
    $byPath = @{}
    foreach ($file in $Files) {
        $rel = [IO.Path]::GetRelativePath($Base, $file.FullName).Replace('\','/')
        $byPath[$rel] = $file.FullName
    }
    $paths = [string[]]@($byPath.Keys)
    [Array]::Sort($paths, [StringComparer]::Ordinal)
    $hashes = [ordered]@{}
    foreach ($rel in $paths) { $hashes[$rel] = Sha $byPath[$rel] }
    $hashes
}
function Tree([string]$Base) { FileHashes $Base @(Get-ChildItem -LiteralPath $Base -Recurse -File -Force) }
function AssertFileHashes([string]$Base, $Hashes) {
    foreach ($entry in $Hashes.GetEnumerator()) {
        if ((Sha (Join-Path $Base $entry.Key)) -ne $entry.Value) { throw "Renderer input changed during build: $Base/$($entry.Key)" }
    }
}

$Root = (Resolve-Path -LiteralPath $WorkspaceRoot).Path
$Crate = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../packages/lightcraft-native')).Path
$Bridge = Join-Path $Root 'packages/lightcraft-bridge'
$Lut = Join-Path $Root 'packages/lut-core'
$Manifest = Join-Path $Crate 'Cargo.toml'
$Out = Full $OutputDir
$BuildTarget = Full $TargetDir
$Cache = Full $CargoCache
if (Test-Path -LiteralPath $Out) { throw "Output already exists: $Out" }
if (!(Test-Path -LiteralPath (Split-Path -Parent $Out) -PathType Container)) { throw 'Output parent must already exist' }
if (!(Test-Path -LiteralPath $Cache -PathType Container)) { throw 'Prepared offline Cargo cache required' }
if ($Out -eq $BuildTarget -or $Out -eq $Cache -or $BuildTarget -eq $Cache) { throw 'Use distinct output, target and cache paths' }
if ((Sha (Join-Path $Bridge 'pkg/lightcraft_bridge_bg.wasm')) -ne $WasmSha) { throw 'Product WASM SHA mismatch' }

if (!$RustupHome) { $RustupHome = Join-Path $Root 'work/rust/rustup' }
$Rust = Join-Path (Resolve-Path -LiteralPath $RustupHome).Path "toolchains/1.95.0-$Target"
$Cargo = Join-Path $Rust 'bin/cargo.exe'
$Rustc = Join-Path $Rust 'bin/rustc.exe'
$RustVersion = @(Run $Rustc @('-Vv'))
if ($RustVersion[0] -notmatch '^rustc 1\.95\.0 ' -or "host: $Target" -notin $RustVersion) { throw 'Unexpected Rust toolchain' }
$CargoVersion = Run $Cargo @('-V')
if ($CargoVersion -notmatch '^cargo 1\.95\.0 ') { throw 'Unexpected Cargo toolchain' }
$VsWhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$VS = Run $VsWhere @('-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath')
if (!$VS) { throw 'MSVC x64 tools not found' }
$VsDevCmd = Join-Path $VS 'Common7/Tools/VsDevCmd.bat'
$VcVersion = '14.35.32215'
$SdkVersion = '10.0.22000.0'

# Reserve the output atomically. A failed build leaves this directory for inspection.
New-Item -ItemType Directory -Path $Out | Out-Null
$Scratch = Join-Path $Out '.build'
New-Item -ItemType Directory -Path $Scratch | Out-Null
WriteNew (Join-Path $Scratch 'msvc-env.cmd') (@(
    '@echo off',
    ('call "{0}" -no_logo -arch=x64 -host_arch=x64 -vcvars_ver={1} -winsdk={2} >nul' -f $VsDevCmd,$VcVersion,$SdkVersion),
    'if errorlevel 1 exit /b 1',
    'set'
) -join "`r`n")
Push-Location $Scratch
try {
    $vars = Run $env:ComSpec @('/d','/c','msvc-env.cmd')
    foreach ($line in $vars) {
        if ($line -match '^([^=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process') }
    }
    if ($env:VCToolsVersion -ne $VcVersion -or $env:WindowsSDKVersion.TrimEnd('\') -ne $SdkVersion) { throw 'Unexpected MSVC or Windows SDK version' }
    $Link = Join-Path $env:VCToolsInstallDir 'bin/Hostx64/x64/link.exe'
    $Dumpbin = Join-Path $env:VCToolsInstallDir 'bin/Hostx64/x64/dumpbin.exe'
    foreach ($key in 'RUSTC_WRAPPER','RUSTC_WORKSPACE_WRAPPER','CARGO_BUILD_RUSTC_WRAPPER','CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER','RUSTFLAGS','LINK','_LINK_','CL','_CL_') {
        [Environment]::SetEnvironmentVariable($key, $null, 'Process')
    }
    $env:RUSTC = $Rustc
    $env:CARGO_HOME = $Cache
    $env:CARGO_TARGET_DIR = $BuildTarget
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = $Link
    . (Join-Path $PSScriptRoot '../../packages/lightcraft-bridge/scripts/RustPaths.ps1')
    $rustFlags = Set-RemappedRustPaths ([ordered]@{
        workspace = $Root
        build = $BuildTarget
        output = $Out
        cargo = $Cache
        rustup = (Resolve-Path -LiteralPath $RustupHome).Path
    })
    $env:CARGO_NET_OFFLINE = 'true'
    $env:CARGO_NET_GIT_FETCH_WITH_CLI = 'false'
    $env:CARGO_INCREMENTAL = '0'
    $env:CARGO_BUILD_JOBS = '2'
    $env:TMP = $Scratch
    $env:TEMP = $Scratch
    $common = @('--manifest-path',$Manifest,'--offline','--locked','--no-default-features','--features',($Features -join ','))
    $meta = (Run $Cargo (@('metadata','--format-version','1','--filter-platform',$Target) + $common) | Out-String) | ConvertFrom-Json
    $local = @{}
    foreach ($p in $meta.packages) { if (!$p.source) { $local[$p.name] = $p } }
    foreach ($pair in @(
        @('photoframe-lightcraft-native',$Manifest),
        @('photoframe-lightcraft-bridge',(Join-Path $Bridge 'Cargo.toml')),
        @('photoframe-lut',(Join-Path $Lut 'Cargo.toml')),
        @('lightcraft-pipeline',(Join-Path $Bridge 'vendor/lightcraft-pipeline/Cargo.toml')),
        @('libm',(Join-Path $Crate 'vendor/libm/Cargo.toml'))
    )) {
        if ((Full $local[$pair[0]].manifest_path) -ne (Full $pair[1])) { throw "Unexpected source path: $($pair[0])" }
    }
    $byId = @{}
    foreach ($node in $meta.resolve.nodes) { $byId[$node.id] = $node }
    if (@($byId[$local['photoframe-lightcraft-bridge'].id].features).Count -or @($byId[$local['libm'].id].features).Count) {
        throw 'Bridge and libm must use no optional features'
    }
    $thirdParty = @(
        foreach ($pkg in ($meta.packages | Where-Object source | Sort-Object name,version,source)) {
            $base = Split-Path -Parent $pkg.manifest_path
            $files = Tree $base
            $licenses = [ordered]@{}
            $licenseNames = @($files.Keys | Where-Object { $_ -match '(?i)(^|/)(LICENSE|LICENCE|COPYING|NOTICE)([-._/]|$)' })
            if ($pkg.license_file -and $pkg.license_file -notin $licenseNames) { $licenseNames += $pkg.license_file }
            foreach ($name in $licenseNames) { $licenses[$name] = Sha (Join-Path $base $name) }
            $archiveSha = $null
            if ($pkg.source -like 'registry+*') {
                $index = Split-Path -Leaf (Split-Path -Parent $base)
                $archiveSha = Sha (Join-Path $Cache "registry/cache/$index/$($pkg.name)-$($pkg.version).crate")
            } elseif ($pkg.source -like 'git+*') {
                # Cargo git crates inherit workspace-level versions and licenses.
                $gitRoot = $base
                while (!(Test-Path -LiteralPath (Join-Path $gitRoot '.git'))) {
                    $parent = Split-Path -Parent $gitRoot
                    if (!$parent) { throw "Git checkout root not found for $($pkg.name)" }
                    $gitRoot = $parent
                }
                $files['workspace/Cargo.toml'] = Sha (Join-Path $gitRoot 'Cargo.toml')
                foreach ($file in (Get-ChildItem -LiteralPath $gitRoot -File -Include 'LICENSE*','LICENCE*','COPYING*','NOTICE*')) {
                    $licenses["workspace/$($file.Name)"] = Sha $file.FullName
                }
            }
            [ordered]@{ name=$pkg.name; version=$pkg.version; source=$pkg.source; repository=$pkg.repository;
                features=@($byId[$pkg.id].features); files=$files.Count; treeSha256=(TextSha (Json $files));
                registryArchiveSha256=$archiveSha; spdx=$pkg.license; licenseFiles=$licenses }
        }
    )
    $helperFiles = FileHashes $Crate @(
        Get-ChildItem -LiteralPath (Join-Path $Crate 'src'),(Join-Path $Crate 'vendor') -File -Force -Recurse
        Get-Item -LiteralPath $Manifest,(Join-Path $Crate 'Cargo.lock')
    )
    $bridgeFiles = FileHashes $Bridge @(
        Get-ChildItem -LiteralPath (Join-Path $Bridge 'src'),(Join-Path $Bridge 'vendor'),(Join-Path $Bridge 'licenses'),(Join-Path $Bridge 'assets') -File -Force -Recurse
        foreach ($name in 'Cargo.toml','Cargo.lock','NOTICE','build-provenance.json','dependency-sources.json','control-schema.json') { Get-Item -LiteralPath (Join-Path $Bridge $name) }
    )
    $lutFiles = FileHashes $Lut @(
        Get-ChildItem -LiteralPath (Join-Path $Lut 'src') -File -Force -Recurse
        Get-Item -LiteralPath (Join-Path $Lut 'Cargo.toml')
    )
    $toolchain = [ordered]@{
        rustc=$RustVersion; rustcSha256=(Sha $Rustc); cargo=$CargoVersion; cargoSha256=(Sha $Cargo);
        rustTargetLibs=(Tree (Join-Path $Rust "lib/rustlib/$Target/lib"));
        msvc=$VcVersion; linkFileVersion=(Get-Item -LiteralPath $Link).VersionInfo.FileVersion; linkSha256=(Sha $Link);
        windowsSdk=$SdkVersion; target=$Target
    }
    $identity = [ordered]@{
        schema=1; protocol=1; wasmSha256=$WasmSha; target=$Target; profile='release opt-level=2 lto=thin panic=abort';
        features=$Features; retainedLinkSymbols=$Symbols; rustFlags=$rustFlags;
        helperFiles=$helperFiles; bridgeFiles=$bridgeFiles; lutFiles=$lutFiles; thirdParty=$thirdParty; toolchain=$toolchain
    }
    $identityJson = Json $identity
    $fingerprint = TextSha $identityJson
    $include = Join-Path $Scratch 'renderer_id.rs.inc'
    WriteNew $include ('"' + $fingerprint + '"' + "`n")
    $env:PHOTOFRAME_NATIVE_RENDERER_INCLUDE = $include
    $map = Join-Path $Scratch 'native_helper.map'
    $linkArgs = @('-C',"link-arg=/MAP:$map")
    foreach ($symbol in $Symbols) { $linkArgs += @('-C',"link-arg=/INCLUDE:$symbol") }
    $messages = @(Run $Cargo (@('rustc','--release','--target',$Target,'--bin','native_helper','--message-format=json-render-diagnostics') + $common + @('--') + $linkArgs))
    $exe = $null
    foreach ($message in $messages) {
        $artifact = ConvertFrom-Json -InputObject $message
        if ($artifact.reason -eq 'compiler-artifact' -and $artifact.target.name -eq 'native_helper' -and $artifact.executable) { $exe = $artifact.executable }
    }
    if (!$exe) { throw 'Cargo did not report the helper EXE' }
    $imports = @(Run $Dumpbin @('/NOLOGO','/IMPORTS',$exe))
    WriteNew (Join-Path $Scratch 'native_helper.imports.txt') ($imports -join "`n")
    $mapText = Get-Content -LiteralPath $map -Raw
    $linkEvidence = [ordered]@{}
    foreach ($symbol in $Symbols) {
        $escaped = [Regex]::Escape($symbol)
        $match = [Regex]::Match($mapText, "(?m)^\s*[0-9A-Fa-f]+:[0-9A-Fa-f]+\s+$escaped\s+[^\r\n]+")
        if (!$match.Success -or $match.Value -notmatch 'native_helper\.' -or ($imports -match "\s$escaped\s*$")) { throw "Missing local helper linkage for $symbol" }
        $linkEvidence[$symbol] = $match.Value.Trim()
    }
    AssertFileHashes $Crate $helperFiles
    AssertFileHashes $Bridge $bridgeFiles
    AssertFileHashes $Lut $lutFiles
    if ((Sha (Join-Path $Bridge 'pkg/lightcraft_bridge_bg.wasm')) -ne $WasmSha) { throw 'Product WASM changed during build' }
    $helperName = 'native_helper.exe'
    $receipt = [ordered]@{
        protocol=1; rendererFingerprint=$fingerprint; wasmSha256=$WasmSha; exeSha256=(Sha $exe);
        exeBytes=(Get-Item -LiteralPath $exe).Length; helperFile=$helperName;
        fingerprintDefinition='SHA-256 of exact UTF-8 renderer-inputs.json (no BOM or trailing LF); generated renderer include excluded';
        rendererInputsFile='.build/renderer-inputs.json'; identity=$identity; symbols=$linkEvidence;
        builderSha256=(Sha $PSCommandPath); mapSha256=(Sha $map)
    }
    WriteNew (Join-Path $Scratch 'renderer-inputs.json') $identityJson
    [IO.File]::Copy($exe, (Join-Path $Out $helperName), $false)
    if ((Sha (Join-Path $Out $helperName)) -ne $receipt.exeSha256) { throw 'Copied EXE SHA mismatch' }
    WriteNew (Join-Path $Out 'native-manifest.json') ((ConvertTo-Json -InputObject $receipt -Depth 20 -WarningAction Stop) + "`n")
    Write-Output (Json ([ordered]@{ output=$Out; rendererFingerprint=$fingerprint; exeSha256=$receipt.exeSha256; exeBytes=$receipt.exeBytes }))
} finally { Pop-Location }
