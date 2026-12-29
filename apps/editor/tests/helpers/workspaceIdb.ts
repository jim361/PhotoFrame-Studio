import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

/** Serialized, staged request fixture for the two v1 stores; it models commit and abort in memory. */
export function workspaceIdb(t: TestContext) {
  const range = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');
  t.after(() => range ? Object.defineProperty(globalThis, 'IDBKeyRange', range) : Reflect.deleteProperty(globalThis, 'IDBKeyRange'));
  Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: {
    bound(lower: [string], upper: [string, []]) { assert.deepEqual(upper, [lower[0], []]); return lower[0]; },
  } });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  t.after(() => previous ? Object.defineProperty(globalThis, 'indexedDB', previous) : Reflect.deleteProperty(globalThis, 'indexedDB'));
  const projects = new Map<string, any>(), assets = new Map<string, any>();
  const assetKey = (id: string, key: string) => JSON.stringify([id, key]);
  let tail = Promise.resolve(), failNextWrite: Error | undefined;
  const db = {
    close() {},
    transaction(names: string[], mode: IDBTransactionMode) {
      assert.deepEqual(names, ['projects', 'assets']);
      const start = tail;
      let release!: () => void;
      tail = new Promise<void>(resolve => { release = resolve; });
      const writes: (() => void)[] = [];
      let aborted = false;
      const tx = {
        error: null as Error | null,
        onabort: () => {},
        oncomplete: () => {},
        abort() { aborted = true; },
        objectStore(name: 'projects' | 'assets') {
          const store = name === 'projects' ? projects : assets;
          const request = (read: () => unknown) => {
            const result = { result: undefined as unknown, onsuccess: () => {} };
            void start.then(() => {
              if (aborted) return;
              result.result = structuredClone(read());
              result.onsuccess();
            });
            return result;
          };
          const write = (value: any) => {
            assert.equal(mode, 'readwrite');
            const key = name === 'projects' ? value.id : assetKey(value.projectId, value.key);
            writes.push(() => store.set(key, structuredClone(value)));
          };
          return {
            get(key: string | [string, string]) { return request(() => store.get(typeof key === 'string' ? key : assetKey(...key))); },
            openCursor(id: string) {
              const result = { result: null as unknown, onsuccess: () => {} };
              void start.then(() => {
                const rows = [...store.keys()].filter(key => JSON.parse(key)[0] === id).sort();
                const next = () => queueMicrotask(() => {
                  if (aborted) return;
                  const key = rows.shift();
                  result.result = key ? { primaryKey: JSON.parse(key), value: structuredClone(store.get(key)), continue: next } : null;
                  result.onsuccess();
                });
                next();
              });
              return result;
            },
            getAll() { return request(() => [...store.values()]); },
            delete(key: [string, string]) {
              assert.equal(mode, 'readwrite');
              writes.push(() => store.delete(assetKey(...key)));
            },
            add: write,
            put: write,
          };
        },
      };
      void start.then(() => setImmediate(() => {
        if (!aborted && writes.length && failNextWrite) {
          tx.error = failNextWrite;
          failNextWrite = undefined;
          aborted = true;
        }
        if (aborted) tx.onabort();
        else { writes.forEach(write => write()); tx.oncomplete(); }
        release();
      }));
      return tx;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open(name: string, version: number) {
      assert.equal(name, 'photoframe-workspaces');
      assert.equal(version, 1);
      const request = { result: db, onsuccess: () => {} };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  } });
  return { projects, assets, assetKey, failWrite(error: Error) { failNextWrite = error; } };
}
