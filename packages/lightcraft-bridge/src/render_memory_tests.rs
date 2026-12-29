use super::*;
use lightcraft_pipeline::{DeepImage, Rendered};
use lightcraft_raster::Histogram;
use serde_json::{Value, json};

fn recipe(controls: Value) -> Value {
    json!({
        "format": "photoframe-lightcraft", "version": 2, "process": 2,
        "revision": "ae7ac42a109e3a18481c916d55516ed60535e49f", "controls": controls
    })
}

fn assert_deep(actual: &DeepImage, reference: &DeepImage, depth: OutputDepth) {
    assert_eq!((actual.width, actual.height, actual.space), (reference.width, reference.height, reference.space));
    assert_eq!(actual.space.trc(), reference.space.trc());
    match (&actual.samples, &reference.samples, depth) {
        (DeepSamples::U16(a), DeepSamples::U16(b), OutputDepth::U16) => assert_eq!(a, b),
        (DeepSamples::F32(a), DeepSamples::F32(b), OutputDepth::F32Linear | OutputDepth::F32Hdr) => {
            assert!(a.iter().map(|v| v.to_bits()).eq(b.iter().map(|v| v.to_bits())), "float bits differ at {depth:?}");
        }
        _ => panic!("unexpected sample format at {depth:?}"),
    }
}

fn assert_output(actual: Rendered, reference: Rendered, depth: OutputDepth, case: usize) -> Vec<[u8; 4]> {
    assert_eq!((actual.image.width, actual.image.height), (reference.image.width, reference.image.height));
    assert!(actual.image.data == reference.image.data, "RGBA differs in case {case}, {depth:?}");
    assert_eq!(actual.histogram, reference.histogram, "histogram differs in case {case}, {depth:?}");
    match (actual.deep, reference.deep) {
        (None, None) => assert_eq!(depth, OutputDepth::U8),
        (Some(a), Some(b)) => assert_deep(&a, &b, depth),
        _ => panic!("depth differs in case {case}"),
    }
    actual.image.data
}

#[test]
fn uncached_matches_preserved_cached_render_across_state_changes() {
    let mut source = Rgb32f::new(96, 64);
    for (i, pixel) in source.data.iter_mut().enumerate() {
        let (x, y) = (i % 96, i / 96);
        let noise = ((x * 17 + y * 29) % 19) as f32 * 0.003;
        *pixel = [0.08 + x as f32 * 0.008 + noise, 0.09 + y as f32 * 0.009, 0.13 + noise * 2.0];
    }
    let source = Arc::new(source.into_oriented(Orientation::Rotate90));
    let original_bits: Vec<_> = source.data.iter().map(|p| p.map(f32::to_bits)).collect();
    let info = SourceInfo { native_long: Some(96), ..Default::default() };
    let cache = StageCache::default();
    let neutral = recipe(json!({}));
    let wb = recipe(json!({"wb.temp": 8200, "wb.tint": -20}));
    let nr = recipe(json!({"wb.temp": 8200, "wb.tint": -20, "detail.nrLuminance": 70, "detail.nrColor": 60}));
    let spatial = recipe(json!({
        "wb.temp": 8200, "wb.tint": -20, "detail.nrLuminance": 70, "detail.nrColor": 60,
        "detail.sharpenAmount": 80, "effects.clarity": 30, "effects.texture": 25, "effects.dehaze": 18
    }));
    let mut masked = spatial.clone();
    masked["masks"] = json!([{"id":1,"enabled":true,"invert":false,
        "shape":{"kind":"linear","start":{"x":0.15,"y":0.35},"end":{"x":0.85,"y":0.7}},
        "adjust":{"exposure":1,"contrast":0,"saturation":0,"amount":100}}]);
    let mut cropped = masked.clone();
    cropped["composition"] = json!({"rotation":90,"flipX":true,"flipY":false,
        "crop":{"x0":0.125,"y0":0.25,"x1":0.875,"y1":0.875}});

    for depth in [OutputDepth::U8, OutputDepth::U16] {
        let mut previous = None;
        let mut initial = None;
        for (case, recipe) in [&neutral, &wb, &nr, &spatial, &masked, &cropped, &neutral].into_iter().enumerate() {
            let settings = settings::parse(&recipe.to_string(), source.width as u32, source.height as u32).unwrap();
            let request = RenderRequest { depth, ..RenderRequest::fit(53, 61) };
            // A warm reference tests stage invalidation; a cold reference detects cached sample mutation.
            let reference = render_cached(&source, &info, &settings, &request, &cache);
            let cache_bytes = cache.bytes();
            assert!(cache_bytes > 0);
            let actual = render(&source, &info, &settings, &request);
            if depth == OutputDepth::U16 {
                let deep = render_deep(&source, &info, &settings, &request).unwrap();
                assert_deep(&deep, actual.deep.as_ref().unwrap(), depth);
            }
            assert_eq!(cache.bytes(), cache_bytes);
            assert_output(render_cached(&source, &info, &settings, &request, &StageCache::default()),
                render_cached(&source, &info, &settings, &request, &cache), depth, case);
            let pixels = assert_output(actual, reference, depth, case);
            assert!(source.data.iter().map(|p| p.map(f32::to_bits)).eq(original_bits.iter().copied()));
            if case == 0 { initial = Some(pixels.clone()); }
            if case == 6 { assert_eq!(Some(&pixels), initial.as_ref()); }
            assert!(Some(&pixels) != previous.as_ref(), "case {case} did not change pixels at {depth:?}");
            previous = Some(pixels);
        }
    }
}

