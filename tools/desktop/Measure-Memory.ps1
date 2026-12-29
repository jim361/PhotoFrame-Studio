param([Parameter(Mandatory)][string]$OutputPath)
$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$AppExe = (Resolve-Path (Join-Path $ProjectRoot 'work/desktop-installed/photoframe-studio-desktop.exe')).Path
$Processes = Get-CimInstance Win32_Process
$Roots = @($Processes | Where-Object ExecutablePath -eq $AppExe)
if ($Roots.Count -ne 1) { throw 'Expected exactly one installed editor process.' }
$Ids = [System.Collections.Generic.HashSet[uint32]]::new()
[void]$Ids.Add($Roots[0].ProcessId)
do {
    $Added = $false
    foreach ($Process in $Processes) {
        if ($Ids.Contains($Process.ParentProcessId) -and $Ids.Add($Process.ProcessId)) { $Added = $true }
    }
} while ($Added)
$Rows = foreach ($ProcessId in $Ids) {
    $Process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($Process) { [pscustomobject]@{ Name = $Process.ProcessName; ProcessId = $Process.Id; WorkingSet = $Process.WorkingSet64; PrivateBytes = $Process.PrivateMemorySize64 } }
}
$Rows | ConvertTo-Json | Set-Content -LiteralPath $OutputPath -Encoding utf8
$Rows | Measure-Object -Property WorkingSet,PrivateBytes -Sum | Select-Object Property,Sum
