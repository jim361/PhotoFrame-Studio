#[allow(dead_code)]
#[path = "support/tiff_fixture.rs"]
mod fixture;
#[path = "support/fixture_output.rs"]
mod fixture_output;

use fixture::{Fixture, Tag, make, short, long};
use photoframe_lightcraft_bridge::LightCraftPhoto;

const SETTINGS: &str = r#"{"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{}}"#;
const COMBINATIONS: [(u16, u16); 6] = [(1,1),(5,1),(5,2),(8,1),(8,2),(32773,1)];

fn result_dir() -> Option<std::path::PathBuf> {
    fixture_output::fixture_dir(std::env::var_os("FILM_RAW_RESULT_DIR"))
        .expect("FILM_RAW_RESULT_DIR")
}

fn save_case(name: &str, bytes: &[u8]) {
    if let Some(root) = result_dir() {
        fixture_output::write_new(&root.join("fixtures").join(format!("{name}.tif")), bytes)
            .unwrap();
    }
}

fn output(bytes: &[u8]) -> Vec<u8> {
    LightCraftPhoto::new(bytes).unwrap().export_png16(SETTINGS, 96, 64).unwrap()
}

fn reject(bytes: &[u8], label: &str) {
    let error = LightCraftPhoto::new(bytes).err().unwrap_or_else(|| panic!("silently accepted unsupported FillOrder: {label}"));
    assert!(error.contains("비트 순서"), "{label}: {error}");
}

#[test]
fn absent_and_explicit_fill_order_one_preserve_output() {
    for le in [true, false] {
        for (compression, predictor) in COMBINATIONS {
            let base = Fixture {le, compression, predictor, ..Default::default()};
            let explicit = Fixture {extras:vec![short(266, &[1], le)], ..base.clone()};
            save_case(&format!("valid-{le}-{compression}-{predictor}-absent"), &make(&base));
            save_case(&format!("valid-{le}-{compression}-{predictor}-one"), &make(&explicit));
            assert_eq!(output(&make(&base)), output(&make(&explicit)), "le={le}, compression={compression}, predictor={predictor}");
        }
    }
}

#[test]
fn unsupported_fill_order_values_are_rejected() {
    for le in [true, false] {
        for (compression, predictor) in COMBINATIONS {
            for value in [0, 2, 3, u16::MAX] {
                let bytes = make(&Fixture {le, compression, predictor, extras:vec![short(266, &[value], le)], ..Default::default()});
                save_case(&format!("invalid-{le}-{compression}-{predictor}-value-{value}"), &bytes);
                reject(&bytes, &format!("le={le}, compression={compression}, predictor={predictor}, value={value}"));
            }
        }
    }
}

#[test]
fn fill_order_requires_one_short_value() {
    for le in [true, false] {
        for tag in [long(266, &[1], le), short(266, &[1,1], le),
            Tag {id:266, typ:1, count:1, data:vec![1]}] {
            let name = format!("invalid-{le}-type-{}-count-{}", tag.typ, tag.count);
            let bytes = make(&Fixture {le, extras:vec![tag], ..Default::default()});
            save_case(&name, &bytes);
            reject(&bytes, "invalid type/count");
        }
    }
}

#[test]
fn reversed_bit_payload_is_rejected_and_normal_input_recovers() {
    for le in [true, false] {
        let base = make(&Fixture {le, w:4, h:4, rows:4, ..Default::default()});
        let normal = output(&base);
        let mut reversed = make(&Fixture {le, w:4, h:4, rows:4, extras:vec![short(266, &[2], le)], ..Default::default()});
        // The procedural single strip is the last width*height*3*2 bytes.
        let start = reversed.len() - 4*4*3*2;
        for byte in &mut reversed[start..] { *byte = byte.reverse_bits(); }
        save_case(&format!("invalid-{le}-reversed-payload"), &reversed);
        if let Ok(p) = LightCraftPhoto::new(&reversed) {
            let wrong = p.export_png16(SETTINGS, 96, 64).unwrap();
            assert_ne!(wrong, normal, "the fixture must reveal ignored bit order");
            if let Some(root) = result_dir() {
                let name = format!("fill-order-2-{}.tif", if le { "le" } else { "be" });
                fixture_output::write_new(&root.join(name), &reversed).unwrap();
                fixture_output::write_new(&root.join("expected.png"), &normal).unwrap();
                fixture_output::write_new(&root.join("incorrect.png"), &wrong).unwrap();
            }
            panic!("FillOrder=2 bit-reversed payload was accepted with different pixels; le={le}");
        }
        reject(&reversed, "bit-reversed payload");
        assert_eq!(output(&base), normal);
    }
}
