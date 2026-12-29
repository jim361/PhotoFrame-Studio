use super::*;
use native_helper_host::{HostError, CleanupError};

fn state() -> NativeState { NativeState::new(std::env::var_os("RUNTIME_RESOURCES").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"))) }
fn frame(state: &NativeState, generation: u64) -> Vec<u8> {
    render_frame(state, generation, json!({"kind":"inspect"}), false)
}
fn render_frame(state: &NativeState, generation: u64, operation: Value, brightness: bool) -> Vec<u8> {
    let source = include_bytes!("../tests/fixtures/runtime-small.png").to_vec();
    let recipe = if operation["kind"] == "inspect" { "" } else { include_str!("../../../../tools/native-runtime/settings.json") };
    let mut header = json!({"protocol":1,"requestId":format!("test-{generation}"),"sourceGeneration":generation,
        "rendererFingerprint":state.loaded().unwrap().artifact.renderer_fingerprint,
        "source":{"byteLength":source.len(),"sha256":wire::sha(&source)},"recipe":recipe,"recipeSha256":wire::sha(recipe.as_bytes()),
        "operation":operation});
    if brightness { header["measureBrightness"] = json!(true); }
    wire::frame(&header, &source).unwrap()
}
fn preview() -> Value {
    json!({"kind":"preview","maxWidth":128,"maxHeight":128})
}
fn key(generation: u64) -> Key {
    Key { request_id: format!("test-{generation}"), source_generation: generation }
}
fn large_render_outcome() -> Outcome {
    use native_helper_host::{Metrics, OutputFormat, OutputMetadata, ResultImage, SourceMetadata};
    let payload = vec![42; REPLY_CHUNK_BYTES + 4096];
    Outcome::Completed(ResultImage {
        source: SourceMetadata {
            width: 1024, height: 1025, oriented_width: 1024, oriented_height: 1025,
            orientation: 1, bit_depth: 8, color_origin: "embedded".into(), color_space: "sRGB".into(),
        },
        output: OutputMetadata {
            format: OutputFormat::Rgba8, width: 1024, height: 1025, channels: 4, bit_depth: 8,
            orientation: 1, byte_length: payload.len(), sha256: wire::sha(&payload), stride: 4096,
            mime: "application/octet-stream".into(),
        },
        metrics: Metrics {
            decode_ms: 0.0, render_ms: 0.0, input_bytes: 0, retained_input_bytes: 0, cache_bytes: 0,
        },
        payload,
        pre_look_rgba: None,
    })
}

#[test]
fn chunked_reply_matches_legacy_at_boundaries_and_enforces_order() {
    let header = json!({"protocol":1,"event":"ok","requestId":"test-1","sourceGeneration":1});
    let payload_start = 8 + serde_json::to_vec(&header).unwrap().len();
    let state = state();
    let request = key(1);
    for size in [REPLY_CHUNK_BYTES - 1, REPLY_CHUNK_BYTES, REPLY_CHUNK_BYTES + 1, 2 * REPLY_CHUNK_BYTES + 24] {
        let payload = (0..size - payload_start).map(|index| (index % 251) as u8).collect::<Vec<_>>();
        let legacy = wire::response_frame(&header, &payload, &[]).unwrap();
        let payload_address = payload.as_ptr();
        let deadline = Instant::now() + Duration::from_secs(10);
        let reply = RenderReply::chunked(&header, payload, request.clone(), deadline).unwrap();
        match reply {
            RenderReply::Whole(bytes) => {
                assert!(size <= REPLY_CHUNK_BYTES);
                assert_eq!(bytes, legacy);
                assert!(state.0.registry.lock().unwrap().reply.is_none());
            }
            RenderReply::Chunked(mut bytes, reply) => {
                assert!(size > REPLY_CHUNK_BYTES);
                assert_eq!(bytes.len(), REPLY_CHUNK_BYTES);
                assert_eq!(bytes, legacy[..REPLY_CHUNK_BYTES]);
                assert_eq!(reply.payload.as_ptr(), payload_address);
                state.publish_reply(&mut state.0.registry.lock().unwrap(), reply).unwrap();
                assert!(state.read_reply(Key { source_generation: 2, ..request.clone() }, bytes.len()).is_err());
                assert!(state.read_reply(Key { request_id: "other".into(), ..request.clone() }, bytes.len()).is_err());
                assert!(state.read_reply(request.clone(), bytes.len() + 1).is_err());
                while bytes.len() < legacy.len() {
                    let offset = bytes.len();
                    let next = state.read_reply(request.clone(), offset).unwrap();
                    assert_eq!(next.len(), REPLY_CHUNK_BYTES.min(legacy.len() - offset));
                    bytes.extend_from_slice(&next);
                    assert!(state.read_reply(request.clone(), offset).is_err());
                }
                assert_eq!(bytes, legacy);
                assert!(state.0.registry.lock().unwrap().reply.is_none());
            }
        }
    }
}

#[test]
fn chunked_reply_releases_on_cancel_drain_close_and_idle_expiry() {
    for cleanup in ["cancel", "drain", "close", "expiry"] {
        let state = state();
        let timeout = if cleanup == "expiry" { Duration::from_millis(50) } else { Duration::from_secs(10) };
        let mut registry = state.0.registry.lock().unwrap();
        state.publish_reply(&mut registry, PendingReply {
            key: key(1), deadline: Instant::now() + timeout, payload: vec![0; REPLY_CHUNK_BYTES + 1],
            payload_start: 10, sent: REPLY_CHUNK_BYTES - 10,
        }).unwrap();
        drop(registry);
        match cleanup {
            "cancel" => {
                assert_eq!(state.cancel(key(2)).unwrap()["status"], "notRunning");
                assert!(state.0.registry.lock().unwrap().reply.is_some());
                assert_eq!(state.cancel(key(1)).unwrap()["status"], "settled");
            }
            "drain" => { state.drain().unwrap(); state.resume().unwrap(); }
            "close" => { state.close().unwrap(); }
            "expiry" => {
                let deadline = Instant::now() + Duration::from_secs(5);
                while state.0.registry.lock().unwrap().reaping_reply {
                    assert!(Instant::now() < deadline, "idle reply reaper did not finish");
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
            _ => unreachable!(),
        }
        assert!(state.0.registry.lock().unwrap().reply.is_none(), "{cleanup}");
        assert!(state.read_reply(key(1), REPLY_CHUNK_BYTES).is_err(), "{cleanup}");
    }
}

#[test]
fn film_look_and_legacy_recipes_cross_the_native_host() {
    let state = state();
    let source = include_bytes!("../tests/fixtures/runtime-small.png");
    let settings = include_str!("../../../../tools/native-runtime/settings.json");
    let envelope = |strength: u8| json!({"lutVersion":1,"settings":settings,
        "look":{"id":"kodak-gold-200-e7022-v1","strength":strength}}).to_string();
    let mut generation = 0_u64;
    let render = |generation: &mut u64, recipe: &str, operation: &Value| {
        *generation += 1;
        let frame = wire::frame(&json!({"protocol":1,"requestId":format!("film-{}",*generation),"sourceGeneration":*generation,
            "rendererFingerprint":state.loaded().unwrap().artifact.renderer_fingerprint,
            "source":{"byteLength":source.len(),"sha256":wire::sha(source)},"recipe":recipe,"recipeSha256":wire::sha(recipe.as_bytes()),
            "operation":operation}), source).unwrap();
        state.render(frame, Duration::from_secs(10)).map(|bytes| {
            let json_len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
            let response: Value = serde_json::from_slice(&bytes[8..8 + json_len]).unwrap();
            let payload = bytes[8 + json_len..].to_vec();
            assert_eq!(response["recipeSha256"], wire::sha(recipe.as_bytes()));
            assert_eq!(response["output"]["sha256"], wire::sha(&payload));
            (response["output"].clone(), payload)
        })
    };
    for operation in [json!({"kind":"preview","maxWidth":128,"maxHeight":128}),
        json!({"kind":"detail","maxWidth":128,"maxHeight":128})].into_iter().chain(
            ["rgb16", "jpeg", "png16", "tiff16"].map(|format| json!({"kind":"encode","format":format,"maxEdge":128}))) {
        let (_, plain) = render(&mut generation, settings, &operation).unwrap();
        let (_, zero) = render(&mut generation, &envelope(0), &operation).unwrap();
        let (output, tinted) = render(&mut generation, &envelope(100), &operation).unwrap();
        assert_eq!(plain, zero, "{operation}");
        assert_ne!(plain, tinted, "{operation}");
        if operation["format"] == "rgb16" {
            let width = output["width"].as_u64().unwrap();
            let height = output["height"].as_u64().unwrap();
            assert_eq!(output["format"], "rgb16");
            assert_eq!(output["channels"], 3);
            assert_eq!(output["bitDepth"], 16);
            assert_eq!(output["stride"], width * 6);
            assert_eq!(output["mime"], "application/octet-stream");
            assert_eq!(tinted.len() as u64, width * height * 6);
        }
    }

    let rgb16 = json!({"kind":"encode","format":"rgb16","maxEdge":128});
    for bad in [envelope(101), envelope(0).replace("200-e7022", "999-e7022"),
        envelope(0).replace("\"lutVersion\":1", "\"lutVersion\":2,\"lutVersion\":1"),
        envelope(0).replace("\"strength\":0", "\"strength\":0.5"),
        envelope(0).replace("\"strength\":0", "\"strength\":0,\"extra\":true")].iter() {
        assert_eq!(render(&mut generation, bad, &rgb16).unwrap_err().code, NativeCode::Invalid, "{bad}");
    }
}

#[test]
fn temporary_spawn_failure_keeps_session_for_successful_retry() {
    let state = state();
    let folder = tempfile::tempdir().unwrap(); let missing = folder.path().join("later.exe");
    let artifact: Artifact = serde_json::from_str(include_str!("../resources/native/native-manifest.json")).unwrap();
    let original = state.0.resource_dir.join("native/native_helper.exe");
    let loaded = Loaded { supervisor: Supervisor::new(missing.clone(), artifact.renderer_fingerprint.clone(), 0).unwrap(),
        artifact, _file: File::open(&original).unwrap() };
    assert!(state.0.loaded.set(Ok(loaded)).is_ok());
    let failure = state.render(frame(&state, 1), Duration::from_secs(10)).unwrap_err();
    assert!(format!("{failure:?}").contains("Spawn"), "actual failure: {failure:?}");
    assert!(state.info().is_ok(), "spawn without a child must not close the session");
    std::fs::copy(original, missing).unwrap();
    assert!(state.render(frame(&state, 2), Duration::from_secs(10)).is_ok());
}

#[test]
fn close_reports_cleanup_failure_instead_of_silent_success() {
    let state = state();
    *state.0.test_outcome.lock().unwrap() = Some(Outcome::HostError(HostError::Cleanup(CleanupError::QueryJob(Some(5)))));
    assert!(state.render(frame(&state, 1), Duration::from_secs(10)).is_err());
    let result = serde_json::to_value(state.close()).unwrap();
    assert!(result.get("Err").is_some(), "close must retain and return cleanup failure: {result}");
}

#[test]
fn recoverable_failures_remain_distinct_across_repeated_successful_retries() {
    let state = state();
    for (index, (outcome, code)) in [
        (Outcome::TimedOut, NativeCode::Timeout),
        (Outcome::ProtocolError("malformed response"), NativeCode::Protocol),
        (Outcome::Rejected(Rejection::Helper(ErrorCode::Decode)), NativeCode::Decode),
        (Outcome::HostError(HostError::Spawn(Some(5))), NativeCode::Spawn),
        (Outcome::Crashed { exit_code: Some(73) }, NativeCode::Host),
        (Outcome::HostError(HostError::Pipe), NativeCode::Host),
    ].into_iter().enumerate() {
        let generation = index as u64 * 2 + 1;
        *state.0.test_outcome.lock().unwrap() = Some(outcome);
        let failure = state.render(frame(&state, generation), Duration::from_secs(10)).unwrap_err();
        assert_eq!(failure.code, code); assert!(!failure.fatal);
        assert!(state.render(frame(&state, generation + 1), Duration::from_secs(10)).is_ok());
        assert_eq!(state.counters()["jobs"], 0);
        assert_eq!(state.counters()["running"], false);
    }
}

fn gated(state: &NativeState, outcome: Option<Outcome>) -> (Arc<std::sync::Barrier>, std::thread::JoinHandle<Result<Vec<u8>, NativeFailure>>) {
    gated_render(state, outcome, false)
}
fn gated_render(state: &NativeState, outcome: Option<Outcome>, chunked: bool) -> (Arc<std::sync::Barrier>, std::thread::JoinHandle<Result<Vec<u8>, NativeFailure>>) {
    let entered = Arc::new(std::sync::Barrier::new(2)); let release = Arc::new(std::sync::Barrier::new(2));
    *state.0.test_gate.lock().unwrap() = Some((entered.clone(), release.clone()));
    *state.0.test_outcome.lock().unwrap() = outcome;
    let bytes = if chunked { render_frame(state, 1, preview(), false) } else { frame(state, 1) };
    let worker = state.clone();
    let render = std::thread::spawn(move || worker.render_with_chunks(bytes, Duration::from_secs(10), chunked));
    entered.wait(); (release, render)
}
fn wait_cancelled(state: &NativeState) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if state.0.registry.lock().unwrap().jobs.values().any(|job| job.cancelled.load(Ordering::Acquire)) { return; }
        assert!(Instant::now() < deadline, "cancellation was never requested");
        std::thread::sleep(Duration::from_millis(1));
    }
}

fn wait_registered(state: &NativeState, request_id: &str) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if state.0.registry.lock().unwrap().jobs.keys().any(|key| key.request_id == request_id) { return; }
        assert!(Instant::now() < deadline, "queued request was never registered");
        std::thread::yield_now();
    }
}

