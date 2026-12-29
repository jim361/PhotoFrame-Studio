use std::sync::Arc;

use lightcraft_codecs::{DecodeOptions, Format, NamedSpace, SpaceOrigin, decode, sniff};
use lightcraft_develop::DevelopSettings;
use lightcraft_geom::Orientation;
use lightcraft_pipeline::{DeepSamples, OutputDepth, OutputSpace, RenderRequest, SourceInfo, StageCache, render, render_cached};
use lightcraft_raster::Rgb32f;
use wasm_bindgen::prelude::*;

mod look;
pub use look::ExternalLut;
mod compact_jpeg;
pub use compact_jpeg::CompactJpeg;
mod png_output;
mod png_input;
mod settings;
pub mod dust;
mod straighten;
pub use settings::color_range_srgb_sample;
mod tiff_input;
mod working_image;
#[cfg(feature = "experimental-dng")]
mod dng_input;
#[cfg(feature = "experimental-dng")] mod dng_jpeg;
#[cfg(feature = "experimental-dng")]
mod dng;
#[cfg(feature = "experimental-dng")]
pub use dng::DngLabPhoto;

pub const MAX_INPUT_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_PIXELS: u64 = 12_000_000;
const MAX_RENDER_PIXELS: u64 = 24_000_000;
const MAX_U16_PIXELS: u64 = 12_000_000;
const MAX_LEGACY_RENDER_PIXELS: u64 = 12_000_000;
const MAX_SPATIAL_RENDER_PIXELS: u64 = 12_000_000;
pub const MAX_OUTPUT_SIDE: u32 = 4096;
pub const MAX_FULL_SIDE: u32 = 8192;
pub const MAX_EXPORT_SIDE: u32 = 2048;
pub const MAX_EXPORT_PIXELS: u64 = 4_000_000;
const MAX_CACHED_PREVIEW_PIXELS: usize = 4_000_000;

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
pub const WINDOWS_NATIVE_MAX_SOURCE_BYTES: usize = 128 * 1024 * 1024;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
pub const WINDOWS_NATIVE_MAX_PHOTO_PIXELS: u64 = 64_000_000;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
pub const WINDOWS_NATIVE_MAX_PHOTO_EDGE: u32 = 12_288;

struct PhotoLimits {
    input_bytes: usize,
    raster_pixels: u64,
    raster_limit_label: &'static str,
    full_side: u32,
    render_pixels: u64,
    deep_pixels: u64,
    legacy_jpeg_pixels: u64,
    reduce_to_pixel_budget: bool,
}

const LEGACY_LIMITS: PhotoLimits = PhotoLimits {
    input_bytes: MAX_INPUT_BYTES,
    raster_pixels: MAX_RENDER_PIXELS,
    raster_limit_label: "2,400만",
    full_side: MAX_FULL_SIDE,
    render_pixels: MAX_RENDER_PIXELS,
    deep_pixels: MAX_U16_PIXELS,
    legacy_jpeg_pixels: MAX_LEGACY_RENDER_PIXELS,
    reduce_to_pixel_budget: true,
};

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
const WINDOWS_NATIVE_LIMITS: PhotoLimits = PhotoLimits {
    input_bytes: WINDOWS_NATIVE_MAX_SOURCE_BYTES,
    raster_pixels: WINDOWS_NATIVE_MAX_PHOTO_PIXELS,
    raster_limit_label: "6,400만",
    full_side: WINDOWS_NATIVE_MAX_PHOTO_EDGE,
    render_pixels: WINDOWS_NATIVE_MAX_PHOTO_PIXELS,
    deep_pixels: WINDOWS_NATIVE_MAX_PHOTO_PIXELS,
    legacy_jpeg_pixels: WINDOWS_NATIVE_MAX_PHOTO_PIXELS,
    reduce_to_pixel_budget: false,
};

impl PhotoLimits {
    fn check_raster_size(&self, format: &str, width: u32, height: u32) -> Result<(), String> {
        let pixels = u64::from(width) * u64::from(height);
        if !(1..=self.raster_pixels).contains(&pixels)
            || (pixels > MAX_PIXELS && width.max(height) > self.full_side) {
            return Err(format!("{format} 원본은 {} 화소까지 지원하며 1,200만 화소를 넘으면 긴 변은 {}px까지입니다.",
                self.raster_limit_label, self.full_side));
        }
        Ok(())
    }
}

