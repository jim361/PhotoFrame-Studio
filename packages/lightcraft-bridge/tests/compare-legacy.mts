import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import init, { LightCraftPhoto } from '../pkg/lightcraft_bridge.js';
import { processPixels } from '../../../apps/editor/src/pixelPipeline.ts';
import { defaultAdjustments } from '../../../apps/editor/src/adjustments.ts';

const width=64, height=68, pixels:number[][]=[];
for(let r=0;r<16;r++)for(let g=0;g<16;g++)for(let b=0;b<16;b++)pixels.push([r*17,g*17,b*17,255]);
for(let n=0;n<256;n++)pixels.push([n,n,n,255]);
const raw=Uint8Array.from(pixels.flat());
function crc32(b:Uint8Array){let c=0xffffffff;for(const x of b){c^=x;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function chunk(type:string,data:Uint8Array){const body=Buffer.concat([Buffer.from(type),data]);const out=Buffer.alloc(body.length+8);out.writeUInt32BE(data.length);body.copy(out,4);out.writeUInt32BE(crc32(body),body.length+4);return out;}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
const scan=Buffer.alloc(height*(1+width*4));for(let y=0;y<height;y++)scan.set(raw.subarray(y*width*4,(y+1)*width*4),y*(1+width*4)+1);
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan)),chunk('IEND',new Uint8Array())]);
const output = new URL('../../../work/engine-research/',import.meta.url);
await mkdir(output, {recursive:true});
await writeFile(new URL('comparison-lattice.png',output),png);
await init({module_or_path:await readFile(new URL('../pkg/lightcraft_bridge_bg.wasm',import.meta.url))});
const photo=new LightCraftPhoto(png), measurements=[];
try {
  for(const exposure of [-2,-1,0,1,2]){
    const frame=photo.render(exposure,width,height);let native:Uint8Array;
    try { native=frame.take_rgba(); } finally { frame.free(); }
    const legacy=processPixels(new Uint8ClampedArray(raw),width,height,{...defaultAdjustments,frame:'none',frameWidth:6,caption:'',exposure}).data;
    let sum=0,squares=0,max=0,worst=0,differentPixels=0;
    for(let p=0;p<pixels.length;p++) { let changed=false;for(let c=0;c<3;c++){const d=Math.abs(native[p*4+c]-legacy[p*4+c]);sum+=d;squares+=d*d;if(d>max){max=d;worst=p;}if(d)changed=true;}if(changed)differentPixels++; }
    measurements.push({exposure,pixels:pixels.length,differentPixels,meanAbsoluteRGBError:sum/(pixels.length*3),rootMeanSquareRGBError:Math.sqrt(squares/(pixels.length*3)),maxChannelDifference:max,worstInput:pixels[worst].slice(0,3),legacy:[...legacy.slice(worst*4,worst*4+3)],native:[...native.slice(worst*4,worst*4+3)]});
  }
} finally { photo.free(); }
console.log(JSON.stringify(measurements,null,2));
await writeFile(new URL('legacy-comparison.json',output),JSON.stringify(measurements,null,2));
