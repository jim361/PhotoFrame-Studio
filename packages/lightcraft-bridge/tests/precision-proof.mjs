import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { proofDirectory, writeProofFile } from './proof-paths.mjs';

const output = proofDirectory('BRIDGE_PROOF_REPORT_DIR');
import { deflateSync } from 'node:zlib';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';

// Own synthetic dark gray ramp, sRGB-encoded, no ICC. A pre-decode 8-bit conversion
// collapses these 4096 values to 17 codes; +5 EV makes the retained precision measurable.
const width=64, height=64;
function crc32(b){let c=0xffffffff;for(const x of b){c^=x;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function chunk(type,data){const body=Buffer.concat([Buffer.from(type),data]);const out=Buffer.alloc(body.length+8);out.writeUInt32BE(data.length);body.copy(out,4);out.writeUInt32BE(crc32(body),body.length+4);return out;}
function png(depth){
  const stride=width*3*depth/8+1, scan=Buffer.alloc(height*stride), ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=depth;ihdr[9]=2;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)for(let c=0;c<3;c++){
    const value=y*width+x, offset=y*stride+1+(x*3+c)*depth/8;
    if(depth===16)scan.writeUInt16BE(value,offset);else scan[offset]=Math.round(value/257);
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan)),chunk('IEND',new Uint8Array())]);
}
await init({module_or_path:await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm',import.meta.url))});
function render(bytes, exposure){
  const photo=new LightCraftPhoto(bytes);
  try {const frame=photo.render(exposure,width,height);try{return frame.take_rgba();}finally{frame.free();}}finally{photo.free();}
}
const input16=png(16), input8=png(8), before=Buffer.from(input16);
const sixteen=render(input16,5), eight=render(input8,5), neutral=render(input16,0);
const codes=pixels=>new Set(Array.from({length:width*height},(_,i)=>pixels[i*4]));
const decode=v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
const encode=v=>v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055;
let largestError=0, differences=0;
for(let p=0;p<width*height;p++){
  const expected=Math.round(255*encode(decode(p/65535)*32));
  for(let c=0;c<3;c++) largestError=Math.max(largestError,Math.abs(sixteen[p*4+c]-expected));
  if(sixteen[p*4]!==eight[p*4])differences++;
  assert.equal(sixteen[p*4+3],255);
}
assert.deepEqual(input16,before);
assert.ok(codes(sixteen).size>50,'must retain more levels than an 8-bit intermediate');
// Compare each of the 17 quantized input levels separately. Ordered dithering
// can produce the two neighboring codes for the same quantized input.
const levels = Array.from({length: 17}, () => new Set());
for (let p = 0; p < width * height; p++) {
  const input = Math.round(p / 257);
  levels[input].add(eight[p * 4]);
  const expected = Math.round(255 * encode(decode(input / 255) * 32));
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(eight[p * 4 + c] - expected) <= 1);
}
for (const values of levels) assert.ok(values.size && Math.max(...values) - Math.min(...values) <= 1);
assert.ok(largestError<=1,`analytical sRGB exposure error: ${largestError}`);
const result={input16BitLevels:4096,neutralOutputLevels:codes(neutral).size,plus5Ev16BitOutputLevels:codes(sixteen).size,
  plus5EvQuantized8BitOutputLevels:codes(eight).size,pixelsDifferingFrom8Bit: differences,maxChannelErrorFromAnalyticalSrgb:largestError};
await writeProofFile(new URL('precision-16.png',output),input16);await writeProofFile(new URL('precision-8.png',output),input8);
await writeProofFile(new URL('precision-proof.json',output),JSON.stringify(result,null,2));
console.log('16-bit PNG exposure precision PASS',JSON.stringify(result));
