//! Local files only. Neither command accepts paths or returns them to the webview.
use crate::{batch::OutputFolder, save::actual_folder};
use serde::Serialize;
use std::{fs, io::Read, path::{Path, PathBuf}};

const MAX_BYTES: usize = 1024 * 1024;
const MAX_TOTAL: usize = 4 * MAX_BYTES;
const MAX_PIXELS: u64 = 8 * 1024 * 1024;
const LIMIT: usize = 32;
const ERROR: &str = "로고 폴더를 확인하지 못했습니다.";

#[derive(Serialize, Default)]
pub struct Logos {
    files: Vec<Logo>,
    skipped: usize,
}
#[derive(Serialize)]
struct Logo {
    name: String,
    bytes: Vec<u8>,
}

fn folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut path = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(ERROR)?);
    actual_folder(&path).map_err(|_| ERROR)?;
    for part in [app.config().identifier.as_str(), "logos"] {
        path.push(part);
        if let Err(e) = fs::create_dir(&path) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(ERROR.into());
            }
        }
        actual_folder(&path).map_err(|_| ERROR)?;
    }
    Ok(path)
}

#[tauri::command]
pub async fn desktop_open_logo_folder(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = OutputFolder::from_choice(&folder(&app)?).ok_or(ERROR)?;
        dir.show().map_err(|_| "로고 폴더를 열지 못했습니다.".to_string())
    }).await.map_err(|_| ERROR)?
}

#[tauri::command]
pub async fn desktop_read_logos(app: tauri::AppHandle) -> Result<Logos, String> {
    tauri::async_runtime::spawn_blocking(move || scan(&folder(&app)?)).await.map_err(|_| ERROR)?
}

// Reject oversized or animated images before asking WebView2 to decode the PNG.
fn pixels(data: &[u8]) -> Option<u64> {
    if !data.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") { return None; }
    let word = |offset| Some(u32::from_be_bytes(data.get(offset..offset + 4)?.try_into().ok()?));
    let (w, h) = (word(16)?, word(20)?);
    if !(1..=2048).contains(&w) || !(1..=2048).contains(&h) { return None; }
    let mut offset = 8;
    loop {
        let len = word(offset)? as usize;
        let kind = data.get(offset + 4..offset + 8)?;
        offset = offset.checked_add(len)?.checked_add(12)?;
        if offset > data.len() || kind == b"acTL" { return None; }
        if kind == b"IEND" {
            return (offset == data.len() && len == 0).then_some(u64::from(w) * u64::from(h));
        }
    }
}

fn read_png(path: &Path, budget: usize) -> Option<(Logo, u64)> {
    let name = path.file_stem()?.to_str()?.to_owned();
    if name.chars().count() > 64 || name.chars().any(char::is_control) { return None; }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
    }
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 { return None; }
    }
    let limit = budget.min(MAX_BYTES);
    if !meta.is_file() || meta.len() > limit as u64 { return None; }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > limit { return None; }
    let count = pixels(&bytes)?;
    Some((Logo { name, bytes }, count))
}

fn scan(path: &Path) -> Result<Logos, String> {
    let mut result = Logos::default();
    let mut files = Vec::new();
    for (index, entry) in fs::read_dir(path).map_err(|_| ERROR)?.enumerate() {
        if index >= 512 { result.skipped += 1; break; }
        let Ok(entry) = entry else { result.skipped += 1; continue };
        let path = entry.path();
        if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("png")) {
            files.push(path);
        }
    }
    files.sort();
    let (mut budget, mut pixels) = (MAX_TOTAL, MAX_PIXELS);
    for path in files {
        if result.files.len() < LIMIT {
            if let Some((file, count)) = read_png(&path, budget) {
                if count <= pixels {
                    budget -= file.bytes.len();
                    pixels -= count;
                    result.files.push(file);
                    continue;
                }
            }
        }
        result.skipped += 1;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    const ICON: &[u8] = include_bytes!("../icons/icon.png");

    #[test]
    fn only_static_bounded_png_files() {
        assert!(pixels(ICON).is_some());
        let mut data = ICON.to_vec();
        data[16..20].copy_from_slice(&2049_u32.to_be_bytes());
        assert_eq!(pixels(&data), None);
        let mut data = ICON.to_vec();
        data[37..41].copy_from_slice(b"acTL");
        assert_eq!(pixels(&data), None);
        assert_eq!(pixels(&ICON[..24]), None);
        assert!(read_png(Path::new("icons/icon.png"), 3).is_none());
    }

    #[test]
    fn reading_local_files_never_recurses_or_includes_paths() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        fs::write(root.join("첫 카메라.PNG"), ICON).unwrap();
        fs::write(root.join("wrong.png"), b"<svg/>").unwrap();
        fs::write(root.join("test.svg"), ICON).unwrap();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/other.png"), ICON).unwrap();
        let list = scan(root).unwrap();
        assert_eq!(list.files.len(), 1);
        assert_eq!(list.skipped, 1);
        assert_eq!(list.files[0].name, "첫 카메라");
    }
}
