import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect, saveJson } from './platform.mjs';

export async function startRendererTrace(debugUrl, page, directory) {
  const debug = new URL(debugUrl);
  const version = await fetch(`http://${debug.host}/json/version`, { signal: AbortSignal.timeout(2000) }).then(response => response.json());
  const endpoint = new URL(version.webSocketDebuggerUrl);
  assert.equal(endpoint.protocol, 'ws:');
  assert.equal(endpoint.host, debug.host);
  const marks = [], events = [];
  const { promise: completed, resolve } = Promise.withResolvers();
  const browser = await connect(endpoint.href, ({ method, params }) => {
    if (method === 'Tracing.dataCollected') for (const event of params.value) events.push(event);
    if (method === 'Tracing.tracingComplete') resolve();
  });
  const category = 'disabled-by-default-memory-infra';
  try {
    await browser.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: {
      includedCategories: [category], excludedCategories: ['*'],
      memoryDumpConfig: { allowedDumpModes: ['detailed'], triggers: [] },
    } });
  } catch (error) { browser.close(); throw error; }

  const read = (client, method, args) => client.send(method, args).catch(error => ({ error: error.message }));
  return {
    async mark(run) {
      const at = Date.now();
      const [heap, dom, targets] = await Promise.all([
        read(page, 'Runtime.getHeapUsage'), read(page, 'Memory.getDOMCounters'), read(browser, 'Target.getTargets'),
      ]);
      const dump = await read(browser, 'Tracing.requestMemoryDump', { deterministic: false, levelOfDetail: 'detailed' });
      marks.push({ run, at, heap, dom, workers: targets.targetInfos?.filter(target => target.type === 'worker').map(({ url }) => url), dump });
    },
    async finish() {
      try {
        const processes = await read(browser, 'SystemInfo.getProcessInfo');
        await browser.send('Tracing.end');
        const ended = await Promise.race([completed.then(() => true), sleep(7000, false, { ref: false })]);
        const file = 'renderer-trace.json';
        await saveJson(path.join(directory, file), { marks, processes, ended, events });
        return file;
      } finally { browser.close(); }
    },
  };
}
