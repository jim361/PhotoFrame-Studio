use std::{collections::BTreeMap, fmt, marker::PhantomData, sync::OnceLock};

use lightcraft_develop::{BrushStroke, DevelopSettings, LocalAdjustments, Mask, MaskComponent, MaskOp, MaskShape, Treatment, Upright, WbMode, WbScale, controls};
use lightcraft_geom::{Homography, Orientation, Point, Rect};
use serde::{Deserialize, Deserializer, de::{self, MapAccess, Visitor}};

const MAX_SETTINGS_BYTES: usize = 100_000;

#[derive(Deserialize)]
struct Schema {
    revision: String,
    process: u32,
    controls: Vec<Rule>,
}

#[derive(Deserialize)]
struct Rule {
    id: String,
    min: f64,
    max: f64,
    #[serde(rename = "minVersion")]
    min_version: u32,
}

fn schema() -> Result<&'static Schema, String> {
    static SCHEMA: OnceLock<Result<Schema, String>> = OnceLock::new();
    SCHEMA.get_or_init(|| serde_json::from_str(include_str!("../control-schema.json"))
        .map_err(|e| format!("내장 보정 스키마 오류: {e}")))
        .as_ref().map_err(Clone::clone)
}

// Deserialize directly from text: constructing a Value first would lose duplicate keys.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    format: String,
    version: u32,
    revision: String,
    process: u32,
    controls: UniqueControls,
    #[serde(default)]
    curves: Object<Curves>,
    #[serde(default)]
    composition: Optional<Object<Composition>>,
    #[serde(default)]
    treatment: Optional<Treatment>,
    #[serde(default, rename = "grainSeed")]
    grain_seed: Optional<u32>,
    #[serde(default)]
    masks: Optional<Vec<Object<MaskWire>>>,
    #[serde(default)]
    dust: Optional<Vec<Object<crate::dust::Mark>>>,
}

