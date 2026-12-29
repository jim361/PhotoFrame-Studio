param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
foreach ($Runtime in @('native', 'wasm')) {
    foreach ($Ext in @('png', 'tif')) {
        $Path = Join-Path $Directory "$Runtime.$Ext"
        $Stream = [IO.File]::OpenRead($Path)
        try {
            $Decoder = [Windows.Media.Imaging.BitmapDecoder]::Create(
                $Stream, [Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat,
                [Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
            $Frame = $Decoder.Frames[0]
            if ($Decoder.Frames.Count -ne 1 -or $Frame.Format -ne [Windows.Media.PixelFormats]::Rgb48) {
                throw "Expected one RGB48 image: $Path"
            }
            $Stride = $Frame.PixelWidth * 6
            $Pixels = [byte[]]::new($Stride * $Frame.PixelHeight)
            $Frame.CopyPixels($Pixels, $Stride, 0)
            $Out = [IO.File]::Open("$Path.rgb16le", [IO.FileMode]::CreateNew)
            try { $Out.Write($Pixels, 0, $Pixels.Length) } finally { $Out.Dispose() }
        } finally { $Stream.Dispose() }
    }
}
