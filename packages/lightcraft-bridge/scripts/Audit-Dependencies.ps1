. (Join-Path $PSScriptRoot 'Environment.ps1')
$ManifestPath = Join-Path $BridgeRoot 'Cargo.toml'
$Metadata = & cargo metadata --manifest-path $ManifestPath --locked --offline --format-version 1 --filter-platform wasm32-unknown-unknown
if ($LASTEXITCODE -ne 0) { throw 'Cargo metadata 실패' }
$Graph = ($Metadata -join "`n") | ConvertFrom-Json
$Forbidden = @($Graph.packages | Where-Object { $_.name -match '^(egui|eframe|wgpu|candle|lightcraft-(engine|ui-egui|gpu|denoise|faces|segment))($|[-_])' })
if ($Forbidden.Count) { throw ('범위 밖 의존성: ' + ($Forbidden.name -join ', ')) }

$LicenseRoot = Join-Path $BridgeRoot 'licenses'
New-Item -ItemType Directory -Path $LicenseRoot -Force | Out-Null
$LockText = Get-Content -LiteralPath (Join-Path $BridgeRoot 'Cargo.lock') -Raw
$Checksums = @{}
foreach ($Block in ($LockText -split '\[\[package\]\]')) {
    if ($Block -match '(?m)^name = "([^"]+)"') { $Name = $Matches[1] } else { continue }
    if ($Block -match '(?m)^version = "([^"]+)"') { $Version = $Matches[1] } else { continue }
    if ($Block -match '(?m)^checksum = "([^"]+)"') { $Checksums["$Name-$Version"] = $Matches[1] }
}

$VendoredRoot = Join-Path $BridgeRoot 'vendor/lightcraft-pipeline'
$VendoredManifest = Join-Path $VendoredRoot 'Cargo.toml'
$LutManifest = Join-Path $WorkspaceRoot 'packages/lut-core/Cargo.toml'
$VendoredProvenance = 'vendor/lightcraft-pipeline/provenance.json'
$Vendored = Get-Content -LiteralPath (Join-Path $BridgeRoot $VendoredProvenance) -Raw | ConvertFrom-Json
Invoke-Checked 'node' @((Join-Path $BridgeRoot 'scripts/verify-vendored-pipeline.mjs'))

