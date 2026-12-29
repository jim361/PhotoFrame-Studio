#![cfg(feature="experimental-dng")]
use std::{collections::BTreeSet,io::Cursor,path::PathBuf};
use photoframe_lightcraft_bridge::{DngLabPhoto,LightCraftPhoto};
use serde_json::{Value,json};
fn root()->PathBuf { PathBuf::from(std::env::var("BRIDGE_DNG_FIXTURE_DIR").expect("Build-Dng.ps1 -Mode Native")) }
fn settings(controls:Value)->String {json!({"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":controls}).to_string()}
const SHOT:&str=r#"{"mode":"as-shot"}"#;
const CUSTOM:&str=r#"{"mode":"custom","temperature":6500,"tint":0}"#;
fn samples(bytes:&[u8])->Vec<u16> {
    let mut d=png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
    assert_eq!(d.info().bit_depth,png::BitDepth::Sixteen);assert_eq!(d.info().color_type,png::ColorType::Rgb);
    assert!(d.info().icc_profile.as_ref().is_some_and(|v|v.len()>128));
    let mut out=vec![0;d.output_buffer_size().unwrap()];let info=d.next_frame(&mut out).unwrap();
    out[..info.buffer_size()].chunks_exact(2).map(|v|u16::from_be_bytes([v[0],v[1]])).collect()
}
#[test]
fn native_full_develop_corpus_and_recovery() {
    let root=root();let manifest:Value=serde_json::from_slice(&std::fs::read(root.join("manifest.json")).unwrap()).unwrap();
    let neutral=settings(json!({}));let mut unique=0;let mut saturation_changed=0;
    for case in manifest["valid"].as_array().unwrap() {
        let name=case["file"].as_str().unwrap();let bytes=std::fs::read(root.join(name)).unwrap();let before=bytes.clone();
        let p=DngLabPhoto::new(&bytes).unwrap_or_else(|e|panic!("{name}: {e}"));
        assert!(LightCraftPhoto::new(&bytes).is_err(),"product constructor accepted {name}");
        let f:Value=serde_json::from_str(&p.facts_json()).unwrap();
        assert_eq!(f["sensor"],json!({"width":68,"height":52}));assert_eq!(f["developedBase"],json!({"width":60,"height":44}));
        assert_eq!(f["activeArea"],case.get("activeArea").cloned().unwrap_or(json!({"x":2,"y":2,"width":64,"height":48})));assert_eq!(f["nativeLong"],60);
        assert_eq!(f["declaredBlackLevel"],f["blackLevel"]);
        assert_eq!(f["appliedBlackLevel"].as_f64().unwrap(),f["declaredBlackLevel"].as_f64().unwrap() as f32 as f64);
        let o=case["orientation"].as_u64().unwrap();let (w,h)=if o>=5 {(44,60)}else{(60,44)};
        assert_eq!((p.width(),p.height()),(w,h));
        let raw=lightcraft_raw::decode(&bytes).unwrap();
        let norm=raw.normalized().unwrap();assert_eq!((norm.width,norm.height),(64,48));
        let v=raw.data.get(f["activeArea"]["y"].as_u64().unwrap() as usize*68+f["activeArea"]["x"].as_u64().unwrap() as usize);let black=f["appliedBlackLevel"].as_f64().unwrap() as f32;
        assert!((norm.data[0]-(v-black)/(4095.0-black)).abs()<1e-6);
        if case["kind"]=="phase" {
            let pat=case["pattern"].as_array().unwrap();
            for i in 0..4 {assert_eq!(norm.cfa.as_ref().unwrap().color_at(i%2,i/2),pat[i].as_u64().unwrap() as u8);}
            for p in raw.develop(lightcraft_raw::Method::Ahd).unwrap().data {
                for ch in 0..3 {assert!((p[ch]-[600.0,1000.0,1600.0][ch]/4031.0).abs()<1e-6,"CFA phase {name}");}
            }
        }
        if case["kind"]=="saturation" {
            let off=8;let stored:Vec<u16>=bytes[off..off+68*52*2].chunks_exact(2).map(|p|u16::from_le_bytes([p[0],p[1]])).collect();
            let lightcraft_raw::RawData::U16(decoded)=&raw.data else {panic!()};
            saturation_changed=stored.iter().zip(decoded).filter(|(a,b)|a!=b).count();
            assert!(saturation_changed>0,"fixture must exercise saturation lift");
        }
        let mut frame=p.render_settings(&neutral,SHOT,4096,4096).unwrap();assert_eq!((frame.width(),frame.height()),(w,h));
        let rgba=frame.take_rgba();assert!(frame.take_rgba().is_empty());assert_eq!(rgba.len(),(w*h*4) as usize);
        assert!(p.cache_bytes()>0);
        let png=p.export_png16(&neutral,SHOT,2048,2048).unwrap();assert_eq!(p.cache_bytes(),0);
        let s=samples(&png);unique=unique.max(s.iter().collect::<BTreeSet<_>>().len());assert!(s.iter().any(|v|v%257!=0));
        let q=LightCraftPhoto::new(&png).unwrap();assert_eq!(q.color_origin(),"IccMatrixTrc");assert_eq!(q.color_space(),"Srgb");assert_eq!(q.bit_depth(),16);
        if case["kind"]=="normal" || case["kind"]=="phase" { std::fs::write(root.join(format!("native-{name}.png")),&png).unwrap(); }
        assert_eq!(bytes,before);
    }
    let bytes=std::fs::read(root.join("le-o6.dng")).unwrap();let p=DngLabPhoto::new(&bytes).unwrap();
    let baseline=p.export_png16(&neutral,SHOT,2048,2048).unwrap();
    let custom=p.export_png16(&neutral,CUSTOM,2048,2048).unwrap();assert_ne!(baseline,custom);
    let exposed=p.export_png16(&settings(json!({"light.exposure":1})),SHOT,2048,2048).unwrap();assert_ne!(baseline,exposed);
    let facts:Value=serde_json::from_str(&p.facts_json()).unwrap();
    let same=json!({"mode":"custom","temperature":facts["asShot"]["temperature"],"tint":facts["asShot"]["tint"]}).to_string();
    let a=samples(&baseline);let b=samples(&p.export_png16(&neutral,&same,2048,2048).unwrap());
    assert!(a.iter().zip(b).all(|(a,b)|a.abs_diff(b)<=1));
    std::fs::write(root.join("native-custom.png"),&custom).unwrap();std::fs::write(root.join("native-exposure.png"),&exposed).unwrap();
    let edited=json!({"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{},
        "composition":{"rotation":90,"flipX":true,"flipY":false,"crop":{"x0":0.1,"y0":0.1,"x1":0.9,"y1":0.9}}}).to_string();
    let output=p.export_png16(&edited,CUSTOM,2048,2048).unwrap();std::fs::write(root.join("native-edited.png"),&output).unwrap();
    for bad in ["{}","null","[]",r#"{"mode":"custom","tint":20}"#,r#"{"mode":"as-shot","tint":null}"#,
        r#"{"mode":"custom","temperature":6500,"tint":0,"extra":1}"#,r#"{"mode":"custom","temperature":0,"tint":0}"#,
        r#"{"mode":"custom","temperature":6500,"tint":151}"#] {
        assert!(p.export_png16(&neutral,bad,60,60).is_err());assert_eq!(p.cache_bytes(),0);
        assert_eq!(p.export_png16(&neutral,SHOT,2048,2048).unwrap(),baseline);
    }
    for key in ["wb.temp","wb.tint"] {assert!(p.render_settings(&settings(json!({key:20})),SHOT,60,60).is_err());}
    for (w,h) in [(0,1),(1,0),(4097,1)] {assert!(p.render_settings(&neutral,SHOT,w,h).is_err());}
    assert!(p.export_png16(&neutral,SHOT,2049,2048).is_err());
    for case in manifest["invalid"].as_array().unwrap() {
        let name=case["file"].as_str().unwrap();let bytes=std::fs::read(root.join(name)).unwrap();
        assert!(DngLabPhoto::new(&bytes).is_err(),"accepted {name}");
    }
    assert_eq!(p.export_png16(&neutral,SHOT,2048,2048).unwrap(),baseline);p.clear_cache();assert_eq!(p.cache_bytes(),0);
    let result=json!({"status":"PASS","valid":manifest["valid"].as_array().unwrap().len(),"invalid":manifest["invalid"].as_array().unwrap().len(),
        "maxUniqueU16":unique,"saturationLiftChangedSamples":saturation_changed,"fullDevelop":true,"inputBytesUnchanged":true});
    std::fs::write(root.join("native-result.json"),serde_json::to_vec_pretty(&result).unwrap()).unwrap();println!("{result}");
}
