#[path="support/tiff_fixture.rs"] mod fixture;
#[path = "support/fixture_output.rs"]
mod fixture_output;

use std::{io::Cursor, path::PathBuf, collections::HashSet};
use fixture::*;
use lightcraft_codecs::{decode, icc, DecodeOptions, NamedSpace};
use photoframe_lightcraft_bridge::LightCraftPhoto;
use serde_json::{json,Value};

fn settings()->String {json!({"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{}}).to_string()}
fn samples(png:&[u8])->Vec<u16>{let mut d=png::Decoder::new(Cursor::new(png)).read_info().unwrap();let mut out=vec![0;d.output_buffer_size().unwrap()];let info=d.next_frame(&mut out).unwrap();assert_eq!(info.bit_depth,png::BitDepth::Sixteen);out[..info.buffer_size()].chunks_exact(2).map(|p|u16::from_be_bytes([p[0],p[1]])).collect()}
fn root() -> Option<PathBuf> {
    fixture_output::fixture_dir(std::env::var_os("BRIDGE_TIFF_FIXTURE_DIR"))
        .expect("BRIDGE_TIFF_FIXTURE_DIR")
}
fn save(root: &Option<PathBuf>, name: &str, bytes: &[u8]) {
    if let Some(root) = root {
        fixture_output::write_new(&root.join(name), bytes).unwrap();
    }
}
fn cms_profile()->Vec<u8>{
    use moxcms::{ColorProfile,LutMultidimensionalType,LutWarehouse,Matrix3d,ToneReprCurve,Vector3d,Xyzd};
    let mut p=ColorProfile::new_srgb();p.cicp=None;p.red_colorant=Xyzd::default();p.green_colorant=Xyzd::default();p.blue_colorant=Xyzd::default();
    p.red_trc=None;p.green_trc=None;p.blue_trc=None;
    p.lut_a_to_b_colorimetric=Some(LutWarehouse::Multidimensional(LutMultidimensionalType{num_input_channels:3,num_output_channels:3,grid_points:[0;16],clut:None,a_curves:vec![],
        m_curves:vec![ToneReprCurve::Parametric(vec![1.0]);3],matrix:Matrix3d{v:NamedSpace::Srgb.to_xyz_d50().0.map(|r|r.map(|v|v*32768.0/65535.0))},b_curves:vec![ToneReprCurve::Parametric(vec![1.0]);3],bias:Vector3d::default()}));p.encode().unwrap()
}
fn inspect(b:&[u8],o:u16,space:&str)->u16{
    let before=b.to_vec();let p=LightCraftPhoto::new(b).unwrap();let(w,h)=if o>=5{(64,96)}else{(96,64)};
    assert_eq!((p.width(),p.height(),p.source_width(),p.source_height(),p.exif_orientation(),p.bit_depth()),(w,h,96,64,o,16));assert_eq!(p.color_space(),space);
    let mut raw_codes=tiff::decoder::Decoder::new(Cursor::new(b)).unwrap();let tiff::decoder::DecodingResult::U16(codes)=raw_codes.read_image().unwrap()else{panic!("not U16")};assert_eq!(&codes[..6],&[30000,30000,30000,30001,30001,30001]);
    let raw=decode(b,DecodeOptions{max_size:None,max_pixels:12_000_000}).unwrap();
    if raw.space.origin!=lightcraft_codecs::SpaceOrigin::IccCms {assert_ne!(raw.image.data[0],raw.image.data[1]);assert_ne!(raw.to_working().data[0],raw.to_working().data[1]);}
    let mut frame=p.render_settings(&settings(),4096,4096).unwrap();assert_eq!((frame.width(),frame.height()),(w,h));let rgba=frame.take_rgba();
    let png=p.export_png16(&settings(),2048,2048).unwrap();assert_eq!(p.cache_bytes(),0);let v=samples(&png);let mut max=0;
    if space=="Srgb" {for y in 0..h{for x in 0..w{let(sx,sy)=match o{1=>(x,y),2=>(95-x,y),3=>(95-x,63-y),4=>(x,63-y),5=>(y,x),6=>(y,63-x),7=>(95-y,63-x),8=>(95-y,x),_=>unreachable!()};for c in 0..3{let i=(y*w+x) as usize;let error=v[i*3+c].abs_diff(code(sx,sy)[c]);max=max.max(error);assert!(error<=2);assert!(rgba[i*4+c].abs_diff(((u32::from(v[i*3+c])+128)/257)as u8)<=1);}}}}
    assert!(v.iter().collect::<HashSet<_>>().len()>256);assert!(v.iter().any(|x|x%257!=0));assert_eq!(b,before);
    let again=LightCraftPhoto::new(&png).unwrap();assert_eq!(again.bit_depth(),16);assert_eq!(again.color_space(),"Srgb");assert_eq!(again.color_origin(),"IccMatrixTrc");assert_eq!(again.exif_orientation(),1);max
}

#[test]
fn strict_tiff_native_corpus_and_browser_fixtures(){
    let root=root();let mut valid=Vec::<Value>::new();let mut invalid=Vec::<Value>::new();let mut max_error=0;
    for le in [true,false]{for o in 1..=8{for(compression,predictor)in[(1,1),(5,1),(5,2),(8,1),(8,2),(32773,1)]{
        let f=Fixture{le,orientation:o,compression,predictor,icc:Some(icc::write_named(NamedSpace::Srgb)),..Default::default()};let b=make(&f);
        max_error=max_error.max(inspect(&b,o,"Srgb"));let name=format!("{}-o{o}-c{compression}-p{predictor}.tif",if le{"le"}else{"be"});save(&root,&name,&b);valid.push(json!({"file":name,"orientation":o,"space":"Srgb","origin":"IccMatrixTrc"}));
    }}}
    for(name,f,space,origin)in[
        ("untagged",Fixture{sample_format:false,..Default::default()},"Srgb","Untagged"),
        ("p3",Fixture{icc:Some(icc::write_named(NamedSpace::DisplayP3)),..Default::default()},"DisplayP3","IccMatrixTrc"),
        ("cms",Fixture{icc:Some(cms_profile()),..Default::default()},"Rec2020","IccCms"),
        ("camera-metadata",Fixture{icc:Some(icc::write_named(NamedSpace::Srgb)),extras:vec![ascii(271,"PhotoFrame Test Camera"),ascii(272,"Synthetic RGB16"),ascii(306,"2026:11:05 12:34:56")],..Default::default()},"Srgb","IccMatrixTrc")]{
        let b=make(&f);inspect(&b,1,space);let name=format!("{name}.tif");save(&root,&name,&b);valid.push(json!({"file":name,"orientation":1,"space":space,"origin":origin}));
    }
    let base=make(&Fixture::default());let mut reject=|name:&str,b:Vec<u8>,message:&str|{let error=LightCraftPhoto::new(&b).err().unwrap_or_else(||panic!("accepted {name}"));assert!(error.contains(message),"{name}: {error}");let name=format!("invalid-{name}.tif");save(&root,&name,&b);invalid.push(json!({"file":name,"message":message}));};
    let p3=make(&Fixture{icc:Some(icc::write_named(NamedSpace::DisplayP3)),..Default::default()});
    assert_ne!(LightCraftPhoto::new(&p3).unwrap().render_settings(&settings(),96,64).unwrap().take_rgba(),LightCraftPhoto::new(&base).unwrap().render_settings(&settings(),96,64).unwrap().take_rgba());
    let mut b=base.clone();let a=b[10..22].to_vec();let c=b[22..34].to_vec();b[10..22].copy_from_slice(&c);b[22..34].copy_from_slice(&a);reject("unsorted",b,"정보 순서");
    let mut b=base.clone();let p=entry(&b,256);b[p..p+2].copy_from_slice(&250u16.to_le_bytes());reject("missing-width",b,"사진 너비");
    let mut b=base.clone();let p=entry(&b,258);b[p+2..p+4].copy_from_slice(&14u16.to_le_bytes());reject("unknown-field-type",b,"정보 형식");
    let mut b=base.clone();b[8..10].copy_from_slice(&129u16.to_le_bytes());reject("ifd-entry-budget",b,"복잡");
    let mut b=base.clone();b[4..8].copy_from_slice(&u32::MAX.to_le_bytes());reject("ifd-offset-overflow",b,"범위");
    for(tag,value,msg)in[(256,0,"치수"),(257,0,"치수"),(256,187501,"1,200만"),(274,0,"방향"),(274,9,"방향"),(262,1,"RGB"),(262,5,"RGB"),(277,4,"3개"),(284,2,"채널이 분리"),(317,3,"압축 방식"),(259,7,"압축 방식"),(278,0,"행 정보")]{let mut b=base.clone();set_scalar(&mut b,tag,value);reject(&format!("tag{tag}-{value}"),b,msg);}
    for(tag,values,msg)in[(258,vec![8,8,8],"16비트"),(339,vec![3,3,3],"정수형"),(339,vec![2,2,2],"정수형")]{let mut b=base.clone();let p=entry(&b,tag);let value=values[0];let off=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;for(i,v)in values.into_iter().enumerate(){b[off+i*2..off+i*2+2].copy_from_slice(&(v as u16).to_le_bytes());}reject(&format!("nonuint-{tag}-{value}"),b,msg);}
    for(tag,msg)in[(330,"하위 이미지"),(34665,"촬영정보"),(34853,"촬영정보"),(33422,"RAW"),(50706,"RAW"),(254,"축소"),(297,"축소"),(338,"alpha"),(322,"타일"),(513,"미리보기"),(301,"대체 색")]{let f=Fixture{extras:vec![long(tag,&[1],true)],..Default::default()};reject(&format!("forbidden-{tag}"),make(&f),msg);}
    let mut b=base.clone();let p=entry(&b,274);b[p..p+2].copy_from_slice(&277u16.to_le_bytes());reject("duplicate",b,"중복");
    let mut b=base.clone();let p=entry(&b,256);b[p+2..p+4].copy_from_slice(&9u16.to_le_bytes());reject("signed-width",b,"정보 형식");
    let mut b=base.clone();let p=entry(&b,258);b[p+4..p+8].copy_from_slice(&u32::MAX.to_le_bytes());reject("count-overflow",b,"범위");
    let mut b=base.clone();let p=entry(&b,258);b[p+4..p+8].fill(0);reject("zero-count",b,"개수");
    let mut b=base.clone();let n=u16::from_le_bytes(b[8..10].try_into().unwrap())as usize;b[10+n*12..14+n*12].copy_from_slice(&8u32.to_le_bytes());reject("next-ifd-dng",b,"여러 이미지");
    let mut b=base.clone();b[2]=43;reject("bigtiff",b,"BigTIFF");
    reject("truncated-table",base[..27].to_vec(),"범위");reject("truncated-strip",base[..base.len()-1].to_vec(),"범위");
    let mut b=base.clone();let p=entry(&b,273);b[p+4..p+8].copy_from_slice(&1u32.to_le_bytes());reject("strip-count",b,"개수");
    let mut b=base.clone();let p=entry(&b,273);let data=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;b[data..data+4].copy_from_slice(&8u32.to_le_bytes());reject("strip-table-overlap",b,"겹칩니다");
    let mut b=base.clone();let p=entry(&b,279);let data=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;b[data..data+4].copy_from_slice(&1u32.to_le_bytes());reject("strip-byte-count",b,"길이");
    let mut b=base.clone();let p=entry(&b,279);let data=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;b[data..data+4].fill(0);reject("zero-strip-length",b,"길이");
    let mut b=base.clone();let p=entry(&b,273);let data=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;let first=b[data..data+4].to_vec();b[data+4..data+8].copy_from_slice(&first);reject("strip-alias",b,"겹칩니다");
    let mut b=base.clone();let p=entry(&b,279);let data=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;b[data..data+4].copy_from_slice(&u32::MAX.to_le_bytes());reject("strip-end-overflow",b,"범위");
    let mut b=make(&Fixture{compression:8,..Default::default()});let p=entry(&b,273);let data=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;let first=u32::from_le_bytes(b[data..data+4].try_into().unwrap())as usize;b[first..first+6].fill(0);reject("corrupt-deflate",b,"디코드 실패");
    for(compression,predictor)in[(1,2),(32773,2)]{reject(&format!("unsupported-predictor-{compression}"),make(&Fixture{compression,predictor,..Default::default()}),"압축 방식");}
    let dng=make(&Fixture{extras:vec![Tag{id:50706,typ:1,count:4,data:vec![1,4,0,0]}],..Default::default()});
    let(two,_)=append_main(&base,&dng);reject("actual-next-ifd-dng",two,"여러 이미지");
    let small=make(&Fixture{w:2,h:1,extras:vec![long(254,&[1],true)],..Default::default()});let(two,_)=append_main(&small,&base);reject("actual-preview-first",two,"여러 이미지");
    let parent=make(&Fixture{extras:vec![long(330,&[0],true)],..Default::default()});let(mut sub,next)=append_main(&parent,&dng);let n=u16::from_le_bytes(sub[8..10].try_into().unwrap())as usize;sub[10+n*12..14+n*12].fill(0);set_scalar(&mut sub,330,next);reject("actual-subifd-dng",sub,"하위 이미지");
    let mut big=Cursor::new(Vec::new());{let mut e=tiff::encoder::TiffEncoder::new_big(&mut big).unwrap();let mut im=e.new_image::<tiff::encoder::colortype::RGB16>(2,1).unwrap();im.encoder().write_tag(tiff::tags::Tag::from_u16_exhaustive(50706),&[1u8,4,0,0][..]).unwrap();im.write_data(&[30000u16;6]).unwrap();}reject("actual-bigtiff-dng",big.into_inner(),"BigTIFF");
    let mut b=base.clone();b.resize(20*1024*1024+1,0);reject("over20mib",b,"20 MiB");
    let icc_base=make(&Fixture{icc:Some(icc::write_named(NamedSpace::Srgb)),..Default::default()});
    for(which,msg)in[(0,"ICC"),(1,"범위"),(2,"ICC")]{let mut b=icc_base.clone();let p=entry(&b,34675);if which==0{b[p+2..p+4].copy_from_slice(&11u16.to_le_bytes());}else if which==1{b[p+8..p+12].copy_from_slice(&u32::MAX.to_le_bytes());}else{let off=u32::from_le_bytes(b[p+8..p+12].try_into().unwrap())as usize;b[off..off+16].fill(0);}reject(&format!("icc-{which}"),b,msg);}
    let mut b=icc_base.clone();let p=entry(&b,34675);b[p+4..p+8].fill(0);reject("icc-empty",b,"개수");
    let mut b=icc_base.clone();let p=entry(&b,34675);b[p+2..p+4].copy_from_slice(&1u16.to_le_bytes());inspect(&b,1,"Srgb");save(&root,"icc-byte.tif",&b);valid.push(json!({"file":"icc-byte.tif","orientation":1,"space":"Srgb","origin":"IccMatrixTrc"}));
    inspect(&base,1,"Srgb"); // A rejected input must not poison subsequent constructors or render caches.
    let mut exact=base.clone();exact.resize(20*1024*1024-1,0);inspect(&exact,1,"Srgb");exact.push(0);inspect(&exact,1,"Srgb");
    save(&root,"limit20mib.tif",&exact);valid.push(json!({"file":"limit20mib.tif","orientation":1,"space":"Srgb","origin":"Untagged"}));
    // Generate only; the large decode/preview/deep measurement runs once in a fresh Node process.
    let large=make(&Fixture{w:4000,h:3000,rows:64,compression:8,predictor:2,..Default::default()});assert!(large.len()<20*1024*1024);save(&root,"memory12mp.tif",&large);
    let report=json!({"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","maxU16Error":max_error,"valid":valid,"invalid":invalid,"memory12mpBytes":large.len()});
    save(&root,"manifest.json",serde_json::to_string_pretty(&report).unwrap().as_bytes());
    println!("TIFF native PASS: {} valid / {} invalid, max U16 error {max_error}, 12MP fixture {} bytes",report["valid"].as_array().unwrap().len(),report["invalid"].as_array().unwrap().len(),large.len());
}
