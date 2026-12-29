import { frame16BandComposer } from './frame16.ts';
import type { Frame16Layout } from './frame16';
import { encodeFrame16Bands } from './frame16Encoding.ts';
import type { Frame16MetadataOptions } from './frame16Metadata';
import type { PhotoEffects } from './frame-ui/photoEffects';
import { frame16MemoryPlan } from './frame16Resources.ts';

export type Frame16Job = {
  port: MessagePort;
  source: { width: number; height: number };
  layout: Frame16Layout;
  decoration?: MessagePort;
  background: string;
  coverDecorations?: boolean;
  effects?: PhotoEffects;
  format: 'frame-png16' | 'frame-tiff16';
  metadata: Frame16MetadataOptions;
};

self.onmessage = ({ data: job }: MessageEvent<Frame16Job>) => {
  const decoration = job.decoration;
  job.port.onmessageerror = () => {
    job.port.close();
    decoration?.close();
    self.postMessage({ error: '16비트 사진 데이터를 읽지 못했습니다.' });
  };
  job.port.onmessage = async ({ data: raw }) => {
    job.port.close();
    try {
      const { width, height } = job.source;
      const budget = frame16MemoryPlan(width, height, job.layout.width, job.layout.height, 0);
      if (raw?.width !== width || raw?.height !== height || !(raw.buffer instanceof ArrayBuffer) || raw.buffer.byteLength !== budget.photoBytes)
        throw new Error('16비트 렌더의 크기가 프레임 계획과 다릅니다.');
      const photo = { width, height, samples: new Uint16Array(raw.buffer), colorSpace: 'srgb' as const };
      const compose = frame16BandComposer(photo, job.layout, job.background, job.coverDecorations, job.effects);
      const blob = await encodeFrame16Bands(job.layout.width, job.layout.height, async (y, rows) => {
        const band = decoration && await new Promise<Uint8ClampedArray>((resolve, reject) => {
          decoration.onmessage = ({ data }) => {
            if (data instanceof Uint8ClampedArray) resolve(data);
            else reject(new Error('프레임 장식은 RGBA8 띠여야 합니다.'));
          };
          decoration.onmessageerror = () => reject(new Error('프레임 장식 띠를 읽지 못했습니다.'));
          decoration.postMessage({ y, rows });
        });
        return compose(y, rows, band);
      }, job.format, job.metadata);
      self.postMessage({ blob, width: job.layout.width, height: job.layout.height });
    } catch (error) {
      self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    } finally { decoration?.close(); }
  };
};
