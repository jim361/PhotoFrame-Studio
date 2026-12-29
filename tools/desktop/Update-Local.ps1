param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$InstallerSha256,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$InstalledHostSha256
)
$ErrorActionPreference = 'Stop'
$Repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$InstallDir = (Resolve-Path -LiteralPath (Join-Path $Repo 'work/desktop-installed')).Path
$ExeName = 'photoframe-studio-desktop.exe'
$Exe = Join-Path $InstallDir $ExeName
$Shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'PhotoFrame Studio.lnk'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$Release = [regex]::Match([IO.Path]::GetFileName($Installer), '^PhotoFrame Studio_(\d+\.\d+\.\d+)_x64-setup\.exe$')
function Get-Sha([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
if (!$Release.Success -or (Get-Sha $Installer) -ne $InstallerSha256) { throw '설치 파일 이름 또는 SHA-256이 일치하지 않습니다.' }
$Shell = New-Object -ComObject WScript.Shell
if (!(Test-Path -LiteralPath $Shortcut -PathType Leaf) -or $Shell.CreateShortcut($Shortcut).TargetPath -ne $Exe) {
    throw '시작 메뉴 바로가기가 현재 검증용 설치 위치를 가리키지 않습니다.'
}
if (Get-Process -Name 'photoframe-studio-desktop' -ErrorAction SilentlyContinue) {
    throw 'PhotoFrame Studio를 정상 종료한 뒤 업데이트하세요.'
}
$OldVersion = (Get-Item -LiteralPath $Exe).VersionInfo.ProductVersion
$NewVersion = $Release.Groups[1].Value
if ([version]$NewVersion -le [version]$OldVersion) { throw "업데이트 버전 $NewVersion 은(는) 설치된 $OldVersion 보다 높아야 합니다." }

$Backup = Join-Path (Join-Path $Repo 'work') ('desktop-update-backup-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Backup | Out-Null
Copy-Item -LiteralPath $InstallDir -Destination (Join-Path $Backup 'installed') -Recurse
Copy-Item -LiteralPath $Shortcut -Destination $Backup
$Profile = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'io.photoframestudio.desktop'
$BackupProfile = Join-Path $Backup 'profile'
$DataDirs = @('EBWebView/Default/IndexedDB','EBWebView/Default/Local Storage','EBWebView/Default/Session Storage')
function Get-WorkHashes([string]$Root) {
    $rows = foreach ($name in $DataDirs) {
        $dir = Join-Path $Root $name
        if (Test-Path -LiteralPath $dir) {
            Get-ChildItem -LiteralPath $dir -File -Recurse | Sort-Object FullName | ForEach-Object {
                "$(Get-Sha $_.FullName) $([IO.Path]::GetRelativePath($Root, $_.FullName))"
            }
        }
    }
    $rows -join "`n"
}
$Before = Get-WorkHashes $Profile
if (Test-Path -LiteralPath $Profile -PathType Container) {
    & robocopy.exe $Profile $BackupProfile /E /XJ /COPY:DAT /R:0 /W:0 /NFL /NDL /NJH /NJS /NP
    if ($LASTEXITCODE -ge 8 -or (Get-WorkHashes $BackupProfile) -cne $Before) { throw '작업 데이터 백업을 검증하지 못했습니다.' }
}
if ((Get-Sha (Join-Path $Backup "installed/$ExeName")) -ne (Get-Sha $Exe)) { throw '기존 실행 파일 백업이 일치하지 않습니다.' }
if (Get-Process -Name 'photoframe-studio-desktop' -ErrorAction SilentlyContinue) { throw '업데이트 전 앱이 다시 열렸습니다.' }
Write-Output "Backup: $Backup"

# NSIS requires /D= as the last argument, with the absolute path unquoted.
$Process = Start-Process -FilePath $Installer -ArgumentList "/S /UPDATE /D=$InstallDir" -WindowStyle Hidden -Wait -PassThru
if ($Process.ExitCode -ne 0) { throw "설치기의 종료 코드: $($Process.ExitCode)" }
if ((Get-Item -LiteralPath $Exe).VersionInfo.ProductVersion -ne $NewVersion -or (Get-Sha $Exe) -ne $InstalledHostSha256) {
    throw '설치된 프로그램 버전 또는 SHA-256이 빌드 결과와 일치하지 않습니다.'
}
if ($Shell.CreateShortcut($Shortcut).TargetPath -ne $Exe -or (Get-WorkHashes $Profile) -cne $Before) {
    throw '시작 메뉴 바로가기 또는 기존 작업 데이터가 변경되었습니다.'
}
[ordered]@{ from=$OldVersion; to=$NewVersion; executable=$Exe; shortcut=$Shortcut; backup=$Backup; workFilesUnchanged=$true; hostSha256=(Get-Sha $Exe) } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Backup 'update-result.json') -Encoding utf8
Get-Content -LiteralPath (Join-Path $Backup 'update-result.json') -Raw
