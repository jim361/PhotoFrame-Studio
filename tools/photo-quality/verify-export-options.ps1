param([Parameter(Mandatory)][string]$Directory, [string]$ReportDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
$proofDirectory = (Resolve-Path -LiteralPath $Directory).Path
$proofRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../work/export-options'))
if (!$proofDirectory.StartsWith($proofRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Expected output options proof directory' }
$manifest = Get-Content -LiteralPath (Join-Path $proofDirectory 'manifest.json') -Raw | ConvertFrom-Json
if (!$ReportDirectory) { $ReportDirectory = $proofDirectory }
$reportPath = Join-Path (Resolve-Path -LiteralPath $ReportDirectory).Path 'wic.json'
if (Test-Path -LiteralPath $reportPath) { throw 'Preserve previous report' }
function Decode-Photo([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $decoder = [Windows.Media.Imaging.BitmapDecoder]::Create($stream, [Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat, [Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
        if ($decoder.Frames.Count -ne 1) { throw 'Multiple frames' }
        $frame = $decoder.Frames[0]
        $stride = [int][Math]::Ceiling($frame.PixelWidth * $frame.Format.BitsPerPixel / 8)
        $pixels = [byte[]]::new($stride * $frame.PixelHeight)
        $frame.CopyPixels($pixels, $stride, 0)
        return @{ width=$frame.PixelWidth; height=$frame.PixelHeight; format=$frame.Format.ToString(); sampleSha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($pixels)).ToLowerInvariant() }
    } finally { $stream.Dispose() }
}
$results = foreach ($row in $manifest.results) {
    if ($row.id -notmatch '^[a-z0-9-]+$') { throw 'Invalid fixture ID' }
    if ($row.files) {
        $png = Decode-Photo (Join-Path $proofDirectory ($row.id + '.png'))
        foreach ($extension in @('png','tif','jpg')) {
            $decoded = if ($extension -eq 'png') { $png } else { Decode-Photo (Join-Path $proofDirectory ($row.id + '.' + $extension)) }
            if ($decoded.width -ne $row.width -or $decoded.height -ne $row.height) { throw 'Dimensions differ' }
            if ($extension -ne 'jpg' -and $decoded.format -ne 'Rgb48') { throw 'Expected RGB48' }
            if ($extension -eq 'tif' -and $decoded.sampleSha256 -ne $png.sampleSha256) { throw 'U16 PNG/TIFF samples differ' }
            @{id=$row.id; extension=$extension; decoded=$decoded; tiffSamplesMatchPng=($extension -eq 'tif')}
        }
    } else {
        foreach ($quality in $row.qualities) {
            if ($quality.quality -isnot [long] -and $quality.quality -isnot [int] -or $quality.quality -lt 1 -or $quality.quality -gt 100) { throw 'Invalid JPEG quality' }
            $id = $row.id.Replace('-qualities','') + '-quality-' + $quality.quality
            @{id=$id; extension='jpg'; decoded=(Decode-Photo (Join-Path $proofDirectory ($id + '.jpg')))}
        }
    }
}
$report = @{ status='PASS'; wasmSha256=$manifest.wasmSha256; manifestSha256=(Get-FileHash -LiteralPath (Join-Path $proofDirectory 'manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant(); sourceDirectory=$proofDirectory; results=@($results) } | ConvertTo-Json -Depth 8
$reportStream = [IO.File]::Open($reportPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
try {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($report + "`n")
    $reportStream.Write($bytes, 0, $bytes.Length)
} finally { $reportStream.Dispose() }
Write-Output "WIC PASS: $($results.Count) files, exact RGB48 TIFF/PNG matches"
