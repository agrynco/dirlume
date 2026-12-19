use std::{
    collections::HashSet,
    fs, io,
    path::{Component, Path},
};

use serde::{Deserialize, Serialize};

use crate::{
    desktop::{blocking, message, Result},
    local,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    name: String,
    multiple: bool,
    #[serde(default)]
    mounted: bool,
    link_type: LinkType,
    target: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum LinkType {
    None,
    Junction,
    Symbolic,
}

#[derive(Default, Serialize)]
pub struct CreatedFolders {
    last: Option<String>,
    failure: Option<FailedFolder>,
}

#[derive(Serialize)]
struct FailedFolder {
    name: String,
    error: String,
}

#[tauri::command]
pub async fn create_folders(directory: String, request: Request) -> Result<CreatedFolders> {
    blocking(move || create_at(local::absolute(&directory).map_err(message)?, &request)).await
}

#[tauri::command]
pub async fn prepare_collection_folders(directory: String, paths: Vec<Vec<String>>) -> Result<()> {
    blocking(move || {
        create_collection_folders(local::absolute(&directory).map_err(message)?, paths)
    })
    .await
}

fn create_collection_folders(root: &Path, paths: Vec<Vec<String>>) -> Result<()> {
    let root = root.canonicalize().map_err(message)?;
    if !root.is_dir() {
        return Err("Choose a local destination folder.".to_owned());
    }
    for parts in paths {
        let mut path = root.clone();
        for name in parts {
            path.push(local::name_component(&name).map_err(message)?);
            if let Err(error) = fs::create_dir(&path) {
                if error.kind() != io::ErrorKind::AlreadyExists {
                    return Err(format!("{}: {error}", path.display()));
                }
                let metadata = fs::symlink_metadata(&path).map_err(message)?;
                if !metadata.is_dir() || local::is_link(&metadata) {
                    return Err(format!("{}: An item already exists.", path.display()));
                }
            }
        }
    }
    Ok(())
}

fn create_path(directory: &Path, input: &str, mounted: bool) -> Result<CreatedFolders> {
    let path = Path::new(input);
    let invalid = || "Enter a valid file or folder name.".to_owned();
    if (path.has_root() && (!path.is_absolute() || mounted))
        || input
            .split(std::path::is_separator)
            .any(|part| matches!(part, "." | ".."))
    {
        return Err(invalid());
    }
    let mut base = directory.to_path_buf();
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix)
                if matches!(
                    prefix.kind(),
                    std::path::Prefix::Disk(_) | std::path::Prefix::UNC(_, _)
                ) && path.is_absolute() =>
            {
                base = prefix.as_os_str().into();
            }
            Component::RootDir => base.push(component),
            Component::Normal(value) => {
                let name = value.to_str().ok_or_else(invalid)?;
                local::name_component(name).map_err(|error| format!("{name}: {error}"))?;
                parts.push(name);
            }
            _ => return Err(invalid()),
        }
    }
    let (leaf, parents) = parts.split_last().ok_or_else(invalid)?;
    let mut created = CreatedFolders::default();
    for name in parents {
        base.push(name);
        match fs::symlink_metadata(&base) {
            Ok(meta) if meta.is_dir() && !local::is_link(&meta) => continue,
            // Absolute local paths may include system aliases such as /var on macOS.
            Ok(meta) if path.is_absolute() && local::is_link(&meta) && base.is_dir() => continue,
            Ok(_) => return Err(format!("{}: An item already exists.", base.display())),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{}: {e}", base.display())),
        }
        fs::create_dir(&base).map_err(|e| format!("{}: {e}", base.display()))?;
    }
    base.push(leaf);
    if let Err(error) = fs::create_dir(&base) {
        created.failure = Some(FailedFolder {
            name: base.display().to_string(),
            error: message(error),
        });
    } else {
        created.last = Some(
            base.strip_prefix(directory)
                .ok()
                .and_then(|p| p.iter().next())
                .and_then(|n| n.to_str())
                .unwrap_or(leaf)
                .to_owned(),
        );
    }
    Ok(created)
}

fn create_at(directory: &Path, request: &Request) -> Result<CreatedFolders> {
    if !request.multiple
        && matches!(request.link_type, LinkType::None)
        && request.name.contains(std::path::is_separator)
    {
        return create_path(directory, &request.name, request.mounted);
    }
    let mut seen = HashSet::new();
    let names = parse_names(&request.name, request.multiple)?;
    let names = names
        .into_iter()
        .map(|name| {
            let component =
                local::name_component(name).map_err(|error| format!("{name}: {error}"))?;
            let key = if cfg!(windows) {
                name.to_lowercase()
            } else {
                name.to_owned()
            };
            if !seen.insert(key) {
                return Err("Folder names must be unique.".to_owned());
            }
            Ok((name, directory.join(component)))
        })
        .collect::<Result<Vec<_>>>()?;

    let target = match request.link_type {
        LinkType::None => None,
        LinkType::Junction if !cfg!(windows) => {
            return Err("Directory junctions are available on Windows.".to_owned())
        }
        LinkType::Junction | LinkType::Symbolic => {
            let path = Path::new(&request.target);
            if request.target.trim().is_empty()
                || (!path.is_absolute()
                    && (path.has_root()
                        || matches!(path.components().next(), Some(Component::Prefix(_)))))
            {
                return Err("Enter an absolute or relative folder path.".to_owned());
            }
            let target = directory.join(path).canonicalize().map_err(message)?;
            if !fs::metadata(&target).map_err(message)?.is_dir() {
                return Err("Choose a folder as the link target.".to_owned());
            }
            Some(target)
        }
    };

    let mut output = CreatedFolders::default();
    for (name, path) in names {
        let result = match &target {
            Some(target) => create_link(request.link_type, target, &path),
            None => fs::create_dir(path),
        };
        if let Err(error) = result {
            output.failure = Some(FailedFolder {
                name: name.to_owned(),
                error: message(error),
            });
            break;
        }
        output.last = Some(name.to_owned());
    }
    Ok(output)
}

