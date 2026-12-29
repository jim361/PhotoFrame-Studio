use crate::CleanupError;
use std::{
    ffi::c_void,
    fs::File,
    io,
    mem::size_of,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Security::SECURITY_ATTRIBUTES,
    System::{
        JobObjects::*, Pipes::CreatePipe, Threading::*,
        WindowsProgramming::PROCESS_CREATION_CHILD_PROCESS_RESTRICTED,
    },
};

pub(crate) struct Process {
    process: OwnedHandle,
    job: Option<OwnedHandle>,
    pub pid: u32,
    settled: bool,
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn pipe(inherit_reader: bool) -> io::Result<(OwnedHandle, OwnedHandle)> {
    let (mut read, mut write) = (null_mut(), null_mut());
    let security = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        bInheritHandle: 1,
        ..Default::default()
    };
    unsafe {
        check(CreatePipe(&mut read, &mut write, &security, 0))?;
        let ends = (
            OwnedHandle::from_raw_handle(read),
            OwnedHandle::from_raw_handle(write),
        );
        check(SetHandleInformation(
            if inherit_reader { write } else { read },
            HANDLE_FLAG_INHERIT,
            0,
        ))?;
        Ok(ends)
    }
}

struct Attributes {
    // The attribute list needs native pointer alignment.
    _buffer: Vec<usize>,
    ptr: LPPROC_THREAD_ATTRIBUTE_LIST,
}

impl Attributes {
    fn new() -> io::Result<Self> {
        let mut bytes = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), 3, 0, &mut bytes) };
        let mut buffer = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let ptr = buffer.as_mut_ptr().cast();
        unsafe { check(InitializeProcThreadAttributeList(ptr, 3, 0, &mut bytes))? };
        Ok(Self {
            _buffer: buffer,
            ptr,
        })
    }

    // Windows borrows the value through CreateProcessW; it must outlive the list.
    unsafe fn add<T>(&self, attribute: u32, value: &mut T) -> io::Result<()> {
        unsafe {
            check(UpdateProcThreadAttribute(
                self.ptr,
                0,
                attribute as usize,
                (value as *mut T).cast(),
                size_of::<T>(),
                null_mut(),
                null(),
            ))
        }
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.ptr) };
    }
}

impl Process {
    pub fn spawn(exe: &Path) -> io::Result<(Self, File, File, File)> {
        let mut path: Vec<u16> = exe.as_os_str().encode_wide().collect();
        let mut command_line = Vec::with_capacity(path.len() + 3);
        command_line.push(u16::from(b'"'));
        command_line.extend_from_slice(&path);
        command_line.extend_from_slice(&[u16::from(b'"'), 0]);
        path.push(0);
        unsafe {
            let job = CreateJobObjectW(null(), null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(job);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            limits.BasicLimitInformation.ActiveProcessLimit = 1;
            check(SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast::<c_void>(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ))?;
            let (stdin, input) = pipe(true)?;
            let (output, stdout) = pipe(false)?;
            let (diagnostics, stderr) = pipe(false)?;
            let mut handles = [
                stdin.as_raw_handle(),
                stdout.as_raw_handle(),
                stderr.as_raw_handle(),
            ];
            let mut jobs = [job.as_raw_handle()];
            let mut child_policy = PROCESS_CREATION_CHILD_PROCESS_RESTRICTED;
            let attrs = Attributes::new()?;
            attrs.add(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &mut handles)?;
            attrs.add(PROC_THREAD_ATTRIBUTE_JOB_LIST, &mut jobs)?;
            attrs.add(
                PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY,
                &mut child_policy,
            )?;
            let mut startup = STARTUPINFOEXW::default();
            startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = handles[0];
            startup.StartupInfo.hStdOutput = handles[1];
            startup.StartupInfo.hStdError = handles[2];
            startup.lpAttributeList = attrs.ptr;
            let mut info = PROCESS_INFORMATION::default();
            check(CreateProcessW(
                path.as_ptr(),
                command_line.as_mut_ptr(),
                null(),
                null(),
                1,
                DETACHED_PROCESS | EXTENDED_STARTUPINFO_PRESENT,
                null(),
                null(),
                &startup.StartupInfo,
                &mut info,
            ))?;
            let process = Self {
                process: OwnedHandle::from_raw_handle(info.hProcess),
                job: Some(job),
                pid: info.dwProcessId,
                settled: false,
            };
            drop(OwnedHandle::from_raw_handle(info.hThread));
            Ok((process, input.into(), output.into(), diagnostics.into()))
        }
    }

    pub fn try_exit(&mut self) -> io::Result<Option<u32>> {
        self.wait_for(0)
    }

    // Called after the root process handle has signalled.
    pub fn verify_reaped(&mut self) -> Result<(), CleanupError> {
        let job = self.job.as_ref().ok_or(CleanupError::QueryJob(None))?;
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        unsafe {
            check(QueryInformationJobObject(
                job.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                null_mut(),
            ))
            .map_err(|error| CleanupError::QueryJob(error.raw_os_error()))?;
        }
        if accounting.ActiveProcesses != 0 || accounting.TotalProcesses != 1 {
            return Err(CleanupError::UnexpectedJob {
                active: accounting.ActiveProcesses,
                total: accounting.TotalProcesses,
            });
        }
        self.settled = true;
        Ok(())
    }

    fn wait_for(&mut self, millis: u32) -> io::Result<Option<u32>> {
        unsafe {
            match WaitForSingleObject(self.process.as_raw_handle(), millis) {
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    check(GetExitCodeProcess(self.process.as_raw_handle(), &mut code))?;
                    Ok(Some(code))
                }
                WAIT_TIMEOUT => Ok(None),
                _ => Err(io::Error::last_os_error()),
            }
        }
    }

    pub fn terminate_and_wait(&mut self) -> Result<u32, CleanupError> {
        let terminate = self.job.as_ref().map_or(Ok(()), |job| unsafe {
            check(TerminateJobObject(job.as_raw_handle(), 1))
        });
        if terminate.is_err() {
            // Last-handle close is the fallback; the caller must poison the slot.
            self.job = None;
        }
        let exit = self.wait_for(INFINITE);
        let result = (|| {
            terminate.map_err(|error| CleanupError::TerminateJob(error.raw_os_error()))?;
            let code = exit
                .map_err(|error| CleanupError::WaitRoot(error.raw_os_error()))?
                .ok_or(CleanupError::WaitRoot(None))?;
            self.verify_reaped()?;
            Ok(code)
        })();
        self.job = None;
        result
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if !self.settled && self.job.is_some() {
            let _ = self.terminate_and_wait();
        }
    }
}
