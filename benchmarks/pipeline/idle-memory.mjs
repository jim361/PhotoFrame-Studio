import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const [resultFile, rolesFile] = process.argv.slice(2);
assert.ok(resultFile, 'node benchmarks/pipeline/idle-memory.mjs result.json [windows-process-roles.json]');
const readJson = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const result = await readJson(resultFile);
assert.equal(result.status, 'completed');
const roles = rolesFile ? await readJson(rolesFile) : result.diagnostics?.browserProcesses ?? result.browserProcesses ?? [];
const rolesByPid = new Map(roles.map(process => [process.id, process.subtype || process.type]));
const sampleLog = await readFile(path.join(path.dirname(resultFile), result.memoryFile), 'utf8');
const samples = new Map(sampleLog.slice(0, sampleLog.lastIndexOf('\n') + 1).trim().split(/\r?\n/)
  .map(line => JSON.parse(line))
  .filter(sample => sample.processes.some(process => process.pid === result.rootProcessId))
  .map(sample => [sample.at, sample.processes]));
const rows = result.iterations.filter(iteration => !iteration.warmup).map(({ idle }) => {
  const processes = samples.get(idle?.at);
  assert.ok(processes, 'Each measured idle sample must have a process breakdown');
  assert.equal(processes.reduce((total, process) => total + process.privateBytes, 0), idle.privateBytes);
  return { bytes: idle.privateBytes, processes };
});
assert.equal(rows.length, result.settings.runs);
assert.ok(rows.length >= 10, 'At least ten measured runs are required');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarizeWindows(values) {
  const windows = [];
  for (let start = 0; start < values.length; start += 10) {
    const bytes = values.slice(start, start + 10);
    windows.push({ firstRun: start + 1, runs: bytes.length, median: median(bytes), min: Math.min(...bytes), max: Math.max(...bytes) });
  }
  return windows;
}
function summarizeTail(values) {
  const sorted = values.slice(-40).sort((a, b) => a - b);
  return { runs: sorted.length, median: median(sorted), p95: sorted[Math.ceil(sorted.length * .95) - 1] };
}
const windows = summarizeWindows(rows.map(row => row.bytes));
const first = rows.slice(0, 5), last = rows.slice(-5);
const change = median(last.map(row => row.bytes)) - median(first.map(row => row.bytes));
assert.equal(change, result.summary.idlePrivateBytesMedianChange);

const processes = new Map(rows.flatMap(row => row.processes.map(process => [process.pid, process.name])));
const byPid = [...processes].map(([pid, name]) => {
  const bytes = row => row.processes.find(process => process.pid === pid)?.privateBytes ?? 0;
  const start = median(first.map(bytes)), end = median(last.map(bytes));
  const role = pid === result.rootProcessId ? 'host' : rolesByPid.get(pid) || name;
  const values = rows.map(bytes);
  return { pid, role, firstFiveMedian: start, lastFiveMedian: end, change: end - start, windows: summarizeWindows(values), tail: summarizeTail(values) };
}).sort((a, b) => b.change - a.change);

console.log(JSON.stringify({ resultFile, runs: rows.length, change, windows, byPid }, null, 2));
