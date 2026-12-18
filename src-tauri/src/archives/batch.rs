use super::*;
use std::collections::{BTreeSet, HashSet};

#[derive(serde::Deserialize)]
pub(crate) struct Selection {
    archive: u32,
    segments: Vec<String>,
}

// Owned by the transfer, including retries. The first non-skipped download
// prepares the selection, and finishing the transfer drops the private files.
#[derive(Default)]
pub(crate) struct Batch {
    roots: BTreeSet<Vec<String>>,
    reusable: bool,
    cache: Mutex<Option<Cache>>,
    #[cfg(test)]
    passes: AtomicU32,
}

struct Cache {
    epoch: Uuid,
    staged: Option<tempfile::TempDir>,
    files: HashSet<Vec<String>>,
}

impl Batch {
    pub(crate) fn group(items: Vec<Selection>, reusable: bool) -> HashMap<u32, Self> {
        let mut batches = HashMap::<u32, Self>::new();
        for item in items {
            if !item.segments.is_empty() {
                let batch = batches.entry(item.archive).or_default();
                batch.reusable = reusable;
                batch.roots.insert(item.segments);
            }
        }
        batches
    }

    fn prepare(
        &self,
        archive: &Archive,
        progress: &mut impl FnMut(u64) -> Result<()>,
    ) -> Result<Cache> {
        let mut cache = Cache {
            epoch: archive.content_epoch,
            staged: None,
            files: HashSet::new(),
        };
        // Keep streaming through stdout if the source contains ambiguous or unsafe names.
        if archive.index.omitted != 0 || archive.index.members.values().any(|m| m.link) {
            return Ok(cache);
        }
        let mut names = Vec::new();
        let mut folded = HashSet::new();
        for (scanned, (path, member)) in archive.index.members.iter().enumerate() {
            if scanned.is_multiple_of(512) {
                progress(0)?;
            }
            if member.directory || !(1..=path.len()).any(|n| self.roots.contains(&path[..n])) {
                continue;
            }
            let Some(raw) = &member.raw else { continue };
            if !folded.insert(raw.to_lowercase())
                || raw.contains(':')
                || (!cfg!(windows) && raw.contains('\\'))
            {
                return Ok(cache);
            }
            names.push(raw);
            cache.files.insert(path.clone());
        }
        if names.len() < 2 {
            return Ok(cache);
        }
        progress(0)?;
        let workspace = local::staging_directory(&std::env::temp_dir()).map_err(message)?;
        let list = archive_engine::list_file(workspace.path(), names)?;
        let staged = local::staging_directory(&std::env::temp_dir()).map_err(message)?;
        let mut command = archive.engine.command("x");
        command
            .args(["-spd", "-ssc", "-aos", "-bso2", "-bse2", "-bsp0"])
            .arg(archive_engine::at("-o", staged.path()))
            .arg(archive_engine::at("-i@", &list));
        archive_args(&mut command, &archive.path);
        #[cfg(test)]
        self.passes.fetch_add(1, Ordering::Relaxed);
        archive_engine::run(
            &mut command,
            archive.password.as_deref(),
            io::sink(),
            |_| progress(0).map_err(io::Error::other),
        )?
        .checked(false)?;
        archive.verify()?;
        // Verify the entire pass before allowing the transfer to publish any file.
        let mut pending = vec![(staged.path().to_owned(), Vec::<String>::new())];
        let mut seen = 0usize;
        while let Some((directory, parent)) = pending.pop() {
            for child in fs::read_dir(directory).map_err(message)? {
                let child = child.map_err(message)?;
                let mut path = parent.clone();
                path.push(
                    child
                        .file_name()
                        .into_string()
                        .map_err(|_| "Invalid extracted name.")?,
                );
                let meta = fs::symlink_metadata(child.path()).map_err(message)?;
                let member = archive
                    .index
                    .members
                    .get(&path)
                    .ok_or("Unexpected archive output.")?;
                if local::is_link(&meta) || member.directory != meta.is_dir() {
                    return Err("Unexpected link or type in archive output.".into());
                }
                if meta.is_dir() {
                    pending.push((child.path(), path));
                } else if meta.is_file() && cache.files.contains(&path) && member.size == meta.len()
                {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        // Do not publish executable or privileged mode bits from the archive.
                        fs::set_permissions(child.path(), fs::Permissions::from_mode(0o600))
                            .map_err(message)?;
                    }
                    seen += 1;
                    if seen.is_multiple_of(256) {
                        progress(0)?;
                    }
                } else {
                    return Err("Unexpected archive output or file size.".into());
                }
            }
        }
        if seen != cache.files.len() {
            return Err("Some selected archive entries were not extracted.".into());
        }
        cache.staged = Some(staged);
        Ok(cache)
    }

    pub(super) fn stage(
        &self,
        archive: &Archive,
        path: &[String],
        target: &Path,
        progress: &mut impl FnMut(u64) -> Result<()>,
    ) -> Result<Option<fs::File>> {
        let mut slot = self.cache.lock().map_err(message)?;
        if slot
            .as_ref()
            .is_none_or(|cache| cache.epoch != archive.content_epoch)
        {
            *slot = Some(self.prepare(archive, progress)?);
        }
        let cache = slot.as_mut().unwrap();
        let Some(staged) = &cache.staged else {
            return Ok(None);
        };
        if !cache.files.contains(path) {
            return Ok(None);
        }
        let source_path = staged.path().join(path.iter().collect::<PathBuf>());
        // Only the private transfer workspace receives the link. Drop the old
        // name before publication so unrelated targets can never alias.
        if let Ok(file) = fs::OpenOptions::new().write(true).open(&source_path) {
            if !self.reusable && fs::hard_link(&source_path, target).is_ok() {
                fs::remove_file(&source_path).map_err(message)?;
                cache.files.remove(path);
                progress(file.metadata().map_err(message)?.len())?;
                archive.verify()?;
                return Ok(Some(file));
            }
        }
        let mut source = fs::File::open(source_path).map_err(message)?;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .map_err(message)?;
        let mut buffer = vec![0; 128 * 1024];
        let mut bytes = 0;
        loop {
            let n = source.read(&mut buffer).map_err(message)?;
            if n == 0 {
                break;
            }
            file.write_all(&buffer[..n]).map_err(message)?;
            bytes += n as u64;
            progress(bytes)?;
        }
        archive.verify()?;
        Ok(Some(file))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_transfer::Policy;
    use std::time::Instant;

    fn options() -> Options {
        Options {
            moving: false,
            policy: Policy::Skip,
            ask_read_only: false,
            copy: Default::default(),
        }
    }
    fn batch(names: &[&str]) -> Batch {
        Batch::group(
            names
                .iter()
                .map(|s| Selection {
                    archive: 1,
                    segments: vec![s.to_string()],
                })
                .collect(),
            false,
        )
        .remove(&1)
        .unwrap()
    }
    fn create(root: &Path, kind: &str, flags: &[&str], password: Option<&str>) -> Archive {
        let engine = Engine::find().unwrap();
        let path = root.join(format!("source.{kind}"));
        if kind == "rar" {
            // Stored RAR4 records for a, tree/note.txt, z and skip. 7-Zip cannot create RAR.
            use base64::Engine as _;
            fs::write(&path, base64::engine::general_purpose::STANDARD.decode("UmFyIRoHAM+QcwAADQAAAAAAAAACynQAgCEABQAAAAUAAAACV+5xkgAAIVAUMAEAIAAAAGFmaXJzdKcWdACALQAGAAAABgAAAALpwsmqAAAhUBQwDQAgAAAAdHJlZVxub3RlLnR4dG5lc3RlZBrEdACAIQAAAAAAAAAAAAIAAAAAAAAhUBQwAQAgAAAAemlmdACAJAAHAAAABwAAAAIuJyolAAAhUBQwBAAgAAAAc2tpcG9taXR0ZWQEsHsAAAcA").unwrap()).unwrap();
            return Archive::open(engine, path, None).unwrap();
        }
        let mut command = engine.command("a");
        command.current_dir(root.join("input")).args(flags);
        archive_args(&mut command, &path).arg(".");
        archive_engine::run(&mut command, password, io::sink(), |_| Ok(()))
            .unwrap()
            .checked(false)
            .unwrap();
        let path = if flags.iter().any(|s| s.starts_with("-v")) {
            path.with_extension(format!("{kind}.001"))
        } else {
            path
        };
        Archive::open(engine, path, password.map(str::to_owned)).unwrap()
    }
    fn copy(archive: &Archive, batch: Option<&Batch>, name: &str, target: &Path) -> Result<bool> {
        archive.copy_to(
            batch,
            &[name.to_owned()],
            target,
            &options(),
            |_, _, _| Ok(()),
            |_| panic!("unexpected conflict"),
            |_, _| {},
        )
    }

    #[test]
    fn one_pass_across_top_level_files_and_subtrees() {
        if std::env::var("DIRLUME_VERIFY_ARCHIVES").as_deref() != Ok("1") {
            return;
        }
        for (kind, flags, password) in [
            ("zip", &[][..], None),
            ("tar", &[][..], None),
            ("rar", &[][..], None),
            ("7z", &["-ms=on"][..], None),
            ("7z", &["-p", "-mhe=on"][..], Some("fixture")),
            ("7z", &["-v128b"][..], None),
        ] {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path();
            let input = root.join("input");
            fs::create_dir_all(input.join("tree/empty")).unwrap();
            fs::write(input.join("tree/note.txt"), "nested").unwrap();
            fs::write(input.join("a"), "first").unwrap();
            fs::write(input.join("z"), "").unwrap();
            fs::write(input.join("skip"), "omitted").unwrap();
            let archive = create(root, kind, flags, password);
            let selected = batch(&["tree", "a", "z"]);
            for name in ["a", "tree", "z"] {
                assert!(copy(&archive, Some(&selected), name, &root.join(name)).unwrap());
            }
            assert_eq!(selected.passes.load(Ordering::Relaxed), 1);
            assert_eq!(fs::read(root.join("a")).unwrap(), b"first");
            assert_eq!(fs::read(root.join("tree/note.txt")).unwrap(), b"nested");
            if kind != "rar" {
                assert!(root.join("tree/empty").is_dir());
            }
            assert_eq!(fs::metadata(root.join("z")).unwrap().len(), 0);
            let staged = selected
                .cache
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .staged
                .as_ref()
                .unwrap()
                .path()
                .to_owned();
            assert!(!staged.join("skip").exists());
            drop(selected);
            assert!(!staged.exists());
            let all = batch(&["tree", "a", "z", "skip"]);
            let output = root.join("all");
            fs::create_dir(&output).unwrap();
            for name in ["tree", "a", "z", "skip"] {
                assert!(copy(&archive, Some(&all), name, &output.join(name)).unwrap());
            }
            assert_eq!(all.passes.load(Ordering::Relaxed), 1);
            assert_eq!(fs::read(output.join("skip")).unwrap(), b"omitted");
        }
    }

    #[test]
    #[ignore = "Timing comparison for the F5 archive transfer path"]
    fn benchmark_archive_f5() {
        for kind in ["zip", "7z"] {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path();
            let input = root.join("input/items");
            fs::create_dir_all(&input).unwrap();
            for i in 0..1000 {
                fs::write(input.join(format!("item-{i}.txt")), [i as u8; 1024]).unwrap();
            }
            let archive = create(
                root,
                kind,
                if kind == "7z" { &["-ms=on"] } else { &[] },
                None,
            );
            let selected = batch(&["items"]);
            for (label, selection) in [("batch", Some(&selected)), ("bulk", None), ("before", None)]
            {
                let start = Instant::now();
                let out = root.join(label);
                if label == "bulk" {
                    let mut command = archive.engine.command("x");
                    command.arg(archive_engine::at("-o", &out));
                    archive_args(&mut command, &archive.path);
                    archive_engine::run(&mut command, None, io::sink(), |_| Ok(()))
                        .unwrap()
                        .checked(false)
                        .unwrap();
                } else {
                    assert!(copy(&archive, selection, "items", &out).unwrap());
                }
                println!("{kind} {label} {:?}", start.elapsed());
                assert_eq!(
                    fs::read_dir(if label == "bulk" {
                        out.join("items")
                    } else {
                        out
                    })
                    .unwrap()
                    .count(),
                    1000
                );
            }
            assert_eq!(selected.passes.load(Ordering::Relaxed), 1);
        }
    }
    #[test]
    fn unsafe_or_ambiguous_indexes_never_start_batch_extraction() {
        if std::env::var("DIRLUME_VERIFY_ARCHIVES").as_deref() != Ok("1") {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("input")).unwrap();
        fs::write(root.join("input/a"), "a").unwrap();
        fs::write(root.join("input/b"), "b").unwrap();
        let mut archive = create(root, "zip", &[], None);
        for unsafe_record in [
            "Path = ../outside",
            "Path = a",
            "Path = link\nSymbolic Link = ../outside",
            "Path = link\nHard Link = a",
            "Path = A",
        ] {
            archive.index=parse_index(&format!("Type = zip\n----------\nPath = a\nSize = 1\n\nPath = b\nSize = 1\n\n{unsafe_record}\nSize = 1\n")).unwrap();
            let selected = batch(&["a", "b", "A"]);
            assert!(selected
                .prepare(&archive, &mut |_| Ok(()))
                .unwrap()
                .staged
                .is_none());
            assert_eq!(selected.passes.load(Ordering::Relaxed), 0);
        }
    }

    #[test]
    fn failed_batches_do_not_replace_existing_files() {
        if std::env::var("DIRLUME_VERIFY_ARCHIVES").as_deref() != Ok("1") {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let input = root.join("input");
        fs::create_dir(&input).unwrap();
        fs::write(input.join("a"), "new contents").unwrap();
        fs::write(input.join("b"), "other").unwrap();
        let archive = create(root, "zip", &["-mx=0"], None);
        let target = root.join("a");
        fs::write(&target, "existing").unwrap();
        let selected = batch(&["a", "b"]);
        assert!(!copy(&archive, Some(&selected), "a", &target).unwrap());
        assert_eq!(selected.passes.load(Ordering::Relaxed), 0);
        let overwrite = Options {
            policy: Policy::Overwrite,
            ..options()
        };
        let mut ticks = 0;
        let cancelled = archive.copy_to(
            Some(&selected),
            &["a".into()],
            &target,
            &overwrite,
            |_, _, _| {
                ticks += 1;
                if ticks >= 4 {
                    Err(io::Error::other("Cancelled"))
                } else {
                    Ok(())
                }
            },
            |_| panic!(),
            |_, _| panic!(),
        );
        assert!(cancelled.is_err());
        assert!(selected.cache.lock().unwrap().is_none());
        let mut data = fs::read(&archive.path).unwrap();
        let pos = data.windows(12).position(|w| w == b"new contents").unwrap();
        data[pos] ^= 1;
        fs::write(&archive.path, data).unwrap();
        let broken = Archive::open(archive.engine, archive.path, None).unwrap();
        assert!(broken
            .copy_to(
                Some(&selected),
                &["a".into()],
                &target,
                &overwrite,
                |_, _, _| Ok(()),
                |_| panic!(),
                |_, _| panic!()
            )
            .is_err());
        assert_eq!(fs::read(target).unwrap(), b"existing");
        assert!(selected.cache.lock().unwrap().is_none());
    }

    #[test]
    fn move_keeps_skipped_members_and_reuses_survivors() {
        if std::env::var("DIRLUME_VERIFY_ARCHIVES").as_deref() != Ok("1") {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("input")).unwrap();
        for file in ["a", "b", "c"] {
            fs::write(root.join("input").join(file), file).unwrap();
        }
        fs::write(root.join("b"), "existing").unwrap();
        let mut archive = create(root, "zip", &[], None);
        let selected = batch(&["a", "b", "c"]);
        for file in ["a", "b", "c"] {
            let result = archive
                .move_to(
                    Some(&selected),
                    &[file.to_owned()],
                    &root.join(file),
                    &Options {
                        moving: true,
                        ..options()
                    },
                    |_, _, _| Ok(()),
                    |_| panic!(),
                    |_, _| {},
                )
                .unwrap();
            assert_eq!(matches!(result, MoveOutcome::Skipped), file == "b");
            assert_eq!(archive.file(&[file.to_owned()]).is_ok(), file == "b");
            assert_eq!(
                fs::read_to_string(root.join(file)).unwrap(),
                if file == "b" { "existing" } else { file }
            );
        }
        assert_eq!(selected.passes.load(Ordering::Relaxed), 1);
    }

    #[test]
    #[ignore = "Large file throughput on the local machine"]
    fn benchmark_large_archive() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let input = root.join("input/items");
        fs::create_dir_all(&input).unwrap();
        for name in ["one", "two"] {
            fs::File::create(input.join(name))
                .unwrap()
                .set_len(64 * 1024 * 1024)
                .unwrap();
        }
        let archive = create(root, "zip", &["-mx=0"], None);
        let selected = batch(&["items"]);
        for (label, selection) in [("before", None), ("batch", Some(&selected))] {
            let start = Instant::now();
            assert!(copy(&archive, selection, "items", &root.join(label)).unwrap());
            println!("128 MiB {label} {:?}", start.elapsed());
            for name in ["one", "two"] {
                assert_eq!(
                    fs::metadata(root.join(label).join(name)).unwrap().len(),
                    64 * 1024 * 1024
                );
            }
        }
    }
}
