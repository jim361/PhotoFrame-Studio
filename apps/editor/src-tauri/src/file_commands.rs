// Shared by the desktop handler and the headless IPC harness.
use crate::save::{BatchError, SaveState, Saved, Slot, Ticket};

#[tauri::command]
pub async fn desktop_write_chunk(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, SaveState>,
) -> Result<(), String> {
    let id = request
        .headers()
        .get("x-save-id")
        .and_then(|s| s.to_str().ok())
        .ok_or("저장 요청이 올바르지 않습니다.")?;
    let offset = request
        .headers()
        .get("x-save-offset")
        .and_then(|s| s.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or("저장 위치가 올바르지 않습니다.")?;
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes,
        _ => return Err("바이너리 전송이 필요합니다.".into()),
    };
    let mut session = state.0.lock().map_err(|_| "저장 상태를 읽지 못했습니다.")?;
    let Slot::Writing(transfer) = &mut session.slot else {
        return Err("활성 저장이 없습니다.".into());
    };
    if transfer.id != id {
        return Err("저장 요청이 만료되었습니다.".into());
    }
    let result = transfer.write(offset, bytes);
    if let Err(error) = result {
        return match session.abort(id) {
            Ok(()) => Err(error),
            Err(cleanup) => Err(format!("{error} {cleanup}")),
        };
    }
    Ok(())
}
#[tauri::command]
pub async fn desktop_commit_save(
    state: tauri::State<'_, SaveState>,
    id: String,
) -> Result<Saved, String> {
    let transfer = {
        let mut session = state.0.lock().map_err(|_| "저장 상태를 읽지 못했습니다.")?;
        if session.has_batch() || !matches!(&session.slot, Slot::Writing(t) if t.id == id) {
            return Err("저장 요청이 만료되었습니다.".into());
        }
        let Slot::Writing(transfer) = std::mem::replace(&mut session.slot, Slot::Committing) else {
            unreachable!()
        };
        transfer
    };
    let result = transfer.commit();
    state
        .0
        .lock()
        .map_err(|_| "저장 상태를 읽지 못했습니다.")?
        .slot = Slot::Idle;
    result
}
#[tauri::command]
pub fn desktop_abort_save(state: tauri::State<'_, SaveState>, id: String) -> Result<(), String> {
    state
        .0
        .lock()
        .map_err(|_| "저장 상태를 읽지 못했습니다.")?
        .abort(&id)
}
#[tauri::command]
pub fn desktop_begin_batch_item(
    state: tauri::State<'_, SaveState>,
    batch_id: String,
    filename: String,
    kind: String,
    size: u64,
) -> Result<Ticket, BatchError> {
    state
        .0
        .lock()
        .map_err(|_| BatchError::fatal("저장 상태를 읽지 못했습니다."))?
        .begin_item(&batch_id, &filename, &kind, size)
}
#[tauri::command]
pub async fn desktop_batch_commit_save(
    state: tauri::State<'_, SaveState>,
    batch_id: String,
    id: String,
) -> Result<Saved, BatchError> {
    let transfer = state
        .0
        .lock()
        .map_err(|_| BatchError::fatal("저장 상태를 읽지 못했습니다."))?
        .take_batch_commit(&batch_id, &id)?;
    let result = transfer.commit_batch();
    state
        .0
        .lock()
        .map_err(|_| BatchError::fatal("저장 상태를 읽지 못했습니다."))?
        .complete_batch_commit(&batch_id, result.is_ok());
    result
}
#[tauri::command]
pub fn desktop_end_batch(state: tauri::State<'_, SaveState>, id: String) -> Result<bool, BatchError> {
    state
        .0
        .lock()
        .map_err(|_| BatchError::fatal("저장 상태를 읽지 못했습니다."))?
        .end(&id)
}

#[tauri::command]
pub async fn desktop_open_output_folder(state: tauri::State<'_, SaveState>, id: String) -> Result<(), BatchError> {
    let folder = state.0.lock().map_err(|_| BatchError::fatal("저장 상태를 읽지 못했습니다."))?.completed_folder(&id)?;
    tauri::async_runtime::spawn_blocking(move || folder.show()).await
        .map_err(|_| BatchError::fatal("출력 폴더를 열지 못했습니다."))?
}
