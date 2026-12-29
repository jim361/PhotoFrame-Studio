use lightcraft_codecs::{ChromaSubsampling, EncodeImage, EncodeMeta, NamedSpace, Samples, encode_jpeg, icc};
use photoframe_lightcraft_bridge::{ExternalLut, LightCraftPhoto};
use std::{io::Cursor, path::PathBuf};

const RECIPE: &str = r#"{"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{}}"#;
const JPEG: &str = r#"{"format":"jpeg","maxEdge":64,"quality":91}"#;

fn constant_cube() -> ExternalLut {
    ExternalLut::new(&format!("LUT_3D_SIZE 2\n{}", "1 0 0.5\n".repeat(8))).unwrap()
}

fn png_sample() -> Vec<u8> {
    let rgb = [31, 73, 214, 177, 96, 13];
    lightcraft_codecs::encode_png(&EncodeImage::new(2, 1, 3, Samples::U8(&rgb)), &EncodeMeta::default()).unwrap()
}

fn blended(input: u16, target: f64, strength: u8) -> u16 {
    (f64::from(input) + (target - f64::from(input)) * (f64::from(strength) / 100.0)).round() as u16
}

fn check_outputs(photo: &LightCraftPhoto, lut: &ExternalLut, strength: u8) {
    let frame = || photo.render_settings(RECIPE, 64, 64).unwrap();
    let mut expected_rgba = frame().take_rgba();
    for pixel in expected_rgba.chunks_exact_mut(4) {
        for (code, target) in pixel[..3].iter_mut().zip([255.0, 0.0, 127.5]) {
            *code = blended((*code).into(), target, strength) as u8;
        }
    }
    let mut preview = frame();
    preview.apply_external_look(lut, strength).unwrap();
    assert_eq!(preview.take_rgba(), expected_rgba);

    let profile = icc::write_named(NamedSpace::Srgb);
    let meta = EncodeMeta { icc: Some(&profile), ..Default::default() };
    let image = EncodeImage::new(preview.width(), preview.height(), 4, Samples::U8(&expected_rgba));
    let expected_jpeg = encode_jpeg(&image, 91, ChromaSubsampling::S444, &meta).unwrap();
    assert_eq!(photo.export_encoded_external(RECIPE, JPEG, lut, strength).unwrap().take_bytes(), expected_jpeg);

    let mut expected_rgb16 = photo.export_rgb16(RECIPE, 64, "").unwrap().take_samples();
    for pixel in expected_rgb16.chunks_exact_mut(3) {
        for (code, target) in pixel.iter_mut().zip([65535.0, 0.0, 32767.5]) {
            *code = blended(*code, target, strength);
        }
    }
    let samples = photo.export_rgb16_external(RECIPE, 64, lut, strength).unwrap().take_samples();
    assert_eq!(samples, expected_rgb16);
    let options = r#"{"format":"png16","maxEdge":64}"#;
    let encoded = photo.export_encoded_external(RECIPE, options, lut, strength).unwrap().take_bytes();
    let mut reader = png::Decoder::new(Cursor::new(encoded)).read_info().unwrap();
    assert_eq!(reader.info().icc_profile.as_deref(), Some(profile.as_slice()));
    let mut bytes = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut bytes).unwrap();
    assert_eq!((info.color_type, info.bit_depth), (png::ColorType::Rgb, png::BitDepth::Sixteen));
    assert!(bytes[..info.buffer_size()].chunks_exact(2)
        .map(|b| u16::from_be_bytes([b[0], b[1]])).eq(expected_rgb16));
}

#[test]
fn imported_cube_is_reusable_in_preview_jpeg_and_rgb16() {
    let photo = LightCraftPhoto::new(&png_sample()).unwrap();
    let lut = constant_cube();
    for strength in [0, 37, 100] {
        check_outputs(&photo, &lut, strength);
    }
    assert!(ExternalLut::new("LUT_3D_SIZE 2\n1 0 0").is_err());
    let mut preview = photo.render_settings(RECIPE, 64, 64).unwrap();
    let original = preview.sample_rgba(2);
    assert!(preview.apply_external_look(&lut, 101).is_err());
    assert_eq!(preview.take_rgba(), original);
    assert!(photo.export_encoded_external(RECIPE, JPEG, &lut, 101).is_err());
    assert!(photo.export_rgb16_external(RECIPE, 64, &lut, 101).is_err());
}