/// An immutable decoded original plus an explicitly releasable render cache.
#[wasm_bindgen]
pub struct LightCraftPhoto {
    working: Arc<Rgb32f>,
    info: SourceInfo,
    cache: StageCache,
    source_width: u32,
    source_height: u32,
    exif_orientation: u16,
    bit_depth: u8,
    color_origin: SpaceOrigin,
    color_space: Option<NamedSpace>,
    limits: &'static PhotoLimits,
}

#[wasm_bindgen]
impl LightCraftPhoto {
    /// Decode the full source so even a single nonopaque alpha sample is rejected.
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8]) -> Result<LightCraftPhoto, String> {
        Self::decode_with_limits(bytes, &LEGACY_LIMITS)
    }
}

impl LightCraftPhoto {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    pub fn new_windows_native(bytes: &[u8]) -> Result<Self, String> {
        Self::decode_with_limits(bytes, &WINDOWS_NATIVE_LIMITS)
    }

    fn decode_with_limits(bytes: &[u8], limits: &'static PhotoLimits) -> Result<Self, String> {
        if bytes.len() > limits.input_bytes {
            return Err(format!("원본 파일은 이 검증에서 {} MiB까지 허용합니다.", limits.input_bytes / (1024 * 1024)));
        }
        let tiff = tiff_input::preflight(bytes)?;
        let format = sniff(bytes);
        if tiff.is_none() && !matches!(format, Some(Format::Jpeg | Format::Png)) {
            return Err("이 브리지는 JPG/PNG와 제한된 RGB16 TIFF 원본만 지원합니다.".into());
        }
        // The JPEG pixel decoder tolerates missing EOI; its header reader checks every scan.
        let max_pixels = if format == Some(Format::Jpeg) {
            let header = lightcraft_codecs::read_header(bytes)
                .map_err(|error| format!("JPG 원본 검사 실패: {error}"))?;
            limits.check_raster_size("JPG", header.width, header.height)?;
            limits.raster_pixels
        } else if format == Some(Format::Png) {
            limits.raster_pixels
        } else {
            MAX_PIXELS
        };
        let png_icc = png_input::preflight(bytes, limits)?;
        let decoded = decode(bytes, DecodeOptions { max_size: None, max_pixels })
            .map_err(|error| format!("원본 디코드 실패: {error}"))?;
        if let Some(tiff) = &tiff { tiff.check_decoded(bytes, &decoded)?; }
        if png_icc && (decoded.icc.is_none()
            || !matches!(decoded.space.origin, SpaceOrigin::IccMatrixTrc | SpaceOrigin::IccCms)) {
            return Err("PNG 색상 프로파일(ICC)을 적용하지 못했습니다. RGB ICC를 포함해 다시 저장해 주세요.".into());
        }
        if decoded.cmyk || matches!(decoded.space.origin, SpaceOrigin::IccUnsupported | SpaceOrigin::Naive) {
            return Err("ICC를 적용하지 못했거나 CMYK/대체 색변환이 필요한 원본은 지원하지 않습니다.".into());
        }
        if decoded.alpha.as_ref().is_some_and(|alpha| {
            alpha.data.iter().any(|&a| !a.is_finite() || a < 1.0)
        }) {
            return Err("투명 픽셀이 있는 PNG는 지원하지 않습니다. 흰색으로 합성하지 않았습니다.".into());
        }
        let source_width = decoded.source_width;
        let source_height = decoded.source_height;
        let exif_orientation = decoded.orientation;
        let bit_depth = decoded.bit_depth;
        let color_origin = decoded.space.origin;
        let color_space = decoded.space.named;
        let working = working_image::into_oriented(
            working_image::into_working(decoded),
            Orientation::from_exif(exif_orientation),
        );
        if tiff.as_ref().is_some_and(|t| t.oriented_size() != (working.width, working.height)) {
            return Err("TIFF 방향 적용 후 원본 치수가 사전 검사와 다릅니다.".into());
        }
        let info = SourceInfo {
            raw: false,
            native_long: Some(source_width.max(source_height) as usize),
            ..SourceInfo::default()
        };
        Ok(Self { working: Arc::new(working), info, cache: StageCache::default(), source_width, source_height, exif_orientation,
            bit_depth, color_origin, color_space, limits })
    }
}

#[wasm_bindgen]
impl LightCraftPhoto {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 { self.working.width as u32 }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 { self.working.height as u32 }

