import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { proofDirectory, proofReport, writeProofFile, proofOutputDirectory } from './proof-paths.mjs';

const exec = promisify(execFile), bridge = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(join(process.env.BRIDGE_PATH_TEST_DIR ?? tmpdir(), 'bridge-paths-'));
console.log(`Path test evidence: ${root}`);
const keys = ['BRIDGE_PROOF_RUN_DIR', 'BRIDGE_PROOF_FIXTURE_DIR', 'BRIDGE_TIFF_FIXTURE_DIR',
  'BRIDGE_PROOF_REPORT_DIR', 'BRIDGE_PROOF_RESULT_PATH', 'FILM_RAW_RESULT_DIR'];
const clean = { ...process.env }; for (const key of keys) delete clean[key];
const quote = value => `'${value.replaceAll("'", "''")}'`;
async function powershell(code, env = {}) {
  return exec('pwsh', ['-NoProfile', '-Command', `$ErrorActionPreference='Stop'; ${code}`],
    { env: { ...clean, ...env }, windowsHide: true, timeout: 20_000 });
}
async function run(env = {}) {
  const result = await powershell(`. ${quote(join(bridge, 'scripts/Proof-Run.ps1'))}; New-BridgeProofRun -WorkspaceRoot ${quote(root)} | ConvertTo-Json -Compress`, env);
  return JSON.parse(result.stdout);
}
async function environment(values, action) {
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    for (const key of keys) { if (values[key] === undefined) delete process.env[key]; else process.env[key] = values[key]; }
    return await action();
  } finally {
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
}

test('default and simultaneous runs have different new roots, with matching producer/consumer paths', async () => {
  const runs = await Promise.all([run(), run(), run()]);
  assert.equal(new Set(runs.map(r => r.BRIDGE_PROOF_RUN_DIR)).size, 3);
  for (const r of runs) await environment(r, async () => {
    const sample = new URL('producer.bin', proofDirectory('BRIDGE_PROOF_FIXTURE_DIR'));
    await writeProofFile(sample, r.BRIDGE_PROOF_RUN_DIR);
    assert.equal(await readFile(sample, 'utf8'), r.BRIDGE_PROOF_RUN_DIR);
    assert.equal(fileURLToPath(proofReport('stage2-memory.json', 'BRIDGE_PROOF_RESULT_PATH')), r.BRIDGE_PROOF_RESULT_PATH);
    assert.ok(r.BRIDGE_TIFF_FIXTURE_DIR.startsWith(r.BRIDGE_PROOF_RUN_DIR));
  });
});

test('explicit paths are respected; repeated runs and sentinel-containing paths are rejected', async () => {
  const chosen = Object.fromEntries(keys.map((key, i) => [key, join(root, `explicit-${i}`)]));
  chosen.BRIDGE_PROOF_RESULT_PATH = join(root, 'separate-report/result.json');
  const r = await run(chosen); assert.deepEqual(r, chosen);
  await environment(r, async () => {
    const path = proofReport('ignored.json', 'BRIDGE_PROOF_RESULT_PATH');
    await writeProofFile(path, 'sentinel');
    await assert.rejects(writeProofFile(path, 'replacement'), { code: 'EEXIST' });
    assert.equal(await readFile(path, 'utf8'), 'sentinel');
    await assert.rejects(run(chosen));
  });
  const occupied = join(root, 'occupied'); await mkdir(occupied); await writeFile(join(occupied, 'sentinel'), 'original');
  await assert.rejects(run({ BRIDGE_PROOF_FIXTURE_DIR: occupied }), /new or empty/);
  assert.equal(await readFile(join(occupied, 'sentinel'), 'utf8'), 'original');
  await assert.rejects(run({ BRIDGE_PROOF_FIXTURE_DIR: 'relative-fixtures' }), /absolute path/);
});

test('two simultaneous claimants cannot share an explicitly selected run', async () => {
  const outcomes = await Promise.allSettled([run({ BRIDGE_PROOF_RUN_DIR: join(root, 'race') }), run({ BRIDGE_PROOF_RUN_DIR: join(root, 'race') })]);
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(r => r.status === 'rejected').length, 1);
});

