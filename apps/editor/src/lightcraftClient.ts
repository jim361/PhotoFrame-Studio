import type { PhotoEncodingOptions } from './photoEncoding';
import { photoRequestOptions } from './lightcraftWorkerProtocol.ts';
import type { NativeSourceMetadata } from './lightcraftWorkerProtocol';
import { NativeHostClient } from './nativeHostClient.ts';
import type { ProcessingRuntime } from './nativeRuntime.ts';
import { processingRuntime } from './nativeRuntime.ts';
import type { FilmLook } from './filmLook.ts';
import { requireExternalLut } from './externalLut.ts';
import type { ExternalLutReference } from './externalLut.ts';
import { bundledFilmFor } from './filmCatalog.ts';
import { Superseded } from './latestTask.ts';

export type NativeSource = { key: string; file: Blob; hash?: string };
const sourceHashes = new WeakMap<Blob, string>();
type RequestInput = { original?: ArrayBuffer; look?: FilmLook; cubeLook?: ExternalLutReference; measureBrightness?: boolean; outputPort?: MessagePort; requireCompact?: boolean };
export type PhotoExportKind = 'png16' | 'png16-original' | 'jpeg-original' | 'tiff16-original';
export type NativeOutput = NativeSourceMetadata & {
  kind: 'preview' | 'rgb16' | PhotoExportKind | 'encoded'; width: number; height: number; buffer: ArrayBuffer; sourceHash: string;
  decoded: boolean; decodeMs: number; renderMs: number; cacheBytes: number; memoryBytes: number;
  runtime?: ProcessingRuntime; rendererFingerprint?: string; preLookRgba?: Uint8Array; compactInput?: boolean;
};

export class CompactPreviewUnavailable extends Error {}

