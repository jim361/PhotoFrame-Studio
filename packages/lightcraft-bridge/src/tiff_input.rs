//! A deliberately narrow TIFF admission boundary; no tolerant metadata parser is used here.
use std::collections::BTreeMap;
use lightcraft_codecs::{Decoded, Format, SpaceOrigin};

pub(super) const MAX_BYTES: usize = 20 * 1024 * 1024;
const MAX_ENTRIES: usize = 128;
const MAX_STRIPS: u64 = 65_536;

#[derive(Clone, Copy)]
struct Reader<'a> { bytes: &'a [u8], le: bool }
impl Reader<'_> {
    fn span(&self, start: usize, len: usize) -> Result<&[u8], String> {
        let end = start.checked_add(len).ok_or("TIFF 정보가 파일 범위를 벗어났습니다. 파일을 다시 저장해 주세요.")?;
        self.bytes.get(start..end).ok_or_else(|| "TIFF 정보나 이미지 데이터가 파일 범위를 벗어났습니다. 파일이 잘렸을 수 있습니다.".into())
    }
    fn u16(&self, p: usize) -> Result<u16, String> {
        let b: [u8; 2] = self.span(p, 2)?.try_into().unwrap();
        Ok(if self.le { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    }
    fn u32(&self, p: usize) -> Result<u32, String> {
        let b: [u8; 4] = self.span(p, 4)?.try_into().unwrap();
        Ok(if self.le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }
}
#[derive(Clone, Copy)]
struct Entry { typ: u16, count: u32, start: usize, len: usize }
impl Entry {
    fn uint(self, r: Reader<'_>, index: u32) -> Result<u32, String> {
        if index >= self.count { return Err("TIFF 태그의 값 개수가 부족합니다.".into()); }
        match self.typ {
            3 => r.u16(self.start + index as usize * 2).map(u32::from),
            4 => r.u32(self.start + index as usize * 4),
            _ => Err("TIFF 이미지 정보 형식이 올바르지 않습니다. 표준 16비트 RGB TIFF로 다시 저장해 주세요.".into()),
        }
    }
    fn scalar(self, r: Reader<'_>) -> Result<u32, String> {
        if self.count != 1 { return Err("TIFF 단일 수치 태그의 값 개수는 1이어야 합니다.".into()); }
        self.uint(r, 0)
    }
}
fn required(entries: &BTreeMap<u16, Entry>, id: u16) -> Result<Entry, String> {
    let label = match id {256=>"사진 너비",257=>"사진 높이",258=>"채널 비트수",259=>"압축 방식",262=>"색상 방식",
        273=>"이미지 데이터 위치",277=>"색상 채널 수",278=>"이미지 행",279=>"이미지 데이터 길이",_=>"이미지"};
    entries.get(&id).copied().ok_or_else(|| format!("TIFF에 필요한 {label} 정보가 없습니다. 파일을 다시 저장해 주세요."))
}
fn scalar(entries: &BTreeMap<u16, Entry>, id: u16, r: Reader<'_>, default: u32) -> Result<u32, String> {
    entries.get(&id).map_or(Ok(default), |e| e.scalar(r))
}
fn overlaps(a: (usize, usize), b: (usize, usize)) -> bool { a.0 < b.1 && b.0 < a.1 }
fn dimensions(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > super::MAX_PIXELS {
        return Err("TIFF 원본 치수는 양수이며 1,200만 화소 이하여야 합니다.".into());
    }
    Ok(())
}

pub(super) struct Descriptor {
    width: u32, height: u32, orientation: u16, icc: Option<(usize, usize)>,
}
impl Descriptor {
    pub(super) fn check_decoded(&self, bytes: &[u8], d: &Decoded) -> Result<(), String> {
        if d.format != Format::Tiff || d.width != self.width || d.height != self.height
            || d.source_width != self.width || d.source_height != self.height
            || d.image.width != self.width as usize || d.image.height != self.height as usize
            || d.orientation != self.orientation || d.bit_depth != 16 || d.float
            || d.has_alpha || d.alpha.is_some() || d.grayscale || d.cmyk {
            return Err("TIFF 사전 검사와 전체 원본 디코드의 치수·방향·RGB16 형식이 일치하지 않습니다.".into());
        }
        match self.icc {
            Some((start, len)) if matches!(d.space.origin, SpaceOrigin::IccMatrixTrc | SpaceOrigin::IccCms)
                && d.icc.as_deref() == Some(&bytes[start..start + len]) => Ok(()),
            Some(_) => Err("TIFF 색상 프로파일(ICC)을 적용하지 못했습니다. RGB ICC를 포함해 다시 저장해 주세요.".into()),
            None if d.space.origin == SpaceOrigin::Untagged && d.icc.is_none() => Ok(()),
            None => Err("TIFF의 ICC 선언과 디코드 색 출처가 일치하지 않습니다.".into()),
        }
    }
    pub(super) fn oriented_size(&self) -> (usize, usize) {
        if self.orientation >= 5 { (self.height as usize, self.width as usize) }
        else { (self.width as usize, self.height as usize) }
    }
}

/// None leaves the existing JPEG/PNG path untouched. TIFF-like formats fail closed.
pub(super) fn preflight(bytes: &[u8]) -> Result<Option<Descriptor>, String> {
    let le = match bytes.get(..4) {
        Some(b"II*\0") => true,
        Some(b"MM\0*") => false,
        Some(b"II+\0" | b"MM\0+") => return Err("BigTIFF는 아직 지원하지 않습니다. 일반 TIFF의 16비트 RGB로 저장해 주세요.".into()),
        Some(b"IIRO" | b"IIRS" | b"MMOR" | b"IIU\0") => return Err("TIFF 형태의 카메라 RAW는 지원하지 않습니다.".into()),
        _ => return Ok(None),
    };
    if bytes.len() > MAX_BYTES { return Err("TIFF 원본은 20 MiB 이하여야 합니다.".into()); }
    let r = Reader { bytes, le };
    let off = usize::try_from(r.u32(4)?).map_err(|_| "TIFF IFD offset이 너무 큽니다.")?;
    if off < 8 { return Err("TIFF 정보가 파일 헤더와 겹칩니다. 파일을 다시 저장해 주세요.".into()); }
    let count = r.u16(off)? as usize;
    if count == 0 || count > MAX_ENTRIES { return Err("TIFF 정보 블록이 비어 있거나 너무 복잡합니다. 표준 TIFF로 다시 저장해 주세요.".into()); }
    let table_len = count.checked_mul(12).and_then(|n| n.checked_add(6)).ok_or("TIFF IFD table 크기가 넘쳤습니다.")?;
    r.span(off, table_len)?;
    let next = r.u32(off + 2 + count * 12)?;
    if next != 0 { return Err("여러 이미지나 페이지가 있는 TIFF는 아직 지원하지 않습니다. 한 장의 사진으로 저장해 주세요.".into()); }
    let mut entries = BTreeMap::new();
    for i in 0..count {
        let p = off + 2 + i * 12;
        let tag = r.u16(p)?; let typ = r.u16(p + 2)?; let n = r.u32(p + 4)?;
        if entries.contains_key(&tag) { return Err("TIFF 정보가 중복되어 읽을 수 없습니다. 파일을 다시 저장해 주세요.".into()); }
        if entries.keys().next_back().is_some_and(|last| tag < *last) {
            return Err("TIFF 정보 순서가 올바르지 않습니다. 표준 TIFF로 다시 저장해 주세요.".into());
        }
        if tag == 34675 && !matches!(typ, 1 | 7) { return Err("TIFF 색상 프로파일(ICC)의 저장 형식이 올바르지 않습니다. RGB ICC를 포함해 다시 저장해 주세요.".into()); }
        let unit = match typ {
            1 | 2 | 6 | 7 => 1u64, 3 | 8 => 2, 4 | 9 | 11 => 4, 5 | 10 | 12 => 8,
            _ => return Err("이 TIFF 정보 형식은 아직 지원하지 않습니다. 표준 16비트 RGB TIFF로 다시 저장해 주세요.".into()),
        };
        if n == 0 { return Err("TIFF 정보의 값 개수가 올바르지 않습니다. 파일을 다시 저장해 주세요.".into()); }
        let len = usize::try_from(u64::from(n) * unit).map_err(|_| "TIFF 태그 값 크기가 주소 범위를 넘었습니다.")?;
        let start = if len <= 4 { p + 8 } else { r.u32(p + 8)? as usize };
        r.span(start, len)?;
        // The pinned decoder ignores FillOrder; accepting other bit orders corrupts pixels.
        if tag == 266 && (typ != 3 || n != 1 || r.u16(start)? != 1) {
            return Err("이 TIFF의 픽셀 비트 순서는 아직 지원하지 않습니다. 일반 비트 순서의 16비트 RGB TIFF로 다시 저장해 주세요.".into());
        }
        // No hidden image/metadata IFDs or alternate colour interpretation in the first contract.
        if tag == 330 {
            return Err("하위 이미지나 별도 미리보기가 있는 TIFF는 아직 지원하지 않습니다. 한 장의 사진으로 저장해 주세요.".into());
        }
        if matches!(tag, 34665 | 34853 | 40965) {
            return Err("별도 촬영정보 블록을 가진 TIFF는 아직 지원하지 않습니다. 촬영정보 블록 없이 다시 저장해 주세요.".into());
        }
        if matches!(tag, 33421 | 33422 | 50706..=51199) {
            return Err("DNG·CFA·카메라 RAW가 포함된 TIFF는 지원하지 않습니다. 일반 16비트 RGB 사진으로 변환해 주세요.".into());
        }
        if tag == 338 { return Err("투명도(alpha)가 포함된 TIFF는 아직 지원하지 않습니다. 불투명한 16비트 RGB로 저장해 주세요.".into()); }
        if matches!(tag, 322..=325) { return Err("타일 방식의 TIFF는 아직 지원하지 않습니다. 일반 행 묶음 방식으로 저장해 주세요.".into()); }
        if matches!(tag, 513 | 514) { return Err("별도 미리보기가 포함된 TIFF는 아직 지원하지 않습니다. 한 장의 사진으로 저장해 주세요.".into()); }
        if matches!(tag, 301 | 318 | 319) { return Err("ICC 외의 대체 색상 정보가 있는 TIFF는 아직 지원하지 않습니다. RGB ICC를 포함해 저장해 주세요.".into()); }
        if matches!(tag, 288 | 289) { return Err("사용하지 않는 데이터 블록이 있는 TIFF는 아직 지원하지 않습니다. 표준 TIFF로 다시 저장해 주세요.".into()); }
        entries.insert(tag, Entry { typ, count: n, start, len });
    }
    for (&tag, e) in &entries {
        let valid_type = match tag {
            256 | 257 | 273 | 278 | 279 => matches!(e.typ, 3 | 4),
            258 | 259 | 262 | 274 | 277 | 284 | 317 | 339 | 255 => e.typ == 3,
            254 => e.typ == 4,
            _ => true,
        };
        if !valid_type { return Err("TIFF 이미지 정보 형식이 올바르지 않습니다. 표준 16비트 RGB TIFF로 다시 저장해 주세요.".into()); }
    }
    let width = required(&entries, 256)?.scalar(r)?;
    let height = required(&entries, 257)?.scalar(r)?;
    dimensions(width, height)?;
    for (tag, want) in [(262, 2), (277, 3)] {
        if required(&entries, tag)?.scalar(r)? != want { return Err("TIFF는 3개 색상 채널의 RGB 사진만 지원합니다. 흑백·CMYK 대신 16비트 RGB로 저장해 주세요.".into()); }
    }
    let bits = required(&entries, 258)?;
    if bits.typ != 3 || bits.count != 3 || (0..3).any(|i| bits.uint(r, i) != Ok(16)) {
        return Err("TIFF는 채널별 16비트 RGB만 지원합니다. 16비트 RGB로 다시 저장해 주세요.".into());
    }
    if let Some(e) = entries.get(&339) {
        if e.typ != 3 || e.count != 3 || (0..3).any(|i| e.uint(r, i) != Ok(1)) {
            return Err("실수형·부호 있는 TIFF 픽셀은 아직 지원하지 않습니다. 정수형 16비트 RGB로 저장해 주세요.".into());
        }
    }
    if scalar(&entries, 284, r, 1)? != 1 { return Err("색상 채널이 분리 저장된 TIFF는 아직 지원하지 않습니다. 채널을 함께 저장하는 방식으로 다시 저장해 주세요.".into()); }
    let orientation = scalar(&entries, 274, r, 1)?;
    if !(1..=8).contains(&orientation) { return Err("TIFF 방향 정보가 올바르지 않습니다. 방향을 적용해 다시 저장해 주세요.".into()); }
    if scalar(&entries, 254, r, 0)? != 0 || scalar(&entries, 255, r, 1)? != 1 || entries.contains_key(&297) {
        return Err("축소 미리보기·문서 페이지·마스크용 TIFF는 아직 지원하지 않습니다. 일반 사진으로 저장해 주세요.".into());
    }
    let compression = required(&entries, 259)?.scalar(r)?;
    let predictor = scalar(&entries, 317, r, 1)?;
    // 32946 is the legacy Deflate tag; the pinned decoder shares its reader with 8.
    if !matches!((compression, predictor), (1, 1) | (5 | 8 | 32946, 1 | 2) | (32773, 1)) {
        return Err("이 TIFF 압축 방식은 아직 지원하지 않습니다. 무압축·LZW·ZIP·PackBits의 16비트 RGB로 저장해 주세요.".into());
    }
    let rows = required(&entries, 278)?.scalar(r)?;
    if rows == 0 { return Err("TIFF 이미지 행 정보가 올바르지 않습니다. 파일을 다시 저장해 주세요.".into()); }
    let strips = u64::from(height).div_ceil(u64::from(rows));
    if strips > MAX_STRIPS { return Err("TIFF 이미지 데이터가 너무 잘게 나뉘어 있습니다. 표준 설정으로 다시 저장해 주세요.".into()); }
    let offsets = required(&entries, 273)?; let lengths = required(&entries, 279)?;
    if u64::from(offsets.count) != strips || u64::from(lengths.count) != strips {
        return Err("TIFF 이미지 데이터 묶음의 개수가 사진 크기와 일치하지 않습니다. 파일을 다시 저장해 주세요.".into());
    }
    let mut ranges = Vec::with_capacity(strips as usize);
    for i in 0..strips as u32 {
        let start = offsets.uint(r, i)? as usize; let len = lengths.uint(r, i)? as usize;
        if len == 0 { return Err("TIFF 이미지 데이터 길이가 잘못됐습니다. 파일을 다시 저장해 주세요.".into()); }
        r.span(start, len)?;
        let range = (start, start + len);
        if overlaps(range, (0, 8)) || overlaps(range, (off, off + table_len))
            || entries.values().any(|e| e.len > 4 && overlaps(range, (e.start, e.start + e.len))) {
            return Err("TIFF 이미지 데이터가 파일의 다른 정보와 겹칩니다. 파일이 손상됐을 수 있습니다.".into());
        }
        if compression == 1 {
            let first_row = u64::from(i) * u64::from(rows);
            let actual_rows = u64::from(rows).min(u64::from(height) - first_row);
            if len as u64 != u64::from(width) * 6 * actual_rows { return Err("비압축 TIFF 이미지 데이터 길이가 사진 크기와 다릅니다. 파일을 다시 저장해 주세요.".into()); }
        }
        ranges.push(range);
    }
    ranges.sort_unstable();
    if ranges.windows(2).any(|w| overlaps(w[0], w[1])) { return Err("TIFF 이미지 데이터끼리 겹칩니다. 파일이 손상됐을 수 있습니다.".into()); }
    let icc = if let Some(e) = entries.get(&34675) {
        if !matches!(e.typ, 1 | 7) { return Err("TIFF 색상 프로파일(ICC)의 저장 형식이 올바르지 않습니다. RGB ICC를 포함해 다시 저장해 주세요.".into()); }
        // Check the declared ICC header before the codec attempts a best-effort recovery.
        let profile = &bytes[e.start..e.start + e.len];
        if profile.len() < 128 || &profile[36..40] != b"acsp" ||
            !(128..=profile.len()).contains(&(u32::from_be_bytes(profile[..4].try_into().unwrap()) as usize)) {
            return Err("TIFF 색상 프로파일(ICC)의 헤더가 올바르지 않습니다.".into());
        }
        Some((e.start, e.len))
    } else { None };
    Ok(Some(Descriptor { width, height, orientation: orientation as u16, icc }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn non_tiff_does_not_enter_new_boundary() {
        assert!(preflight(b"\x89PNG\r\n\x1a\n").unwrap().is_none());
        assert!(preflight(b"\xff\xd8\xff\xe0").unwrap().is_none());
        assert!(preflight(b"II+\0").is_err());
        assert!(preflight(b"II*\0").is_err());
    }
    #[test]
    fn source_pixel_budget_has_exact_unsigned_boundaries() {
        assert!(dimensions(11_999_999, 1).is_ok());
        assert!(dimensions(12_000_000, 1).is_ok());
        assert!(dimensions(12_000_001, 1).is_err());
        assert!(dimensions(u32::MAX, u32::MAX).is_err());
        assert!(dimensions(0, 1).is_err());
    }
}