// Missing is allowed; explicit null is not. Option<T> would accept both.
struct Optional<T>(Option<T>);
impl<T> Default for Optional<T> { fn default() -> Self { Self(None) } }
impl<'de,T:Deserialize<'de>> Deserialize<'de> for Optional<T> {
    fn deserialize<D:Deserializer<'de>>(d:D)->Result<Self,D::Error> { T::deserialize(d).map(|v|Self(Some(v))) }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Composition {
    rotation: u32,
    flip_x: bool,
    flip_y: bool,
    crop: Object<CropRect>,
    #[serde(default)]
    angle: Optional<f64>,
    #[serde(default)]
    perspective: Optional<Object<Perspective>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Perspective {
    horizontal: f64,
    vertical: f64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CropRect { x0:f64, y0:f64, x1:f64, y1:f64 }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MaskWire {
    id:u32, enabled:bool, invert:bool,
    shape:Object<Shape>,
    adjust:Object<Adjust>,
    #[serde(default)]
    range:Optional<Object<RangeWire>>,
}
#[derive(Deserialize)]
#[serde(tag="kind", rename_all="lowercase", deny_unknown_fields)]
enum Shape {
    Radial { center:Object<CurvePoint>, rx:f64, ry:f64, angle:f64, feather:f64 },
    Linear { start:Object<CurvePoint>, end:Object<CurvePoint> },
    Brush { strokes:Vec<Object<BrushWire>> },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrushWire {
    points:Vec<Object<CurvePoint>>, size:f64, feather:f64, flow:f64, density:f64, erase:bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Adjust { exposure:f64, contrast:f64, saturation:f64, amount:f64 }

#[derive(Deserialize)]
#[serde(tag="kind", rename_all="lowercase", deny_unknown_fields)]
enum RangeWire {
    Luminance { min:f64, max:f64, feather:f64 },
    Color { sample:Object<RangeColor>, tolerance:f64 },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RangeColor { r:f64, g:f64, b:f64 }

// Studio V1–6 documents use the process-2 recipe. Never adopt the upstream
// default implicitly when upgrading the renderer.
pub(crate) fn studio_defaults() -> DevelopSettings {
    DevelopSettings { process: lightcraft_develop::ProcessVersion(2), ..Default::default() }
}

// Keep Studio's sRGB swatch in the pipeline's tone-mapped selection space.
pub fn color_range_srgb_sample(sample: [f64; 3]) -> [f64; 3] {
    let linear = sample.map(|v| lightcraft_color::transfer::srgb_to_linear(v as f32));
    let scene = lightcraft_color::SRGB.to_space(&lightcraft_color::REC2020).apply_f32(linear);
    lightcraft_color::perceptual::oklab_from_2020(scene.map(|v| v / (1.0 + v))).map(f64::from)
}

fn mask_range_shape(value: RangeWire) -> Result<MaskShape, String> {
    Ok(match value {
        RangeWire::Luminance { min, max, feather } => {
            let lo = range(min, 0.0, 1.0)?;
            let hi = range(max, 0.0, 1.0)?;
            let feather = range(feather, 0.001, 1.0)?;
            if lo > hi { return Err("명도 범위의 최소값이 최대값보다 큽니다.".into()); }
            MaskShape::LuminanceRange { lo, hi, lo_feather:feather, hi_feather:feather }
        },
        RangeWire::Color { sample, tolerance } => {
            let s = sample.0;
            let sample = [range(s.r, 0.0, 1.0)?, range(s.g, 0.0, 1.0)?, range(s.b, 0.0, 1.0)?];
            MaskShape::ColorRange {
                samples:vec![color_range_srgb_sample(sample)],
                refine:range(tolerance, 0.0, 100.0)?,
            }
        },
    })
}

// Serde's derived structs also accept JSON arrays. These boundaries require objects.
#[derive(Default)]
struct Object<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = Object<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str("JSON 객체") }
            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(de::value::MapAccessDeserializer::new(map)).map(Object)
            }
        }
        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

struct UniqueControls(BTreeMap<String, f64>);

impl<'de> Deserialize<'de> for UniqueControls {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ControlVisitor;
        impl<'de> Visitor<'de> for ControlVisitor {
            type Value = UniqueControls;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("중복 없는 보정 ID와 유한 수치의 객체")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                let mut values = BTreeMap::new();
                while let Some((id, value)) = map.next_entry::<String, f64>()? {
                    if values.insert(id.clone(), value).is_some() {
                        return Err(de::Error::custom(format!("중복 보정 ID: {id}")));
                    }
                }
                Ok(UniqueControls(values))
            }
        }
        deserializer.deserialize_map(ControlVisitor)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Curves {
    master: Vec<Object<CurvePoint>>,
    red: Vec<Object<CurvePoint>>,
    green: Vec<Object<CurvePoint>>,
    blue: Vec<Object<CurvePoint>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CurvePoint {
    x: f64,
    y: f64,
}

fn curve(points: Vec<Object<CurvePoint>>) -> Result<Vec<Point>, String> {
    let points: Vec<_> = points.into_iter().map(|p| p.0).collect();
    if points.is_empty() { return Ok(Vec::new()); }
    if !(2..=64).contains(&points.len())
        || points.first().is_none_or(|p| p.x != 0.0)
        || points.last().is_none_or(|p| p.x != 1.0)
        || points.iter().any(|p| !p.x.is_finite() || !p.y.is_finite()
            || !(0.0..=1.0).contains(&p.x) || !(0.0..=1.0).contains(&p.y))
        || points.windows(2).any(|p| p[0].x >= p[1].x) {
        return Err("커브는 x 끝점 0/1, 엄격히 증가하는 x와 0..1 좌표의 2..64점이어야 합니다.".into());
    }
    Ok(points.into_iter().map(|p| Point::new(p.x, p.y)).collect())
}

fn range(value:f64,min:f64,max:f64)->Result<f64,String> {
    if !value.is_finite() || value<min || value>max { return Err(format!("보정 수치는 {min}..{max}의 유한 값이어야 합니다.")); }
    Ok(value)
}
fn point(p:Object<CurvePoint>)->Result<Point,String> {
    Ok(Point::new(range(p.0.x,0.0,1.0)?,range(p.0.y,0.0,1.0)?))
}
fn one_pixel(value:f64)->Result<(),String> {
    // Normalized fractions such as 1/96 can miss one pixel by roundoff only.
    if value+1e-7<1.0 { return Err("자르기·반경·선형 마스크 길이는 원본 기준 1pixel 이상이어야 합니다.".into()); }
    Ok(())
}

// Input is the inverse-angle corner in the transformed frame, in oriented pixels.
fn perspective_source_inside(ow: f64, oh: f64, x: f64, y: f64, h: f64, v: f64) -> bool {
    let long = ow.max(oh);
    let (cx, cy, half) = (ow / 2.0, oh / 2.0, long / 2.0);
    let (x, y) = ((x - cx) / half, (y - cy) / half);
    let d = 1.0 - (h * x + v * y);
    if !d.is_finite() || d <= 1e-12 {
        return false;
    }
    let (x, y) = (x / d * half + cx, y / d * half + cy);
    let eps = 1e-12 * long;
    x.is_finite() && y.is_finite() && x >= -eps && x <= ow + eps && y >= -eps && y <= oh + eps
}

pub(super) fn parse(json: &str, source_width:u32, source_height:u32) -> Result<DevelopSettings, String> {
    if json.len() > MAX_SETTINGS_BYTES { return Err("보정 JSON은 100,000 bytes 이하여야 합니다.".into()); }
    let wire = serde_json::from_str::<Object<Request>>(json).map_err(|e| format!("보정 JSON 형식 오류: {e}"))?.0;
    let schema = schema()?;
    if wire.format != "photoframe-lightcraft" || !(1..=8).contains(&wire.version)
        || wire.revision != schema.revision || wire.process != schema.process {
        return Err("지원하지 않는 보정 형식·버전·revision·process입니다.".into());
    }
    if wire.version==1 && (wire.composition.0.is_some() || wire.treatment.0.is_some() || wire.grain_seed.0.is_some() || wire.masks.0.is_some()) {
        return Err("v1에는 구도·흑백·seed·부분 보정을 추가할 수 없습니다.".into());
    }
    let mut settings = studio_defaults();
    if settings.process.0 != schema.process { return Err("엔진 process와 스키마가 일치하지 않습니다.".into()); }
    for (id, value) in wire.controls.0 {
        let rule = schema.controls.iter().find(|rule| rule.id == id)
            .ok_or_else(|| format!("허용하지 않는 보정 ID: {id}"))?;
        if wire.version<rule.min_version { return Err(format!("보정 ID {id}는 v{} 이상이 필요합니다.",rule.min_version)); }
        if !value.is_finite() || value < rule.min || value > rule.max {
            return Err(format!("보정값 {id}는 {}..{}의 유한 수치여야 합니다.", rule.min, rule.max));
        }
        // set() clamps upstream; the range check above must succeed before calling it.
        if !controls::set(&mut settings, &id, value) { return Err(format!("엔진 보정 ID 불일치: {id}")); }
        if id.starts_with("wb.") {
            settings.wb.mode = WbMode::Custom;
            settings.wb.scale = WbScale::Legacy;
        }
    }
    settings.curve.master = curve(wire.curves.0.master)?;
    settings.curve.red = curve(wire.curves.0.red)?;
    settings.curve.green = curve(wire.curves.0.green)?;
    settings.curve.blue = curve(wire.curves.0.blue)?;
    let mut perspective = (0.0, 0.0);
    if let Some(c)=wire.composition.0 {
        let c=c.0;
        settings.orientation=match c.rotation {0=>Orientation::Normal,90=>Orientation::Rotate90,180=>Orientation::Rotate180,270=>Orientation::Rotate270,
            _=>return Err("회전은 0/90/180/270도여야 합니다.".into())};
        if let Some(angle)=c.angle.0 {
            if wire.version<3 { return Err("수평 각도는 v3 이상이 필요합니다.".into()); }
            settings.crop.geometry.angle=range(angle,-45.0,45.0)?;
        }
        if let Some(Object(p)) = c.perspective.0 {
            if wire.version < 5 { return Err("원근 보정은 v5 이상이 필요합니다.".into()); }
            perspective = (range(p.horizontal, -25.0, 25.0)? / 100.0, range(p.vertical, -25.0, 25.0)? / 100.0);
        }
        let r=c.crop.0;
        for v in [r.x0,r.y0,r.x1,r.y1] { range(v,0.0,1.0)?; }
        if r.x0>=r.x1 || r.y0>=r.y1 { return Err("자르기 영역이 비어 있습니다.".into()); }
        settings.crop.geometry.rect=Rect::new(r.x0,r.y0,r.x1,r.y1);
        settings.crop.flip_h=c.flip_x;settings.crop.flip_v=c.flip_y;
    }
    let (ow,oh)=if settings.orientation.swaps_axes() {(source_height as f64,source_width as f64)}else{(source_width as f64,source_height as f64)};
    one_pixel(settings.crop.geometry.rect.width()*ow)?;
    one_pixel(settings.crop.geometry.rect.height()*oh)?;
    let crop=settings.crop.geometry;
    if perspective != (0.0, 0.0) {
        let (h, v) = perspective;
        let back = crop.output_to_source(ow, oh, 1.0, 1.0);
        // A positive denominator at each corner also bounds the entire crop interior.
        if !Rect::UNIT.corners().iter().all(|p| {
            let q = back.apply(*p);
            perspective_source_inside(ow, oh, q.x, q.y, h, v)
        }) {
            return Err("자르기 영역은 원근·수평 조정한 사진 안에 있어야 합니다.".into());
        }
        // Off ignores a stored transform; Auto with Some(matrix) skips image analysis.
        settings.geometry.upright = Upright::Auto;
        settings.geometry.upright_transform = Some(Homography([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, h, v, 1.0]));
    } else if crop.angle!=0.0 {
        let back=crop.output_to_source(ow,oh,1.0,1.0);
        // Only tolerate floating point error, not a visible margin of repeated edge samples.
        if Rect::UNIT.corners().iter().any(|p| {
            let q=back.apply(*p);
            let eps=1e-12*ow.max(oh);
            q.x < -eps || q.x > ow+eps || q.y < -eps || q.y > oh+eps
        }) { return Err("자르기 영역은 수평 조정한 사진 안에 있어야 합니다.".into()); }
    }
    if let Some(treatment)=wire.treatment.0 {settings.treatment=treatment;}
    if let Some(seed)=wire.grain_seed.0 {settings.grain.seed=seed;}
    if let Some(masks)=wire.masks.0 {
        if masks.len()>8 {return Err("부분 보정은 8개까지 지원합니다.".into());}
        let mut ids=std::collections::HashSet::new();
        let (mut brush_strokes, mut brush_points) = (0usize, 0usize);
        let (mut brush_dabs, mut brush_work) = (0.0, 0.0);
        for m in masks {
            let m=m.0;
            if !ids.insert(m.id) {return Err("부분 보정 ID가 중복됐습니다.".into());}
            let shape=match m.shape.0 {
                Shape::Radial{center,rx,ry,angle,feather}=>{
                    let center=point(center)?;let rx=range(rx,0.0,2.0)?;let ry=range(ry,0.0,2.0)?;
                    one_pixel(rx*ow.max(oh))?;one_pixel(ry*ow.max(oh))?;
                    MaskShape::Radial{center,rx,ry,angle:range(angle,-180.0,180.0)?,feather:range(feather,0.0,100.0)?,invert:false}
                },
                Shape::Linear{start,end}=>{
                    let start=point(start)?;let end=point(end)?;
                    one_pixel(((end.x-start.x)*ow).hypot((end.y-start.y)*oh))?;
                    MaskShape::Linear{start,end}
                },
                Shape::Brush{strokes}=>{
                    if wire.version < 4 { return Err("브러시 마스크는 v4 이상이 필요합니다.".into()); }
                    brush_strokes += strokes.len();
                    if strokes.is_empty() || brush_strokes > 64 { return Err("브러시 획은 사진당 1..64개여야 합니다.".into()); }
                    let mut result = Vec::with_capacity(strokes.len());
                    for stroke in strokes {
                        let s = stroke.0;
                        brush_points += s.points.len();
                        if s.points.is_empty() || brush_points > 1024 { return Err("브러시 좌표는 사진당 1..1024개여야 합니다.".into()); }
                        let size = range(s.size,0.0,0.25)?;
                        let radius = size * ow.max(oh);
                        one_pixel(radius)?;
                        let points = s.points.into_iter().map(point).collect::<Result<Vec<_>,_>>()?;
                        // Bound source-resolution work before the existing rasterizer allocates dabs/planes.
                        // Perspective also stamps in the oriented source, before warping alpha.
                        let spacing = (radius / 4.0).max(0.5);
                        let dabs = 1.0 + points.windows(2).map(|p| {
                            let distance = ((p[1].x-p[0].x)*ow).hypot((p[1].y-p[0].y)*oh);
                            (distance / spacing).ceil() + 1.0
                        }).sum::<f64>();
                        brush_dabs += dabs;
                        brush_work += dabs * (2.0*radius+3.0).powi(2) + ow*oh;
                        if brush_dabs > 65_536.0 || brush_work > 128_000_000.0 {
                            return Err("브러시 렌더 한도를 초과했습니다. 획이나 반경을 줄여 주세요.".into());
                        }
                        result.push(BrushStroke { points, size, feather:range(s.feather,0.0,100.0)?,
                            flow:range(s.flow,0.0,100.0)?, density:range(s.density,0.0,100.0)?, erase:s.erase,
                            auto_mask:false, pressure:Vec::new() });
                    }
                    MaskShape::Brush { strokes:result }
                }
            };
            let a=m.adjust.0;
            let mut components = vec![MaskComponent{name:None,op:MaskOp::Add,invert:false,shape}];
            let mut invert = m.invert;
            if let Some(range) = m.range.0 {
                if wire.version < 6 { return Err("범위 마스크는 v6 이상이 필요합니다.".into()); }
                // Invert the geometry before filtering it; never select the outside of the range.
                components[0].invert = invert;
                invert = false;
                components.push(MaskComponent{name:None,op:MaskOp::Intersect,invert:false,shape:mask_range_shape(range.0)?});
            }
            settings.masks.push(Mask{id:m.id,name:format!("Mask {}",m.id),visible:m.enabled,invert,on_photo:true,
                components,
                adjust:LocalAdjustments{exposure:range(a.exposure,-4.0,4.0)?,contrast:range(a.contrast,-100.0,100.0)?,
                    saturation:range(a.saturation,-100.0,100.0)?,amount:range(a.amount,0.0,200.0)?,..Default::default()},..Default::default()});
        }
    }
    if (wire.version >= 7) != wire.dust.0.is_some() {
        return Err("먼지 보정은 위치가 지정된 v7 이상 설정에서만 지원합니다.".into());
    }
    if let Some(marks) = wire.dust.0 {
        if !(1..=80).contains(&marks.len()) { return Err("먼지 보정 개수는 1~80개입니다.".into()); }
        let strokes = marks.iter().filter(|m| !m.0.path.is_empty()).count();
        if (wire.version == 8) != (strokes > 0) || strokes > 20 {
            return Err("흠집 보정은 v8에서 최대 20개까지 지원합니다.".into());
        }
        let mut remaining = 4.0;
        for mark in marks {
            mark.0.heal(settings.orientation, source_width, source_height, &mut remaining, &mut settings.spots)?;
        }
    }
    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lightcraft_pipeline::{geometry::Frame, masks::evaluate_one};
    use lightcraft_raster::{Plane, Rgb32f};
    use serde_json::{Value, json};

    fn recipe(version: u32) -> Value {
        json!({
            "format": "photoframe-lightcraft", "version": version,
            "revision": schema().unwrap().revision, "process": schema().unwrap().process, "controls": {},
            "composition": {
                "rotation": 90, "angle": -12, "flipX": true, "flipY": false,
                "crop": {"x0": 0.23, "y0": 0.25, "x1": 0.77, "y1": 0.75}
            }
        })
    }

    #[test]
    fn v5_perspective_wire_and_safe_crop() {
        let mut wire = recipe(5);
        let old = parse(&recipe(4).to_string(), 96, 64).unwrap();
        wire["composition"]["perspective"] = json!({"horizontal": -0.0, "vertical": 0});
        let neutral = parse(&wire.to_string(), 96, 64).unwrap();
        assert!(Frame::new(96, 64, &neutral, true).warp.is_none());
        assert_eq!(Frame::new(96, 64, &old, true), Frame::new(96, 64, &neutral, true));
        for h in [-25, 25] {
            for v in [-25, 25] {
                wire["composition"]["perspective"] = json!({"horizontal": h, "vertical": v});
                let parsed = parse(&wire.to_string(), 96, 64).unwrap();
                let frame = Frame::new(96, 64, &parsed, true);
                assert_eq!((frame.ow, frame.oh), (64.0, 96.0));
                assert_eq!(frame.crop.rect, old.crop.geometry.rect);
                assert_eq!(frame.warp.unwrap().persp.0, [1., 0., 0., 0., 1., 0., h as f64 / 100., v as f64 / 100., 1.]);
            }
        }
        for version in [1, 2, 3, 4, 7] {
            wire["version"] = json!(version);
            assert!(parse(&wire.to_string(), 96, 64).is_err());
        }
        wire["version"] = json!(5);
        for bad in ["null", "[]", "{}", r#"{"horizontal":0,"vertical":0,"other":0}"#,
            r#"{"horizontal":0,"horizontal":1,"vertical":0}"#,
            r#"{"horizontal":NaN,"vertical":0}"#, r#"{"horizontal":1e400,"vertical":0}"#,
            r#"{"horizontal":25.0001,"vertical":0}"#, r#"{"horizontal":0,"vertical":-25.0001}"#] {
            let text = recipe(5).to_string().replace("\"rotation\":90", &format!("\"rotation\":90,\"perspective\":{bad}"));
            assert!(parse(&text, 96, 64).is_err(), "accepted {bad}");
        }
        wire["composition"]["angle"] = json!(0);
        wire["composition"]["crop"] = json!({"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0});
        assert!(parse(&wire.to_string(), 96, 64).is_err()); // Unsafe, despite zero angle.
        assert!(parse(&wire.to_string(), 1, 1).is_err()); // No 1×1 safe crop at this size.
        wire["composition"]["crop"] = json!({"x0": 0.5, "y0": 0.5, "x1": 0.51, "y1": 0.75});
        assert!(parse(&wire.to_string(), 96, 64).is_err()); // 0.64px oriented width.
    }

    #[test]
    fn perspective_crop_can_reach_past_the_unwarped_rotated_bbox() {
        let mut wire = recipe(5);
        wire["composition"] = json!({
            "rotation": 0, "angle": 30, "flipX": false, "flipY": false,
            "crop": {"x0": 0.997, "y0": 0.88, "x1": 0.999, "y1": 0.89},
            "perspective": {"horizontal": -25, "vertical": 25}
        });
        let parsed = parse(&wire.to_string(), 1000, 260).unwrap();
        assert!(parsed.crop.geometry.bounded(1000.0, 260.0).rect.x1 < 0.999);
        let frame = Frame::new(1000, 260, &parsed, true);
        assert_eq!(frame.crop.rect, parsed.crop.geometry.rect);
        assert!(frame.native_size().0 > 1.99);
    }

    #[test]
    fn perspective_brush_samples_composed_source_plane() {
        let mut wire = recipe(5);
        wire["composition"]["perspective"] = json!({"horizontal": 25, "vertical": -25});
        wire["masks"] = json!([{
            "id": 1, "enabled": true, "invert": false,
            "adjust": {"exposure": 1, "contrast": 0, "saturation": 0, "amount": 100},
            "shape": {"kind": "brush", "strokes": [
                {"points":[{"x":0.33,"y":0.45},{"x":0.68,"y":0.59}],"size":0.14,"flow":38,"feather":40,"density":88,"erase":false},
                {"points":[{"x":0.50,"y":0.52}],"size":0.06,"flow":100,"feather":25,"density":100,"erase":true}
            ]}
        }]);
        let mut parsed = parse(&wire.to_string(), 96, 64).unwrap();
        let frame = Frame::new(96, 64, &parsed, true);
        assert!(parsed.masks[0].on_photo);
        let mask = parsed.masks.pop().unwrap();
        // The comparison must use the same brush flow and feather model as the
        // transformed photograph. LightCraft 0.24 defaults new images to process 28.
        let source = Frame::new(64, 96, &studio_defaults(), true);
        let source_alpha = evaluate_one(&mask, &source, 64, 96, &Rgb32f::new(64, 96), &Plane::new(64, 96), 0.0, None);
        let (w, h) = (32, 40);
        let img = Rgb32f::new(w, h);
        let guide = Plane::new(w, h);
        let warped = evaluate_one(&mask, &frame, w, h, &img, &guide, 0.0, None);
        let (s, c) = 12_f64.to_radians().sin_cos();
        let mut paint = 0;
        for y in 0..h {
            for x in 0..w {
                let dx = (0.77 - (x as f64 + 0.5) / w as f64 * 0.54) * 64.0 - 32.0;
                let dy = (0.25 + (y as f64 + 0.5) / h as f64 * 0.50) * 96.0 - 48.0;
                let (tx, ty) = (dx * c - dy * s, dx * s + dy * c);
                let d = 1.0 - 0.25 * (tx - ty) / 48.0;
                let (px, py) = (32.0 + tx / d - 0.5, 48.0 + ty / d - 0.5);
                let (ix, iy) = (px.floor() as usize, py.floor() as usize);
                let (fx, fy) = (px.fract(), py.fract());
                let at = |x, y| f64::from(source_alpha.data[y * 64 + x]);
                let expected = (at(ix, iy) * (1.0 - fx) + at(ix + 1, iy) * fx) * (1.0 - fy)
                    + (at(ix, iy + 1) * (1.0 - fx) + at(ix + 1, iy + 1) * fx) * fy;
                assert!((f64::from(warped.data[y * w + x]) - expected).abs() < 1e-5, "{x}, {y}");
                if expected > 0.1 { paint += 1; }
            }
        }
        assert!(paint > 100);
        let mut inverted = mask.clone();
        inverted.invert = true;
        let inverted = evaluate_one(&inverted, &frame, w, h, &img, &guide, 0.0, None);
        assert!(warped.data.iter().zip(&inverted.data).all(|(&a, &b)| b == 1.0 - a));
        let mut output_mask = mask;
        output_mask.on_photo = false;
        let output_alpha = evaluate_one(&output_mask, &frame, w, h, &img, &guide, 0.0, None);
        assert_ne!(output_alpha.data, warped.data);
    }

    #[test]
    fn shared_json_corpus_and_pixel_bounds() {
        let cases:serde_json::Value=serde_json::from_str(include_str!("../tests/settings-cases.json")).unwrap();
        for group in ["valid","v3Valid","v5Valid"] {for text in cases[group].as_array().unwrap() {
            assert!(parse(text.as_str().unwrap(),96,64).is_ok(),"{text}");
        }}
        for group in ["invalid","dynamicInvalid","v3Invalid","v3DynamicInvalid"] {for text in cases[group].as_array().unwrap() {
            assert!(parse(text.as_str().unwrap(),96,64).is_err(),"accepted {group}: {text}");
        }}
    }

    #[test]
    fn shared_schema_matches_pinned_upstream_and_neutral_defaults() {
        let schema = schema().unwrap();
        let json: serde_json::Value = serde_json::from_str(include_str!("../control-schema.json")).unwrap();
        let defaults = studio_defaults();
        assert_eq!(schema.process, defaults.process.0);
        let mut ids = std::collections::HashSet::new();
        assert_eq!(schema.controls.len(), 77);
        assert_eq!(schema.controls.iter().filter(|r|r.min_version==1).count(),47);
        for row in json["controls"].as_array().unwrap() {
            let id = row["id"].as_str().unwrap();
            assert!(ids.insert(id));
            let spec = controls::find(id).unwrap();
            assert_eq!(row["min"].as_f64().unwrap(), spec.min, "{id}");
            assert_eq!(row["max"].as_f64().unwrap(), spec.max, "{id}");
            assert_eq!(row["default"].as_f64().unwrap(), spec.default, "{id}");
            assert_eq!(row["step"].as_f64().unwrap(), spec.step, "{id}");
            assert_eq!(controls::get(&defaults, id), Some(spec.default), "{id}");
            assert!(["light", "color", "hsl", "detail", "effects", "bw", "grading"].contains(&row["group"].as_str().unwrap()));
            assert!(!row["label"].as_str().unwrap().is_empty());
        }
    }

    #[test]
    fn range_wire_rejects_malformed_values_and_preserves_explicit_bounds() {
        let decode = |text: &str| -> Result<MaskShape, String> {
            let wire = serde_json::from_str::<Object<RangeWire>>(text).map_err(|e|e.to_string())?.0;
            mask_range_shape(wire)
        };
        for text in [
            r#"{"kind":"luminance","min":0,"max":1,"feather":0.001}"#,
            r#"{"kind":"luminance","min":0.5,"max":0.5,"feather":1}"#,
            r#"{"kind":"color","sample":{"r":0,"g":1,"b":0.5},"tolerance":0}"#,
            r#"{"kind":"color","sample":{"r":1,"g":0,"b":0},"tolerance":100}"#,
        ] { assert!(decode(text).is_ok(), "{text}"); }
        for text in ["null", "[]", "{}",
            r#"{"kind":"luminance","min":0,"max":1,"feather":0}"#,
            r#"{"kind":"luminance","min":0.7,"max":0.3,"feather":0.1}"#,
            r#"{"kind":"luminance","min":0,"min":0.1,"max":1,"feather":0.1}"#,
            r#"{"kind":"luminance","min":0,"max":1,"feather":0.1,"extra":0}"#,
            r#"{"kind":"color","sample":null,"tolerance":50}"#,
            r#"{"kind":"color","sample":[1,0,0],"tolerance":50}"#,
            r#"{"kind":"color","sample":{"r":1,"g":0,"b":0},"tolerance":101}"#,
            r#"{"kind":"color","sample":{"r":1e400,"g":0,"b":0},"tolerance":50}"#,
        ] { assert!(decode(text).is_err(), "accepted {text}"); }
    }

    #[test]
    fn luminance_range_boundaries_feather_and_exposure() {
        use lightcraft_pipeline::masks::shape_alpha;
        let frame = Frame::new(7, 1, &studio_defaults(), true);
        let img = Rgb32f::new(7, 1);
        let mut log = Plane::new(7, 1);
        let values = [0.0, 0.125, 0.25, 0.5, 0.75, 0.875, 1.0];
        log.data = values.map(|v| v * 12.0 - 8.0).to_vec();
        let shape = mask_range_shape(RangeWire::Luminance { min:0.25, max:0.75, feather:0.25 }).unwrap();
        let alpha = shape_alpha(&shape, &frame, 7, 1, &img, &log, 0.0, None);
        assert_eq!(alpha.data, vec![0.0, 0.5, 1.0, 1.0, 1.0, 0.5, 0.0]);
        let shifted = shape_alpha(&shape, &frame, 7, 1, &img, &log, 3.0, None);
        assert_eq!(shifted.data[0], 1.0);
        assert_eq!(shifted.data[4], 0.0);
        let full = mask_range_shape(RangeWire::Luminance { min:0.0, max:1.0, feather:0.001 }).unwrap();
        assert_eq!(shape_alpha(&full, &frame, 7, 1, &img, &log, 0.0, None).data, vec![1.0; 7]);
    }

    #[test]
    fn color_range_has_a_finite_neutral_reference_and_monotonic_tolerance() {
        use lightcraft_pipeline::masks::color_range_tolerance;
        let gray = color_range_srgb_sample([0.5; 3]);
        assert!(gray.iter().all(|v|v.is_finite()));
        assert!(gray[1].abs() < 0.001 && gray[2].abs() < 0.001);
        assert_eq!(color_range_srgb_sample([0.0; 3]), [0.0; 3]);
        for v in 0..100 { assert!(color_range_tolerance(v as f64) < color_range_tolerance((v+1) as f64)); }
        let red = color_range_srgb_sample([1.0, 0.0, 0.0]);
        let green = color_range_srgb_sample([0.0, 1.0, 0.0]);
        assert_ne!(red, green);
        let d = ((red[1]-green[1]).powi(2)+(red[2]-green[2]).powi(2)+0.25*(red[0]-green[0]).powi(2)).sqrt();
        assert!(d > color_range_tolerance(100.0) as f64);
    }

    #[test]
    fn v6_ranges_intersect_inverted_geometry_after_warp_and_keep_neutral_alpha() {
        use lightcraft_pipeline::masks::shape_alpha;
        let shapes = [
            json!({"kind":"radial","center":{"x":0.5,"y":0.5},"rx":0.2,"ry":0.3,"angle":20,"feather":50}),
            json!({"kind":"linear","start":{"x":0.2,"y":0.2},"end":{"x":0.8,"y":0.8}}),
            json!({"kind":"brush","strokes":[{"points":[{"x":0.3,"y":0.4},{"x":0.6,"y":0.5}],
                "size":0.1,"feather":50,"flow":80,"density":100,"erase":false}]}),
        ];
        for shape in shapes { for invert in [false, true] { for perspective in [0, 20] {
            let mut old = recipe(5);
            old["composition"]["perspective"] = json!({"horizontal":perspective,"vertical":-perspective});
            old["masks"] = json!([{"id":1,"enabled":true,"invert":invert,"shape":shape,
                "adjust":{"exposure":1,"contrast":0,"saturation":0,"amount":200}}]);
            let baseline = parse(&old.to_string(), 96, 64).unwrap();
            let mut wire = old.clone(); wire["version"] = json!(6);
            let no_range = parse(&wire.to_string(), 96, 64).unwrap();
            assert_eq!(baseline.masks, no_range.masks);
            let frame = Frame::new(96, 64, &baseline, true);
            let (w, h) = (32, 24);
            let mut img = Rgb32f::new(w, h); img.data.fill([0.21404114; 3]);
            let mut log = Plane::new(w, h);
            for (i, v) in log.data.iter_mut().enumerate() { *v = (i % w) as f32 / (w-1) as f32 * 12.0 - 8.0; }
            let original = evaluate_one(&baseline.masks[0], &frame, w, h, &img, &log, 0.0, None);
            for range in [json!({"kind":"luminance","min":0.25,"max":0.75,"feather":0.1}),
                json!({"kind":"color","sample":{"r":0.5,"g":0.5,"b":0.5},"tolerance":50}),
                json!({"kind":"luminance","min":0,"max":1,"feather":0.001})] {
                wire["masks"][0]["range"] = range.clone();
                let ranged = parse(&wire.to_string(), 96, 64).unwrap();
                assert!(!ranged.masks[0].invert);
                assert_eq!(ranged.masks[0].components[0].invert, invert);
                assert_eq!(ranged.masks[0].components[1].op, MaskOp::Intersect);
                let filter = shape_alpha(&ranged.masks[0].components[1].shape, &frame, w, h, &img, &log, 0.0, None);
                let actual = evaluate_one(&ranged.masks[0], &frame, w, h, &img, &log, 0.0, None);
                for i in 0..w*h {
                    assert!((actual.data[i] - original.data[i]*filter.data[i]).abs() < 1e-6);
                    assert!(actual.data[i].is_finite() && actual.data[i] <= original.data[i] + 1e-6);
                }
                if range["kind"] == "color" { assert!(filter.data.iter().all(|v| *v == 1.0)); }
                wire["version"] = json!(5);
                assert!(parse(&wire.to_string(), 96, 64).is_err());
                wire["version"] = json!(6);
            }
        } } }
    }

    #[test]
    fn v6_ranges_do_not_relax_disabled_masks_one_pixel_rule() {
        let shapes = |size: f64| [
            json!({"kind":"radial","center":{"x":0.5,"y":0.5},"rx":size,"ry":0.1,"angle":0,"feather":0}),
            json!({"kind":"linear","start":{"x":0,"y":0},"end":{"x":size,"y":0}}),
            json!({"kind":"brush","strokes":[{"points":[{"x":0.5,"y":0.5}],"size":size,"feather":0,
                "flow":100,"density":100,"erase":false}]}),
        ];
        for (size, valid) in [(1.0/96.0, true), (0.999/96.0, false)] {
            for shape in shapes(size) {
                let mut wire = recipe(6); wire.as_object_mut().unwrap().remove("composition");
                wire["masks"] = json!([{"id":1,"enabled":false,"invert":false,"shape":shape,
                    "range":{"kind":"luminance","min":0,"max":1,"feather":0.1},
                    "adjust":{"exposure":0,"contrast":0,"saturation":0,"amount":100}}]);
                assert_eq!(parse(&wire.to_string(), 96, 64).is_ok(), valid);
            }
        }
    }
}
