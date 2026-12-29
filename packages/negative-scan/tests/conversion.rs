use std::fs::{self, File};
use std::io::BufReader;
use std::path::Path;

use photoframe_negative_scan::{Calibration, convert_linear_srgb};
use tiff::encoder::{TiffEncoder, colortype};
use tiff::tags::Tag;

fn rgb16(path: &Path, pixels: &[[u16; 3]]) {
    TiffEncoder::new(File::create(path).unwrap())
        .unwrap()
        .write_image::<colortype::RGB16>(pixels.len() as u32, 1, pixels.as_flattened())
        .unwrap();
}

#[test]
fn neutral_density_ramp_is_monotonic_and_matches_reference() {
    let dir = tempfile::tempdir().unwrap();
    let scan = dir.path().join("scan.tif");
    let positive = dir.path().join("positive.png");
    let base = [61_000, 40_000, 25_000];
    let dense = [1_200, 950, 750];
    let codes: Vec<[u16; 3]> = std::iter::once([u16::MAX; 3])
        .chain((0..=1024).map(|step| {
            std::array::from_fn(|c| {
                let base = f64::from(base[c]);
                let dense = f64::from(dense[c]);
                (base * (dense / base).powf(f64::from(step) / 1024.0)).round() as u16
            })
        }))
        .chain(std::iter::once([0; 3]))
        .collect();
    rgb16(&scan, &codes);
    let original = fs::read(&scan).unwrap();
    let calibration = Calibration::new(base, dense).unwrap();
    assert_eq!(
        convert_linear_srgb(&scan, &positive, &calibration).unwrap(),
        (1027, 1)
    );
    assert_eq!(fs::read(&scan).unwrap(), original);

    let mut reader = png::Decoder::new(BufReader::new(File::open(&positive).unwrap()))
        .read_info()
        .unwrap();
    assert!(reader.info().srgb.is_some());
    let mut data = vec![0; reader.output_buffer_size().unwrap()];
    let frame = reader.next_frame(&mut data).unwrap();
    assert_eq!(frame.color_type, png::ColorType::Rgb);
    assert_eq!(frame.bit_depth, png::BitDepth::Sixteen);
    let neutral_ratio = (0..3)
        .map(|c| f64::from(base[c]) / f64::from(dense[c]))
        .product::<f64>()
        .cbrt();
    let mut max_reference_error = 0.0_f64;
    let mut max_channel_span = 0;
    let mut prior = [0; 3];
    let mut clamped = 0;
    for (index, (rgb, input)) in data.chunks_exact(6).zip(&codes).enumerate() {
        let actual =
            std::array::from_fn::<_, 3, _>(|c| u16::from_be_bytes([rgb[c * 2], rgb[c * 2 + 1]]));
        for c in 0..3 {
            if index < 2 {
                assert_eq!(actual[c], 0);
            }
            if index >= codes.len() - 2 {
                assert_eq!(actual[c], u16::MAX);
            }
            if actual[c] == 0 || actual[c] == u16::MAX {
                clamped += 1;
            }
            assert!(actual[c] >= prior[c]);
            let input_log = f64::from(input[c].max(1)).log10();
            let light = f64::from(base[c]).log10();
            let dark = f64::from(dense[c]).log10();
            let density = ((light - input_log) / (light - dark)).clamp(0.0, 1.0);
            let expected_linear = (neutral_ratio.powf(density) - 1.0) / (neutral_ratio - 1.0);
            let code = f64::from(actual[c]) / 65_535.0;
            let actual_linear = if code <= 0.04045 {
                code / 12.92
            } else {
                ((code + 0.055) / 1.055).powf(2.4)
            };
            max_reference_error = max_reference_error.max((actual_linear - expected_linear).abs());
            if (1..codes.len() - 1).contains(&index) {
                let intended = f64::from((index - 1) as u32) / 1024.0;
                let quantized = f64::from(input[c]);
                let density_bound = |scanner_code: f64| {
                    ((light - scanner_code.log10()) / (light - dark)).clamp(0.0, 1.0)
                };
                assert!(intended >= density_bound(quantized + 0.5) - f64::EPSILON);
                assert!(intended <= density_bound(quantized - 0.5) + f64::EPSILON);
            }
        }
        max_channel_span =
            max_channel_span.max(actual.iter().max().unwrap() - actual.iter().min().unwrap());
        prior = actual;
    }
    // Rounded sRGB values have half an LSB of error, scaled by the decoder's maximum slope.
    assert!(max_reference_error <= 1.2 / 65_535.0);
    assert_eq!(clamped, 12);
    println!(
        "ramp_pixels={} max_linear_error_in_16bit_steps={:.8} max_srgb16_channel_span={} clipped_channels={}",
        codes.len(),
        max_reference_error * 65_535.0,
        max_channel_span,
        clamped,
    );
}

#[test]
fn invalid_calibration_and_existing_output_are_rejected() {
    assert!(Calibration::new([50; 3], [0, 1, 1]).is_err());
    assert!(Calibration::new([50; 3], [50; 3]).is_err());
    assert!(Calibration::new([50; 3], [49, 51, 49]).is_err());
    let dir = tempfile::tempdir().unwrap();
    let scan = dir.path().join("scan.tif");
    let positive = dir.path().join("positive.png");
    rgb16(&scan, &[[25; 3]]);
    fs::write(&positive, b"existing").unwrap();
    let calibration = Calibration::new([50; 3], [10; 3]).unwrap();
    assert!(convert_linear_srgb(&scan, &positive, &calibration).is_err());
    assert_eq!(fs::read(&positive).unwrap(), b"existing");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
fn rejects_wrong_transfer_tags_orientation_depth_and_multiple_images() {
    let dir = tempfile::tempdir().unwrap();
    let scan = dir.path().join("scan.tif");
    let positive = dir.path().join("positive.png");
    let calibration = Calibration::new([50; 3], [10; 3]).unwrap();
    for (tag, value) in [
        (Tag::Orientation, 6),
        (Tag::IccProfile, 1),
        (Tag::Unknown(301), 1),
        (Tag::Unknown(50706), 1),
    ] {
        {
            let mut enc = TiffEncoder::new(File::create(&scan).unwrap()).unwrap();
            let mut out = enc.new_image::<colortype::RGB16>(1, 1).unwrap();
            out.encoder().write_tag(tag, value as u16).unwrap();
            out.write_data(&[25; 3]).unwrap();
        }
        assert!(
            convert_linear_srgb(&scan, &positive, &calibration).is_err(),
            "{tag:?}"
        );
        assert!(!positive.exists());
    }

    let mut enc = TiffEncoder::new(File::create(&scan).unwrap()).unwrap();
    enc.write_image::<colortype::RGB8>(1, 1, &[25; 3]).unwrap();
    drop(enc);
    assert!(convert_linear_srgb(&scan, &positive, &calibration).is_err());

    let mut enc = TiffEncoder::new(File::create(&scan).unwrap()).unwrap();
    enc.write_image::<colortype::RGB16>(1, 1, &[25; 3]).unwrap();
    enc.write_image::<colortype::RGB16>(1, 1, &[25; 3]).unwrap();
    drop(enc);
    assert!(convert_linear_srgb(&scan, &positive, &calibration).is_err());
    assert!(!positive.exists());
}
