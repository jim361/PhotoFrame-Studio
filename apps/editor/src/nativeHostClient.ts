import { releaseScratch } from './releaseScratch.ts';
import { invoke } from '@tauri-apps/api/core';
import type { InvokeOptions } from '@tauri-apps/api/core';
import type { NativeOutput, NativeSource } from './lightcraftClient';
import type { PhotoEncodingOptions } from './photoEncoding';
import type { FilmLook } from './filmLook.ts';
import { photoRequestOptions } from './lightcraftWorkerProtocol.ts';
import { maxNativeOutputBytes, maxPhotoEdge, maxPhotoPixels, maxSourceBytes } from './photoLimits.ts';
import { Superseded } from './latestTask.ts';

export const productWasmSha256 = '7f137977793666da655c40ebee2f32910c418516fe3d0ae45fb2e0d54c836bf9';
export type NativeCapability = { protocol: 1; rendererFingerprint: string; wasmSha256: string; sourceGeneration?: number };
export type NativeInvoke = <T>(command: string, args?: ArrayBuffer | Record<string, unknown>, options?: InvokeOptions) => Promise<T>;
export type NativeRequestInput = {
  original?: ArrayBuffer;
  look?: FilmLook;
  cube?: { bytes: Blob; sha256: string; strength: number };
  measureBrightness?: boolean;
  outputPort?: MessagePort;
};
const nativeFailureCodes = ['cancelled', 'timeout', 'decode', 'protocol', 'spawn', 'cleanup', 'host', 'invalid', 'closed'] as const;
export type NativeFailure = {
  code: typeof nativeFailureCodes[number];
  message: string;
  fatal: boolean;
};
const hashPattern = /^[a-f0-9]{64}$/;
const maxCubeBytes = 32 * 1024 * 1024;
const brightnessPixels = 16_384;
const replyChunkBytes = 4 * 1024 * 1024;
const utf8 = new TextEncoder();
let lastSourceGeneration = 0;

export async function bytesHash(bytes: BufferSource) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
}
function commandError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  if (typeof reason === 'object' && reason !== null && 'message' in reason && typeof reason.message === 'string') {
    const error = new Error(reason.message, { cause: reason });
    if ('code' in reason && typeof reason.code === 'string' && 'fatal' in reason && typeof reason.fatal === 'boolean')
      return Object.assign(error, { code: reason.code, fatal: reason.fatal });
    return error;
  }
  return new Error(String(reason), { cause: reason });
}
export async function nativeCapability(call: NativeInvoke = invoke): Promise<NativeCapability> {
  const value = await call<NativeCapability>('desktop_native_info').catch(reason => { throw commandError(reason); });
  if (value.protocol !== 1 || value.wasmSha256 !== productWasmSha256 || !hashPattern.test(value.rendererFingerprint)
    || (value.sourceGeneration !== undefined && (!Number.isSafeInteger(value.sourceGeneration) || value.sourceGeneration < 0))) {
    throw new Error('설치된 native 처리기의 호환 기준이 다릅니다.');
  }
  return value;
}

function operation(kind: NativeOutput['kind'], edge?: number, encoding?: PhotoEncodingOptions) {
  const options = photoRequestOptions(kind, edge, encoding, maxPhotoEdge);
  if (kind === 'preview') return { kind: options.maxEdge! > 4096 ? 'detail' : 'preview', maxWidth: options.maxEdge, maxHeight: options.maxEdge };
  if (kind === 'png16') throw new Error('기존 4MP PNG 출력은 WASM에서만 지원합니다. native에서는 출력 옵션을 지정해 주세요.');
  const format = kind === 'encoded' ? options.encoding!.format : kind === 'rgb16' ? 'rgb16'
    : kind === 'jpeg-original' ? 'jpeg' : kind === 'tiff16-original' ? 'tiff16' : 'png16';
  return { kind: 'encode', format, maxEdge: options.encoding?.maxEdge ?? (kind === 'rgb16' ? options.maxEdge : undefined) ?? maxPhotoEdge,
    ...(options.encoding?.quality === undefined ? {} : { quality: options.encoding.quality }) };
}

export function requestFrame(header: unknown, source: ArrayBuffer, cube?: ArrayBuffer): ArrayBuffer {
  const json = utf8.encode(JSON.stringify(header));
  if (!json.length || json.length > 262144 || !source.byteLength || source.byteLength > maxSourceBytes
    || (cube && (!cube.byteLength || cube.byteLength > maxCubeBytes))) throw new Error('native 요청 크기가 허용 범위를 벗어났습니다.');
  const payloadSize = source.byteLength + (cube?.byteLength ?? 0);
  const frame = new Uint8Array(8 + json.length + payloadSize), view = new DataView(frame.buffer);
  view.setUint32(0, json.length, true); view.setUint32(4, payloadSize, true);
  frame.set(json, 8); frame.set(new Uint8Array(source), 8 + json.length);
  if (cube) frame.set(new Uint8Array(cube), 8 + json.length + source.byteLength);
  return frame.buffer;
}

