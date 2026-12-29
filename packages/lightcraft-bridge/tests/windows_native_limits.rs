#![cfg(all(target_os = "windows", target_arch = "x86_64"))]

use lightcraft_codecs::{EncodeImage, EncodeMeta, Samples, encode_png, read_header};
use photoframe_lightcraft_bridge::{LightCraftPhoto, WINDOWS_NATIVE_MAX_PHOTO_EDGE};
use std::io::Cursor;

const RECIPE: &str = r#"{"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{"light.exposure":0.25}}"#;

fn opaque_png(width: u32, height: u32, rgb: &[u8]) -> Vec<u8> {
    encode_png(
        &EncodeImage::new(width, height, 3, Samples::U8(rgb)),
        &EncodeMeta::default(),
    )
    .unwrap()
}

#[test]
fn native_allows_the_new_output_edge_and_opens_wider_legacy_sources() {
    let edge = WINDOWS_NATIVE_MAX_PHOTO_EDGE;
    let source = opaque_png(edge, 1, &[48, 104, 170].repeat(edge as usize));
    let photo = LightCraftPhoto::new_windows_native(&source).unwrap();
    let raw = photo.export_rgb16(RECIPE, edge, "").unwrap();
    assert_eq!((raw.width(), raw.height()), (edge, 1));
    assert!(photo.export_rgb16(RECIPE, edge + 1, "").is_err());
    assert!(LightCraftPhoto::new(&source).unwrap().export_rgb16(RECIPE, edge, "").is_err());

    let wider = opaque_png(edge + 1, 1, &[48, 104, 170].repeat(edge as usize + 1));
    let legacy = LightCraftPhoto::new_windows_native(&wider).unwrap();
    assert_eq!(legacy.width(), edge + 1);
    assert!(legacy.export_png16_original(RECIPE).is_err());
    assert_eq!(legacy.export_rgb16(RECIPE, 2048, "").unwrap().width(), 2048);
}

#[test]
#[ignore = "64MP synthetic decode and encode exercise for a Windows release build"]
fn native_64mp_jpeg_and_png_keep_dimensions_and_rgb16_precision() {
    const SIDE: u32 = 8_000;
    const PIXELS: usize = 64_000_000;
    let rgb = [48, 104, 170].repeat(PIXELS);

    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 90)
        .encode(&rgb, SIDE as u16, SIDE as u16, jpeg_encoder::ColorType::Rgb)
        .unwrap();
    let png = opaque_png(SIDE, SIDE, &rgb);
    drop(rgb);

    let photo = LightCraftPhoto::new_windows_native(&jpeg).unwrap();
    assert_eq!((photo.width(), photo.height()), (SIDE, SIDE));
    drop(jpeg);
    let mut frame = photo.render_settings(RECIPE, SIDE, SIDE).unwrap();
    assert_eq!((frame.width(), frame.height()), (SIDE, SIDE));
    assert_eq!(frame.take_rgba().len(), PIXELS * 4);
    let encoded = photo.export_jpeg_original(RECIPE).unwrap().take_bytes();
    let header = read_header(&encoded).unwrap();
    assert_eq!((header.width, header.height), (SIDE, SIDE));
    drop(photo);
    drop(encoded);

    let photo = LightCraftPhoto::new_windows_native(&png).unwrap();
    assert_eq!((photo.width(), photo.height()), (SIDE, SIDE));
    drop(png);
    let mut raw = photo.export_rgb16(RECIPE, WINDOWS_NATIVE_MAX_PHOTO_EDGE, "").unwrap();
    assert_eq!((raw.width(), raw.height()), (SIDE, SIDE));
    let samples = raw.take_samples();
    assert_eq!(samples.len() * size_of::<u16>(), 384_000_000);
    let first_pixel: [u16; 3] = samples[..3].try_into().unwrap();
    assert!(first_pixel.iter().any(|code| code % 257 != 0));
    drop(samples);

    let png = photo.export_encoded_look(RECIPE, r#"{"format":"png16","maxEdge":12288}"#, "")
        .unwrap().take_bytes();
    let tiff = photo.export_encoded_look(RECIPE, r#"{"format":"tiff16","maxEdge":12288}"#, "")
        .unwrap().take_bytes();
    drop(photo);

    let mut decoder = png::Decoder::new(Cursor::new(png)).read_info().unwrap();
    assert_eq!(decoder.info().bit_depth, png::BitDepth::Sixteen);
    assert_eq!(decoder.info().color_type, png::ColorType::Rgb);
    assert_eq!((decoder.info().width, decoder.info().height), (SIDE, SIDE));
    let row = decoder.next_row().unwrap().unwrap();
    assert!(row.data()[..6].chunks_exact(2)
        .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
        .eq(first_pixel));

    let mut limits = tiff::decoder::Limits::default();
    limits.decoding_buffer_size = PIXELS * 6;
    limits.intermediate_buffer_size = limits.decoding_buffer_size;
    let mut decoder = tiff::decoder::Decoder::new(Cursor::new(tiff)).unwrap().with_limits(limits);
    assert_eq!(decoder.dimensions().unwrap(), (SIDE, SIDE));
    let tiff::decoder::DecodingResult::U16(samples) = decoder.read_image().unwrap() else {
        panic!("expected TIFF RGB16 samples");
    };
    assert_eq!(samples.len(), PIXELS * 3);
    assert_eq!(&samples[..3], &first_pixel);
}
