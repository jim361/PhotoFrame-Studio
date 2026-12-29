. (Join-Path $PSScriptRoot 'Environment.ps1')
$DownloadRoot = Join-Path $RustRoot 'downloads'
$ToolsRoot = Join-Path $RustRoot 'tools'
New-Item -ItemType Directory -Path $DownloadRoot, $ToolsRoot -Force | Out-Null
$ChecksumLog = Join-Path $DownloadRoot 'verified-checksums.txt'

function Get-VerifiedFile {
    param([string]$Url, [string]$Target, [string]$ChecksumSuffix = '.sha256')
    Invoke-WebRequest -Uri ($Url + $ChecksumSuffix) -OutFile ($Target + $ChecksumSuffix) -TimeoutSec 120
    $Expected = ((Get-Content -LiteralPath ($Target + $ChecksumSuffix) -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    if ($Expected -notmatch '^[0-9a-f]{64}$') { throw "잘못된 공식 checksum: $Url" }
    if (!(Test-Path -LiteralPath $Target) -or (Get-FileHash -LiteralPath $Target -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Expected) {
        Invoke-WebRequest -Uri $Url -OutFile $Target -TimeoutSec 120
    }
    $Actual = (Get-FileHash -LiteralPath $Target -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) { throw "SHA256 불일치: $Url" }
    "$Actual  $Url" | Add-Content -LiteralPath $ChecksumLog
    Write-Host "SHA256 확인: $Url"
}

$Manifest = Join-Path $DownloadRoot 'channel-rust-1.95.0.toml'
Get-VerifiedFile 'https://static.rust-lang.org/dist/channel-rust-1.95.0.toml' $Manifest
$Installer = Join-Path $DownloadRoot 'rustup-init.exe'
Get-VerifiedFile 'https://static.rust-lang.org/rustup/archive/1.29.3/x86_64-pc-windows-msvc/rustup-init.exe' $Installer
if ((Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne '38027d51d69a5d05493627a0634dbea52d6cd793c8f072d2373d3f4163eec7db') {
    throw '검토한 rustup 1.29.3 설치기와 다릅니다. 실행하지 않았습니다.'
}
if (!(Test-Path -LiteralPath (Join-Path $env:CARGO_HOME 'bin/rustup.exe'))) {
    Invoke-Checked $Installer @('-y', '--no-modify-path', '--profile', 'minimal', '--default-host', 'x86_64-pc-windows-msvc', '--default-toolchain', '1.95.0')
} else {
    Invoke-Checked 'rustup' @('toolchain', 'install', '1.95.0', '--profile', 'minimal', '--no-self-update')
}
Invoke-Checked 'rustup' @('set', 'auto-self-update', 'disable')
# Rustup validates each component against the official channel manifest's checksum.
Invoke-Checked 'rustup' @('target', 'add', '--toolchain', '1.95.0', 'wasm32-unknown-unknown')

$ArchiveName = 'wasm-bindgen-0.2.129-x86_64-pc-windows-msvc.tar.gz'
$Archive = Join-Path $DownloadRoot $ArchiveName
Get-VerifiedFile ('https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.129/' + $ArchiveName) $Archive '.sha256sum'
$Entries = & tar -tzf $Archive
if ($LASTEXITCODE -ne 0 -or @($Entries | Where-Object { $_ -match '(^/|(^|/)\.\.(/|$)|^[A-Za-z]:)' }).Count) {
    throw '압축 파일의 경로를 검증하지 못했습니다.'
}
Invoke-Checked 'tar' @('-xzf', $Archive, '-C', $ToolsRoot)
Invoke-Checked 'rustc' @('--version', '--verbose')
Invoke-Checked 'cargo' @('--version')
Invoke-Checked 'wasm-bindgen' @('--version')
Invoke-Checked 'rustup' @('target', 'list', '--installed')
