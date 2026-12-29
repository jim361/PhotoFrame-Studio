#[path = "support/fixture_output.rs"]
mod fixture_output;

use std::{collections::HashSet,io::Cursor};
use lightcraft_codecs::{DecodeOptions,EncodeImage,EncodeMeta,NamedSpace,Samples,SpaceOrigin,decode,encode_png};
use photoframe_lightcraft_bridge::LightCraftPhoto;
use serde_json::{Value,json};
const W:usize=96;const H:usize=64;
fn code(x:usize,y:usize)->[u16;3]{[(12000+200*x+17*y)as u16,(9000+110*x+80*y)as u16,(8000+61*x+140*y)as u16]}
fn source()->Vec<u8>{let v:Vec<u16>=(0..H).flat_map(|y|(0..W).flat_map(move|x|code(x,y))).collect();
    encode_png(&EncodeImage::new(W as u32,H as u32,3,Samples::U16(&v)),&EncodeMeta::default()).unwrap()}
fn doc()->Value{let s:Value=serde_json::from_str(include_str!("../control-schema.json")).unwrap();
    json!({"format":"photoframe-lightcraft","version":2,"revision":s["revision"],"process":2,"controls":{}})}
fn comp(rotation:u32,fx:bool,fy:bool)->Value{json!({"rotation":rotation,"flipX":fx,"flipY":fy,
    "crop":{"x0":0.125,"y0":0.25,"x1":0.875,"y1":0.875}})}
fn mask(radial:bool)->Value{json!({"id":1,"enabled":true,"invert":false,
    "shape":if radial{json!({"kind":"radial","center":{"x":0.5,"y":0.6},"rx":0.23,"ry":0.13,"angle":25,"feather":40})}
        else{json!({"kind":"linear","start":{"x":0.15,"y":0.35},"end":{"x":0.85,"y":0.7}})},
    "adjust":{"exposure":1,"contrast":0,"saturation":0,"amount":100}})}
fn fixture(name: &str, bytes: &[u8]) {
    if let Some(root) = fixture_output::fixture_dir(std::env::var_os("BRIDGE_PROOF_FIXTURE_DIR"))
        .expect("BRIDGE_PROOF_FIXTURE_DIR")
    {
        fixture_output::write_new(&root.join(name), bytes).unwrap();
    }
}
fn samples(png:&[u8])->(usize,usize,Vec<u16>){let mut reader=png::Decoder::new(Cursor::new(png)).read_info().unwrap();
    let mut buf=vec![0;reader.output_buffer_size().unwrap()];let out=reader.next_frame(&mut buf).unwrap();assert_eq!(out.bit_depth,png::BitDepth::Sixteen);
    (out.width as usize,out.height as usize,buf[..out.buffer_size()].chunks_exact(2).map(|p|u16::from_be_bytes([p[0],p[1]])).collect())}
fn render(photo:&LightCraftPhoto,s:&Value)->(usize,usize,Vec<u8>){let mut f=photo.render_settings(&s.to_string(),4096,4096).unwrap();
    (f.width()as usize,f.height()as usize,f.take_rgba())}
fn pair(photo:&LightCraftPhoto,s:&Value)->(usize,usize,Vec<u8>,Vec<u16>){let(w,h,a)=render(photo,s);
    let png=photo.export_png16(&s.to_string(),2048,2048).unwrap();let(dw,dh,b)=samples(&png);assert_eq!((w,h),(dw,dh));
    for(i,p)in a.chunks_exact(4).enumerate(){for c in 0..3{assert!(p[c].abs_diff(((u32::from(b[i*3+c])+128)/257)as u8)<=1);}}
    assert_eq!(photo.cache_bytes(),0);(w,h,a,b)}