#[test]
fn oversized_png_dimensions_are_rejected_before_decoding_pixels() {
    for (width, height) in [(6000u32, 4001u32), (8193, 2000), (2000, 8193)] {
        let mut bytes = png_sample();
        bytes[16..20].copy_from_slice(&width.to_be_bytes());
        bytes[20..24].copy_from_slice(&height.to_be_bytes());
        let crc = crc32fast::hash(&bytes[12..29]);
        bytes[29..33].copy_from_slice(&crc.to_be_bytes());
        let error = LightCraftPhoto::new(&bytes).err().expect("oversized PNG accepted");
        assert!(error.contains("2,400만"), "{error}");
    }
}

#[test]
fn a_wide_legacy_png_still_opens_and_renders_at_preview_size() {
    let (width, height) = (9_000u32, 16u32);
    let rgb = [63, 127, 191].repeat((width * height) as usize);
    let source = lightcraft_codecs::encode_png(
        &EncodeImage::new(width, height, 3, Samples::U8(&rgb)), &EncodeMeta::default(),
    ).unwrap();
    let photo = LightCraftPhoto::new(&source).unwrap();
    assert_eq!((photo.width(), photo.height()), (9000, 16));
    let frame = photo.render_settings(RECIPE, 1280, 1280).unwrap();
    assert_eq!(frame.width(), 1280);
}

#[test]
#[ignore = "requires the local SPEC-4 photo24.jpg and photo24.png"]
fn real_24mp_jpeg_and_opaque_png_render_the_imported_cube() {
    let directory = PathBuf::from(std::env::var_os("PHOTOFRAME_SPEC4_PHOTOS").expect("SPEC-4 photo directory"));
    let lut = constant_cube();
    for name in ["photo24.jpg", "photo24.png"] {
        let bytes = std::fs::read(directory.join(name)).unwrap();
        let photo = LightCraftPhoto::new(&bytes).unwrap();
        assert_eq!((photo.source_width(), photo.source_height()), (6000, 4000), "{name}");
        check_outputs(&photo, &lut, 37);
    }
}

#[test]
#[ignore = "requires the Windows x64 native target and work/qa/original-12mp.png"]
fn legacy_12mp_gold_keep_rgb16_and_bound_the_dithered_preview() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../work/qa/original-12mp.png");
    let bytes = std::fs::read(path).unwrap();
    // Frozen SPEC-3 native bridge in work/spec3-cap-20261203/strip, same target and recipe.
    assert_eq!(crc32fast::hash(&bytes), 955455556);
    let photo = LightCraftPhoto::new(&bytes).unwrap();
    assert_eq!((photo.width(), photo.height()), (4000, 3000));
    let gold = r#"{"id":"kodak-gold-200-e7022-v1","strength":37}"#;
    let mut frame = photo.render_settings(RECIPE, 64, 64).unwrap();
    frame.apply_look(gold).unwrap();
    // Studio 0.1.81 used rounding. LightCraft 0.24 uses ordered Bayer dithering for 8-bit
    // previews (finish.rs), but the output samples must still match the pre-SPEC-4 reference.
    // The reference is generated only from the pinned 0.18 renderer by tools/compare-legacy-gold.mjs.
    let old = include_bytes!("support/gold-018.rgba");
    assert_eq!(crc32fast::hash(old), 947056974);
    let rgba = frame.take_rgba();
    assert_eq!(crc32fast::hash(&rgba), 3835774321);
    assert_eq!(old.len(), rgba.len());
    for (channel, (&a, &b)) in old.iter().zip(&rgba).enumerate() {
        assert!(a.abs_diff(b) <= 1, "8-bit sample {channel} changed by more than one step");
        if channel % 4 == 3 { assert_eq!(a, b, "alpha changed at {channel}"); }
    }
    let samples = photo.export_rgb16(RECIPE, 64, gold).unwrap().take_samples();
    let le: Vec<_> = samples.into_iter().flat_map(u16::to_le_bytes).collect();
    assert_eq!(crc32fast::hash(&le), 120814622);
}
