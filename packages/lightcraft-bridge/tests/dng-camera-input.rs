#![cfg(feature="experimental-dng")]
use std::{collections::BTreeMap,path::PathBuf};
use photoframe_lightcraft_bridge::DngLabPhoto;
use serde_json::{json,Value};
type Tags=BTreeMap<u16,(u16,u32,Vec<u8>)>;
fn shorts(v:&[u16])->(u16,u32,Vec<u8>){(3,v.len() as u32,v.iter().flat_map(|x|x.to_le_bytes()).collect())}
fn longs(v:&[u32])->(u16,u32,Vec<u8>){(4,v.len() as u32,v.iter().flat_map(|x|x.to_le_bytes()).collect())}
fn bytes(v:&[u8])->(u16,u32,Vec<u8>){(1,v.len() as u32,v.to_vec())}
fn rat(v:&[(i32,i32)],signed:bool)->(u16,u32,Vec<u8>){(if signed{10}else{5},v.len() as u32,v.iter().flat_map(|(a,b)|a.to_le_bytes().into_iter().chain(b.to_le_bytes())).collect())}
fn base()->(Tags,Vec<Vec<u8>>){
    let mut t=Tags::new();
    for (tag,v) in [(254,0),(256,32),(257,16),(322,16),(323,16),(50717,4095)]{t.insert(tag,longs(&[v]));}
    for (tag,v) in [(258,12),(259,7),(262,32803),(274,1),(277,1),(284,1),(50711,1),(50714,64),(50778,17),(50779,21)]{t.insert(tag,shorts(&[v]));}
    t.insert(33421,shorts(&[2,2]));t.insert(33422,bytes(&[0,1,1,2]));t.insert(50706,bytes(&[1,2,0,0]));
    t.insert(50712,shorts(&(0..4096).collect::<Vec<_>>()));t.insert(50713,shorts(&[1,1]));
    t.insert(50719,longs(&[0,0]));t.insert(50720,longs(&[32,16]));
    let matrix=rat(&[(3240273,1000000),(-1537138,1000000),(-498531,1000000),(-969266,1000000),(1876011,1000000),(41556,1000000),(55643,1000000),(-204026,1000000),(1057225,1000000)],true);
    t.insert(50721,matrix.clone());t.insert(50722,matrix);
    t.insert(50728,rat(&[(1,1),(766204,1000000),(476720,1000000)],false));
    let mut images=Vec::new();for k in 0..2 {let values:Vec<_>=(0..256).map(|i|500+((i*13+k*71)%900) as u16).collect();images.push(lightcraft_raw::ljpeg::encode(&values,32,8,1,12,6,0));}
    (t,images)
}
fn encode(mut t:Tags,images:Vec<Vec<u8>>)->Vec<u8>{
    let mut b=b"II*\0\0\0\0\0".to_vec();let mut offsets=Vec::new();let mut lengths=Vec::new();
    for image in images {offsets.push(b.len() as u32);lengths.push(image.len() as u32);b.extend(image);}
    t.entry(324).or_insert_with(||longs(&offsets));t.entry(325).or_insert_with(||longs(&lengths));
    if b.len()%2!=0{b.push(0);}let off=b.len();b[4..8].copy_from_slice(&(off as u32).to_le_bytes());
    let end=off+6+t.len()*12;let mut table=Vec::new();let mut extra=Vec::new();
    for (tag,(typ,count,value)) in &t{table.extend(tag.to_le_bytes());table.extend(typ.to_le_bytes());table.extend(count.to_le_bytes());
        if value.len()<=4{let mut v=[0;4];v[..value.len()].copy_from_slice(value);table.extend(v);}else{table.extend(((end+extra.len()) as u32).to_le_bytes());extra.extend(value);if extra.len()%2!=0{extra.push(0);}}}
    b.extend((t.len() as u16).to_le_bytes());b.extend(table);b.extend(0u32.to_le_bytes());b.extend(extra);b
}
fn settings()->String {json!({"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{}}).to_string()}
const SHOT:&str=r#"{"mode":"as-shot"}"#;
fn root()->PathBuf{PathBuf::from(std::env::var("BRIDGE_DNG_FIXTURE_DIR").unwrap()).join("camera-input")}
fn marker(b:&[u8],m:u8)->usize{b.windows(2).position(|v|v==[255,m]).unwrap()}
#[test]
fn camera_input_contract_and_malicious_boundaries(){
    let root=root();std::fs::create_dir_all(&root).unwrap();let mut valid=Vec::new();let mut invalid=Vec::new();
    let mut run=|name:&str,t:Tags,images:Vec<Vec<u8>>,accept:bool|{
        let mut b=encode(t,images);
        if name=="metadata-overlap"{
            let off=u32::from_le_bytes(b[4..8].try_into().unwrap()) as usize;let n=u16::from_le_bytes(b[off..off+2].try_into().unwrap()) as usize;
            for i in 0..n{let p=off+2+12*i;if u16::from_le_bytes(b[p..p+2].try_into().unwrap())==324{let value=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap()) as usize;b[value+4..value+8].copy_from_slice(&(off as u32).to_le_bytes());}}
        }
        let path=root.join(format!("{name}.dng"));std::fs::write(&path,&b).unwrap();
        let result=DngLabPhoto::new(&b);
        if accept{
            let p=result.unwrap_or_else(|e|panic!("{name}: {e}"));let f:Value=serde_json::from_str(&p.facts_json()).unwrap();assert_eq!(f["bits"],12);assert_eq!(f["compression"],7);assert_eq!(f["linearized"],true);assert_eq!(f["tiles"].as_array().unwrap().len(),2);
            let png=p.export_png16(&settings(),SHOT,2048,2048).unwrap();std::fs::write(root.join(format!("native-{name}.png")),png).unwrap();valid.push(json!({"file":format!("{name}.dng"),"facts":f}));
        }else{let error=match result{Ok(_)=>panic!("accepted {name}"),Err(e)=>e};assert!(!error.is_empty());if name=="metadata-overlap"{assert!(error.contains("metadata overlap"),"{error}");}invalid.push(json!({"file":format!("{name}.dng"),"error":error}));}
    };
    let (t,images)=base();
    let mut defaults=t.clone();defaults.remove(&50711);run("absent-cfa-layout",defaults,images.clone(),true);
    let mut complete=Vec::new();
    for _ in 0..2{
        let mut b=lightcraft_raw::ljpeg::encode(&[2048;256],32,8,1,12,6,0);let dht=marker(&b,0xc4);let n=u16::from_be_bytes([b[dht+2],b[dht+3]]) as usize+2;
        let mut table=vec![255,196,0,21,0,2];table.extend([0;15]);table.extend([0,1]);b.splice(dht..dht+n,table);complete.push(b);
    }
    run("complete-prefix-dht",t.clone(),complete,true);
    for predictor in 1..=7{
        let v=(0..2).map(|k|{let pixels:Vec<_>=(0..256).map(|i|500+((i*13+k*71)%900) as u16).collect();lightcraft_raw::ljpeg::encode(&pixels,32,8,1,12,predictor,0)}).collect();
        run(&format!("predictor-{predictor}"),t.clone(),v,true);
    }
    let mut invalid_codes=images.clone();let mut codes=vec![2048;256];codes[255]=5000;
    invalid_codes[1]=lightcraft_raw::ljpeg::encode(&codes,32,8,1,12,6,0);
    run("second-tile-hidden-lut-clamp",t.clone(),invalid_codes,false);
    for cut in 1..=64{
        let mut v=images.clone();let len=v[1].len();if len>cut+2{v[1].truncate(len-2-cut);v[1].extend([255,217]);run(&format!("second-entropy-cut-{cut}"),t.clone(),v,false);}
    }
    let mut comments=images.clone();for b in &mut comments{let p=marker(b,0xda);b.splice(p..p,[255,254,0,5,153,153,153]);}run("bounded-com",t.clone(),comments,true);
    run("jpeg12-defaults",t.clone(),images.clone(),true);
    for version in [2,3,4]{let mut v=t.clone();v.insert(50706,bytes(&[1,version,0,0]));v.insert(50707,bytes(&[1,2,0,0]));run(&format!("version-{version}"),v,images.clone(),true);}
    let mut v=t.clone();v.insert(50710,bytes(&[0,1,2]));v.insert(50829,longs(&[0,0,16,32]));v.insert(37398,bytes(&[0,0,0,1]));v.insert(51043,bytes(&[0;8]));v.insert(50735,(2,5,b"test\0".to_vec()));v.insert(51044,rat(&[(24,1)],true));
    let identity=rat(&[(1,1),(0,1),(0,1),(0,1),(1,1),(0,1),(0,1),(0,1),(1,1)],true);v.insert(50723,identity.clone());v.insert(50724,identity);run("explicit-defaults-inert",v,images.clone(),true);
    let mut v=t.clone();v.insert(50712,shorts(&(0..4096u16).map(|x|x*10).collect::<Vec<_>>()));v.insert(50717,longs(&[40000]));run("post-lut-white-over-12bits",v,images.clone(),true);
    for (label,tag,value) in [
        ("short-lut",50712,shorts(&[0;4095])),("descending-lut",50712,shorts(&(0..4096u16).rev().collect::<Vec<_>>())),("lut-below-white",50712,shorts(&[0;4096])),
        ("partial-tiles",323,longs(&[15])),("zero-tile",322,longs(&[0])),("huge-tile",322,longs(&[u32::MAX])),("tile-count",325,longs(&[10])),
        ("unsupported-version",50706,bytes(&[1,5,0,0])),("version-lower-byte",50706,bytes(&[1,2,0,1])),("old-version",50706,bytes(&[1,1,0,0])),("backward-ahead",50707,bytes(&[1,3,0,0])),
        ("backward-lower-byte",50707,bytes(&[1,2,1,0])),("bad-layout",50711,shorts(&[2])),("bad-planes",50710,bytes(&[2,1,0])),("invalid-area",50829,longs(&[0,0,17,32])),
        ("bad-inert-count",51043,bytes(&[0;7])),("frame-denominator",51044,rat(&[(24,0)],true)),("negative-frame-denominator",51044,rat(&[(24,-1)],true)),
        ("neutral-would-clamp",50728,rat(&[(1,1),(1,1),(1000000,1)],false)),
        ("singular-second",50722,rat(&[(0,1);9],true)),("wrong-illuminant",50779,shorts(&[17])),("singular-interpolation",50722,{let mut m=t[&50721].clone();for v in m.2.chunks_exact_mut(8){let n=i32::from_le_bytes(v[..4].try_into().unwrap());v[..4].copy_from_slice(&(-n).to_le_bytes());}m}),
        ("calibration-not-identity",50723,rat(&[(2,1),(0,1),(0,1),(0,1),(1,1),(0,1),(0,1),(0,1),(1,1)],true)),
        ("strip-mix",273,longs(&[8])),("opcode",51022,(7,4,vec![0;4])),("profile",50940,(11,2,vec![0;8])),("subifd",330,longs(&[8])),
        ("out-of-file",324,longs(&[u32::MAX,8])),("pixel-overlap",324,longs(&[8,8])),("metadata-overlap",324,longs(&[8,16])),
    ]{let mut v=t.clone();v.insert(tag,value);run(label,v,images.clone(),false);}
    for tag in [50722,50779]{let mut v=t.clone();v.remove(&tag);run(&format!("missing-dual-{tag}"),v,images.clone(),false);}
    for (name,edit) in [
        ("second-sof-too-large",0), ("second-sof-sample-mismatch",1),("second-precision16",2),("second-sampling",3),("second-point-transform",4),("second-predictor0",5),("second-extra-sof",6),("second-extra-dht",7),("second-dht-oversubscribed",8),("second-dht-category",9),("second-missing-table",10),("second-short-segment",11),("second-missing-eoi",12),("second-restart",13),("second-extra-scan",14),("second-trailing",15),("second-truncated-com",16),("second-oversize-com",17),("second-dri",18),("second-app",19),("second-too-many-markers",20)
    ]{
        let mut v=images.clone();let b=&mut v[1];let sof=marker(b,0xc3);let dht=marker(b,0xc4);let sos=marker(b,0xda);
        match edit{
            0=>b[sof+5..sof+9].copy_from_slice(&[255,255,255,255]),1=>b[sof+7..sof+9].copy_from_slice(&33u16.to_be_bytes()),2=>b[sof+4]=16,3=>b[sof+11]=0x21,4=>b[sos+9]=1,5=>b[sos+7]=0,
            6=>{let copy=b[sof..sof+13].to_vec();b.splice(sos..sos,copy);},7=>{let n=u16::from_be_bytes([b[dht+2],b[dht+3]]) as usize+2;let copy=b[dht..dht+n].to_vec();b.splice(sos..sos,copy);},
            8=>b[dht+5]=255,9=>b[dht+21]=17,10=>b[sos+6]=0x30,11=>b[sof+2..sof+4].copy_from_slice(&2u16.to_be_bytes()),12=>{b.truncate(b.len()-1);},13=>{b.splice(sos+10..sos+10,[255,208]);},14=>{b.splice(sos+10..sos+10,[255,218]);},16=>{b.splice(sos..sos,[255,254,0,5,153]);},17=>{b.splice(sos..sos,[255,254,255,255,153]);},18=>{b.splice(sos..sos,[255,221,0,4,0,0]);},19=>{b.splice(sos..sos,[255,224,0,2]);},20=>{for _ in 0..32{b.splice(sos..sos,[255,254,0,2]);}},_=>b.push(0),
        }
        run(name,t.clone(),v,false);
    }
    std::fs::write(root.join("manifest.json"),serde_json::to_vec_pretty(&json!({"valid":valid,"invalid":invalid})).unwrap()).unwrap();
}
#[test]
fn real_camera_env_optin_acceptance(){
    let Some(input)=std::env::var_os("BRIDGE_DNG_CAMERA_INPUT") else{println!("SKIP real camera: BRIDGE_DNG_CAMERA_INPUT is not set");return;};
    let input=PathBuf::from(input);let b=std::fs::read(&input).unwrap();let p=DngLabPhoto::new(&b).unwrap();let f:Value=serde_json::from_str(&p.facts_json()).unwrap();assert_eq!(f["compression"],7);assert_eq!(f["bits"],12);assert_eq!(f["linearized"],true);
    let out=PathBuf::from(std::env::var_os("BRIDGE_DNG_CAMERA_OUTPUT").expect("BRIDGE_DNG_CAMERA_OUTPUT required"));std::fs::create_dir_all(&out).unwrap();
    let neutral=p.export_png16(&settings(),SHOT,2048,2048).unwrap();
    let invalid=r#"{"mode":"custom","temperature":2000,"tint":40}"#;
    assert!(p.export_png16(&settings(),invalid,2048,2048).unwrap_err().contains("physical positive XYZ"));
    assert!(p.render_settings(&settings(),invalid,2048,2048).is_err());assert_eq!(p.cache_bytes(),0);
    assert_eq!(p.export_png16(&settings(),SHOT,2048,2048).unwrap(),neutral);
    std::fs::write(out.join("custom-2000-40.json"),serde_json::to_vec_pretty(&json!({"temperature":2000,"tint":40,"rejected":true,"asShotRecovered":true})).unwrap()).unwrap();
    std::fs::write(out.join("facts.json"),p.facts_json()).unwrap();std::fs::write(out.join("native-neutral.png"),p.export_png16(&settings(),SHOT,2048,2048).unwrap()).unwrap();assert_eq!(b,std::fs::read(input).unwrap());
    let mut evidence=Vec::new();
    for cut in 1..=64{
        let changed=shorten_last_tile(&b,cut);let full=lightcraft_raw::decode(&changed);
        evidence.push(json!({"secondTileEntropyBytesRemoved":cut,"upstreamProbeAccepted":lightcraft_raw::probe_info(&changed).is_ok(),"upstreamFullDecodeAccepted":full.is_ok(),"error":full.err().map(|e|e.to_string())}));
    }
    let changed=shorten_last_tile(&b,1);let admission=DngLabPhoto::new(&changed);assert!(admission.is_err(),"strict caller accepted second-tile one-byte truncation");
    std::fs::write(out.join("entropy-truncation-evidence.json"),serde_json::to_vec_pretty(&json!({"cases":evidence,"secondTileOneByteConstructorAccepted":admission.is_ok(),"constructorError":admission.err()})).unwrap()).unwrap();
    if let Some(dir)=std::env::var_os("BRIDGE_DNG_CAMERA_REJECT_DIR"){
        let dir=PathBuf::from(dir);for path in [dir.join("public-raw/sample-7278.dng"),dir.join("public-raw/sample-2649.dng"),dir.join("camera-dng/sample-1327.dng")]{let b=std::fs::read(&path).unwrap();assert!(DngLabPhoto::new(&b).is_err(),"{}",path.display());assert_eq!(b,std::fs::read(path).unwrap());}
    }
}

#[test]
fn pinned_entropy_boundary_evidence(){
    let (_,images)=base();let mut rows=Vec::new();
    for cut in [1,2,4,16,32,128]{
        let mut b=images[0].clone();if b.len()<=cut+2{continue;}b.truncate(b.len()-2-cut);b.extend([255,217]);
        let decoded=lightcraft_raw::ljpeg::decode(&b,256);rows.push(json!({"cutEntropyBytes":cut,"pinnedDecodeAccepted":decoded.is_ok(),"error":decoded.err().map(|e|e.to_string())}));
    }
    let root=root();std::fs::create_dir_all(&root).unwrap();std::fs::write(root.join("pinned-entropy-evidence.json"),serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
}

fn shorten_last_tile(input:&[u8],cut:usize)->Vec<u8>{
    let le=&input[..2]==b"II";
    let u16_at=|p:usize|{let a=input[p..p+2].try_into().unwrap();if le{u16::from_le_bytes(a)}else{u16::from_be_bytes(a)}};
    let u32_at=|p:usize|{let a=input[p..p+4].try_into().unwrap();if le{u32::from_le_bytes(a)}else{u32::from_be_bytes(a)}};
    let off=u32_at(4) as usize;let mut offsets=None;let mut lengths=None;
    for i in 0..u16_at(off) as usize{
        let p=off+2+12*i;let tag=u16_at(p);if tag==324 || tag==325{
            assert_eq!(u16_at(p+2),4);let n=u32_at(p+4) as usize;assert!(n>1);let last=u32_at(p+8) as usize+(n-1)*4;
            if tag==324{offsets=Some(u32_at(last) as usize);}else{lengths=Some((last,u32_at(last) as usize));}
        }
    }
    let offset=offsets.unwrap();let (entry,len)=lengths.unwrap();assert!(len>cut+2);let mut out=input.to_vec();let end=offset+len-cut;
    out[end-2..end].copy_from_slice(&[255,217]);let n=(len-cut) as u32;out[entry..entry+4].copy_from_slice(&if le{n.to_le_bytes()}else{n.to_be_bytes()});out
}