#[test]
fn all_quarter_turns_crop_and_flips_match_asymmetric_original_u16_coordinates(){
    let bytes=source();let before=bytes.clone();fixture("stage3-asym16.png",&bytes);let photo=LightCraftPhoto::new(&bytes).unwrap();
    let plain=render(&photo,&doc()).2;
    let mut v1=doc();v1["version"]=json!(1);assert_eq!(render(&photo,&v1).2,plain);
    assert_eq!(photo.render(0.0,W as u32,H as u32).unwrap().take_rgba(),plain);
    // Old valid downsize boxes keep the same rounding and exact pixel output in v1.
    for (bw,bh) in [(64,64),(95,63),(91,47),(65,43),(1,1),(4096,1)] {for ev in [-1.0,0.0,1.0] {
        v1["controls"]=json!({"light.exposure":ev});
        let mut a=photo.render(ev,bw,bh).unwrap();let mut b=photo.render_settings(&v1.to_string(),bw,bh).unwrap();
        assert_eq!((a.width(),a.height()),(b.width(),b.height()));assert_eq!(a.take_rgba(),b.take_rgba());
    }}
    for rotation in [0,90,180,270]{for fx in [false,true]{for fy in [false,true]{
        let mut s=doc();s["composition"]=comp(rotation,fx,fy);
        let(ow,oh)=if rotation%180==0{(W,H)}else{(H,W)};let(cw,ch)=(ow*3/4,oh*5/8);
        let(w,h,_,samples)=pair(&photo,&s);assert_eq!((w,h),(cw,ch));
        for y in 0..h{for x in 0..w{let ox=ow/8+if fx{cw-1-x}else{x};let oy=oh/4+if fy{ch-1-y}else{y};
            let(sx,sy)=match rotation{0=>(ox,oy),90=>(oy,H-1-ox),180=>(W-1-ox,H-1-oy),270=>(W-1-oy,ox),_=>unreachable!()};
            let want=code(sx,sy);for c in 0..3{assert!(samples[(y*w+x)*3+c].abs_diff(want[c])<=2);}
        }}
    }}}
    assert_eq!(bytes,before);
}
fn smooth(t:f64)->f64{let t=t.clamp(0.0,1.0);t*t*(3.0-2.0*t)}
fn alpha(radial:bool,nx:f64,ny:f64,ow:f64,oh:f64)->f64{
    let l=ow.max(oh);let(px,py)=(nx*ow/l,ny*oh/l);
    if radial{let(dx,dy)=(px-0.5*ow/l,py-0.6*oh/l);let(sn,cs)=(-25f64.to_radians()).sin_cos();
        let r=(((dx*cs-dy*sn)/0.23).powi(2)+((dx*sn+dy*cs)/0.13).powi(2)).sqrt();1.0-smooth((r-0.6)/0.4)}
    else{let(ax,ay)=(0.15*ow/l,0.35*oh/l);let(dx,dy)=((0.85-0.15)*ow/l,(0.7-0.35)*oh/l);1.0-smooth(((px-ax)*dx+(py-ay)*dy)/(dx*dx+dy*dy))}
}
#[test]
fn masks_use_oriented_uncropped_coordinates_in_both_depths_and_toggle_reversibly(){
    let bytes=source();let photo=LightCraftPhoto::new(&bytes).unwrap();
    for rotation in [0,90,180,270]{for fx in [false,true]{for fy in [false,true]{
    let mut base=doc();base["composition"]=comp(rotation,fx,fy);
    let(w,h,a,b)=pair(&photo,&base);let(ow,oh)=if rotation%180==0{(96.0,64.0)}else{(64.0,96.0)};
    for radial in [false,true]{for invert in [false,true]{let mut s=base.clone();let mut m=mask(radial);m["invert"]=json!(invert);s["masks"]=json!([m]);let(_,_,ma,mb)=pair(&photo,&s);
        let(mut inside,mut outside)=(0,0);
        for y in 0..h{for x in 0..w{let i=y*w+x;let u=(x as f64+0.5)/w as f64;let v=(y as f64+0.5)/h as f64;
            let weight=alpha(radial,0.125+if fx{1.0-u}else{u}*0.75,0.25+if fy{1.0-v}else{v}*0.625,ow,oh);
            let weight=if invert{1.0-weight}else{weight};
            let ca=(0..3).any(|c|a[i*4+c]!=ma[i*4+c]);let cb=(0..3).any(|c|b[i*3+c]!=mb[i*3+c]);
            if weight>0.2{inside+=1;assert!(ca&&cb);}if weight==0.0{outside+=1;assert!(!ca&&!cb);}
        }}assert!(inside>30&&outside>5);
        s["masks"][0]["enabled"]=json!(false);assert_eq!(pair(&photo,&s).2,a);
        assert_eq!(render(&photo,&base).2,a);photo.clear_cache();assert_eq!(render(&photo,&base).2,a);
    }}}}}
}
#[test]
fn shared_invalid_payloads_pixel_limits_and_failed_export_do_not_poison_source(){
    let photo=LightCraftPhoto::new(&source()).unwrap();let good=doc();let expected=render(&photo,&good).2;
    let cases:Value=serde_json::from_str(include_str!("settings-cases.json")).unwrap();
    for text in cases["valid"].as_array().unwrap(){assert!(photo.render_settings(text.as_str().unwrap(),1280,1280).is_ok(),"{text}");}
    for group in ["invalid","dynamicInvalid"]{for text in cases[group].as_array().unwrap(){let text=text.as_str().unwrap();
        assert!(photo.render_settings(text,1280,1280).is_err(),"accepted {text}");assert!(photo.export_png16(text,2048,2048).is_err());assert_eq!(photo.cache_bytes(),0);
    }}
    let mut one=good.clone();one["composition"]=json!({"rotation":90,"flipX":false,"flipY":false,
        "crop":{"x0":0.125,"y0":0.25,"x1":0.125+1.0/64.0,"y1":0.25+1.0/96.0}});
    let f=photo.render_settings(&one.to_string(),4096,4096).unwrap();assert_eq!((f.width(),f.height()),(1,1));
    let mut s=good.clone();let mut m=mask(true);m["shape"]["rx"]=json!(1.0/96.0);m["shape"]["ry"]=json!(1.0/96.0);s["masks"]=json!([m]);
    assert!(photo.render_settings(&s.to_string(),1280,1280).is_ok());
    assert_eq!(render(&photo,&good).2,expected);
}
#[test]
fn new_color_groups_are_versioned_and_real_u16_export_has_matching_icc(){
    let bytes=source();let photo=LightCraftPhoto::new(&bytes).unwrap();let base=render(&photo,&doc()).2;
    let schema:Value=serde_json::from_str(include_str!("../control-schema.json")).unwrap();
    let mut neutral=doc();
    neutral["controls"]=schema["controls"].as_array().unwrap().iter().filter(|r|r["minVersion"]==2)
        .map(|r|(r["id"].as_str().unwrap().to_owned(),r["default"].clone())).collect::<serde_json::Map<String,Value>>().into();
    neutral["composition"]=json!({"rotation":0,"flipX":false,"flipY":false,"crop":{"x0":0,"y0":0,"x1":1,"y1":1}});
    neutral["treatment"]=json!("color");neutral["grainSeed"]=json!(0);neutral["masks"]=json!([]);
    assert_eq!(render(&photo,&neutral).2,base);
    for rule in schema["controls"].as_array().unwrap().iter().filter(|r|r["minVersion"]==2){let mut s=doc();s["version"]=json!(1);
        s["controls"][rule["id"].as_str().unwrap()]=rule["default"].clone();assert!(photo.render_settings(&s.to_string(),1280,1280).is_err());}
    for patch in [json!({"treatment":"bw","controls":{"bw.red":60}}),json!({"controls":{"grading.global.hue":30,"grading.global.sat":40}}),
        json!({"controls":{"vignette.amount":-50}}),json!({"grainSeed":42,"controls":{"grain.amount":50}})]{
        let mut s=doc();for(k,v)in patch.as_object().unwrap(){s[k]=v.clone();}let(_,_,a,b)=pair(&photo,&s);assert_ne!(a,base);
        assert!(b.iter().any(|p|p%257!=0));assert!(b.iter().collect::<HashSet<_>>().len()>256);
        let output=photo.export_png16(&s.to_string(),2048,2048).unwrap();let re=decode(&output,DecodeOptions::default()).unwrap();
        assert_eq!(re.space.named,Some(NamedSpace::Srgb));assert_eq!(re.space.origin,SpaceOrigin::IccMatrixTrc);assert_eq!(re.bit_depth,16);
        if s.get("grainSeed").is_some(){assert_eq!(photo.export_png16(&s.to_string(),2048,2048).unwrap(),output);}
    }
}
#[test]
fn square_request_boxes_fit_actual_output_without_upscale_and_obey_deep_area_budget(){
    let data=[64u8,96,128].repeat(2048*2048);let bytes=encode_png(&EncodeImage::new(2048,2048,3,Samples::U8(&data)),&EncodeMeta::default()).unwrap();
    let photo=LightCraftPhoto::new(&bytes).unwrap();let s=doc().to_string();
    let f=photo.render_settings(&s,4096,4096).unwrap();assert_eq!((f.width(),f.height()),(2048,2048));
    let png=photo.export_png16(&s,2048,2048).unwrap();assert_eq!(samples(&png).0,2000);assert_eq!(samples(&png).1,2000);assert_eq!(photo.cache_bytes(),0);
    assert!(photo.render_settings(&s,8193,1).is_err());assert!(photo.export_png16(&s,2049,1).is_err());
}
