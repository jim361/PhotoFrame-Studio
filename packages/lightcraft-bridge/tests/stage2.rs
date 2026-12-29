#[path = "support/fixture_output.rs"]
mod fixture_output;

use std::{collections::HashSet, io::Cursor};

use lightcraft_codecs::{DecodeOptions, EncodeImage, EncodeMeta, NamedSpace, Samples, SpaceOrigin, decode, encode_png, icc};
use photoframe_lightcraft_bridge::LightCraftPhoto;
use serde_json::{Value, json};

fn request(controls: Value) -> Value {
    let schema: Value = serde_json::from_str(include_str!("../control-schema.json")).unwrap();
    json!({"format":"photoframe-lightcraft", "version":1, "revision":schema["revision"], "process":2, "controls":controls})
}

// All pixels and profiles here are procedural test material, with no external photo data.
fn image16() -> Vec<u8> {
    let data: Vec<u16> = (0..2048).flat_map(|i| [((i * 65535) / 2047) as u16; 3]).collect();
    encode_png(&EncodeImage::new(64, 32, 3, Samples::U16(&data)), &EncodeMeta::default()).unwrap()
}

fn color_image(profile: Option<&[u8]>) -> Vec<u8> {
    let data: Vec<u8> = (0..64 * 48).flat_map(|i| {
        let x = i % 64;
        let y = i / 64;
        [(30 + (x * 97 + y * 37) % 195) as u8, (25 + (x * 31 + y * 73) % 200) as u8,
            (20 + (x * 17 + y * 53) % 205) as u8]
    }).collect();
    encode_png(&EncodeImage::new(64, 48, 3, Samples::U8(&data)), &EncodeMeta { icc: profile, ..Default::default() }).unwrap()
}

fn fixture(name: &str, bytes: &[u8]) {
    if let Some(root) = fixture_output::fixture_dir(std::env::var_os("BRIDGE_PROOF_FIXTURE_DIR"))
        .expect("BRIDGE_PROOF_FIXTURE_DIR")
    {
        fixture_output::write_new(&root.join(name), bytes).unwrap();
    }
}

fn render(photo: &LightCraftPhoto, settings: &Value) -> Vec<u8> {
    let mut frame = photo.render_settings(&settings.to_string(), photo.width(), photo.height()).unwrap();
    assert_eq!((frame.width(), frame.height()), (photo.width(), photo.height()));
    frame.take_rgba()
}

#[test]
fn new_defaults_and_exposure_match_legacy_and_all_groups_change_pixels_reversibly() {
    let bytes = color_image(None);
    fixture("stage2-color.png", &bytes);
    let before = bytes.clone();
    let photo = LightCraftPhoto::new(&bytes).unwrap();
    assert_eq!(photo.bit_depth(), 8);
    assert_eq!(photo.color_origin(), "Untagged");
    assert_eq!(photo.color_space(), "Srgb");
    let defaults = request(json!({}));
    let baseline = render(&photo, &defaults);
    let schema: Value = serde_json::from_str(include_str!("../control-schema.json")).unwrap();
    let neutral: serde_json::Map<String, Value> = schema["controls"].as_array().unwrap().iter().filter(|r|r["minVersion"]==1)
        .map(|row| (row["id"].as_str().unwrap().into(), row["default"].clone())).collect();
    assert_eq!(baseline, render(&photo, &request(Value::Object(neutral))));
    for ev in [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 5.0] {
        assert_eq!(photo.render(ev, 64, 48).unwrap().take_rgba(), render(&photo, &request(json!({"light.exposure":ev}))));
    }
    for (group, controls) in [
        ("light", json!({"light.highlights":-70,"light.shadows":60})),
        ("WB", json!({"wb.temp":9500,"wb.tint":30})),
        ("color", json!({"color.vibrance":70})),
        ("HSL", json!({"mixer.red.hue":70,"mixer.blue.sat":-60})),
        ("detail", json!({"detail.sharpenAmount":100,"detail.sharpenRadius":1.5})),
        ("NR", json!({"detail.nrLuminance":70,"detail.nrColor":60})),
        ("effects", json!({"effects.texture":60,"effects.clarity":40,"effects.dehaze":20})),
    ] {
        assert_ne!(baseline, render(&photo, &request(controls)), "{group} must affect pixels");
        assert_eq!(baseline, render(&photo, &defaults), "{group} cache roundtrip");
    }
    let mut curve = defaults.clone();
    curve["curves"] = json!({"master":[{"x":0,"y":0},{"x":0.4,"y":0.65},{"x":1,"y":1}]});
    assert_ne!(baseline, render(&photo, &curve));
    // A descending y segment is deliberately valid; x must still increase.
    curve["curves"] = json!({"red":[{"x":0,"y":1},{"x":0.5,"y":0.2},{"x":1,"y":0}]});
    assert_ne!(baseline, render(&photo, &curve));
    assert_eq!(baseline, render(&photo, &defaults));
    photo.clear_cache();
    assert_eq!(photo.cache_bytes(), 0);
    assert_eq!(baseline, render(&photo, &defaults));
    assert_eq!(bytes, before);
}

