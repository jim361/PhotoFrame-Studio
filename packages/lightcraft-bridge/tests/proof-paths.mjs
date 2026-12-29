import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve, dirname, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

function absolute(value, name) {
  if (!value || !isAbsolute(value)) throw new Error(`${name} must be an absolute path; run scripts/Build.ps1 or set the proof paths explicitly`);
  return resolve(value);
}

// Never silently read historical engine-research fixtures when a run is missing.
export function proofDirectory(name) {
  return pathToFileURL(absolute(process.env[name], name) + sep);
}

export function proofReport(name, override) {
  return override && process.env[override] !== undefined
    ? pathToFileURL(absolute(process.env[override], override))
    : new URL(name, proofDirectory('BRIDGE_PROOF_REPORT_DIR'));
}

export async function writeProofFile(path, bytes) {
  await mkdir(dirname(fileURLToPath(path)), { recursive: true });
  await writeFile(path, bytes, { flag: 'wx' });
}

export async function proofOutputDirectory(name) {
  const out = new URL(`${name}/`, proofDirectory('BRIDGE_PROOF_REPORT_DIR'));
  await mkdir(out); // A second invocation must use a new run, even if the old run failed.
  return fileURLToPath(out);
}