test('reports and output directories reject reuse and propagate filesystem errors', async () => {
  const r = await run();
  await environment(r, async () => {
    const out = await proofOutputDirectory('exports');
    await writeFile(join(out, 'sentinel'), 'original');
    await assert.rejects(proofOutputDirectory('exports'), { code: 'EEXIST' });
    assert.equal(await readFile(join(out, 'sentinel'), 'utf8'), 'original');
    const parent = join(root, 'not-a-directory'); await writeFile(parent, 'sentinel');
    await assert.rejects(writeProofFile(pathToFileURL(join(parent, 'report.json')), 'replacement'));
    assert.equal(await readFile(parent, 'utf8'), 'sentinel');
  });
  await environment({}, async () => {
    assert.throws(() => proofDirectory('BRIDGE_PROOF_FIXTURE_DIR'), /absolute path/);
    assert.throws(() => proofReport('result.json'), /absolute path/);
  });
});

test('actual WASM consumers reject absent/empty selected fixtures instead of reading historical files', async () => {
  const r = await run();
  for (const [script, expected] of [['wasm-proof.mjs', 'opaque.png'], ['stage2-proof.mjs', 'stage2-color.png'], ['tiff-proof.mjs', 'manifest.json']]) {
    await assert.rejects(exec(process.execPath, [join(bridge, 'tests', script)], { env: clean, windowsHide: true }), /absolute path/);
    await assert.rejects(exec(process.execPath, [join(bridge, 'tests', script)], { env: { ...clean, ...r }, windowsHide: true }), error => {
      assert.match(error.stderr, /ENOENT/); assert.ok(error.stderr.includes(expected));
      assert.ok(error.stderr.includes(r.BRIDGE_PROOF_RUN_DIR)); return true;
    });
  }
});

