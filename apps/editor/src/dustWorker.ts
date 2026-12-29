import init, { detect_dust, detect_scratches, visualize_spots } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';

type Request = { rgba: ArrayBuffer; width: number; height: number; sensitivity: number; polarity:'both'|'dark'|'light'; film: boolean;
  action: 'dust'|'scratch'|'highlight' };
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    await init();
    const {width,height,sensitivity,polarity,film,action} = data;
    const pixels = new Uint8Array(data.rgba);
    if (action === 'highlight') {
      const result = visualize_spots(width,height,pixels,sensitivity);
      self.postMessage({buffer:result.buffer},{transfer:[result.buffer]});
      return;
    }
    const detect = (bright:boolean) => JSON.parse(action === 'scratch'
      ? detect_scratches(width,height,pixels,sensitivity,bright)
      : detect_dust(width,height,pixels,sensitivity,bright,film));
    const dark=polarity==='light'?[]:detect(false);
    const light=polarity==='dark'?[]:detect(true);
    self.postMessage({dark,light});
  } catch {
    self.postMessage({ error: '사진을 분석하지 못했습니다. 다시 시도하거나 직접 표시해 주세요.' });
  }
};