#[test]
fn chunked_reply_blocks_queued_bulk_render_until_read_but_keeps_legacy_render_available() {
    let state = state();
    let (release, active) = gated_render(&state, Some(large_render_outcome()), true);
    let queued_frame = render_frame(&state, 2, preview(), false);
    let retry = queued_frame.clone();
    let worker = state.clone();
    let queued = std::thread::spawn(move || worker.render_with_chunks(queued_frame, Duration::from_secs(10), true));
    wait_registered(&state, "test-2");
    release.wait();
    let first = active.join().unwrap().unwrap();
    assert_eq!(first.len(), REPLY_CHUNK_BYTES);
    let busy = queued.join().unwrap().unwrap_err();
    assert_eq!(busy.code, NativeCode::Invalid);
    assert!(busy.message.contains("전송 중"));
    assert!(state.render(frame(&state, 1), Duration::from_secs(10)).is_err());
    assert!(state.render(frame(&state, 2), Duration::from_secs(10)).is_ok());
    assert!(state.read_reply(key(1), first.len()).is_ok());
    assert!(state.render_with_chunks(retry, Duration::from_secs(10), true).is_ok());
}

#[test]
fn chunked_reply_cannot_be_published_after_cancel_or_drain() {
    for drain in [false, true] {
        let state = state();
        let (release, active) = gated_render(&state, Some(large_render_outcome()), true);
        let worker = state.clone();
        let cleanup = std::thread::spawn(move || {
            if drain { worker.drain() } else { worker.cancel(key(1)).map(|_| ()) }
        });
        wait_cancelled(&state);
        release.wait();
        assert_eq!(active.join().unwrap().unwrap_err().code, NativeCode::Cancelled);
        cleanup.join().unwrap().unwrap();
        assert!(state.0.registry.lock().unwrap().reply.is_none());
    }
}