test('regular Build forwards one run to every command and restores caller paths on success and failure', async () => {
  const workspace = join(root, 'checkout'), scripts = join(workspace, 'packages/lightcraft-bridge/scripts');
  await mkdir(scripts, { recursive: true });
  for (const name of ['Build.ps1', 'Proof-Run.ps1']) await copyFile(join(bridge, 'scripts', name), join(scripts, name));
  const log = join(workspace, 'commands.jsonl'), after = join(workspace, 'after.json');
  // Only compiler/process launching is stubbed; the actual Build and run selection scripts execute.
  await writeFile(join(scripts, 'Environment.ps1'), `
$BridgeRoot=Split-Path $PSScriptRoot -Parent
$WorkspaceRoot=[IO.Path]::GetFullPath((Join-Path $BridgeRoot '../..'))
$env:CARGO_TARGET_DIR=Join-Path $WorkspaceRoot 'target'
function Invoke-Checked([string]$Executable,[string[]]$Arguments) {
  $row=@{executable=$Executable;arguments=$Arguments;paths=@{}}
  foreach($name in $BridgeProofVariables){$row.paths[$name]=[Environment]::GetEnvironmentVariable($name,'Process')}
  [IO.File]::AppendAllText(${quote(log)},($row | ConvertTo-Json -Compress -Depth 5)+[Environment]::NewLine)
  if($env:FAIL_PROOF -eq '1' -and $Arguments[0] -eq 'test'){throw 'planned compiler failure'}
}
`);
  const call = `& ${quote(join(scripts, 'Build.ps1'))}`;
  await powershell(`. ${quote(join(scripts, 'Proof-Run.ps1'))}; ${call}; ${call}; @($BridgeProofVariables | ForEach-Object { [Environment]::GetEnvironmentVariable($_,'Process') }) | ConvertTo-Json | Set-Content -LiteralPath ${quote(after)}`);
  assert.ok(JSON.parse(await readFile(after, 'utf8')).every(x => x === null || x === ''));
  const rows = (await readFile(log, 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
  const runs = [...new Set(rows.map(row => row.paths.BRIDGE_PROOF_RUN_DIR))]; assert.equal(runs.length, 2);
  for (const id of runs) {
    const commands = rows.filter(row => row.paths.BRIDGE_PROOF_RUN_DIR === id);
    assert.equal(commands.length, 12);
    assert.ok(commands.every(row => JSON.stringify(row.paths) === JSON.stringify(commands[0].paths)));
    const producer = commands.findIndex(row => row.executable === 'cargo' && row.arguments[0] === 'test');
    assert.ok(producer >= 0);
    assert.ok(commands.slice(producer + 1).every(row => row.executable === 'node'));
  }
  const selected = join(root, 'failed-explicit-fixtures');
  await powershell(`try { ${call}; throw 'did not fail' } catch { if($_ -notmatch 'planned compiler failure'){throw} }; if($env:BRIDGE_PROOF_FIXTURE_DIR -ne ${quote(selected)}){throw 'caller environment changed'}; exit 0`, { FAIL_PROOF: '1', BRIDGE_PROOF_FIXTURE_DIR: selected });
});

test('DNG Default keeps DNG inputs and default features while allocating fresh core fixtures on every run', async () => {
  const workspace = join(root, 'dng-checkout'), scripts = join(workspace, 'packages/lightcraft-bridge/scripts');
  const research = join(workspace, 'work/engine-research'), rust = join(workspace, 'work/rust');
  await mkdir(scripts, { recursive: true }); await mkdir(join(research, 'dng-cargo'), { recursive: true }); await mkdir(rust, { recursive: true });
  for (const name of ['Build-Dng.ps1', 'Proof-Run.ps1']) await copyFile(join(bridge, 'scripts', name), join(scripts, name));
  await writeFile(join(research, 'dng-cargo/prepared-v1'), 'test-only toolchain stub');
  await writeFile(join(rust, 'msvc-env.cmd'), '@exit /b 0\r\n');
  for (const name of ['dng-rgb-fixtures', 'dng-tiff-fixtures', 'dng-fixtures']) {
    await mkdir(join(research, name)); await writeFile(join(research, name, 'sentinel'), 'original');
  }
  const log = join(workspace, 'commands.jsonl');
  await powershell(`
. ${quote(join(scripts, 'Proof-Run.ps1'))}
function Record-DngCommand([string]$exe,[object[]]$arguments) {
  $row=@{exe=$exe;arguments=$arguments;paths=@{};dng=$env:BRIDGE_DNG_FIXTURE_DIR}
  foreach($name in $BridgeProofVariables){$row.paths[$name]=[Environment]::GetEnvironmentVariable($name,'Process')}
  [IO.File]::AppendAllText(${quote(log)},($row | ConvertTo-Json -Compress -Depth 5)+[Environment]::NewLine)
  $global:LASTEXITCODE=0
}
function cargo { Record-DngCommand 'cargo' $args }
function wasm-bindgen { Record-DngCommand 'wasm-bindgen' $args }
& ${quote(join(scripts, 'Build-Dng.ps1'))} -Mode Default
& ${quote(join(scripts, 'Build-Dng.ps1'))} -Mode Default
foreach($name in $BridgeProofVariables){if([Environment]::GetEnvironmentVariable($name,'Process')){throw 'proof environment leaked'}}
`);
  const rows = (await readFile(log, 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(rows.length, 6);
  assert.ok(rows.every(row => !row.arguments.includes('--features')));
  assert.ok(rows.every(row => row.dng === join(research, 'dng-fixtures')));
  const core = rows.filter(row => row.exe === 'cargo' && row.arguments[0] === 'test');
  assert.equal(core.length, 2); assert.notEqual(core[0].paths.BRIDGE_PROOF_RUN_DIR, core[1].paths.BRIDGE_PROOF_RUN_DIR);
  for (const row of core) {
    assert.ok(row.arguments.includes('--lib') && row.arguments.includes('--tests'));
    assert.ok(row.paths.BRIDGE_PROOF_FIXTURE_DIR.startsWith(row.paths.BRIDGE_PROOF_RUN_DIR));
    assert.ok(row.paths.BRIDGE_TIFF_FIXTURE_DIR.startsWith(row.paths.BRIDGE_PROOF_RUN_DIR));
  }
  for (const name of ['dng-rgb-fixtures', 'dng-tiff-fixtures', 'dng-fixtures']) assert.equal(await readFile(join(research, name, 'sentinel'), 'utf8'), 'original');
});
