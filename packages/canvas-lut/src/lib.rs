use wasm_bindgen::prelude::*;

// Use the precise renderer's versioned recipes and frozen tables on legacy RGBA, too.
#[allow(dead_code)]
#[path = "../../lightcraft-bridge/src/look.rs"]
mod look;

#[wasm_bindgen]
pub fn apply_canvas_look(pixels: &mut [u8], recipe: &str) -> Result<(), String> {
    look::Look::parse(recipe)?.apply_rgba8(pixels)
}
