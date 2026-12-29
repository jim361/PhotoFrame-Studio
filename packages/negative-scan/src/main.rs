use std::ffi::OsStr;
use std::path::Path;
use std::process::ExitCode;

use photoframe_negative_scan::{Calibration, convert_linear_srgb};

const USAGE: &str = "Usage: photoframe-negative-scan --linear-srgb INPUT.tif OUTPUT.png BASE_R,G,B DENSE_R,G,B\n\
BASE: unexposed film measured on this scan. DENSE: bright reference measured on this scan.\n\
Supply unsigned 16-bit code values from untagged linear sRGB-basis TIFF data.";

fn rgb(value: &OsStr) -> Result<[u16; 3], &'static str> {
    let value = value.to_str().ok_or("RGB values must be text")?;
    let mut parts = value.split(',');
    let mut codes = [0; 3];
    for code in &mut codes {
        *code = parts
            .next()
            .and_then(|part| part.parse().ok())
            .ok_or("expected three comma-separated 16-bit integers")?;
    }
    if parts.next().is_some() {
        return Err("expected three comma-separated 16-bit integers");
    }
    Ok(codes)
}

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match args.as_slice() {
        [help] if help == "--help" => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        [transfer, source, destination, base, dense] if transfer == "--linear-srgb" => {
            let result = (|| {
                let calibration = Calibration::new(rgb(base)?, rgb(dense)?)?;
                convert_linear_srgb(Path::new(source), Path::new(destination), &calibration)
            })();
            match result {
                Ok((width, height)) => {
                    println!("Wrote {width}x{height} sRGB RGB16 PNG to {:?}", destination);
                    ExitCode::SUCCESS
                }
                Err(error) => {
                    eprintln!("{error}");
                    ExitCode::FAILURE
                }
            }
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}
