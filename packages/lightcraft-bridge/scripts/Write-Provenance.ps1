. (Join-Path $PSScriptRoot 'Environment.ps1')
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'scripts/verify-vendored-pipeline.mjs'))
$Names = @('lightcraft_bridge.js', 'lightcraft_bridge_bg.wasm', 'lightcraft_bridge.d.ts', 'lightcraft_bridge_bg.wasm.d.ts')
$GoldenPath = '../../benchmarks/fixtures/golden-manifest.json'
$Golden = Get-Content -Raw -LiteralPath (Join-Path $BridgeRoot $GoldenPath) | ConvertFrom-Json -AsHashtable
$LutNames = @($Golden.files.Keys | Where-Object { $_ -like 'table-*.f32le' } | Sort-Object)
if ($LutNames.Count -ne 6) { throw '동결 룩 테이블은 6개여야 합니다.' }
foreach ($Name in $LutNames) {
    $Bundled = Get-Item -LiteralPath (Join-Path $BridgeRoot "assets/$Name")
    $Hash = (Get-FileHash -LiteralPath $Bundled.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Bundled.Length -ne $Golden.files[$Name].bytes -or $Hash -cne $Golden.files[$Name].sha256) {
        throw "동결 LUT와 브리지 asset이 다릅니다: $Name"
    }
}
$Artifacts = foreach ($Name in $Names) {
    $File = Get-Item -LiteralPath (Join-Path $BridgeRoot "pkg/$Name")
    [ordered]@{ bytes = $File.Length; name = $Name; sha256 = (Get-FileHash -LiteralPath $File.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
}
$Sums = ($Artifacts | ForEach-Object { "$($_.sha256)  $($_.name)" }) -join "`n"
[IO.File]::WriteAllText((Join-Path $BridgeRoot 'pkg/SHA256SUMS'), $Sums + "`n", [Text.UTF8Encoding]::new($false))
$InputNames = @('Cargo.toml', 'Cargo.lock', 'control-schema.json', 'src/lib.rs', 'src/dust.rs', 'src/look.rs', 'src/compact_jpeg.rs', 'src/settings.rs', 'src/straighten.rs',
    'src/tiff_input.rs', 'src/png_input.rs', 'src/png_output.rs', 'src/working_image.rs', 'src/orientation_tests.rs', 'src/render_memory_tests.rs', 'src/spatial_memory_tests.rs', 'src/owned_blur_memory_tests.rs', 'src/source_borrow_memory_tests.rs', 'tests/source-memory-proof.mjs', 'tests/tiff.rs', 'tests/support/tiff_fixture.rs', 'tests/tiff-proof.mjs', 'tests/tiff-memory.mjs',
    'tests/proof.rs', 'tests/stage2.rs', 'tests/stage3.rs', 'tests/settings-cases.json', 'tests/tiff_fill_order.rs', 'tests/tiff_old_deflate.rs', 'tests/input_color.rs', 'tests/brush-proof.mjs',
    'tests/support/fixture_output.rs', 'tests/fixture_output.rs', 'tests/proof-paths.mjs', 'tests/proof-paths.test.mjs',
    'tests/wasm-proof.mjs', 'tests/precision-proof.mjs', 'tests/stage2-proof.mjs', 'tests/range_memory.rs', 'tests/range_output.rs', 'tests/range-proof.mjs', 'tests/helper-wire.mjs',
    'tests/stage3-proof.mjs', 'tests/stage3-fixtures.mjs', 'tests/stage3-memory.mjs', 'tests/fullsize-proof.mjs', 'tests/export-formats-proof.mjs', 'tests/encoded-options-proof.mjs', 'tests/look-proof.mjs',
    'scripts/Environment.ps1', 'scripts/RustPaths.ps1', 'scripts/Setup-Rust.ps1', 'scripts/Build.ps1', 'scripts/Build-Dng.ps1', 'scripts/Proof-Run.ps1', 'scripts/Audit-Dependencies.ps1', 'scripts/Write-Provenance.ps1',
    'scripts/verify-vendored-pipeline.mjs', '../lut-core/Cargo.toml', '../lut-core/src/lib.rs',
    $GoldenPath, '../../benchmarks/fixtures/generate.mjs', '../../benchmarks/fixtures/film-look-source.mjs')
$InputNames += @($LutNames | ForEach-Object { "assets/$_" })
$InputNames += @(Get-ChildItem -LiteralPath (Join-Path $BridgeRoot 'vendor') -Force -File -Recurse |
    ForEach-Object { [IO.Path]::GetRelativePath($BridgeRoot, $_.FullName).Replace('\', '/') } | Sort-Object)
$Inputs = foreach ($Name in $InputNames) {
    [ordered]@{ path = $Name; sha256 = (Get-FileHash -LiteralPath (Join-Path $BridgeRoot $Name) -Algorithm SHA256).Hash.ToLowerInvariant() }
}
# The native renderer fingerprint includes the exact bytes of this file.
$Provenance = [ordered]@{
    craft_libs_commit = 'ef61dfcc77558e2c2caea9664c19b35c31a54456'
    encoded_rustflags = $BridgeRustFlags
    rustc = (& rustc --version)
    rustup = ((& rustup --version 2>$null) | Select-Object -First 1)
    profile = 'release'
    component_checksums = 'Rustup verifies Rust 1.95 components against the separately SHA256-checked official channel manifest.'
    wasm_bindgen = (& wasm-bindgen --version)
    cargo = (& cargo --version)
    host_tools = 'Existing VS Community 2022 17.5.3, MSVC 14.35.32215, Windows SDK 10.0.22000.0'
    official_download_checksums = @(Get-Content -LiteralPath (Join-Path $RustRoot 'downloads/verified-checksums.txt') | Sort-Object -Unique)
    target = 'wasm32-unknown-unknown'
    artifacts = @($Artifacts)
    lut_source = $Golden.source
    lightcraft_commit = '3fce8cc399e982319f362c7d819221fd1b379562'
    inputs = @($Inputs)
} | ConvertTo-Json -Depth 6
[IO.File]::WriteAllText((Join-Path $BridgeRoot 'build-provenance.json'), $Provenance.Replace("`r`n", "`n") + "`n", [Text.UTF8Encoding]::new($false))
$Artifacts | Format-Table -AutoSize
