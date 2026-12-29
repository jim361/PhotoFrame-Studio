use photoframe_lightcraft_bridge::LightCraftPhoto;

#[test]
fn a_long_jpeg_accepted_by_the_legacy_pixel_limit_can_still_be_reopened() {
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 95)
        .encode(&[64, 128, 192].repeat(9000), 9000, 1, jpeg_encoder::ColorType::Rgb)
        .unwrap();
    let photo = LightCraftPhoto::new(&jpeg).unwrap();
    assert_eq!((photo.width(), photo.height()), (9000, 1));
}

fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind); out.extend_from_slice(data);
    out.extend_from_slice(&crc32fast::hash(&out[4..]).to_be_bytes());
    out
}
fn png(icc: bool) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut info = png::Info::with_size(2, 2);
    info.color_type = png::ColorType::Rgb;
    info.bit_depth = png::BitDepth::Sixteen;
    if icc { info.icc_profile = Some(lightcraft_codecs::icc::write_named(lightcraft_codecs::NamedSpace::Srgb).into()); }
    {
        let mut writer = png::Encoder::with_info(&mut bytes, info).unwrap().write_header().unwrap();
        writer.write_image_data(&[16, 32, 48, 64, 80, 96].repeat(4)).unwrap();
        writer.finish().unwrap();
    }
    bytes
}
fn insert(bytes: &[u8], extra: &[u8], offset: usize) -> Vec<u8> {
    [&bytes[..offset], extra, &bytes[offset..]].concat()
}
fn render(bytes: &[u8]) -> Vec<u8> {
    LightCraftPhoto::new(bytes).unwrap().render(0.0, 2, 2).unwrap().take_rgba()
}
fn reject(bytes: &[u8], good: &[u8]) {
    let photo = LightCraftPhoto::new(good).unwrap();
    let before = photo.render(0.0, 2, 2).unwrap().take_rgba();
    assert!(LightCraftPhoto::new(bytes).is_err(), "unexpected acceptance");
    assert_eq!(photo.render(0.0, 2, 2).unwrap().take_rgba(), before);
    assert_eq!(render(good), before);
}
#[test]
fn malformed_png_icc_never_falls_back_to_untagged() {
    let good = png(false);
    for data in [b"ICC\0\0broken".as_slice(), b"ICC\0", b"ICC\0\x01broken"] {
        reject(&insert(&good, &chunk(b"iCCP", data), 33), &good);
    }
    let mut tagged = png(true);
    let pos = tagged.windows(4).position(|x| x == b"iCCP").unwrap() - 4;
    let len = u32::from_be_bytes(tagged[pos..pos+4].try_into().unwrap()) as usize;
    tagged[pos+len+8] ^= 1;
    reject(&tagged, &good);
}
#[test]
fn png_icc_order_and_accepted_pixels() {
    let plain = png(false); let tagged = png(true);
    let pos = tagged.windows(4).position(|x| x == b"iCCP").unwrap() - 4;
    let len = u32::from_be_bytes(tagged[pos..pos+4].try_into().unwrap()) as usize;
    let profile = &tagged[pos..pos+len+12];
    assert_eq!(LightCraftPhoto::new(&tagged).unwrap().color_origin(), "IccMatrixTrc");
    assert_eq!(render(&plain), render(&tagged));
    let text=insert(&plain,&chunk(b"tEXt",b"Note\0literal iCCP text"),plain.len()-12);
    assert_eq!(render(&text),render(&plain));
    reject(&insert(&tagged, profile, pos), &plain);
    reject(&insert(&plain, profile, plain.len()-12), &plain);
    let palette = insert(&plain, &chunk(b"PLTE", &[1,2,3]), 33);
    reject(&insert(&palette, profile, 48), &plain);
}
#[test]
fn png_truncation_and_chunk_lengths_are_checked() {
    let good=png(false);
    for length in 0..good.len() { reject(&good[..length], &good); }
    let mut crc=good.clone(); *crc.last_mut().unwrap() ^= 1; reject(&crc,&good);
    for length in [0x7fff_ffffu32, 0x8000_0000, u32::MAX] {
        let mut bad=good.clone();bad[33..37].copy_from_slice(&length.to_be_bytes());reject(&bad,&good);
    }
    reject(&insert(&good[..good.len()-12], &chunk(b"IEND", &[0]), good.len()-12), &good);
}
#[test]
fn jpeg_requires_complete_marker_stream_and_icc_sequence() {
    let mut good=Vec::new();
    let mut encoder=jpeg_encoder::Encoder::new(&mut good,95);
    encoder.add_icc_profile(&lightcraft_codecs::icc::write_named(lightcraft_codecs::NamedSpace::Srgb)).unwrap();
    encoder.encode(&[16,64,128].repeat(4),2,2,jpeg_encoder::ColorType::Rgb).unwrap();
    assert_eq!(LightCraftPhoto::new(&good).unwrap().color_origin(), "IccMatrixTrc");
    for cut in [1,2,3,20] { reject(&good[..good.len()-cut], &good); }
    let pos=good.windows(12).position(|x|x==b"ICC_PROFILE\0").unwrap();
    for (seq,total) in [(0,1),(1,2),(1,0),(2,1)] {
        let mut bad=good.clone();bad[pos+12]=seq;bad[pos+13]=total;reject(&bad,&good);
    }
}

#[test]
fn png_oversize_dimensions_reject_before_pixel_allocation() {
    let good=png(false);
    for (w,h) in [(0u32,2u32),(1,12_000_001),(u32::MAX,u32::MAX)] {
        let mut bad=good.clone();bad[16..20].copy_from_slice(&w.to_be_bytes());bad[20..24].copy_from_slice(&h.to_be_bytes());
        let crc=crc32fast::hash(&bad[12..29]);bad[29..33].copy_from_slice(&crc.to_be_bytes());
        reject(&bad,&good);
    }
}
