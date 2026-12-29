//! Single-slot Windows supervisor for protocol v1.
mod process;
mod wire;

use process::Process;
use serde::Serialize;
use std::{
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use wire::{Header, ReadError, Terminal};

pub use wire::{
    BrightnessSample, CubeDescriptor, EncodeFormat, ErrorCode, MAX_CUBE_BYTES, Metrics, OutputFormat,
    OutputMetadata, ResultImage, SourceMetadata,
};

const MAX_TIMEOUT: Duration = Duration::from_secs(120);
const POLL: Duration = Duration::from_millis(4);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RequestKey {
    pub request_id: String,
    pub source_generation: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpectedSource {
    pub width: u32,
    pub height: u32,
    pub oriented_width: u32,
    pub oriented_height: u32,
    pub orientation: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Operation {
    Inspect,
    Preview {
        max_width: u32,
        max_height: u32,
    },
    Detail {
        max_width: u32,
        max_height: u32,
    },
    Encode {
        format: EncodeFormat,
        max_edge: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        quality: Option<u8>,
    },
}

pub struct Request {
    pub key: RequestKey,
    pub source: Arc<[u8]>,
    pub recipe: String,
    pub expected: Option<ExpectedSource>,
    pub operation: Operation,
}

pub struct Cube {
    pub descriptor: CubeDescriptor,
    pub bytes: Vec<u8>,
}

#[derive(Default)]
pub struct RenderOptions {
    pub cube: Option<Cube>,
    pub measure_brightness: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rejection {
    Invalid(&'static str),
    StaleGeneration,
    Busy,
    Closed,
    ThreadStart,
    Helper(ErrorCode),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CancelResult {
    Accepted,
    AlreadyFinished,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostError {
    Spawn(Option<i32>),
    ThreadStart,
    ThreadPanicked,
    Pipe,
    Process(Option<i32>),
    Cleanup(CleanupError),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CleanupError {
    TerminateJob(Option<i32>),
    WaitRoot(Option<i32>),
    QueryJob(Option<i32>),
    UnexpectedJob { active: u32, total: u32 },
}

pub enum Outcome {
    Completed(ResultImage),
    Cancelled,
    TimedOut,
    Crashed { exit_code: Option<u32> },
    ProtocolError(&'static str),
    Rejected(Rejection),
    HostError(HostError),
}

pub struct Report {
    pub key: RequestKey,
    pub outcome: Outcome,
    pub pid: Option<u32>,
    pub exit_code: Option<u32>,
    stderr: Vec<u8>,
}

impl Report {
    /// Diagnostic bytes from the trusted helper. Do not write these to logs automatically.
    pub fn stderr(&self) -> &[u8] {
        &self.stderr
    }
}

pub struct Running {
    key: RequestKey,
    worker: JoinHandle<Report>,
}

impl Running {
    pub fn wait(self) -> Report {
        self.worker.join().unwrap_or_else(|_| Report {
            key: self.key,
            outcome: Outcome::HostError(HostError::ThreadPanicked),
            pid: None,
            exit_code: None,
            stderr: Vec::new(),
        })
    }
}

struct Active {
    key: RequestKey,
    cancelled: bool,
}

struct State {
    generation: u64,
    closed: bool,
    active: Option<Active>,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
    exe: PathBuf,
    fingerprint: String,
    #[cfg(test)]
    observed_pid: std::sync::atomic::AtomicU32,
    #[cfg(test)]
    observed_stage: std::sync::atomic::AtomicU8,
}

pub struct Supervisor {
    shared: Arc<Shared>,
}

impl Supervisor {
    pub fn new(
        helper_exe: PathBuf,
        renderer_fingerprint: String,
        initial_generation: u64,
    ) -> Result<Self, Rejection> {
        if !helper_exe.is_absolute()
            || helper_exe
                .as_os_str()
                .encode_wide()
                .any(|ch| ch == 0 || ch == u16::from(b'"'))
            || !wire::valid_hash(&renderer_fingerprint)
            || initial_generation > wire::MAX_GENERATION
        {
            return Err(Rejection::Invalid("trusted helper configuration"));
        }
        Ok(Self {
            shared: Arc::new(Shared {
                state: Mutex::new(State {
                    generation: initial_generation,
                    closed: false,
                    active: None,
                }),
                changed: Condvar::new(),
                exe: helper_exe,
                fingerprint: renderer_fingerprint,
                #[cfg(test)]
                observed_pid: Default::default(),
                #[cfg(test)]
                observed_stage: Default::default(),
            }),
        })
    }

    pub fn start(&self, request: Request, timeout: Duration) -> Result<Running, Rejection> {
        self.start_with_options(request, RenderOptions::default(), timeout)
    }

    pub fn start_with_options(&self, request: Request, options: RenderOptions, timeout: Duration) -> Result<Running, Rejection> {
        if timeout.is_zero() || timeout > MAX_TIMEOUT {
            return Err(Rejection::Invalid("timeout"));
        }
        wire::validate(&request, &options)?;
        let mut state = self.shared.state.lock().unwrap();
        if state.closed {
            return Err(Rejection::Closed);
        }
        if request.key.source_generation != state.generation {
            return Err(Rejection::StaleGeneration);
        }
        if state.active.is_some() {
            return Err(Rejection::Busy);
        }
        let key = request.key.clone();
        #[cfg(test)]
        {
            use std::sync::atomic::Ordering::Relaxed;
            self.shared.observed_pid.store(0, Relaxed);
            self.shared.observed_stage.store(0, Relaxed);
        }
        state.active = Some(Active {
            key: key.clone(),
            cancelled: false,
        });
        let shared = Arc::clone(&self.shared);
        let deadline = Instant::now() + timeout;
        let worker = thread::Builder::new()
            .name("native-helper-supervisor".into())
            .spawn(move || run(&shared, request, options, deadline));
        match worker {
            Ok(worker) => Ok(Running { key, worker }),
            Err(_) => {
                state.active = None;
                self.shared.changed.notify_all();
                Err(Rejection::ThreadStart)
            }
        }
    }

    pub fn cancel(&self, key: &RequestKey) -> CancelResult {
        let mut state = self.shared.state.lock().unwrap();
        let Some(active) = state.active.as_mut().filter(|active| &active.key == key) else {
            return CancelResult::AlreadyFinished;
        };
        active.cancelled = true;
        self.shared.changed.notify_all();
        CancelResult::Accepted
    }

    pub fn set_generation(&self, generation: u64) -> Result<(), Rejection> {
        let mut state = self.shared.state.lock().unwrap();
        if state.closed {
            return Err(Rejection::Closed);
        }
        if generation < state.generation || generation > wire::MAX_GENERATION {
            return Err(Rejection::Invalid("generation"));
        }
        state.generation = generation;
        if let Some(active) = state
            .active
            .as_mut()
            .filter(|active| active.key.source_generation < generation)
        {
            active.cancelled = true;
            self.shared.changed.notify_all();
        }
        let state = self
            .shared
            .changed
            .wait_while(state, |state| {
                state
                    .active
                    .as_ref()
                    .is_some_and(|active| active.key.source_generation < generation)
            })
            .unwrap();
        if state.closed {
            Err(Rejection::Closed)
        } else {
            Ok(())
        }
    }

    pub fn close(&self) {
        let mut state = self.shared.state.lock().unwrap();
        state.closed = true;
        if let Some(active) = &mut state.active {
            active.cancelled = true;
            self.shared.changed.notify_all();
        }
        drop(
            self.shared
                .changed
                .wait_while(state, |state| state.active.is_some())
                .unwrap(),
        );
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.close();
    }
}

fn stop(state: &State, deadline: Instant) -> Option<Outcome> {
    if state
        .active
        .as_ref()
        .is_some_and(|active| active.cancelled || active.key.source_generation != state.generation)
    {
        Some(Outcome::Cancelled)
    } else if Instant::now() >= deadline {
        Some(Outcome::TimedOut)
    } else {
        None
    }
}

fn run(shared: &Shared, request: Request, options: RenderOptions, deadline: Instant) -> Report {
    let mut pid = None;
    let mut exit_code = None;
    let mut stderr = Vec::new();
    let mut outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let header = Header::new(&request, &options, &shared.fingerprint);
        let json = match header.json() {
            Ok(json) => json,
            Err(rejection) => return Outcome::Rejected(rejection),
        };
        if let Some(outcome) = stop(&shared.state.lock().unwrap(), deadline) {
            return outcome;
        }
        thread::scope(|scope| {
            let (mut process, stdin, stdout, diagnostics) =
                match Process::spawn(Path::new(&shared.exe)) {
                    Ok(process) => process,
                    Err(error) => {
                        return Outcome::HostError(HostError::Spawn(error.raw_os_error()));
                    }
                };
            pid = Some(process.pid);
            #[cfg(test)]
            shared
                .observed_pid
                .store(process.pid, std::sync::atomic::Ordering::Release);
            let source = request.source.as_ref();
            let cube = options.cube.as_ref().map_or(&[][..], |cube| cube.bytes.as_slice());
            let reader_header = &header;
            let child_pid = process.pid;
            let tasks = (|| {
                let reader = thread::Builder::new().spawn_scoped(scope, move || {
                    wire::read(stdout, reader_header, child_pid, |_stage| {
                        #[cfg(test)]
                        shared
                            .observed_stage
                            .store(_stage as u8, std::sync::atomic::Ordering::Release);
                    })
                })?;
                let writer = thread::Builder::new()
                    .spawn_scoped(scope, move || wire::write(stdin, &json, source, cube))?;
                let diagnostics = thread::Builder::new()
                    .spawn_scoped(scope, || wire::drain(diagnostics, &mut stderr))?;
                std::io::Result::Ok((reader, writer, diagnostics))
            })();
            let (mut reader, mut writer, mut diagnostics) = match tasks {
                Ok((reader, writer, diagnostics)) => {
                    (Some(reader), Some(writer), Some(diagnostics))
                }
                Err(_) => {
                    return match process.terminate_and_wait() {
                        Ok(code) => {
                            exit_code = Some(code);
                            Outcome::HostError(HostError::ThreadStart)
                        }
                        Err(error) => Outcome::HostError(HostError::Cleanup(error)),
                    };
                }
            };

            let mut terminal = None;
            let mut writer_ok = false;
            let mut job_verified = false;
            let outcome = loop {
                if let Some(outcome) = stop(&shared.state.lock().unwrap(), deadline) {
                    break outcome;
                }
                if exit_code.is_none() {
                    match process.try_exit() {
                        Ok(None) => {}
                        Ok(Some(code)) => {
                            exit_code = Some(code);
                            if let Err(error) = process.verify_reaped() {
                                break Outcome::HostError(HostError::Cleanup(error));
                            }
                            job_verified = true;
                        }
                        Err(error) => {
                            break Outcome::HostError(HostError::Process(error.raw_os_error()));
                        }
                    }
                }
                if reader.as_ref().is_some_and(|thread| thread.is_finished()) {
                    match reader.take().unwrap().join() {
                        Ok(Ok(frame)) => terminal = Some(frame),
                        Ok(Err(ReadError::Invalid(error))) => break Outcome::ProtocolError(error),
                        Ok(Err(ReadError::Io)) => break Outcome::HostError(HostError::Pipe),
                        Ok(Err(ReadError::MissingTerminal)) => {
                            // EOF can precede signalling the process by a few scheduler ticks.
                        }
                        Err(_) => break Outcome::HostError(HostError::ThreadPanicked),
                    }
                }
                if writer.as_ref().is_some_and(|thread| thread.is_finished()) {
                    match writer.take().unwrap().join() {
                        Ok(result) => writer_ok = result.is_ok(),
                        Err(_) => break Outcome::HostError(HostError::ThreadPanicked),
                    }
                }
                if diagnostics
                    .as_ref()
                    .is_some_and(|thread| thread.is_finished())
                {
                    match diagnostics.take().unwrap().join() {
                        Ok(Ok(())) => {}
                        Ok(Err(_)) => break Outcome::HostError(HostError::Pipe),
                        Err(_) => break Outcome::HostError(HostError::ThreadPanicked),
                    }
                }
                if let Some(code) = exit_code
                    .filter(|_| reader.is_none() && writer.is_none() && diagnostics.is_none())
                {
                    break match (terminal.take(), code) {
                        (Some(Terminal::Ok(image)), 0) if writer_ok => Outcome::Completed(image),
                        (Some(Terminal::Ok(_)), 0) => Outcome::HostError(HostError::Pipe),
                        (Some(Terminal::Error(code)), 2) => {
                            Outcome::Rejected(Rejection::Helper(code))
                        }
                        _ => Outcome::Crashed {
                            exit_code: Some(code),
                        },
                    };
                }
                let state = shared.state.lock().unwrap();
                if stop(&state, deadline).is_none() {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    drop(
                        shared
                            .changed
                            .wait_timeout(state, POLL.min(remaining))
                            .unwrap(),
                    );
                }
            };
            if !job_verified {
                match process.terminate_and_wait() {
                    Ok(code) => exit_code = Some(code),
                    Err(error) if !matches!(outcome, Outcome::HostError(HostError::Cleanup(_))) => {
                        return Outcome::HostError(HostError::Cleanup(error));
                    }
                    Err(_) => {}
                }
            }
            // Scoped threads that were blocked at termination are joined before returning.
            outcome
        })
    }))
    .unwrap_or(Outcome::HostError(HostError::ThreadPanicked));
    let key = request.key.clone();
    drop(request);
    drop(options);
    let mut state = shared.state.lock().unwrap();
    outcome = settled_outcome(&mut state, outcome, deadline);
    state.active = None;
    shared.changed.notify_all();
    Report {
        key,
        outcome,
        pid,
        exit_code,
        stderr,
    }
}

fn settled_outcome(state: &mut State, mut outcome: Outcome, deadline: Instant) -> Outcome {
    if matches!(
        outcome,
        Outcome::HostError(HostError::Cleanup(_) | HostError::ThreadPanicked)
    ) {
        state.closed = true;
    } else if matches!(outcome, Outcome::Completed(_)) {
        if let Some(stopped) = stop(state, deadline) { outcome = stopped; }
    }
    outcome
}

#[cfg(test)]
mod runtime_settlement_tests {
    use super::*;
    #[test]
    fn late_cancel_does_not_replace_observed_timeout_decode_protocol_or_spawn_failure() {
        let deadline = Instant::now() + Duration::from_secs(10);
        for outcome in [Outcome::TimedOut, Outcome::ProtocolError("bad frame"),
            Outcome::Rejected(Rejection::Helper(ErrorCode::Decode)), Outcome::HostError(HostError::Spawn(Some(5)))] {
            let mut state = State { generation: 1, closed: false,
                active: Some(Active { key: RequestKey { request_id: "test".into(), source_generation: 1 }, cancelled: true }) };
            let expected = std::mem::discriminant(&outcome);
            let actual = settled_outcome(&mut state, outcome, deadline);
            assert_eq!(std::mem::discriminant(&actual), expected, "late cancel overwrote an observed failure");
        }
    }
}
