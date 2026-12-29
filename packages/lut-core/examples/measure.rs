use photoframe_lut::{Layout, Lut3d, MAX_CUBE_BYTES};
use std::{
    env,
    fs::File,
    io::{self, Read, Write},
    time::Instant,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let [image, cube, warmup, runs]: [String; 4] = env::args()
        .skip(1)
        .collect::<Vec<_>>()
        .try_into()
        .map_err(|_| "usage: measure <ppm> <cube> <warmup> <runs>")?;
    let warmup: usize = warmup.parse()?;
    let runs: usize = runs.parse()?;
    if runs == 0 {
        return Err("runs must be positive".into());
    }

    let image = std::fs::read(image)?;
    let mut parts = image.splitn(4, |&b| b == b'\n');
    if parts.next() != Some(b"P6") {
        return Err("expected a generated P6 fixture".into());
    }
    let dimensions: Vec<usize> = std::str::from_utf8(parts.next().ok_or("no dimensions")?)?
        .split_whitespace()
        .map(str::parse)
        .collect::<Result<_, _>>()?;
    let [width, height]: [usize; 2] = dimensions.try_into().map_err(|_| "invalid dimensions")?;
    if parts.next() != Some(b"255") {
        return Err("expected 8-bit RGB".into());
    }
    let original = parts.next().ok_or("no RGB pixels")?;
    let count = width.checked_mul(height).ok_or("invalid pixel count")?;
    if count == 0 || count.checked_mul(3) != Some(original.len()) {
        return Err("invalid RGB raster length".into());
    }
    let mut text = String::new();
    File::open(cube)?
        .take((MAX_CUBE_BYTES + 1) as u64)
        .read_to_string(&mut text)?;
    let lut = Lut3d::parse_cube(&text)?;
    drop(text);

    let mut pixels = original.to_vec();
    let mut timings = Vec::with_capacity(runs);
    for i in 0..warmup + runs {
        pixels.copy_from_slice(original);
        let start = Instant::now();
        lut.apply_u8(&mut pixels, Layout::Rgb, 100)?;
        let milliseconds = start.elapsed().as_secs_f64() * 1000.0;
        if i >= warmup {
            timings.push(milliseconds);
        }
    }
    let mut out = io::stdout().lock();
    writeln!(
        out,
        "{{\"width\":{width},\"height\":{height},\"milliseconds\":{timings:?}}}"
    )?;
    out.flush()?;
    let mut go = String::new();
    io::stdin().read_line(&mut go)?;
    if go.trim() != "pixels" {
        return Err("benchmark did not request pixels".into());
    }
    out.write_all(&pixels)?;
    out.flush()?;
    Ok(())
}
