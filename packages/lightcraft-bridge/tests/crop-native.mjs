// node packages/lightcraft-bridge/tests/crop-native.mjs <native-manifest.json>
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { callHelper, loadHelper, sha } from './helper-wire.mjs';
import { rgbPng, readRgb16 } from './stage3-fixtures.mjs';
import init, { level_preview, LightCraftPhoto } from '../pkg/lightcraft_bridge.js';

const wasm = readFileSync(new URL('../pkg/lightcraft_bridge_bg.wasm', import.meta.url));
await init({module_or_path:wasm});
const helper = loadHelper(process.argv[2],sha(wasm));
const w = 1000, h = 640;
const source = rgbPng(w,h,8,(x,y) => Array(3).fill(y < 320 + (x - 500)*Math.tan(2.4*Math.PI/180) ? 210 : 64));
const initial = {format:'photoframe-lightcraft',version:1,revision:'ae7ac42a109e3a18481c916d55516ed60535e49f',process:2,controls:{}};
function render(settings,operation) {
  const result = callHelper(helper,source,JSON.stringify(settings),operation);
  assert.equal(result.exit,0,JSON.stringify(result.header.error));
  return result.payload;
}
const fit={kind:'preview',maxWidth:w,maxHeight:h};
const angle=level_preview(w,h,render(initial,fit));
assert.ok(Math.abs(angle+2.4)<.15);
const settings={...initial,version:3,composition:{angle,rotation:0,flipX:false,flipY:false,crop:{x0:.08,x1:.92,y0:.0625,y1:.9375}}};
function check(width,height,sample) {
  assert.deepEqual([width,height],[840,560]);
  const lines=[5,width-6].map(x=>{
    for(let y=0;y<height;y++) if (sample(width*y+x)<130) return y;
    throw Error('missing horizon');
  });
  assert.ok(Math.abs(lines[0]-lines[1])<=2 && Math.abs(lines[0]-height/2)<3);
  for(const i of [0,width-1,width*(height-1),width*height-1]) assert.ok(sample(i)>40);
}
for(const kind of ['preview','detail']) {
  const pixels = render(settings,{...fit,kind});
  assert.equal(pixels.length,840*560*4);
  check(840,560,i=>pixels[i*4]);
}
for(const format of ['png16','jpeg','tiff16']) {
  const bytes = render(settings,{kind:'encode',format,maxEdge:w});
  if(format==='png16') {
    const png=readRgb16(bytes);
    check(png.width,png.height,i=>png.samples[i*3]/257);
  }
  const reopened=new LightCraftPhoto(bytes);
  try {
    const result=reopened.render_settings(JSON.stringify(initial),w,h);
    const width=result.width,height=result.height,pixels=result.take_rgba();
    check(width,height,i=>pixels[4*i]);
  } finally { reopened.free(); }
}
console.log('Native crop OK',angle,'840x560 preview, detail, JPEG, PNG16, TIFF16');
