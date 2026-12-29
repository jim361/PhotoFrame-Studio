//! CPU 3D LUT for display-encoded RGB. Pixels remain in their caller-owned buffer.

use std::fmt;

pub const MAX_CUBE_BYTES: usize = 32 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 512;

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    FileSize,
    Cube { line: usize, reason: &'static str },
    InvalidTable,
    InvalidStrength,
    InvalidPixelCount,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::FileSize => write!(f, "cube exceeds {MAX_CUBE_BYTES} bytes"),
            Self::Cube { line, reason } => write!(f, "cube line {line}: {reason}"),
            Self::InvalidTable => f.write_str("expected 2³–65³ finite RGB entries"),
            Self::InvalidStrength => f.write_str("strength must be 0–100"),
            Self::InvalidPixelCount => {
                f.write_str("pixel buffer does not match its RGB/RGBA layout")
            }
        }
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Copy, Debug)]
pub enum Layout {
    Rgb,
    Rgba,
}

impl Layout {
    fn stride(self) -> usize {
        match self {
            Self::Rgb => 3,
            Self::Rgba => 4,
        }
    }
}

#[derive(Debug)]
pub struct Lut3d {
    size: usize,
    data: Vec<[f32; 3]>,
    domain_min: [f64; 3],
    domain_max: [f64; 3],
}

impl Lut3d {
    /// Parse the 3D-only subset of .cube in red-fastest order.
    pub fn parse_cube(text: &str) -> Result<Self, Error> {
        if text.len() > MAX_CUBE_BYTES {
            return Err(Error::FileSize);
        }
        let mut size: Option<usize> = None;
        let mut min = None;
        let mut max = None;
        let mut has_title = false;
        let mut data = Vec::new();
        let mut eof = 1;
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        for (index, original) in text.lines().enumerate() {
            let line = index + 1;
            eof = line + 1;
            let bad = |reason| Error::Cube { line, reason };
            if original.len() > MAX_LINE_BYTES
                || original.chars().any(|ch| ch.is_control() && ch != '\t')
            {
                return Err(bad("invalid or oversized line"));
            }
            let original = original.trim();
            let tag = original.split_whitespace().next();
            if tag == Some("TITLE") {
                let title = original[5..]
                    .trim_start()
                    .strip_prefix('"')
                    .and_then(|rest| rest.split_once('"'));
                if !data.is_empty()
                    || has_title
                    || !title.is_some_and(|(name, tail)| {
                        !name.trim().is_empty()
                            && (tail.trim().is_empty() || tail.trim_start().starts_with('#'))
                    })
                {
                    return Err(bad("malformed, duplicate or late TITLE"));
                }
                has_title = true;
                continue;
            }
            let line_text = original.split('#').next().unwrap_or_default();
            let mut fields = line_text.split_whitespace();
            match fields.next() {
                None => {}
                Some("LUT_1D_SIZE") => return Err(bad("1D and combined LUTs are unsupported")),
                Some("LUT_3D_SIZE") => {
                    if size.is_some() || !data.is_empty() {
                        return Err(bad("duplicate or late LUT_3D_SIZE"));
                    }
                    let n = fields
                        .next()
                        .and_then(|field| field.parse::<usize>().ok())
                        .filter(|n| (2..=65).contains(n))
                        .filter(|_| fields.next().is_none())
                        .ok_or_else(|| bad("expected one LUT_3D_SIZE in 2–65"))?;
                    size = Some(n);
                    data.reserve_exact(n.pow(3));
                }
                Some(key @ ("DOMAIN_MIN" | "DOMAIN_MAX")) => {
                    let slot = if key == "DOMAIN_MIN" {
                        &mut min
                    } else {
                        &mut max
                    };
                    if slot.is_some() || !data.is_empty() {
                        return Err(bad("duplicate or late domain header"));
                    }
                    *slot = Some(
                        triple::<f64>(fields)
                            .filter(|v| v.iter().all(|x| x.is_finite()))
                            .ok_or_else(|| bad("expected exactly three finite domain values"))?,
                    );
                }
                Some(first) => {
                    let n =
                        size.ok_or_else(|| bad("expected a header or LUT_3D_SIZE before samples"))?;
                    if data.len() == n.pow(3) {
                        return Err(bad("too many LUT samples"));
                    }
                    let rgb = triple::<f32>(std::iter::once(first).chain(fields))
                        .filter(|v| v.iter().all(|x| x.is_finite()))
                        .ok_or_else(|| bad("unknown header or invalid RGB sample"))?;
                    data.push(rgb);
                }
            }
        }
        let bad = |reason| Error::Cube { line: eof, reason };
        let size = size.ok_or_else(|| bad("missing LUT_3D_SIZE"))?;
        if data.len() != size.pow(3) {
            return Err(bad("not enough LUT samples"));
        }
        let domain_min = min.unwrap_or([0.0; 3]);
        let domain_max = max.unwrap_or([1.0; 3]);
        if (0..3).any(|c| {
            let span = domain_max[c] - domain_min[c];
            span <= 0.0 || !span.is_finite()
        }) {
            return Err(bad(
                "DOMAIN_MIN must be less than DOMAIN_MAX with finite span on every axis",
            ));
        }
        Ok(Self {
            size,
            data,
            domain_min,
            domain_max,
        })
    }

