use crate::native_request::{self as wire, Header, Key};
use native_helper_host::{EncodeFormat, ExpectedSource, Operation, Outcome, Request, RequestKey, Supervisor, HostError, Rejection, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::{HashMap, VecDeque}, fs::{File, OpenOptions}, io::Read,
    os::windows::fs::OpenOptionsExt, path::PathBuf,
    sync::{Arc, Condvar, Mutex, OnceLock, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};

const REPLY_CHUNK_BYTES: usize = 4 * 1024 * 1024;
const RENDER_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum NativeCode { Cancelled, Timeout, Decode, Protocol, Spawn, Cleanup, Host, Invalid, Closed }
#[derive(Clone, Debug, Serialize)]
pub struct NativeFailure { pub code: NativeCode, pub message: String, pub fatal: bool }
impl NativeFailure {
    fn new(code: NativeCode, message: impl Into<String>) -> Self { Self { code, message: message.into(), fatal: false } }
    fn fatal(code: NativeCode, message: impl Into<String>) -> Self { Self { code, message: message.into(), fatal: true } }
    fn cancelled() -> Self { Self::new(NativeCode::Cancelled, "native 요청이 취소됐습니다.") }
    fn timeout() -> Self { Self::new(NativeCode::Timeout, "native 처리 시간이 초과됐습니다.") }
}
impl From<String> for NativeFailure { fn from(message: String) -> Self { Self::new(NativeCode::Invalid, message) } }
impl From<&str> for NativeFailure { fn from(message: &str) -> Self { message.to_owned().into() } }
impl std::fmt::Display for NativeFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.message) }
}
impl std::error::Error for NativeFailure {}
fn host_failure(reason: HostError) -> NativeFailure {
    let message = format!("native 실행·회수 실패: {reason:?}");
    match reason {
        HostError::Cleanup(_) => NativeFailure::fatal(NativeCode::Cleanup, message),
        HostError::ThreadPanicked => NativeFailure::fatal(NativeCode::Host, message),
        HostError::Spawn(_) => NativeFailure::new(NativeCode::Spawn, message),
        _ => NativeFailure::new(NativeCode::Host, message),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Artifact { protocol: u32, renderer_fingerprint: String, wasm_sha256: String, exe_sha256: String, exe_bytes: u64, helper_file: String }
struct Loaded { supervisor: Supervisor, artifact: Artifact, _file: File }
#[derive(Clone)]
pub struct NativeState(Arc<Inner>);
struct Inner {
    #[cfg(test)] test_outcome: Mutex<Option<Outcome>>,
    #[cfg(test)] test_gate: Mutex<Option<(Arc<std::sync::Barrier>, Arc<std::sync::Barrier>)>>,
    resource_dir: PathBuf, loaded: OnceLock<Result<Loaded, String>>, registry: Mutex<Registry>, changed: Condvar,
}
#[derive(Default)]
struct Registry {
    failure: Option<NativeFailure>, quiesced: bool, draining: bool, closed: bool, running: bool,
    generation: u64, retired_generation: Option<u64>, jobs: HashMap<Key, Arc<Job>>, cancelled: VecDeque<Key>,
    reply: Option<PendingReply>, reaping_reply: bool,
}
impl Registry {
    fn expire_reply(&mut self) {
        if self.reply.as_ref().is_some_and(|reply| Instant::now() >= reply.deadline) {
            self.reply = None;
        }
    }
}
struct Job { cancelled: AtomicBool, result: Mutex<Option<Result<(), NativeFailure>>>, done: Condvar }

struct PendingReply {
    key: Key,
    deadline: Instant,
    payload: Vec<u8>,
    payload_start: usize,
    sent: usize,
}
enum RenderReply {
    Whole(Vec<u8>),
    Chunked(Vec<u8>, PendingReply),
}
impl RenderReply {
    fn chunked(header: &Value, payload: Vec<u8>, key: Key, deadline: Instant) -> Result<Self, NativeFailure> {
        let (prefix, json) = wire::response_metadata(header, payload.len())?;
        let payload_start = prefix.len() + json.len();
        let sent = payload.len().min(REPLY_CHUNK_BYTES - payload_start);
        let mut first = Vec::with_capacity(payload_start + sent);
        first.extend_from_slice(&prefix);
        first.extend_from_slice(&json);
        first.extend_from_slice(&payload[..sent]);
        if sent == payload.len() {
            return Ok(Self::Whole(first));
        }
        Ok(Self::Chunked(first, PendingReply { key, deadline, payload, payload_start, sent }))
    }
}

impl NativeState {
    pub fn new(resource_dir: PathBuf) -> Self {
        Self(Arc::new(Inner { #[cfg(test)] test_outcome: Mutex::new(None), #[cfg(test)] test_gate: Mutex::new(None), resource_dir, loaded: OnceLock::new(), registry: Mutex::new(Registry::default()), changed: Condvar::new() }))
    }
    fn loaded(&self) -> Result<&Loaded, String> {
        self.0.loaded.get_or_init(|| {
            // The executable identity is compiled into this host, not supplied by JavaScript.
            let artifact: Artifact = serde_json::from_str(include_str!("../resources/native/native-manifest.json"))
                .map_err(|_| "native 처리기 배포 정보를 읽지 못했습니다.")?;
            if artifact.protocol != 1 || artifact.wasm_sha256 != wire::WASM_SHA256 || !wire::hash(&artifact.renderer_fingerprint)
                || !wire::hash(&artifact.exe_sha256) || artifact.helper_file != "native_helper.exe" || artifact.exe_bytes > 64 * 1024 * 1024 {
                return Err("native 처리기 배포 기준이 올바르지 않습니다.".into());
            }
            let path = self.0.resource_dir.join("native/native_helper.exe").canonicalize().map_err(|_| "native 처리기 파일을 찾지 못했습니다.")?;
            // Keep a read-only sharing handle so the checked image cannot be replaced during this session.
            let mut file = OpenOptions::new().read(true).share_mode(1).open(&path).map_err(|_| "native 처리기 파일을 열지 못했습니다.")?;
            if !file.metadata().map_err(|_| "native 처리기 정보를 읽지 못했습니다.")?.is_file()
                || file.metadata().unwrap().len() != artifact.exe_bytes { return Err("native 처리기 파일 크기가 다릅니다.".into()); }
            let mut hasher = Sha256::new(); let mut buffer = [0_u8; 65536];
            loop { let count = file.read(&mut buffer).map_err(|_| "native 처리기를 검증하지 못했습니다.")?; if count == 0 { break; } hasher.update(&buffer[..count]); }
            if format!("{:x}", hasher.finalize()) != artifact.exe_sha256 { return Err("native 처리기 파일 무결성 검증에 실패했습니다.".into()); }
            let supervisor = Supervisor::new(path, artifact.renderer_fingerprint.clone(), 0).map_err(|e| format!("native 준비 실패: {e:?}"))?;
            Ok(Loaded { supervisor, artifact, _file: file })
        }).as_ref().map_err(Clone::clone)
    }
    pub fn info(&self) -> Result<Value, NativeFailure> {
        let loaded = self.loaded()?; let registry = self.0.registry.lock().unwrap();
        if registry.closed { return Err(registry.failure.clone().unwrap_or_else(|| NativeFailure::new(NativeCode::Closed, "native 세션이 종료됐습니다."))); }
        Ok(json!({"protocol":1,"rendererFingerprint":loaded.artifact.renderer_fingerprint,"wasmSha256":wire::WASM_SHA256,
            "sourceGeneration":registry.generation}))
    }
    #[cfg(any(test, feature = "native-harness"))]
    pub fn render(&self, bytes: Vec<u8>, timeout: Duration) -> Result<Vec<u8>, NativeFailure> {
        self.render_with_chunks(bytes, timeout, false)
    }
    fn render_with_chunks(&self, bytes: Vec<u8>, timeout: Duration, allow_chunks: bool) -> Result<Vec<u8>, NativeFailure> {
        let loaded = self.loaded()?;
        let (header, source, options) = wire::parse(bytes, &loaded.artifact.renderer_fingerprint)?;
        // Stream RGB16 and encoded exports through the same bounded replies as RGBA frames.
        let chunked = allow_chunks && !options.measure_brightness;
        let cube_descriptor = options.cube.as_ref().map(|cube| json!(cube.descriptor));
        let key = header.key();
        let job = Arc::new(Job { cancelled: AtomicBool::new(false), result: Mutex::new(None), done: Condvar::new() });
        let deadline = Instant::now() + timeout;
        {
            let mut registry = self.0.registry.lock().unwrap();
            if registry.closed { return Err(registry.failure.clone().unwrap_or_else(|| NativeFailure::new(NativeCode::Closed, "native 세션이 종료됐습니다."))); }
            if registry.quiesced { return Err(NativeFailure::cancelled()); }
            if registry.cancelled.contains(&key) || registry.retired_generation.is_some_and(|generation| key.source_generation <= generation) {
                return Err(NativeFailure::cancelled());
            }
            registry.expire_reply();
            if registry.reply.as_ref().is_some_and(|reply| reply.key == key) {
                return Err("native 분할 응답과 요청 식별자가 중복됐습니다.".into());
            }
            if registry.jobs.len() >= 2 || registry.jobs.contains_key(&key) { return Err("native 처리 대기열이 가득 찼거나 요청이 중복됐습니다.".into()); }
            registry.generation = registry.generation.max(key.source_generation);
            registry.jobs.insert(key.clone(), Arc::clone(&job));
        }
        let mut acquired = false;
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut registry = self.0.registry.lock().unwrap();
            while registry.running && !registry.closed && !job.cancelled.load(Ordering::Acquire) && Instant::now() < deadline {
                registry = self.0.changed.wait_timeout(registry, Duration::from_millis(20)).unwrap().0;
            }
            if registry.closed || job.cancelled.load(Ordering::Acquire) {
                return Err(registry.failure.clone().unwrap_or_else(NativeFailure::cancelled));
            }
            if Instant::now() >= deadline { return Err(NativeFailure::timeout()); }
            registry.expire_reply();
            if chunked && registry.reply.is_some() { return Err("이전 native 분할 응답을 전송 중입니다.".into()); }
            registry.running = true; acquired = true; drop(registry);
            loaded.supervisor.set_generation(key.source_generation).map_err(|e| format!("native 세대 변경 실패: {e:?}"))?;
            if job.cancelled.load(Ordering::Acquire) { return Err(NativeFailure::cancelled()); }
            let request = request(&header, source)?;
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() { return Err(NativeFailure::timeout()); }
            let running = loaded.supervisor.start_with_options(request, options, remaining)
                .map_err(|e| format!("native 요청 거부: {e:?}"))?;
            // Cancellation can arrive between the pre-start check and slot reservation.
            if job.cancelled.load(Ordering::Acquire) { loaded.supervisor.cancel(&request_key(&key)); }
            let report = running.wait();
            #[cfg(test)]
            if let Some((entered, release)) = self.0.test_gate.lock().unwrap().take() { entered.wait(); release.wait(); }
            #[cfg(test)]
            let outcome = self.0.test_outcome.lock().unwrap().take().unwrap_or(report.outcome);
            #[cfg(not(test))]
            let outcome = report.outcome;
            match outcome {
                Outcome::Completed(image) => {
                    let format = match image.output.format { native_helper_host::OutputFormat::None => "none", native_helper_host::OutputFormat::Rgba8 => "rgba8",
                        native_helper_host::OutputFormat::Rgb16 => "rgb16",
                        native_helper_host::OutputFormat::Png16 => "png16", native_helper_host::OutputFormat::Tiff16 => "tiff16", native_helper_host::OutputFormat::Jpeg => "jpeg" };
                    let mut response = json!({"protocol":1,"event":"ok","requestId":header.request_id,"sourceGeneration":header.source_generation,
                        "sourceSha256":header.source.sha256,"recipeSha256":header.recipe_sha256,"rendererFingerprint":header.renderer_fingerprint,
                        "source":{"width":image.source.width,"height":image.source.height,"orientedWidth":image.source.oriented_width,"orientedHeight":image.source.oriented_height,
                            "orientation":image.source.orientation,"bitDepth":image.source.bit_depth,"colorOrigin":image.source.color_origin,"colorSpace":image.source.color_space},
                        "output":{"format":format,"width":image.output.width,"height":image.output.height,"channels":image.output.channels,"bitDepth":image.output.bit_depth,
                            "orientation":image.output.orientation,"byteLength":image.output.byte_length,"sha256":image.output.sha256,"stride":image.output.stride,"mime":image.output.mime},
                        "metrics":{"decodeMs":image.metrics.decode_ms,"renderMs":image.metrics.render_ms,"inputBytes":image.metrics.input_bytes,
                            "retainedInputBytes":image.metrics.retained_input_bytes,"cacheBytes":image.metrics.cache_bytes}});
                    if let Some(descriptor) = cube_descriptor { response["cube"] = descriptor; }
                    let pre_look_rgba = image.pre_look_rgba.as_ref().map_or(&[][..], |sample| {
                        response["preLookRgba"] = json!(sample.descriptor);
                        sample.bytes.as_slice()
                    });
                    if chunked && image.pre_look_rgba.is_none() {
                        RenderReply::chunked(&response, image.payload, key.clone(), deadline)
                    } else {
                        Ok(RenderReply::Whole(wire::response_frame(&response, &image.payload, pre_look_rgba)?))
                    }
                }
                Outcome::Cancelled => Err(NativeFailure::cancelled()),
                Outcome::TimedOut => Err(NativeFailure::timeout()),
                Outcome::Crashed { exit_code } => Err(NativeFailure::new(NativeCode::Host, format!("native 처리기가 중단됐습니다: {exit_code:?}"))),
                Outcome::ProtocolError(reason) => Err(NativeFailure::new(NativeCode::Protocol, format!("native 응답 검증 실패: {reason}"))),
                Outcome::Rejected(reason) => Err(NativeFailure::new(if matches!(reason, Rejection::Helper(ErrorCode::Decode)) { NativeCode::Decode } else { NativeCode::Invalid }, format!("native 요청 거부: {reason:?}"))),
                Outcome::HostError(reason) => Err(host_failure(reason)),
            }
        })).unwrap_or_else(|_| { loaded.supervisor.close(); Err(NativeFailure::fatal(NativeCode::Host, "native 호스트 처리에 실패했습니다. 세션을 종료했습니다.")) });
        // Publish or discard the reply under the same lock as cancel and drain.
        let mut registry = self.0.registry.lock().unwrap();
        let result = result.and_then(|reply| {
            if registry.quiesced || job.cancelled.load(Ordering::Acquire) {
                return Err(NativeFailure::cancelled());
            }
            match reply {
                RenderReply::Whole(bytes) => Ok(bytes),
                RenderReply::Chunked(first, reply) => {
                    self.publish_reply(&mut registry, reply)?;
                    Ok(first)
                }
            }
        });
        if let Err(error) = &result {
            if error.fatal {
                registry.closed = true;
                registry.failure = Some(error.clone());
                registry.reply = None;
            }
        }
        registry.jobs.remove(&key);
        if acquired { registry.running = false; }
        let mut done = job.result.lock().unwrap();
        *done = Some(result.as_ref().map(|_| ()).map_err(Clone::clone));
        job.done.notify_all();
        self.0.changed.notify_all();
        result
    }
    fn publish_reply(&self, registry: &mut Registry, reply: PendingReply) -> Result<(), NativeFailure> {
        if Instant::now() >= reply.deadline { return Err(NativeFailure::timeout()); }
        debug_assert!(registry.reply.is_none());
        if !registry.reaping_reply {
            let state = self.clone();
            std::thread::Builder::new().spawn(move || state.reap_reply())
                .map_err(|_| NativeFailure::new(NativeCode::Host, "native 분할 응답의 회수를 준비하지 못했습니다."))?;
            registry.reaping_reply = true;
        }
        registry.reply = Some(reply);
        Ok(())
    }
    fn reap_reply(&self) {
        let mut registry = self.0.registry.lock().unwrap();
        loop {
            registry.expire_reply();
            let Some(reply) = &registry.reply else { break; };
            let remaining = reply.deadline.saturating_duration_since(Instant::now());
            registry = self.0.changed.wait_timeout(registry, remaining).unwrap().0;
        }
        registry.reaping_reply = false;
    }
    fn read_reply(&self, key: Key, offset: usize) -> Result<Vec<u8>, NativeFailure> {
        if !key.valid() { return Err("native 응답 식별자가 올바르지 않습니다.".into()); }
        let mut registry = self.0.registry.lock().unwrap();
        if registry.closed {
            return Err(registry.failure.clone().unwrap_or_else(|| NativeFailure::new(NativeCode::Closed, "native 세션이 종료됐습니다.")));
        }
        if registry.quiesced || registry.cancelled.contains(&key) { return Err(NativeFailure::cancelled()); }
        registry.expire_reply();
        let reply = registry.reply.as_mut().filter(|reply| reply.key == key && reply.payload_start + reply.sent == offset)
            .ok_or("native 분할 응답의 식별자 또는 위치가 올바르지 않습니다.")?;
        let end = (reply.sent + REPLY_CHUNK_BYTES).min(reply.payload.len());
        let bytes = reply.payload[reply.sent..end].to_vec();
        reply.sent = end;
        if end == reply.payload.len() {
            registry.reply = None;
            self.0.changed.notify_all();
        }
        Ok(bytes)
    }
    pub fn cancel(&self, key: Key) -> Result<Value, NativeFailure> {
        if !key.valid() { return Err("native 취소 식별자가 올바르지 않습니다.".into()); }
        let (job, released_reply) = {
            let mut registry = self.0.registry.lock().unwrap();
            registry.generation = registry.generation.max(key.source_generation);
            if !registry.cancelled.contains(&key) {
                registry.cancelled.push_back(key.clone());
                if registry.cancelled.len() > 64 {
                    let retired = registry.cancelled.pop_front().unwrap().source_generation;
                    registry.retired_generation = Some(registry.retired_generation.map_or(retired, |value| value.max(retired)));
                }
            }
            let released_reply = registry.reply.as_ref().is_some_and(|reply| reply.key == key);
            if released_reply {
                registry.reply = None;
                self.0.changed.notify_all();
            }
            let job = registry.jobs.get(&key).cloned();
            if let Some(job) = &job { job.cancelled.store(true, Ordering::Release); }
            (job, released_reply)
        };
        let Some(job) = job else { return Ok(json!({"status":if released_reply { "settled" } else { "notRunning" }})); };
        let mut done = job.result.lock().unwrap();
        if done.is_none() {
            if let Some(Ok(loaded)) = self.0.loaded.get() { loaded.supervisor.cancel(&request_key(&key)); }
            self.0.changed.notify_all();
            done = job.done.wait_while(done, |done| done.is_none()).unwrap();
        }
        if let Some(Err(error)) = done.as_ref() { if error.fatal { return Err(error.clone()); } }
        Ok(json!({"status":"settled"}))
    }
    // Normal close calls drain before destroying the window. A failed destroy can resume editing.
    pub fn drain(&self) -> Result<(), NativeFailure> {
        self.settle(false)
    }
    pub fn resume(&self) -> Result<(), NativeFailure> {
        let mut registry = self.0.registry.lock().unwrap();
        if let Some(error) = &registry.failure { return Err(error.clone()); }
        if registry.closed || registry.draining { return Err(NativeFailure::new(NativeCode::Closed, "native 종료 처리가 진행 중입니다.")); }
        registry.quiesced = false; Ok(())
    }
    pub fn close(&self) -> Result<(), NativeFailure> {
        self.settle(true)
    }
    fn settle(&self, close: bool) -> Result<(), NativeFailure> {
        let jobs = {
            let mut registry = self.0.registry.lock().unwrap();
            registry = self.0.changed.wait_while(registry, |registry| registry.draining).unwrap();
            registry.draining = true; registry.quiesced = true;
            if close { registry.closed = true; }
            registry.reply = None;
            self.0.changed.notify_all();
            registry.jobs.iter().map(|(key, job)| (key.clone(), Arc::clone(job))).collect::<Vec<_>>()
        };
        for (key, job) in &jobs {
            let done = job.result.lock().unwrap();
            if done.is_none() {
                job.cancelled.store(true, Ordering::Release);
                if let Some(Ok(loaded)) = self.0.loaded.get() { loaded.supervisor.cancel(&request_key(key)); }
            }
        }
        self.0.changed.notify_all();
        if close { if let Some(Ok(loaded)) = self.0.loaded.get() { loaded.supervisor.close(); } }
        let mut registry = self.0.changed.wait_while(self.0.registry.lock().unwrap(), |registry| !registry.jobs.is_empty()).unwrap();
        registry.draining = false;
        self.0.changed.notify_all();
        match &registry.failure { Some(error) => Err(error.clone()), None => Ok(()) }
    }
    #[cfg(any(test, feature = "native-harness"))]
    pub fn counters(&self) -> Value {
        let registry = self.0.registry.lock().unwrap();
        json!({"jobs":registry.jobs.len(),"running":registry.running,"cancelledKeys":registry.cancelled.len(),"sourceGeneration":registry.generation,"closed":registry.closed})
    }
}
fn request_key(key: &Key) -> RequestKey { RequestKey { request_id: key.request_id.clone(), source_generation: key.source_generation } }
fn request(header: &Header, source: Vec<u8>) -> Result<Request, String> {
    let operation = match &header.operation {
        wire::Operation::Inspect {} => Operation::Inspect,
        wire::Operation::Preview { max_width, max_height } => Operation::Preview { max_width: *max_width, max_height: *max_height },
        wire::Operation::Detail { max_width, max_height } => Operation::Detail { max_width: *max_width, max_height: *max_height },
        wire::Operation::Encode { format, max_edge, quality } => Operation::Encode { max_edge: *max_edge, quality: *quality,
            format: match format.as_str() { "rgb16" => EncodeFormat::Rgb16, "png16" => EncodeFormat::Png16, "tiff16" => EncodeFormat::Tiff16, "jpeg" => EncodeFormat::Jpeg, _ => return Err("지원하지 않는 native 출력 형식입니다.".into()) } },
    };
    Ok(Request { key: request_key(&header.key()), source: source.into(), recipe: header.recipe.clone(), operation,
        expected: header.source.expected.as_ref().map(|e| ExpectedSource { width: e.width, height: e.height, oriented_width: e.oriented_width, oriented_height: e.oriented_height, orientation: e.orientation }) })
}

#[tauri::command]
pub async fn desktop_native_info(state: tauri::State<'_, NativeState>) -> Result<Value, NativeFailure> {
    let state = state.inner().clone(); tauri::async_runtime::spawn_blocking(move || state.info()).await.map_err(|_| "native 상태 조회가 중단됐습니다.")?
}
#[tauri::command]
pub async fn desktop_native_render(request: tauri::ipc::Request<'_>, state: tauri::State<'_, NativeState>) -> Result<tauri::ipc::Response, NativeFailure> {
    let bytes = match request.body() { tauri::ipc::InvokeBody::Raw(bytes) if bytes.len() <= wire::MAX_FRAME => bytes.clone(), _ => return Err("허용된 native 바이너리 요청이 필요합니다.".into()) };
    let allow_chunks = request.headers().get("x-photoframe-render-chunks").is_some_and(|value| value.as_bytes() == b"1");
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.render_with_chunks(bytes, RENDER_TIMEOUT, allow_chunks).map(tauri::ipc::Response::new))
        .await.map_err(|_| "native 요청 처리에 실패했습니다.")?
}
#[tauri::command]
pub async fn desktop_native_read_reply(state: tauri::State<'_, NativeState>, request_id: String, source_generation: u64, offset: usize) -> Result<tauri::ipc::Response, NativeFailure> {
    state.read_reply(Key { request_id, source_generation }, offset).map(tauri::ipc::Response::new)
}
#[tauri::command]
pub async fn desktop_native_cancel(state: tauri::State<'_, NativeState>, request_id: String, source_generation: u64) -> Result<Value, NativeFailure> {
    let state = state.inner().clone(); tauri::async_runtime::spawn_blocking(move || state.cancel(Key { request_id, source_generation }))
        .await.map_err(|_| "native 취소·회수 확인에 실패했습니다.")?
}

#[cfg(test)]
#[path = "runtime_regression.rs"]
mod runtime_regression;

#[cfg(test)]
#[test]
fn native_cube_and_brightness_cross_the_embedded_helper() {
    let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let state = NativeState::new(resources);
    let source = include_bytes!("../tests/fixtures/runtime-small.png");
    let cube = b"LUT_3D_SIZE 2\n1 0 0\n1 0 0\n1 0 0\n1 0 0\n1 0 0\n1 0 0\n1 0 0\n1 0 0\n";
    let recipe = include_str!("../../../../tools/native-runtime/settings.json");
    let descriptor = json!({"byteLength":cube.len(),"sha256":wire::sha(cube),"strength":100});
    let request = json!({"protocol":1,"requestId":"native-cube","sourceGeneration":1,
        "rendererFingerprint":state.loaded().unwrap().artifact.renderer_fingerprint,
        "source":{"byteLength":source.len(),"sha256":wire::sha(source)},
        "recipe":recipe,"recipeSha256":wire::sha(recipe.as_bytes()),
        "operation":{"kind":"preview","maxWidth":128,"maxHeight":128},
        "cube":descriptor,"measureBrightness":true});
    let frame = wire::frame(&request, &[source.as_slice(), cube.as_slice()].concat()).unwrap();
    let result = state.render(frame, Duration::from_secs(10)).unwrap();
    let json_len = u32::from_le_bytes(result[..4].try_into().unwrap()) as usize;
    let header: Value = serde_json::from_slice(&result[8..8 + json_len]).unwrap();
    let (output, sample) = result[8 + json_len..].split_at(header["output"]["byteLength"].as_u64().unwrap() as usize);
    assert_eq!(header["cube"], descriptor);
    assert_eq!(header["output"]["sha256"], wire::sha(output));
    assert_eq!(header["preLookRgba"]["sha256"], wire::sha(sample));
    assert_eq!(sample.len(), output.len());
    assert_ne!(sample, output);
    assert!(output.chunks_exact(4).all(|pixel| pixel == [255, 0, 0, 255]));
}

#[tauri::command]
pub async fn desktop_native_drain(state: tauri::State<'_, NativeState>) -> Result<(), NativeFailure> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.drain()).await
        .map_err(|_| NativeFailure::fatal(NativeCode::Cleanup, "native 종료·회수 확인에 실패했습니다."))?
}

#[tauri::command]
pub async fn desktop_native_resume(state: tauri::State<'_, NativeState>) -> Result<(), NativeFailure> {
    state.resume()
}
