//! Generated pixels only. Creates an exclusive native corpus for exact WASM comparison.
use std::{fs::{self, OpenOptions}, io::Write, path::{Path, PathBuf}};
use lightcraft_codecs::{EncodeImage, EncodeMeta, Samples, encode_png};
use photoframe_lightcraft_bridge::LightCraftPhoto;
use serde_json::{Value, json};

fn put(root: &Path, name: &str, data: &[u8]) { OpenOptions::new().write(true).create_new(true).open(root.join(name)).unwrap().write_all(data).unwrap(); }
fn recipe(version: u32) -> Value {
    let schema: Value = serde_json::from_str(include_str!("../control-schema.json")).unwrap();
    json!({"format":"photoframe-lightcraft","version":version,"revision":schema["revision"],"process":2,"controls":{}})
}
fn render(photo: &LightCraftPhoto, value: &Value) -> Vec<u8> { photo.export_encoded(&value.to_string(), r#"{"format":"png16"}"#).unwrap().take_bytes() }

#[test]
fn native_range_outputs_and_legacy_preservation_corpus() {
    let root = PathBuf::from(std::env::var_os("PHOTOFRAME_RANGE_FIXTURES").expect("exclusive fixture root required"));
    assert!(root.is_absolute()); fs::create_dir(&root).unwrap();
    let pixels: Vec<u16> = (0..96*64).flat_map(|i| {
        let (x,y) = (i%96, i/96);
        match x/32 { 0 => [((x*1800+2000).min(65535)) as u16;3], 1 => [65535, (y*80) as u16, 0], _ => [0, (y*800) as u16, 65535] }
    }).collect();
    let source = encode_png(&EncodeImage::new(96,64,3,Samples::U16(&pixels)), &EncodeMeta::default()).unwrap();
    let saved_source = source.clone(); put(&root, "source.png", &source);
    let photo = LightCraftPhoto::new(&source).unwrap();
    let shapes = [json!({"kind":"radial","center":{"x":0.5,"y":0.5},"rx":0.4,"ry":0.3,"angle":20,"feather":50}),
        json!({"kind":"linear","start":{"x":0.05,"y":0.3},"end":{"x":0.95,"y":0.7}}),
        json!({"kind":"brush","strokes":[{"points":[{"x":0.15,"y":0.4},{"x":0.85,"y":0.5}],"size":0.25,"feather":50,"flow":100,"density":100,"erase":false}]})];
    let mut rows = Vec::new();
    let mut save = |name: String, value: &Value, legacy: bool| {
        let bytes = render(&photo,value); put(&root, &format!("{name}.json"), value.to_string().as_bytes()); put(&root, &format!("{name}.png"), &bytes);
        rows.push(json!({"name":name,"legacy":legacy})); bytes
    };
    for version in 1..=5 {
        let mut value = recipe(version); value["controls"] = json!({"light.exposure":0.5});
        if version >= 2 { value["masks"] = json!([{"id":1,"enabled":true,"invert":false,"shape":shapes[0],"adjust":{"exposure":0.4,"contrast":0,"saturation":0,"amount":100}}]); }
        if version >= 3 { value["composition"] = json!({"rotation":0,"angle":5,"flipX":false,"flipY":false,"crop":{"x0":0.23,"y0":0.25,"x1":0.77,"y1":0.75}}); }
        if version >= 5 { value["composition"]["perspective"] = json!({"horizontal":10,"vertical":-5}); }
        save(format!("legacy-v{version}"), &value, true);
    }
    for (geometry,shape) in shapes.iter().enumerate() { for invert in [false,true] { for warped in [false,true] {
        let mut base = recipe(5);
        base["masks"] = json!([{"id":1,"enabled":true,"invert":invert,"shape":shape,"adjust":{"exposure":1,"contrast":0,"saturation":0,"amount":100}}]);
        if warped { base["composition"] = json!({"rotation":90,"angle":-12,"flipX":true,"flipY":false,"crop":{"x0":0.23,"y0":0.25,"x1":0.77,"y1":0.75},"perspective":{"horizontal":20,"vertical":-20}}); }
        let prefix = format!("shape{geometry}-inv{invert}-warp{warped}");
        let baseline = save(format!("{prefix}-base"), &base, true);
        let mut value = base.clone(); value["version"] = json!(6);
        assert_eq!(baseline, render(&photo,&value));
        value["masks"][0]["range"] = json!({"kind":"luminance","min":0,"max":1,"feather":0.001});
        assert_eq!(baseline, save(format!("{prefix}-full"), &value, false));
        for (range,filter) in [json!({"kind":"luminance","min":0.3,"max":0.65,"feather":0.1}),json!({"kind":"color","sample":{"r":1,"g":0,"b":0},"tolerance":100})].into_iter().enumerate() {
            value["masks"][0]["range"] = filter;
            let actual = save(format!("{prefix}-range{range}"), &value, false);
            assert_ne!(actual,baseline, "range must limit geometry {prefix}/{range}");
            let mut neutral = value.clone(); neutral["masks"][0]["adjust"]["exposure"] = json!(0);
            let mut no_mask = base.clone(); no_mask.as_object_mut().unwrap().remove("masks");
            assert_eq!(render(&photo,&neutral),render(&photo,&no_mask));
            neutral["masks"][0]["adjust"]["exposure"] = json!(1); neutral["masks"][0]["enabled"] = json!(false);
            assert_eq!(render(&photo,&neutral),render(&photo,&no_mask));
            neutral["masks"][0]["enabled"] = json!(true); neutral["masks"][0]["adjust"]["amount"] = json!(0);
            assert_eq!(render(&photo,&neutral),render(&photo,&no_mask));
            assert_eq!(baseline,render(&photo,&base));
        }
    } } }
    assert_eq!(source,saved_source); photo.clear_cache(); assert_eq!(photo.cache_bytes(),0);
    put(&root,"manifest.json",serde_json::to_string_pretty(&rows).unwrap().as_bytes());
    println!("NATIVE_RANGE_OUTPUTS {} (96x64 synthetic source)", rows.len());
}
