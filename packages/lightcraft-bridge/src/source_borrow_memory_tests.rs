use std::sync::Arc;
use super::render_deep;

use lightcraft_develop::{DevelopSettings, RedEye, Spot, SpotMode, WbMode};
use lightcraft_geom::{Orientation, Point, Rect};
use lightcraft_pipeline::{
    DeepImage, DeepSamples, OutputDepth, PixelWindow, Quality, RenderRequest, Rendered, SourceInfo,
    StageCache, render, render_cached,
};
use lightcraft_pipeline::geometry::Frame;
use lightcraft_raster::Rgb32f;
use lightcraft_raster::resample::{Filter, resize};
use serde_json::json;

const W: usize = 96;
const H: usize = 64;
const DEPTHS: [OutputDepth; 4] = [
    OutputDepth::U8, OutputDepth::U16, OutputDepth::F32Linear, OutputDepth::F32Hdr,
];

#[test]
fn large_photo_row_prefilter_preserves_mitchell_bits() {
    let src = Rgb32f::from_fn(4001, 3000, |x, y| [
        ((x * 71 + y * 38) % 257) as f32 / 31.0 - 2.0,
        ((x * 37 + y * 17) % 257) as f32 / 100.0,
        if (x ^ y) & 1 == 0 { -0.0 } else { 1.0 },
    ]);
    let frame = Frame::new(src.width, src.height, &DevelopSettings::default(), true);
    for (width, height) in [(2049, 1536), (4, 3)] {
        assert_eq!(frame.sample_plan(src.width, src.height, width, height).prefilter, Some((width, height)));
        let actual = frame.sample(&src, width, height);
        let expected = resize(&src, width, height, Filter::Mitchell);
        assert_eq!((actual.width, actual.height), (expected.width, expected.height));
        assert!(actual.data.iter().zip(expected.data).all(|(a, b)| a.map(f32::to_bits) == b.map(f32::to_bits)));
    }
}

fn source() -> Rgb32f {
    let mut img = Rgb32f::new(W, H);
    for (i, pixel) in img.data.iter_mut().enumerate() {
        let (x, y) = (i % W, i / W);
        let noise = ((x * 17 + y * 29) % 19) as f32 * 0.006;
        *pixel = [0.08 + x as f32 * 0.012 + noise, 0.09 + y as f32 * 0.009, 0.13 + noise];
    }
    img.data[0] = [0.0, f32::from_bits(1), f32::MIN_POSITIVE];
    img
}

fn assert_deep(actual: &DeepImage, expected: &DeepImage, case: &str) {
    assert_eq!(
        (actual.width, actual.height, actual.space),
        (expected.width, expected.height, expected.space),
        "{case}",
    );
    match (&actual.samples, &expected.samples) {
        (DeepSamples::U16(a), DeepSamples::U16(b)) => assert!(a == b, "{case}: U16"),
        (DeepSamples::F32(a), DeepSamples::F32(b)) => assert!(
            a.iter().map(|v| v.to_bits()).eq(b.iter().map(|v| v.to_bits())),
            "{case}: F32 bits",
        ),
        _ => panic!("{case}: depth mismatch"),
    }
}

fn assert_rendered(actual: &Rendered, expected: &Rendered, case: &str) {
    assert_eq!(
        (actual.image.width, actual.image.height),
        (expected.image.width, expected.image.height),
        "{case}",
    );
    assert!(actual.image.data == expected.image.data, "{case}: RGBA");
    assert_eq!(actual.histogram, expected.histogram, "{case}: histogram");
    match (&actual.deep, &expected.deep) {
        (None, None) => {}
        (Some(a), Some(b)) => assert_deep(a, b, case),
        _ => panic!("{case}: depth mismatch"),
    }
}