fn queued_fatal(reason: HostError) {
    let state = state();
    let (release, active) = gated(&state, Some(Outcome::HostError(reason)));
    let bytes = frame(&state, 2); let worker = state.clone();
    let queued = std::thread::spawn(move || worker.render(bytes, Duration::from_secs(10)));
    wait_registered(&state, "test-2"); release.wait();
    let first = active.join().unwrap().unwrap_err(); let failure = queued.join().unwrap().unwrap_err();
    println!("runtime-queued-failure={}", json!({"active": first, "queued": failure}));
    assert_eq!(failure.code, first.code); assert_eq!(failure.message, first.message); assert!(failure.fatal);
    assert!(state.resume().unwrap_err().fatal);
    assert!(state.render(frame(&state, 3), Duration::from_secs(10)).unwrap_err().fatal);
}

#[test]
fn queued_request_preserves_active_cleanup_failure() {
    queued_fatal(HostError::Cleanup(CleanupError::QueryJob(Some(5))));
}

#[test]
fn queued_request_preserves_active_thread_panic() { queued_fatal(HostError::ThreadPanicked); }

#[test]
fn queued_request_after_retryable_spawn_failure_still_succeeds() {
    let state = state();
    let (release, active) = gated(&state, Some(Outcome::HostError(HostError::Spawn(Some(5)))));
    let bytes = frame(&state, 2); let worker = state.clone();
    let queued = std::thread::spawn(move || worker.render(bytes, Duration::from_secs(10)));
    wait_registered(&state, "test-2"); release.wait();
    assert_eq!(active.join().unwrap().unwrap_err().code, NativeCode::Spawn);
    assert!(queued.join().unwrap().is_ok()); assert!(state.info().is_ok());
}

