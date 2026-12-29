use crate::save::{BatchError, Kind, Slot, Ticket, Transfer, actual_folder};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[path = "output_folder.rs"]
mod output_folder;
pub(crate) use output_folder::OutputFolder;

const MAX_BATCH_ITEMS: u8 = 48;

struct Batch {
    id: String,
    folder: PathBuf,
    remaining: u8,
    committed_any: bool,
    open_folder: Option<OutputFolder>,
}

#[derive(Default)]
pub struct Session {
    pub slot: Slot,
    batch: Option<Batch>,
    completed_folder: Option<(String, Arc<OutputFolder>)>,
    closed: bool,
}

impl Session {
    pub fn choose(&mut self) -> Result<String, BatchError> {
        if self.closed || self.batch.is_some() || !matches!(self.slot, Slot::Idle) {
            return Err(BatchError::fatal(
                "다른 저장이 진행 중이거나 창이 종료되었습니다.",
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.slot = Slot::Choosing(id.clone());
        Ok(id)
    }
    pub fn choose_batch(&mut self, count: u8) -> Result<String, BatchError> {
        if !(1..=MAX_BATCH_ITEMS).contains(&count) {
            return Err(BatchError::fatal(format!(
                "한 번에 1~{MAX_BATCH_ITEMS}개만 출력할 수 있습니다."
            )));
        }
        self.choose()
    }
    pub fn finish_choice(&mut self, id: &str) -> Result<(), BatchError> {
        if self.closed || !matches!(&self.slot, Slot::Choosing(active) if active == id) {
            return Err(BatchError::fatal("저장 요청이 만료되었습니다."));
        }
        self.slot = Slot::Idle;
        Ok(())
    }
    pub fn finish_batch(
        &mut self,
        id: &str,
        folder: Option<&Path>,
        count: u8,
    ) -> Result<Option<Ticket>, BatchError> {
        self.finish_choice(id)?;
        let Some(folder) = folder else {
            return Ok(None);
        };
        actual_folder(folder)?;
        let name = folder
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "선택 폴더".into());
        self.batch = Some(Batch {
            id: id.into(),
            folder: folder.into(),
            remaining: count,
            committed_any: false,
            open_folder: OutputFolder::from_choice(folder),
        });
        Ok(Some(Ticket {
            id: id.into(),
            name,
        }))
    }
    fn check_batch(&self, id: &str) -> Result<&Batch, BatchError> {
        self.batch
            .as_ref()
            .filter(|b| b.id == id && !self.closed)
            .ok_or_else(|| BatchError::fatal("일괄 저장 권한이 만료되었습니다."))
    }
    pub fn has_batch(&self) -> bool {
        self.batch.is_some()
    }
    pub fn begin_item(
        &mut self,
        id: &str,
        filename: &str,
        kind: &str,
        size: u64,
    ) -> Result<Ticket, BatchError> {
        self.check_batch(id)?;
        if !matches!(self.slot, Slot::Idle) {
            return Err(BatchError::fatal("이전 파일의 저장이 끝나지 않았습니다."));
        }
        let batch = self.batch.as_mut().unwrap();
        if batch.remaining == 0 {
            return Err(BatchError::fatal(
                "일괄 저장 시도 횟수를 모두 사용했습니다. 새 일괄 출력을 시작해 주세요.",
            ));
        }
        // Failed items consume a slot too; retries require a fresh folder grant.
        batch.remaining -= 1;
        actual_folder(&batch.folder)?;
        let kind = match kind {
            "png" => Kind::Png,
            "jpeg" => Kind::Jpeg,
            "tiff" => Kind::Tiff,
            _ => {
                return Err(BatchError::item(
                    "일괄 출력은 PNG, JPEG, TIFF만 지원합니다.",
                ));
            }
        };
        kind.validate(filename, size).map_err(BatchError::item)?;
        let transfer = Transfer::new_batch(&batch.folder.join(filename), kind, size)?;
        let ticket = transfer.ticket();
        self.slot = Slot::Writing(transfer);
        Ok(ticket)
    }
    pub fn take_batch_commit(&mut self, batch_id: &str, id: &str) -> Result<Transfer, BatchError> {
        self.check_batch(batch_id)?;
        if !matches!(&self.slot, Slot::Writing(t) if t.id == id) {
            return Err(BatchError::fatal("저장 요청이 만료되었습니다."));
        }
        let Slot::Writing(transfer) = std::mem::replace(&mut self.slot, Slot::Committing) else {
            unreachable!()
        };
        Ok(transfer)
    }
    pub fn complete_batch_commit(&mut self, batch_id: &str, saved: bool) {
        if let Some(batch) = self.batch.as_mut().filter(|batch| batch.id == batch_id && !self.closed) {
            batch.committed_any |= saved;
            self.slot = Slot::Idle;
        }
    }
    pub fn abort(&mut self, id: &str) -> Result<(), String> {
        if matches!(&self.slot, Slot::Writing(t) if t.id == id) {
            let Slot::Writing(transfer) = std::mem::replace(&mut self.slot, Slot::Idle) else {
                unreachable!()
            };
            transfer.abort()?;
        } else if self.has_batch() && matches!(self.slot, Slot::Committing) {
            return Err("파일 기록을 완료하고 있습니다.".into());
        }
        Ok(())
    }
    pub fn end(&mut self, id: &str) -> Result<bool, BatchError> {
        self.check_batch(id)?;
        if matches!(self.slot, Slot::Committing) {
            return Err(BatchError::fatal(
                "파일 기록을 완료하고 있습니다. 완료 후 다시 정리해 주세요.",
            ));
        }
        let batch = self.batch.take().unwrap();
        if batch.committed_any {
            self.completed_folder = None;
        }
        if let Slot::Writing(transfer) = std::mem::replace(&mut self.slot, Slot::Idle) {
            transfer.abort().map_err(BatchError::fatal)?;
        }
        if let Some(folder) = batch.open_folder.filter(|_| batch.committed_any) {
            self.completed_folder = Some((batch.id, Arc::new(folder)));
            return Ok(true);
        }
        Ok(false)
    }
    pub fn completed_folder(&self, id: &str) -> Result<Arc<OutputFolder>, BatchError> {
        self.completed_folder.as_ref()
            .filter(|(completed, _)| completed == id && !self.closed && self.batch.is_none() && matches!(self.slot, Slot::Idle))
            .map(|(_, folder)| Arc::clone(folder))
            .ok_or_else(|| BatchError::fatal("열 수 있는 출력 폴더가 없습니다."))
    }
    pub fn destroy(&mut self) {
        self.closed = true;
        self.batch = None;
        self.completed_folder = None;
        if let Slot::Writing(transfer) = std::mem::replace(&mut self.slot, Slot::Idle) {
            if let Err(error) = transfer.abort() {
                eprintln!("{error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nfixture";
    fn grant(session: &mut Session, folder: &Path, count: u8) -> String {
        let id = session.choose_batch(count).unwrap();
        let ticket = session
            .finish_batch(&id, Some(folder), count)
            .unwrap()
            .unwrap();
        assert_eq!(ticket.id, id);
        assert_eq!(ticket.name, folder.file_name().unwrap().to_string_lossy());
        id
    }
    fn begin(session: &mut Session, id: &str, name: &str) -> Result<Ticket, BatchError> {
        session.begin_item(id, name, "png", PNG.len() as u64)
    }
    fn finish(
        session: &mut Session,
        batch: &str,
        ticket: &Ticket,
    ) -> Result<crate::save::Saved, BatchError> {
        let Slot::Writing(transfer) = &mut session.slot else {
            panic!("missing transfer")
        };
        transfer.write(0, PNG).unwrap();
        let result = session
            .take_batch_commit(batch, &ticket.id)
            .unwrap()
            .commit_batch();
        session.complete_batch_commit(batch, result.is_ok());
        result
    }
    #[cfg(windows)]
    #[test]
    fn opening_permission_belongs_only_to_the_last_completed_batch_that_saved_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        let first = grant(&mut session, dir.path(), 1);
        let file = begin(&mut session, &first, "first.png").unwrap();
        finish(&mut session, &first, &file).unwrap();
        assert!(session.completed_folder(&first).is_err());
        assert!(session.end(&first).unwrap());
        assert!(session.completed_folder(&first).is_ok());
        assert!(session.completed_folder("forged").is_err());
        assert!(begin(&mut session, &first, "expired.png").is_err());

        let empty = grant(&mut session, dir.path(), 1);
        assert!(!session.end(&empty).unwrap());
        assert!(session.completed_folder(&empty).is_err());
        assert!(session.completed_folder(&first).is_ok());

        let next = grant(&mut session, dir.path(), 1);
        let file = begin(&mut session, &next, "next.png").unwrap();
        finish(&mut session, &next, &file).unwrap();
        assert!(session.end(&next).unwrap());
        assert!(session.completed_folder(&first).is_err());
        assert!(session.completed_folder(&next).is_ok());
        session.destroy();
        session.complete_batch_commit(&next, true);
        assert!(session.completed_folder(&next).is_err());
    }
    #[test]
    fn count_attempt_quota_and_interlocks() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        for count in [0, 49, 255] {
            assert!(session.choose_batch(count).unwrap_err().fatal);
        }
        let id = grant(&mut session, dir.path(), 2);
        assert!(session.choose().unwrap_err().fatal);
        assert!(session.choose_batch(1).unwrap_err().fatal);
        assert!(
            !begin(&mut session, &id, "../escape.png")
                .err()
                .unwrap()
                .fatal
        );
        let ticket = begin(&mut session, &id, "valid.png").unwrap();
        assert!(
            begin(&mut session, &id, "duplicate.png")
                .err()
                .unwrap()
                .fatal
        );
        session.abort(&ticket.id).unwrap();
        assert!(
            begin(&mut session, &id, "over-quota.png")
                .err()
                .unwrap()
                .fatal
        );
        session.end(&id).unwrap();
        assert!(begin(&mut session, &id, "expired.png").err().unwrap().fatal);
        let single = session.choose().unwrap();
        assert!(session.choose_batch(1).unwrap_err().fatal);
        session.finish_choice(&single).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        let id = grant(&mut session, dir.path(), 48);
        for _ in 0..48 {
            let ticket = begin(&mut session, &id, "valid.png").unwrap();
            session.abort(&ticket.id).unwrap();
        }
        assert!(
            begin(&mut session, &id, "over-quota.png")
                .err()
                .unwrap()
                .fatal
        );
        session.end(&id).unwrap();
    }
    #[test]
    fn cancelled_folder_choice_releases_the_single_save_interlock() {
        let mut session = Session::default();
        let id = session.choose_batch(1).unwrap();
        assert!(session.choose().unwrap_err().fatal);
        assert!(session.finish_batch(&id, None, 1).unwrap().is_none());
        let choice = session.choose().unwrap();
        session.finish_choice(&choice).unwrap();
        assert!(session.end(&id).unwrap_err().fatal);
    }
    #[test]
    fn root_folder_display_does_not_expose_a_path() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().ancestors().last().unwrap();
        let mut session = Session::default();
        let id = session.choose_batch(1).unwrap();
        let ticket = session.finish_batch(&id, Some(root), 1).unwrap().unwrap();
        assert_eq!(ticket.name, "선택 폴더");
        session.end(&id).unwrap();
    }
    #[test]
    fn names_kinds_extensions_and_sessions_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        let id = grant(&mut session, dir.path(), 12);
        assert!(begin(&mut session, "forged", "x.png").err().unwrap().fatal);
        for name in [
            "../x.png",
            "x/y.png",
            "x\\y.png",
            "C:\\x.png",
            "CON.png",
            "COM¹.png",
            "LPT3.png",
            "x.png.",
            "x.png ",
            "x.jpg",
        ] {
            assert!(
                !begin(&mut session, &id, name).err().unwrap().fatal,
                "{name}"
            );
        }
        for kind in ["workspace", "recipe"] {
            assert!(
                !session
                    .begin_item(&id, "x.png", kind, 12)
                    .err()
                    .unwrap()
                    .fatal
            );
        }
        assert!(begin(&mut session, &id, "quota.png").err().unwrap().fatal);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    #[test]
    fn existing_files_and_directories_get_the_next_free_number() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("사진.보정.PNG");
        let occupied = dir.path().join("사진.보정 (2).PNG");
        fs::write(&original, b"original").unwrap();
        fs::create_dir(&occupied).unwrap();
        let mut session = Session::default();
        let id = grant(&mut session, dir.path(), 3);
        let first = begin(&mut session, &id, "1.png").unwrap();
        assert_eq!(finish(&mut session, &id, &first).unwrap().name, "1.png");
        for number in [3, 4] {
            let ticket = begin(&mut session, &id, "사진.보정.PNG").unwrap();
            let saved = finish(&mut session, &id, &ticket).unwrap();
            assert_eq!(saved.name, format!("사진.보정 ({number}).PNG"));
            assert_eq!(fs::read(dir.path().join(saved.name)).unwrap(), PNG);
        }
        session.end(&id).unwrap();
        assert_eq!(fs::read(dir.path().join("1.png")).unwrap(), PNG);
        assert_eq!(fs::read(original).unwrap(), b"original");
        assert!(occupied.is_dir());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 5);
    }
    #[test]
    fn abort_end_and_destroy_remove_temps_and_invalidate_ids() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        let id = grant(&mut session, dir.path(), 3);
        let ticket = begin(&mut session, &id, "abort.png").unwrap();
        let Slot::Writing(transfer) = &mut session.slot else {
            panic!()
        };
        transfer.write(0, &PNG[..4]).unwrap();
        assert!(transfer.write(8, PNG).is_err());
        session.abort(&ticket.id).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        begin(&mut session, &id, "end.png").unwrap();
        session.end(&id).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        let id = grant(&mut session, dir.path(), 1);
        begin(&mut session, &id, "destroy.png").unwrap();
        session.destroy();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        assert!(begin(&mut session, &id, "x.png").err().unwrap().fatal);
        assert!(session.choose().unwrap_err().fatal);
        let mut choosing = Session::default();
        let choice = choosing.choose_batch(1).unwrap();
        choosing.destroy();
        assert!(
            choosing
                .finish_batch(&choice, Some(dir.path()), 1)
                .err()
                .unwrap()
                .fatal
        );
    }

