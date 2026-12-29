import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const [resultFile] = process.argv.slice(2);
assert.ok(resultFile, 'node benchmarks/pipeline/memory-stages.mjs <diagnostic result.json>');
const result = JSON.parse(await readFile(resultFile, 'utf8'));
assert.equal(result.status, 'completed');
const activity = result.diagnostics?.workerActivity;
assert.ok(activity?.some(event => event.event === 'memory-stage'), 'Run with --diagnostics to capture stage markers.');
const duration = result.times;
const roles = new Map(result.diagnostics.browserProcesses?.map(process => [process.id, process.type]));
const ndjson = await readFile(path.join(path.dirname(resultFile), result.memoryFile), 'utf8');
const samples = ndjson.slice(0, ndjson.lastIndexOf('\n') + 1).trim().split(/\r?\n/).map(line => JSON.parse(line))
  .filter(row => row.processes.some(process => process.pid === result.rootProcessId))
  .map(row => ({
    ...row,
    privateBytes: row.processes.reduce((sum, process) => sum + process.privateBytes, 0),
  }));
assert.ok(samples.length);
const baseline = result.summary.baseline.privateBytes;
const peak = samples.filter(row => row.at >= duration.pipelineStart && row.at <= duration.pipelineEnd)
  .reduce((highest, row) => row.privateBytes > highest.privateBytes ? row : highest);

const withSample = marker => {
  const at = marker.epochMs ?? (result.page.timeOrigin + marker.at);
  const previous = samples.findLast(row => row.at <= at);
  const following = samples.find(row => row.at >= at);
  const closest = !following || (previous && at - previous.at <= following.at - at) ? previous : following;
  return {
    ...marker, epochMs: at, sampleOffsetMs: closest.at - at,
    sampledPrivateBytes: closest.privateBytes, sampledAddedPrivateBytes: closest.privateBytes - baseline,
  };
};
const stages = activity.filter(event => event.event === 'memory-stage' || event.event === 'terminated').map(withSample);
const exports = result.iterations.map(iteration => {
  const start = result.page.timeOrigin + iteration.export.clickAt, end = result.page.timeOrigin + iteration.export.at;
  return {
    iteration: iteration.i, warmup: iteration.warmup,
    observedDecode: iteration.export.workerTransfers[0]?.decoded,
    stages: stages.filter(stage => stage.epochMs >= start && stage.epochMs <= end),
  };
});
const peakPrevious = samples[samples.indexOf(peak) - 1];
console.log(JSON.stringify({
  resultFile, baselinePrivateBytes: baseline, peakAddedPrivateBytes: peak.privateBytes - baseline,
  peak: {
    epochMs: peak.at,
    processes: peak.processes.map(process => ({
      ...process, role: roles.get(process.pid),
      previousPrivateBytes: peakPrevious?.processes.find(previous => previous.pid === process.pid)?.privateBytes,
    })),
    nearestStages: [...stages].sort((a, b) => Math.abs(a.epochMs - peak.at) - Math.abs(b.epochMs - peak.at)).slice(0, 6),
  },
  exports,
}, null, 2));