#[test]
fn registered_user_cancel_and_normal_drain_remain_cancellation() {
    for drain in [false, true] {
        let state = state(); let (release, active) = gated(&state, None);
        let bytes = frame(&state, 2); let worker = state.clone();
        let queued = std::thread::spawn(move || worker.render(bytes, Duration::from_secs(10)));
        wait_registered(&state, "test-2");
        if drain {
            let worker = state.clone(); let closing = std::thread::spawn(move || worker.drain());
            wait_cancelled(&state); release.wait();
            assert_eq!(active.join().unwrap().unwrap_err().code, NativeCode::Cancelled);
            closing.join().unwrap().unwrap(); state.resume().unwrap();
        } else {
            assert_eq!(state.cancel(Key { request_id: "test-2".into(), source_generation: 2 }).unwrap()["status"], "settled");
            release.wait(); assert!(active.join().unwrap().is_ok());
        }
        let failure = queued.join().unwrap().unwrap_err(); assert_eq!(failure.code, NativeCode::Cancelled); assert!(!failure.fatal);
        assert!(state.render(frame(&state, 3), Duration::from_secs(10)).is_ok());
    }
}

#[test]
fn cancel_waits_for_result_and_never_hides_cleanup_failure() {
    let state = state();
    let (release, render) = gated(&state, Some(Outcome::HostError(HostError::Cleanup(CleanupError::QueryJob(Some(5))))));
    let worker = state.clone();
    let cancel = std::thread::spawn(move || worker.cancel(Key { request_id: "test-1".into(), source_generation: 1 }));
    wait_cancelled(&state); assert!(!cancel.is_finished()); release.wait();
    assert_eq!(render.join().unwrap().unwrap_err().code, NativeCode::Cleanup);
    assert_eq!(cancel.join().unwrap().unwrap_err().code, NativeCode::Cleanup);
    assert_eq!(state.drain().unwrap_err().code, NativeCode::Cleanup);
    assert!(state.info().unwrap_err().fatal);
    assert!(state.render(frame(&state, 2), Duration::from_secs(10)).unwrap_err().fatal);
}