fn check(
    name: &str,
    src: &Arc<Rgb32f>,
    info: &SourceInfo,
    s: &DevelopSettings,
    req: &RenderRequest,
    cache: &StageCache,
) -> Rendered {
    let case = format!("{name}, {:?}", req.depth);
    let settings_before = s.clone();
    let original: Vec<_> = src.data.iter().map(|p| p.map(f32::to_bits)).collect();
    let cold = render_cached(src, info, s, req, &StageCache::default());
    assert_rendered(&render_cached(src, info, s, req, cache), &cold, &case);
    assert!(cache.bytes() > 0, "{case}: empty reference cache");
    assert_rendered(&render_cached(src, info, s, req, cache), &cold, &case);
    let actual = render(src, info, s, req);
    assert_rendered(&actual, &cold, &case);
    if req.depth != OutputDepth::U8 {
        assert_deep(
            &render_deep(src, info, s, req).unwrap(),
            cold.deep.as_ref().unwrap(),
            &case,
        );
    }
    assert!(
        src.data.iter().map(|p| p.map(f32::to_bits)).eq(original),
        "{case}: source bits changed",
    );
    assert_eq!(s, &settings_before, "{case}: settings changed");
    actual
}

#[test]
fn exact_original_with_finish_edits_matches_cached_bits() {
    let src = Arc::new(source());
    let info = SourceInfo::default();
    let neutral = DevelopSettings::default();
    let mut exposure = neutral.clone();
    exposure.light.exposure = -0.55;
    let mut hsl = exposure.clone();
    hsl.mixer.red.hue = 32.0;
    hsl.mixer.blue.sat = -20.0;
    let mut tone = hsl.clone();
    tone.light.highlights = -38.0;
    tone.light.shadows = 24.0;
    tone.curve.darks = -12.0;
    let mut clarity = tone.clone();
    clarity.effects.clarity = 31.0;
    let mask_recipe = json!({
        "format": "photoframe-lightcraft", "version": 2, "process": 2,
        "revision": "ae7ac42a109e3a18481c916d55516ed60535e49f", "controls": {},
        "masks": [{
            "id":1,"enabled":true,"invert":false,
            "shape":{"kind":"linear","start":{"x":0.15,"y":0.35},"end":{"x":0.85,"y":0.7}},
            "adjust":{"exposure":1,"contrast":0,"saturation":0,"amount":100}
        }]
    });
    let mut masked = clarity.clone();
    masked.masks = crate::settings::parse(&mask_recipe.to_string(), W as u32, H as u32).unwrap().masks;
    // A disabled detail section must be evaluated as neutral, despite active stored NR values.
    let mut disabled_nr = neutral.clone();
    disabled_nr.detail.nr_luminance = 74.0;
    disabled_nr.disabled_sections.push("detail".into());
    for depth in DEPTHS {
        let req = RenderRequest { depth, ..RenderRequest::fit(W, H) };
        let cache = StageCache::default();
        let original = check("neutral", &src, &info, &neutral, &req, &cache);
        assert_eq!((original.image.width, original.image.height), (W, H));
        let mut previous = original.image.data.clone();
        for (name, s) in [
            ("exposure", &exposure), ("HSL", &hsl), ("tone", &tone),
            ("clarity", &clarity), ("mask", &masked),
        ] {
            let edited = check(name, &src, &info, s, &req, &cache);
            assert!(edited.image.data != previous, "{name} did not affect the image");
            previous = edited.image.data;
        }
        let restored = check("restored neutral", &src, &info, &neutral, &req, &cache);
        assert_rendered(&restored, &original, "restored neutral");
        let disabled = check("disabled NR", &src, &info, &disabled_nr, &req, &cache);
        assert_rendered(&disabled, &original, "disabled NR");
    }
}

