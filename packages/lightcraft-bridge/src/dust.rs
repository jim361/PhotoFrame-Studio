//! Preview detection and inspection. Only approved marks enter a photo's recipe.
//! Coordinates refer to the EXIF-oriented image before the user's composition.
use lightcraft_develop::{DevelopSettings, Spot, SpotMode};
use lightcraft_geom::{Orientation, Point};
use lightcraft_pipeline::{Overlay, RenderRequest, SourceInfo, dust, film_dust, plan, visualize};
use lightcraft_raster::{Rgb32f, Rgba8};
use serde::{Deserialize, Deserializer, Serialize};
use std::sync::atomic::AtomicBool;
use wasm_bindgen::prelude::*;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Mark {
    pub x: f64,
    pub y: f64,
    pub radius: f64,
    // The first point is (x, y). A v7 dot has no path at all.
    #[serde(
        default,
        deserialize_with = "read_path",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub path: Vec<[f64; 2]>,
}

fn read_path<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<[f64; 2]>, D::Error> {
    let points = Vec::<[f64; 2]>::deserialize(d)?;
    if !(1..=64).contains(&points.len()) {
        return Err(serde::de::Error::custom("흠집 경로 길이 오류"));
    }
    Ok(points)
}

fn valid(x: f64, y: f64) -> bool {
    (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y)
}

impl Mark {
    pub(crate) fn heal(
        self,
        orientation: Orientation,
        width: u32,
        height: u32,
        remaining: &mut f64,
        spots: &mut Vec<Spot>,
    ) -> Result<(), String> {
        if !valid(self.x, self.y) || !(0.0005..=0.025).contains(&self.radius) {
            return Err("먼지 위치나 크기가 범위를 벗어났습니다.".into());
        }
        let point = |x, y| {
            let (x, y) = film_dust::to_oriented(orientation, 1, 1, (x, y));
            Point::new(x, y)
        };
        let spot = |points, source_offset| Spot {
            mode: SpotMode::Heal,
            points,
            size: self.radius,
            feather: 30.0,
            source_offset,
            ..Spot::default()
        };
        if self.path.is_empty() {
            spots.push(spot(vec![point(self.x, self.y)], None));
            return Ok(());
        }
        // Bound the work before densifying any user-supplied path, even for a panorama.
        let long = 2048.0;
        let scale = long / f64::from(width.max(height).max(1));
        let (w, h) = (f64::from(width) * scale, f64::from(height) * scale);
        let r = self.radius * long;
        if self.radius > 0.012 || w <= 0.0 || h <= 0.0 {
            return Err("흠집 반경이나 사진 크기가 범위를 벗어났습니다.".into());
        }
        let mut path = vec![((self.x * w) as f32, (self.y * h) as f32)];
        let (mut x, mut y) = (self.x, self.y);
        let mut length = 0.0;
        for [u, v] in self.path {
            if !valid(u, v) {
                return Err("흠집 좌표 오류".into());
            }
            length += (u - x).hypot(v - y);
            path.push(((u * w) as f32, (v * h) as f32));
            (x, y) = (u, v);
        }
        *remaining -= length;
        if length < 0.0001 || *remaining < -1e-9 {
            return Err("흠집 경로의 총 길이가 허용 범위를 벗어났습니다.".into());
        }
        // LightCraft splits a long line into overlapping, bounded strokes. Sample to the
        // side of each stroke: a dot's automatic ring search can read the scratch itself.
        let finding = film_dust::Finding {
            kind: film_dust::Kind::Scratch,
            points: path,
            radius: r as f32,
            strength: 1.0,
        };
        for piece in film_dust::footprint(&finding, r as f32, r as f32) {
            let &(x0, y0) = piece.points.first().unwrap();
            let &(x1, y1) = piece.points.last().unwrap();
            let (dx, dy) = (f64::from(x1 - x0), f64::from(y1 - y0));
            let len = dx.hypot(dy);
            let offset = if len > 0.0 {
                let (nx, ny) = (-dy / len, dx / len);
                let clearance = |sign: f64| {
                    piece
                        .points
                        .iter()
                        .map(|&(x, y)| {
                            let x = f64::from(x) + nx * sign * r * 3.0;
                            let y = f64::from(y) + ny * sign * r * 3.0;
                            x.min(w - x).min(y).min(h - y)
                        })
                        .fold(f64::INFINITY, f64::min)
                };
                let side = if clearance(1.0) >= clearance(-1.0) {
                    1.0
                } else {
                    -1.0
                };
                let origin = point(0.0, 0.0);
                let q = point(nx * side * r * 3.0 / w, ny * side * r * 3.0 / h);
                Some(Point::new(q.x - origin.x, q.y - origin.y))
            } else {
                None
            };
            let points = piece
                .points
                .iter()
                .map(|&(x, y)| point(f64::from(x) / w, f64::from(y) / h))
                .collect();
            spots.push(spot(points, offset));
        }
        Ok(())
    }
}

