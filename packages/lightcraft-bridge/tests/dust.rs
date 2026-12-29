use photoframe_lightcraft_bridge::{LightCraftPhoto, dust::detect_dust};
use serde_json::json;

fn recipe() -> serde_json::Value {
    json!({"format":"photoframe-lightcraft","version":7,"process":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","controls":{},
        "dust":[{"x":0.25,"y":0.375,"radius":0.021}]})
}
fn fixture() -> Vec<u8> {
    let mut rgb=Vec::new();
    for y in 0..256i32 { for x in 0..384i32 {
        let value=if (x-96).pow(2)+(y-96).pow(2)<16 {40} else {190};
        rgb.extend([value,value,value]);
    }}
    let mut bytes=Vec::new();
    let mut encoder=png::Encoder::new(&mut bytes,384,256);
    encoder.set_color(png::ColorType::Rgb);
    encoder.write_header().unwrap().write_image_data(&rgb).unwrap();
    bytes
}

#[test]
fn spot_follows_user_rotation_and_crop_and_heals_in_deep_output() {
    let photo=LightCraftPhoto::new(&fixture()).unwrap();
    let mut s=recipe();
    let base=r#"{"format":"photoframe-lightcraft","version":1,"process":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","controls":{}}"#;
    let original=photo.render_settings(base,384,384).unwrap().take_rgba();
    let before=original[4*(96*384+96)];
    let fixed=photo.render_settings(&s.to_string(),384,384).unwrap().take_rgba();
    assert!(fixed[4*(96*384+96)]>before+60);
    assert_eq!(&original[0..384*4],&fixed[0..384*4]);
    let deep=photo.export_rgb16(&s.to_string(),384,"").unwrap().take_samples();
    assert!(deep[3*(96*384+96)]>28000);
    s["composition"]=json!({"rotation":90,"flipX":false,"flipY":false,"crop":{"x0":0.25,"y0":0.0,"x1":1.0,"y1":1.0}});
    let rotated=photo.render_settings(&s.to_string(),384,384).unwrap().take_rgba();
    assert_eq!(rotated.len(),192*384*4);
    assert!(rotated[4*(96*192+95)]>before+60);
    assert_eq!(photo.render_settings(base,384,384).unwrap().take_rgba(),original);
}

#[test]
fn dust_contract_is_strict() {
    let photo=LightCraftPhoto::new(&fixture()).unwrap();
    let fails=|s:serde_json::Value|assert!(photo.render_settings(&s.to_string(),64,64).is_err());
    for bad in [json!([]),json!(null),json!([{"x":0.5,"y":1.01,"radius":0.01}]),
        json!([{"x":0.5,"y":0.5,"radius":0.5}]), json!(vec![recipe()["dust"][0].clone();81])] {
        let mut s=recipe(); s["dust"]=bad; fails(s);
    }
    let mut old=recipe(); old["version"]=json!(6); fails(old);
    assert!(detect_dust(2049,1,&[],35,false,false).is_err());
    assert!(detect_dust(1,1,&[0;4],101,false,false).is_err());
    assert!(detect_dust(1,1,&[0;3],50,true,true).is_err());
}

#[test]
fn scratches_require_a_bounded_v8_path() {
    let photo = LightCraftPhoto::new(&fixture()).unwrap();
    let render = |s: &serde_json::Value| photo.render_settings(&s.to_string(), 64, 64).is_ok();
    let mut s = recipe();
    s["version"] = json!(8);
    assert!(!render(&s));
    let line = json!({"x":0.25,"y":0.375,"radius":0.006,"path":[[0.31,0.38]]});
    s["dust"] = json!([recipe()["dust"][0],line]);
    assert!(render(&s));
    s["version"] = json!(7);
    assert!(!render(&s));
    s["version"] = json!(8);
    for path in [json!([]),json!(null),json!([[0.25,0.375]]),json!([[1.01,0.1]]),
        json!([[0.1]]),json!([[0.1,0.2,0.3]]),json!(vec![[0.2,0.3];65])] {
        s["dust"][1]["path"] = path;
        assert!(!render(&s));
    }
    s["dust"] = json!(vec![line.clone();21]);
    assert!(!render(&s));
    s["dust"] = json!([line]);
    s["dust"][0]["path"] = json!([[1,1],[0,0],[1,1],[0,0]]);
    assert!(!render(&s));
    s["dust"][0] = line;
    s["dust"][0]["radius"] = json!(0.013);
    assert!(!render(&s));
}
