import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodedDimensions, preflightImage } from '../src/imagePreflight.ts';

function png(width: number, height: number) {
  const bytes = new Uint8Array(33), view = new DataView(bytes.buffer);
  bytes.set([137,80,78,71,13,10,26,10]); view.setUint32(8, 13); view.setUint32(12, 0x49484452);
  view.setUint32(16, width); view.setUint32(20, height); return bytes;
}
function jpeg(width: number, height: number, marker = 0xc0) {
  return new Uint8Array([255,216,255,225,0,6,0,255,0,0,255,255,marker,0,11,8,height>>8,height&255,width>>8,width&255,1,1,17,0]);
}
test('PNG and baseline/progressive JPEG headers report pre-orientation sizes', () => {
  assert.deepEqual(encodedDimensions(png(4000,3000)), {width:4000,height:3000});
  for (const marker of [0xc0,0xc1,0xc2]) assert.deepEqual(encodedDimensions(jpeg(1200,800,marker)), {width:1200,height:800});
});
test('real repository photos and EXIF fixtures pass header preflight', () => {
  assert.deepEqual(encodedDimensions(readFileSync(new URL('../public/demo/fronalpstock.jpg', import.meta.url))), {width:1280,height:575});
  for (const file of ['base.jpg','base.png','capture-metadata.jpg','capture-metadata.png']) {
    const size = encodedDimensions(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)));
    assert.ok(size.width > 0 && size.height > 0);
  }
});
test('large pixel declarations are rejected before any image decoder is called', async () => {
  for (const bytes of [png(50000,50000),jpeg(30000,30000)]) {
    assert.throws(()=>encodedDimensions(bytes), /4,000만/);
    await assert.rejects(preflightImage(new Blob([bytes])), /4,000만/);
  }
  assert.deepEqual(encodedDimensions(png(8000,5000)), {width:8000,height:5000});
});
test('expanded JPG and PNG preflight applies the 64MP and 12288px boundaries', () => {
  for (const header of [jpeg, png]) {
    for (const [width, height] of [[8000, 8000], [12288, 5000], [5000, 12288], [16000, 750]]) {
      assert.deepEqual(encodedDimensions(header(width, height), 'expanded'), { width, height });
    }
    for (const [width, height] of [[8001, 8000], [12289, 5000], [5000, 12289], [16000, 751]]) {
      assert.throws(() => encodedDimensions(header(width, height), 'expanded'), /6,400만.*12288px/);
    }
  }
});
test('zero dimensions, broken segment lengths, truncation and absent SOF fail closed', () => {
  const badLength=jpeg(10,10); badLength[5]=255;
  const badSof=jpeg(10,10); badSof[14]=10;
  const badPng=png(10,10); badPng[15]=0;
  for (const bytes of [png(0,2),jpeg(2,0),badLength,badSof,badPng,jpeg(10,10).slice(0,-1),new Uint8Array([255,216,255,218,0,2]),new Uint8Array()]) {
    assert.throws(()=>encodedDimensions(bytes));
  }
});
test('encoded size limit rejects before requesting bytes', async () => {
  class LargeBlob extends Blob { get size(){return 21*1024*1024;} arrayBuffer(): Promise<ArrayBuffer>{throw new Error('must not read');} }
  await assert.rejects(preflightImage(new LargeBlob()), /20MB/);
});
