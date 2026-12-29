import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeSourceMetadata, previewMaxEdge, photoRequestOptions } from '../src/lightcraftWorkerProtocol.ts';

test('worker request validates preview bounds independently and keeps deep export sizing separate', () => {
  assert.equal(previewMaxEdge('preview'), 1280);
  for (const edge of [1, 1280, 2048, 4096, 6000, 8192]) assert.equal(previewMaxEdge('preview', edge), edge);
  for (const edge of [0, -1, 1.5, 8193, NaN, Infinity, null, '4096']) {
    assert.throws(() => previewMaxEdge('preview', edge as number), /1~8192/);
  }
  assert.equal(previewMaxEdge('png16'), undefined);
  assert.equal(previewMaxEdge('png16-original'), undefined);
  for (const kind of ['jpeg-original', 'tiff16-original']) {
    assert.equal(previewMaxEdge(kind), undefined);
    assert.throws(() => previewMaxEdge(kind, 8192), /8비트 출력에만/);
  }
  assert.throws(() => previewMaxEdge('png16-original', 8192), /8비트 출력에만/);
  assert.throws(() => previewMaxEdge('png16', 2048), /8비트 출력에만/);
  assert.throws(() => previewMaxEdge('future'), /출력 형식/);
});

test('worker metadata reads EXIF-oriented original size rather than encoded or rendered dimensions', () => {
  const photo = { width: 3000, height: 4000, source_width: 4000, source_height: 3000,
    exif_orientation: 6, bit_depth: 16, color_origin: 'IccMatrixTrc', color_space: 'Srgb' };
  const metadata = nativeSourceMetadata(photo);
  assert.deepEqual(metadata, { sourceWidth: 4000, sourceHeight: 3000, orientedWidth: 3000, orientedHeight: 4000,
    orientation: 6, bitDepth: 16, colorOrigin: 'IccMatrixTrc', colorSpace: 'Srgb' });
  photo.width = 100;
  assert.equal(metadata.orientedWidth, 3000);
  assert.equal(nativeSourceMetadata({ ...photo, width: 4000, height: 3000, exif_orientation: 1 }).orientedWidth, 4000);
});

test('encoded transport enforces its own options and rejects legacy maxEdge independently', () => {
  assert.deepEqual(photoRequestOptions('encoded', undefined, { format: 'jpeg', maxEdge: 4096, quality: 50 }),
    { maxEdge: undefined, encoding: { format: 'jpeg', maxEdge: 4096, quality: 50 } });
  assert.throws(() => photoRequestOptions('encoded', 4096, { format: 'jpeg' }), /encoding 옵션/);
  for (const kind of ['preview', 'png16', 'png16-original', 'jpeg-original', 'tiff16-original']) {
    assert.throws(() => photoRequestOptions(kind, undefined, { format: 'jpeg' }), /encoded 출력에만/);
  }
  for (const options of [undefined, null, { format: 'png16', quality: 95 }, { format: 'jpeg', maxEdge: NaN }, { format: 'jpeg', extra: true }]) {
    assert.throws(() => photoRequestOptions('encoded', undefined, options));
  }
});