#[test]
fn deep_only_preserves_samples_and_legacy_display_contract() {
    let mut source = Rgb32f::new(8, 4);
    for (i, pixel) in source.data.iter_mut().enumerate() {
        let v = (i + 1) as f32 / 16.0;
        *pixel = [v, v * 0.8, v * 0.6];
    }
    let info = SourceInfo::default();
    let mut settings = DevelopSettings::default();
    settings.hdr.enabled = true;
    settings.hdr.max_ev = 3.0;
    let request = RenderRequest { space: OutputSpace::AdobeRgb, ..RenderRequest::fit(8, 4) };
    assert!(render_deep(&source, &info, &settings, &request).is_none());

    for depth in [OutputDepth::U16, OutputDepth::F32Linear, OutputDepth::F32Hdr] {
        let request = RenderRequest { depth, ..request };
        let deep = render_deep(&source, &info, &settings, &request).unwrap();
        assert_eq!((deep.width, deep.height, deep.space), (8, 4, request.space));
        let legacy = render(&source, &info, &settings, &request);
        assert_deep(&deep, legacy.deep.as_ref().unwrap(), depth);
        let expected = deep.to_rgba8();
        assert_eq!((legacy.image.width, legacy.image.height), (8, 4));
        assert_eq!(legacy.image.data, expected.data);
        assert_eq!(legacy.histogram, Histogram::of_srgb8(&expected));
    }
}

fn synthetic_photo(width: usize, height: usize) -> LightCraftPhoto {
    LightCraftPhoto {
        working: Arc::new(Rgb32f::new(width, height)),
        info: SourceInfo::default(),
        cache: StageCache::default(),
        source_width: width as u32,
        source_height: height as u32,
        exif_orientation: 1,
        bit_depth: 8,
        color_origin: SpaceOrigin::Untagged,
        color_space: Some(NamedSpace::Srgb),
        limits: &super::LEGACY_LIMITS,
    }
}

#[test]
fn preview_cache_threshold_uses_actual_output_dimensions() {
    let small = synthetic_photo(96, 64);
    let neutral = recipe(json!({})).to_string();
    let small_frame = small.render_settings(&neutral, 4096, 4096).unwrap();
    assert_eq!((small_frame.width(), small_frame.height()), (96, 64));
    assert!(small.cache_bytes() > 0);
    // The legacy exposure API still upscales, but fits the aspect rather than filling the box.
    let legacy = small.render(0.0, 4096, 800).unwrap();
    assert_eq!((legacy.width(), legacy.height()), (1200, 800));
    assert!(small.cache_bytes() > 0);
    assert!(small.render(0.0, 4096, 4096).is_err());

    let photo = synthetic_photo(2001, 2000);
    let mut crop = recipe(json!({}));
    crop["composition"] = json!({"rotation":0,"flipX":false,"flipY":false,
        "crop":{"x0":0,"y0":0,"x1":2000.0/2001.0,"y1":1}});
    let cropped = photo.render_settings(&crop.to_string(), 4096, 4096).unwrap();
    assert_eq!((cropped.width(), cropped.height()), (2000, 2000));
    assert!(photo.cache_bytes() > 0);
    drop(cropped);
    let full = photo.render_settings(&neutral, 4096, 4096).unwrap();
    assert_eq!((full.width(), full.height()), (2001, 2000));
    assert_eq!(photo.cache_bytes(), 0);
    drop(full);

    drop(photo.render(0.0, 64, 64).unwrap());
    assert!(photo.cache_bytes() > 0);
    let legacy_full = photo.render(0.0, 2001, 2000).unwrap();
    assert_eq!((legacy_full.width(), legacy_full.height()), (2001, 2000));
    assert_eq!(photo.cache_bytes(), 0);
}
