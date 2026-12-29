use photoframe_lightcraft_bridge::{LightCraftPhoto, MAX_FULL_SIDE};
use serde_json::json;
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::ExitCode,
    time::Instant,
};

const USAGE: &str = "native_runtime <input> <recipe.json> <rgba|jpeg|png16|tiff16> <max-edge> <repeat> <new-output>";
const MAX_INPUT_BYTES: usize = 20 * 1024 * 1024; // Match the editor's file admission limit.
const MAX_SETTINGS_BYTES: usize = 100_000;

fn bounded_file(path: &Path, limit: usize) -> io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > limit as u64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("expected a regular, nonempty file of at most {limit} bytes"),
        ));
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "file too large",
        ));
    }
    Ok(bytes)
}

fn checked_number(value: &str, name: &str, max: u32) -> Result<u32, String> {
    if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(n) = value.parse::<u32>() {
            if (1..=max).contains(&n) {
                return Ok(n);
            }
        }
    }
    Err(format!("{name} must be an integer in 1..={max}"))
}

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn run() -> Result<(), String> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let [input, recipe, operation, edge, repeat, output] = args.as_slice() else {
        return Err(USAGE.into());
    };
    let (input, recipe, output) = (Path::new(input), Path::new(recipe), PathBuf::from(output));
    let operation = operation.to_str().unwrap_or_default();
    let suffix = match operation {
        "rgba" => "rgba",
        "jpeg" => "jpg",
        "png16" => "png",
        "tiff16" => "tif",
        _ => return Err(format!("unsupported operation: {operation:?}; {USAGE}")),
    };
    let edge = checked_number(edge.to_str().unwrap_or_default(), "max-edge", MAX_FULL_SIDE)?;
    let repeat = checked_number(repeat.to_str().unwrap_or_default(), "repeat", 100)?;
    if output.extension().and_then(|s| s.to_str()) != Some(suffix)
        || output
            .file_name()
            .is_none_or(|name| name.to_string_lossy().contains(':'))
    {
        return Err(format!(
            "output must be a file with the .{suffix} extension: {}",
            output.display()
        ));
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    if !parent.is_dir() {
        return Err(format!(
            "output parent directory does not exist: {}",
            parent.display()
        ));
    }
    match fs::symlink_metadata(&output) {
        Ok(_) => return Err(format!("output already exists: {}", output.display())),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("output {}: {e}", output.display())),
    }

    let settings = bounded_file(recipe, MAX_SETTINGS_BYTES)
        .and_then(|b| {
            String::from_utf8(b).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
        })
        .map_err(|e| format!("recipe {}: {e}", recipe.display()))?;
    let bytes = bounded_file(input, MAX_INPUT_BYTES)
        .map_err(|e| format!("input {}: {e}", input.display()))?;
    let start = Instant::now();
    let photo =
        LightCraftPhoto::new(&bytes).map_err(|e| format!("decode {}: {e}", input.display()))?;
    let decode_ms = ms(start);
    drop(bytes);

    let mut options = json!({"format": operation, "maxEdge": edge});
    if operation == "jpeg" {
        options["quality"] = json!(95);
    }
    let options = options.to_string();
    let mut iterations = Vec::with_capacity(repeat as usize);
    for iteration in 1..=repeat {
        let start = Instant::now();
        let result = if operation == "rgba" {
            photo
                .render_settings(&settings, edge, edge)
                .map(|mut frame| (frame.width(), frame.height(), frame.take_rgba()))
        } else {
            photo
                .export_encoded(&settings, &options)
                .map(|mut photo| (photo.width(), photo.height(), photo.take_bytes()))
        };
        let (width, height, bytes) =
            result.map_err(|e| format!("{operation}, recipe {}: {e}", recipe.display()))?;
        let elapsed_ms = ms(start);
        iterations.push(json!({
            "ms": elapsed_ms, "width": width, "height": height,
            "bytes": bytes.len(), "cacheBytes": photo.cache_bytes()
        }));
        if iteration == repeat {
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&output)
                .and_then(|mut file| file.write_all(&bytes))
                .map_err(|e| format!("create/write {}: {e}", output.display()))?;
        }
    }

    println!(
        "{}",
        json!({
            "runtime": "native", "operation": operation, "maxEdge": edge, "repeat": repeat,
            "decodeMs": decode_ms, "iterations": iterations,
            "source": {"width": photo.source_width(), "height": photo.source_height(),
                "orientedWidth": photo.width(), "orientedHeight": photo.height(),
                "orientation": photo.exif_orientation(), "bitDepth": photo.bit_depth(),
                "colorOrigin": photo.color_origin(), "colorSpace": photo.color_space()}
        })
    );
    Ok(())
}

fn main() -> ExitCode {
    if let Err(e) = run() {
        eprintln!("native_runtime: {e}");
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