    #[wasm_bindgen(getter)]
    pub fn source_width(&self) -> u32 { self.source_width }

    #[wasm_bindgen(getter)]
    pub fn source_height(&self) -> u32 { self.source_height }

    #[wasm_bindgen(getter)]
    pub fn exif_orientation(&self) -> u16 { self.exif_orientation }

    #[wasm_bindgen(getter)]
    pub fn bit_depth(&self) -> u8 { self.bit_depth }

    #[wasm_bindgen(getter)]
    pub fn color_origin(&self) -> String { format!("{:?}", self.color_origin) }

    #[wasm_bindgen(getter)]
    pub fn color_space(&self) -> String {
        self.color_space.map(|space| format!("{space:?}")).unwrap_or_else(|| "Custom".into())
    }

    /// Render original engine defaults with exposure as the only editable value.
    pub fn render(&self, exposure: f64, max_width: u32, max_height: u32) -> Result<RenderedFrame, String> {
        if !exposure.is_finite() || !(-5.0..=5.0).contains(&exposure) {
            return Err("노출은 -5..5 EV의 유한 값이어야 합니다.".into());
        }
        if max_width == 0 || max_height == 0 || max_width > MAX_OUTPUT_SIDE || max_height > MAX_OUTPUT_SIDE
            || u64::from(max_width) * u64::from(max_height) > MAX_LEGACY_RENDER_PIXELS {
            return Err("출력 영역은 양수이며 한 변 4096px, 1,200만 화소 이하여야 합니다.".into());
        }
        let mut settings = settings::studio_defaults();
        settings.light.exposure = exposure;
        let request = RenderRequest::fit(max_width as usize, max_height as usize);
        let result = self.preview(&settings, &request);
        Ok(RenderedFrame {
            width: result.image.width as u32,
            height: result.image.height as u32,
            rgba: result.image.data.into_flattened(),
        })
    }

    /// Strict, independent settings contract. New APIs never upscale the source.
    pub fn render_settings(&self, json: &str, max_width: u32, max_height: u32) -> Result<RenderedFrame, String> {
        let settings = settings::parse(json,self.width(),self.height())?;
        let request = self.request(max_width, max_height, self.limits.full_side, self.limits.render_pixels, &settings)?;
        let result = self.preview(&settings, &request);
        Ok(RenderedFrame { width: result.image.width as u32, height: result.image.height as u32,
            rgba: result.image.data.into_flattened() })
    }

    /// Corrected image only: sRGB U16 samples and a newly generated matching ICC.
    pub fn export_png16(&self, json: &str, max_width: u32, max_height: u32) -> Result<Vec<u8>, String> {
        self.png16(json, max_width, max_height, false)
    }

    /// Explicit full-resolution export; the older 2048px export contract is unchanged.
    pub fn export_png16_original(&self, json: &str) -> Result<Vec<u8>, String> {
        self.png16(json, self.limits.full_side, self.limits.full_side, true)
    }

    /// Corrected photo only, sRGB JPEG quality 95 with 4:4:4 chroma.
    pub fn export_jpeg_original(&self, json: &str) -> Result<EncodedPhoto, String> {
        self.encode_original(json, false)
    }

    /// Corrected photo only, lossless RGB16 TIFF with a matching sRGB ICC.
    pub fn export_tiff16_original(&self, json: &str) -> Result<EncodedPhoto, String> {
        self.encode_original(json, true)
    }

    /// Explicit encoding options; legacy export APIs keep their sizing and bytes.
    pub fn export_encoded(&self, json: &str, options_json: &str) -> Result<EncodedPhoto, String> {
        self.cache.clear();
        let output = EncodingOptions::parse(options_json, self.limits.full_side)
            .and_then(|options| self.encode(json, options, None, self.limits.legacy_jpeg_pixels));
        self.cache.clear();
        output
    }

    /// Encode after applying an optional look to the quantized sRGB output.
    pub fn export_encoded_look(&self, json: &str, options_json: &str, look_json: &str) -> Result<EncodedPhoto, String> {
        self.cache.clear();
        let options = EncodingOptions::parse(options_json, self.limits.full_side)?;
        let look = look::Look::parse_optional(look_json)?;
        self.encode(json, options, look.as_ref(), self.limits.render_pixels)
    }