// The caller coalesces previews and locks edits during export. The worker serialises all jobs too.
export class LightcraftClient {
  private native?: NativeHostClient;
  private nativeGeneration = 0;
  private activeRuntime: ProcessingRuntime = 'wasm';
  private readonly runtime: () => ProcessingRuntime;
  constructor(runtime: 'wasm' | 'session' = 'session') { this.runtime = runtime === 'session' ? processingRuntime : () => 'wasm'; }
  private worker: Worker | null = null;
  private readonly stoppedWorkers = new WeakMap<Worker, Error>();
  private loadedKey = '';
  private compactKey = '';
  private counter = 0;
  private pending = new Map<number, { resolve: (value: NativeOutput) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  stop(error = new Error('엔진 작업을 닫았습니다.')) {
    this.nativeGeneration++;
    this.native?.stop(error);
    if (this.worker) this.stoppedWorkers.set(this.worker, error);
    this.worker?.terminate(); this.worker = null; this.loadedKey = ''; this.compactKey = '';
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear();
  }
  hasIdleCompact(key: string) {
    return this.runtime() === 'wasm' && this.worker !== null && this.loadedKey === key && this.compactKey === key && this.pending.size === 0;
  }
  async request(source: NativeSource, settings: string, kind: NativeOutput['kind'], maxEdge?: number, encoding?: PhotoEncodingOptions, input?: RequestInput): Promise<NativeOutput> {
    if (input?.requireCompact && !this.hasIdleCompact(source.key)) throw new CompactPreviewUnavailable();
    const cubeLook = input?.cubeLook;
    const bundled = bundledFilmFor(cubeLook);
    const cubeFile = cubeLook && !bundled ? requireExternalLut(cubeLook) : undefined;
    const runtime = this.runtime();
    if (runtime !== this.activeRuntime) { this.stop(); this.activeRuntime = runtime; }
    const trustedHash = sourceHashes.get(source.file);
    const expectedHash = source.hash ?? trustedHash;
    if (runtime === 'native-helper') {
      const generation = this.nativeGeneration;
      const client = this.native ??= new NativeHostClient();
      let cubeBytes: Blob | undefined = cubeFile;
      if (bundled) {
        const response = await fetch(new URL(`/film-luts/${bundled.filename}`, location.href));
        if (!response.ok) throw new Error(`${bundled.name} 룩 파일을 불러오지 못했습니다.`);
        cubeBytes = await response.blob();
      }
      if (generation !== this.nativeGeneration) throw new Superseded();
      const output = await client.request({ ...source, hash: expectedHash }, settings, kind, maxEdge, encoding, {
        original: input?.original, look: input?.look, measureBrightness: input?.measureBrightness, outputPort: input?.outputPort,
        ...(cubeLook && cubeBytes ? { cube: { bytes: cubeBytes, sha256: cubeLook.sha256, strength: cubeLook.strength } } : {}),
      });
      sourceHashes.set(source.file, output.sourceHash);
      return output;
    }
    const { maxEdge: edge, encoding: options } = photoRequestOptions(kind, maxEdge, encoding);
    // Terminating the old worker actually releases the previous photo's WASM high-water memory.
    if (this.worker && this.loadedKey !== source.key) this.stop();
    if (!this.worker) {
      const worker = new Worker(new URL('./lightcraftLabWorker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.onerror = () => { if (worker === this.worker) this.stop(new Error('엔진 Worker가 중단됐습니다. 다시 시도해 주세요.')); };
      worker.onmessageerror = () => { if (worker === this.worker) this.stop(new Error('엔진 결과를 읽지 못했습니다.')); };
      worker.onmessage = ({ data }) => {
        if (worker !== this.worker) return;
        const p = this.pending.get(data.id); if (!p) return;
        // Failed decode/render can leave a large WASM allocation; retry in a fresh worker.
        if (data.error) { this.stop(new Error(data.error)); return; }
        clearTimeout(p.timer); this.pending.delete(data.id);
        if (data.compactMiss) { p.reject(new CompactPreviewUnavailable()); return; }
        this.loadedKey = data.key; p.resolve(data);
      };
    }
    const worker = this.worker;
    let buffer: ArrayBuffer | undefined;
    try { buffer = this.loadedKey === source.key ? undefined : input?.original ?? await source.file.arrayBuffer(); }
    catch (reason) {
      if (worker === this.worker) this.stop(reason instanceof Error ? reason : new Error(String(reason)));
      throw reason;
    }
    if (worker !== this.worker) throw this.stoppedWorkers.get(worker)!;
    const id = ++this.counter;
    const output = await new Promise<NativeOutput>((resolve, reject) => {
      const timer = setTimeout(() => { if (worker === this.worker) this.stop(new Error('엔진 처리 시간이 60초를 초과했습니다.')); }, 60_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage({ id, key: source.key, buffer, settings, kind,
          ...(edge === undefined ? {} : { maxEdge: edge }), ...(options === undefined ? {} : { encoding: options }),
          ...(input?.look ? { look: input.look } : {}), ...(input?.measureBrightness ? { measureBrightness: true } : {}),
          ...(cubeLook ? { cubeLook } : {}), ...(cubeFile ? { cubeFile } : {}),
          ...(buffer && trustedHash ? { verifiedHash: trustedHash } : {}),
          ...(input?.requireCompact ? { requireCompact: true } : {}),
          ...(input?.outputPort ? { outputPort: input.outputPort } : {}) },
          [...(buffer ? [buffer] : []), ...(input?.outputPort ? [input.outputPort] : [])]);
      }
      catch (reason) {
        clearTimeout(timer); this.pending.delete(id);
        if (worker === this.worker) this.stop(reason instanceof Error ? reason : new Error(String(reason)));
        reject(reason);
      }
    });
    if ((expectedHash === undefined ? !/^[a-f0-9]{64}$/.test(output.sourceHash) : output.sourceHash !== expectedHash) || output.kind !== kind) {
      const error = new Error('원본 또는 출력 검증에 실패했습니다.');
      if (worker === this.worker) this.stop(error);
      throw error;
    }
    sourceHashes.set(source.file, output.sourceHash);
    if (worker === this.worker) this.compactKey = output.compactInput ? source.key : '';
    return output;
  }
}