$Records = foreach ($Package in ($Graph.packages | Sort-Object name, version)) {
    if ($Package.id -eq $Graph.resolve.root) { continue }
    # The product LUT crate is first-party; Write-Provenance.ps1 hashes its source.
    if (!$Package.source -and $Package.name -eq 'photoframe-lut' -and
        $Package.manifest_path.Replace('/', '\') -eq $LutManifest.Replace('/', '\')) { continue }
    $IsVendored = !$Package.source -and $Package.name -eq 'lightcraft-pipeline' -and $Package.manifest_path.Replace('/', '\') -eq $VendoredManifest.Replace('/', '\')
    if (!$Package.source -and !$IsVendored) { throw "Unexpected local dependency: $($Package.manifest_path)" }
    $Source = if ($IsVendored) { 'path+vendor/lightcraft-pipeline' } else { $Package.source }
    $Key = "$($Package.name)-$($Package.version)"
    $SourceRoot = Split-Path $Package.manifest_path -Parent
    $Roots = [System.Collections.Generic.List[string]]::new()
    $Roots.Add($SourceRoot)
    if ($Package.source -like 'git+*') {
        $CheckoutRoot = Join-Path $env:CARGO_HOME 'git/checkouts'
        $Parent = Split-Path $SourceRoot -Parent
        while ($Parent.StartsWith($CheckoutRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
            $Roots.Add($Parent)
            if (Test-Path -LiteralPath (Join-Path $Parent '.cargo-ok')) { break }
            $Parent = Split-Path $Parent -Parent
        }
    }
    $Files = foreach ($Root in $Roots) {
        Get-ChildItem -LiteralPath $Root -File | Where-Object { $_.Name -match '^(LICENSE|LICENCE|COPYING|NOTICE|UNLICENSE)([._-]|$)' }
    }
    if ($IsVendored) { $Files += Get-Item -LiteralPath (Join-Path $VendoredRoot 'assets/ATTRIBUTION.md') }
    if ($Package.license_file) {
        $Declared = Join-Path $SourceRoot $Package.license_file
        if (Test-Path -LiteralPath $Declared -PathType Leaf) { $Files += Get-Item -LiteralPath $Declared }
    }
    $Copied = foreach ($File in @($Files | Sort-Object FullName -Unique)) {
        $DestinationRoot = Join-Path $LicenseRoot $Key
        New-Item -ItemType Directory -Path $DestinationRoot -Force | Out-Null
        # Preserve same-named notices at different levels without overwriting one.
        $Prefix = if ($IsVendored) { 0 } else { $Roots.IndexOf($File.DirectoryName) }
        $Destination = Join-Path $DestinationRoot ("$Prefix-" + $File.Name)
        Copy-Item -LiteralPath $File.FullName -Destination $Destination -Force
        @{
            path = [IO.Path]::GetRelativePath($BridgeRoot, $Destination).Replace('\', '/')
            sha256 = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    }
    $SupplementalRoot = Join-Path $LicenseRoot $Key
    $SupplementalSource = Join-Path $SupplementalRoot 'UPSTREAM-SOURCE.txt'
    $SupplementalLicense = Join-Path $SupplementalRoot 'UPSTREAM-LICENSE'
    if (Test-Path -LiteralPath $SupplementalLicense) {
        $Copied = @($Copied) + @(@{
            path = [IO.Path]::GetRelativePath($BridgeRoot, $SupplementalLicense).Replace('\', '/')
            sha256 = (Get-FileHash -LiteralPath $SupplementalLicense -Algorithm SHA256).Hash.ToLowerInvariant()
        })
    }
    $Checksum = $Checksums[$Key]
    $ArchiveVerified = $false
    if ($Checksum) {
        $Archives = @(Get-ChildItem -Path (Join-Path $env:CARGO_HOME "registry/cache/*/$Key.crate") -File)
        if ($Archives.Count -ne 1) { throw "crate 압축 파일을 특정하지 못함: $Key" }
        $Actual = (Get-FileHash -LiteralPath $Archives[0].FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($Actual -ne $Checksum) { throw "Cargo.lock checksum 불일치: $Key" }
        $ArchiveVerified = $true
    }
    $Node = $Graph.resolve.nodes | Where-Object { $_.id -eq $Package.id }
    $Record = @{
        name = $Package.name; version = $Package.version; source = $Source
        repository = $Package.repository; spdx = $Package.license; license_file = $Package.license_file
        features = @($Node.features); license_files = @($Copied)
        supplemental_license_source = $(if (Test-Path -LiteralPath $SupplementalSource) { (Get-Content -LiteralPath $SupplementalSource -Raw).Trim() } else { $null })
        registry_archive_sha256 = $Checksum; registry_archive_verified = $ArchiveVerified
        source_page = $(if ($Package.source -like 'registry+*') { "https://crates.io/crates/$($Package.name)/$($Package.version)" } elseif ($IsVendored) { "$($Vendored.repository)/tree/$($Vendored.revision)/crates/pipeline" } else { $Source })
    }
    if ($IsVendored) {
        $Record.upstream_revision = $Vendored.revision
        $Record.local_modifications = $VendoredProvenance
    }
    $Record
}
$Inventory = $Records | ConvertTo-Json -Depth 8
[IO.File]::WriteAllText((Join-Path $BridgeRoot 'dependency-sources.json'), $Inventory.Replace("`r`n", "`n") + "`n", [Text.UTF8Encoding]::new($false))
$Missing = @($Records | Where-Object { $_.license_files.Count -eq 0 })
Write-Host "의존성 $(@($Records).Count)개 출처/feature/라이선스 기록. Registry checksum $(@($Records | Where-Object registry_archive_verified).Count)개 검증."
if ($Missing.Count) { Write-Host ('개별 LICENSE 파일 없는 패키지 (manifest SPDX 확인 필요): ' + ($Missing.name -join ', ')) }

# The upstream NOTICE references these attributions, including camera table data.
$UpstreamLicenseRoot = Join-Path $LicenseRoot 'lightcraft'
New-Item -ItemType Directory -Path $UpstreamLicenseRoot -Force | Out-Null
foreach ($Relative in @('LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE', 'assets/ATTRIBUTION.md')) {
    Copy-Item -LiteralPath (Join-Path $VendoredRoot $Relative) -Destination (Join-Path $UpstreamLicenseRoot ([IO.Path]::GetFileName($Relative))) -Force
}
