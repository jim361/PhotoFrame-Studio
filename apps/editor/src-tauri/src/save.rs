use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{ErrorKind, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tempfile::NamedTempFile;

pub const CHUNK_BYTES: usize = 4 * 1024 * 1024;
const MIB: u64 = 1024 * 1024;
const WORKSPACE_FILE_LIMIT: u64 = 4097 * MIB + 12; // 4 GiB of images, a 1 MiB manifest and the PFSTUDIO header.
const WORKSPACE_PNG_LIMIT: u64 = 4502 * MIB;
const MAX_NAME_CHARS: usize = 240;
const MAX_WINDOWS_NAME_UNITS: usize = 255;

#[derive(Debug, Serialize)]
pub struct BatchError {
    pub message: String,
    pub fatal: bool,
}
impl BatchError {
    pub fn fatal(message: impl Into<String>) -> Self {
        Self { message: message.into(), fatal: true }
    }
    pub fn item(message: impl Into<String>) -> Self {
        Self { message: message.into(), fatal: false }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Workspace,
    #[serde(rename = "workspace-png")]
    WorkspacePng,
    Png,
    Jpeg,
    Tiff,
    Recipe,
}

impl Kind {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Workspace => "photoframe",
            Self::Png | Self::WorkspacePng => "png",
            Self::Jpeg => "jpg",
            Self::Tiff => "tif",
            Self::Recipe => "json",
        }
    }
    pub fn limit(self) -> u64 {
        match self {
            Self::Workspace => WORKSPACE_FILE_LIMIT,
            Self::WorkspacePng => WORKSPACE_PNG_LIMIT,
            Self::Jpeg => 512 * 1024 * 1024,
            Self::Png | Self::Tiff => 768 * 1024 * 1024,
            Self::Recipe => 100_000,
        }
    }
    pub fn validate(self, filename: &str, size: u64) -> Result<(), String> {
        safe_name(filename)?;
        if !Path::new(filename)
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case(self.extension())
                || (matches!(self, Self::Jpeg) && x.eq_ignore_ascii_case("jpeg"))
                || (matches!(self, Self::Tiff) && x.eq_ignore_ascii_case("tiff")))
        {
            return Err("출력 형식과 파일 확장자가 다릅니다.".into());
        }
        if size == 0 || size > self.limit() {
            return Err("저장 파일이 허용된 크기를 벗어났습니다.".into());
        }
        Ok(())
    }
}

fn safe_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.chars().count() > MAX_NAME_CHARS
        || name.ends_with([' ', '.'])
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
    {
        return Err("파일 이름에 사용할 수 없는 문자가 있습니다.".into());
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (stem.len() == 4
        && (stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem.as_bytes()[3].is_ascii_digit())
        || ["COM¹", "COM²", "COM³", "LPT¹", "LPT²", "LPT³"].contains(&stem.as_str())
    {
        return Err("Windows 예약 파일 이름은 사용할 수 없습니다.".into());
    }
    Ok(())
}

// The OS picker supplies the path or the parent of a validated batch basename.
fn destination(path: &Path, kind: Kind, numbered: bool) -> Result<PathBuf, BatchError> {
    if !path.is_absolute() {
        return Err(BatchError::fatal("절대 저장 경로가 필요합니다."));
    }
    let path = if path.extension().is_none() {
        path.with_extension(kind.extension())
    } else {
        path.to_path_buf()
    };
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| BatchError::item("파일 이름을 읽지 못했습니다."))?;
    kind.validate(name, 1).map_err(BatchError::item)?;
    if numbered && name.encode_utf16().count() > MAX_WINDOWS_NAME_UNITS {
        return Err(BatchError::item("파일 이름이 Windows에서 허용하는 길이를 초과합니다."));
    }
    check_destination(&path, numbered)?;
    Ok(path)
}

