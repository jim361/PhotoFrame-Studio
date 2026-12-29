//! Strict admission before any upstream RAW probe or sample allocation.
use std::collections::BTreeMap;
use lightcraft_color::{Mat3, Xy};
use lightcraft_raw::{ColorData, RawInfo, Rect};
use crate::dng_jpeg;
use serde::Serialize;

pub(super) const MAX_BYTES: usize = 20 * 1024 * 1024;
pub(super) const MAX_SENSOR_PIXELS: u64 = 4_000_000;
const MAX_ENTRIES: usize = 96;
const MAX_METADATA: usize = 65_536;
const MAX_STRIPS: u32 = 4096;

#[derive(Clone, Copy)]
struct Reader<'a> { bytes: &'a [u8], le: bool }
impl Reader<'_> {
    fn span(&self, p: usize, n: usize) -> Result<&[u8], String> {
        self.bytes.get(p..p.checked_add(n).ok_or("DNG span overflow")?).ok_or("DNG truncated span".into())
    }
    fn u16(&self, p: usize) -> Result<u16, String> {
        let b = self.span(p, 2)?.try_into().unwrap();
        Ok(if self.le { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    }
    fn u32(&self, p: usize) -> Result<u32, String> {
        let b = self.span(p, 4)?.try_into().unwrap();
        Ok(if self.le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }
}
#[derive(Clone, Copy)]
struct Entry { typ: u16, count: u32, start: usize }
impl Entry {
    fn uint(self, r: Reader<'_>, i: u32) -> Result<u32, String> {
        if i >= self.count { return Err("DNG count".into()); }
        match self.typ { 1 => Ok(r.span(self.start + i as usize, 1)?[0] as u32),
            3 => r.u16(self.start + i as usize * 2).map(u32::from),
            4 => r.u32(self.start + i as usize * 4), _ => Err("DNG integer type".into()) }
    }
    fn number(self, r: Reader<'_>, i: u32) -> Result<f64, String> {
        if i >= self.count { return Err("DNG count".into()); }
        if !matches!(self.typ, 5 | 10) { return self.uint(r, i).map(f64::from); }
        let p = self.start + i as usize * 8;
        let (a, b) = (r.u32(p)?, r.u32(p + 4)?);
        let (a, b) = if self.typ == 10 { (a as i32 as f64, b as i32 as f64) } else { (a as f64, b as f64) };
        if b <= 0.0 { return Err("DNG rational denominator".into()); }
        Ok(a / b)
    }
}
fn overlap(a: (usize, usize), b: (usize, usize)) -> bool { a.0 < b.1 && b.0 < a.1 }
fn entry(e: &BTreeMap<u16, Entry>, tag: u16, types: &[u16], n: u32) -> Result<Entry, String> {
    let v = *e.get(&tag).ok_or_else(|| format!("DNG required tag {tag}"))?;
    if !types.contains(&v.typ) || v.count != n { return Err(format!("DNG tag {tag} type/count")); }
    Ok(v)
}
fn uint(e: &BTreeMap<u16, Entry>, r: Reader<'_>, tag: u16, types: &[u16]) -> Result<u32, String> {
    entry(e, tag, types, 1)?.uint(r, 0)
}

#[derive(Clone,Serialize)]
pub(super) struct Tile { pub offset:usize,pub bytes:usize,pub width:u32,pub height:u32,pub jpeg:dng_jpeg::Frame }

pub(super) struct Descriptor {
    pub bits:u32,pub compression:u16,pub linearized:bool,pub tiles:Vec<Tile>,
    pub width: usize, pub height: usize, pub active: Rect, pub crop: Rect, pub orientation: u16,
    pub black: f64, pub white: f64, pub color: ColorData, pub white_xy: Xy, pub white_source: &'static str,
    pub wb: WbCoordinates,
    pattern: [u8; 4],
}
pub(super) struct WbCoordinates {
    pub temperature:f64, pub tint:f64, pub xy_error:[f64;2], pub max_matrix_delta:f64,
}
impl Descriptor {
    pub fn check_jpeg_samples(&self,bytes:&[u8])->Result<(),String>{
        // All headers/entropy/ranges have passed preflight. One exact tile buffer at a time, <=8 MB.
        for tile in &self.tiles{
            let f=lightcraft_raw::ljpeg::decode(&bytes[tile.offset..tile.offset+tile.bytes],tile.jpeg.samples as usize)
                .map_err(|e|format!("DNG JPEG bounded sample check: {e}"))?;
            if f.data.len()!=tile.jpeg.samples as usize || f.precision!=12 || f.components!=1
                || f.width!=tile.jpeg.width as usize || f.height!=tile.jpeg.height as usize
                || f.data.iter().any(|v|*v>=4096){return Err("DNG JPEG decoded code outside exact 4096-entry LUT contract".into());}
        }
        Ok(())
    }

    pub fn check_info(&self, info: &RawInfo) -> Result<(), String> {
        if info.format != lightcraft_raw::RawFormat::Dng || info.width != self.width || info.height != self.height
            || info.cpp != 1 || info.bits != self.bits || info.active_area != self.active || info.crop != self.crop
            || info.orientation != lightcraft_geom::Orientation::from_exif(self.orientation) || info.pixel_aspect != 1.0
            || info.color != self.color || info.wb_multipliers.is_some()
            || !info.cfa.as_ref().is_some_and(|c| c.is_bayer() && (0..4).all(|i| c.color_at(self.active.x + i % 2, self.active.y + i / 2) == self.pattern[i])) {
            return Err("DNG preflight/probe/decode facts disagree".into());
        }
        Ok(())
    }
}

pub(super) fn preflight(bytes: &[u8]) -> Result<Descriptor, String> {
    if bytes.len() > MAX_BYTES { return Err("DNG input exceeds 20 MiB before probe".into()); }
    let le = match bytes.get(..4) { Some(b"II*\0") => true, Some(b"MM\0*") => false,
        _ => return Err("DNG requires classic LE/BE TIFF".into()) };
    let r = Reader { bytes, le };
    let off = r.u32(4)? as usize;
    if off < 8 { return Err("DNG IFD/header overlap".into()); }
    let count = r.u16(off)? as usize;
    if count == 0 || count > MAX_ENTRIES { return Err("DNG IFD entry budget".into()); }
    let table_len = 6 + count * 12;
    r.span(off, table_len)?;
    if r.u32(off + 2 + count * 12)? != 0 { return Err("DNG requires single main full IFD".into()); }
    let mut entries = BTreeMap::new();
    let mut ranges = vec![(0, 8), (off, off + table_len)];
    let mut metadata = 0usize;
    for i in 0..count {
        let p = off + 2 + i * 12;
        let (tag, typ, n) = (r.u16(p)?, r.u16(p + 2)?, r.u32(p + 4)?);
        if entries.keys().next_back().is_some_and(|&last| tag <= last) { return Err("DNG duplicate/unsorted tag".into()); }
        // Unknown tags fail closed. Only inert text and implemented image semantics are admitted.
        let allowed = match tag {
            254 | 256 | 257 | 273 | 278 | 279 | 322 | 323 | 324 | 325 | 50717 | 50719 | 50720 | 50829 => matches!(typ, 3 | 4),
            258 | 259 | 262 | 274 | 277 | 284 | 317 | 339 | 33421 | 50711 | 50712 | 50713 | 50778 | 50779 => typ == 3,
            33422 | 37398 | 50706 | 50707 | 50710 | 51043 => typ == 1,
            271 | 272 | 305 | 306 | 50708 | 50735 => typ == 2,
            50714 => matches!(typ, 3 | 4 | 5),
            50718 | 50728 | 50729 => typ == 5,
            50721 | 50722 | 50723 | 50724 | 50730 | 51044 => typ == 10,
            _ => false,
        };
        if !allowed { return Err(format!("DNG unsupported tag/type {tag}/{typ}: no preview/profile/opcode fallback")); }
        let unit = match typ { 1 | 2 => 1, 3 => 2, 4 => 4, 5 | 10 => 8, _ => unreachable!() };
        let len = (n as usize).checked_mul(unit).ok_or("DNG value overflow")?;
        metadata = metadata.checked_add(len).ok_or("DNG metadata overflow")?;
        if n == 0 || metadata > MAX_METADATA { return Err("DNG metadata budget/count".into()); }
        let start = if len <= 4 { p + 8 } else { r.u32(p + 8)? as usize };
        let value = r.span(start, len)?;
        if typ == 2 && (value.last() != Some(&0) || value[..value.len()-1].iter().any(|c| !c.is_ascii() || *c == 0)) {
            return Err("DNG ASCII metadata".into());
        }
        // Upstream treats this historic writer marker as sensor-origin CFA, contrary to this strict contract.
        if tag == 305 && std::str::from_utf8(&value[..value.len()-1]).unwrap().trim() == "LightCraft" {
            return Err("DNG legacy LightCraft sensor-origin CFA convention is unsupported".into());
        }
        if len > 4 {
            let range = (start, start + len);
            if ranges.iter().any(|&old| overlap(range, old)) { return Err("DNG metadata/IFD overlap".into()); }
            ranges.push(range);
        }
        entries.insert(tag, Entry { typ, count: n, start });
    }
    let e = &entries;
    let width = uint(e, r, 256, &[3,4])? as usize;
    let height = uint(e, r, 257, &[3,4])? as usize;
    if width == 0 || height == 0 || width as u64 * height as u64 > MAX_SENSOR_PIXELS {
        return Err("DNG sensor exceeds 4 MP before probe/decode".into());
    }
    let bits=uint(e,r,258,&[3])?;
    let compression=uint(e,r,259,&[3])? as u16;
    let linearized=match (bits,compression){(16,1)=>false,(12,7)=>true,_=>return Err("DNG requires U16 strips or JPEG12 tiles with LUT".into())};
    for (tag, want, types) in [(254,0,&[4][..]), (262,32803,&[3][..]), (277,1,&[3][..]), (284,1,&[3][..])] {
        if uint(e,r,tag,types)? != want { return Err(format!("DNG tag {tag} unsupported value")); }
    }
    if e.contains_key(&50711) && uint(e,r,50711,&[3])?!=1 {return Err("DNG CFA layout".into());}
    for tag in [317,339] { if e.contains_key(&tag) && uint(e,r,tag,&[3])? != 1 { return Err("DNG predictor/sample format".into()); } }
    let version=entry(e,50706,&[1],4)?;let version=r.span(version.start,4)?;
    let valid_version=|v:&[u8]|v.len()==4 && v[0]==1 && (2..=4).contains(&v[1]) && v[2..]==[0,0];
    let backward=if e.contains_key(&50707){let v=entry(e,50707,&[1],4)?;r.span(v.start,4)?}else{version};
    if !valid_version(version) || !valid_version(backward) || backward>version {return Err("DNG explicit supported version/backward combination".into());}
    for (tag,n) in [(37398,4),(51043,8)] {if e.contains_key(&tag){entry(e,tag,&[1],n)?;}}
    if e.contains_key(&51044){let v=entry(e,51044,&[10],1)?.number(r,0)?;if !v.is_finite(){return Err("DNG finite frame rate".into());}}
    let orientation = uint(e,r,274,&[3])? as u16;
    if !(1..=8).contains(&orientation) { return Err("DNG orientation".into()); }
    for (tag, want) in [(33421,[2,2]),(50713,[1,1])] {
        let v=entry(e,tag,&[3],2)?;
        if [v.uint(r,0)?,v.uint(r,1)?] != want { return Err("DNG Bayer/black repeat".into()); }
    }
    if e.contains_key(&50710) {let planes=entry(e,50710,&[1],3)?;
        if r.span(planes.start,3)? != [0,1,2] { return Err("DNG RGB planes".into()); }}
    let pat=entry(e,33422,&[1],4)?;
    let pattern: [u8;4]=r.span(pat.start,4)?.try_into().unwrap();
    if ![[0,1,1,2],[2,1,1,0],[1,0,2,1],[1,2,0,1]].contains(&pattern) { return Err("DNG 2x2 RGB Bayer".into()); }
    let black=entry(e,50714,&[3,4,5],1)?.number(r,0)?;
    let white=entry(e,50717,&[3,4],1)?.number(r,0)?;
    if black < 0.0 || white <= black || white > 65535.0 || (white as f32) <= (black as f32) { return Err("DNG black/white levels".into()); }
    if e.contains_key(&50718) {
        let scale=entry(e,50718,&[5],2)?;
        if scale.number(r,0)? != 1.0 || scale.number(r,1)? != 1.0 { return Err("DNG square pixels only".into()); }
    }
    let active=if e.contains_key(&50829){
        let area=entry(e,50829,&[4],4)?;
        let a=(0..4).map(|i|area.uint(r,i)).collect::<Result<Vec<_>,_>>()?;
        if a[2] <= a[0] || a[3] <= a[1] || a[2] as usize > height || a[3] as usize > width { return Err("DNG active area".into()); }
        Rect::new(a[1] as usize,a[0] as usize,(a[3]-a[1]) as usize,(a[2]-a[0]) as usize)
    }else{Rect::new(0,0,width,height)};
    if active.width < 4 || active.height < 4 { return Err("DNG AHD requires active >=4x4".into()); }
    let origin=entry(e,50719,&[3,4],2)?; let size=entry(e,50720,&[3,4],2)?;
    let crop=Rect::new(origin.uint(r,0)? as usize,origin.uint(r,1)? as usize,size.uint(r,0)? as usize,size.uint(r,1)? as usize);
    // Upstream falls back to active if a crop dimension is <=1; never accept that ambiguity.
    if crop.width < 2 || crop.height < 2 || crop.x as u64 + crop.width as u64 > active.width as u64
        || crop.y as u64 + crop.height as u64 > active.height as u64 { return Err("DNG integer default crop".into()); }
    let matrix=read_matrix(e,r,50721)?;
    let illuminant=uint(e,r,50778,&[3])? as u16;
    if lightcraft_raw::color::illuminant_temperature(illuminant).is_none() { return Err("DNG unsupported calibration illuminant".into()); }
    let dual=e.contains_key(&50722) || e.contains_key(&50779);
    let second=if dual{
        if illuminant!=17 || uint(e,r,50779,&[3])?!=21 {return Err("DNG dual illuminants require 17/21".into());}
        Some(read_matrix(e,r,50722)?)
    }else{None};
    let baseline=if e.contains_key(&50730) { entry(e,50730,&[10],1)?.number(r,0)? } else { 0.0 };
    if !baseline.is_finite() || !2f64.powf(baseline).is_finite() || 2f64.powf(baseline) == 0.0 {
        return Err("DNG finite baseline exposure gain".into());
    }
    let mut color=ColorData { illuminant:[illuminant,0],color_matrix:[Some(matrix),second],baseline_exposure:baseline,..Default::default() };
    if dual {color.illuminant[1]=21;}
    for (i,tag) in [50723,50724].into_iter().enumerate(){
        if e.contains_key(&tag){
            if i==1 && !dual {return Err("DNG second calibration without dual model".into());}
            let m=read_matrix(e,r,tag)?;
            if m!=Mat3::IDENTITY {return Err("DNG identity camera calibration only".into());}
            color.camera_calibration[i]=Some(m);
        }
    }
    if dual {for weight in [0.0,0.5,1.0]{check_interpolation(&color,weight)?;}}
    let (white_xy,white_source)=match (e.contains_key(&50728),e.contains_key(&50729)) {
        (true,false)=>{
            let v=entry(e,50728,&[5],3)?; let n=[v.number(r,0)?,v.number(r,1)?,v.number(r,2)?];
            if n.iter().any(|v|!v.is_finite() || *v<=0.0) { return Err("DNG positive AsShotNeutral".into()); }
            color.as_shot_neutral=Some(n);
            if dual {(strict_neutral_to_xy(&color,n)?,"AsShotNeutral")}else{
            let xyz=matrix.inverse().unwrap().apply(n); let sum: f64=xyz.iter().sum();
            if !sum.is_finite() || sum<=0.0 { return Err("DNG AsShotNeutral physical white".into()); }
            (Xy::new(xyz[0]/sum,xyz[1]/sum),"AsShotNeutral")}
        },
        (false,true)=>{ let v=entry(e,50729,&[5],2)?; let xy=Xy::new(v.number(r,0)?,v.number(r,1)?);color.as_shot_white_xy=Some(xy);(xy,"AsShotWhiteXY") },
        _=>return Err("DNG requires exactly one AsShot source".into()),
    };
    // Neutral iteration clamps to this range upstream; reject whites it would silently replace.
    if !white_xy.x.is_finite() || !white_xy.y.is_finite() || !(0.1..=0.7).contains(&white_xy.x)
        || !(0.1..=0.7).contains(&white_xy.y) || white_xy.x+white_xy.y>=1.0 { return Err("DNG physical/unclamped AsShot white".into()); }
    if dual {check_interpolation(&color,lightcraft_raw::color::illuminant_weight(&color,white_xy))?;}
    checked_transform(&color,white_xy)?;
    let wb=wb_coordinates(&color,white_xy)?;
    let mut pixel_ranges=Vec::new();let mut tiles=Vec::new();
    if linearized {
        if [273,278,279].iter().any(|t|e.contains_key(t)){return Err("DNG JPEG tiles cannot mix strips".into());}
        let lut=entry(e,50712,&[3],4096)?;let mut last=0;
        for i in 0..4096{let v=lut.uint(r,i)?;if v<last{return Err("DNG nondecreasing LUT required".into());}last=v;}
        if (last as f64)<white {return Err("DNG LUT does not reach white".into());}
        let tw=uint(e,r,322,&[3,4])?;let th=uint(e,r,323,&[3,4])?;
        if tw==0 || th==0 || width as u64%u64::from(tw)!=0 || height as u64%u64::from(th)!=0{return Err("DNG exact full tiles required".into());}
        let chunks=(width as u64/u64::from(tw))*(height as u64/u64::from(th));
        if chunks==0 || chunks>u64::from(MAX_STRIPS){return Err("DNG tile budget".into());}
        let offsets=entry(e,324,&[3,4],chunks as u32)?;let lengths=entry(e,325,&[3,4],chunks as u32)?;
        let mut sum=0u64;
        for i in 0..chunks as u32{
            let start=offsets.uint(r,i)? as usize;let len=lengths.uint(r,i)? as usize;
            let data=r.span(start,len)?;let range=(start,start+len);
            if ranges.iter().any(|&old|overlap(range,old)){return Err("DNG tile/metadata overlap".into());}
            if pixel_ranges.iter().any(|&old|overlap(range,old)){return Err("DNG tile overlap".into());}
            let frame=dng_jpeg::inspect(data,u64::from(tw)*u64::from(th))?;
            sum=sum.checked_add(frame.samples).ok_or("DNG tile sample overflow")?;
            tiles.push(Tile{offset:start,bytes:len,width:tw,height:th,jpeg:frame});pixel_ranges.push(range);
        }
        if sum!=width as u64*height as u64 {return Err("DNG tile/sensor sample mismatch".into());}
    }else{
        if [322,323,324,325,50712].iter().any(|t|e.contains_key(t)){return Err("DNG U16 strips cannot mix tiles/LUT".into());}
        let rows=uint(e,r,278,&[3,4])?;
        if rows==0 { return Err("DNG rows per strip".into()); }
        let strips=(height as u64).div_ceil(rows as u64);
        if strips>MAX_STRIPS as u64 { return Err("DNG strip budget".into()); }
        let offsets=entry(e,273,&[3,4],strips as u32)?; let lengths=entry(e,279,&[3,4],strips as u32)?;
        for i in 0..strips as u32 {
            let start=offsets.uint(r,i)? as usize; let len=lengths.uint(r,i)? as usize;
            let expected=(height as u64-i as u64*rows as u64).min(rows as u64)*width as u64*2;
            if len as u64 != expected { return Err("DNG uncompressed strip byte count".into()); }
            r.span(start,len)?;let range=(start,start+len);
            if ranges.iter().any(|&old|overlap(range,old)) { return Err("DNG strip/metadata overlap".into()); }
            pixel_ranges.push(range);
        }
    }
    pixel_ranges.sort_unstable();
    if pixel_ranges.windows(2).any(|p|overlap(p[0],p[1])) { return Err("DNG strip overlap".into()); }
    Ok(Descriptor { bits,compression,linearized,tiles,width,height,active,crop,orientation,black,white,color,white_xy,white_source,wb,pattern })
}

/// Experimental numeric admission only; it is not a bound on every output pixel's continuity.
pub(super) fn wb_coordinates(color:&ColorData,original:Xy)->Result<WbCoordinates,String> {
    let (temperature,tint)=lightcraft_color::cct::xy_to_temp_tint(original);
    if !temperature.is_finite() || !tint.is_finite() || !(2000.0..=50000.0).contains(&temperature) || !(-150.0..=150.0).contains(&tint) {
        return Err("DNG AsShot must fit explicit Custom temperature 2000..50000 and tint -150..150".into());
    }
    let canonical=lightcraft_color::cct::temp_tint_to_xy(temperature,tint);
    let xy_error=[(canonical.x-original.x).abs(),(canonical.y-original.y).abs()];
    if xy_error.iter().any(|v|!v.is_finite() || *v>1e-4) {return Err("DNG WB roundtrip xy error exceeds experimental 1e-4 per axis".into());}
    checked_transform(color,canonical)?;
    let matrix=lightcraft_raw::color::rebalance(color,original,canonical).ok_or("DNG WB roundtrip rebalance unavailable")?;
    let inverse=matrix.inverse().ok_or("DNG WB roundtrip rebalance singular")?;
    if matrix.0.iter().flatten().chain(inverse.0.iter().flatten()).any(|v|!v.is_finite() || !(*v as f32).is_finite()) {
        return Err("DNG WB roundtrip rebalance nonfinite".into());
    }
    let max_matrix_delta=(0..3).flat_map(|i|(0..3).map(move|j|(matrix.0[i][j]-if i==j {1.0}else{0.0}).abs())).fold(0.0,f64::max);
    if max_matrix_delta>2e-4 {return Err("DNG WB roundtrip identity matrix delta exceeds experimental 2e-4".into());}
    Ok(WbCoordinates {temperature,tint,xy_error,max_matrix_delta})
}

pub(super) fn checked_transform(color: &ColorData, xy: Xy) -> Result<lightcraft_raw::color::CameraTransform, String> {
    if !xy.x.is_finite() || !xy.y.is_finite() || xy.x<=0.0 || xy.y<=0.0 || xy.x+xy.y>=1.0 {return Err("DNG WB requires physical positive XYZ white".into());}
    let xyz=lightcraft_raw::color::xyz_to_camera(color,xy);
    invertible(xyz)?;
    let neutral=xyz.apply(xy.to_xyz());
    if neutral.iter().any(|v|!v.is_finite() || *v<=1e-9) { return Err("DNG WB requires positive camera neutral".into()); }
    let t=lightcraft_raw::color::camera_transform_of(color,xy);
    if t.matrix_is_fallback || t.matrix.inverse().is_none() || t.matrix.0.iter().flatten().any(|v|!v.is_finite() || !(*v as f32).is_finite())
        || t.wb.iter().any(|v|!v.is_finite() || *v<=0.0) { return Err("DNG finite invertible camera transform without fallback required".into()); }
    Ok(t)
}

fn invertible(m:Mat3)->Result<(),String>{
    if m.0.iter().flatten().any(|v|!v.is_finite()) || m.inverse().is_none_or(|v|v.0.iter().flatten().any(|x|!x.is_finite())){return Err("DNG finite invertible camera matrix required".into());}Ok(())
}
fn read_matrix(e:&BTreeMap<u16,Entry>,r:Reader<'_>,tag:u16)->Result<Mat3,String>{
    let v=entry(e,tag,&[10],9)?;let mut m=[[0.0;3];3];for i in 0..9{m[i/3][i%3]=v.number(r,i as u32)?;}let m=Mat3(m);invertible(m)?;Ok(m)
}
fn check_interpolation(color:&ColorData,g:f64)->Result<(),String>{
    let (Some(a),Some(b))=(color.color_matrix[0],color.color_matrix[1]) else{return Err("DNG incomplete dual model".into());};
    invertible(Mat3(std::array::from_fn(|i|std::array::from_fn(|j|g*a.0[i][j]+(1.0-g)*b.0[i][j]))))
}
fn physical_white(xy:Xy)->bool{xy.x.is_finite() && xy.y.is_finite() && (0.1..=0.7).contains(&xy.x) && (0.1..=0.7).contains(&xy.y) && xy.x+xy.y<1.0}
fn strict_neutral_to_xy(color:&ColorData,n:[f64;3])->Result<Xy,String>{
    let next=|xy:Xy|->Result<Xy,String>{
        let m=lightcraft_raw::color::xyz_to_camera(color,xy);invertible(m)?;
        let xyz=m.inverse().ok_or("DNG neutral inverse")?.apply(n);let sum:f64=xyz.iter().sum();
        if !sum.is_finite() || sum<=0.0{return Err("DNG neutral physical XYZ".into());}
        let xy=Xy::new(xyz[0]/sum,xyz[1]/sum);
        if !physical_white(xy){return Err("DNG neutral iteration would clamp".into());}Ok(xy)
    };
    let mut xy=lightcraft_color::D50;
    for _ in 0..50{
        let v=next(xy)?;let converged=(v.x-xy.x).abs()<1e-9 && (v.y-xy.y).abs()<1e-9;xy=v;
        if converged{let fixed=next(xy)?;if (fixed.x-xy.x).abs()>1e-8 || (fixed.y-xy.y).abs()>1e-8{return Err("DNG neutral fixed-point residual".into());}return Ok(xy);}
    }
    Err("DNG neutral failed to converge in 50 iterations".into())
}
