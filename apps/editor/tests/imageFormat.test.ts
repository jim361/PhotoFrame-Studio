import assert from 'node:assert/strict';
import test from 'node:test';
import { isTiffFile, rasterFormat } from '../src/imageFormat.ts';

const le = new Uint8Array([73,73,42,0,8,0,0,0]);
const be = new Uint8Array([77,77,0,42,0,0,0,8]);
test('container identity reads bytes, not filename or MIME, and does not validate an image', () => {
  assert.equal(rasterFormat(le),'tiff'); assert.equal(rasterFormat(be),'tiff');
  assert.equal(rasterFormat(new Uint8Array([255,216,255])),'jpeg');
  assert.equal(rasterFormat(new Uint8Array([137,80,78,71,13,10,26,10])),'png');
  for(const bytes of [le.slice(0,4), new Uint8Array([73,73,43,0,8,0,0,0]),new Uint8Array([77,77,0,43,0,0,0,8])]) assert.equal(rasterFormat(bytes),undefined);
});
test('TIFF routing includes mislabeled, unsupported and RAW candidates for strict engine rejection',async()=>{
  for(const file of [new File([le],'scan.data'),new File([be],'camera.dng'),new File(['bad'],'scan.tif'),
    new File(['bad'],'scan.data',{type:'image/tiff'}),new File([new Uint8Array([73,73,43,0])],'scan.data')]) assert.equal(await isTiffFile(file),true);
  assert.equal(await isTiffFile(new File([new Uint8Array([255,216,255])],'photo.jpg',{type:'image/jpeg'})),false);
});
