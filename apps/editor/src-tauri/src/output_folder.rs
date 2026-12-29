use crate::save::BatchError;
use std::path::Path;

#[cfg(windows)]
pub struct OutputFolder {
    path: std::path::PathBuf,
    identity: (u64, [u8; 16]),
    // Keep the original directory object alive so a recreated path cannot reuse its identity.
    _directory: std::fs::File,
}

#[cfg(windows)]
impl OutputFolder {
    pub fn from_choice(path: &Path) -> Option<Self> {
        if !local_drive(path) {
            return None;
        }
        let (directory, identity) = inspect_directory(path).ok()?;
        Some(Self { path: path.to_path_buf(), identity, _directory: directory })
    }

    pub fn show(&self) -> Result<(), BatchError> {
        use std::os::windows::ffi::OsStrExt;
        use windows::{
            Win32::{
                System::Com::{COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize},
                UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
            },
            core::{PCWSTR, w},
        };

        let (_current, identity) = inspect_directory(&self.path)?;
        if identity != self.identity {
            return Err(BatchError::fatal("선택한 출력 폴더가 바뀌었습니다."));
        }
        let path: Vec<u16> = self.path.as_os_str().encode_wide().chain([0]).collect();
        // Run the fixed Explorer verb in an STA without passing a command line.
        let opened = unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
                .ok().map_err(|_| BatchError::fatal("Windows 탐색기를 준비하지 못했습니다."))?;
            let result = ShellExecuteW(None, w!("explore"), PCWSTR(path.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
            CoUninitialize();
            result.0 as usize > 32
        };
        if opened { Ok(()) } else { Err(BatchError::fatal("출력 폴더를 열지 못했습니다.")) }
    }
}

#[cfg(windows)]
fn local_drive(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    use windows::{Win32::{Storage::FileSystem::GetDriveTypeW, System::WindowsProgramming::DRIVE_FIXED}, core::PCWSTR};
    let Some(Component::Prefix(prefix)) = path.components().next() else { return false; };
    let Prefix::Disk(letter) = prefix.kind() else { return false; };
    let drive = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
    path.is_absolute() && unsafe { GetDriveTypeW(PCWSTR(drive.as_ptr())) == DRIVE_FIXED }
}

#[cfg(windows)]
fn inspect_directory(path: &Path) -> Result<(std::fs::File, (u64, [u8; 16])), BatchError> {
    use std::os::windows::{fs::{MetadataExt, OpenOptionsExt}, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx},
    };
    crate::save::actual_folder(path)?;
    let folder_error = |_| BatchError::fatal("출력 폴더를 확인하지 못했습니다.");
    let file = std::fs::OpenOptions::new().access_mode(0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path).map_err(folder_error)?;
    let metadata = file.metadata().map_err(folder_error)?;
    if !metadata.is_dir() || metadata.file_attributes() & 0x400 != 0 {
        return Err(BatchError::fatal("선택한 출력 폴더가 바뀌었습니다."));
    }
    let mut id = FILE_ID_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(HANDLE(file.as_raw_handle()), FileIdInfo,
            (&raw mut id).cast(), std::mem::size_of_val(&id) as u32)
    }.map_err(|_| BatchError::fatal("출력 폴더를 확인하지 못했습니다."))?;
    Ok((file, (id.VolumeSerialNumber, id.FileId.Identifier)))
}

#[cfg(not(windows))]
pub struct OutputFolder;

#[cfg(not(windows))]
impl OutputFolder {
    pub fn from_choice(_: &Path) -> Option<Self> { None }
    pub fn show(&self) -> Result<(), BatchError> {
        Err(BatchError::fatal("출력 폴더 열기는 Windows 앱에서 사용할 수 있습니다."))
    }
}