#[test]
fn strict_requests_reject_without_poisoning_render_or_export() {
    let photo = LightCraftPhoto::new(&image16()).unwrap();
    let valid = request(json!({}));
    let baseline = render(&photo, &valid);
    let mut invalid: Vec<String> = Vec::new();
    for key in ["format", "version", "revision", "process", "controls"] {
        let mut doc = valid.clone(); doc.as_object_mut().unwrap().remove(key); invalid.push(doc.to_string());
        let mut doc = valid.clone(); doc[key] = Value::Null; invalid.push(doc.to_string());
    }
    for (key, value) in [("format",json!("other")), ("version",json!(7)), ("revision",json!("future")),
        ("process",json!(3)), ("process",json!(2.0)), ("controls",json!([])), ("curves",Value::Null),
        ("curves",json!([[],[],[],[]])), ("geometry",json!({})), ("profile",json!({})), ("masks",json!([]))] {
        let mut doc = valid.clone(); doc[key] = value; invalid.push(doc.to_string());
    }
    for controls in [json!({"light.exposure":null}),json!({"light.exposure":"1"}),json!({"light.exposure":true}),
        json!({"geometry.rotate":0}),json!({"profile.amount":100}),json!({"raw":0}),json!({"__proto__":0})] {
        invalid.push(request(controls).to_string());
    }
    let schema: Value = serde_json::from_str(include_str!("../control-schema.json")).unwrap();
    for row in schema["controls"].as_array().unwrap().iter().filter(|r|r["minVersion"]==1) {
        for value in [row["min"].as_f64().unwrap()-1.0, row["max"].as_f64().unwrap()+1.0] {
            let mut values = serde_json::Map::new(); values.insert(row["id"].as_str().unwrap().into(), json!(value));
            invalid.push(request(Value::Object(values)).to_string());
        }
    }
    let text = valid.to_string();
    invalid.push(text.replace("\"version\":1", "\"version\":1,\"version\":1"));
    for raw in [r#"{"light.exposure":1,"light.exposure":2}"#,r#"{"light.exposure":1,"light.\u0065xposure":2}"#,
        r#"{"light.exposure":NaN}"#,r#"{"light.exposure":Infinity}"#,r#"{"light.exposure":1e309}"#] {
        invalid.push(text.replace("\"controls\":{}", &format!("\"controls\":{raw}")));
    }
    for raw in [r#"{"master":[],"master":[]}"#,r#"{"master":[{"x":0,"x":0,"y":0},{"x":1,"y":1}]}"#,
        r#"{"master":[[0,0],[1,1]]}"#] {
        invalid.push(format!("{},\"curves\":{raw}}}", &text[..text.len()-1]));
    }
    for curves in [json!({"alpha":[]}),json!({"master":null}),json!({"master":[{"x":0,"y":0}]}),
        json!({"master":[{"x":0.1,"y":0},{"x":1,"y":1}]}),
        json!({"master":[{"x":0,"y":0},{"x":0.5,"y":1},{"x":0.5,"y":0},{"x":1,"y":1}]}),
        json!({"master":[{"x":0,"y":-0.01},{"x":1,"y":1}]}),
        json!({"master":[{"x":0,"y":0,"z":1},{"x":1,"y":1}]}),
        json!({"master":(0..65).map(|i| json!({"x":i as f64/64.0,"y":0.5})).collect::<Vec<_>>()})] {
        let mut doc = valid.clone(); doc["curves"] = curves; invalid.push(doc.to_string());
    }
    invalid.extend(["[]".into(), format!("{text} null"), format!("{text}{}", " ".repeat(100_001))]);
    for bad in invalid {
        assert!(photo.render_settings(&bad, 64, 32).is_err(), "accepted render: {bad}");
        assert!(photo.export_png16(&bad, 64, 32).is_err(), "accepted export: {bad}");
    }
    for (w,h) in [(0,1),(1,0),(8193,1),(u32::MAX,u32::MAX)] {
        assert!(photo.render_settings(&text,w,h).is_err());
    }
    for (w,h) in [(0,1),(1,0),(2049,1),(u32::MAX,u32::MAX)] {
        assert!(photo.export_png16(&text,w,h).is_err());
    }
    assert_eq!(baseline,render(&photo,&valid));
    assert!(photo.export_png16(&text,64,32).is_ok());
}

