// Verify files produced through the real editor UI. Does not drive the app.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { readWorkspaceFile } from '../../apps/editor/src/workspaceDocument.ts';
import { frameTextLayout } from '../../apps/editor/src/frameText.ts';
import init, { LightCraftPhoto } from '../../packages/lightcraft-bridge/pkg/lightcraft_bridge.js';
import { readRgb16 } from '../../packages/lightcraft-bridge/tests/stage3-fixtures.mjs';

const [workspacePath, originalPath, png16Path, framedPath] = process.argv.slice(2);
const fullSize = process.argv.includes('--original');
assert.ok(workspacePath, 'Usage: node --experimental-strip-types tools/desktop/verify-output.mjs workspace [selected-original png16 framed]');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = await readFile(workspacePath);
const doc = await readWorkspaceFile(new Blob([bytes]));
const assets = await Promise.all([...doc.assets].map(async ([key, blob]) => ({ key, bytes: blob.size, sha256: sha(Buffer.from(await blob.arrayBuffer())) })));
const report = { workspace: workspacePath, bytes: bytes.length, version: doc.snapshot.version, photos: doc.snapshot.photos, selectedId: doc.snapshot.selectedId, assets };
if (originalPath) {
  const photo = doc.snapshot.photos.find(p => p.id === doc.snapshot.selectedId);
  const source = await readFile(originalPath), assetKey = photo.original?.assetKey ?? photo.assetKey;
  assert.deepEqual(Buffer.from(await doc.assets.get(assetKey).arrayBuffer()), source);
  report.originalExact = true;
  if (png16Path) {
    assert.equal(photo.engine, 'lightcraft');
    await init({ module_or_path: await readFile(new URL('../../packages/lightcraft-bridge/pkg/lightcraft_bridge_bg.wasm', import.meta.url)) });
    const native = new LightCraftPhoto(source), settings = JSON.stringify(photo.edit.native);
    try {
      const saved = await readFile(png16Path);
      assert.deepEqual(saved, Buffer.from(fullSize ? native.export_png16_original(settings) : native.export_png16(settings, 2048, 2048)));
      const deep = readRgb16(saved);
      report.png16 = { width: deep.width, height: deep.height, sha256: sha(saved), exactWasmBytes: true };
      if (framedPath) {
        const png = await readFile(framedPath), width = png.readUInt32BE(16), height = png.readUInt32BE(20);
        assert.equal(png[24], 8); assert.equal(png[25], 6);
        const idat = [];
        for (let pos = 8; pos < png.length;) {
          const n = png.readUInt32BE(pos);
          if (png.toString('ascii', pos + 4, pos + 8) === 'IDAT') idat.push(png.subarray(pos + 8, pos + 8 + n));
          pos += n + 12;
        }
        const scan = inflateSync(Buffer.concat(idat)), stride = width * 4, rgba = Buffer.alloc(stride * height);
        const paeth = (a, b, c) => { const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c); return x <= y && x <= z ? a : y <= z ? b : c; };
        for (let y = 0; y < height; y++) for (let x = 0; x < stride; x++) {
          const i = y * stride + x, a = x >= 4 ? rgba[i - 4] : 0, b = y ? rgba[i - stride] : 0, c = y && x >= 4 ? rgba[i - stride - 4] : 0;
          const filter = scan[y * (stride + 1)]; assert.ok(filter <= 4);
          rgba[i] = (scan[y * (stride + 1) + x + 1] + [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter]) & 255;
        }
        const rendered = native.render_settings(settings, fullSize ? 8192 : 2048, fullSize ? 8192 : 2048);
        try {
          const w = rendered.width, h = rendered.height, pixels = rendered.take_rgba();
          const margin = photo.edit.frame === 'none' ? 0 : Math.round(Math.min(w, h) * photo.edit.frameWidth / 100);
          const text = frameTextLayout(photo.edit, photo.metadata, Math.min(w, h));
          const bottom = photo.edit.frame === 'none' ? 0 : Math.max(photo.edit.frame === 'instant' ? margin * 2.8 : margin, text.lines.length ? text.height + Math.min(w, h) * .04 : 0);
          // Exact channel comparison is intentionally limited to an unscaled test fixture.
          assert.ok(w + margin * 2 <= (fullSize ? 8192 : 2048) && h + margin + bottom <= (fullSize ? 8192 : 2048), 'Use an unscaled fixture for pixel equality');
          assert.equal(width, w + margin * 2); assert.equal(height, Math.round(h + margin + bottom));
          let changed = 0;
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
            if (rgba[((y + margin) * width + x + margin) * 4 + c] !== pixels[(y * w + x) * 4 + c]) changed++;
          }
          assert.equal(changed, 0);
          report.frame = { width, height, changedPhotoChannels: changed, sha256: sha(png) };
        } finally { rendered.free(); }
      }
    } finally { native.free(); }
  }
}
console.log(JSON.stringify(report, null, 2));
