//! Keep device samples packed until the Mitchell filter needs a row of linear light.
use lightcraft_codecs::{Format, NamedSpace, SourceSpace, SpaceOrigin, read_header, sniff};
use lightcraft_develop::DevelopSettings;
use lightcraft_pipeline::{RenderRequest, SourceInfo, geometry::Frame, render};
use lightcraft_raster::{Rgb32f, resample::{Filter, Pixel, weights}};
use std::cell::RefCell;
use wasm_bindgen::prelude::*;
use zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions};
use zune_jpeg::JpegDecoder;

use crate::{LEGACY_LIMITS, MAX_CACHED_PREVIEW_PIXELS, MAX_FULL_SIDE, MAX_PIXELS, PhotoLimits, RenderedFrame, settings};

#[wasm_bindgen]
pub struct CompactJpeg {
    width: u32,
    height: u32,
    device_rgb: Vec<u8>,
    fit_cache: RefCell<Option<RenderedFrame>>,
}

#[wasm_bindgen]
impl CompactJpeg {
    pub fn open(bytes: &[u8], json: &str, edge: u32) -> Result<Option<CompactJpeg>, String> {
        Self::open_with_limits(bytes, json, edge, &LEGACY_LIMITS)
    }

    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 { self.width }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 { self.height }

    pub fn cache_bytes(&self) -> usize { self.fit_cache.borrow().as_ref().map_or(0, |frame| frame.rgba.len()) }

    pub fn render_fit(&self, json: &str, edge: u32) -> Result<Option<RenderedFrame>, String> {
        let Some((w, h, edit)) = compact_fit(self.width, self.height, json, edge)? else { return Ok(None); };
        let mut cache = self.fit_cache.borrow_mut();
        if let Some(frame) = cache.as_ref().filter(|frame| (frame.width, frame.height) == (w as u32, h as u32)) {
            return Ok(Some(RenderedFrame { width: frame.width, height: frame.height, rgba: frame.rgba.clone() }));
        }
        *cache = None;
        let info = SourceInfo { raw: false, native_long: Some(self.width.max(self.height) as usize), ..SourceInfo::default() };
        let rgba = self.render_strips(w, h, &info, &edit);
        let frame = RenderedFrame { width: w as u32, height: h as u32, rgba };
        if w * h <= MAX_CACHED_PREVIEW_PIXELS {
            *cache = Some(RenderedFrame { width: frame.width, height: frame.height, rgba: frame.rgba.clone() });
        }
        Ok(Some(frame))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_baseline_matches_full_render_and_rejects_other_color_contracts() {
        let (w, h) = (4001usize, 3000usize);
        let mut rgb = Vec::with_capacity(w * h * 3);
        for y in 0..h {
            for x in 0..w { rgb.extend([(x * 13) as u8, (y * 17) as u8, (x ^ y) as u8]); }
        }
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 81).encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb).unwrap();
        drop(rgb);
        let json = r#"{"format":"photoframe-lightcraft","version":2,"revision":"ae7ac42a109e3a18481c916d55516ed60535e49f","process":2,"controls":{}}"#;
        let compact = CompactJpeg::open(&jpeg, json, 1025).unwrap().unwrap();
        let legacy = crate::LightCraftPhoto::new(&jpeg).unwrap();
        let expected = legacy.render_settings(json, 1025, 1025).unwrap();
        let actual = compact.render_fit(json, 1025).unwrap().unwrap();
        assert_eq!((expected.width, expected.height), (actual.width, actual.height));
        assert!(expected.rgba == actual.rgba);
        assert!(compact.render_fit(json, w as u32).unwrap().is_none());
        assert!(compact_fit(1500, 8100, json, 1).unwrap().is_none());
        let adjusted = json.replace("\"controls\":{}", "\"controls\":{\"light.exposure\":1}");
        assert!(compact.render_fit(&adjusted, 1025).unwrap().is_none());
        let mut tagged = jpeg.clone();
        tagged.splice(2..2, [0xff, 0xe2, 0, 5, b'I', b'C', b'C']);
        assert!(!is_single_scan_srgb(&tagged));
        assert!(!is_single_scan_srgb(&jpeg[..jpeg.len() - 2]));
        let mut many_app1 = jpeg.clone();
        many_app1.splice(2..2, [0xff, 0xe1, 0, 2].repeat(129));
        assert!(!is_single_scan_srgb(&many_app1));
    }
}

