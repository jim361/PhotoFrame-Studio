#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod batch;
mod save;
mod file_commands;
mod fonts;
mod logos;
use logos::{desktop_read_logos, desktop_open_logo_folder};
use fonts::desktop_font_families;
#[cfg(feature = "pipeline-benchmark")]
mod benchmark_folder;
use file_commands::{desktop_write_chunk, desktop_commit_save, desktop_abort_save, desktop_begin_batch_item, desktop_batch_commit_save, desktop_end_batch, desktop_open_output_folder};
mod native_request;
mod native_runtime;
use native_runtime::{NativeState, desktop_native_info, desktop_native_render, desktop_native_read_reply, desktop_native_cancel, desktop_native_drain, desktop_native_resume};
use save::{BatchError, Kind, SaveState, Slot, Ticket, Transfer};
use tauri::Manager;

#[tauri::command]
async fn desktop_begin_save(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, SaveState>,
    filename: String,
    kind: Kind,
    size: u64,
) -> Result<Option<Ticket>, String> {
    kind.validate(&filename, size)?;
    let choice = state
        .0
        .lock()
        .map_err(|_| "저장 상태를 읽지 못했습니다.")?
        .choose()
        .map_err(|e| e.message)?;
    #[cfg(feature = "pipeline-benchmark")]
    let selected = {
        let _ = window;
        benchmark_folder::select().map(|folder| folder.map(|folder| folder.join(&filename)))
            .map_err(|error| error.message)
    };
    #[cfg(not(feature = "pipeline-benchmark"))]
    let selected: Result<Option<std::path::PathBuf>, String> = Ok(rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("새 파일로 저장 · 기존 파일은 덮어쓰지 않습니다")
        .add_filter(kind.extension(), &[kind.extension()])
        .set_file_name(&filename)
        .save_file()
        .await.map(|file| file.path().to_path_buf()));
    let mut session = state.0.lock().map_err(|_| "저장 상태를 읽지 못했습니다.")?;
    session.finish_choice(&choice).map_err(|e| e.message)?;
    let Some(selected) = selected? else {
        return Ok(None);
    };
    let transfer = Transfer::new(&selected, kind, size)?;
    let ticket = transfer.ticket();
    session.slot = Slot::Writing(transfer);
    Ok(Some(ticket))
}




#[tauri::command]
async fn desktop_begin_batch(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, SaveState>,
    count: u8,
) -> Result<Option<Ticket>, BatchError> {
    let choice = state
        .0
        .lock()
        .map_err(|_| BatchError::fatal("저장 상태를 읽지 못했습니다."))?
        .choose_batch(count)?;
    #[cfg(feature = "pipeline-benchmark")]
    let folder = {
        let _ = window;
        benchmark_folder::select()
    };
    #[cfg(not(feature = "pipeline-benchmark"))]
    let folder: Result<Option<std::path::PathBuf>, BatchError> = Ok(rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("일괄 출력 폴더 선택 · 기존 파일은 덮어쓰지 않습니다")
        .pick_folder()
        .await.map(|folder| folder.path().to_path_buf()));
    let ticket = state
        .0
        .lock()
        .map_err(|_| BatchError::fatal("저장 상태를 읽지 못했습니다."))?
        .finish_batch(&choice, folder.as_ref().ok().and_then(|path| path.as_deref()), count)?;
    folder?;
    Ok(ticket)
}




#[tauri::command]
async fn desktop_confirm_discard(window: tauri::WebviewWindow) -> bool {
    rfd::AsyncMessageDialog::new().set_parent(&window).set_title("저장하지 못한 변경 사항")
        .set_description("현재 변경을 앱에 저장하지 못했습니다. 계속 편집하며 작업 파일로 보관할 수 있습니다. 저장하지 않은 변경을 잃을 수 있는 상태로 종료할까요?")
        .set_level(rfd::MessageLevel::Warning)
        .set_buttons(rfd::MessageButtons::YesNo).show().await == rfd::MessageDialogResult::Yes
}

#[tauri::command]
async fn desktop_validate_cube(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    use sha2::{Digest, Sha256};

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) if (1..=photoframe_lut::MAX_CUBE_BYTES).contains(&bytes.len()) => bytes.clone(),
        _ => return Err("비어 있지 않은 32MiB 이하의 .cube가 필요합니다.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let text = std::str::from_utf8(&bytes).map_err(|_| "LUT 파일은 UTF-8이어야 합니다.")?;
        photoframe_lut::Lut3d::parse_cube(text.strip_prefix('\u{feff}').unwrap_or(text))
            .map_err(|error| error.to_string())?;
        Ok(format!("{:x}", Sha256::digest(&bytes)))
    })
    .await
    .map_err(|_| "LUT 검사 작업이 중단됐습니다.")?
}

fn main() {
    tauri::Builder::default()
        .manage(SaveState::default())
        .invoke_handler(tauri::generate_handler![
            desktop_begin_save,
            desktop_write_chunk,
            desktop_commit_save,
            desktop_abort_save,
            desktop_begin_batch,
            desktop_begin_batch_item,
            desktop_batch_commit_save,
            desktop_end_batch,
            desktop_open_output_folder,
            desktop_confirm_discard,
            desktop_font_families,
            desktop_read_logos,
            desktop_open_logo_folder,
            desktop_validate_cube,
            desktop_native_info,
            desktop_native_render,
            desktop_native_read_reply,
            desktop_native_cancel,
            desktop_native_drain,
            desktop_native_resume
        ])
        .setup(|app| {
            app.manage(NativeState::new(app.path().resource_dir()?));
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(|url| {
                    (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
                        || (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                        || (cfg!(debug_assertions)
                            && url.scheme() == "http"
                            && url.host_str() == Some("127.0.0.1")
                            && url.port() == Some(5173))
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Err(error) = window.state::<NativeState>().close() {
                    eprintln!("native 종료 정리 실패: {error}");
                }
                if let Ok(mut session) = window.state::<SaveState>().0.lock() {
                    session.destroy();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("PhotoFrame Studio 실행 실패");
}
