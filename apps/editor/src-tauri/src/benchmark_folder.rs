//! Linked only into the local pipeline benchmark executable.
use crate::save::BatchError;
use std::{env, fs, path::{Path, PathBuf}};

pub fn select() -> Result<Option<PathBuf>, BatchError> {
    let invalid = || BatchError::fatal("격리된 벤치마크 출력 폴더를 확인하지 못했습니다.");
    let root = PathBuf::from(env::var_os("PHOTOFRAME_BENCHMARK_ROOT").ok_or_else(invalid)?)
        .canonicalize().map_err(|_| invalid())?;
    let allowed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../work/spec3-pipeline")
        .canonicalize().map_err(|_| invalid())?;
    let profile = PathBuf::from(env::var_os("WEBVIEW2_USER_DATA_FOLDER").ok_or_else(invalid)?)
        .canonicalize().map_err(|_| invalid())?;
    if root.parent() != Some(&allowed) || profile != root.join("profile") {
        return Err(invalid());
    }
    let selection = root.join(".bench-output");
    if !fs::symlink_metadata(&selection).is_ok_and(|m| m.is_file() && m.len() <= 32) {
        return Err(invalid());
    }
    let name = fs::read_to_string(selection).map_err(|_| invalid())?;
    let name = name.trim();
    let index = name.strip_prefix("run-").or_else(|| name.strip_prefix("warmup-"));
    if !index.is_some_and(|i| i.len() == 3 && i.bytes().all(|b| b.is_ascii_digit())) {
        return Err(invalid());
    }
    let folder = root.join(name);
    if folder.canonicalize().ok().as_ref() != Some(&folder)
        || !fs::read_dir(&folder).is_ok_and(|mut entries| entries.next().is_none())
    {
        return Err(invalid());
    }
    Ok(Some(folder))
}
