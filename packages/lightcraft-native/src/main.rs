//! One bounded byte request per isolated process. The parent owns cancellation.
#[cfg(not(all(target_os = "windows", target_arch = "x86_64")))]
compile_error!("This renderer identity is validated only for Windows x64.");
#[cfg(feature = "experimental-dng")]
compile_error!("The native helper does not admit experimental RAW processing.");
mod compat_math;

use photoframe_lightcraft_bridge::{
    CompactJpeg, ExternalLut, LightCraftPhoto, MAX_OUTPUT_SIDE as PREVIEW_SIDE,
    MAX_PIXELS as MAX_TIFF_PIXELS, WINDOWS_NATIVE_MAX_PHOTO_EDGE as PHOTO_SIDE,
    WINDOWS_NATIVE_MAX_PHOTO_PIXELS as MAX_PHOTO_PIXELS, WINDOWS_NATIVE_MAX_SOURCE_BYTES as MAX_INPUT,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{borrow::Cow, io::{self, Read, Write}, process::ExitCode, time::Instant};

const RENDERER: &str = include!(env!("PHOTOFRAME_NATIVE_RENDERER_INCLUDE"));
const MAX_JSON: usize = 262_144;
const MAX_CUBE: usize = 32 * 1024 * 1024;
const BRIGHTNESS_PIXELS: usize = 16_384;
const MAX_OUTPUT: usize = 384 * 1024 * 1024;
const MAX_RECIPE: usize = 100_000;
type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug)]
struct Failure { code: &'static str, message: &'static str }
fn fail<T>(code: &'static str, message: &'static str) -> Result<T> {
    Err(Failure { code, message })
}
fn sha(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
fn hash_valid(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn quality<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<u8>, D::Error> {
    u8::deserialize(d).map(Some) // A missing field is optional; explicit null is not.
}
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}
fn measure_brightness<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
    if bool::deserialize(d)? { Ok(true) } else { Err(serde::de::Error::custom("measureBrightness must be true or absent")) }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    protocol: u32,
    request_id: String,
    source_generation: u64,
    renderer_fingerprint: String,
    source: Source,
    recipe: String,
    recipe_sha256: String,
    operation: Operation,
    #[serde(default, deserialize_with = "present")]
    cube: Option<CubeDescriptor>,
    #[serde(default, deserialize_with = "measure_brightness")]
    measure_brightness: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Source { byte_length: usize, sha256: String, #[serde(default, deserialize_with = "present")] expected: Option<Expected> }
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CubeDescriptor { byte_length: usize, sha256: String, strength: u8 }
#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Expected { width: u32, height: u32, oriented_width: u32, oriented_height: u32, orientation: u16 }
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Operation {
    Inspect {},
    Preview { max_width: u32, max_height: u32 },
    Detail { max_width: u32, max_height: u32 },
    Encode { format: String, max_edge: u32, #[serde(default, deserialize_with = "quality")] quality: Option<u8> },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RecipeEnvelope {
    lut_version: u32,
    settings: String,
    look: FilmLook,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct FilmLook {
    id: String,
    strength: u8,
}

fn recipe_parts(recipe: &str) -> Result<(Cow<'_, str>, String)> {
    let shape = serde_json::from_str::<Value>(recipe).ok();
    let Some(shape) = shape.as_ref().and_then(Value::as_object) else {
        return Ok((Cow::Borrowed(recipe), String::new()));
    };
    if !["lutVersion", "settings", "look"].iter().any(|key| shape.contains_key(*key)) {
        return Ok((Cow::Borrowed(recipe), String::new()));
    }
    if !shape.get("look").is_some_and(Value::is_object) {
        return fail("protocol", "invalid recipe envelope look");
    }
    // Deserialize the original text so duplicate fields are rejected.
    let envelope: RecipeEnvelope = serde_json::from_str(recipe)
        .map_err(|_| Failure { code: "protocol", message: "invalid recipe envelope" })?;
    if envelope.lut_version != 1 || envelope.look.strength > 100 || envelope.look.id.is_empty() {
        return fail("protocol", "unsupported LUT version or invalid look");
    }
    let look = serde_json::to_string(&envelope.look)
        .map_err(|_| Failure { code: "internal", message: "could not serialize film look" })?;
    Ok((Cow::Owned(envelope.settings), look))
}

fn write_frame(out: &mut impl Write, header: &Value, payload: &[u8], pre_look_rgba: &[u8]) -> io::Result<()> {
    let json = serde_json::to_vec(header)?;
    let payload_len = payload.len() + pre_look_rgba.len();
    if json.is_empty() || json.len() > MAX_JSON || payload_len > MAX_OUTPUT {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "response exceeds limit"));
    }
    out.write_all(&(json.len() as u32).to_le_bytes())?;
    out.write_all(&(payload_len as u32).to_le_bytes())?;
    out.write_all(&json)?;
    out.write_all(payload)?;
    out.write_all(pre_look_rgba)?;
    out.flush()
}
fn send(out: &mut impl Write, header: &Value, payload: &[u8], pre_look_rgba: &[u8]) -> Result<()> {
    write_frame(out, header, payload, pre_look_rgba).map_err(|_| Failure { code: "io", message: "stdout write failed" })
}
fn read_request(input: &mut impl Read) -> Result<(Request, Vec<u8>, Vec<u8>)> {
    let mut prefix = [0; 8];
    input.read_exact(&mut prefix).map_err(|_| Failure { code: "protocol", message: "missing or truncated frame prefix" })?;
    let json_len = u32::from_le_bytes(prefix[..4].try_into().unwrap()) as usize;
    let payload_len = u32::from_le_bytes(prefix[4..].try_into().unwrap()) as usize;
    if !(1..=MAX_JSON).contains(&json_len) || !(1..=MAX_INPUT + MAX_CUBE).contains(&payload_len) {
        return fail("limits", "request frame length exceeds limit");
    }
    let mut header = vec![0; json_len];
    input.read_exact(&mut header).map_err(|_| Failure { code: "protocol", message: "truncated request JSON" })?;
    let request: Request = serde_json::from_slice(&header).map_err(|_| Failure { code: "protocol", message: "invalid request JSON or fields" })?;
    drop(header);
    let source_len = request.source.byte_length;
    let cube_len = request.cube.as_ref().map_or(0, |cube| cube.byte_length);
    if !(1..=MAX_INPUT).contains(&source_len)
        || request.cube.as_ref().is_some_and(|cube| !(1..=MAX_CUBE).contains(&cube.byte_length))
        || source_len + cube_len != payload_len {
        return fail("protocol", "source or cube byteLength differs from frame");
    }
    let mut source = vec![0; source_len];
    input.read_exact(&mut source).map_err(|_| Failure { code: "protocol", message: "truncated source payload" })?;
    let mut cube = vec![0; cube_len];
    input.read_exact(&mut cube).map_err(|_| Failure { code: "protocol", message: "truncated cube payload" })?;
    let mut extra = [0];
    match input.read(&mut extra) {
        Ok(0) => Ok((request, source, cube)),
        Ok(_) => fail("protocol", "only one request frame is allowed"),
        Err(_) => fail("io", "stdin EOF check failed"),
    }
}
fn identity(r: Option<&Request>, event: &str) -> Value {
    json!({"protocol":1,"event":event,"rendererFingerprint":RENDERER,
        "requestId":r.map(|r| &r.request_id),"sourceGeneration":r.map(|r| r.source_generation),
        "sourceSha256":r.map(|r| &r.source.sha256),"recipeSha256":r.map(|r| &r.recipe_sha256)})
}
fn validate(r: &Request, source: &[u8], cube: &[u8]) -> Result<()> {
    if r.protocol != 1 || r.request_id.is_empty() || r.request_id.len() > 64
        || !r.request_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || r.source_generation > 9_007_199_254_740_991
        || !hash_valid(&r.source.sha256) || !hash_valid(&r.recipe_sha256) {
        return fail("protocol", "invalid protocol or identity");
    }
    if r.renderer_fingerprint != RENDERER { return fail("renderer", "renderer fingerprint mismatch"); }
    if r.recipe.len() > MAX_RECIPE { return fail("limits", "recipe exceeds limit"); }
    if sha(source) != r.source.sha256 { return fail("sourceHash", "source SHA-256 mismatch"); }
    if sha(r.recipe.as_bytes()) != r.recipe_sha256 { return fail("recipeHash", "recipe SHA-256 mismatch"); }
    if let Some(descriptor) = &r.cube {
        if !hash_valid(&descriptor.sha256) || descriptor.strength > 100 {
            return fail("protocol", "invalid cube identity or strength");
        }
        if sha(cube) != descriptor.sha256 { return fail("cubeHash", "cube SHA-256 mismatch"); }
    }
    if r.measure_brightness && !matches!(r.operation, Operation::Preview { .. } | Operation::Detail { .. }) {
        return fail("protocol", "brightness requires an RGBA preview");
    }
    let within = |n: u32, limit: u32| (1..=limit).contains(&n);
    match &r.operation {
        Operation::Inspect {} if !r.recipe.is_empty() || r.cube.is_some() => return fail("protocol", "inspect requires empty recipe and no cube"),
        Operation::Preview { max_width, max_height } if !within(*max_width, PREVIEW_SIDE) || !within(*max_height, PREVIEW_SIDE) => return fail("limits", "preview box exceeds limit"),
        Operation::Detail { max_width, max_height } if !within(*max_width, PHOTO_SIDE) || !within(*max_height, PHOTO_SIDE) => return fail("limits", "detail box exceeds limit"),
        Operation::Encode { format, max_edge, quality } => {
            if !["jpeg","png16","tiff16","rgb16"].contains(&format.as_str()) { return fail("protocol", "unsupported encode format"); }
            if !within(*max_edge, PHOTO_SIDE) { return fail("limits", "encode edge exceeds limit"); }
            if quality.is_some_and(|q| q == 0 || q > 100) || (format != "jpeg" && quality.is_some()) {
                return fail("protocol", "quality is only allowed for JPEG in 1..100");
            }
        }
        _ => {}
    }
    Ok(())
}

fn source_metadata(r: &Request, actual: Expected, limit: u64, bit_depth: u8, color_origin: &str, color_space: &str) -> Result<Value> {
    if u64::from(actual.oriented_width) * u64::from(actual.oriented_height) > limit {
        return fail("limits", "decoded pixels exceed limit");
    }
    if r.source.expected.as_ref().is_some_and(|expected| expected != &actual) {
        return fail("sourceMetadata", "decoded source metadata differs from expected");
    }
    Ok(json!({"width":actual.width,"height":actual.height,
        "orientedWidth":actual.oriented_width,"orientedHeight":actual.oriented_height,"orientation":actual.orientation,
        "bitDepth":bit_depth,"colorOrigin":color_origin,"colorSpace":color_space}))
}

fn process(r: &Request, payload: Vec<u8>, cube_bytes: Vec<u8>, out: &mut impl Write) -> Result<()> {
    let (settings, look) = recipe_parts(&r.recipe)?;
    if r.cube.is_some() && !look.is_empty() {
        return fail("protocol", "only one look is allowed");
    }
    let cube = r.cube.as_ref().map(|descriptor| -> Result<_> {
        let text = std::str::from_utf8(&cube_bytes)
            .map_err(|_| Failure { code: "cube", message: "cube requires UTF-8 text" })?;
        let lut = ExternalLut::new(text.strip_prefix('\u{feff}').unwrap_or(text))
            .map_err(|_| Failure { code: "cube", message: "cube parsing failed or cube is unsupported" })?;
        Ok((lut, descriptor.strength))
    }).transpose()?;
    drop(cube_bytes);
    let input_bytes = payload.len();
    let is_jpeg = payload.starts_with(&[0xff, 0xd8, 0xff]);
    let source_limit = if is_jpeg || payload.starts_with(b"\x89PNG\r\n\x1a\n") {
        MAX_PHOTO_PIXELS
    } else {
        MAX_TIFF_PIXELS
    };
    let mut progress = identity(Some(r), "processing");
    progress["stage"] = json!("decode");
    send(out,&progress,&[],&[])?;
    let start = Instant::now();
    let compact = match r.operation {
        Operation::Preview { max_width, max_height } | Operation::Detail { max_width, max_height }
            if is_jpeg && max_width == max_height => {
                CompactJpeg::open_windows_native(&payload, &settings, max_width).ok().flatten().map(|photo| (photo, max_width))
            }
        _ => None,
    };
    let render_started = compact.is_some();
    let compact = if let Some((photo, edge)) = compact {
        let (width, height) = (photo.width(), photo.height());
        let source = source_metadata(r, Expected { width, height, oriented_width: width, oriented_height: height, orientation: 1 },
            source_limit, 8, "Untagged", "Srgb")?;
        let decode_ms = start.elapsed().as_secs_f64() * 1000.0;
        let render_start = Instant::now();
        progress["stage"] = json!("render");
        send(out, &progress, &[], &[])?;
        photo.render_fit(&settings, edge).ok().flatten().map(|frame| (frame, source, decode_ms, render_start))
    } else {
        None
    };
    let (photo, compact_frame, source, decode_ms, start) = match compact {
        Some((frame, source, decode_ms, render_start)) => (None, Some(frame), source, decode_ms, render_start),
        None => {
            let photo = LightCraftPhoto::new_windows_native(&payload)
                .map_err(|_| Failure { code:"decode",message:"source decode failed or source is unsupported" })?;
            let decode_ms = start.elapsed().as_secs_f64() * 1000.0;
            let source = source_metadata(r, Expected { width: photo.source_width(), height: photo.source_height(),
                oriented_width: photo.width(), oriented_height: photo.height(), orientation: photo.exif_orientation() },
                source_limit, photo.bit_depth(), &photo.color_origin(), &photo.color_space())?;
            (Some(photo), None, source, decode_ms, Instant::now())
        }
    };
    drop(payload);
    if !render_started && !matches!(r.operation,Operation::Inspect {}) {
        progress["stage"] = json!("render");
        send(out,&progress,&[],&[])?;
    }
    let samples;
    let owned_bytes;
    let full_photo = || photo.as_ref().expect("full source required outside compact preview");
    let mut pre_look_rgba = Vec::new();
    let (format,width,height,channels,depth,stride,mime,bytes): (_, _, _, _, _, _, _, &[u8]) = match &r.operation {
        Operation::Inspect {} => ("none",0,0,0,0,0,"application/octet-stream",&[]),
        Operation::Preview { max_width,max_height } | Operation::Detail { max_width,max_height } => {
            let mut frame = match compact_frame {
                Some(frame) => frame,
                None => full_photo().render_settings(&settings, *max_width, *max_height)
                    .map_err(|_| Failure {code:"render",message:"recipe validation or rendering failed"})?,
            };
            if r.measure_brightness { pre_look_rgba = frame.sample_rgba(BRIGHTNESS_PIXELS); }
            if let Some((lut, strength)) = &cube {
                frame.apply_external_look(lut, *strength)
                    .map_err(|_| Failure {code:"render",message:"cube application failed"})?;
            } else if !look.is_empty() {
                frame.apply_look(&look)
                    .map_err(|_| Failure {code:"render",message:"film look validation or application failed"})?;
            }
            owned_bytes = frame.take_rgba();
            ("rgba8",frame.width(),frame.height(),4,8,frame.width()*4,"application/octet-stream",&owned_bytes)
        }
        Operation::Encode { format,max_edge,.. } if format == "rgb16" => {
            let photo = full_photo();
            let mut frame = match &cube {
                Some((lut, strength)) => photo.export_rgb16_external(&settings, *max_edge, lut, *strength),
                None => photo.export_rgb16(&settings, *max_edge, &look),
            }
                .map_err(|_| Failure {code:"encode",message:"recipe validation or RGB16 rendering failed"})?;
            let (width, height) = (frame.width(), frame.height());
            samples = frame.take_samples();
            // Windows x64 stores u16 in little-endian order. Borrow the original allocation.
            ("rgb16",width,height,3,16,width*6,"application/octet-stream",bytemuck::cast_slice(&samples))
        }
        Operation::Encode { format,max_edge,quality } => {
            let photo = full_photo();
            let mut options = json!({"format":format,"maxEdge":max_edge});
            if format == "jpeg" { options["quality"] = json!(quality.unwrap_or(95)); }
            let options = options.to_string();
            let mut frame = match &cube {
                Some((lut, strength)) => photo.export_encoded_external(&settings, &options, lut, *strength),
                None => photo.export_encoded_look(&settings, &options, &look),
            }
                .map_err(|_| Failure {code:"encode",message:"recipe validation or encoding failed"})?;
            let mime = match format.as_str() { "png16"=>"image/png", "tiff16"=>"image/tiff", _=>"image/jpeg" };
            owned_bytes = frame.take_bytes();
            (format.as_str(),frame.width(),frame.height(),3,if format=="jpeg" {8} else {16},0,mime,&owned_bytes)
        }
    };
    let render_ms = start.elapsed().as_secs_f64()*1000.0;
    if let Some(photo) = &photo { photo.clear_cache(); }
    drop(photo);
    if bytes.len() + pre_look_rgba.len() > MAX_OUTPUT || width > PHOTO_SIDE || height > PHOTO_SIDE
        || u64::from(width) * u64::from(height) > MAX_PHOTO_PIXELS {
        return fail("limits", "rendered output exceeds limit");
    }
    let mut response = identity(Some(r), "ok");
    response["source"] = source;
    response["output"] = json!({"format":format,"width":width,"height":height,"channels":channels,"bitDepth":depth,
        "orientation":1,"byteLength":bytes.len(),"sha256":sha(bytes),"stride":stride,"mime":mime});
    if let Some(descriptor) = &r.cube { response["cube"] = json!(descriptor); }
    if r.measure_brightness {
        response["preLookRgba"] = json!({"byteLength":pre_look_rgba.len(),"sha256":sha(&pre_look_rgba)});
    }
    response["metrics"] = json!({"decodeMs":decode_ms,"renderMs":render_ms,"inputBytes":input_bytes,"retainedInputBytes":0,"cacheBytes":0});
    send(out,&response,bytes,&pre_look_rgba)
}
fn main() -> ExitCode {
    let stdout = io::stdout();
    let mut out = stdout.lock();
    let ready = json!({"protocol":1,"event":"ready","rendererFingerprint":RENDERER,"pid":std::process::id(),
        "limits":{"jsonBytes":MAX_JSON,"inputBytes":MAX_INPUT,"outputBytes":MAX_OUTPUT,"recipeBytes":MAX_RECIPE,
            "pixels":MAX_PHOTO_PIXELS,"previewSide":PREVIEW_SIDE,"outputSide":PHOTO_SIDE}});
    if send(&mut out,&ready,&[],&[]).is_err() { return ExitCode::from(2); }
    let mut request = None;
    let result = (|| {
        if std::env::args_os().len() != 1 { return fail("protocol", "helper accepts no arguments"); }
        let (r,source,cube) = read_request(&mut io::stdin().lock())?;
        // An invalid identity must not be echoed as a trusted correlation key.
        validate(&r,&source,&cube)?;
        request = Some(r);
        process(request.as_ref().unwrap(),source,cube,&mut out)
    })();
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            let mut response = identity(request.as_ref(),"error");
            response["error"] = json!({"code":e.code,"message":e.message});
            let _ = send(&mut out,&response,&[],&[]);
            ExitCode::from(2)
        }
    }
}
