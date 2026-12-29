import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { parentPort, workerData } from 'node:worker_threads';

globalThis.self = { postMessage: (data, options) => parentPort.postMessage(data, options?.transfer) };
if (workerData.lightcraftCode) {
  const bridge = await import('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js');
  const protocol = await import('../src/lightcraftWorkerProtocol.ts');
  const catalog = await import('../src/filmCatalog.ts');
  const wasm = readFileSync(new URL('../../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url));
  const deps = {
    '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js': { ...bridge, default: () => bridge.default({ module_or_path: wasm }) },
    './lightcraftWorkerProtocol': protocol,
    './filmCatalog.ts': catalog,
  };
  compileFunction(workerData.lightcraftCode, ['require', 'exports'])(name => {
    assert.ok(name in deps, name);
    return deps[name];
  }, {});
} else {
  await import(workerData.url);
}
parentPort.on('message', data => globalThis.self.onmessage({ data }));
