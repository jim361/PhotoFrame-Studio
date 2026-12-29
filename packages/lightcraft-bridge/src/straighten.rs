use lightcraft_raster::Plane;
use wasm_bindgen::prelude::*;

/// The editor supplies an upright, unframed sRGB preview. Positive corrections turn clockwise.
#[wasm_bindgen]
pub fn level_preview(width: u32, height: u32, rgba: &[u8]) -> Result<Option<f64>, String> {
    if !(1..=1280).contains(&width)
        || !(1..=1280).contains(&height)
        || rgba.len() != (width * height * 4) as usize
    {
        return Err("수평 분석용 사진 크기를 확인해 주세요.".into());
    }
    if width.min(height) < 32 {
        return Ok(None);
    }
    // The preview is already gamma encoded, as expected by LightCraft's line detector.
    let lum = Plane::from_fn(width as usize, height as usize, |x, y| {
        let i = 4 * (y * width as usize + x);
        (0.2126 * f32::from(rgba[i])
            + 0.7152 * f32::from(rgba[i + 1])
            + 0.0722 * f32::from(rgba[i + 2]))
            / 255.0
    });
    Ok(lightcraft_pipeline::straighten::level_plane(&lum)
        .filter(|a| a.is_finite() && a.abs() <= lightcraft_pipeline::straighten::MAX_DEGREES))
}