    pub fn export_encoded_external(&self, json: &str, options_json: &str, lut: &ExternalLut, strength: u8) -> Result<EncodedPhoto, String> {
        self.cache.clear();
        let options = EncodingOptions::parse(options_json, self.limits.full_side)?;
        let look = look::Look::external(lut, strength)?;
        self.encode(json, options, Some(&look), self.limits.render_pixels)
    }

    /// Tight RGB16 sRGB samples for callers that already handle encoding or compositing.
    pub fn export_rgb16(&self, json: &str, max_edge: u32, look_json: &str) -> Result<RenderedRgb16, String> {
        self.cache.clear();
        let look = look::Look::parse_optional(look_json)?;
        self.rgb16(json, max_edge, look.as_ref())
    }

    pub fn export_rgb16_external(&self, json: &str, max_edge: u32, lut: &ExternalLut, strength: u8) -> Result<RenderedRgb16, String> {
        self.cache.clear();
        let look = look::Look::external(lut, strength)?;
        self.rgb16(json, max_edge, Some(&look))
    }

    /// Includes intermediate stage buffers, not the immutable original.
    pub fn cache_bytes(&self) -> usize { self.cache.bytes() }

    pub fn clear_cache(&self) { self.cache.clear(); }
}

impl LightCraftPhoto {
    fn preview(&self, settings: &DevelopSettings, request: &RenderRequest) -> lightcraft_pipeline::Rendered {
        let (w, h) = lightcraft_pipeline::output_size(self.working.width, self.working.height, settings, request);
        if w * h > MAX_CACHED_PREVIEW_PIXELS {
            self.cache.clear();
            render(&self.working, &self.info, settings, request)
        } else {
            render_cached(&self.working, &self.info, settings, request, &self.cache)
        }
    }

    fn original_request(&self, settings: &DevelopSettings, max_pixels: u64) -> Result<RenderRequest, String> {
        let (w,h) = lightcraft_pipeline::native_output_size(self.working.width,self.working.height,settings);
        let side = self.limits.full_side;
        if (w+1e-7).floor() > f64::from(side) || (h+1e-7).floor() > f64::from(side) {
            return Err(format!("원본 크기 출력은 보정 사진의 긴 변 {side}px까지 지원합니다. 축소 출력을 선택해 주세요."));
        }
        self.request(side, side, side, max_pixels, settings)
    }

    fn encode_original(&self, json: &str, tiff16: bool) -> Result<EncodedPhoto, String> {
        self.encode(json, EncodingOptions {
            format: if tiff16 { EncodingFormat::Tiff16 } else { EncodingFormat::Jpeg },
            max_edge: EncodingInteger::default(), quality: EncodingInteger::default(),
        }, None, self.limits.legacy_jpeg_pixels)
    }

    fn encode(&self, json: &str, options: EncodingOptions, look: Option<&look::Look<'_>>, jpeg_pixels: u64) -> Result<EncodedPhoto, String> {
        use lightcraft_codecs::{EncodeImage, EncodeMeta, Samples, ChromaSubsampling, TiffCompression, encode_jpeg, encode_tiff, icc};
        self.cache.clear();
        let output = (|| {
            let settings = settings::parse(json,self.width(),self.height())?;
            let pixels = if options.format == EncodingFormat::Jpeg { jpeg_pixels } else { self.limits.deep_pixels };
            let request = match options.max_edge.0 {
                Some(edge) => self.request(edge, edge, self.limits.full_side, pixels, &settings)?,
                None => self.original_request(&settings, pixels)?,
            };
            let profile = icc::write_named(NamedSpace::Srgb);
            let meta = EncodeMeta { icc: Some(&profile), ..Default::default() };
            if options.format == EncodingFormat::Jpeg {
                let mut result = render(&self.working, &self.info, &settings, &request);
                self.cache.clear();
                if let Some(look) = look {
                    look.apply_rgba8(result.image.data.as_flattened_mut())?;
                }
                let width = result.image.width as u32; let height = result.image.height as u32;
                let bytes = encode_jpeg(&EncodeImage::rgba8(&result.image), options.quality.0.unwrap_or(95) as u8, ChromaSubsampling::S444, &meta)
                    .map_err(|error| format!("JPEG 출력 실패: {error}"))?;
                Ok(EncodedPhoto { width, height, bytes })
            } else {
                let RenderedRgb16 { width, height, samples } = self.render_rgb16(&settings, request, look)?;
                let bytes = match options.format {
                    EncodingFormat::Png16 => png_output::encode_rgb16(width, height, samples, &profile),
                    EncodingFormat::Tiff16 => {
                        let image = EncodeImage::new(width, height, 3, Samples::U16(&samples));
                        encode_tiff(&image, TiffCompression::Deflate, &meta)
                    }
                    EncodingFormat::Jpeg => unreachable!(),
                }.map_err(|error| format!("16비트 출력 실패: {error}"))?;
                Ok(EncodedPhoto { width, height, bytes })
            }
        })();
        self.cache.clear();
        output
    }

