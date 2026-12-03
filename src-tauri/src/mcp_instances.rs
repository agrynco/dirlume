use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tempfile::{NamedTempFile, TempDir};

const PREFIX: &str = "instance-";
const LIVE: &str = "live";
const RECORD: &str = "connection.json";

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Endpoint {
    pub(crate) port: u16,
    pub(crate) token: String,
    pub(crate) certificate: String,
}

#[derive(Deserialize, Serialize)]
struct Record {
    active: u128,
    endpoint: Option<Endpoint>,
}

pub(crate) struct Registration {
    _live: File,
    directory: TempDir,
    record: Record,
}

pub(crate) struct Instance {
    path: PathBuf,
    record: Record,
}

pub(crate) fn directory() -> io::Result<PathBuf> {
    #[cfg(feature = "ui-automation")]
    if let Some(root) = std::env::var_os("DIRLUME_TEST_MCP_INSTANCES") {
        return private_directory(PathBuf::from(root));
    }
    let base = dirs::data_local_dir()
        .ok_or_else(|| io::Error::other("The local Dirlume data directory is unavailable."))?
        .join("io.github.agrynco.dirlume");
    fs::create_dir_all(&base)?;
    private_directory(base.join("mcp-instances"))
}

fn private_directory(path: PathBuf) -> io::Result<PathBuf> {
    #[cfg(unix)]
    let created = {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&path)
    };
    #[cfg(not(unix))]
    let created = fs::create_dir(&path);
    match created {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let metadata = fs::symlink_metadata(&path)?;
    if !metadata.is_dir() {
        return Err(io::Error::other("The MCP instance directory is invalid."));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
            return Err(io::Error::other(
                "The MCP instance directory must be private.",
            ));
        }
    }
    Ok(path)
}

pub(crate) fn launch_lock(root: &Path) -> io::Result<File> {
    File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("launch-lock"))
}

impl Registration {
    pub(crate) fn new(root: &Path) -> io::Result<Self> {
        let directory = tempfile::Builder::new().prefix(PREFIX).tempdir_in(root)?;
        let live = File::options()
            .create_new(true)
            .read(true)
            .write(true)
            .open(directory.path().join(LIVE))?;
        live.lock()?;
        let registration = Self {
            _live: live,
            directory,
            record: Record {
                active: 0,
                endpoint: None,
            },
        };
        registration.publish()?;
        Ok(registration)
    }

    pub(crate) fn focus(&mut self) -> io::Result<()> {
        self.record.active = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        self.publish()
    }

    pub(crate) fn ready(&mut self, endpoint: Endpoint) -> io::Result<()> {
        self.record.endpoint = Some(endpoint);
        if let Err(error) = self.publish() {
            self.record.endpoint = None;
            return Err(error);
        }
        Ok(())
    }

    fn publish(&self) -> io::Result<()> {
        let mut file = NamedTempFile::new_in(self.directory.path())?;
        serde_json::to_writer(&mut file, &self.record)?;
        file.flush()?;
        file.persist(self.directory.path().join(RECORD))?;
        Ok(())
    }
}

impl Instance {
    pub(crate) fn is_running(&self) -> bool {
        is_running(&self.path)
    }

    pub(crate) fn endpoint(&self) -> Option<&Endpoint> {
        self.record.endpoint.as_ref()
    }
}

fn is_running(path: &Path) -> bool {
    let Ok(file) = File::options().read(true).write(true).open(path.join(LIVE)) else {
        return false;
    };
    matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock))
}

pub(crate) fn latest(root: &Path) -> io::Result<Option<Instance>> {
    let mut instances = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_name().to_string_lossy().starts_with(PREFIX) || !entry.file_type()?.is_dir()
        {
            continue;
        }
        let path = entry.path();
        if !is_running(&path) {
            continue;
        }
        let record = match File::open(path.join(RECORD)) {
            Ok(file) => serde_json::from_reader(file)?,
            // Registration acquires its lock immediately before publishing the first record.
            Err(error) if error.kind() == io::ErrorKind::NotFound => Record {
                active: 0,
                endpoint: None,
            },
            Err(error) => return Err(error),
        };
        instances.push(Instance { path, record });
    }
    Ok(instances.into_iter().max_by(|a, b| {
        (a.record.active, a.record.endpoint.is_some(), &a.path).cmp(&(
            b.record.active,
            b.record.endpoint.is_some(),
            &b.path,
        ))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_the_last_focused_live_instance() {
        let root = tempfile::tempdir().unwrap();
        let mut first = Registration::new(root.path()).unwrap();
        let mut second = Registration::new(root.path()).unwrap();
        assert!(latest(root.path()).unwrap().unwrap().endpoint().is_none());

        first.ready(endpoint(1234)).unwrap();
        second.ready(endpoint(4321)).unwrap();
        first.focus().unwrap();
        assert_eq!(port(root.path()), 1234);
        second.focus().unwrap();
        assert_eq!(port(root.path()), 4321);
        let pinned = latest(root.path()).unwrap().unwrap();
        drop(second);
        assert!(!pinned.is_running());
        assert_eq!(port(root.path()), 1234);
    }

    fn endpoint(port: u16) -> Endpoint {
        Endpoint {
            port,
            token: String::new(),
            certificate: String::new(),
        }
    }

    fn port(path: &Path) -> u16 {
        latest(path).unwrap().unwrap().endpoint().unwrap().port
    }
}
