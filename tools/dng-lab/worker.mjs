import init, { DngLabPhoto } from '/pkg/lightcraft_bridge.js';

const ready = init();
let photo, source, facts, chain = Promise.resolve();
const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
const neutral = JSON.stringify({format:'photoframe-lightcraft',version:2,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{}});
const asShot = JSON.stringify({mode:'as-shot'});

self.onmessage = ({data}) => {
  chain = chain.then(async () => {
    let candidate;
    try {
      const wasm = await ready;
      const start = performance.now();
      const loading = data.kind === 'load';
      const bytes = loading ? new Uint8Array(data.buffer) : source;
      if (!bytes || bytes.length > 20 * 1024 * 1024) throw new Error('20MiB 이하의 검증 DNG를 선택하세요.');
      const before = await hash(bytes);
      if (loading) candidate = new DngLabPhoto(bytes);
      const current = candidate || photo;
      if (!current) throw new Error('먼저 유효한 원본을 여세요.');
      const loaded = performance.now();
      const currentFacts = loading ? JSON.parse(current.facts_json()) : facts;
      let output, width, height;
      const settings = loading ? neutral : data.settings;
      const wb = loading ? asShot : data.wb;
      if (data.kind === 'export') {
        output = current.export_png16(settings, wb, 2048, 2048);
        const png = new DataView(output.buffer, output.byteOffset, output.byteLength);
        if (png.getUint32(0) !== 0x89504e47 || png.getUint8(24) !== 16) throw new Error('16비트 PNG 출력이 아닙니다.');
        width = png.getUint32(16); height = png.getUint32(20);
      } else {
        const frame = current.render_settings(settings, wb, 1280, 1280);
        try { width = frame.width; height = frame.height; output = frame.take_rgba(); }
        finally { frame.free(); }
      }
      const rendered = performance.now();
      const after = await hash(bytes);
      if (before !== after) throw new Error('처리 중 원본 바이트 해시가 변경되었습니다.');
      const outputHash = await hash(output);
      const result = {id:data.id, kind:data.kind, width, height, facts:currentFacts,
        sourceHash:after, sourceUnchanged:true, outputHash, bytes:output.byteLength,
        decodeMs:loaded-start, renderMs:rendered-loaded,
        cacheBytes:current.cache_bytes(), memoryBytes:wasm.memory.buffer.byteLength, buffer:output.buffer};
      if (candidate) {
        photo?.free(); photo=candidate; candidate=undefined; source=bytes; facts=currentFacts;
      }
      self.postMessage(result, [result.buffer]);
    } catch (error) {
      candidate?.free();
      self.postMessage({id:data.id, error:String(error), retainedPhoto:!!photo});
    }
  });
};
