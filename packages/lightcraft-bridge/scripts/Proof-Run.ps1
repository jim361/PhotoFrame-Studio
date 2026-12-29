$ErrorActionPreference = 'Stop'
$BridgeProofVariables = @('BRIDGE_PROOF_RUN_DIR', 'BRIDGE_PROOF_FIXTURE_DIR', 'BRIDGE_TIFF_FIXTURE_DIR',
    'BRIDGE_PROOF_REPORT_DIR', 'BRIDGE_PROOF_RESULT_PATH', 'FILM_RAW_RESULT_DIR')

function New-BridgeProofRun {
    param([Parameter(Mandatory=$true)][string]$WorkspaceRoot)
    function AbsolutePath([string]$Value) {
        if (![IO.Path]::IsPathFullyQualified($Value)) { throw "Proof output must be an absolute path: $Value" }
        [IO.Path]::GetFullPath($Value)
    }
    function SelectedPath([string]$Name, [string]$Default) {
        $Value = [Environment]::GetEnvironmentVariable($Name, 'Process')
        if ($null -ne $Value) { AbsolutePath $Value } else { AbsolutePath $Default }
    }
    function ClaimDirectory([string]$Path) {
        if (Test-Path -LiteralPath $Path) {
            if (!(Get-Item -LiteralPath $Path).PSIsContainer -or
                @(Get-ChildItem -LiteralPath $Path -Force | Select-Object -First 1).Count) {
                throw "Proof output directory must be new or empty: $Path"
            }
        }
        [IO.Directory]::CreateDirectory($Path) | Out-Null
        # CreateNew also rejects another run claiming the same empty directory concurrently.
        $Claim = [IO.File]::Open((Join-Path $Path '.bridge-proof-run'), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $Claim.Dispose()
    }
    $Run = SelectedPath 'BRIDGE_PROOF_RUN_DIR' (Join-Path $WorkspaceRoot ('work/bridge-proof/' + [guid]::NewGuid().ToString('N')))
    $Paths = @{
        BRIDGE_PROOF_RUN_DIR = $Run
        BRIDGE_PROOF_FIXTURE_DIR = SelectedPath 'BRIDGE_PROOF_FIXTURE_DIR' (Join-Path $Run 'fixtures')
        BRIDGE_TIFF_FIXTURE_DIR = SelectedPath 'BRIDGE_TIFF_FIXTURE_DIR' (Join-Path $Run 'tiff-fixtures')
        BRIDGE_PROOF_REPORT_DIR = SelectedPath 'BRIDGE_PROOF_REPORT_DIR' (Join-Path $Run 'reports')
        FILM_RAW_RESULT_DIR = SelectedPath 'FILM_RAW_RESULT_DIR' (Join-Path $Run 'fill-order')
    }
    $Paths.BRIDGE_PROOF_RESULT_PATH = SelectedPath 'BRIDGE_PROOF_RESULT_PATH' (Join-Path $Paths.BRIDGE_PROOF_REPORT_DIR 'stage2-memory.json')
    if (Test-Path -LiteralPath $Paths.BRIDGE_PROOF_RESULT_PATH) { throw "Proof result already exists: $($Paths.BRIDGE_PROOF_RESULT_PATH)" }
    ClaimDirectory $Run
    foreach ($Name in @('BRIDGE_PROOF_FIXTURE_DIR', 'BRIDGE_TIFF_FIXTURE_DIR', 'BRIDGE_PROOF_REPORT_DIR', 'FILM_RAW_RESULT_DIR')) {
        ClaimDirectory $Paths[$Name]
    }
    return $Paths
}

function Invoke-BridgeProofRun {
    param([Parameter(Mandatory=$true)][string]$WorkspaceRoot, [Parameter(Mandatory=$true)][scriptblock]$Action)
    $Previous = @{}
    foreach ($Name in $BridgeProofVariables) { $Previous[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process') }
    $Run = New-BridgeProofRun -WorkspaceRoot $WorkspaceRoot
    try {
        foreach ($Name in $BridgeProofVariables) { [Environment]::SetEnvironmentVariable($Name, $Run[$Name], 'Process') }
        Write-Host "Bridge proof run: $($Run.BRIDGE_PROOF_RUN_DIR)"
        & $Action
    } finally {
        foreach ($Name in $BridgeProofVariables) {
            $Value = if ($null -eq $Previous[$Name]) { [NullString]::Value } else { $Previous[$Name] }
            [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
        }
    }
}