#[test]
fn png16_exports_real_deep_samples_matching_icc_without_upscale_or_original_changes() {
    let source=image16(); let before=source.clone(); fixture("stage2-ramp16.png",&source);
    let photo=LightCraftPhoto::new(&source).unwrap();
    assert_eq!(photo.bit_depth(),16);
    let settings=request(json!({})).to_string();
    let output=photo.export_png16(&settings,512,512).unwrap();
    assert_eq!(photo.cache_bytes(),0);
    assert_eq!(output[24],16,"IHDR sample depth");
    let mut reader=png::Decoder::new(Cursor::new(&output)).read_info().unwrap();
    let mut raw=vec![0;reader.output_buffer_size().unwrap()];
    let frame=reader.next_frame(&mut raw).unwrap();
    assert_eq!((frame.width,frame.height),(64,32));
    let codes:HashSet<u16>=raw[..frame.buffer_size()].chunks_exact(2).map(|b|u16::from_be_bytes([b[0],b[1]])).collect();
    assert!(codes.len()>256,"{} codes",codes.len());
    assert!(codes.iter().any(|code|code%257!=0));
    let d=decode(&output,DecodeOptions::default()).unwrap();
    assert_eq!(d.bit_depth,16); assert_eq!(d.space.named,Some(NamedSpace::Srgb));
    assert_eq!(d.space.origin,SpaceOrigin::IccMatrixTrc);
    assert!(matches!(icc::parse(d.icc.as_ref().unwrap()).unwrap().kind,icc::IccKind::MatrixTrc{..}));
    let resized=photo.render_settings(&settings,512,512).unwrap();
    assert_eq!((resized.width(),resized.height()),(64,32));
    assert!(photo.cache_bytes()>0);
    photo.clear_cache();assert_eq!(photo.cache_bytes(),0);
    assert_eq!(output,photo.export_png16(&settings,512,512).unwrap());
    assert_eq!(photo.cache_bytes(),0);
    assert_eq!(source,before);
    fixture("stage2-native-output16.png",&output);
    // A P3 input must get a new sRGB profile, never the source profile.
    let p3=icc::write_named(NamedSpace::DisplayP3);
    let source=color_image(Some(&p3));let before=source.clone();
    let photo=LightCraftPhoto::new(&source).unwrap();
    let output=photo.export_png16(&settings,64,48).unwrap();
    let d=decode(&output,DecodeOptions::default()).unwrap();
    assert_eq!(d.space.named,Some(NamedSpace::Srgb));
    assert_eq!(d.space.origin,SpaceOrigin::IccMatrixTrc);
    assert_ne!(d.icc.as_deref(),Some(p3.as_slice()));
    assert_eq!(source,before);
}