fn check_destination(path: &Path, numbered: bool) -> Result<(), BatchError> {
    actual_folder(path.parent().ok_or_else(|| BatchError::fatal("저장 폴더가 없습니다."))?)?;
    if numbered {
        return Ok(());
    }
    match fs::symlink_metadata(path) {
        Ok(_) => Err(name_taken()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(BatchError::fatal("저장 위치를 확인하지 못했습니다.")),
    }
}

fn name_taken() -> BatchError {
    BatchError::item("기존 파일을 보호했습니다. 다른 이름으로 저장해 주세요.")
}

#[cfg(windows)]
fn batch_io_path(path: PathBuf) -> std::io::Result<PathBuf> {
    use std::{
        ffi::OsString,
        os::windows::ffi::{OsStrExt, OsStringExt},
        path::{Component, Prefix},
    };

    // tempfile's Windows move uses the supplied UTF-16 paths directly.
    let path = std::path::absolute(path)?;
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return Ok(path);
    };
    let (verbatim_prefix, skip) = match prefix.kind() {
        Prefix::Disk(_) => (r"\\?\", 0),
        Prefix::UNC(_, _) => (r"\\?\UNC\", 2),
        _ => return Ok(path),
    };
    let wide: Vec<_> = verbatim_prefix
        .encode_utf16()
        .chain(path.as_os_str().encode_wide().skip(skip))
        .collect();
    Ok(OsString::from_wide(&wide).into())
}

fn numbered_path(path: &Path, number: u32) -> PathBuf {
    let stem = path.file_stem().unwrap().to_str().unwrap();
    let extension = path.extension().unwrap().to_str().unwrap();
    let suffix = format!(" ({number}).{extension}");
    let mut name = String::new();
    let mut units = suffix.encode_utf16().count();
    for ch in stem.chars().take(MAX_NAME_CHARS - suffix.chars().count()) {
        units += ch.len_utf16();
        if units > MAX_WINDOWS_NAME_UNITS {
            break;
        }
        name.push(ch);
    }
    name.push_str(&suffix);
    path.with_file_name(name)
}

fn basename(path: &Path) -> String {
    path.file_name().unwrap().to_string_lossy().into_owned()
}

const CLEANUP_FAILED: &str = "임시 저장 파일을 정리하지 못했습니다.";

fn failed_commit(file: NamedTempFile, failure: BatchError) -> BatchError {
    match cleanup_temp(file) {
        Ok(()) => failure,
        Err(_) => BatchError::fatal(format!("{} {CLEANUP_FAILED}", failure.message)),
    }
}

#[cfg(windows)]
fn cleanup_temp(file: NamedTempFile) -> std::io::Result<()> {
    windows_temp::retry_cleanup(|| windows_temp::remove(&file), std::thread::sleep)
}

#[cfg(not(windows))]
fn cleanup_temp(file: NamedTempFile) -> std::io::Result<()> {
    file.close()
}

#[cfg(not(windows))]
fn persist_temp(file: NamedTempFile, candidate: &Path) -> Result<(), tempfile::PersistError> {
    file.persist_noclobber(candidate).map(drop)
}

#[cfg(windows)]
fn persist_temp(file: NamedTempFile, candidate: &Path) -> Result<(), tempfile::PersistError> {
    windows_temp::persist(&file, candidate).map_err(|error| tempfile::PersistError { error, file })
}

struct StagingFile(Option<NamedTempFile>);

impl StagingFile {
    fn into_inner(mut self) -> NamedTempFile {
        self.0.take().unwrap()
    }
}

impl std::ops::Deref for StagingFile {
    type Target = NamedTempFile;

    fn deref(&self) -> &Self::Target {
        self.0.as_ref().unwrap()
    }
}

impl std::ops::DerefMut for StagingFile {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.0.as_mut().unwrap()
    }
}

#[cfg(windows)]
impl Drop for StagingFile {
    fn drop(&mut self) {
        if let Some(file) = self.0.take() {
            if cleanup_temp(file).is_err() {
                eprintln!("{CLEANUP_FAILED}");
            }
        }
    }
}

#[cfg(windows)]
mod windows_temp {
    use super::{NamedTempFile, is_link};
    use std::{
        fs::{File, OpenOptions},
        io,
        mem::{offset_of, size_of},
        os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
        path::Path,
        time::Duration,
    };
    use windows::Win32::{
        Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION, HANDLE},
        Storage::FileSystem::{
            DELETE, FILE_ACCESS_RIGHTS, FILE_ATTRIBUTE_NORMAL, FILE_BASIC_INFO, FILE_DISPOSITION_INFO,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FILE_READ_ATTRIBUTES, FILE_RENAME_INFO,
            FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_WRITE_ATTRIBUTES, FileBasicInfo,
            FileDispositionInfo, FileIdInfo, FileRenameInfo, GetFileInformationByHandleEx,
            SetFileInformationByHandle,
        },
    };

    fn io_error(error: windows::core::Error) -> io::Error {
        let code = error.code().0 as u32;
        if code >> 16 == 0x8007 {
            io::Error::from_raw_os_error((code & 0xffff) as i32)
        } else {
            io::Error::other(error)
        }
    }

    fn identity(file: &File) -> io::Result<(u64, [u8; 16])> {
        let mut info = FILE_ID_INFO::default();
        unsafe {
            GetFileInformationByHandleEx(
                HANDLE(file.as_raw_handle()),
                FileIdInfo,
                (&raw mut info).cast(),
                size_of::<FILE_ID_INFO>() as u32,
            )
        }
        .map_err(io_error)?;
        if info.FileId.Identifier == [0; 16] {
            return Err(io::Error::other("temporary file identity is unavailable"));
        }
        Ok((info.VolumeSerialNumber, info.FileId.Identifier))
    }

    // Probe the target volume before creating a temporary file. A path-only
    // cleanup on a volume without stable file identities could delete a replacement.
    pub(super) fn check_volume(folder: &Path) -> io::Result<()> {
        use windows::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
        let directory = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
            .open(folder)?;
        identity(&directory).map(|_| ())
    }

    fn open_owned(file: &NamedTempFile, extra_access: FILE_ACCESS_RIGHTS) -> io::Result<File> {
        // The original handle pins its identity. The new handle excludes other
        // delete access while we compare identities and act on that same handle.
        let current = OpenOptions::new()
            .access_mode((DELETE | FILE_READ_ATTRIBUTES | extra_access).0)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(file.path())?;
        if is_link(&current.metadata()?) || identity(&current)? != identity(file.as_file())? {
            return Err(io::Error::other("temporary file was replaced"));
        }
        Ok(current)
    }

    pub(super) fn retry_cleanup(
        mut remove: impl FnMut() -> io::Result<()>,
        mut wait: impl FnMut(Duration),
    ) -> io::Result<()> {
        for delay_ms in [10, 20, 40, 80] {
            match remove() {
                Err(error) if error.raw_os_error().is_some_and(|code| {
                    code as u32 == ERROR_SHARING_VIOLATION.0 || code as u32 == ERROR_LOCK_VIOLATION.0
                }) => wait(Duration::from_millis(delay_ms)),
                result => return result,
            }
        }
        remove()
    }

    pub(super) fn remove(file: &NamedTempFile) -> io::Result<()> {
        let current = match open_owned(file, FILE_ACCESS_RIGHTS::default()) {
            Ok(current) => current,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
        unsafe {
            SetFileInformationByHandle(
                HANDLE(current.as_raw_handle()),
                FileDispositionInfo,
                (&raw const disposition).cast(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        }
        .map_err(io_error)
    }

    pub(super) fn persist(file: &NamedTempFile, candidate: &Path) -> io::Result<()> {
        let current = open_owned(file, FILE_WRITE_ATTRIBUTES)?;
        let handle = HANDLE(current.as_raw_handle());
        let attributes = FILE_BASIC_INFO {
            FileAttributes: FILE_ATTRIBUTE_NORMAL.0,
            ..FILE_BASIC_INFO::default()
        };
        unsafe {
            SetFileInformationByHandle(
                handle,
                FileBasicInfo,
                (&raw const attributes).cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        }
        .map_err(io_error)?;

        let name: Vec<u16> = candidate.as_os_str().encode_wide().collect();
        let name_bytes = name.len() * size_of::<u16>();
        let size = (offset_of!(FILE_RENAME_INFO, FileName) + name_bytes + size_of::<u16>())
            .max(size_of::<FILE_RENAME_INFO>());
        // FILE_RENAME_INFO has a variable-length UTF-16 tail and pointer alignment.
        // Zeroes leave ReplaceIfExists false, RootDirectory null and the name terminated.
        let mut buffer = vec![0_usize; size.div_ceil(size_of::<usize>())];
        let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        unsafe {
            (*info).FileNameLength = name_bytes as u32;
            let target = (&raw mut (*info).FileName).cast::<u16>();
            std::ptr::copy_nonoverlapping(name.as_ptr(), target, name.len());
            SetFileInformationByHandle(handle, FileRenameInfo, info.cast(), size as u32)
        }
        .map_err(io_error)
    }
}

pub fn actual_folder(path: &Path) -> Result<(), BatchError> {
    if !path.is_absolute() { return Err(BatchError::fatal("절대 저장 경로가 필요합니다.")); }
    for parent in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let metadata =
            fs::symlink_metadata(parent).map_err(|_| BatchError::fatal("저장 폴더에 접근하지 못했습니다."))?;
        if !metadata.is_dir() || is_link(&metadata) {
            return Err(BatchError::fatal("연결된 폴더가 아닌 실제 폴더에 저장해 주세요."));
        }
    }
    Ok(())
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

// The WebView validates the chunk CRCs, workspace digest and assets. The host
// checks the staging file's bounds and shape before the no-clobber rename.
fn valid_workspace_png(file: &mut (impl Read + Seek), size: u64) -> std::io::Result<bool> {
    const PART_CAP: u64 = CHUNK_BYTES as u64;
    const MAX_PARTS: u32 = 1121;
    const COVER_CAP: u64 = 20 * MIB;
    const LUT_CAP: u64 = 384 * MIB;
    const LUT_MANIFEST_CAP: u64 = 2 + 48 * (255 * 6 + 128);
    if size > WORKSPACE_PNG_LIMIT {
        return Ok(false);
    }
    file.rewind()?;
    let mut signature = [0; 8];
    file.read_exact(&mut signature)?;
    if &signature != b"\x89PNG\r\n\x1a\n" {
        return Ok(false);
    }

    let mut offset = 8_u64;
    let mut data_started = false;
    let mut data_closed = false;
    let mut parts = 0_u32;
    let mut payload_size = 0_u64;
    let mut first_part = (0, 0);
    let mut has_manifest = false;
    for _ in 0..65_536 {
        if offset + 12 > size {
            return Ok(false);
        }
        let mut chunk = [0; 8];
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut chunk)?;
        let length = u64::from(u32::from_be_bytes(chunk[..4].try_into().unwrap()));
        let tag = &chunk[4..];
        let end = offset + length + 12;
        if end > size || length > 0x7fff_ffff || (offset == 8) != (tag == b"IHDR")
            || !tag.iter().all(u8::is_ascii_alphabetic) || !tag[2].is_ascii_uppercase()
        {
            return Ok(false);
        }
        if tag == b"IDAT" {
            if data_closed {
                return Ok(false);
            }
            data_started = true;
        } else if data_started {
            data_closed = true;
        }
        if (has_manifest && tag != b"IEND")
            || (parts > 0 && !matches!(tag, b"pfWS" | b"pfWH" | b"IEND"))
        {
            return Ok(false);
        }
        match tag {
            b"IHDR" => {
                let mut dimensions = [0; 8];
                if length != 13 {
                    return Ok(false);
                }
                file.read_exact(&mut dimensions)?;
                if dimensions[..4] == [0; 4] || dimensions[4..] == [0; 4] {
                    return Ok(false);
                }
            }
            b"pfWS" => {
                if !data_started || parts == MAX_PARTS || !(5..=PART_CAP + 4).contains(&length)
                    || payload_size != u64::from(parts) * PART_CAP
                    || (parts == 0 && offset + 12 > COVER_CAP)
                {
                    return Ok(false);
                }
                let mut index = [0; 4];
                file.read_exact(&mut index)?;
                if u32::from_be_bytes(index) != parts {
                    return Ok(false);
                }
                if parts == 0 {
                    first_part = (offset + 12, length - 4);
                }
                parts += 1;
                payload_size += length - 4;
            }
            b"pfWH" => {
                let (version, width) = match length {
                    44 => (1, 4),
                    48 => (2, 8),
                    _ => return Ok(false),
                };
                let layout_bytes = width + 4;
                if parts == 0 || first_part.1 < layout_bytes as u64 {
                    return Ok(false);
                }
                let read_size = |bytes: &[u8]| match version {
                    1 => u64::from(u32::from_be_bytes(bytes.try_into().unwrap())),
                    _ => u64::from_be_bytes(bytes.try_into().unwrap()),
                };
                let mut values = [0; 16];
                file.read_exact(&mut values[..8 + width])?;
                if u32::from_be_bytes(values[..4].try_into().unwrap()) != version
                    || u32::from_be_bytes(values[4..8].try_into().unwrap()) != parts
                    || read_size(&values[8..8 + width]) != payload_size
                {
                    return Ok(false);
                }
                file.seek(SeekFrom::Start(first_part.0))?;
                file.read_exact(&mut values[..layout_bytes])?;
                let document_size = read_size(&values[..width]);
                let lut_manifest = u64::from(u32::from_be_bytes(values[width..layout_bytes].try_into().unwrap()));
                if !(12..=WORKSPACE_FILE_LIMIT).contains(&document_size)
                    || !(2..=LUT_MANIFEST_CAP).contains(&lut_manifest)
                {
                    return Ok(false);
                }
                let layout_end = layout_bytes as u64 + lut_manifest + document_size;
                if payload_size.checked_sub(layout_end).is_none_or(|lut_bytes| lut_bytes > LUT_CAP) {
                    return Ok(false);
                }
                has_manifest = true;
            }
            b"IEND" => {
                let mut crc = [0; 4];
                file.read_exact(&mut crc)?;
                return Ok(has_manifest && length == 0 && end == size && crc == 0xae42_6082_u32.to_be_bytes());
            }
            _ => {}
        }
        offset = end;
    }
    Ok(false)
}

#[derive(Serialize)]
pub struct Ticket {
    pub id: String,
    pub name: String,
}
#[derive(Serialize)]
pub struct Saved {
    pub name: String,
}

pub struct Transfer {
    pub id: String,
    path: PathBuf,
    file: StagingFile,
    kind: Kind,
    numbered: bool,
    expected: u64,
    written: u64,
    prefix: Vec<u8>,
}

impl Transfer {
    pub fn new(path: &Path, kind: Kind, size: u64) -> Result<Self, String> {
        Self::start(path, kind, size, false).map_err(|e| e.message)
    }
    pub fn new_batch(path: &Path, kind: Kind, size: u64) -> Result<Self, BatchError> {
        Self::start(path, kind, size, true)
    }
    fn start(path: &Path, kind: Kind, size: u64, numbered: bool) -> Result<Self, BatchError> {
        if size == 0 || size > kind.limit() {
            return Err(BatchError::item("저장 파일 크기가 올바르지 않습니다."));
        }
        let path = destination(path, kind, numbered)?;
        #[cfg(windows)]
        let path = if numbered {
            batch_io_path(path).map_err(|_| BatchError::fatal("저장 경로를 읽지 못했습니다."))?
        } else {
            path
        };
        #[cfg(windows)]
        windows_temp::check_volume(path.parent().unwrap()).map_err(|_| {
            BatchError::fatal("저장 폴더에서 파일의 동일성을 확인할 수 없습니다. 다른 로컬 폴더를 선택해 주세요.")
        })?;
        let mut builder = tempfile::Builder::new();
        builder.prefix(".photoframe-save-").suffix(".tmp");
        // Avoid tempfile's path-only deletion when a Windows staging name is reused.
        #[cfg(windows)]
        builder.disable_cleanup(true);
        let file = builder
            .tempfile_in(path.parent().unwrap())
            .map_err(|_| BatchError::fatal("저장 폴더에 임시 파일을 만들지 못했습니다."))?;
        Ok(Self {
            id: uuid::Uuid::new_v4().to_string(),
            path,
            file: StagingFile(Some(file)),
            kind,
            numbered,
            expected: size,
            written: 0,
            prefix: Vec::new(),
        })
    }
    pub fn ticket(&self) -> Ticket {
        Ticket {
            id: self.id.clone(),
            name: basename(&self.path),
        }
    }
    pub fn write(&mut self, offset: u64, bytes: &[u8]) -> Result<(), String> {
        if offset != self.written
            || bytes.is_empty()
            || bytes.len() > CHUNK_BYTES
            || self
                .written
                .checked_add(bytes.len() as u64)
                .is_none_or(|n| n > self.expected)
        {
            return Err("파일 전송 순서 또는 크기가 올바르지 않습니다.".into());
        }
        // Only a small signature (or bounded recipe JSON) is retained in host memory.
        let prefix_limit = if matches!(self.kind, Kind::Recipe) {
            100_000
        } else {
            16
        };
        let take = bytes.len().min(prefix_limit - self.prefix.len());
        self.prefix.extend_from_slice(&bytes[..take]);
        self.file
            .write_all(bytes)
            .map_err(|_| "파일 쓰기에 실패했습니다. 저장 공간과 권한을 확인해 주세요.")?;
        self.written += bytes.len() as u64;
        Ok(())
    }
    pub fn abort(self) -> Result<(), String> {
        cleanup_temp(self.file.into_inner()).map_err(|_| CLEANUP_FAILED.into())
    }
    pub fn commit(self) -> Result<Saved, String> {
        self.commit_batch().map_err(|e| e.message)
    }
    fn prepare_commit(&mut self) -> Result<(), BatchError> {
        if self.written != self.expected {
            return Err(BatchError::fatal("전송이 끝나지 않아 저장하지 않았습니다."));
        }
        let valid = match self.kind {
            Kind::Workspace => self.prefix.starts_with(b"PFSTUDIO"),
            Kind::WorkspacePng => valid_workspace_png(self.file.as_file_mut(), self.expected).unwrap_or(false),
            Kind::Png => self.prefix.starts_with(b"\x89PNG\r\n\x1a\n"),
            Kind::Jpeg => self.prefix.starts_with(b"\xff\xd8\xff"),
            Kind::Tiff => self.prefix.len() >= 8 && (self.prefix.starts_with(b"II*\0") || self.prefix.starts_with(b"MM\0*")),
            Kind::Recipe => serde_json::from_slice::<serde_json::Value>(&self.prefix)
                .is_ok_and(|v| v.is_object()),
        };
        if !valid {
            return Err(BatchError::item("저장 형식과 파일 내용이 다릅니다."));
        }
        check_destination(&self.path, self.numbered)?;
        self.file
            .flush()
            .and_then(|_| self.file.as_file().sync_all())
            .map_err(|_| BatchError::fatal("파일 기록을 완료하지 못했습니다. 기존 파일은 변경하지 않았습니다."))?;
        Ok(())
    }
    pub fn commit_batch(mut self) -> Result<Saved, BatchError> {
        if let Err(error) = self.prepare_commit() {
            return Err(failed_commit(self.file.into_inner(), error));
        }

        let mut file = self.file.into_inner();
        let mut candidate = self.path.clone();
        let mut number = 1_u32;
        loop {
            // The move claims the name atomically, including collisions after validation.
            let error = match persist_temp(file, &candidate) {
                Ok(()) => {
                    return Ok(Saved {
                        name: basename(&candidate),
                    });
                }
                Err(error) => error,
            };
            file = error.file;
            if error.error.kind() != ErrorKind::AlreadyExists {
                let failure = BatchError::fatal(
                    "파일 저장을 완료하지 못했습니다. 기존 파일은 변경하지 않았습니다.",
                );
                return Err(failed_commit(file, failure));
            }
            if !self.numbered {
                return Err(failed_commit(file, name_taken()));
            }
            let Some(next) = number.checked_add(1) else {
                let failure = BatchError::item("사용할 수 있는 번호가 붙은 파일 이름이 없습니다.");
                return Err(failed_commit(file, failure));
            };
            number = next;
            candidate = numbered_path(&self.path, number);
        }
    }
}

#[derive(Default)]
pub enum Slot {
    #[default]
    Idle,
    Choosing(String),
    Committing,
    Writing(Transfer),
}
#[derive(Default)]
pub struct SaveState(pub Mutex<crate::batch::Session>);

#[cfg(test)]
mod tests {
    use super::*;
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nfixture";

    #[cfg(windows)]
    fn block_delete(path: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
        fs::OpenOptions::new()
            .read(true)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
            .open(path)
            .unwrap()
    }

    #[test]
    fn work_png_requires_ordered_work_chunks_before_atomic_save() {
        let plain = include_bytes!("../../tests/fixtures/base.png");
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("work.png");
        let mut ordinary = Transfer::new(&output, Kind::WorkspacePng, plain.len() as u64).unwrap();
        ordinary.write(0, plain).unwrap();
        assert!(ordinary.commit().is_err());
        assert!(!output.exists());

        let insert = plain.len() - 12;
        for version in [1_u32, 2] {
            let mut project = plain[..insert].to_vec();
            let mut part = vec![0; 4]; // Part index.
            let width = if version == 1 { 4 } else { 8 };
            part.extend_from_slice(&14_u64.to_be_bytes()[8 - width..]);
            part.extend_from_slice(&2_u32.to_be_bytes());
            part.extend_from_slice(b"[]PFSTUDIO\x02\0\0\0{}");
            let mut manifest = vec![0; 40 + width];
            manifest[..4].copy_from_slice(&version.to_be_bytes());
            manifest[4..8].copy_from_slice(&1_u32.to_be_bytes());
            manifest[8..8 + width].copy_from_slice(&((part.len() - 4) as u64).to_be_bytes()[8 - width..]);
            for (tag, data) in [(b"pfWS", part), (b"pfWH", manifest)] {
                project.extend_from_slice(&(data.len() as u32).to_be_bytes());
                project.extend_from_slice(tag);
                project.extend_from_slice(&data);
                // The host validates structure; the TypeScript tests cover CRCs and hashes.
                project.extend_from_slice(&[0; 4]);
            }
            project.extend_from_slice(&plain[insert..]);
            let output = dir.path().join(format!("work-v{version}.png"));
            let mut save = Transfer::new(&output, Kind::WorkspacePng, project.len() as u64).unwrap();
            save.write(0, &project).unwrap();
            save.commit().unwrap();
            assert_eq!(fs::read(output).unwrap(), project);
        }
    }

    #[test]
    fn work_png_v2_checks_wide_payload_and_document_lengths() {
        use std::{collections::BTreeMap, io};

        // Expose only the byte ranges inspected by the host. No multi-GiB allocation or file is needed.
        #[derive(Default)]
        struct SparsePng {
            offset: u64,
            regions: BTreeMap<u64, Vec<u8>>,
        }
        impl Read for SparsePng {
            fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
                let (start, data) = self.regions.range(..=self.offset).next_back().unwrap();
                let start = (self.offset - *start) as usize;
                let data = &data[start..start + out.len()];
                out.copy_from_slice(data);
                self.offset += out.len() as u64;
                Ok(out.len())
            }
        }
        impl Seek for SparsePng {
            fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
                let SeekFrom::Start(offset) = position else { unreachable!() };
                self.offset = offset;
                Ok(offset)
            }
        }

        let check = |payload: u64, document: u64, declared: u64| {
            let plain = include_bytes!("../../tests/fixtures/base.png");
            let count = payload.div_ceil(CHUNK_BYTES as u64) as u32;
            let mut offset = (plain.len() - 12) as u64;
            let mut file = SparsePng::default();
            file.regions.insert(0, plain[..offset as usize].to_vec());
            for index in 0..count {
                let bytes = (payload - u64::from(index) * CHUNK_BYTES as u64).min(CHUNK_BYTES as u64);
                let mut head = ((bytes + 4) as u32).to_be_bytes().to_vec();
                head.extend_from_slice(b"pfWS");
                head.extend_from_slice(&index.to_be_bytes());
                if index == 0 {
                    head.extend_from_slice(&document.to_be_bytes());
                    head.extend_from_slice(&2_u32.to_be_bytes());
                }
                file.regions.insert(offset, head);
                offset += bytes + 16;
            }
            let mut footer = 48_u32.to_be_bytes().to_vec();
            footer.extend_from_slice(b"pfWH");
            footer.extend_from_slice(&2_u32.to_be_bytes());
            footer.extend_from_slice(&count.to_be_bytes());
            footer.extend_from_slice(&declared.to_be_bytes());
            footer.extend_from_slice(&[0; 36]);
            footer.extend_from_slice(&plain[plain.len() - 12..]);
            let size = offset + footer.len() as u64;
            file.regions.insert(offset, footer);
            valid_workspace_png(&mut file, size).unwrap()
        };
        for payload in [(1_u64 << 32) - 1, 1_u64 << 32, (1_u64 << 32) + 1] {
            assert!(check(payload, payload - 14, payload));
            assert!(!check(payload, payload - 14, payload - 1));
            assert!(!check(payload, u64::MAX, payload));
        }
        let max_payload = 14 + WORKSPACE_FILE_LIMIT + 384 * MIB;
        assert!(check(max_payload, WORKSPACE_FILE_LIMIT, max_payload));
        assert!(!check(max_payload, WORKSPACE_FILE_LIMIT + 1, max_payload));
        let too_many_parts = 1121 * CHUNK_BYTES as u64 + 1;
        assert!(!check(too_many_parts, WORKSPACE_FILE_LIMIT, too_many_parts));
    }

    #[test]
    fn jpeg_tiff_kinds_accept_only_matching_extensions_and_signatures() {
        let dir = tempfile::tempdir().unwrap();
        for (index, (kind, extension, alias, bytes)) in [
            (Kind::Jpeg, "jpg", "JPEG", b"\xff\xd8\xff\xe0fixture".as_slice()),
            (Kind::Tiff, "tif", "TIFF", b"II*\0\x08\0\0\0fixture".as_slice()),
            (Kind::Tiff, "tif", "TIF", b"MM\0*\0\0\0\x08fixture".as_slice()),
        ].into_iter().enumerate() {
            assert!(kind.validate(&format!("사진.{alias}"), bytes.len() as u64).is_ok());
            assert!(kind.validate("사진.png", bytes.len() as u64).is_err());
            assert!(kind.validate(&format!("사진.{extension}"), kind.limit() + 1).is_err());
            let path = dir.path().join(format!("사진{index}"));
            let mut save = Transfer::new(&path, kind, bytes.len() as u64).unwrap();
            save.write(0, &bytes[..2]).unwrap(); save.write(2, &bytes[2..]).unwrap();
            save.commit().unwrap();
            assert_eq!(fs::read(path.with_extension(extension)).unwrap(), bytes);
            assert!(Transfer::new(&path, kind, bytes.len() as u64).is_err());
            let bad = dir.path().join(format!("bad{index}.{extension}"));
            let mut save = Transfer::new(&bad, kind, PNG.len() as u64).unwrap();
            save.write(0, PNG).unwrap();
            assert!(save.commit().is_err()); assert!(!bad.exists());
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
    }
    #[test]
    fn jpeg_and_tiff_late_collision_preserve_existing_bytes() {
        let dir = tempfile::tempdir().unwrap();
        for (kind, bytes) in [(Kind::Jpeg, b"\xff\xd8\xfffixture".as_slice()), (Kind::Tiff, b"II*\0\x08\0\0\0fixture".as_slice())] {
            let path = dir.path().join(format!("보정.{}", kind.extension()));
            let mut save = Transfer::new(&path, kind, bytes.len() as u64).unwrap();
            save.write(0, bytes).unwrap(); fs::write(&path, b"original").unwrap();
            assert!(save.commit().is_err()); assert_eq!(fs::read(&path).unwrap(), b"original");
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
    #[test]
    #[cfg(windows)]
    fn batch_cleanup_failure_is_fatal_when_windows_blocks_the_move() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("collision.png");
        let mut save = Transfer::new_batch(&path, Kind::Png, PNG.len() as u64).unwrap();
        save.write(0, PNG).unwrap();
        let temp = save.file.path().to_path_buf();
        let lock = block_delete(&temp);
        fs::write(&path, b"original").unwrap();
        let error = save.commit_batch().err().unwrap();
        assert!(error.fatal);
        assert!(error.message.contains(CLEANUP_FAILED));
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert!(!dir.path().join("collision (2).png").exists());
        drop(lock);
        assert_eq!(fs::read(&temp).unwrap(), PNG);
        fs::remove_file(temp).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn cleanup_retries_only_a_bounded_number_of_times_while_locked() {
        let dir = tempfile::tempdir().unwrap();
        let save = Transfer::new_batch(&dir.path().join("output.png"), Kind::Png, PNG.len() as u64).unwrap();
        let lock = block_delete(save.file.path());
        let mut waits = Vec::new();
        let error = windows_temp::retry_cleanup(|| windows_temp::remove(&save.file), |delay| {
            waits.push(delay.as_millis());
        })
        .unwrap_err();
        assert_eq!(error.raw_os_error(), Some(32)); // ERROR_SHARING_VIOLATION
        assert_eq!(waits, [10, 20, 40, 80]);
        assert!(save.file.path().exists());
        drop(lock);
        save.abort().unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn cleanup_removes_the_original_after_the_first_sharing_violation() {
        let dir = tempfile::tempdir().unwrap();
        let save = Transfer::new_batch(&dir.path().join("output.png"), Kind::Png, PNG.len() as u64).unwrap();
        let file = save.file.into_inner();
        let mut lock = Some(block_delete(file.path()));
        windows_temp::retry_cleanup(|| windows_temp::remove(&file), |_| {
            drop(lock.take().expect("expected only one sharing violation"));
        })
        .unwrap();
        assert!(lock.is_none());
        drop(file);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn cleanup_leaves_a_replacement_created_between_attempts_and_the_moved_file() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("finished.png");
        let mut save = Transfer::new_batch(&output, Kind::Png, PNG.len() as u64).unwrap();
        save.write(0, PNG).unwrap();
        let temp = save.file.path().to_path_buf();
        let mut lock = Some(block_delete(&temp));
        let result = windows_temp::retry_cleanup(|| windows_temp::remove(&save.file), |_| {
            drop(lock.take().expect("a replacement must not be retried"));
            fs::rename(&temp, &output).unwrap();
            fs::write(&temp, b"replacement").unwrap();
        });
        assert!(result.is_err());
        assert!(lock.is_none());
        drop(save);
        assert_eq!(fs::read(&temp).unwrap(), b"replacement");
        assert_eq!(fs::read(output).unwrap(), PNG);
    }

    #[cfg(windows)]
    #[test]
    fn batch_commit_refuses_to_publish_or_remove_a_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("output.png");
        let mut save = Transfer::new_batch(&output, Kind::Png, PNG.len() as u64).unwrap();
        save.write(0, PNG).unwrap();
        let temp = save.file.path().to_path_buf();
        let finished = dir.path().join("finished.png");
        fs::rename(&temp, &finished).unwrap();
        fs::write(&temp, b"replacement").unwrap();

        let error = save.commit_batch().err().unwrap();
        assert!(error.fatal);
        assert!(error.message.contains(CLEANUP_FAILED));
        assert!(!output.exists());
        assert_eq!(fs::read(temp).unwrap(), b"replacement");
        assert_eq!(fs::read(finished).unwrap(), PNG);
    }

    #[cfg(windows)]
    #[test]
    fn failed_batch_commit_cleans_up_after_a_short_lock_and_keeps_the_original_error() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("output.png");
        let mut save = Transfer::new_batch(&output, Kind::Png, PNG.len() as u64).unwrap();
        save.write(0, &[0; PNG.len()]).unwrap();
        let lock = block_delete(save.file.path());
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(30));
            drop(lock);
        });
        let error = save.commit_batch().err().unwrap();
        release.join().unwrap();
        assert!(!error.fatal);
        assert_eq!(error.message, "저장 형식과 파일 내용이 다릅니다.");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn batch_numbering_respects_windows_filename_limits() {
        let dir = tempfile::tempdir().unwrap();
        for (stem, trimmed) in [
            ("a".repeat(236), "a".repeat(232)),
            (format!("{}x", "📷".repeat(125)), "📷".repeat(123)),
        ] {
            let name = format!("{stem}.PNG");
            let path = dir.path().join(&name);
            fs::write(&path, b"original").unwrap();
            let mut save = Transfer::new_batch(&path, Kind::Png, PNG.len() as u64).unwrap();
            save.write(0, PNG).unwrap();
            let saved = save.commit_batch().unwrap();
            assert_eq!(saved.name, format!("{trimmed} (2).PNG"));
            Kind::Png.validate(&saved.name, PNG.len() as u64).unwrap();
            assert_eq!(fs::read(dir.path().join(saved.name)).unwrap(), PNG);
            assert_eq!(fs::read(&path).unwrap(), b"original");
        }

        let too_long = dir.path().join(format!("{}.png", "📷".repeat(126)));
        let error = Transfer::new_batch(&too_long, Kind::Png, PNG.len() as u64)
            .err()
            .unwrap();
        assert!(!error.fatal);
        assert!(error.message.contains("길이를 초과"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4);
    }
    #[test]
    fn writes_unicode_path_and_supplies_extension() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("보정 사진");
        let mut save = Transfer::new(&path, Kind::Png, PNG.len() as u64).unwrap();
        save.write(0, &PNG[..5]).unwrap();
        save.write(5, &PNG[5..]).unwrap();
        assert_eq!(save.commit().unwrap().name, "보정 사진.png");
        assert_eq!(fs::read(path.with_extension("png")).unwrap(), PNG);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn existing_file_and_hardlink_are_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("original.png");
        fs::write(&path, b"original").unwrap();
        let link = dir.path().join("alias.png");
        fs::hard_link(&path, &link).unwrap();
        assert!(Transfer::new(&path, Kind::Png, 8).is_err());
        assert!(Transfer::new(&link, Kind::Png, 8).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }
    #[test]
    fn late_collision_keeps_existing_bytes_and_cleans_temp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.png");
        let mut save = Transfer::new(&path, Kind::Png, PNG.len() as u64).unwrap();
        save.write(0, PNG).unwrap();
        fs::write(&path, b"other process").unwrap();
        assert!(save.commit().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"other process");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn noclobber_move_itself_rejects_a_race() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.png");
        let mut save = Transfer::new(&path, Kind::Png, PNG.len() as u64).unwrap();
        save.write(0, PNG).unwrap();
        save.prepare_commit().unwrap();
        fs::write(&path, b"original").unwrap();
        let error = persist_temp(save.file.into_inner(), &path).unwrap_err();
        assert_eq!(error.error.kind(), ErrorKind::AlreadyExists);
        cleanup_temp(error.file).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn rejects_bad_sequence_and_drop_aborts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.png");
        let mut save = Transfer::new(&path, Kind::Png, PNG.len() as u64).unwrap();
        assert!(save.write(1, PNG).is_err());
        assert!(save.write(0, &[]).is_err());
        save.write(0, PNG).unwrap();
        assert!(save.write(PNG.len() as u64, b"x").is_err());
        drop(save);
        assert!(!path.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    #[test]
    fn incomplete_or_wrong_kind_never_publishes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.png");
        let mut save = Transfer::new(&path, Kind::Png, 12).unwrap();
        save.write(0, b"bad bytes").unwrap();
        assert!(save.commit().is_err());
        let mut save = Transfer::new(&path, Kind::Png, 9).unwrap();
        save.write(0, b"bad bytes").unwrap();
        assert!(save.commit().is_err());
        assert!(!path.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    #[test]
    fn validates_names_sizes_kinds_and_chunks() {
        for name in [
            "../a.png", "a.jpg", "a.png.", "a.png ", "CON.png", "COM1.png", "x:y.png", "a\n.png",
        ] {
            assert!(Kind::Png.validate(name, 8).is_err(), "{name}");
        }
        assert!(Kind::Png.validate("x.png", 0).is_err());
        assert!(
            Kind::Workspace
                .validate("x.photoframe", Kind::Workspace.limit() + 1)
                .is_err()
        );
        let dir = tempfile::tempdir().unwrap();
        let mut save = Transfer::new(
            &dir.path().join("x.png"),
            Kind::Png,
            (CHUNK_BYTES + 1) as u64,
        )
        .unwrap();
        assert!(save.write(0, &vec![0; CHUNK_BYTES + 1]).is_err());
    }
    #[test]
    fn rejected_directory_leaves_no_file() {
        let dir = tempfile::tempdir().unwrap();
        assert!(Transfer::new(&dir.path().join("missing/x.png"), Kind::Png, 8).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    #[test]
    fn workspace_and_recipe_signatures_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        for (name, kind, bytes) in [
            ("x.photoframe", Kind::Workspace, b"PFSTUDIO1234".as_slice()),
            ("x.json", Kind::Recipe, b"{\"version\":1}"),
        ] {
            let path = dir.path().join(name);
            let mut save = Transfer::new(&path, kind, bytes.len() as u64).unwrap();
            save.write(0, bytes).unwrap();
            assert_eq!(save.commit().unwrap().name, name);
            assert!(Transfer::new(&path, kind, bytes.len() as u64).is_err());
            let late = dir.path().join(format!("late-{name}"));
            let mut save = Transfer::new(&late, kind, bytes.len() as u64).unwrap();
            save.write(0, bytes).unwrap();
            fs::write(&late, b"original").unwrap();
            assert!(save.commit().is_err());
            assert_eq!(fs::read(&late).unwrap(), b"original");
        }
        let mut save = Transfer::new(&dir.path().join("bad.json"), Kind::Recipe, 2).unwrap();
        save.write(0, b"[]").unwrap();
        assert!(save.commit().is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4);
    }
}