    fn png16(&self, json: &str, max_width: u32, max_height: u32, original: bool) -> Result<Vec<u8>, String> {
        use lightcraft_codecs::icc;
        // Drop preview buffers before deep allocation, and clear on every Result return path.
        self.cache.clear();
        let output = (|| {
            let settings = settings::parse(json,self.width(),self.height())?;
            let request = if original { self.original_request(&settings, self.limits.deep_pixels)? }
                else { self.request(max_width, max_height, MAX_EXPORT_SIDE, MAX_EXPORT_PIXELS, &settings)? };
            let RenderedRgb16 { width, height, samples } = self.render_rgb16(&settings, request, None)?;
            let profile = icc::write_named(NamedSpace::Srgb);
            png_output::encode_rgb16(width, height, samples, &profile)
                .map_err(|error| format!("16비트 PNG 출력 실패: {error}"))
        })();
        self.cache.clear();
        output
    }

    fn rgb16(&self, json: &str, max_edge: u32, look: Option<&look::Look<'_>>) -> Result<RenderedRgb16, String> {
        let settings = settings::parse(json, self.width(), self.height())?;
        let request = self.request(max_edge, max_edge, self.limits.full_side, self.limits.deep_pixels, &settings)?;
        self.render_rgb16(&settings, request, look)
    }

    fn render_rgb16(&self, settings: &DevelopSettings, mut request: RenderRequest, look: Option<&look::Look<'_>>) -> Result<RenderedRgb16, String> {
        request.space = OutputSpace::Srgb;
        request.depth = OutputDepth::U16;
        request.omit_deep_preview = true;
        let deep = render(&self.working, &self.info, settings, &request).deep
            .ok_or("엔진의 16비트 출력이 없습니다.")?;
        let DeepSamples::U16(mut samples) = deep.samples else { return Err("엔진 출력이 U16이 아닙니다.".into()); };
        if let Some(look) = look {
            look.apply_rgb16(&mut samples)?;
        }
        Ok(RenderedRgb16 { width: deep.width as u32, height: deep.height as u32, samples })
    }

    fn request(&self, width: u32, height: u32, side: u32, pixels: u64, settings: &DevelopSettings) -> Result<RenderRequest, String> {
        if width == 0 || height == 0 || width > side || height > side {
            return Err(format!("출력 box는 양수이며 한 변 {side}px 이하여야 합니다."));
        }
        let (nw,nh)=lightcraft_pipeline::native_output_size(self.working.width,self.working.height,settings);
        let w=(width as usize).min((nw+1e-7).floor().max(1.0) as usize);
        let h=(height as usize).min((nh+1e-7).floor().max(1.0) as usize);
        let frame=lightcraft_pipeline::geometry::Frame::new(self.working.width,self.working.height,settings,true);
        let (mut w,mut h)=frame.fit(w,h);
        if w as u64*h as u64>pixels {
            if !self.limits.reduce_to_pixel_budget {
                return Err(format!("출력은 {pixels}화소까지 지원합니다. 축소 출력을 선택해 주세요."));
            }
            let scale=(pixels as f64/(w as f64*h as f64)).sqrt();
            w=((w as f64*scale).floor() as usize).max(1);h=((h as f64*scale).floor() as usize).max(1);
        }
        use lightcraft_pipeline::{Quality, local::{PlaneSigmas, nr_params, plane_sigmas}};
        // Large spatial renders add full-frame planes and filter scratch to the pinned RGB32f source.
        if w as u64 * h as u64 > MAX_SPATIAL_RENDER_PIXELS
            && (plane_sigmas(settings, w.max(h) as f64, self.source_width.max(self.source_height) as f64, Quality::Full, false) != PlaneSigmas::default()
                || nr_params(settings, 1.0) != (None, None)
                || settings.masks.iter().any(|mask| mask.visible && !mask.components.is_empty())) {
            return Err("공간 보정은 출력 1,200만 화소까지 지원합니다. 더 작은 출력 크기를 선택해 주세요.".into());
        }
        Ok(RenderRequest::fit(w,h))
    }
}