#[test]
fn drain_waits_for_active_work_and_preserves_fatal_failure_for_retry() {
    let state = state();
    let (release, render) = gated(&state, Some(Outcome::HostError(HostError::ThreadPanicked)));
    let worker = state.clone(); let drain = std::thread::spawn(move || worker.drain());
    wait_cancelled(&state); assert!(!drain.is_finished());
    assert_eq!(state.render(frame(&state, 2), Duration::from_secs(10)).unwrap_err().code, NativeCode::Cancelled);
    release.wait(); assert!(render.join().unwrap().unwrap_err().fatal);
    assert!(drain.join().unwrap().unwrap_err().fatal);
    assert!(state.drain().unwrap_err().fatal);
}

#[test]
fn normal_drain_discards_late_result_without_closing_retryable_session() {
    let state = state(); let (release, render) = gated(&state, None);
    let worker = state.clone(); let drain = std::thread::spawn(move || worker.drain());
    wait_cancelled(&state); release.wait();
    assert_eq!(render.join().unwrap().unwrap_err().code, NativeCode::Cancelled);
    drain.join().unwrap().unwrap();
    assert_eq!(state.render(frame(&state, 2), Duration::from_secs(10)).unwrap_err().code, NativeCode::Cancelled);
    state.resume().unwrap();
    assert!(state.render(frame(&state, 2), Duration::from_secs(10)).is_ok());
    assert_eq!(state.cancel(Key { request_id: "test-1".into(), source_generation: 1 }).unwrap()["status"], "notRunning");
}

