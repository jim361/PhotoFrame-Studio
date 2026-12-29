import { processPixels } from './pixelPipeline.ts';
import type { Edit } from './editor';
import type { Histogram } from './histogram';
type Result = { data: Uint8ClampedArray; histogram: Histogram; backend: 'worker' | 'main'; preLookHistogram?: Histogram };
class WorkerUnavailable extends Error {}
export class PixelClient {
  private worker?: Worker;
  private disabled = false;
  private disposed?: Error;
  private next = 0;
  private jobs = new Map<number, { resolve: (result: Result) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private stop(error: Error) {
    this.worker?.terminate(); this.worker = undefined;
    this.disabled = error instanceof WorkerUnavailable;
    for (const job of this.jobs.values()) { clearTimeout(job.timer); job.reject(error); }
    this.jobs.clear();
  }
  dispose(error = new Error('사진 처리를 종료했습니다.')) {
    if (this.disposed) return;
    this.disposed = error;
    this.stop(error);
  }
  async process(getPixels: () => ImageData, edit: Edit, before: boolean, clipping: boolean): Promise<Result> {
    if (this.disposed) throw this.disposed;
    if (!this.disabled && typeof Worker !== 'undefined') {
      try {
        if (!this.worker) {
          try { this.worker = new Worker(new URL('./pixelWorker.ts', import.meta.url), { type: 'module' }); }
          catch { throw new WorkerUnavailable('백그라운드 처리기를 시작하지 못했습니다.'); }
          this.worker.onerror = () => this.stop(new Error('백그라운드 사진 처리 중 오류가 발생했습니다. 다시 조절해 주세요.'));
          this.worker.onmessageerror = () => this.stop(new Error('보정 결과를 읽지 못했습니다.'));
          this.worker.onmessage = ({ data }) => {
            const job = this.jobs.get(data.id);
            if (!job) return;
            clearTimeout(job.timer); this.jobs.delete(data.id);
            if (data.error) job.reject(new Error(data.error));
            else job.resolve({ data: new Uint8ClampedArray(data.buffer), histogram: data.histogram,
              preLookHistogram: data.preLookHistogram, backend: 'worker' });
          };
        }
        const pixels = getPixels(), id = ++this.next;
        return await new Promise<Result>((resolve, reject) => {
          const timer = setTimeout(() => this.stop(new Error('사진 처리 시간이 초과됐습니다.')), 30_000);
          this.jobs.set(id, { resolve, reject, timer });
          try { this.worker!.postMessage({ id, buffer: pixels.data.buffer, width: pixels.width, height: pixels.height, edit, before, clipping }, [pixels.data.buffer]); }
          catch (error) { clearTimeout(timer); this.jobs.delete(id); reject(error); }
        });
      } catch (error) {
        if (this.disposed) throw error;
        // Unsupported worker startup has an identical CPU fallback. Processing errors remain visible.
        if (!(error instanceof WorkerUnavailable)) throw error;
        this.disabled = true;
      }
    }
    const pixels = getPixels();
    return { ...processPixels(pixels.data, pixels.width, pixels.height, edit, before, clipping && (before || !edit.filmLook?.strength)), backend: 'main' };
  }
}