function responseHeader(frame: ArrayBuffer) {
  if (!(frame instanceof ArrayBuffer) || frame.byteLength < 9) throw new Error('native 응답 frame이 올바르지 않습니다.');
  const view = new DataView(frame), jsonSize = view.getUint32(0, true), payloadSize = view.getUint32(4, true);
  const payloadStart = 8 + jsonSize;
  if (!jsonSize || jsonSize > 262144 || payloadSize > maxNativeOutputBytes
    || frame.byteLength < payloadStart || frame.byteLength > payloadStart + payloadSize) {
    throw new Error('native 응답 길이가 올바르지 않습니다.');
  }
  const header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(frame, 8, jsonSize)));
  return { header, payloadStart, payloadSize };
}

function brightnessSampleSize({ header, payloadSize }: ReturnType<typeof responseHeader>) {
  const sample = header.preLookRgba;
  if (sample === undefined) return 0;
  if (!sample || !Number.isSafeInteger(sample.byteLength) || sample.byteLength < 4 || sample.byteLength > brightnessPixels * 4
    || sample.byteLength % 4 !== 0 || !hashPattern.test(sample.sha256)
    || header.output?.byteLength !== payloadSize - sample.byteLength || sample.byteLength >= payloadSize) {
    throw new Error('native 밝기 표본 형식이 올바르지 않습니다.');
  }
  return sample.byteLength as number;
}

function responsePayload(frame: ArrayBuffer, payloadStart: number, sampleBytes: number) {
  const sampleStart = frame.byteLength - sampleBytes;
  return { buffer: frame.slice(payloadStart, sampleStart),
    ...(sampleBytes ? { preLookRgba: new Uint8Array(frame.slice(sampleStart)) } : {}) };
}

export function responseFrame(frame: ArrayBuffer) {
  const layout = responseHeader(frame);
  if (frame.byteLength !== layout.payloadStart + layout.payloadSize) throw new Error('native 응답 길이가 올바르지 않습니다.');
  return { header: layout.header, ...responsePayload(frame, layout.payloadStart, brightnessSampleSize(layout)) };
}

