use std::sync::OnceLock;

use photoframe_lut::{Layout, Lut3d};
use serde::Deserialize;
use wasm_bindgen::prelude::*;

const TABLE_SIDE: usize = 33;
const TABLE_BYTES: usize = TABLE_SIDE.pow(3) * 12;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BundledLook {
    id: LookId,
    strength: u8,
}

#[wasm_bindgen]
pub struct ExternalLut {
    table: Lut3d,
}

#[wasm_bindgen]
impl ExternalLut {
    #[wasm_bindgen(constructor)]
    pub fn new(text: &str) -> Result<ExternalLut, String> {
        let table = Lut3d::parse_cube(text).map_err(|e| e.to_string())?;
        Ok(Self { table })
    }
}

enum Table<'a> {
    Bundled(LookId),
    External(&'a Lut3d),
}

pub(super) struct Look<'a> {
    table: Table<'a>,
    strength: u8,
}

#[derive(Deserialize)]
enum LookId {
    #[serde(rename = "amber-fade-v1")]
    AmberFade,
    #[serde(rename = "coastal-blue-v1")]
    CoastalBlue,
    #[serde(rename = "kodak-ektar-100-e4046-v1")]
    Ektar100,
    #[serde(rename = "kodak-gold-200-e7022-v1")]
    Gold200,
    #[serde(rename = "kodak-portra-400-e4050-v1")]
    Portra400,
    #[serde(rename = "silver-noir-v1")]
    SilverNoir,
}

impl<'a> Look<'a> {
    pub fn parse(json: &str) -> Result<Self, String> {
        if !json.trim_start().starts_with('{') {
            return Err("룩은 JSON 객체여야 합니다.".into());
        }
        let look: BundledLook = serde_json::from_str(json).map_err(|e| format!("룩 JSON 오류: {e}"))?;
        Self::new(Table::Bundled(look.id), look.strength)
    }

    pub fn external(lut: &'a ExternalLut, strength: u8) -> Result<Self, String> {
        Self::new(Table::External(&lut.table), strength)
    }

    fn new(table: Table<'a>, strength: u8) -> Result<Self, String> {
        if strength > 100 {
            return Err("룩 강도는 0~100의 정수여야 합니다.".into());
        }
        Ok(Self { table, strength })
    }

    pub fn parse_optional(json: &str) -> Result<Option<Self>, String> {
        if json.is_empty() { Ok(None) } else { Self::parse(json).map(Some) }
    }

    pub fn apply_rgba8(&self, rgba: &mut [u8]) -> Result<(), String> {
        if self.strength != 0 {
            self.table().apply_u8(rgba, Layout::Rgba, self.strength).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn apply_rgb16(&self, rgb: &mut [u16]) -> Result<(), String> {
        if self.strength != 0 {
            self.table().apply_u16(rgb, Layout::Rgb, self.strength).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn table(&self) -> &Lut3d {
        match &self.table {
            Table::Bundled(id) => id.table(),
            Table::External(table) => table,
        }
    }
}

impl LookId {
    fn table(&self) -> &'static Lut3d {
        macro_rules! bundled {
            ($id:literal) => {{
                static TABLE: OnceLock<Lut3d> = OnceLock::new();
                const BYTES: &[u8; TABLE_BYTES] = include_bytes!(concat!("../assets/table-", $id, ".f32le"));
                TABLE.get_or_init(|| {
                    let samples = BYTES.as_chunks::<12>().0.iter().map(|pixel| {
                        let channels = pixel.as_chunks::<4>().0;
                        std::array::from_fn(|channel| f32::from_le_bytes(channels[channel]))
                    }).collect();
                    Lut3d::from_table(TABLE_SIDE, samples).expect("validated bundled sRGB LUT")
                })
            }};
        }
        match self {
            LookId::AmberFade => bundled!("amber-fade-v1"),
            LookId::CoastalBlue => bundled!("coastal-blue-v1"),
            LookId::Ektar100 => bundled!("kodak-ektar-100-e4046-v1"),
            LookId::Gold200 => bundled!("kodak-gold-200-e7022-v1"),
            LookId::Portra400 => bundled!("kodak-portra-400-e4050-v1"),
            LookId::SilverNoir => bundled!("silver-noir-v1"),
        }
    }
}
