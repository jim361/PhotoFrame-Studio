import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

export const root = path.resolve(import.meta.dirname, '../..');
export const work = path.join(root, 'work', 'spec3-pipeline');
export const runPowerShell = (script, args, options = {}) => promisify(execFile)(
  'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, script), ...args],
  { windowsHide: true, timeout: 30000, ...options });

export async function safeWork() {
  const parent = path.join(root, 'work');
  await mkdir(parent, { recursive: true });
  assert.equal(await realpath(parent), path.join(await realpath(root), 'work'), 'work must resolve inside this checkout');
  await mkdir(work, { recursive: true });
  assert.equal(await realpath(work), path.join(await realpath(parent), 'spec3-pipeline'), 'Benchmark work must resolve inside work/');
}

export async function identity(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { bytes: (await stat(file)).size, sha256: hash.digest('hex') };
}

export async function until(read, timeout, reason) {
  const end = performance.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await sleep(30);
  } while (performance.now() < end);
  throw new Error(reason);
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

const types = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'],
  ['.wasm', 'application/wasm'], ['.svg', 'image/svg+xml'], ['.png', 'image/png'],
]);
export async function serveDist(dist) {
  const base = await realpath(dist);
  const server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
      const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
      const file = await realpath(path.resolve(base, relative));
      const type = types.get(path.extname(file));
      if (request.method !== 'GET' || !type || !file.startsWith(base + path.sep)) throw new Error('Not found');
      response.writeHead(200, { 'Content-Type': type });
      response.end(await readFile(file));
    } catch {
      if (!response.headersSent) response.writeHead(404);
      response.end();
    }
  });
  return { url: `http://127.0.0.1:${await listen(server)}/`, close: () => server.close() };
}

export async function startProduct({ exe, url, directory, benchmarkFolder }) {
  const profile = path.join(directory, 'profile');
  await mkdir(profile);
  const temp = path.join(directory, 'temp');
  await mkdir(temp);
  const reservation = createTcpServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const address = ['--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${port}`];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^WEBVIEW2_|^PHOTOFRAME_BENCHMARK_ROOT$/i.test(key)));
  env.TEMP = env.TMP = temp;
  const args = url ? [
    '--headless', '--enable-logging=stderr', `--user-data-dir=${profile}`, ...address, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-sync', '--disable-extensions', '--window-size=1440,960', url,
  ] : [];
  if (!url) {
    env.WEBVIEW2_USER_DATA_FOLDER = profile;
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = address.join(' ');
    if (benchmarkFolder) env.PHOTOFRAME_BENCHMARK_ROOT = directory;
  }
  const child = spawn(exe, args, { cwd: path.dirname(exe), env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: !!url });
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-3000); });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        await promisify(execFile)('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
      } catch (error) {
        if (child.exitCode === null && child.signalCode === null && !child.kill()) throw error;
      }
    }
  };
  try {
    const endpoint = `http://127.0.0.1:${port}`;
    let lastTargets, lastConnection;
    let page;
    try {
      page = await until(async () => {
        if (child.exitCode !== null && !(url && child.exitCode === 0)) throw new Error('Isolated app exited during startup: ' + child.exitCode);
        const list = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(1000) })
          .then(response => response.json()).catch(error => {
            lastConnection = error.cause?.code ?? error.message;
            if (lastConnection === 'EACCES') throw new Error('Loopback connection denied for isolated product CDP (EACCES)');
            return null;
          });
        if (!list) return;
        lastTargets = list.map(({ type, url }) => ({ type, url }));
        return list.find(entry => entry.type === 'page' && (url ? entry.url === url :
          /^(https?:\/\/tauri\.localhost|tauri:\/\/localhost)(\/|$)/.test(entry.url)));
      }, 30000, 'Isolated product CDP page unavailable');
    } catch (error) {
      const detail = lastTargets ? 'targets=' + JSON.stringify(lastTargets) : 'connection=' + (lastConnection ?? 'unobserved');
      throw new Error(error.message + ' | ' + detail);
    }
    const { stdout } = await promisify(execFile)('netstat.exe', ['-ano', '-p', 'TCP'], { windowsHide: true, timeout: 5000 });
    const listeners = stdout.split(/\r?\n/).map(row => row.trim().split(/\s+/))
      .filter(row => row[1]?.endsWith(':' + port) && row[2]?.endsWith(':0'));
    assert.ok(listeners.length && listeners.every(row => row[1] === '127.0.0.1:' + port || row[1] === '[::1]:' + port),
      'CDP must listen only on loopback');
    const debug = new URL(page.webSocketDebuggerUrl);
    assert.equal(debug.host, '127.0.0.1:' + port);
    await until(async () => (await lstat(path.join(profile, url ? 'Default' : 'EBWebView')).catch(() => null))?.isDirectory(),
      5000, 'Isolated profile was not created');
    const listenerPid = Number(listeners.find(row => row[1] === '127.0.0.1:' + port)?.at(-1));
    assert.ok(Number.isInteger(listenerPid) && listenerPid > 0, 'CDP IPv4 listener PID');
    if (url) assert.equal(listenerPid, child.pid, 'Browser must keep its isolated root PID');
    return { pid: child.pid, profile, debug: debug.href, stop };
  } catch (error) {
    let cleanup;
    try { await stop(); } catch (reason) { cleanup = reason.message; }
    throw new Error([error.message, diagnostics.trim(), cleanup].filter(Boolean).join('\n'));
  }
}

export async function connect(endpoint, onEvent) {
  const socket = new WebSocket(endpoint);
  const pending = new Map();
  const events = [];
  let id = 0;
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (!message.id) {
      if (message.method.startsWith('Browser.download')) events.push(message);
      onEvent?.(message);
      return;
    }
    const callback = pending.get(message.id);
    if (callback) callback(message);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('CDP WebSocket connection failed')), { once: true });
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const requestId = ++id;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('CDP timeout: ' + method));
      }, 180000);
      pending.set(requestId, message => {
        clearTimeout(timer);
        pending.delete(requestId);
        if (message.error) reject(new Error(method + ': ' + JSON.stringify(message.error)));
        else resolve(message.result);
      });
      try { socket.send(JSON.stringify({ id: requestId, method, params })); }
      catch (error) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(error);
      }
    });
  }
  socket.addEventListener('close', () => {
    for (const callback of pending.values()) callback({ error: 'CDP connection closed' });
  });
  return {
    send, events, close: () => socket.close(),
    async evaluate(fn, ...args) {
      const result = await send('Runtime.evaluate', {
        expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
  };
}

export const saveJson = (file, record) => writeFile(file, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