#[test]
fn export_clears_filled_cache_on_success_and_validation_failure() {
    let photo=LightCraftPhoto::new(&color_image(None)).unwrap();
    let valid=request(json!({}));
    for (text,width,height) in [(valid.to_string(),64,48),("{}".into(),64,48),(valid.to_string(),2049,1)] {
        let baseline=render(&photo,&valid);
        assert!(photo.cache_bytes()>0);
        let result=photo.export_png16(&text,width,height);
        assert_eq!(result.is_ok(),text!="{}" && width==64);
        assert_eq!(photo.cache_bytes(),0);
        assert_eq!(render(&photo,&valid),baseline);
    }
}

#[test]
fn color_provenance_conversion_and_fallback_cmyk_raw_tiff_rejection() {
    let p3=icc::write_named(NamedSpace::DisplayP3);
    let input=color_image(Some(&p3));let before=input.clone();fixture("stage2-p3.png",&input);
    let photo=LightCraftPhoto::new(&input).unwrap();
    assert_eq!(photo.color_space(),"DisplayP3");assert_eq!(photo.color_origin(),"IccMatrixTrc");
    let base=request(json!({}));
    assert_ne!(render(&photo,&base),render(&LightCraftPhoto::new(&color_image(None)).unwrap(),&base));
    assert_eq!(input,before);
    let broken=color_image(Some(b"not an ICC profile"));fixture("stage2-broken-icc.png",&broken);
    assert_eq!(decode(&broken,DecodeOptions::default()).unwrap().space.origin,SpaceOrigin::IccUnsupported);
    assert!(LightCraftPhoto::new(&broken).err().unwrap().contains("ICC"));
    let mut cmyk=Vec::new();
    jpeg_encoder::Encoder::new(&mut cmyk,95).encode(&[0u8,255,0,0].repeat(16*16),16,16,jpeg_encoder::ColorType::Cmyk).unwrap();
    fixture("stage2-cmyk.jpg",&cmyk);
    let d=decode(&cmyk,DecodeOptions::default()).unwrap();assert!(d.cmyk);assert_eq!(d.space.origin,SpaceOrigin::Naive);
    assert!(LightCraftPhoto::new(&cmyk).err().unwrap().contains("CMYK"));
    // Malformed and DNG-marked TIFFs remain rejected before generic decoding.
    for bytes in [b"II\x2a\0\x08\0\0\0\0\0".as_slice(), b"II\x2a\0\x08\0\0\0\x01\0\x12\xc6\x01\0\x04\0\0\0\x01\x04\0\0\0\0\0\0".as_slice()] {
        assert!(LightCraftPhoto::new(bytes).err().unwrap().contains("TIFF"));
    }
}

#[test]
fn procedural_lut_profile_uses_cms_and_reports_decoded_space() {
    use moxcms::{ColorProfile,LutMultidimensionalType,LutWarehouse,Matrix3d,ToneReprCurve,Vector3d,Xyzd};
    let mut p=ColorProfile::new_srgb();p.cicp=None;
    p.red_colorant=Xyzd::default();p.green_colorant=Xyzd::default();p.blue_colorant=Xyzd::default();
    p.red_trc=None;p.green_trc=None;p.blue_trc=None;
    p.lut_a_to_b_colorimetric=Some(LutWarehouse::Multidimensional(LutMultidimensionalType{
        num_input_channels:3,num_output_channels:3,grid_points:[0;16],clut:None,a_curves:vec![],
        m_curves:vec![ToneReprCurve::Parametric(vec![1.0]);3],
        matrix:Matrix3d{v:NamedSpace::Srgb.to_xyz_d50().0.map(|r|r.map(|v|v*32768.0/65535.0))},
        b_curves:vec![ToneReprCurve::Parametric(vec![1.0]);3],bias:Vector3d::default(),
    }));
    let input=color_image(Some(&p.encode().unwrap()));fixture("stage2-lut.png",&input);
    let photo=LightCraftPhoto::new(&input).unwrap();
    assert_eq!(photo.color_origin(),"IccCms");assert_eq!(photo.color_space(),"Rec2020");
    assert_eq!(render(&photo,&request(json!({}))).len(),64*48*4);
}