#[test]
fn geometry_and_linear_preprocessing_match_cached_bits() {
    let src = Arc::new(source());
    let info = SourceInfo::default();
    let neutral = DevelopSettings::default();
    let mut wb = neutral.clone();
    wb.wb.mode = WbMode::Custom;
    wb.wb.temp = 8200.0;
    wb.wb.tint = -20.0;
    let mut lum_nr = neutral.clone();
    lum_nr.detail.nr_luminance = 74.0;
    let mut color_nr = neutral.clone();
    color_nr.detail.nr_color = 68.0;
    let mut rotated = neutral.clone();
    rotated.orientation = Orientation::Rotate180;
    let mut flipped = neutral.clone();
    flipped.crop.flip_h = true;
    let mut cropped = neutral.clone();
    cropped.crop.geometry.rect = Rect::new(0.125, 0.25, 0.875, 0.875);
    let mut defringe = neutral.clone();
    defringe.optics.defringe_purple_amount = 80.0;
    let mut spot = neutral.clone();
    spot.spots.push(Spot {
        mode: SpotMode::Clone, points: vec![Point::new(0.65, 0.6)], size: 0.10,
        feather: 30.0, opacity: 100.0, source_offset: Some(Point::new(-0.4, -0.2)),
    });
    let mut eye = neutral.clone();
    eye.red_eye.push(RedEye { rx: 0.10, ry: 0.08, pet: true, ..Default::default() });

    for depth in DEPTHS {
        let full = RenderRequest { depth, ..RenderRequest::fit(W, H) };
        let cache = StageCache::default();
        let original = check("neutral", &src, &info, &neutral, &full, &cache);
        for (name, s) in [
            ("WB", &wb), ("luma NR", &lum_nr), ("color NR", &color_nr),
            ("rotate 180", &rotated), ("flip", &flipped), ("crop", &cropped),
            ("defringe", &defringe), ("spot", &spot), ("red eye", &eye),
        ] {
            let edited = check(name, &src, &info, s, &full, &cache);
            if name != "defringe" {
                assert!(edited.image.data != original.image.data, "{name} did not affect the image");
            }
        }
        let window = RenderRequest {
            window: Some(PixelWindow { x: 7, y: 9, w: 47, h: 31 }), ..full
        };
        let win = check("window", &src, &info, &neutral, &window, &cache);
        assert_eq!((win.image.width, win.image.height), (47, 31));
        let down = check("downsample", &src, &info, &neutral,
            &RenderRequest { depth, ..RenderRequest::fit(W / 3, H / 3) }, &cache);
        assert!(down.image.width < W && down.image.height < H);

        let local_tone = serde_json::from_value(json!({
            "map": {
                "points_v":1,"points_h":1,"points_n":1,"spacing_v":1,"spacing_h":1,
                "origin_v":0,"origin_h":0,"weights":[1,0,0,0,0],"gamma":1,"gains":[1.7]
            },
            "placement":{"rect":[0,0,1,1],"orientation":"Normal"}
        })).unwrap();
        let raw = SourceInfo { raw: true, local_tone: Some(Arc::new(local_tone)), ..info.clone() };
        let mut camera = neutral.clone();
        camera.profile.camera_local_tone = true;
        let raw_cache = StageCache::default();
        let raw_neutral = check("raw neutral", &src, &raw, &neutral, &full, &raw_cache);
        let toned = check("camera local tone", &src, &raw, &camera, &full, &raw_cache);
        assert!(toned.image.data != raw_neutral.image.data, "camera local tone did not affect the image");

        let restored = check("restored neutral", &src, &info, &neutral, &full, &cache);
        assert_rendered(&restored, &original, "restored after fallback cases");
    }
}

#[test]
fn exceptional_source_channels_match_cached_bits() {
    let info = SourceInfo::default();
    let neutral = DevelopSettings::default();
    for (name, value) in [
        ("negative", -0.4), ("negative zero", -0.0),
        ("NaN", f32::from_bits(0x7fc0_0042)), ("positive infinity", f32::INFINITY),
        ("negative infinity", f32::NEG_INFINITY),
        ("large finite source", f32::MAX),
    ] {
        let mut src = source();
        src.data[W * 20 + 13][1] = value;
        let src = Arc::new(src);
        let cache = StageCache::default();
        for depth in DEPTHS {
            check(name, &src, &info, &neutral, &RenderRequest { depth, ..RenderRequest::fit(W, H) }, &cache);
        }
    }
}