impl CompactJpeg {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    pub fn open_windows_native(bytes: &[u8], json: &str, edge: u32) -> Result<Option<Self>, String> {
        Self::open_with_limits(bytes, json, edge, &crate::WINDOWS_NATIVE_LIMITS)
    }

    fn open_with_limits(bytes: &[u8], json: &str, edge: u32, limits: &PhotoLimits) -> Result<Option<Self>, String> {
        if bytes.len() > limits.input_bytes || sniff(bytes) != Some(Format::Jpeg) { return Ok(None); }
        let Ok(header) = read_header(bytes) else { return Ok(None); };
        let (width, height) = (header.width, header.height);
        if header.orientation != 1 || width.max(height) > limits.full_side
            || !(MAX_PIXELS + 1..=limits.raster_pixels).contains(&(u64::from(width) * u64::from(height)))
            || !is_single_scan_srgb(bytes) {
            return Ok(None);
        }
        if compact_fit(width, height, json, edge)?.is_none() { return Ok(None); }
        Ok(Self::decode(bytes, width, height))
    }

    fn decode(bytes: &[u8], width: u32, height: u32) -> Option<Self> {
        // The pinned JPEG decoder uses these same options for interleaved baseline RGB.
        let options = DecoderOptions::default().set_max_width(1 << 16).set_max_height(1 << 16)
            .set_strict_mode(false).jpeg_set_out_colorspace(ColorSpace::RGB);
        let mut decoder = JpegDecoder::new_with_options(ZCursor::new(bytes), options);
        decoder.decode_headers().ok()?;
        let info = decoder.info()?;
        if (u32::from(info.width), u32::from(info.height)) != (width, height) { return None; }
        let device_rgb = decoder.decode().ok()?;
        if device_rgb.len() != width as usize * height as usize * 3 { return None; }
        Some(Self { width, height, device_rgb, fit_cache: RefCell::new(None) })
    }
}

fn compact_fit(width: u32, height: u32, json: &str, edge: u32) -> Result<Option<(usize, usize, DevelopSettings)>, String> {
    let edit = settings::parse(json, width, height)?;
    if !(1..=MAX_FULL_SIDE).contains(&edge) || edit != crate::settings::studio_defaults() { return Ok(None); }
    let (sw, sh) = (width as usize, height as usize);
    let frame = Frame::new(sw, sh, &edit, true);
    let (w, h) = frame.fit(edge as usize, edge as usize);
    let horizontal_first = w.saturating_mul(sh) <= sw.saturating_mul(h).saturating_mul(4);
    Ok((horizontal_first && frame.sample_plan(sw, sh, w, h).prefilter == Some((w, h))).then_some((w, h, edit)))
}

