use std::{
    ffi::OsString,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};

pub fn fixture_dir(value: Option<OsString>) -> io::Result<Option<PathBuf>> {
    let path = value.map(PathBuf::from);
    if let Some(path) = &path {
        if !path.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("fixture output directory must be absolute: {path:?}"),
            ));
        }
    }
    Ok(path)
}

pub fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let write = || {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)?
            .write_all(bytes)
    };
    write().map_err(|error| io::Error::new(error.kind(), format!("{}: {error}", path.display())))
}
