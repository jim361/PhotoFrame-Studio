//! Experimental native executable linkage, never a global product/host change.
//! Rust 1.95 bundled libm 0.2.16, default architecture overrides disabled.
//! Each symbol is enabled separately so its effect can be measured in isolation.
#[cfg(feature = "compat-log2")]
#[unsafe(no_mangle)]
pub extern "C" fn log2f(x: f32) -> f32 { libm::log2f(x) }

#[cfg(feature = "compat-exp2")]
#[unsafe(no_mangle)]
pub extern "C" fn exp2f(x: f32) -> f32 { libm::exp2f(x) }

#[cfg(feature = "compat-pow")]
#[unsafe(no_mangle)]
pub extern "C" fn powf(x: f32, y: f32) -> f32 { libm::powf(x, y) }

#[cfg(feature = "compat-cbrt")]
#[unsafe(no_mangle)]
pub extern "C" fn cbrtf(x: f32) -> f32 { libm::cbrtf(x) }

#[cfg(feature = "compat-atan2")]
#[unsafe(no_mangle)]
pub extern "C" fn atan2f(y: f32, x: f32) -> f32 { libm::atan2f(y, x) }

#[cfg(feature = "compat-exp")]
#[unsafe(no_mangle)]
pub extern "C" fn expf(x: f32) -> f32 { libm::expf(x) }

// MSVC names the f32 hypot entry point with a leading underscore.
#[cfg(feature = "compat-hypot")]
#[unsafe(no_mangle)]
pub extern "C" fn _hypotf(x: f32, y: f32) -> f32 { libm::hypotf(x, y) }

#[cfg(feature = "compat-sin")]
#[unsafe(no_mangle)]
pub extern "C" fn sinf(x: f32) -> f32 { libm::sinf(x) }

#[cfg(feature = "compat-cos")]
#[unsafe(no_mangle)]
pub extern "C" fn cosf(x: f32) -> f32 { libm::cosf(x) }