export class NativeHostClient {
  private generation = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private active = new Map<string, number>();
  private cancellations = new Map<string, Promise<Error | undefined>>();
  private cancelled = new Superseded();
  private readonly call: NativeInvoke;
  constructor(call: NativeInvoke = invoke) { this.call = call; }
  stop(error: Error = new Superseded()) {
    ++this.generation; this.cancelled = error;
    for (const [requestId, sourceGeneration] of this.active) {
      // The pending render still settles only after the host has reaped its child.
      if (!this.cancellations.has(requestId)) this.cancellations.set(requestId,
        this.cancel(requestId, sourceGeneration));
    }
  }
  private async cancel(requestId: string, sourceGeneration: number) {
    try {
      const value = await this.call<{ status: string } | null>('desktop_native_cancel', { requestId, sourceGeneration });
      if (value?.status !== 'settled' && value?.status !== 'notRunning') throw new Error('native 취소 응답이 올바르지 않습니다.');
    } catch (reason) {
      const error = commandError(reason);
      if ('code' in error && nativeFailureCodes.some(code => code === error.code)
        && typeof error.message === 'string' && 'fatal' in error && error.fatal === true) return error;
      return Object.assign(new Error(`native 취소·회수 확인에 실패했습니다: ${error.message}`, { cause: error }),
        { code: 'cleanup', fatal: true });
    }
  }
  request(source: NativeSource, recipe: string, kind: NativeOutput['kind'], edge?: number, encoding?: PhotoEncodingOptions, input: NativeRequestInput = {}): Promise<NativeOutput> {
    const selectedOperation = operation(kind, edge, encoding), generation = this.generation;
    const { original, look, cube, measureBrightness, outputPort } = input;
    const chunked = !measureBrightness && (!!outputPort || selectedOperation.kind === 'encode'
      || selectedOperation.kind === 'detail' || (selectedOperation.kind === 'preview' && (selectedOperation.maxWidth ?? 0) > 2048));
    if (look && cube) throw new Error('native 요청에는 하나의 룩만 지정할 수 있습니다.');
    if (measureBrightness && kind !== 'preview') throw new Error('native 밝기 표본은 미리보기에서만 요청할 수 있습니다.');
    if (cube && (!(cube.bytes instanceof Blob) || !cube.bytes.size || cube.bytes.size > maxCubeBytes
      || !hashPattern.test(cube.sha256) || !Number.isInteger(cube.strength) || cube.strength < 0 || cube.strength > 100)) {
      throw new Error('native LUT의 크기, 강도 또는 SHA-256이 올바르지 않습니다.');
    }
    const cubeDescriptor = cube && { byteLength: cube.bytes.size, sha256: cube.sha256, strength: cube.strength };
    const wireRecipe = look ? JSON.stringify({ lutVersion: 1, settings: recipe, look }) : recipe;
    const requestId = crypto.randomUUID(), previous = this.tail;
    const check = () => { if (generation !== this.generation) throw this.cancelled; };
    const pending = (async () => {
      await previous.catch(() => {}); check();
      if (utf8.encode(wireRecipe).length > 100000 || (source.hash !== undefined && !hashPattern.test(source.hash))) throw new Error('native 원본 또는 보정 식별자가 올바르지 않습니다.');
      if (!source.file.size || source.file.size > maxSourceBytes || (original !== undefined && original.byteLength !== source.file.size)) {
        throw new Error('native 원본 크기가 허용 범위를 벗어났습니다.');
      }
      const capability = await nativeCapability(this.call); check();
      const bytes = original ?? await source.file.arrayBuffer(); check();
      const sourceHash = source.hash ?? await bytesHash(bytes); check();
      const recipeSha256 = await bytesHash(utf8.encode(wireRecipe)); check();
      const cubeBytes = await cube?.bytes.arrayBuffer(); check();
      const sourceGeneration = Math.max(lastSourceGeneration, capability.sourceGeneration ?? 0) + 1;
      if (!Number.isSafeInteger(sourceGeneration)) throw new Error('native 세션 식별자를 다시 준비해 주세요.');
      lastSourceGeneration = sourceGeneration;
      this.active.set(requestId, sourceGeneration);
      let result: NativeOutput;
      try {
        const request = { protocol: 1, requestId, sourceGeneration, rendererFingerprint: capability.rendererFingerprint,
          source: { byteLength: bytes.byteLength, sha256: sourceHash }, recipe: wireRecipe, recipeSha256, operation: selectedOperation,
          ...(cubeDescriptor ? { cube: cubeDescriptor } : {}), ...(measureBrightness ? { measureBrightness: true } : {}) };
        const frame = requestFrame(request, bytes, cubeBytes);
        if (!original) releaseScratch(bytes);
        if (cubeBytes) releaseScratch(cubeBytes);
        let first: ArrayBuffer;
        try {
          first = await this.call<ArrayBuffer>('desktop_native_render', frame,
            chunked ? { headers: { 'x-photoframe-render-chunks': '1' } } : undefined);
        } finally { releaseScratch(frame); }
        const layout = responseHeader(first);
        const { header, payloadStart, payloadSize } = layout;
        const totalBytes = payloadStart + payloadSize;
        const moreChunks = first.byteLength < totalBytes;
        const sampleBytes = brightnessSampleSize(layout);
        if ((chunked && first.byteLength > replyChunkBytes)
          || (moreChunks && (!chunked || first.byteLength !== replyChunkBytes || sampleBytes))) {
          throw new Error('native 분할 응답 길이가 올바르지 않습니다.');
        }
        const outputBytes = payloadSize - sampleBytes;
        const returnedCube = header.cube;
        if (header.protocol !== 1 || header.event !== 'ok' || header.requestId !== requestId || header.sourceGeneration !== sourceGeneration
          || header.sourceSha256 !== sourceHash || header.recipeSha256 !== recipeSha256 || header.rendererFingerprint !== capability.rendererFingerprint
          || (cubeDescriptor
            ? returnedCube?.byteLength !== cubeDescriptor.byteLength || returnedCube.sha256 !== cubeDescriptor.sha256 || returnedCube.strength !== cubeDescriptor.strength
            : returnedCube !== undefined)) {
          throw new Error('native 결과가 현재 요청과 일치하지 않습니다.');
        }
        const output = header.output, metadata = header.source, metrics = header.metrics;
        const format = selectedOperation.kind === 'encode' && 'format' in selectedOperation ? selectedOperation.format : 'rgba8';
        if (!output || output.format !== format || !Number.isInteger(output.width) || !Number.isInteger(output.height)
          || output.width < 1 || output.height < 1 || Math.max(output.width, output.height) > maxPhotoEdge
          || output.width * output.height > maxPhotoPixels
          || output.byteLength !== outputBytes || !hashPattern.test(output.sha256)
          || (format === 'rgba8' && outputBytes !== output.width * output.height * 4)
          || (format === 'rgb16' && (output.stride !== output.width * 6 || outputBytes !== output.stride * output.height))
          || !metadata || !['width', 'height', 'orientedWidth', 'orientedHeight'].every(name => Number.isInteger(metadata[name]) && metadata[name] > 0)
          || metadata.width * metadata.height > maxPhotoPixels
          || (metadata.width * metadata.height > 12_000_000 && Math.max(metadata.width, metadata.height) > maxPhotoEdge)
          || !Number.isInteger(metadata.orientation) || metadata.orientation < 1 || metadata.orientation > 8
          || ![8, 16].includes(metadata.bitDepth) || typeof metadata.colorOrigin !== 'string' || typeof metadata.colorSpace !== 'string'
          || !metrics || ![metrics.decodeMs, metrics.renderMs].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
          || metrics.retainedInputBytes !== 0 || metrics.cacheBytes !== 0) {
          throw new Error('native 출력 검증에 실패했습니다.');
        }
        if (!!sampleBytes !== !!measureBrightness) throw new Error('native 밝기 표본이 현재 요청과 일치하지 않습니다.');
        let buffer: ArrayBuffer;
        let preLookRgba: Uint8Array<ArrayBuffer> | undefined;
        if (moreChunks) {
          check();
          // Assemble each IPC chunk directly in the final output buffer.
          const pixels = new Uint8Array(outputBytes);
          pixels.set(new Uint8Array(first, payloadStart));
          const firstLength = first.byteLength;
          releaseScratch(first);
          for (let offset = firstLength; offset < totalBytes; offset += replyChunkBytes) {
            const next = await this.call<ArrayBuffer>('desktop_native_read_reply', { requestId, sourceGeneration, offset });
            if (!(next instanceof ArrayBuffer) || next.byteLength !== Math.min(replyChunkBytes, totalBytes - offset)) {
              throw new Error('native 분할 응답 길이가 올바르지 않습니다.');
            }
            check();
            pixels.set(new Uint8Array(next), offset - payloadStart);
            releaseScratch(next);
          }
          buffer = pixels.buffer;
        } else {
          ({ buffer, preLookRgba } = responsePayload(first, payloadStart, sampleBytes));
          releaseScratch(first);
        }
        if (output.sha256 !== await bytesHash(buffer)) throw new Error('native 출력 검증에 실패했습니다.');
        if (preLookRgba) {
          const pixels = output.width * output.height;
          const expectedBytes = Math.ceil(pixels / Math.ceil(pixels / brightnessPixels)) * 4;
          if (preLookRgba.byteLength !== expectedBytes || await bytesHash(preLookRgba) !== header.preLookRgba.sha256) {
            throw new Error('native 밝기 표본 검증에 실패했습니다.');
          }
        }
        result = { kind, width: output.width, height: output.height, buffer, sourceHash,
          sourceWidth: metadata.width, sourceHeight: metadata.height, orientedWidth: metadata.orientedWidth, orientedHeight: metadata.orientedHeight,
          orientation: metadata.orientation, bitDepth: metadata.bitDepth, colorOrigin: metadata.colorOrigin, colorSpace: metadata.colorSpace,
          decoded: true, decodeMs: metrics.decodeMs, renderMs: metrics.renderMs, cacheBytes: 0, memoryBytes: 0,
          runtime: 'native-helper', rendererFingerprint: capability.rendererFingerprint, ...(preLookRgba ? { preLookRgba } : {}) };
      } catch (reason) {
        if (chunked && !this.cancellations.has(requestId)) this.cancellations.set(requestId, this.cancel(requestId, sourceGeneration));
        const error = commandError(reason);
        if ('code' in error && error.code === 'cancelled' && 'fatal' in error && error.fatal === false)
          throw generation === this.generation ? new Superseded() : this.cancelled;
        throw error;
      } finally {
        const cleanup = this.cancellations.get(requestId);
        this.active.delete(requestId); this.cancellations.delete(requestId);
        if (cleanup) { const failure = await cleanup; if (failure) throw failure; }
      }
      check();
      if (outputPort) {
        outputPort.postMessage({ width: result.width, height: result.height, buffer: result.buffer }, [result.buffer]);
        outputPort.close();
        return { ...result, buffer: new ArrayBuffer(0) };
      }
      return result;
    })();
    this.tail = pending.then(() => undefined, () => undefined);
    return pending;
  }
}