#[test]
fn defringe_amount_edges_match_cached_bits() {
    // Two hard edges with purple and green fringes on the dark side.
    let src = Arc::new(Rgb32f::from_fn(80, 40, |x, y| match x % 40 {
        0..20 => [0.9; 3],
        20 if y < 20 => [0.25, 0.05, 0.45],
        20 => [0.05, 0.35, 0.05],
        _ => [0.02; 3],
    }));
    let original: Vec<_> = src.data.iter().map(|p| p.map(f32::to_bits)).collect();
    let info = SourceInfo::default();
    let neutral = DevelopSettings::default();
    let nan = f64::from_bits(0x7ff8_0000_0000_0042);
    let mut differences = Vec::new();
    for depth in DEPTHS {
        let req = RenderRequest { depth, ..RenderRequest::fit(80, 40) };
        let base = render_cached(&src, &info, &neutral, &req, &StageCache::default());
        for (name, purple, green, enabled) in [
            ("purple NaN alone", nan, 0.0, true),
            ("green NaN alone", 0.0, nan, true),
            ("both NaN", nan, nan, true),
            ("purple NaN with positive green", nan, 8.0, true),
            ("green NaN with positive purple", 8.0, nan, true),
            ("large finite purple", f64::MAX, 0.0, true),
            ("large finite green", 0.0, f64::MAX, true),
            ("disabled optics with NaN", nan, nan, false),
        ] {
            let case = format!("{name}, {depth:?}");
            let mut s = neutral.clone();
            if !enabled {
                s.disabled_sections.push("optics".into());
            }
            let sanitized = s.clone();
            s.optics.defringe_purple_amount = purple;
            s.optics.defringe_green_amount = green;
            let cache = StageCache::default();
            let cold = render_cached(&src, &info, &s, &req, &cache);
            assert_eq!(cold.image.data != base.image.data, enabled, "{case}: reference effect");
            assert_rendered(&render_cached(&src, &info, &s, &req, &cache), &cold, &case);
            let actual = render(&src, &info, &s, &req);
            if actual.image.data != cold.image.data {
                let count = actual.image.data.iter().zip(&cold.image.data).filter(|(a, b)| a != b).count();
                differences.push(format!("{case}: {count} RGBA pixels differ"));
            } else {
                assert_rendered(&actual, &cold, &case);
                if depth != OutputDepth::U8 {
                    assert_deep(
                        &render_deep(&src, &info, &s, &req).unwrap(),
                        cold.deep.as_ref().unwrap(),
                        &case,
                    );
                }
            }
            assert_eq!(s.optics.defringe_purple_amount.to_bits(), purple.to_bits(), "{case}");
            assert_eq!(s.optics.defringe_green_amount.to_bits(), green.to_bits(), "{case}");
            s.optics.defringe_purple_amount = 0.0;
            s.optics.defringe_green_amount = 0.0;
            assert_eq!(s, sanitized, "{case}: settings changed");
            assert!(src.data.iter().map(|p| p.map(f32::to_bits)).eq(original.iter().copied()));
        }
    }
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

#[test]
fn orientation_and_optics_geometry_match_cached_bits() {
    let info = SourceInfo::default();
    let neutral = DevelopSettings::default();
    let orientations = [
        Orientation::Normal, Orientation::FlipH, Orientation::Rotate180, Orientation::FlipV,
        Orientation::Transpose, Orientation::Rotate90, Orientation::Transverse, Orientation::Rotate270,
    ];
    let square = Arc::new(Rgb32f::from_fn(H, H, |x, y| {
        [(x + 1) as f32 / 64.0, (y + 1) as f32 / 96.0, ((x + y * 7) % 29) as f32 / 40.0]
    }));
    let rect = Arc::new(source());
    for depth in DEPTHS {
        for src in [&rect, &square] {
            let cache = StageCache::default();
            let mut original = None;
            for orientation in orientations {
                let s = DevelopSettings { orientation, ..neutral.clone() };
                let size = if orientation.swaps_axes() { (src.height, src.width) } else { (src.width, src.height) };
                let req = RenderRequest { depth, ..RenderRequest::fit(size.0, size.1) };
                let rendered = check(&format!("{orientation:?} {size:?}"), src, &info, &s, &req, &cache);
                assert_eq!((rendered.image.width, rendered.image.height), size);
                if orientation == Orientation::Normal {
                    original = Some(rendered.image.data);
                } else {
                    assert_ne!(Some(rendered.image.data), original, "{orientation:?} did not affect the image");
                }
            }
        }
    }

    let mut angled = neutral.clone();
    angled.crop.geometry.angle = 5.0;
    let mut perspective = neutral.clone();
    perspective.geometry.vertical = 20.0;
    perspective.geometry.horizontal = -8.0;
    let mut distortion = neutral.clone();
    distortion.optics.distortion = 36.0;
    let mut vignette = neutral.clone();
    vignette.optics.vignetting = -60.0;
    let mut ca = neutral.clone();
    ca.optics.ca_red = 70.0;
    ca.optics.ca_blue = -55.0;
    for depth in DEPTHS {
        let cache = StageCache::default();
        let full = RenderRequest { depth, ..RenderRequest::fit(W, H) };
        let original = check("neutral", &rect, &info, &neutral, &full, &cache);
        for (name, s) in [
            ("crop angle", &angled), ("perspective", &perspective), ("distortion", &distortion),
            ("vignette", &vignette), ("manual CA", &ca),
        ] {
            let edited = check(name, &rect, &info, s, &full, &cache);
            assert!(edited.image.data != original.image.data, "{name} did not affect the image");
        }
        let up = check("upscale", &rect, &info, &neutral,
            &RenderRequest { depth, ..RenderRequest::fit(W * 2, H * 2) }, &cache);
        assert_eq!((up.image.width, up.image.height), (W * 2, H * 2));
        let window = RenderRequest {
            window: Some(PixelWindow { x: 0, y: 0, w: W, h: H }), ..full
        };
        let win = check("full-size window", &rect, &info, &neutral, &window, &cache);
        assert_eq!((win.image.width, win.image.height), (W, H));
    }
}

#[test]
fn draft_preserves_results_for_the_same_cache_history() {
    let src = Arc::new(source());
    let original: Vec<_> = src.data.iter().map(|p| p.map(f32::to_bits)).collect();
    let info = SourceInfo::default();
    let mut finish_only = DevelopSettings::default();
    finish_only.effects.clarity = 65.0;
    finish_only.effects.dehaze = 32.0;
    finish_only.light.highlights = -55.0;
    let mut with_nr = finish_only.clone();
    with_nr.detail.nr_luminance = 85.0;
    let settings_before = (finish_only.clone(), with_nr.clone());

    for depth in DEPTHS {
        let req = RenderRequest { depth, quality: Quality::Draft, ..RenderRequest::fit(W, H) };
        let reference = StageCache::default();
        let replay = StageCache::default();
        for (step, s) in [&with_nr, &finish_only, &with_nr, &finish_only].into_iter().enumerate() {
            let case = format!("Draft step {step}, {depth:?}");
            let warm = render_cached(&src, &info, s, &req, &reference);
            let cold = render_cached(&src, &info, s, &req, &StageCache::default());
            assert_rendered(&render(&src, &info, s, &req), &cold, &case);
            if depth != OutputDepth::U8 {
                assert_deep(
                    &render_deep(&src, &info, s, &req).unwrap(),
                    cold.deep.as_ref().unwrap(),
                    &case,
                );
            }
            // The warm NR history can reuse wide planes and differ from a fresh draft.
            assert_rendered(&render_cached(&src, &info, s, &req, &replay), &warm, &case);
        }
    }
    assert_eq!((finish_only, with_nr), settings_before);
    assert!(src.data.iter().map(|p| p.map(f32::to_bits)).eq(original));
}
