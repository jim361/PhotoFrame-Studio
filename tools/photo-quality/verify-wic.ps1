param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
$qualityRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../work/photo-quality'))
$outputPath = [IO.Path]::GetFullPath($OutputDirectory)
if (-not $outputPath.StartsWith($qualityRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Output directory must be inside work/photo-quality'
}
$files = @(Get-ChildItem -LiteralPath $outputPath -Filter '*-u16.png' -File)
if ($files.Count -eq 0) { throw 'No U16 PNG outputs' }
foreach ($file in $files) {
    $stream = [IO.File]::OpenRead($file.FullName)
    try {
        $decoder = [Windows.Media.Imaging.PngBitmapDecoder]::new($stream,
            [Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat,
            [Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
        $frame = $decoder.Frames[0]
        if ($frame.Format -ne [Windows.Media.PixelFormats]::Rgb48) {
            throw "Expected original RGB48 samples, got $($frame.Format): $($file.Name)"
        }
        $stride = $frame.PixelWidth * 6
        $pixels = [byte[]]::new($stride * $frame.PixelHeight)
        $frame.CopyPixels($pixels, $stride, 0)
        $target = Join-Path $outputPath ($file.BaseName + '.wic-rgb16le')
        $saved = [IO.File]::Open($target, [IO.FileMode]::CreateNew)
        try { $saved.Write($pixels, 0, $pixels.Length) } finally { $saved.Dispose() }
    } finally { $stream.Dispose() }
}
Write-Output "WIC decoded $($files.Count) PNGs as original RGB48; no color conversion"