    #[cfg(windows)]
    fn lock_batch_temp(folder: &Path) -> (PathBuf, fs::File) {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
        let temp = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap())
            .find(|entry| entry.file_name().to_string_lossy().starts_with(".photoframe-save-"))
            .unwrap()
            .path();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
            .open(&temp)
            .unwrap();
        (temp, lock)
    }

    #[cfg(windows)]
    #[test]
    fn abort_end_and_destroy_clean_up_after_a_short_windows_lock() {
        for action in ["abort", "end", "destroy"] {
            let dir = tempfile::tempdir().unwrap();
            let mut session = Session::default();
            let id = grant(&mut session, dir.path(), 2);
            let completed = begin(&mut session, &id, "finished.png").unwrap();
            finish(&mut session, &id, &completed).unwrap();
            let pending = begin(&mut session, &id, "pending.png").unwrap();
            let (temp, lock) = lock_batch_temp(dir.path());
            let release = std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(30));
                drop(lock);
            });

            match action {
                "abort" => session.abort(&pending.id).unwrap(),
                "end" => assert!(session.end(&id).unwrap()),
                "destroy" => session.destroy(),
                _ => unreachable!(),
            }
            release.join().unwrap();
            assert!(matches!(session.slot, Slot::Idle));
            assert!(!temp.exists(), "{action}");
            assert!(!dir.path().join("pending.png").exists());
            assert_eq!(fs::read(dir.path().join("finished.png")).unwrap(), PNG);
        }
    }

    #[cfg(windows)]
    #[test]
    fn abort_end_and_destroy_release_the_slot_when_windows_keeps_the_temp_locked() {
        for action in ["abort", "end", "destroy"] {
            let dir = tempfile::tempdir().unwrap();
            let original = dir.path().join("pending.png");
            fs::write(&original, b"existing file").unwrap();
            let mut session = Session::default();
            let id = grant(&mut session, dir.path(), 1);
            let pending = begin(&mut session, &id, "pending.png").unwrap();
            let (temp, lock) = lock_batch_temp(dir.path());
            let cleanup_failure = "임시 저장 파일을 정리하지 못했습니다.";

            match action {
                "abort" => assert_eq!(session.abort(&pending.id).unwrap_err(), cleanup_failure),
                "end" => {
                    let error = session.end(&id).unwrap_err();
                    assert!(error.fatal);
                    assert_eq!(error.message, cleanup_failure);
                    assert!(session.end(&id).is_err());
                }
                "destroy" => {
                    session.destroy();
                    assert!(session.end(&id).is_err());
                    assert!(session.choose().is_err());
                }
                _ => unreachable!(),
            }
            assert!(matches!(session.slot, Slot::Idle));
            drop(lock);
            assert!(temp.exists(), "{action}");
            assert_eq!(fs::read(original).unwrap(), b"existing file");
        }
    }

    #[test]
    fn late_collisions_retry_with_the_same_transfer_and_return_the_final_name() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        let id = grant(&mut session, dir.path(), 1);
        let ticket = begin(&mut session, &id, "late.png").unwrap();
        let Slot::Writing(transfer) = &mut session.slot else {
            panic!()
        };
        transfer.write(0, PNG).unwrap();
        assert!(
            session
                .take_batch_commit("wrong", &ticket.id)
                .err()
                .unwrap()
                .fatal
        );
        let transfer = session.take_batch_commit(&id, &ticket.id).unwrap();
        assert!(session.end(&id).unwrap_err().fatal);
        assert!(session.abort(&ticket.id).is_err());
        fs::write(dir.path().join("late.png"), b"original").unwrap();
        #[cfg(windows)]
        let occupied = "LATE (2).PNG";
        #[cfg(not(windows))]
        let occupied = "late (2).png";
        fs::write(dir.path().join(occupied), b"second writer").unwrap();
        let saved = transfer.commit_batch().unwrap();
        session.complete_batch_commit(&id, true);
        assert_eq!(saved.name, "late (3).png");
        session.end(&id).unwrap();
        assert_eq!(fs::read(dir.path().join("late.png")).unwrap(), b"original");
        assert_eq!(fs::read(dir.path().join(occupied)).unwrap(), b"second writer");
        assert_eq!(fs::read(dir.path().join(saved.name)).unwrap(), PNG);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
    }
    #[test]
    fn linked_folder_and_linked_ancestor_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        fs::create_dir(&real).unwrap();
        fs::create_dir(real.join("child")).unwrap();
        let link = dir.path().join("linked");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let output = std::process::Command::new("cmd")
                .creation_flags(0x08000000) // CREATE_NO_WINDOW for the junction fixture.
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(&real)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &link).unwrap();
        for folder in [&link, &link.join("child")] {
            assert!(actual_folder(folder).unwrap_err().fatal);
            let mut session = Session::default();
            let id = session.choose_batch(1).unwrap();
            assert!(
                session
                    .finish_batch(&id, Some(folder), 1)
                    .err()
                    .unwrap()
                    .fatal
            );
        }
        let mut session = Session::default();
        let id = grant(&mut session, &real, 1);
        fs::remove_dir(real.join("child")).unwrap();
        fs::remove_dir(&real).unwrap();
        assert!(begin(&mut session, &id, "x.png").err().unwrap().fatal);
        assert!(fs::read_dir(&link).is_err());
    }
}
