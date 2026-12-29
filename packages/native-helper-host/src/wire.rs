use crate::{ExpectedSource, Operation, Rejection, RenderOptions, Request};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};

const MAX_JSON: usize = 262_144;
const MAX_INPUT: usize = 128 * 1024 * 1024;
const MAX_TIFF_INPUT: usize = 20 * 1024 * 1024;
pub const MAX_CUBE_BYTES: usize = 32 * 1024 * 1024;
const BRIGHTNESS_PIXELS: u64 = 16_384;
const MAX_OUTPUT: usize = 384 * 1024 * 1024;
const MAX_RECIPE: usize = 100_000;
const MAX_TIFF_PIXELS: u64 = 12_000_000;
const MAX_PHOTO_PIXELS: u64 = 64_000_000;
const PREVIEW_SIDE: u32 = 4096;
const OUTPUT_SIDE: u32 = 12_288;
pub(crate) const MAX_GENERATION: u64 = 9_007_199_254_740_991;

pub(crate) fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(crate) fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn pixels(width: u32, height: u32) -> u64 {
    u64::from(width) * u64::from(height)
}

fn source_limits(bytes: &[u8]) -> (usize, u64) {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) || bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        (MAX_INPUT, MAX_PHOTO_PIXELS)
    } else {
        (MAX_TIFF_INPUT, MAX_TIFF_PIXELS)
    }
}

fn source_shape(value: &ExpectedSource, max_pixels: u64) -> bool {
    let oriented = match value.orientation {
        1..=4 => (value.width, value.height),
        5..=8 => (value.height, value.width),
        _ => return false,
    };
    let count = pixels(value.width, value.height);
    (1..=max_pixels).contains(&count)
        && (count <= MAX_TIFF_PIXELS || value.width.max(value.height) <= OUTPUT_SIDE)
        && oriented == (value.oriented_width, value.oriented_height)
}