#[test]
fn timeout_before_spawn_and_pre_cancel_both_allow_later_requests() {
    let state = state();
    assert_eq!(state.render(frame(&state, 1), Duration::ZERO).unwrap_err().code, NativeCode::Timeout);
    assert_eq!(state.cancel(Key { request_id: "test-2".into(), source_generation: 2 }).unwrap()["status"], "notRunning");
    assert_eq!(state.render(frame(&state, 2), Duration::from_secs(10)).unwrap_err().code, NativeCode::Cancelled);
    assert!(state.render(frame(&state, 3), Duration::from_secs(10)).is_ok());
}

#[cfg(feature = "native-harness")]
#[test]
fn chunked_reply_ipc_requires_exact_opt_in_and_unmeasured_large_output() {
    use tauri::ipc::{InvokeBody, InvokeResponseBody};

    let state = state();
    let app = tauri::test::mock_builder().manage(state.clone())
        .invoke_handler(tauri::generate_handler![desktop_native_render, desktop_native_read_reply])
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    let view = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let invoke = |command: &str, body, headers| {
        tauri::test::get_ipc_response(&view, tauri::webview::InvokeRequest {
            cmd: command.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(), body, headers,
            invoke_key: tauri::test::INVOKE_KEY.into(),
        })
    };
    let detail = json!({"kind":"detail","maxWidth":128,"maxHeight":128});
    let cases = [
        (preview(), None, false, false),
        (preview(), Some("01"), false, false),
        (preview(), Some("1"), true, false),
        (detail.clone(), Some("1"), true, false),
        (json!({"kind":"inspect"}), Some("1"), false, false),
        (json!({"kind":"encode","format":"jpeg","maxEdge":128}), Some("1"), true, false),
        (preview(), Some("1"), false, true),
        (detail, Some("1"), false, true),
    ];
    for (index, (operation, header, chunked, brightness)) in cases.into_iter().enumerate() {
        let generation = index as u64 + 1;
        // Inspect returns metadata only. Do not inject an impossible image payload.
        if operation["kind"] != "inspect" {
            *state.0.test_outcome.lock().unwrap() = Some(large_render_outcome());
        }
        let mut headers = tauri::http::HeaderMap::new();
        if let Some(value) = header {
            headers.insert("x-photoframe-render-chunks", tauri::http::HeaderValue::from_static(value));
        }
        let request = render_frame(&state, generation, operation, brightness);
        let response = invoke("desktop_native_render", InvokeBody::Raw(request), headers).unwrap();
        let InvokeResponseBody::Raw(first) = response else { panic!("render must return raw bytes"); };
        let json_size = u32::from_le_bytes(first[..4].try_into().unwrap()) as usize;
        let payload_size = u32::from_le_bytes(first[4..8].try_into().unwrap()) as usize;
        let total = 8 + json_size + payload_size;
        let read = |offset| invoke("desktop_native_read_reply", InvokeBody::Json(json!({
            "requestId": key(generation).request_id, "sourceGeneration": generation, "offset": offset,
        })), Default::default());
        if chunked {
            assert_eq!(first.len(), REPLY_CHUNK_BYTES);
            assert!(read(first.len() + 1).is_err());
            let InvokeResponseBody::Raw(last) = read(first.len()).unwrap() else { panic!("read must return raw bytes"); };
            assert_eq!(last.len(), total - first.len());
            assert!(last.iter().all(|byte| *byte == 42));
        } else {
            assert_eq!(first.len(), total);
        }
        assert!(read(REPLY_CHUNK_BYTES).is_err());
    }
}

