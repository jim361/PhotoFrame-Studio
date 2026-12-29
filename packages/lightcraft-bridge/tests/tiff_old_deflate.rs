#[path = "support/tiff_fixture.rs"]
mod fixture;

use fixture::*;
use lightcraft_codecs::{NamedSpace, icc};
use photoframe_lightcraft_bridge::LightCraftPhoto;
use std::io::Cursor;

fn settings() -> String {
    serde_json::json!({
        "format": "photoframe-lightcraft", "version": 2,
        "revision": "ae7ac42a109e3a18481c916d55516ed60535e49f",
        "process": 2, "controls": {}
    }).to_string()
}

fn small() -> Fixture {
    Fixture { w: 13, h: 9, rows: 4, compression: 32946, ..Default::default() }
}

#[test]
fn legacy_deflate_preserves_rgb16_orientation_and_icc() {
    for le in [true, false] {
        for orientation in 1..=8 {
            for predictor in [1, 2] {
                for space in [None, Some(NamedSpace::Srgb), Some(NamedSpace::DisplayP3)] {
                    let f = Fixture {
                        le, orientation, predictor, icc: space.map(icc::write_named),
                        extras: vec![ascii(305, "PhotoFrame synthetic scanner structure")],
                        ..small()
                    };
                    let bytes = make(&f);
                    let before = bytes.clone();
                    let reference_bytes = make(&Fixture { compression: 8, ..f });
                    let reference = LightCraftPhoto::new(&reference_bytes).unwrap();
                    let photo = LightCraftPhoto::new(&bytes).unwrap();
                    let (w, h) = if orientation >= 5 { (9, 13) } else { (13, 9) };
                    assert_eq!((photo.width(), photo.height(), photo.source_width(), photo.source_height()), (w, h, 13, 9));
                    assert_eq!(photo.exif_orientation(), orientation);
                    assert_eq!(photo.bit_depth(), 16);
                    assert_eq!(photo.color_origin(), reference.color_origin());
                    assert_eq!(photo.color_space(), reference.color_space());

                    let mut decoder = tiff::decoder::Decoder::new(Cursor::new(&bytes)).unwrap();
                    let tiff::decoder::DecodingResult::U16(samples) = decoder.read_image().unwrap() else { panic!("not U16") };
                    let expected: Vec<u16> = (0..9).flat_map(|y| (0..13).flat_map(move |x| code(x, y))).collect();
                    assert_eq!(samples, expected);
                    assert_eq!(photo.render_settings(&settings(), w, h).unwrap().take_rgba(), reference.render_settings(&settings(), w, h).unwrap().take_rgba());
                    assert_eq!(photo.export_png16(&settings(), w, h).unwrap(), reference.export_png16(&settings(), w, h).unwrap());
                    assert_eq!(bytes, before);
                }
            }
        }
    }
}

fn reject(bytes: &[u8], message: &str, good: &[u8]) {
    let before = bytes.to_vec();
    let photo = LightCraftPhoto::new(good).unwrap();
    let expected = photo.export_png16(&settings(), 13, 9).unwrap();
    let error = LightCraftPhoto::new(bytes).err().expect("unexpected acceptance");
    assert!(error.contains(message), "{message}: {error}");
    assert_eq!(bytes, before);
    assert_eq!(photo.export_png16(&settings(), 13, 9).unwrap(), expected);
    assert_eq!(LightCraftPhoto::new(good).unwrap().export_png16(&settings(), 13, 9).unwrap(), expected);
}

#[test]
fn legacy_deflate_does_not_relax_structure_or_recovery() {
    let good = make(&small());
    for (tag, value, message) in [
        (317, 3, "압축 방식"), (284, 2, "채널이 분리"), (266, 2, "비트 순서"),
        (274, 9, "방향"), (256, 0, "치수"), (256, 1_333_334, "1,200만"),
    ] {
        let mut bytes = if tag == 266 {
            make(&Fixture { extras: vec![short(266, &[1], true)], ..small() })
        } else { good.clone() };
        set_scalar(&mut bytes, tag, value);
        reject(&bytes, message, &good);
    }
    for (tag, message) in [(330, "하위 이미지"), (34665, "촬영정보"), (34853, "촬영정보"),
        (50706, "RAW"), (338, "alpha"), (322, "타일"), (301, "대체 색")] {
        reject(&make(&Fixture { extras: vec![long(tag, &[1], true)], ..small() }), message, &good);
    }
    reject(&good[..27], "범위", &good);
    reject(&good[..good.len() - 1], "범위", &good);
    let mut bytes = good.clone();
    let table_end = 10 + u16::from_le_bytes(bytes[8..10].try_into().unwrap()) as usize * 12;
    bytes[table_end..table_end + 4].copy_from_slice(&8u32.to_le_bytes());
    reject(&bytes, "여러 이미지", &good);

    let p = entry(&good, 273);
    let offsets = u32::from_le_bytes(good[p + 8..p + 12].try_into().unwrap()) as usize;
    let first = u32::from_le_bytes(good[offsets..offsets + 4].try_into().unwrap()) as usize;
    let mut bytes = good.clone();
    bytes[first..first + 6].fill(0);
    reject(&bytes, "디코드 실패", &good);
    let mut bytes = good.clone();
    bytes[offsets..offsets + 4].copy_from_slice(&8u32.to_le_bytes());
    reject(&bytes, "겹칩니다", &good);
    let mut bytes = good.clone();
    bytes[offsets + 4..offsets + 8].copy_from_slice(&(first as u32).to_le_bytes());
    reject(&bytes, "겹칩니다", &good);
}

#[test]
fn legacy_deflate_requires_declared_icc_and_keeps_byte_limit() {
    let good = make(&small());
    let tagged = make(&Fixture { icc: Some(icc::write_named(NamedSpace::Srgb)), ..small() });
    let p = entry(&tagged, 34675);
    for fault in 0..4 {
        let mut bytes = tagged.clone();
        let message = match fault {
            0 => { bytes[p + 2..p + 4].copy_from_slice(&11u16.to_le_bytes()); "ICC" }
            1 => { bytes[p + 8..p + 12].copy_from_slice(&u32::MAX.to_le_bytes()); "범위" }
            2 => { bytes[p + 4..p + 8].fill(0); "개수" }
            _ => {
                let start = u32::from_le_bytes(bytes[p + 8..p + 12].try_into().unwrap()) as usize;
                bytes[start..start + 16].fill(0);
                "ICC"
            }
        };
        reject(&bytes, message, &good);
    }
    let mut padded = good.clone();
    padded.resize(20 * 1024 * 1024, 0);
    assert_eq!(LightCraftPhoto::new(&padded).unwrap().export_png16(&settings(), 13, 9).unwrap(), LightCraftPhoto::new(&good).unwrap().export_png16(&settings(), 13, 9).unwrap());
    padded.push(0);
    reject(&padded, "20 MiB", &good);
}