pub(crate) fn validate(request: &Request, options: &RenderOptions) -> Result<(), Rejection> {
    let id = &request.key.request_id;
    if !(1..=64).contains(&id.len())
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || request.key.source_generation > MAX_GENERATION
    {
        return Err(Rejection::Invalid("request identity"));
    }
    let (source_bytes, source_pixels) = source_limits(&request.source);
    if !(1..=source_bytes).contains(&request.source.len()) || request.recipe.len() > MAX_RECIPE {
        return Err(Rejection::Invalid("request length"));
    }
    if let Some(cube) = &options.cube {
        let descriptor = &cube.descriptor;
        if matches!(request.operation, Operation::Inspect)
            || !(1..=MAX_CUBE_BYTES).contains(&cube.bytes.len())
            || descriptor.byte_length != cube.bytes.len()
            || descriptor.strength > 100
            || !valid_hash(&descriptor.sha256)
            || sha(&cube.bytes) != descriptor.sha256
        {
            return Err(Rejection::Invalid("cube payload"));
        }
    }
    if options.measure_brightness && !matches!(request.operation, Operation::Preview { .. } | Operation::Detail { .. }) {
        return Err(Rejection::Invalid("brightness operation"));
    }
    if request.expected.as_ref().is_some_and(|e| !source_shape(e, source_pixels)) {
        return Err(Rejection::Invalid("expected source"));
    }
    let fits = |w, h, limit| (1..=limit).contains(&w) && (1..=limit).contains(&h);
    let valid = match request.operation {
        Operation::Inspect => request.recipe.is_empty(),
        Operation::Preview {
            max_width,
            max_height,
        } => fits(max_width, max_height, PREVIEW_SIDE),
        Operation::Detail {
            max_width,
            max_height,
        } => fits(max_width, max_height, OUTPUT_SIDE),
        Operation::Encode {
            format,
            max_edge,
            quality,
        } => {
            fits(max_edge, max_edge, OUTPUT_SIDE)
                && quality.is_none_or(|q| format == EncodeFormat::Jpeg && (1..=100).contains(&q))
        }
    };
    if !valid {
        return Err(Rejection::Invalid("operation"));
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EncodeFormat {
    Rgb16,
    Png16,
    Tiff16,
    Jpeg,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutputFormat {
    None,
    Rgba8,
    Rgb16,
    Png16,
    Tiff16,
    Jpeg,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    Protocol,
    Limits,
    Renderer,
    SourceHash,
    RecipeHash,
    CubeHash,
    Cube,
    SourceMetadata,
    Decode,
    Render,
    Encode,
    Io,
    Internal,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SourceMetadata {
    pub width: u32,
    pub height: u32,
    pub oriented_width: u32,
    pub oriented_height: u32,
    pub orientation: u8,
    pub bit_depth: u8,
    pub color_origin: String,
    pub color_space: String,
}

impl SourceMetadata {
    pub fn expected(&self) -> ExpectedSource {
        ExpectedSource {
            width: self.width,
            height: self.height,
            oriented_width: self.oriented_width,
            oriented_height: self.oriented_height,
            orientation: self.orientation,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct OutputMetadata {
    pub format: OutputFormat,
    pub width: u32,
    pub height: u32,
    pub channels: u8,
    pub bit_depth: u8,
    pub orientation: u8,
    pub byte_length: usize,
    pub sha256: String,
    pub stride: u32,
    pub mime: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Metrics {
    pub decode_ms: f64,
    pub render_ms: f64,
    pub input_bytes: usize,
    pub retained_input_bytes: usize,
    pub cache_bytes: usize,
}

pub struct ResultImage {
    pub source: SourceMetadata,
    pub output: OutputMetadata,
    pub metrics: Metrics,
    pub payload: Vec<u8>,
    pub pre_look_rgba: Option<BrightnessSample>,
}

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CubeDescriptor {
    pub byte_length: usize,
    pub sha256: String,
    pub strength: u8,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SampleDescriptor {
    pub byte_length: usize,
    pub sha256: String,
}

pub struct BrightnessSample {
    pub descriptor: SampleDescriptor,
    pub bytes: Vec<u8>,
}

fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

fn is_false(value: &bool) -> bool { !*value }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Header<'a> {
    protocol: u32,
    request_id: &'a str,
    source_generation: u64,
    renderer_fingerprint: &'a str,
    source: RequestSource<'a>,
    recipe: &'a str,
    recipe_sha256: String,
    operation: Operation,
    #[serde(skip_serializing_if = "Option::is_none")]
    cube: Option<&'a CubeDescriptor>,
    #[serde(skip_serializing_if = "is_false")]
    measure_brightness: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestSource<'a> {
    byte_length: usize,
    sha256: String,
    #[serde(skip)]
    max_pixels: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    expected: Option<&'a ExpectedSource>,
}

impl<'a> Header<'a> {
    pub fn new(request: &'a Request, options: &'a RenderOptions, renderer_fingerprint: &'a str) -> Self {
        Self {
            protocol: 1,
            request_id: &request.key.request_id,
            source_generation: request.key.source_generation,
            renderer_fingerprint,
            source: RequestSource {
                byte_length: request.source.len(),
                sha256: sha(&request.source),
                max_pixels: source_limits(&request.source).1,
                expected: request.expected.as_ref(),
            },
            recipe: &request.recipe,
            recipe_sha256: sha(request.recipe.as_bytes()),
            operation: request.operation,
            cube: options.cube.as_ref().map(|cube| &cube.descriptor),
            measure_brightness: options.measure_brightness,
        }
    }

    pub fn json(&self) -> Result<Vec<u8>, Rejection> {
        let json = serde_json::to_vec(self).map_err(|_| Rejection::Invalid("request JSON"))?;
        if json.len() > MAX_JSON {
            return Err(Rejection::Invalid("request JSON length"));
        }
        Ok(json)
    }

    fn identity(&self, id: &str, generation: u64, source: &str, recipe: &str) -> bool {
        id == self.request_id
            && generation == self.source_generation
            && source == self.source.sha256
            && recipe == self.recipe_sha256
    }
}

pub(crate) fn write(mut stdin: impl Write, json: &[u8], source: &[u8], cube: &[u8]) -> io::Result<()> {
    stdin.write_all(&(json.len() as u32).to_le_bytes())?;
    stdin.write_all(&((source.len() + cube.len()) as u32).to_le_bytes())?;
    stdin.write_all(json)?;
    stdin.write_all(source)?;
    stdin.write_all(cube)
}

#[derive(Deserialize)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Event {
    Ready {
        protocol: u32,
        renderer_fingerprint: String,
        pid: u32,
        limits: Limits,
    },
    Processing {
        protocol: u32,
        renderer_fingerprint: String,
        request_id: String,
        source_generation: u64,
        source_sha256: String,
        recipe_sha256: String,
        stage: Stage,
    },
    Ok {
        protocol: u32,
        renderer_fingerprint: String,
        request_id: String,
        source_generation: u64,
        source_sha256: String,
        recipe_sha256: String,
        source: SourceMetadata,
        output: OutputMetadata,
        metrics: Metrics,
        #[serde(default, deserialize_with = "present")]
        cube: Option<CubeDescriptor>,
        #[serde(default, deserialize_with = "present")]
        pre_look_rgba: Option<SampleDescriptor>,
    },
    Error {
        protocol: u32,
        renderer_fingerprint: String,
        #[serde(deserialize_with = "Deserialize::deserialize")]
        request_id: Option<String>,
        #[serde(deserialize_with = "Deserialize::deserialize")]
        source_generation: Option<u64>,
        #[serde(deserialize_with = "Deserialize::deserialize")]
        source_sha256: Option<String>,
        #[serde(deserialize_with = "Deserialize::deserialize")]
        recipe_sha256: Option<String>,
        error: ErrorBody,
    },
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Limits {
    json_bytes: usize,
    input_bytes: usize,
    output_bytes: usize,
    recipe_bytes: usize,
    pixels: u64,
    preview_side: u32,
    output_side: u32,
}

const LIMITS: Limits = Limits {
    json_bytes: MAX_JSON,
    input_bytes: MAX_INPUT,
    output_bytes: MAX_OUTPUT,
    recipe_bytes: MAX_RECIPE,
    pixels: MAX_PHOTO_PIXELS,
    preview_side: PREVIEW_SIDE,
    output_side: OUTPUT_SIDE,
};

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub(crate) enum Stage {
    Decode = 1,
    Render = 2,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ErrorBody {
    code: ErrorCode,
    message: String,
}

pub(crate) enum Terminal {
    Ok(ResultImage),
    Error(ErrorCode),
}

#[derive(Debug)]
pub(crate) enum ReadError {
    MissingTerminal,
    Invalid(&'static str),
    Io,
}

type ReadResult<T> = Result<T, ReadError>;

fn exact(reader: &mut impl Read, buf: &mut [u8], invalid: &'static str) -> ReadResult<()> {
    reader.read_exact(buf).map_err(|error| {
        if error.kind() == io::ErrorKind::UnexpectedEof {
            ReadError::Invalid(invalid)
        } else {
            ReadError::Io
        }
    })
}

fn next_byte(reader: &mut impl Read) -> ReadResult<Option<u8>> {
    let mut byte = [0];
    loop {
        match reader.read(&mut byte) {
            Ok(0) => return Ok(None),
            Ok(_) => return Ok(Some(byte[0])),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return Err(ReadError::Io),
        }
    }
}

pub(crate) fn read(
    stdout: impl Read,
    header: &Header<'_>,
    pid: u32,
    observe: impl Fn(Stage),
) -> ReadResult<Terminal> {
    let mut stdout = io::BufReader::new(stdout);
    let mut nonterminal = 0;
    let mut stage = None;
    let terminal = loop {
        let mut prefix = [0; 8];
        prefix[0] = next_byte(&mut stdout)?.ok_or(ReadError::MissingTerminal)?;
        exact(&mut stdout, &mut prefix[1..], "partial prefix")?;
        let json_len = u32::from_le_bytes(prefix[..4].try_into().unwrap()) as usize;
        let payload_len = u32::from_le_bytes(prefix[4..].try_into().unwrap()) as usize;
        if !(1..=MAX_JSON).contains(&json_len) || payload_len > MAX_OUTPUT {
            return Err(ReadError::Invalid("frame length"));
        }
        let mut json = vec![0; json_len];
        exact(&mut stdout, &mut json, "partial JSON")?;
        let event =
            serde_json::from_slice::<Event>(&json).map_err(|_| ReadError::Invalid("frame JSON"))?;
        let (protocol, renderer) = match &event {
            Event::Ready {
                protocol,
                renderer_fingerprint,
                ..
            }
            | Event::Processing {
                protocol,
                renderer_fingerprint,
                ..
            }
            | Event::Ok {
                protocol,
                renderer_fingerprint,
                ..
            }
            | Event::Error {
                protocol,
                renderer_fingerprint,
                ..
            } => (*protocol, renderer_fingerprint),
        };
        if protocol != 1 || renderer != header.renderer_fingerprint {
            return Err(ReadError::Invalid("protocol or renderer"));
        }
        if !matches!(event, Event::Ok { .. }) && payload_len != 0 {
            return Err(ReadError::Invalid("non-result payload"));
        }
        if (nonterminal == 0) != matches!(event, Event::Ready { .. }) {
            return Err(ReadError::Invalid("ready order"));
        }
        match event {
            Event::Ready {
                pid: actual,
                limits,
                ..
            } => {
                if actual != pid || limits != LIMITS {
                    return Err(ReadError::Invalid("ready PID or limits"));
                }
            }
            Event::Processing {
                request_id,
                source_generation,
                source_sha256,
                recipe_sha256,
                stage: next,
                ..
            } => {
                if !header.identity(
                    &request_id,
                    source_generation,
                    &source_sha256,
                    &recipe_sha256,
                ) {
                    return Err(ReadError::Invalid("processing identity"));
                }
                let ordered = match (&stage, &next) {
                    (None, Stage::Decode) => true,
                    (Some(Stage::Decode), Stage::Render) => {
                        !matches!(header.operation, Operation::Inspect)
                    }
                    _ => false,
                };
                if !ordered {
                    return Err(ReadError::Invalid("processing order"));
                }
                stage = Some(next);
                observe(next);
            }
            Event::Error {
                request_id,
                source_generation,
                source_sha256,
                recipe_sha256,
                error,
                ..
            } => {
                let valid_identity =
                    match (request_id, source_generation, source_sha256, recipe_sha256) {
                        (None, None, None, None) => stage.is_none(),
                        (Some(id), Some(generation), Some(source), Some(recipe)) => {
                            header.identity(&id, generation, &source, &recipe)
                        }
                        _ => false,
                    };
                if !valid_identity || error.message.len() > 4096 {
                    return Err(ReadError::Invalid("error identity or message length"));
                }
                break Terminal::Error(error.code);
            }
            Event::Ok {
                request_id,
                source_generation,
                source_sha256,
                recipe_sha256,
                source,
                output,
                metrics,
                cube,
                pre_look_rgba,
                ..
            } => {
                if !header.identity(
                    &request_id,
                    source_generation,
                    &source_sha256,
                    &recipe_sha256,
                ) {
                    return Err(ReadError::Invalid("result identity"));
                }
                let expected_stage = match header.operation {
                    Operation::Inspect => Stage::Decode,
                    _ => Stage::Render,
                };
                if stage != Some(expected_stage) {
                    return Err(ReadError::Invalid("result order"));
                }
                if cube.as_ref() != header.cube {
                    return Err(ReadError::Invalid("cube result identity"));
                }
                let sample_len = pre_look_rgba.as_ref().map_or(0, |sample| sample.byte_length);
                if payload_len.checked_sub(sample_len) != Some(output.byte_length) {
                    return Err(ReadError::Invalid("result payload length"));
                }
                validate_output(header, &source, &output, &metrics, output.byte_length)?;
                validate_sample(header, &output, pre_look_rgba.as_ref())?;
                let mut payload = vec![0; output.byte_length];
                exact(&mut stdout, &mut payload, "partial payload")?;
                if sha(&payload) != output.sha256 {
                    return Err(ReadError::Invalid("output SHA-256"));
                }
                if output.format == OutputFormat::Rgba8
                    && payload.chunks_exact(4).any(|pixel| pixel[3] != 255)
                {
                    return Err(ReadError::Invalid("output alpha"));
                }
                let pre_look_rgba = if let Some(descriptor) = pre_look_rgba {
                    let mut bytes = vec![0; sample_len];
                    exact(&mut stdout, &mut bytes, "partial brightness sample")?;
                    if sha(&bytes) != descriptor.sha256 || bytes.chunks_exact(4).any(|pixel| pixel[3] != 255) {
                        return Err(ReadError::Invalid("brightness sample SHA-256 or alpha"));
                    }
                    Some(BrightnessSample { descriptor, bytes })
                } else {
                    None
                };
                break Terminal::Ok(ResultImage {
                    source,
                    output,
                    metrics,
                    payload,
                    pre_look_rgba,
                });
            }
        }
        nonterminal += 1;
        if nonterminal > 8 {
            return Err(ReadError::Invalid("too many progress frames"));
        }
    };
    if next_byte(&mut stdout)?.is_some() {
        return Err(ReadError::Invalid("trailing stdout"));
    }
    Ok(terminal)
}

fn validate_sample(header: &Header<'_>, output: &OutputMetadata, sample: Option<&SampleDescriptor>) -> ReadResult<()> {
    match (header.measure_brightness, sample) {
        (false, None) => Ok(()),
        (true, Some(sample)) if output.format == OutputFormat::Rgba8 => {
            let count = pixels(output.width, output.height);
            let expected = count.div_ceil(count.div_ceil(BRIGHTNESS_PIXELS)) * 4;
            if sample.byte_length as u64 != expected || !valid_hash(&sample.sha256) {
                return Err(ReadError::Invalid("brightness sample metadata"));
            }
            Ok(())
        }
        _ => Err(ReadError::Invalid("unexpected or missing brightness sample")),
    }
}

fn validate_output(
    header: &Header<'_>,
    source: &SourceMetadata,
    output: &OutputMetadata,
    metrics: &Metrics,
    payload_len: usize,
) -> ReadResult<()> {
    let actual = source.expected();
    if !source_shape(&actual, header.source.max_pixels)
        || header.source.expected.is_some_and(|e| e != &actual)
        || source.bit_depth == 0
        || source.color_origin.is_empty()
        || source.color_space.is_empty()
    {
        return Err(ReadError::Invalid("source metadata"));
    }
    if metrics.input_bytes != header.source.byte_length
        || metrics.retained_input_bytes != 0
        || metrics.cache_bytes != 0
        || !metrics.decode_ms.is_finite()
        || metrics.decode_ms < 0.0
        || !metrics.render_ms.is_finite()
        || metrics.render_ms < 0.0
    {
        return Err(ReadError::Invalid("metrics"));
    }
    let (format, channels, depth, stride, mime, max_w, max_h) = match header.operation {
        Operation::Inspect => (
            OutputFormat::None,
            0,
            0,
            0,
            "application/octet-stream",
            0,
            0,
        ),
        Operation::Preview {
            max_width,
            max_height,
        }
        | Operation::Detail {
            max_width,
            max_height,
        } => (
            OutputFormat::Rgba8,
            4,
            8,
            output.width.saturating_mul(4),
            "application/octet-stream",
            max_width,
            max_height,
        ),
        Operation::Encode {
            format, max_edge, ..
        } => {
            let (format, depth, stride, mime) = match format {
                EncodeFormat::Rgb16 => (OutputFormat::Rgb16, 16, output.width.saturating_mul(6), "application/octet-stream"),
                EncodeFormat::Png16 => (OutputFormat::Png16, 16, 0, "image/png"),
                EncodeFormat::Tiff16 => (OutputFormat::Tiff16, 16, 0, "image/tiff"),
                EncodeFormat::Jpeg => (OutputFormat::Jpeg, 8, 0, "image/jpeg"),
            };
            (format, 3, depth, stride, mime, max_edge, max_edge)
        }
    };
    let count = pixels(output.width, output.height);
    let valid_len = match format {
        OutputFormat::None => payload_len == 0,
        OutputFormat::Rgba8 => payload_len as u64 == count.saturating_mul(4),
        OutputFormat::Rgb16 => payload_len as u64 == count.saturating_mul(6),
        _ => payload_len > 0,
    };
    if output.format != format
        || output.channels != channels
        || output.bit_depth != depth
        || output.stride != stride
        || output.mime != mime
        || output.orientation != 1
        || output.byte_length != payload_len
        || !valid_hash(&output.sha256)
        || !valid_len
        || output.width > max_w
        || output.height > max_h
        || count > MAX_PHOTO_PIXELS
        || (format != OutputFormat::None && count == 0)
    {
        return Err(ReadError::Invalid("output metadata"));
    }
    Ok(())
}

pub(crate) fn drain(mut stderr: impl Read, saved: &mut Vec<u8>) -> io::Result<()> {
    let mut buffer = [0; 8192];
    loop {
        let n = match stderr.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(n) => n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        saved.extend_from_slice(&buffer[..n.min(65_536 - saved.len())]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RequestKey;
    use std::sync::Arc;

    #[test]
    fn jpeg_png_sources_and_both_output_depths_allow_64mp() {
        let source = SourceMetadata {
            width: 8000, height: 8000, oriented_width: 8000, oriented_height: 8000,
            orientation: 1, bit_depth: 8, color_origin: "assumed".into(), color_space: "Srgb".into(),
        };
        let mut request = Request {
            key: RequestKey { request_id: "limits".into(), source_generation: 1 },
            source: Arc::from([0xff, 0xd8, 0xff, 0xe0]),
            recipe: String::new(),
            expected: Some(source.expected()),
            operation: Operation::Detail { max_width: OUTPUT_SIDE, max_height: OUTPUT_SIDE },
        };
        let options = RenderOptions::default();
        assert!(validate(&request, &options).is_ok());
        request.source = Arc::from(*b"\x89PNG\r\n\x1a\n");
        assert!(validate(&request, &options).is_ok());
        request.source = Arc::from(*b"II*\0");
        assert!(validate(&request, &options).is_err());
        request.source = Arc::from([0xff, 0xd8, 0xff, 0xe0]);

        let metrics = Metrics { decode_ms: 0.0, render_ms: 0.0, input_bytes: request.source.len(), retained_input_bytes: 0, cache_bytes: 0 };
        let mut output = OutputMetadata {
            format: OutputFormat::Rgba8, width: 8000, height: 8000, channels: 4, bit_depth: 8,
            orientation: 1, byte_length: 256_000_000, sha256: "a".repeat(64), stride: 32_000,
            mime: "application/octet-stream".into(),
        };
        assert!(validate_output(&Header::new(&request, &options, "renderer"), &source, &output, &metrics, output.byte_length).is_ok());

        request.operation = Operation::Encode { format: EncodeFormat::Rgb16, max_edge: OUTPUT_SIDE, quality: None };
        let header = Header::new(&request, &options, "renderer");
        output.format = OutputFormat::Rgb16;
        output.channels = 3;
        output.bit_depth = 16;
        output.stride = 48_000;
        output.byte_length = 384_000_000;
        assert!(output.byte_length <= MAX_OUTPUT);
        assert!(validate_output(&header, &source, &output, &metrics, output.byte_length).is_ok());

        output.height += 1;
        output.byte_length += output.stride as usize;
        assert!(validate_output(&header, &source, &output, &metrics, output.byte_length).is_err());
        output.height -= 1;
        output.byte_length -= output.stride as usize;
        output.byte_length += 2;
        assert!(validate_output(&header, &source, &output, &metrics, output.byte_length).is_err());
        output.byte_length -= 2;
        output.stride += 2;
        assert!(validate_output(&header, &source, &output, &metrics, output.byte_length).is_err());
    }

    #[test]
    fn source_limits_keep_tiff_and_legacy_wide_dimensions() {
        assert_eq!(source_limits(&[0xff, 0xd8, 0xff, 0xe0]), (128 * 1024 * 1024, 64_000_000));
        assert_eq!(source_limits(b"II*\0"), (20 * 1024 * 1024, 12_000_000));
        for (width, height, raster, tiff) in [
            (12_288, 5_000, true, false),
            (12_289, 5_000, false, false),
            (15_000, 800, true, true),
            (15_000, 801, false, false),
        ] {
            let source = ExpectedSource { width, height, oriented_width: height, oriented_height: width, orientation: 6 };
            assert_eq!(source_shape(&source, MAX_PHOTO_PIXELS), raster);
            assert_eq!(source_shape(&source, MAX_TIFF_PIXELS), tiff);
        }
    }
}
