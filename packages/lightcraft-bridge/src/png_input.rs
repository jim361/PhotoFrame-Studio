//! Keep a discarded ICC or an unfinished PNG from silently becoming an untagged photo.
use super::PhotoLimits;

pub(super) fn preflight(bytes: &[u8], limits: &PhotoLimits) -> Result<bool, String> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") { return Ok(false); }
    let invalid = || "PNG 정보나 종료 블록이 손상됐거나 파일이 잘렸습니다. 다시 저장해 주세요.".to_string();
    let mut offset = 8usize;
    let mut icc = false;
    let mut image_or_palette = false;
    let mut image = false;
    while offset < bytes.len() {
        let header_end = offset.checked_add(8).ok_or_else(invalid)?;
        let header = bytes.get(offset..header_end).ok_or_else(invalid)?;
        let len = u32::from_be_bytes(header[..4].try_into().unwrap());
        if len > i32::MAX as u32 { return Err(invalid()); }
        let end = header_end.checked_add(len as usize).and_then(|n| n.checked_add(4)).ok_or_else(invalid)?;
        let chunk = bytes.get(header_end..end).ok_or_else(invalid)?;
        match &header[4..] {
            b"IHDR" => {
                if offset != 8 || len != 13 { return Err(invalid()); }
                let width = u32::from_be_bytes(chunk[..4].try_into().unwrap());
                let height = u32::from_be_bytes(chunk[4..8].try_into().unwrap());
                limits.check_raster_size("PNG", width, height)?;
            }
            b"iCCP" => {
                if icc || image_or_palette {
                    return Err("PNG 색상 프로파일(ICC)이 중복되거나 이미지·팔레트 뒤에 있습니다. RGB ICC 하나를 포함해 다시 저장해 주세요.".into());
                }
                icc = true;
            }
            b"PLTE" => image_or_palette = true,
            b"IDAT" => { image_or_palette = true; image = true; }
            b"IEND" => {
                if !image || len != 0 || chunk != [0xae, 0x42, 0x60, 0x82] { return Err(invalid()); }
                return Ok(icc);
            }
            _ => {}
        }
        offset = end;
    }
    Err(invalid())
}