fn parse_names(input: &str, multiple: bool) -> Result<Vec<&str>> {
    if !multiple {
        return Ok(vec![input]);
    }
    let malformed = || {
        "Separate folder names with commas or semicolons and put names with separators in double quotes.".to_owned()
    };
    let separators = [',', ';'];
    let mut remaining = input.trim();
    let mut names = Vec::new();
    loop {
        let (name, rest) = if let Some(quoted) = remaining.strip_prefix('"') {
            let (name, tail) = quoted.split_once('"').ok_or_else(malformed)?;
            (name, tail.trim_start())
        } else {
            let end = remaining.find(separators).unwrap_or(remaining.len());
            let name = remaining[..end].trim();
            if name.contains('"') {
                return Err(malformed());
            }
            (name, &remaining[end..])
        };
        if name.is_empty() {
            return Err(malformed());
        }
        names.push(name);
        if rest.is_empty() {
            return Ok(names);
        }
        remaining = rest
            .strip_prefix(separators)
            .ok_or_else(malformed)?
            .trim_start();
    }
}

fn create_link(link: LinkType, target: &Path, path: &Path) -> io::Result<()> {
    match link {
        #[cfg(windows)]
        LinkType::Junction => {
            let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
            // The staging name is private. Publishing it cannot replace a destination.
            let staging = tempfile::tempdir_in(directory)?;
            let junction = staging.path().join("junction");
            junction::create(target, &junction)?;
            let result = renamest::rename_exclusive(&junction, path);
            if result.is_err() {
                let _ = fs::remove_dir(junction);
            }
            result
        }
        #[cfg(windows)]
        LinkType::Symbolic => std::os::windows::fs::symlink_dir(target, path),
        #[cfg(unix)]
        LinkType::Symbolic => std::os::unix::fs::symlink(target, path),
        _ => Err(io::ErrorKind::Unsupported.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_new_folder_paths() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let first = create_path(root, "reports/2026/december", false).unwrap();
        assert_eq!(first.last.as_deref(), Some("reports"));
        let existing = root.join("reports/2026/file");
        fs::write(&existing, "keep").unwrap();
        let absolute = root.join("reports").join("2027").join("jan");
        create_path(
            &root.join("reports/2026"),
            absolute.to_str().unwrap(),
            false,
        )
        .unwrap();
        assert!(absolute.is_dir());
        assert!(create_path(root, "reports/2026/december", false)
            .unwrap()
            .failure
            .is_some());
        assert!(create_path(root, "reports/2026/file/child", false)
            .err()
            .unwrap()
            .contains("file"));
        assert_eq!(fs::read_to_string(existing).unwrap(), "keep");
        assert!(create_path(root, "bad/../escape", false).is_err());
        assert!(!root.join("bad").exists());
        assert!(create_path(root, absolute.to_str().unwrap(), true).is_err());
    }

    #[test]
    fn creates_nested_collection_folders_again_without_replacing_other_items() {
        let root = tempfile::tempdir().unwrap();
        let paths = vec![vec!["Delivery".into(), "Empty".into()]];
        create_collection_folders(root.path(), paths.clone()).unwrap();
        create_collection_folders(root.path(), paths).unwrap();
        let existing = root.path().join("Delivery").join("item.txt");
        fs::write(&existing, "keep").unwrap();
        assert!(root.path().join("Delivery").join("Empty").is_dir());
        assert!(create_collection_folders(
            root.path(),
            vec![vec!["Delivery".into(), "item.txt".into(), "Other".into()]],
        )
        .is_err());
        assert!(create_collection_folders(root.path(), vec![vec!["..".into()]]).is_err());
        assert_eq!(fs::read_to_string(existing).unwrap(), "keep");
    }

    #[test]
    fn parses_single_and_delimited_names_and_rejects_malformed_lists() {
        assert_eq!(parse_names("A,B", false).unwrap(), ["A,B"]);
        assert_eq!(
            parse_names(" A ; \"B,C\" ; \"D;E\", F ", true).unwrap(),
            ["A", "B,C", "D;E", "F"]
        );
        for bad in ["A;", "A,,B", "\"unfinished", "\"A\"B", "A,\"\""] {
            assert!(parse_names(bad, true).is_err(), "{bad}");
        }
    }

    #[test]
    fn validates_all_names_and_keeps_successes_on_a_filesystem_error() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::write(root.join("existing"), "original").unwrap();
        let mut request = Request {
            name: "duplicate; duplicate".to_owned(),
            multiple: true,
            mounted: false,
            link_type: LinkType::None,
            target: String::new(),
        };
        assert!(create_at(root, &request).is_err());
        assert!(!root.join("duplicate").exists());
        request.name = "first; existing; last".to_owned();
        let result = create_at(root, &request).unwrap();
        assert_eq!(result.last.as_deref(), Some("first"));
        assert_eq!(result.failure.unwrap().name, "existing");
        assert!(root.join("first").is_dir());
        assert!(!root.join("last").exists());
        assert_eq!(
            fs::read_to_string(root.join("existing")).unwrap(),
            "original"
        );
    }
}