fn checked(
    width: u32,
    height: u32,
    rgba: &[u8],
    sensitivity: u32,
) -> Result<(usize, usize), String> {
    if !(1..=2048).contains(&width)
        || !(1..=2048).contains(&height)
        || sensitivity > 100
        || rgba.len() != (width * height * 4) as usize
    {
        return Err("먼지 검사용 사진 크기나 감도를 확인해 주세요.".into());
    }
    Ok((width as usize, height as usize))
}

/// Inspect the preview without changing the source pixels or the render recipe.
#[wasm_bindgen]
pub fn visualize_spots(
    width: u32,
    height: u32,
    rgba: &[u8],
    threshold: u32,
) -> Result<Vec<u8>, String> {
    let (w, h) = checked(width, height, rgba, threshold)?;
    let mut img = Rgba8::from_bytes(w, h, rgba).ok_or("잘못된 검사 이미지")?;
    let overlay = Overlay::Spots(threshold as u8);
    let settings = DevelopSettings::default();
    // Spots reads only px_per_long from the plan. Avoid allocating a duplicate full RGB32f image.
    let mut preview = plan(
        &Rgb32f::new(1, 1),
        &SourceInfo::default(),
        &settings,
        &RenderRequest::fit(1, 1),
    );
    preview.px_per_long = w.max(h) as f64;
    visualize::apply(&mut img, overlay, &preview, None, None);
    Ok(img.as_bytes())
}

fn find_film(
    w: usize,
    h: usize,
    rgba: &[u8],
    sensitivity: u32,
    bright: bool,
    lines: bool,
) -> Vec<Mark> {
    // A rendered scan is a proxy for the scan plane. Inversion affects detection only.
    let long = w.max(h) as f64;
    let scan = Rgb32f::from_fn(w, h, |x, y| {
        let i = 4 * (y * w + x);
        [rgba[i], rgba[i + 1], rgba[i + 2]]
            .map(|v| (f32::from(if bright { 255 - v } else { v }) + 1.0) / 256.0)
    });
    let opts = film_dust::Options {
        sensitivity: sensitivity as f32,
        area: None,
        max_findings: if lines { 20 } else { 60 },
        px_per_mm: long as f32 / 36.0,
    };
    let found = film_dust::detect_where(&scan, &opts, &AtomicBool::new(false), &|_, _| {}, &|f| {
        (f.kind != film_dust::Kind::Speck) == lines
    });
    let norm = |(x, y): (f32, f32)| {
        [
            (f64::from(x) / w as f64).clamp(0., 1.),
            (f64::from(y) / h as f64).clamp(0., 1.),
        ]
    };
    found
        .findings
        .into_iter()
        .filter_map(|f| {
            let [x, y] = norm(*f.points.first()?);
            if !lines {
                return Some(Mark {
                    x,
                    y,
                    radius: ((f64::from(f.radius) * 1.7 + 1.0) / long).clamp(0.0005, 0.025),
                    path: vec![],
                });
            }
            let last = f.points.len() - 1;
            if last == 0 {
                return None;
            }
            let n = last.min(64);
            let path = (1..=n)
                .map(|i| norm(f.points[(i * last + n / 2) / n]))
                .collect();
            let radius = ((f64::from(f.radius) + 1.5) / 0.76 / long).clamp(0.0005, 0.012);
            Some(Mark { x, y, radius, path })
        })
        .collect()
}

#[wasm_bindgen]
pub fn detect_scratches(
    width: u32,
    height: u32,
    rgba: &[u8],
    sensitivity: u32,
    bright: bool,
) -> Result<String, String> {
    let (w, h) = checked(width, height, rgba, sensitivity)?;
    serde_json::to_string(&find_film(w, h, rgba, sensitivity, bright, true))
        .map_err(|e| e.to_string())
}

#[wasm_bindgen]
pub fn detect_dust(
    width: u32,
    height: u32,
    rgba: &[u8],
    sensitivity: u32,
    bright: bool,
    film: bool,
) -> Result<String, String> {
    let (w, h) = checked(width, height, rgba, sensitivity)?;
    let marks = if film {
        find_film(w, h, rgba, sensitivity, bright, false)
    } else {
        let pixels = Rgba8::from_fn(w, h, |x, y| {
            let i = (y * w + x) * 4;
            let v = |c| if bright { 255 - c } else { c };
            [v(rgba[i]), v(rgba[i + 1]), v(rgba[i + 2]), 255]
        });
        dust::detect(&pixels, sensitivity as f32)
            .into_iter()
            .map(|d| Mark {
                x: d.x,
                y: d.y,
                radius: d.radius.clamp(0.0005, 0.025),
                path: vec![],
            })
            .collect()
    };
    serde_json::to_string(&marks).map_err(|e| e.to_string())
}
