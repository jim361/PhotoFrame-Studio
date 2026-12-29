#[path = "support/fixture_output.rs"]
mod fixture_output;

use std::{
    fs,
    io::ErrorKind,
    path::PathBuf,
    sync::{
        Barrier,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
};

use fixture_output::{fixture_dir, write_new};

struct TestDir(PathBuf);

impl TestDir {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        loop {
            let path = std::env::temp_dir().join(format!(
                "lightcraft-fixture-output-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("could not create {}: {error}", path.display()),
            }
        }
    }
}

#[test]
fn only_unset_or_absolute_output_dir_is_accepted() {
    assert_eq!(fixture_dir(None).unwrap(), None);
    let check_invalid = |value: &str| {
        assert_eq!(
            fixture_dir(Some(value.into())).unwrap_err().kind(),
            ErrorKind::InvalidInput,
            "{value:?}",
        );
    };
    for value in ["", "relative", "./fixtures"] {
        check_invalid(value);
    }
    #[cfg(windows)]
    for value in [r"C:fixtures", r"\fixtures"] {
        check_invalid(value);
    }
    let dir = TestDir::new();
    let requested = dir.0.join("new run");
    assert_eq!(
        fixture_dir(Some(requested.clone().into_os_string())).unwrap(),
        Some(requested.clone()),
    );
    assert!(!requested.exists());
}

#[test]
fn creates_new_file_and_rejects_even_identical_bytes() {
    let dir = TestDir::new();
    let path = dir.0.join("new run").join("fixture.bin");
    write_new(&path, b"fixture").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"fixture");
    assert_eq!(
        write_new(&path, b"fixture").unwrap_err().kind(),
        ErrorKind::AlreadyExists,
    );
    assert_eq!(fs::read(&path).unwrap(), b"fixture");
}

#[test]
fn parent_creation_error_is_reported_with_the_output_path() {
    let dir = TestDir::new();
    let parent = dir.0.join("blocked");
    fs::write(&parent, b"sentinel").unwrap();
    let path = parent.join("fixture.bin");
    let error = write_new(&path, b"fixture").unwrap_err();
    assert!(error.to_string().contains(&*path.to_string_lossy()));
    assert_eq!(fs::read(&parent).unwrap(), b"sentinel");
}

#[test]
fn middle_collision_is_reported_and_keeps_the_sentinel() {
    let dir = TestDir::new();
    let blocked = dir.0.join("blocked.bin");
    fs::write(&blocked, b"sentinel").unwrap();
    let error = ["first.bin", "blocked.bin", "last.bin"]
        .into_iter()
        .try_for_each(|name| write_new(&dir.0.join(name), b"new fixture"))
        .unwrap_err();
    assert_eq!(error.kind(), ErrorKind::AlreadyExists);
    assert!(error.to_string().contains(&*blocked.to_string_lossy()));
    assert_eq!(fs::read(dir.0.join("first.bin")).unwrap(), b"new fixture");
    assert_eq!(fs::read(&blocked).unwrap(), b"sentinel");
    assert!(!dir.0.join("last.bin").exists());
}

#[test]
fn concurrent_writers_to_one_path_have_exactly_one_winner() {
    let dir = TestDir::new();
    let path = dir.0.join("run").join("fixture.bin");
    let start = Barrier::new(8);
    let winner = thread::scope(|scope| {
        let threads: Vec<_> = (0..8u8)
            .map(|id| {
                let (start, path) = (&start, &path);
                scope.spawn(move || {
                    start.wait();
                    (id, write_new(path, &[id; 1024]))
                })
            })
            .collect();
        let mut winner = None;
        for writer in threads {
            let (id, result) = writer.join().unwrap();
            match result {
                Ok(()) => assert!(winner.replace(id).is_none(), "more than one writer won"),
                Err(error) => assert_eq!(error.kind(), ErrorKind::AlreadyExists, "{error}"),
            }
        }
        winner.expect("no writer succeeded")
    });
    assert_eq!(fs::read(&path).unwrap(), [winner; 1024]);
}

#[test]
fn separate_runs_can_use_the_same_filename_without_touching_existing_data() {
    let dir = TestDir::new();
    let old = dir.0.join("fixture.bin");
    fs::write(&old, b"sentinel").unwrap();
    let first = dir.0.join("run-a").join("fixture.bin");
    let second = dir.0.join("run-b").join("fixture.bin");
    write_new(&first, b"run a").unwrap();
    write_new(&second, b"run b").unwrap();
    assert_eq!(fs::read(&first).unwrap(), b"run a");
    assert_eq!(fs::read(&second).unwrap(), b"run b");
    assert_eq!(fs::read(&old).unwrap(), b"sentinel");
}
