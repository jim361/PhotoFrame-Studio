//! Headless integration transport. Uses Tauri's MockRuntime (no OS window), real
//! command dispatch/state, and the same native supervisor and file commands.
#[path = "../src/native_request.rs"] mod native_request;
#[path = "../src/native_runtime.rs"] mod native_runtime;
#[path = "../src/save.rs"] mod save;
#[path = "../src/batch.rs"] mod batch;
#[path = "../src/file_commands.rs"] mod file_commands;
mod native_metrics;
use native_runtime::{NativeState, desktop_native_info, desktop_native_render, desktop_native_read_reply, desktop_native_cancel, desktop_native_drain, desktop_native_resume};
use file_commands::*;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{io::{Read, Write}, path::PathBuf, sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering}}, time::Duration};
use tauri::{Manager, ipc::{InvokeBody, InvokeResponseBody}};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Call { seq: u64, cmd: String, #[serde(default)] args: Value, #[serde(default)] raw: bool,
    #[serde(default)] headers: std::collections::HashMap<String, String> }
fn reply(out: &Mutex<std::io::Stdout>, header: Value, payload: &[u8]) {
    let json = serde_json::to_vec(&header).unwrap(); let mut out = out.lock().unwrap();
    out.write_all(&(json.len() as u32).to_le_bytes()).unwrap(); out.write_all(&(payload.len() as u32).to_le_bytes()).unwrap();
    out.write_all(&json).unwrap(); out.write_all(payload).unwrap(); out.flush().unwrap();
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let resources = PathBuf::from(args.next().ok_or("resource directory required")?).canonicalize()?;
    let output = PathBuf::from(args.next().ok_or("fresh output directory required")?);
    if args.next().is_some() || !output.is_absolute() { return Err("invalid harness arguments".into()); }
    std::fs::create_dir(&output)?; // Never reuse an earlier run or a real user's destination.
    let app = tauri::test::mock_builder().manage(NativeState::new(resources)).manage(save::SaveState::default())
        .invoke_handler(tauri::generate_handler![desktop_native_info, desktop_native_render, desktop_native_read_reply, desktop_native_cancel, desktop_native_drain, desktop_native_resume,
            desktop_write_chunk, desktop_commit_save, desktop_abort_save, desktop_begin_batch_item,
            desktop_batch_commit_save, desktop_end_batch])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))?;
    // MockRuntime does not create a WebView2 process or a visible/hidden OS window.
    let view = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build()?;
    let out = Arc::new(Mutex::new(std::io::stdout())); let active = Arc::new(AtomicUsize::new(0));
    reply(&out, json!({"event":"ready","pid":std::process::id(),"transport":"tauri-mock-ipc","windowCreated":false}), &[]);
    let mut input = std::io::stdin().lock();
    loop {
        let mut prefix = [0_u8; 8];
        match input.read_exact(&mut prefix) { Ok(()) => {}, Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break, Err(e) => return Err(e.into()) }
        let json_size = u32::from_le_bytes(prefix[..4].try_into().unwrap()) as usize;
        let bytes_size = u32::from_le_bytes(prefix[4..].try_into().unwrap()) as usize;
        if !(1..=262_144).contains(&json_size) || bytes_size > native_request::MAX_FRAME { return Err("invalid control frame".into()); }
        let mut json_bytes = vec![0; json_size]; input.read_exact(&mut json_bytes)?;
        let call: Call = serde_json::from_slice(&json_bytes)?;
        let mut payload = vec![0; bytes_size]; input.read_exact(&mut payload)?;
        if active.fetch_add(1, Ordering::AcqRel) >= 8 {
            active.fetch_sub(1, Ordering::AcqRel); reply(&out, json!({"seq":call.seq,"ok":false,"error":"control concurrency limit"}), &[]); continue;
        }
        let view = view.clone(); let out = Arc::clone(&out); let output = output.clone(); let active = Arc::clone(&active);
        std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<InvokeResponseBody, Value> {
                let state = view.state::<NativeState>();
                let value = match call.cmd.as_str() {
                    "harness_stats" => {
                        let files: Vec<_> = std::fs::read_dir(&output).unwrap().filter_map(Result::ok).map(|entry| json!({"name":entry.file_name().to_string_lossy(),"bytes":entry.metadata().map(|m| m.len()).ok()})).collect();
                        json!({"processes":native_metrics::tree(std::process::id()),"native":state.counters(),"files":files})
                    }
                    "harness_prepare_batch" => {
                        let count = call.args["count"].as_u64().unwrap_or(0).try_into().map_err(|_| json!("invalid count"))?;
                        let save = view.state::<save::SaveState>(); let mut session = save.0.lock().unwrap();
                        let id = session.choose_batch(count).map_err(|e| json!(e))?;
                        serde_json::to_value(session.finish_batch(&id, Some(&output), count).map_err(|e| json!(e))?).unwrap()
                    }
                    "harness_prepare_workspace" => {
                        let name = call.args["name"].as_str().ok_or(json!("name required"))?;
                        let size = call.args["size"].as_u64().ok_or(json!("size required"))?;
                        save::Kind::Workspace.validate(name, size).map_err(|e| json!(e))?;
                        let path = output.join(name); if path.exists() { return Err(json!("existing file protected")); }
                        let save = view.state::<save::SaveState>(); let mut session = save.0.lock().unwrap();
                        let choice = session.choose().map_err(|e| json!(e))?; session.finish_choice(&choice).map_err(|e| json!(e))?;
                        let transfer = save::Transfer::new(&path, save::Kind::Workspace, size).map_err(|e| json!(e))?;
                        let ticket = serde_json::to_value(transfer.ticket()).unwrap(); session.slot = save::Slot::Writing(transfer); ticket
                    }
                    "harness_timeout" => {
                        let millis = call.args["milliseconds"].as_u64().filter(|v| (1..=120_000).contains(v)).ok_or(json!("invalid timeout"))?;
                        return state.render(payload, Duration::from_millis(millis)).map(InvokeResponseBody::Raw).map_err(|e| json!(e));
                    }
                    "harness_crash_child" => {
                        // Only this harness's actual child can be terminated, never an arbitrary PID.
                        let tree = native_metrics::tree(std::process::id());
                        let pid = tree["children"].as_array().and_then(|v| v.first()).and_then(|v| v["pid"].as_u64()).ok_or(json!("no active child"))? as u32;
                        unsafe {
                            use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::*};
                            let process = OpenProcess(PROCESS_TERMINATE, 0, pid); if process.is_null() { return Err(json!("child already exited")); }
                            let killed = TerminateProcess(process, 73); CloseHandle(process); if killed == 0 { return Err(json!("child termination failed")); }
                        }
                        json!({"pid":pid})
                    }
                    "harness_close" => { state.close().map_err(|e| json!(e))?; view.state::<save::SaveState>().0.lock().unwrap().destroy(); json!({"closed":true}) }
                    _ => {
                        if !["desktop_native_info", "desktop_native_render", "desktop_native_read_reply", "desktop_native_cancel", "desktop_native_drain", "desktop_native_resume", "desktop_write_chunk", "desktop_commit_save", "desktop_abort_save", "desktop_begin_batch_item", "desktop_batch_commit_save", "desktop_end_batch"].contains(&call.cmd.as_str()) { return Err(json!("unknown command")); }
                        let mut headers = tauri::http::HeaderMap::new();
                        for (key, value) in call.headers { headers.insert(tauri::http::header::HeaderName::from_bytes(key.as_bytes()).map_err(|_| json!("invalid header"))?, value.parse().map_err(|_| json!("invalid header value"))?); }
                        return tauri::test::get_ipc_response(&view, tauri::webview::InvokeRequest {
                            cmd:call.cmd, callback:tauri::ipc::CallbackFn(0), error:tauri::ipc::CallbackFn(1), url:"http://tauri.localhost".parse().unwrap(),
                            body:if call.raw { InvokeBody::Raw(payload) } else { InvokeBody::Json(call.args) }, headers, invoke_key:tauri::test::INVOKE_KEY.into(),
                        });
                    }
                };
                Ok(InvokeResponseBody::Json(value.to_string()))
            })).unwrap_or_else(|_| Err(json!("harness control panicked")));
            match result {
                Ok(InvokeResponseBody::Raw(bytes)) => reply(&out, json!({"seq":call.seq,"ok":true,"raw":true}), &bytes),
                Ok(InvokeResponseBody::Json(value)) => reply(&out, json!({"seq":call.seq,"ok":true,"result":serde_json::from_str::<Value>(&value).unwrap()}), &[]),
                Err(error) => reply(&out, json!({"seq":call.seq,"ok":false,"error":error}), &[]),
            }
            active.fetch_sub(1, Ordering::AcqRel);
        });
    }
    app.state::<NativeState>().close()?;
    app.state::<save::SaveState>().0.lock().unwrap().destroy();
    while active.load(Ordering::Acquire) != 0 { std::thread::sleep(Duration::from_millis(10)); }
    Ok(())
}