    /// Construct a display-sRGB LUT with the default 0–1 domain.
    pub fn from_table(size: usize, data: Vec<[f32; 3]>) -> Result<Self, Error> {
        if !(2..=65).contains(&size)
            || data.len() != size.pow(3)
            || data.iter().flatten().any(|v| !v.is_finite())
        {
            return Err(Error::InvalidTable);
        }
        Ok(Self {
            size,
            data,
            domain_min: [0.0; 3],
            domain_max: [1.0; 3],
        })
    }

    pub fn apply_u8(&self, pixels: &mut [u8], layout: Layout, strength: u8) -> Result<(), Error> {
        let (stride, amount) = validate(pixels.len(), layout, strength)?;
        if strength == 0 {
            return Ok(());
        }
        // The same 256 input codes recur throughout the image.
        let axes = self.axes(255.0);
        let coordinates: [[Coordinate; 256]; 3] =
            axes.map(|axis| std::array::from_fn(|code| axis.locate(code as f64)));
        for pixel in pixels.chunks_exact_mut(stride) {
            let coords = [
                coordinates[0][pixel[0] as usize],
                coordinates[1][pixel[1] as usize],
                coordinates[2][pixel[2] as usize],
            ];
            let result = self.sample(coords);
            for c in 0..3 {
                pixel[c] = quantize(f64::from(pixel[c]), result[c], amount, 255.0) as u8;
            }
        }
        Ok(())
    }

    pub fn apply_u16(&self, pixels: &mut [u16], layout: Layout, strength: u8) -> Result<(), Error> {
        let (stride, amount) = validate(pixels.len(), layout, strength)?;
        if strength == 0 {
            return Ok(());
        }
        let [r, g, b] = self.axes(65535.0);
        for pixel in pixels.chunks_exact_mut(stride) {
            let result = self.sample([
                r.locate(pixel[0].into()),
                g.locate(pixel[1].into()),
                b.locate(pixel[2].into()),
            ]);
            for c in 0..3 {
                pixel[c] = quantize(f64::from(pixel[c]), result[c], amount, 65535.0) as u16;
            }
        }
        Ok(())
    }

    fn axes(&self, max_code: f64) -> [Axis; 3] {
        let steps = (self.size - 1) as f64;
        std::array::from_fn(|c| Axis {
            min: self.domain_min[c],
            max: self.domain_max[c],
            max_code,
            steps,
            unit_scale: steps / max_code,
        })
    }

    #[inline]
    fn sample(&self, [r, g, b]: [Coordinate; 3]) -> [f64; 3] {
        let row = self.size;
        let plane = row * row;
        let base = b.low * plane + g.low * row + r.low;
        let cell = &self.data[base..base + plane + row + 2];
        // Each plane slice begins and ends with the adjacent red-axis pairs.
        let &[a, b0, .., c, d] = &cell[..row + 2] else {
            unreachable!("each LUT dimension has at least two entries");
        };
        let &[e, f, .., g0, h] = &cell[plane..] else {
            unreachable!("each LUT dimension has at least two entries");
        };
        std::array::from_fn(|i| {
            let red = |x: f32, y: f32| mix(x.into(), y.into(), r.fraction);
            let near = mix(red(a[i], b0[i]), red(c[i], d[i]), g.fraction);
            let far = mix(red(e[i], f[i]), red(g0[i], h[i]), g.fraction);
            mix(near, far, b.fraction)
        })
    }
}

fn triple<'a, T: std::str::FromStr>(mut fields: impl Iterator<Item = &'a str>) -> Option<[T; 3]> {
    let values = [
        fields.next()?.parse().ok()?,
        fields.next()?.parse().ok()?,
        fields.next()?.parse().ok()?,
    ];
    fields.next().is_none().then_some(values)
}

fn validate(len: usize, layout: Layout, strength: u8) -> Result<(usize, f64), Error> {
    if strength > 100 {
        return Err(Error::InvalidStrength);
    }
    let stride = layout.stride();
    if !len.is_multiple_of(stride) {
        return Err(Error::InvalidPixelCount);
    }
    Ok((stride, f64::from(strength) / 100.0))
}

#[derive(Clone, Copy)]
struct Coordinate {
    low: usize,
    fraction: f64,
}

struct Axis {
    min: f64,
    max: f64,
    max_code: f64,
    steps: f64,
    unit_scale: f64,
}

impl Axis {
    fn locate(&self, code: f64) -> Coordinate {
        let coordinate = if self.min == 0.0 && self.max == 1.0 {
            // Match the evaluation order in the frozen TypeScript kernel.
            code * self.unit_scale
        } else {
            let value = (code / self.max_code).clamp(self.min, self.max);
            (value - self.min) / (self.max - self.min) * self.steps
        };
        let low = (coordinate as usize).min(self.steps as usize - 1);
        Coordinate {
            low,
            fraction: coordinate - low as f64,
        }
    }
}

#[inline]
fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

#[inline]
fn quantize(original: f64, transformed: f64, amount: f64, max: f64) -> f64 {
    mix(original, transformed * max, amount)
        .clamp(0.0, max)
        .round()
}
