import { rgbPng } from './stage3-fixtures.mjs';

// Opposite-polarity scratches, one curved fiber and two specks over a grainy gradient.
export function scratchFixture() {
  const w=1600,h=1000;
  const data=new Uint8Array(w*h*4);
  let seed = 449;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const line=(start,end,base,slope,r)=> x<start||x>end ? 0 : Math.max(0,Math.min(1,r+.5-Math.abs(y-base-slope*(x-start))));
   const dot=(cx,cy)=>Math.max(0,Math.min(1,3.5-Math.hypot(x-cx,y-cy)));
   const fiber=(x>220&&x<425)?Math.max(0, Math.min(1,1.3-Math.abs(y-740-26*Math.sin((x-220)/45)))):0;
   const v=Math.round(132+16*y/h+(rand()+rand()-1)*6-82*line(120,805,210,.035,.84)+80*line(850,1440,670,-.04,.84)-70*fiber-70*dot(338,527)+70*dot(1110,161));
   data.set([v-26,v,v+5,255],4*(y*w+x));
  }
  const png=rgbPng(w,h,8,(x,y)=>{
    const i=4*(y*w+x);
    return [data[i],data[i+1],data[i+2]];
  });
  return {w,h,data,png};
}
