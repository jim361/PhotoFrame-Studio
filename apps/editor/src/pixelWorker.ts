import { processPixels } from './pixelPipeline.ts';
import { validFilmLook } from './filmLook.ts';
import initLut, { apply_canvas_look } from '../../../packages/canvas-lut/pkg/canvas_lut.js';
import { histogram, showClipping } from './histogram.ts';
import type { Edit } from './editor';
type Request = { id: number; buffer: ArrayBuffer; width: number; height: number; edit: Edit; before: boolean; clipping: boolean };
let lutReady: ReturnType<typeof initLut> | undefined;
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage: (message: unknown, transfer?: Transferable[]) => void };
scope.onmessage = async ({ data: job }) => {
  try {
    const look = !job.before && job.edit.filmLook?.strength ? job.edit.filmLook : undefined;
    const result = processPixels(new Uint8ClampedArray(job.buffer), job.width, job.height, job.edit, job.before, job.clipping && !look);
    const preLookHistogram = look ? result.histogram : undefined;
    if (look) {
      if (!validFilmLook(look)) throw new Error('룩 설정이 올바르지 않습니다.');
      await (lutReady ??= initLut().catch(error => { lutReady = undefined; throw error; }));
      const rgba = new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
      const recipe = JSON.stringify(look);
      // wasm-bindgen copies mutable slices in and out. Bound the temporary allocation to 1 MiB.
      const bandBytes = 1024 * 1024;
      for (let start = 0; start < rgba.length; start += bandBytes)
        apply_canvas_look(rgba.subarray(start, start + bandBytes), recipe);
      result.histogram = histogram(result.data);
      if (job.clipping) showClipping(result.data);
    }
    scope.postMessage({ id: job.id, buffer: result.data.buffer, histogram: result.histogram,
      ...(preLookHistogram ? { preLookHistogram } : {}) }, [result.data.buffer]);
  } catch (error) { scope.postMessage({ id: job.id, error: error instanceof Error ? error.message : '사진 처리에 실패했습니다.' }); }
};
