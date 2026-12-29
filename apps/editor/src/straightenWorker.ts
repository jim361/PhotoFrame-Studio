import init, { level_preview } from '../../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';

self.onmessage = async ({ data }: MessageEvent<ImageData>) => {
  try {
    await init();
    const angle = level_preview(data.width, data.height, new Uint8Array(data.data.buffer));
    self.postMessage({ angle });
  } catch {
    self.postMessage({ error: true });
  }
};
