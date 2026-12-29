import init, { CompactJpeg, ExternalLut, LightCraftPhoto } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { nativeSourceMetadata, photoRequestOptions } from './lightcraftWorkerProtocol';
import { bundledFilmFor } from './filmCatalog.ts';
import type { CatalogFilm } from './filmCatalog.ts';
import type { ExternalLutReference } from './externalLut.ts';

const initialized = init();
let photo: LightCraftPhoto | undefined;
let compact: CompactJpeg | undefined;
let compactSource: Uint8Array | undefined;
let currentKey = '';
let sourceHash = '';
let previousEdge: number | undefined;
type CubeMode = 'catalog-preview' | 'catalog' | 'file';
let cubeMode: CubeMode | undefined;
const cubes = new Map<string, ExternalLut>();
const maxCubeBytes = 32 * 1024 * 1024;
let chain = Promise.resolve();
const hash = async (bytes: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');

async function parseCube(bytes: Uint8Array<ArrayBuffer>, expected?: string) {
  if (!bytes.byteLength || bytes.byteLength > maxCubeBytes) throw new Error('LUT 파일을 확인해 주세요.');
  const sha256 = await hash(bytes);
  if (expected !== undefined && expected !== sha256) throw new Error('연결된 LUT의 SHA-256이 일치하지 않습니다.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return { sha256, table: new ExternalLut(text) };
}

function readCube(file: File | undefined, expected?: string) {
  if (!(file instanceof File) || !file.size || file.size > maxCubeBytes) throw new Error('LUT 파일을 확인해 주세요.');
  return file.arrayBuffer().then(bytes => parseCube(new Uint8Array(bytes), expected));
}

async function readBundledFilm(film: CatalogFilm) {
  try {
    const response = await fetch(new URL(`/film-luts/${film.filename}`, self.location.href));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await parseCube(new Uint8Array(await response.arrayBuffer()), film.sha256);
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason);
    throw new Error(`${film.name} 룩을 불러오지 못했습니다. ${message}`);
  }
}

function setCubeMode(mode?: CubeMode) {
  if (cubeMode === mode) return;
  for (const table of cubes.values()) table.free();
  cubes.clear();
  cubeMode = mode;
}

async function requestCube(ref: ExternalLutReference, file: File | undefined, preview: boolean) {
  const film = file ? undefined : bundledFilmFor(ref);
  if (!file && !film) throw new Error('연결된 LUT를 찾지 못했습니다.');
  const mode = film ? preview ? 'catalog-preview' : 'catalog' : 'file';
  setCubeMode(mode);
  const cached = cubes.get(ref.sha256);
  if (cached) {
    cubes.delete(ref.sha256);
    cubes.set(ref.sha256, cached);
    return cached;
  }
  // Only the fixed, small catalog tables share two slots for alternating previews.
  if (cubes.size === (mode === 'catalog-preview' ? 2 : 1)) {
    const oldest = cubes.keys().next().value!;
    cubes.get(oldest)!.free();
    cubes.delete(oldest);
  }
  const { table } = film ? await readBundledFilm(film) : await readCube(file, ref.sha256);
  cubes.set(ref.sha256, table);
  return table;
}

self.onmessage = ({ data }) => {
  // Serialise whole jobs, including asynchronous initialization and hashing.
  chain = chain.then(async () => {
    try {
      if (data.kind === 'validate-cube') {
        await initialized;
        const verified = await readCube(data.cubeFile);
        verified.table.free();
        self.postMessage({ sha256: verified.sha256 });
        return;
      }
      const { maxEdge, encoding } = photoRequestOptions(data.kind, data.maxEdge, data.encoding);
      const wasm = await initialized;
      const trace = (phase: string, bufferBytes?: number) => {
        if (data.traceMemory !== true) return;
        self.postMessage({ memoryTrace: {
          requestId: data.id, phase, epochMs: performance.timeOrigin + performance.now(),
          wasmLinearBytes: wasm.memory.buffer.byteLength, bufferBytes, outputPort: !!data.outputPort,
        } });
      };
      const started = performance.now();
      if (data.requireCompact && (!compact || currentKey !== data.key || data.kind !== 'preview')) {
        self.postMessage({ id: data.id, compactMiss: true });
        return;
      }
      let decoded = false;
      if ((!photo && !compact) || currentKey !== data.key) {
        if (!(data.buffer instanceof ArrayBuffer)) throw new Error('원본 바이트를 다시 전달해 주세요.');
        const nextSource = new Uint8Array(data.buffer);
        trace('source-received', nextSource.byteLength);
        const nextHash = data.verifiedHash ?? await hash(nextSource);
        photo?.free(); photo = undefined;
        trace('decode-start', nextSource.byteLength);
        compact?.free(); compact = data.kind === 'preview' ? CompactJpeg.open(nextSource, data.settings, maxEdge!) : undefined;
        compactSource = compact ? nextSource : undefined;
        if (!compact) photo = new LightCraftPhoto(nextSource);
        trace(compact ? 'compact-decode-end' : 'decode-end');
        currentKey = data.key; sourceHash = nextHash;
        previousEdge = undefined;
        decoded = true;
      } else trace(compact ? 'compact-source-reused' : 'source-reused');
      let loaded = performance.now();
      const look = data.look === undefined ? '' : JSON.stringify(data.look);
      const cubeStrength = data.cubeLook?.strength;
      const smallPreview = data.kind === 'preview' && !data.outputPort && maxEdge! <= 2048;
      if (!smallPreview && cubeMode === 'catalog-preview') setCubeMode();
      if (cubeStrength !== undefined && !['preview', 'encoded', 'rgb16'].includes(data.kind)) throw new Error('이 출력 경로에서 외부 LUT를 적용할 수 없습니다.');
      const external = cubeStrength === undefined ? undefined : await requestCube(data.cubeLook, data.cubeFile, smallPreview);
      if (data.kind === 'preview') trace('render-start');
      const compactFrame = data.kind === 'preview' ? compact?.render_fit(data.settings, maxEdge!) : undefined;
      if (data.requireCompact && !compactFrame) {
        self.postMessage({ id: data.id, compactMiss: true });
        return;
      }
      const metadata = compact && compactFrame ? {
        sourceWidth: compact.width, sourceHeight: compact.height, orientedWidth: compact.width, orientedHeight: compact.height,
        orientation: 1, bitDepth: 8, colorOrigin: 'Untagged', colorSpace: 'Srgb',
      } : undefined;
      if (compact && !compactFrame) {
        compact.free(); compact = undefined;
        trace('fallback-decode-start');
        photo = new LightCraftPhoto(compactSource!);
        compactSource = undefined;
        trace('fallback-decode-end');
        decoded = true;
        loaded = performance.now();
      }
      let bytes: Uint8Array, width: number, height: number;
      let preLookRgba: Uint8Array | undefined;
      if (data.kind === 'encoded' || data.kind === 'jpeg-original' || data.kind === 'tiff16-original') {
        const extendedJpeg = encoding?.format === 'jpeg' && photo!.width * photo!.height > 12_000_000;
        const output = data.kind === 'encoded' ? (external ? photo!.export_encoded_external(data.settings, JSON.stringify(encoding), external, cubeStrength)
          : look || extendedJpeg ? photo!.export_encoded_look(data.settings, JSON.stringify(encoding), look)
            : photo!.export_encoded(data.settings, JSON.stringify(encoding)))
          : data.kind === 'jpeg-original' ? photo!.export_jpeg_original(data.settings) : photo!.export_tiff16_original(data.settings);
        try { width = output.width; height = output.height; bytes = output.take_bytes(); }
        finally { output.free(); }
      } else if (data.kind === 'rgb16') {
        const output = external ? photo!.export_rgb16_external(data.settings, maxEdge!, external, cubeStrength)
          : photo!.export_rgb16(data.settings, maxEdge!, look);
        try {
          width = output.width; height = output.height;
          // bindgen owns the WASM→JS copy; the following view and worker transfer copy nothing.
          bytes = new Uint8Array(output.take_samples().buffer);
        } finally { output.free(); }
      } else if (data.kind === 'png16' || data.kind === 'png16-original') {
        // Original export is explicit; existing 2048px/4MP outputs keep their contract.
        bytes = data.kind === 'png16-original' ? photo!.export_png16_original(data.settings) : photo!.export_png16(data.settings, 2048, 2048);
        // Fit may round the dimensions. Report the encoded PNG, not the requested box.
        const png = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        width = png.getUint32(16); height = png.getUint32(20);
      } else {
        if (previousEdge !== undefined && previousEdge !== maxEdge) photo?.clear_cache();
        previousEdge = maxEdge;
        const frame = compactFrame ?? photo!.render_settings(data.settings, maxEdge!, maxEdge!);
        trace('render-end');
        try {
          if (data.measureBrightness) preLookRgba = frame.sample_rgba(16_384);
          if (external) frame.apply_external_look(external, cubeStrength);
          else if (look) frame.apply_look(look);
          width = frame.width; height = frame.height;
          trace('rgba-copy-start');
          bytes = frame.take_rgba();
          trace('rgba-copy-end', bytes.byteLength);
        }
        finally { frame.free(); }
      }
      const rendered = performance.now();
      if (data.outputPort) {
        trace('port-transfer-start', bytes.byteLength);
        data.outputPort.postMessage({ width, height, buffer: bytes.buffer }, [bytes.buffer]);
        data.outputPort.close();
        trace('port-transfer-end', bytes.byteLength);
        bytes = new Uint8Array(0);
      }
      self.postMessage({ id: data.id, key: currentKey, kind: data.kind, width, height, buffer: bytes.buffer, sourceHash,
        ...(metadata ?? nativeSourceMetadata(photo!)), ...(preLookRgba ? { preLookRgba } : {}),
        decoded, compactInput: !!compact, decodeMs: loaded - started, renderMs: rendered - loaded,
        cacheBytes: photo?.cache_bytes() ?? compact?.cache_bytes() ?? 0, memoryBytes: wasm.memory.buffer.byteLength }, { transfer: [bytes.buffer] });
    } catch (error) { self.postMessage({ id: data.id, error: String(error) }); }
  });
};