#[derive(PartialEq)]
enum EncodingFormat { Jpeg, Png16, Tiff16 }
impl<'de> serde::Deserialize<'de> for EncodingFormat {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let name = <String as serde::Deserialize>::deserialize(d)?;
        match name.as_str() {
            "jpeg" => Ok(Self::Jpeg), "png16" => Ok(Self::Png16), "tiff16" => Ok(Self::Tiff16),
            _ => Err(serde::de::Error::custom("지원하지 않는 출력 형식입니다.")),
        }
    }
}

// Missing is allowed; explicit null and non-integer JSON numbers are rejected.
#[derive(Default)]
struct EncodingInteger(Option<u32>);
impl<'de> serde::Deserialize<'de> for EncodingInteger {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        <u32 as serde::Deserialize>::deserialize(d).map(|v| Self(Some(v)))
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct EncodingOptions {
    format: EncodingFormat,
    #[serde(default)] max_edge: EncodingInteger,
    #[serde(default)] quality: EncodingInteger,
}
impl EncodingOptions {
    fn parse(json: &str, max_side: u32) -> Result<Self, String> {
        if !json.trim_start().starts_with('{') {
            return Err("출력 옵션은 JSON 객체여야 합니다.".into());
        }
        let options: Self = serde_json::from_str(json).map_err(|e| format!("출력 옵션 오류: {e}"))?;
        if options.max_edge.0.is_some_and(|edge| !(1..=max_side).contains(&edge)) {
            return Err(format!("출력 긴 변은 1~{max_side}px의 정수여야 합니다."));
        }
        if let Some(quality) = options.quality.0 {
            if options.format != EncodingFormat::Jpeg || !(1..=100).contains(&quality) {
                return Err("품질은 JPEG에서만 1~100의 정수로 지정할 수 있습니다.".into());
            }
        }
        Ok(options)
    }
}

#[wasm_bindgen]
pub struct EncodedPhoto {
    width: u32,
    height: u32,
    bytes: Vec<u8>,
}

#[wasm_bindgen]
impl EncodedPhoto {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 { self.width }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 { self.height }
    pub fn take_bytes(&mut self) -> Vec<u8> { std::mem::take(&mut self.bytes) }
}

#[wasm_bindgen]
pub struct RenderedFrame {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

#[wasm_bindgen]
impl RenderedFrame {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 { self.width }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 { self.height }

    /// Transfers the byte vector once. A second call returns an empty array.
    pub fn take_rgba(&mut self) -> Vec<u8> { std::mem::take(&mut self.rgba) }

    pub fn apply_look(&mut self, look_json: &str) -> Result<(), String> {
        look::Look::parse(look_json)?.apply_rgba8(&mut self.rgba)
    }

    pub fn apply_external_look(&mut self, lut: &ExternalLut, strength: u8) -> Result<(), String> {
        look::Look::external(lut, strength)?.apply_rgba8(&mut self.rgba)
    }

    /// Match the editor histogram's zero-based pixel stride and preserve alpha bytes.
    pub fn sample_rgba(&self, max_pixels: usize) -> Vec<u8> {
        if max_pixels == 0 { return Vec::new(); }
        let stride = (self.rgba.len() / 4).div_ceil(max_pixels).max(1);
        self.rgba.chunks_exact(4).step_by(stride).flatten().copied().collect()
    }
}

#[wasm_bindgen]
pub struct RenderedRgb16 {
    width: u32,
    height: u32,
    samples: Vec<u16>,
}

#[wasm_bindgen]
impl RenderedRgb16 {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 { self.width }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 { self.height }

    pub fn take_samples(&mut self) -> Vec<u16> { std::mem::take(&mut self.samples) }
}

#[cfg(test)]
fn render_deep(src: &Rgb32f, info: &SourceInfo, s: &DevelopSettings, req: &RenderRequest) -> Option<lightcraft_pipeline::DeepImage> {
    render(src, info, s, &RenderRequest { omit_deep_preview: true, ..*req }).deep
}

#[cfg(test)]
mod render_memory_tests;

#[cfg(test)]
mod spatial_memory_tests;

#[cfg(test)]
mod owned_blur_memory_tests;

#[cfg(test)]
mod source_borrow_memory_tests;
