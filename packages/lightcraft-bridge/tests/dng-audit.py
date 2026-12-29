"""Experiment-only provenance and dependency audit. Never refresh product provenance."""
from pathlib import Path
import hashlib,json,os,re,subprocess,sys,tomllib
root=Path(sys.argv[1]);bridge=root/'packages/lightcraft-bridge';research=root/'work/engine-research';out=research/'dng-audit'
out.mkdir(exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def command(args):return subprocess.check_output(args,text=True,encoding='utf-8').strip()
def metadata(experimental):
    args=['cargo','metadata','--manifest-path',str(bridge/'Cargo.toml'),'--locked','--offline','--format-version','1','--filter-platform','wasm32-unknown-unknown']
    if experimental:args+=['--features','experimental-dng']
    value=json.loads(command(args));(out/('experimental-metadata.json' if experimental else 'default-metadata.json')).write_text(json.dumps(value,indent=2)+'\n',encoding='utf-8');return value
default,experimental=metadata(False),metadata(True)
def packages(g):return {(p['name'],p['version'],p['source']):p for p in g['packages'] if p['source']}
dp,ep=packages(default),packages(experimental)
added=sorted(set(ep)-set(dp));assert not added,added
assert not [p for p in ep.values() if re.match(r'^(egui|eframe|wgpu|candle|lightcraft-(engine|ui-egui|gpu|denoise|faces|segment))($|[-_])',p['name'])]
def nodes(g):return {n['id']:n for n in g['resolve']['nodes']}
dn,en=nodes(default),nodes(experimental)
feature_diffs=[{'id':k,'default':dn[k]['features'],'experimental':en[k]['features']} for k in dn if k!=default['resolve']['root'] and dn[k]['features']!=en[k]['features']]
assert not feature_diffs,feature_diffs
old=json.loads((bridge/'dependency-sources.json').read_text(encoding='utf-8-sig'))
oldmap={(p['name'],p['version'],p['source']):p for p in old}
missing=[];verified_archives=0;license_files=0;records=[]
lock=tomllib.loads((bridge/'Cargo.lock').read_text(encoding='utf-8'))
checksums={(p['name'],p['version']):p.get('checksum') for p in lock['package']}
for key,p in sorted(ep.items()):
    old_record=oldmap.get(key)
    if old_record is None:missing.append(key);continue
    assert old_record['spdx']==p['license'],key
    for f in old_record['license_files']:
        assert sha(bridge/f['path'])==f['sha256'],f
        license_files+=1
    checksum=checksums.get((p['name'],p['version']))
    if checksum:
        archive=Path(os.environ['CARGO_HOME'])/'registry/cache/index.crates.io-1949cf8c6b5b557f'/f"{p['name']}-{p['version']}.crate"
        assert sha(archive)==checksum,key;verified_archives+=1
    records.append({'name':p['name'],'version':p['version'],'source':p['source'],'spdx':p['license'],'features':en[p['id']]['features'],
        'licenseFiles':old_record['license_files'],'registrySha256':checksum})
assert not missing,missing
(out/'dependency-sources.json').write_text(json.dumps(records,indent=2)+'\n',encoding='utf-8')
inputs=[]
for relative in ['Cargo.toml','Cargo.lock','control-schema.json','dependency-sources.json','NOTICE']:
    p=bridge/relative;inputs.append({'path':'packages/lightcraft-bridge/'+relative,'sha256':sha(p)})
for directory in ['src','tests','scripts']:
    for p in sorted((bridge/directory).rglob('*')):
        if p.is_file() and '__pycache__' not in p.parts:inputs.append({'path':str(p.relative_to(root)).replace('\\','/'),'sha256':sha(p)})
for p in sorted((root/'tools/dng-lab').glob('*')):
    if p.is_file():inputs.append({'path':str(p.relative_to(root)).replace('\\','/'),'sha256':sha(p)})
for relative in ['Cargo.toml','Cargo.lock','src/lib.rs','src/main.rs','compare.mjs','cfa-before.mjs']:
    p=research/'dng-diagnostic'/relative
    if p.exists():inputs.append({'path':str(p.relative_to(root)).replace('\\','/'),'sha256':sha(p)})
source=root/'work/rust/cargo/git/checkouts/lightcraft-4e77678353b205ec/ae7ac42'
revision=command(['git','-C',str(source),'rev-parse','HEAD']);assert revision=='ae7ac42a109e3a18481c916d55516ed60535e49f'
pinned_status=command(['git','-C',str(source),'status','--porcelain']).splitlines()
# Cargo creates this untracked completion marker in an otherwise untouched checkout.
assert not [line for line in pinned_status if line!='?? .cargo-ok'], pinned_status
for name in ['crates/raw/src/lib.rs','crates/raw/src/dng.rs','crates/raw/src/ljpeg.rs','crates/raw/src/tiffraw.rs','crates/raw/src/color.rs','crates/raw/src/normalize.rs','crates/raw/src/demosaic/ahd.rs','crates/raw/src/saturation.rs','crates/color/src/cct.rs','crates/pipeline/src/lib.rs','crates/pipeline/src/local.rs']:
    p=source/name
    if p.exists():inputs.append({'path':str(p.relative_to(root)).replace('\\','/'),'sha256':sha(p)})
artifacts=[]
for directory in [bridge/'pkg',research/'dng-pkg',research/'dng-default-pkg']:
    for p in sorted(directory.iterdir()):
        if p.is_file():artifacts.append({'path':str(p.relative_to(root)).replace('\\','/'),'bytes':p.stat().st_size,'sha256':sha(p)})
product_inputs=json.loads((bridge/'build-provenance.json').read_text(encoding='utf-8-sig'))
product_artifact_checks=[]
names=['lightcraft_bridge.js','lightcraft_bridge_bg.wasm','lightcraft_bridge.d.ts','lightcraft_bridge_bg.wasm.d.ts']
for name in names:
    p=bridge/'pkg'/name;expected=next(a for a in product_inputs['artifacts'] if a['name']==name)
    actual={'name':name,'bytes':p.stat().st_size,'sha256':sha(p)}
    assert actual['bytes']==expected['bytes'] and actual['sha256']==expected['sha256'].lower(),f'current product artifact/provenance mismatch: {name}'
    product_artifact_checks.append(actual)
old_input_differences=[{'path':x['path'],'recordedSha256':x['sha256'],'currentSha256':sha(bridge/x['path'])} for x in product_inputs['inputs'] if sha(bridge/x['path'])!=x['sha256']]
equality={name:(bridge/'pkg'/name).read_bytes()==(research/'dng-default-pkg'/name).read_bytes() for name in names}
assert all(equality[name] for name in names if not name.endswith('.wasm')), 'default JS/d.ts API changed'
# Keep the first frozen-product comparison as baseline evidence when main regenerates the product.
initial=research/'dng-default-initial-result.json'
if not initial.exists():initial.write_bytes((research/'dng-default-result.json').read_bytes())
export_check=command(['node',str(bridge/'tests/dng-default-proof.mjs')])
path_evidence={}
for label,p in [('frozen',bridge/'pkg/lightcraft_bridge_bg.wasm'),('default',research/'dng-default-pkg/lightcraft_bridge_bg.wasm')]:
    b=p.read_bytes();path_evidence[label]={'originalCargoPathReferences':b.count(b'work\\rust\\cargo'),'isolatedCargoPathReferences':b.count(b'work\\engine-research\\dng-cargo')}
evidence=[]
for p in [research/'dng-fixtures/manifest.json',research/'dng-fixtures/native-result.json',research/'dng-wasm-result.json',research/'dng-default-result.json',research/'dng-memory-result.json',research/'dng-diagnostic/result.json',
    research/'dng-fixtures/wb-coordinate-diagnostic.json',research/'dng-fixtures/wb-boundary-manifest.json',research/'dng-diagnostic/cfa-before.json',research/'dng-diagnostic/wb-coordinate-before-range.json']:
    if p.exists():evidence.append({'path':str(p.relative_to(root)).replace('\\','/'),'sha256':sha(p)})
for pattern in ['camera-dng/reference-*/facts.json','camera-dng/wasm-*/result.json','camera-dng/quality/comparison.json',
    'dng-camera-probe/output-*/facts.json','camera-dng/*result.json']:
    for p in sorted(research.glob(pattern)):
        evidence.append({'path':str(p.relative_to(root)).replace('\\','/'),'sha256':sha(p)})
result={'status':'PASS','scope':'experimental-dng; no product provenance was changed','lightcraftRevision':revision,'pinnedCheckoutStatus':pinned_status,
    'rustc':command(['rustc','--version']),'cargo':command(['cargo','--version']),'wasmBindgen':command(['wasm-bindgen','--version']),
    'encodedRustflags':os.environ.get('CARGO_ENCODED_RUSTFLAGS'),'features':{'default':dn[default['resolve']['root']]['features'],'experimental':en[experimental['resolve']['root']]['features']},
    'addedResolvedPackagesVsDefault':added,'transitiveFeatureDifferences':feature_diffs,'dependencyRecords':len(records),'verifiedRegistryArchives':verified_archives,
    'verifiedExistingLicenseFiles':license_files,'inputs':inputs,'artifacts':artifacts,'evidence':evidence,'defaultVsFrozenProduct':equality,'embeddedCargoPathEvidence':path_evidence,
    'memoryMeasurement':{'measuredWasmSha256':'35150105e5738f81a5d9d122937ad4689304b7f7655b0fb50dde02d9e1aca3b5','runCount':1,
        'scope':'earlier experimental artifact before CFA/source-WB metadata guards and facts; processing path for this even-active in-range 4MP source is unchanged; final artifact was not remeasured'},
    'frozenBaseline':{'wasmSha256':'9e9818b1672a1195192458e3d449b02035529cb9149faf17f7e6209b6dbfd49c','wasmBytes':2785254,
        'provenanceSha256':'f5030c39c95af7ac3272fb32b4501c9ad18838d73fb07609e754db5ce7f3ff54',
        'meaning':'informational baseline before this experiment; current product is verified against its own current provenance, not this hash'},
    'currentProductProvenance':{'path':'packages/lightcraft-bridge/build-provenance.json','sha256':sha(bridge/'build-provenance.json'),
        'verifiedArtifacts':product_artifact_checks,'changedInputsInCurrentCheckout':old_input_differences,'exportCheck':export_check,
        'meaning':'main owns product regeneration and provenance; input differences are reported without falsely rewriting the product record'}}
(research/'dng-provenance.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
print(json.dumps({k:v for k,v in result.items() if k not in ['inputs','artifacts','evidence']},ensure_ascii=False))
