use native_helper_host::{Cube, CubeDescriptor, MAX_CUBE_BYTES, RenderOptions};
use serde::Deserialize;
use sha2::{Digest, Sha256};

const MAX_SOURCE_BYTES: usize = 128 * 1024 * 1024;
pub const MAX_FRAME: usize = 8 + 262_144 + MAX_SOURCE_BYTES + MAX_CUBE_BYTES;
pub const WASM_SHA256: &str = "7f137977793666da655c40ebee2f32910c418516fe3d0ae45fb2e0d54c836bf9";
pub fn sha(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
pub fn hash(value: &str) -> bool { value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }

#[derive(Clone, Debug, Hash, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Key {
    pub request_id: String,
    pub source_generation: u64,
}
impl Key {
    pub fn valid(&self) -> bool {
        (1..=64).contains(&self.request_id.len()) && self.source_generation <= 9_007_199_254_740_991
            && self.request_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Expected {
    pub width: u32, pub height: u32, pub oriented_width: u32, pub oriented_height: u32, pub orientation: u8,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Source { pub byte_length: usize, pub sha256: String, #[serde(default, deserialize_with = "present")] pub expected: Option<Expected> }
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> { T::deserialize(d).map(Some) }
fn measure_brightness<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    if bool::deserialize(d)? { Ok(true) } else { Err(serde::de::Error::custom("measureBrightness must be true or absent")) }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "camelCase")]
pub enum Operation {
    Inspect {},
    #[serde(rename_all = "camelCase")]
    Preview { max_width: u32, max_height: u32 },
    #[serde(rename_all = "camelCase")]
    Detail { max_width: u32, max_height: u32 },
    #[serde(rename_all = "camelCase")]
    Encode { format: String, max_edge: u32, #[serde(default, deserialize_with = "present")] quality: Option<u8> },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Header {
    pub protocol: u32, pub request_id: String, pub source_generation: u64, pub renderer_fingerprint: String,
    pub source: Source, pub recipe: String, pub recipe_sha256: String, pub operation: Operation,
    #[serde(default, deserialize_with = "present")]
    cube: Option<CubeDescriptor>,
    #[serde(default, deserialize_with = "measure_brightness")]
    measure_brightness: bool,
}
impl Header {
    pub fn key(&self) -> Key { Key { request_id: self.request_id.clone(), source_generation: self.source_generation } }
}

pub fn parse(mut frame: Vec<u8>, renderer: &str) -> Result<(Header, Vec<u8>, RenderOptions), String> {
    if frame.len() < 9 || frame.len() > MAX_FRAME { return Err("native 요청 frame 크기가 올바르지 않습니다.".into()); }
    let json_size = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
    let payload_size = u32::from_le_bytes(frame[4..8].try_into().unwrap()) as usize;
    if !(1..=262_144).contains(&json_size) || !(1..=MAX_SOURCE_BYTES + MAX_CUBE_BYTES).contains(&payload_size)
        || frame.len() != 8 + json_size + payload_size { return Err("native 요청 길이가 올바르지 않습니다.".into()); }
    let mut header: Header = serde_json::from_slice(&frame[8..8 + json_size]).map_err(|_| "native 요청 JSON이 올바르지 않습니다.")?;
    let source_len = header.source.byte_length;
    let cube_len = header.cube.as_ref().map_or(0, |cube| cube.byte_length);
    let payload = &frame[8 + json_size..];
    if !(1..=MAX_SOURCE_BYTES).contains(&source_len)
        || header.cube.as_ref().is_some_and(|cube| !(1..=MAX_CUBE_BYTES).contains(&cube.byte_length))
        || source_len + cube_len != payload_size {
        return Err("native 원본 또는 LUT 길이가 요청과 일치하지 않습니다.".into());
    }
    if header.protocol != 1 || !header.key().valid() || header.renderer_fingerprint != renderer || !hash(renderer)
        || header.recipe.len() > 100_000
        || !hash(&header.source.sha256) || !hash(&header.recipe_sha256)
        || header.recipe_sha256 != sha(header.recipe.as_bytes()) || header.source.sha256 != sha(&payload[..source_len]) {
        return Err("native 요청의 원본·보정·처리기 식별 검증에 실패했습니다.".into());
    }
    if let Some(cube) = &header.cube {
        if matches!(header.operation, Operation::Inspect {}) || cube.strength > 100
            || !hash(&cube.sha256) || cube.sha256 != sha(&payload[source_len..]) {
            return Err("native LUT의 강도 또는 SHA-256이 올바르지 않습니다.".into());
        }
    }
    if header.measure_brightness && !matches!(header.operation, Operation::Preview { .. } | Operation::Detail { .. }) {
        return Err("native 밝기 표본은 미리보기에서만 요청할 수 있습니다.".into());
    }
    frame.drain(..8 + json_size);
    let cube = header.cube.take().map(|descriptor| Cube { descriptor, bytes: frame.split_off(source_len) });
    let measure_brightness = header.measure_brightness;
    Ok((header, frame, RenderOptions { cube, measure_brightness }))
}

#[cfg(test)]
pub fn frame(header: &serde_json::Value, payload: &[u8]) -> Result<Vec<u8>, String> {
    response_frame(header, payload, &[])
}

pub fn response_frame(header: &serde_json::Value, payload: &[u8], pre_look_rgba: &[u8]) -> Result<Vec<u8>, String> {
    let payload_len = payload.len() + pre_look_rgba.len();
    let (prefix, json) = response_metadata(header, payload_len)?;
    let mut result = Vec::with_capacity(prefix.len() + json.len() + payload_len);
    result.extend_from_slice(&prefix);
    result.extend_from_slice(&json);
    result.extend_from_slice(payload);
    result.extend_from_slice(pre_look_rgba);
    Ok(result)
}

pub fn response_metadata(header: &serde_json::Value, payload_len: usize) -> Result<([u8; 8], Vec<u8>), String> {
    let json = serde_json::to_vec(header).map_err(|_| "native 응답을 만들지 못했습니다.")?;
    if json.len() > 262_144 || payload_len > 384 * 1024 * 1024 { return Err("native 응답 한도를 초과했습니다.".into()); }
    let mut prefix = [0; 8];
    prefix[..4].copy_from_slice(&(json.len() as u32).to_le_bytes());
    prefix[4..].copy_from_slice(&(payload_len as u32).to_le_bytes());
    Ok((prefix, json))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn header() -> serde_json::Value { json!({"protocol":1,"requestId":"job-1","sourceGeneration":1,"rendererFingerprint":"a".repeat(64),
        "source":{"byteLength":3,"sha256":sha(b"abc")},"recipe":"{}","recipeSha256":sha(b"{}"),"operation":{"kind":"preview","maxWidth":100,"maxHeight":100}}) }
    #[test]
    fn source_and_recipe_identity_are_checked_before_engine_execution() {
        let request = frame(&header(), b"abc").unwrap(); let (h, bytes, options) = parse(request.clone(), &"a".repeat(64)).unwrap();
        assert_eq!(bytes, b"abc"); assert_eq!(h.request_id, "job-1");
        assert!(options.cube.is_none()); assert!(!options.measure_brightness);
        let mut corrupt = request.clone(); *corrupt.last_mut().unwrap() = 0; assert!(parse(corrupt, &"a".repeat(64)).is_err());
        assert!(parse(request, &"b".repeat(64)).is_err());
        let mut invalid = header(); invalid["recipe"] = json!("changed"); assert!(parse(frame(&invalid, b"abc").unwrap(), &"a".repeat(64)).is_err());
    }
    #[test]
    fn extra_truncated_unknown_and_duplicate_frames_are_rejected() {
        let mut request = frame(&header(), b"abc").unwrap(); request.push(0); assert!(parse(request, &"a".repeat(64)).is_err());
        let mut request = frame(&header(), b"abc").unwrap(); request.pop(); assert!(parse(request, &"a".repeat(64)).is_err());
        let mut invalid = header(); invalid["operation"]["path"] = json!("original.png"); assert!(parse(frame(&invalid, b"abc").unwrap(), &"a".repeat(64)).is_err());
        let mut invalid = header(); invalid["operation"] = json!({"kind":"inspect","path":"ignored"}); assert!(parse(frame(&invalid, b"abc").unwrap(), &"a".repeat(64)).is_err());
        let mut invalid = header(); invalid["source"]["expected"] = serde_json::Value::Null; assert!(parse(frame(&invalid, b"abc").unwrap(), &"a".repeat(64)).is_err());
        let json = serde_json::to_string(&header()).unwrap().replacen("{", "{\"protocol\":1,", 1);
        let mut request = Vec::new(); request.extend_from_slice(&(json.len() as u32).to_le_bytes()); request.extend_from_slice(&3_u32.to_le_bytes()); request.extend_from_slice(json.as_bytes()); request.extend_from_slice(b"abc");
        assert!(parse(request, &"a".repeat(64)).is_err());
    }

    #[test]
    fn cube_payload_is_bounded_and_brightness_is_preview_only() {
        let renderer = "a".repeat(64);
        let mut request = header();
        request["cube"] = json!({"byteLength":3,"sha256":sha(b"lut"),"strength":37});
        request["measureBrightness"] = json!(true);
        let (_, bytes, options) = parse(frame(&request, b"abclut").unwrap(), &renderer).unwrap();
        assert_eq!(bytes, b"abc");
        assert!(options.measure_brightness);
        let cube = options.cube.unwrap();
        assert_eq!(cube.bytes, b"lut");
        assert_eq!(cube.descriptor.strength, 37);
        for input in [b"abcLUt".as_slice(), b"abc", b"abclute"] {
            assert!(parse(frame(&request, input).unwrap(), &renderer).is_err());
        }
        let valid = request.clone();
        request["operation"] = json!({"kind":"encode","format":"jpeg","maxEdge":100});
        assert!(parse(frame(&request, b"abclut").unwrap(), &renderer).is_err());
        for cube in [json!(null), json!({"byteLength":0,"sha256":sha(b""),"strength":0}),
            json!({"byteLength":MAX_CUBE_BYTES+1,"sha256":sha(b"lut"),"strength":37}),
            json!({"byteLength":3,"sha256":sha(b"lut"),"strength":101}),
            json!({"byteLength":3,"sha256":sha(b"lut"),"strength":37,"path":"ignored"})] {
            let mut invalid = valid.clone(); invalid["cube"] = cube;
            assert!(parse(frame(&invalid, b"abclut").unwrap(), &renderer).is_err());
        }
        for flag in [json!(null), json!(false), json!(1)] {
            let mut invalid = valid.clone(); invalid["measureBrightness"] = flag;
            assert!(parse(frame(&invalid, b"abclut").unwrap(), &renderer).is_err());
        }
    }
}