// ICC profiles and EXIF's Adobe RGB hint take the full codec path. This subset only admits
// a baseline frame followed by one interleaved scan and no metadata after that scan.
fn is_single_scan_srgb(bytes: &[u8]) -> bool {
    fn entropy(mut bytes: &[u8]) -> bool {
        while let Some(offset) = bytes.iter().position(|&byte| byte == 0xff) {
            bytes = &bytes[offset + 1..];
            match bytes.split_first() {
                Some((0x00 | 0xd0..=0xd7, rest)) => bytes = rest,
                Some((0xd9, [])) => return true,
                _ => return false,
            }
        }
        false
    }

    let Some(mut bytes) = bytes.strip_prefix(&[0xff, 0xd8]) else { return false; };
    let mut rgb_frame = false;
    let mut app1_count = 0;
    while let [0xff, marker, hi, lo, rest @ ..] = bytes {
        let Some(len) = usize::from(u16::from_be_bytes([*hi, *lo])).checked_sub(2) else { return false; };
        let Some((segment, next)) = rest.split_at_checked(len) else { return false; };
        match marker {
            0xc0 if !rgb_frame && segment.len() == 15 && segment[0] == 8 && segment[5] == 3 => rgb_frame = true,
            0xda => return rgb_frame && segment.len() == 10 && segment[0] == 3 && entropy(next),
            0xe1 => {
                // Match the pinned decoder's cap before handing the file to its allocating parser.
                app1_count += 1;
                if app1_count > 128 || segment.windows(3).any(|bytes| bytes == b"R03") { return false; }
            }
            0xc4 | 0xdb | 0xdd | 0xe0 | 0xe3..=0xef | 0xfe => {},
            _ => return false,
        }
        bytes = next;
    }
    false
}

impl CompactJpeg {
    fn render_strips(&self, width: usize, height: usize, info: &SourceInfo, edit: &DevelopSettings) -> Vec<u8> {
        let sw = self.width as usize;
        let columns = weights(sw, width, Filter::Mitchell);
        let rows = weights(self.height as usize, height, Filter::Mitchell);
        let capacity = rows.iter().map(|(_, t)| t.len()).max().unwrap_or(1).max(1);
        let mut ring = vec![[0.0; 3]; width * capacity];
        let mut ring_rows = vec![usize::MAX; capacity];
        let mut linear = vec![[0.0; 3]; sw];
        let space = SourceSpace::named(NamedSpace::Srgb, SpaceOrigin::Untagged);
        let m = space.to_working().to_f32();
        let srgb = NamedSpace::Srgb.trc();
        let lut: [f32; 256] = std::array::from_fn(|i| srgb.to_linear(i as f32 / 255.0));
        const STRIP_ROWS: usize = 128;
        let mut rgba = Vec::with_capacity(width * height * 4);
        let mut image = Rgb32f::new(width, height.min(STRIP_ROWS));
        // The neutral recipe has no spatial controls; each strip uses the same per-pixel finish.
        for strip in rows.chunks(STRIP_ROWS) {
            image.height = strip.len();
            image.data.truncate(width * strip.len());
            for (output, (first, taps)) in image.data.chunks_exact_mut(width).zip(strip) {
                output.fill([0.0; 3]);
                for (y, &weight) in (*first..).zip(taps) {
                    let slot = y % capacity;
                    let row = &mut ring[slot * width..(slot + 1) * width];
                    if ring_rows[slot] != y {
                        let input = &self.device_rgb[y * sw * 3..(y + 1) * sw * 3];
                        for (rgb, pixel) in input.chunks_exact(3).zip(&mut linear) {
                            let (r, g, b) = (lut[rgb[0] as usize], lut[rgb[1] as usize], lut[rgb[2] as usize]);
                            *pixel = m.map(|channel| channel[0] * r + channel[1] * g + channel[2] * b);
                        }
                        for (pixel, (start, taps)) in row.iter_mut().zip(&columns) {
                            *pixel = linear[*start..][..taps.len()].iter().zip(taps)
                                .fold([0.0; 3], |sum, (&value, &weight)| sum.madd(value, weight));
                        }
                        ring_rows[slot] = y;
                    }
                    for (pixel, &sample) in output.iter_mut().zip(row.iter()) { *pixel = pixel.madd(sample, weight); }
                }
                // Neutral white balance clamps the filtered sample before finishing.
                for pixel in output { *pixel = pixel.map(|c| (c * 1.0).max(0.0)); }
            }
            let rendered = render(&image, info, edit, &RenderRequest::fit(width, strip.len()));
            rgba.extend(rendered.image.data.into_flattened());
        }
        rgba
    }
}
