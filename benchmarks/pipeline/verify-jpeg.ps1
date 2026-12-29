param([Parameter(Mandatory)][string]$ResultPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$run = Get-Content -LiteralPath $ResultPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($run.settings.format -ne 'frame-jpeg') { throw 'Expected a frame-jpeg result' }
$rows = @($run.iterations | Where-Object { !$_.warmup -and $_.export.output })
if (!$rows.Count) { throw 'No measured JPEG files to decode' }
$verified = foreach ($iteration in $rows) {
    $output = $iteration.export.output
    $hash = (Get-FileHash -LiteralPath $output.file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne $output.sha256) { throw 'JPEG SHA-256 differs from the runner result' }
    $stream = [IO.File]::OpenRead($output.file)
    try {
        $image = [Drawing.Image]::FromStream($stream, $false, $true)
        try {
            if ($image.RawFormat.Guid -ne [Drawing.Imaging.ImageFormat]::Jpeg.Guid) { throw 'Encoded file is not JPEG' }
            if ($image.Width -ne $output.width -or $image.Height -ne $output.height) { throw 'Decoded JPEG size differs' }
            $decoded = [Drawing.Bitmap]::new($image)
            try {
                [ordered]@{
                    iteration = $iteration.i
                    file = $output.file
                    width = $decoded.Width
                    height = $decoded.Height
                    sha256 = $hash
                    centerArgb = '{0:X8}' -f $decoded.GetPixel([int]($decoded.Width / 2), [int]($decoded.Height / 2)).ToArgb()
                    propertyIds = @($image.PropertyIdList | Sort-Object)
                }
            } finally { $decoded.Dispose() }
        } finally { $image.Dispose() }
    } finally { $stream.Dispose() }
}
ConvertTo-Json -Depth 5 -InputObject @{ scope = 'system-drawing-independent-jpeg-decode'; verified = @($verified) }