#[cfg(feature = "native-harness")]
#[test]
fn actual_drain_command_dispatch_preserves_structured_failure() {
    use tauri::Manager;
    let state = state();
    let app = tauri::test::mock_builder().manage(state.clone())
        .invoke_handler(tauri::generate_handler![desktop_native_drain])
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    let view = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let invoke = || tauri::test::get_ipc_response(&view, tauri::webview::InvokeRequest {
        cmd: "desktop_native_drain".into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(), body: tauri::ipc::InvokeBody::Json(json!({})),
        headers: Default::default(), invoke_key: tauri::test::INVOKE_KEY.into(),
    });
    assert!(invoke().is_ok());
    assert_eq!(state.render(frame(&state, 1), Duration::from_secs(10)).unwrap_err().code, NativeCode::Cancelled);
    state.resume().unwrap();
    *state.0.test_outcome.lock().unwrap() = Some(Outcome::HostError(HostError::Cleanup(CleanupError::QueryJob(Some(5)))));
    assert!(state.render(frame(&state, 1), Duration::from_secs(10)).unwrap_err().fatal);
    let failure = invoke().unwrap_err();
    assert_eq!(failure["code"], "cleanup"); assert_eq!(failure["fatal"], true);
    assert!(view.state::<NativeState>().info().is_err());
}

#[cfg(feature = "native-harness")]
#[test]
fn actual_queued_render_and_cancel_commands_preserve_host_fatal() {
    for reason in [HostError::Cleanup(CleanupError::QueryJob(Some(5))), HostError::ThreadPanicked] {
        let state = state();
        let app = tauri::test::mock_builder().manage(state.clone())
            .invoke_handler(tauri::generate_handler![desktop_native_render, desktop_native_cancel])
            .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        let view = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let (release, active) = gated(&state, Some(Outcome::HostError(reason)));
        let invoke = |view: tauri::WebviewWindow<tauri::test::MockRuntime>, command: &str, body| {
            tauri::test::get_ipc_response(&view, tauri::webview::InvokeRequest {
                cmd: command.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(), body, headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            })
        };
        let bytes = frame(&state, 2); let render_view = view.clone();
        let queued = std::thread::spawn(move || invoke(render_view, "desktop_native_render", tauri::ipc::InvokeBody::Raw(bytes)));
        wait_registered(&state, "test-2");
        let cancel = std::thread::spawn(move || invoke(view, "desktop_native_cancel",
            tauri::ipc::InvokeBody::Json(json!({"requestId":"test-1", "sourceGeneration":1}))));
        wait_cancelled(&state); release.wait();
        let active = active.join().unwrap().unwrap_err();
        let queued = queued.join().unwrap().unwrap_err(); let cancelled = cancel.join().unwrap().unwrap_err();
        println!("runtime-command-failure={}", json!({"active":active,"queued":queued,"cancel":cancelled}));
        assert_eq!(queued, json!(active)); assert_eq!(cancelled, json!(active));
    }
}
