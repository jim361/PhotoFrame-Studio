#[path = "support/fixture_output.rs"]
mod fixture_output;

use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use photoframe_lightcraft_bridge::LightCraftPhoto;

fn png_bytes(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(rgba).unwrap();
    }
    bytes
}

fn jpeg_bytes(width: u32, height: u32, rgb: &[u8]) -> Vec<u8> {
    let mut output = Cursor::new(Vec::new());
    JpegEncoder::new_with_quality(&mut output, 100)
        .encode(rgb, width, height, image::ExtendedColorType::Rgb8).unwrap();
    output.into_inner()
}

fn with_orientation(bytes: &[u8], orientation: u16) -> Vec<u8> {
    // One little-endian TIFF IFD: Orientation SHORT/count=1, with no next IFD.
    let mut tiff = b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
    tiff.extend_from_slice(&orientation.to_le_bytes());
    tiff.extend_from_slice(&[0; 6]);
    if bytes.starts_with(&[0xff, 0xd8]) {
        let mut out = bytes[..2].to_vec();
        out.extend_from_slice(&[0xff, 0xe1]);
        out.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
        out.extend_from_slice(b"Exif\0\0");
        out.extend_from_slice(&tiff);
        out.extend_from_slice(&bytes[2..]);
        return out;
    }
    let mut chunk = b"eXIf".to_vec();
    chunk.extend_from_slice(&tiff);
    let checksum = crc32fast::hash(&chunk);
    let mut out = bytes[..33].to_vec();
    out.extend_from_slice(&(tiff.len() as u32).to_be_bytes());
    out.extend_from_slice(&chunk);
    out.extend_from_slice(&checksum.to_be_bytes());
    out.extend_from_slice(&bytes[33..]);
    out
}

fn fixture(name: &str, bytes: &[u8]) {
    if let Some(root) = fixture_output::fixture_dir(std::env::var_os("BRIDGE_PROOF_FIXTURE_DIR"))
        .expect("BRIDGE_PROOF_FIXTURE_DIR")
    {
        fixture_output::write_new(&root.join(name), bytes).unwrap();
    }
}

fn render(photo: &LightCraftPhoto, exposure: f64) -> Vec<u8> {
    let mut frame = photo.render(exposure, photo.width(), photo.height()).unwrap();
    assert_eq!((frame.width(), frame.height()), (photo.width(), photo.height()));
    let bytes = frame.take_rgba();
    assert!(frame.take_rgba().is_empty());
    bytes
}

#[test]
fn opaque_png_and_jpeg_keep_original_bytes_and_render_exposure_zero_plus_one() {
    let rgba = [64, 64, 64, 255].repeat(24);
    let png = png_bytes(6, 4, &rgba);
    let jpeg = jpeg_bytes(6, 4, &[64, 64, 64].repeat(24));
    for (name, bytes) in [("opaque.png", png), ("opaque.jpg", jpeg)] {
        fixture(name, &bytes);
        let before = bytes.clone();
        let photo = LightCraftPhoto::new(&bytes).unwrap();
        assert_eq!((photo.source_width(), photo.source_height()), (6, 4));
        let zero = render(&photo, 0.0);
        let plus = render(&photo, 1.0);
        assert_eq!(bytes, before, "original bytes mutated");
        for (a, b) in zero.chunks_exact(4).zip(plus.chunks_exact(4)) {
            assert!((i16::from(a[0]) - 64).abs() <= 2, "zero EV: {a:?}");
            // sRGB decode(64/255) * 2, then sRGB encode, is approximately byte 90.
            assert!((i16::from(b[0]) - 90).abs() <= 2, "+1 EV: {b:?}");
            assert!(b[0] > a[0]);
            assert_eq!(a[3], 255); assert_eq!(b[3], 255);
        }
        assert_eq!(zero, render(&photo, 0.0), "cached exposure changes must be reversible");
        assert!(photo.cache_bytes() > 0);
        photo.clear_cache();
        assert_eq!(photo.cache_bytes(), 0);
        assert_eq!(zero, render(&photo, 0.0));
    }
}

#[test]
fn one_nonopaque_sample_rejects_before_working_space_flattening() {
    for alpha in [0, 254] {
        let mut rgba = [80, 100, 120, 255].repeat(24);
        rgba[4 * 13 + 3] = alpha;
        let bytes = png_bytes(6, 4, &rgba);
        let before = bytes.clone();
        fixture(&format!("transparent-{alpha}.png"), &bytes);
        let error = LightCraftPhoto::new(&bytes).err().unwrap();
        assert!(error.contains("투명"), "{error}");
        assert_eq!(bytes, before);
    }
}

#[test]
fn all_eight_exif_orientations_apply_once_and_keep_original_metadata() {
    let rgba: Vec<u8> = [30, 60, 90, 120, 150, 180].into_iter().flat_map(|v| [v, v, v, 255]).collect();
    let orders = [
        [0, 1, 2, 3, 4, 5], [2, 1, 0, 5, 4, 3], [5, 4, 3, 2, 1, 0], [3, 4, 5, 0, 1, 2],
        [0, 3, 1, 4, 2, 5], [3, 0, 4, 1, 5, 2], [5, 2, 4, 1, 3, 0], [2, 5, 1, 4, 0, 3],
    ];
    let rgb: Vec<u8> = rgba.chunks_exact(4).flat_map(|p| p[..3].iter().copied()).collect();
    for (extension, source) in [("png", png_bytes(3, 2, &rgba)), ("jpg", jpeg_bytes(3, 2, &rgb))] {
      let baseline = render(&LightCraftPhoto::new(&source).unwrap(), 0.0);
      for (i, order) in orders.iter().enumerate() {
        let orientation = (i + 1) as u16;
        let bytes = with_orientation(&source, orientation);
        fixture(&format!("orientation-{orientation}.{extension}"), &bytes);
        let photo = LightCraftPhoto::new(&bytes).unwrap();
        assert_eq!(photo.exif_orientation(), orientation);
        assert_eq!((photo.source_width(), photo.source_height()), (3, 2));
        assert_eq!((photo.width(), photo.height()), if orientation >= 5 { (2, 3) } else { (3, 2) });
        let result = render(&photo, 0.0);
        for (p, source) in result.chunks_exact(4).zip(order) {
            for c in 0..4 { assert!((i16::from(p[c]) - i16::from(baseline[source * 4 + c])).abs() <= 1); }
        }
      }
    }
}

#[test]
fn invalid_inputs_and_requests_reject_without_poisoning_a_valid_photo() {
    assert!(LightCraftPhoto::new(b"invalid").is_err());
    assert!(LightCraftPhoto::new(b"\x89PNG\r\n\x1a\n").is_err());
    let bytes = png_bytes(1, 1, &[64, 64, 64, 255]);
    let photo = LightCraftPhoto::new(&bytes).unwrap();
    let baseline = render(&photo, 0.0);
    for exposure in [f64::NAN, f64::INFINITY, -5.01, 5.01] {
        assert!(photo.render(exposure, 1, 1).is_err());
    }
    for (w, h) in [(0, 1), (1, 0), (4097, 1), (4096, 4096), (u32::MAX, u32::MAX)] {
        assert!(photo.render(0.0, w, h).is_err());
    }
    assert_eq!(baseline, render(&photo, 0.0));
}
