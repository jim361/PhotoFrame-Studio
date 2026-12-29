param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
$ProofRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../work/export-formats'))
$ProofPath = (Resolve-Path -LiteralPath $Directory).Path
if (!$ProofPath.StartsWith($ProofRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Expected export proof directory' }
$Manifest = Get-Content -LiteralPath (Join-Path $ProofPath 'manifest.json') -Raw | ConvertFrom-Json
$Rows = foreach ($Row in $Manifest.results) {
    if ($Row.id -notmatch '^[a-z0-9-]+$') { throw 'Invalid fixture ID' }
    foreach ($Extension in @('tif','jpg')) {
        $Stream = [IO.File]::OpenRead((Join-Path $ProofPath ($Row.id + '.' + $Extension)))
        try {
            $Decoder = [Windows.Media.Imaging.BitmapDecoder]::Create($Stream, [Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat, [Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
            $Frame = $Decoder.Frames[0]
            if ($Decoder.Frames.Count -ne 1 -or $Frame.PixelWidth -ne $Row.width -or $Frame.PixelHeight -ne $Row.height) { throw 'Decoded dimensions/page count differ' }
            if ($Extension -eq 'tif' -and $Frame.Format -ne [Windows.Media.PixelFormats]::Rgb48) { throw 'TIFF is not RGB48' }
            $Stride = [int][Math]::Ceiling($Frame.PixelWidth * $Frame.Format.BitsPerPixel / 8)
            $Pixels = [byte[]]::new($Stride * $Frame.PixelHeight)
            $Frame.CopyPixels($Pixels,$Stride,0)
            $Digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Pixels)).ToLowerInvariant()
            if ($Extension -eq 'tif' -and $Digest -ne $Row.samplesSha256) { throw 'WIC TIFF U16 samples differ from PNG U16' }
            @{id=$Row.id;extension=$Extension;width=$Frame.PixelWidth;height=$Frame.PixelHeight;format=$Frame.Format.ToString();sampleSha256=$Digest;tiffSamplesMatchPng=($Extension -eq 'tif')}
        } finally { $Stream.Dispose() }
    }
}
$Report = Join-Path $ProofPath 'wic.json'
if (Test-Path -LiteralPath $Report) { throw 'Preserve previous WIC report; use a new proof directory.' }
$Rows | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Report
Write-Output "WIC decoded $($Rows.Count) outputs; all TIFF U16 samples match PNG"
