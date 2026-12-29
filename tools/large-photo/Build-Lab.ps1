param([switch]$ReleaseBeforeEncode)
# Isolated measurement build; product pkg and input limits are untouched.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../packages/lightcraft-bridge/scripts/Environment.ps1')
$LabRoot = Join-Path $WorkspaceRoot 'work/large-photo'
$LabBridge = Join-Path $LabRoot 'bridge'
New-Item -ItemType Directory -Force -Path $LabBridge,(Join-Path $LabRoot 'baseline') | Out-Null
foreach ($Name in @('Cargo.toml','Cargo.lock','control-schema.json')) { Copy-Item -LiteralPath (Join-Path $BridgeRoot $Name) -Destination (Join-Path $LabBridge $Name) -Force }
Copy-Item -LiteralPath (Join-Path $BridgeRoot 'src') -Destination $LabBridge -Recurse -Force
$LabSource = Join-Path $LabBridge 'src/lib.rs'
$LabText = (& git -C $WorkspaceRoot show '1c28aba:packages/lightcraft-bridge/src/lib.rs') -join "`n"
if ($LASTEXITCODE -ne 0) { throw 'The 0.1.1 measurement baseline commit is required.' }
if (!(Test-Path -LiteralPath (Join-Path $LabRoot 'baseline/lightcraft_bridge_bg.wasm'))) {
    [IO.File]::WriteAllText($LabSource,$LabText)
    Invoke-Checked 'cargo' @('build','--manifest-path',(Join-Path $LabBridge 'Cargo.toml'),'--locked','--offline','--target','wasm32-unknown-unknown','--release','--lib')
    Invoke-Checked 'wasm-bindgen' @((Join-Path $env:CARGO_TARGET_DIR 'wasm32-unknown-unknown/release/photoframe_lightcraft_bridge.wasm'),'--target','web','--out-dir',(Join-Path $LabRoot 'baseline'),'--out-name','lightcraft_bridge')
}
$LabText = $LabText.Replace('pub const MAX_PIXELS: u64 = 12_000_000;', 'pub const MAX_PIXELS: u64 = 48_000_000;')
$LabText = $LabText.Replace('pub const MAX_OUTPUT_SIDE: u32 = 4096;', 'pub const MAX_OUTPUT_SIDE: u32 = 16384;')
$LabText = $LabText.Replace('pub const MAX_EXPORT_SIDE: u32 = 2048;', 'pub const MAX_EXPORT_SIDE: u32 = 16384;')
$LabText = $LabText.Replace('pub const MAX_EXPORT_PIXELS: u64 = 4_000_000;', 'pub const MAX_EXPORT_PIXELS: u64 = 48_000_000;')
$LabExtra = @'
    pub fn render_uncached_settings(&self, json: &str, max_width: u32, max_height: u32) -> Result<RenderedFrame, String> {
        self.cache.clear();
        let settings = settings::parse(json,self.width(),self.height())?;
        let request = self.request(max_width,max_height,false,&settings)?;
        let result = lightcraft_pipeline::render(&self.working,&self.info,&settings,&request);
        Ok(RenderedFrame { width: result.image.width as u32, height: result.image.height as u32, rgba: result.image.data.into_flattened() })
    }

'@
if (!$LabText.Contains('    pub fn cache_bytes(&self)')) { throw 'Missing insertion point' }
$LabText = $LabText.Replace('    pub fn cache_bytes(&self)', $LabExtra + '    pub fn cache_bytes(&self)')
if ($ReleaseBeforeEncode) {
    $LabText = $LabText.Replace('            let deep = result.deep.ok_or', "            self.cache.clear();`n            drop(result.image);`n            let deep = result.deep.ok_or")
}
[IO.File]::WriteAllText($LabSource,$LabText)
Invoke-Checked 'cargo' @('build','--manifest-path',(Join-Path $LabBridge 'Cargo.toml'),'--locked','--offline','--target','wasm32-unknown-unknown','--release','--lib')
Invoke-Checked 'wasm-bindgen' @((Join-Path $env:CARGO_TARGET_DIR 'wasm32-unknown-unknown/release/photoframe_lightcraft_bridge.wasm'),'--target','web','--out-dir',(Join-Path $LabRoot $(if ($ReleaseBeforeEncode) {'released'} else {'pkg'})),'--out-name','lightcraft_bridge')
