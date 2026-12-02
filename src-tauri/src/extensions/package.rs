use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

use ring::{digest, signature};
use serde::{Deserialize, Serialize};

const MANIFEST: &str = "manifest.json";
const SIGNATURE: &str = "manifest.sig";
const MANIFEST_LIMIT: u64 = 1024 * 1024;
const PROTOCOL_VERSION: u16 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Manifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub os: String,
    pub arch: String,
    pub protocol_versions: Vec<u16>,
    pub executable: String,
    pub payloads: BTreeMap<String, String>,
    pub sources: Vec<Source>,
    #[serde(default)]
    pub viewers: Vec<Viewer>,
    pub help: Vec<Help>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub can_add_connection: bool,
    pub help: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewer {
    pub id: String,
    pub name: String,
    pub source: String,
    pub node_kind: Option<String>,
    pub mime_type: Option<String>,
    pub help: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Help {
    pub id: String,
    pub title: String,
    pub documents: BTreeMap<String, String>,
}

#[derive(Clone)]
pub(super) struct Package {
    pub manifest: Manifest,
    root: PathBuf,
}

#[derive(Debug)]
pub(super) enum Error {
    Io(io::Error),
    Manifest,
    Signature,
    Incompatible,
    Path(String),
    Unexpected(String),
    Payload(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(
                f,
                "Could not read the extension package ({:?}).",
                error.kind()
            ),
            Self::Manifest => f.write_str("The extension manifest is invalid."),
            Self::Signature => f.write_str("The extension signature could not be verified."),
            Self::Incompatible => {
                f.write_str("The extension does not support this platform or protocol.")
            }
            Self::Path(path) => write!(f, "The extension package path {path:?} is unsafe."),
            Self::Unexpected(path) => write!(
                f,
                "The extension package contains an unsigned file {path:?}."
            ),
            Self::Payload(path) => write!(
                f,
                "The extension file {path:?} does not match its signed digest."
            ),
        }
    }
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.as_bytes()[0].is_ascii_lowercase()
        && id.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_')
        })
}

fn relative_path(path: &str) -> Result<PathBuf, Error> {
    let mut relative = PathBuf::new();
    for part in path.split('/') {
        if part.is_empty()
            || matches!(part, "." | "..")
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|ch| ch.is_control() || "\\:<>|\"?*".contains(ch))
        {
            return Err(Error::Path(path.into()));
        }
        relative.push(part);
    }
    Ok(relative)
}

fn verified_path(root: &Path, path: &str) -> Result<PathBuf, Error> {
    let mut resolved = root.to_owned();
    for part in relative_path(path)?.components() {
        resolved.push(part);
        if crate::local::is_link(&fs::symlink_metadata(&resolved)?) {
            return Err(Error::Path(path.into()));
        }
    }
    let resolved = fs::canonicalize(resolved)?;
    if !resolved.starts_with(root) || !resolved.is_file() {
        return Err(Error::Path(path.into()));
    }
    Ok(resolved)
}

fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>, Error> {
    let mut bytes = Vec::new();
    File::open(path)?.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(Error::Manifest);
    }
    Ok(bytes)
}

fn file_digest(path: &Path) -> Result<digest::Digest, Error> {
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut file = File::open(path)?;
    let mut buffer = [0; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            return Ok(hash.finish());
        }
        hash.update(&buffer[..count]);
    }
}

fn verify_payload(root: &Path, path: &str, digest: &str) -> Result<PathBuf, Error> {
    let resolved = verified_path(root, path)?;
    let actual = file_digest(&resolved)?;
    let actual = actual
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if !actual.eq_ignore_ascii_case(digest) {
        return Err(Error::Payload(path.into()));
    }
    Ok(resolved)
}

fn validate_registrations(manifest: &Manifest, expected_id: &str) -> Result<(), Error> {
    let valid_label = |label: &str| !label.trim().is_empty() && label.len() <= 160;
    if manifest.id != expected_id
        || !valid_id(&manifest.id)
        || !valid_label(&manifest.name)
        || semver::Version::parse(&manifest.version).is_err()
        || manifest.sources.is_empty()
        || !manifest.payloads.contains_key(&manifest.executable)
        || manifest.payloads.contains_key(MANIFEST)
        || manifest.payloads.contains_key(SIGNATURE)
    {
        return Err(Error::Manifest);
    }
    if manifest.os != std::env::consts::OS
        || manifest.arch != std::env::consts::ARCH
        || !manifest.protocol_versions.contains(&PROTOCOL_VERSION)
    {
        return Err(Error::Incompatible);
    }
    let mut help = BTreeSet::new();
    for topic in &manifest.help {
        if !valid_id(&topic.id)
            || !help.insert(topic.id.as_str())
            || !valid_label(&topic.title)
            || !topic.documents.contains_key("en")
            || !topic
                .documents
                .values()
                .all(|path| manifest.payloads.contains_key(path))
        {
            return Err(Error::Manifest);
        }
    }
    let help_exists = |topic: Option<&str>| topic.is_none_or(|id| help.contains(id));
    if help.is_empty() {
        return Err(Error::Manifest);
    }
    let mut sources = BTreeSet::new();
    for source in &manifest.sources {
        if !valid_id(&source.id)
            || !sources.insert(source.id.as_str())
            || !valid_label(&source.name)
            || !help_exists(source.help.as_deref())
        {
            return Err(Error::Manifest);
        }
    }
    let mut viewers = BTreeSet::new();
    for viewer in &manifest.viewers {
        if !valid_id(&viewer.id)
            || !viewers.insert(viewer.id.as_str())
            || !valid_label(&viewer.name)
            || !sources.contains(viewer.source.as_str())
            || !help_exists(viewer.help.as_deref())
            || !matches!(viewer.node_kind.as_deref(), None | Some("file" | "folder"))
            || (viewer.node_kind.is_none() && viewer.mime_type.is_none())
        {
            return Err(Error::Manifest);
        }
    }
    Ok(())
}

fn verify_tree(root: &Path, payloads: &BTreeMap<String, String>) -> Result<(), Error> {
    let mut directories = vec![root.to_owned()];
    while let Some(directory) = directories.pop() {
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let path = entry.path();
            let relative = path.strip_prefix(root).map_err(|_| Error::Manifest)?;
            let name = relative
                .iter()
                .map(|part| part.to_str().ok_or(Error::Manifest))
                .collect::<Result<Vec<_>, _>>()?
                .join("/");
            relative_path(&name)?;
            let metadata = fs::symlink_metadata(&path)?;
            let kind = metadata.file_type();
            if crate::local::is_link(&metadata) {
                return Err(Error::Path(name));
            }
            if kind.is_dir() {
                if !fs::canonicalize(&path)?.starts_with(root) {
                    return Err(Error::Path(name));
                }
                directories.push(path);
            } else if !kind.is_file()
                || !matches!(name.as_str(), MANIFEST | SIGNATURE) && !payloads.contains_key(&name)
            {
                return Err(Error::Unexpected(name));
            }
        }
    }
    Ok(())
}

impl Package {
    pub(super) fn open(root: &Path, id: &str, key: &[u8; 32]) -> Result<Self, Error> {
        if !valid_id(id) || crate::local::is_link(&fs::symlink_metadata(root)?) {
            return Err(Error::Path(id.into()));
        }
        let root = fs::canonicalize(root)?;
        let bytes = read_limited(&verified_path(&root, MANIFEST)?, MANIFEST_LIMIT)?;
        let signed = read_limited(&verified_path(&root, SIGNATURE)?, 64)?;
        signature::UnparsedPublicKey::new(&signature::ED25519, key)
            .verify(&bytes, &signed)
            .map_err(|_| Error::Signature)?;
        let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| Error::Manifest)?;
        validate_registrations(&manifest, id)?;
        verify_tree(&root, &manifest.payloads)?;
        for (path, digest) in &manifest.payloads {
            verify_payload(&root, path, digest)?;
        }
        Ok(Self { manifest, root })
    }

    pub(super) fn executable(&self) -> Result<PathBuf, Error> {
        verify_tree(&self.root, &self.manifest.payloads)?;
        for (path, digest) in &self.manifest.payloads {
            verify_payload(&self.root, path, digest)?;
        }
        let path = &self.manifest.executable;
        verified_path(&self.root, path)
    }

    pub(super) fn help_text(&self, path: &str) -> Result<String, Error> {
        let digest = self.manifest.payloads.get(path).ok_or(Error::Manifest)?;
        let path = verify_payload(&self.root, path, digest)?;
        String::from_utf8(read_limited(&path, MANIFEST_LIMIT)?).map_err(|_| Error::Manifest)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use ring::{rand::SystemRandom, signature::KeyPair};

    pub(crate) struct Fixture {
        _temp: tempfile::TempDir,
        root: PathBuf,
        manifest: Manifest,
        key: signature::Ed25519KeyPair,
    }

    impl Fixture {
        pub(crate) fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path().join("example");
            fs::create_dir_all(root.join("help")).unwrap();
            fs::write(root.join("worker"), b"worker payload").unwrap();
            fs::write(root.join("help/en.md"), b"# Example extension").unwrap();
            let payloads = ["worker", "help/en.md"]
                .map(|name| {
                    let hash = file_digest(&root.join(name)).unwrap();
                    (
                        name.into(),
                        hash.as_ref()
                            .iter()
                            .map(|byte| format!("{byte:02x}"))
                            .collect(),
                    )
                })
                .into_iter()
                .collect();
            let manifest = Manifest {
                id: "example".into(),
                name: "Example extension".into(),
                version: "1.2.3".into(),
                os: std::env::consts::OS.into(),
                arch: std::env::consts::ARCH.into(),
                protocol_versions: vec![1],
                executable: "worker".into(),
                payloads,
                sources: vec![Source {
                    id: "source".into(),
                    name: "Example source".into(),
                    can_add_connection: false,
                    help: Some("overview".into()),
                }],
                viewers: Vec::new(),
                help: vec![Help {
                    id: "overview".into(),
                    title: "Overview".into(),
                    documents: BTreeMap::from([("en".into(), "help/en.md".into())]),
                }],
            };
            let secret = signature::Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
            let key = signature::Ed25519KeyPair::from_pkcs8(secret.as_ref()).unwrap();
            let fixture = Self {
                _temp: temp,
                root,
                manifest,
                key,
            };
            fixture.sign_manifest();
            fixture
        }

        fn sign_manifest(&self) {
            let bytes = serde_json::to_vec(&self.manifest).unwrap();
            fs::write(self.root.join(MANIFEST), &bytes).unwrap();
            fs::write(self.root.join(SIGNATURE), self.key.sign(&bytes).as_ref()).unwrap();
        }

        pub(in crate::extensions) fn open(&self) -> Result<Package, Error> {
            Package::open(
                &self.root,
                "example",
                self.key.public_key().as_ref().try_into().unwrap(),
            )
        }

        pub(crate) fn compile_worker(&mut self) {
            let executable = if cfg!(windows) {
                "worker.exe"
            } else {
                "worker"
            };
            let target = self.root.join(executable);
            let build = self._temp.path().join(executable);
            let source =
                Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/extension_worker.rs");
            assert!(std::process::Command::new("rustc")
                .args(["--edition=2021", "--crate-name", "dirlume_test_extension"])
                .arg(source)
                .arg("-o")
                .arg(&build)
                .status()
                .unwrap()
                .success());
            fs::copy(build, &target).unwrap();
            if cfg!(windows) {
                fs::remove_file(self.root.join("worker")).unwrap();
            }
            self.manifest.executable = executable.into();
            self.manifest.payloads.remove("worker");
            let hash = file_digest(&target).unwrap();
            self.manifest.payloads.insert(
                executable.into(),
                hash.as_ref()
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect(),
            );
            self.sign_manifest();
        }
    }

    #[test]
    fn discovers_signed_data_and_rechecks_the_executable() {
        let fixture = Fixture::new();
        let package = fixture.open().unwrap();
        assert_eq!(package.manifest.sources[0].name, "Example source");
        assert_eq!(
            package.help_text("help/en.md").unwrap(),
            "# Example extension"
        );
        assert!(package.executable().unwrap().ends_with("worker"));
        fs::write(fixture.root.join("worker"), b"changed").unwrap();
        assert!(matches!(package.executable(), Err(Error::Payload(_))));
        assert!(matches!(fixture.open(), Err(Error::Payload(_))));
    }

    #[test]
    fn rejects_a_modified_manifest_and_an_incompatible_signed_target() {
        let mut fixture = Fixture::new();
        let path = fixture.root.join(MANIFEST);
        let mut bytes = fs::read(&path).unwrap();
        bytes.push(b' ');
        fs::write(path, bytes).unwrap();
        assert!(matches!(fixture.open(), Err(Error::Signature)));
        fixture.manifest.arch = "unsupported".into();
        fixture.sign_manifest();
        assert!(matches!(fixture.open(), Err(Error::Incompatible)));
    }

    #[test]
    fn denies_unsigned_files_and_paths_outside_the_package() {
        let mut fixture = Fixture::new();
        let extra = fixture.root.join("unsigned-library");
        fs::write(&extra, b"unsigned").unwrap();
        assert!(matches!(fixture.open(), Err(Error::Unexpected(_))));
        fs::remove_file(extra).unwrap();
        fixture
            .manifest
            .payloads
            .insert("../worker".into(), "not a digest".into());
        fixture.sign_manifest();
        assert!(matches!(fixture.open(), Err(Error::Path(_))));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_signed_path_replaced_with_a_symlink() {
        let fixture = Fixture::new();
        let outside = fixture._temp.path().join("outside");
        fs::write(&outside, b"worker payload").unwrap();
        fs::remove_file(fixture.root.join("worker")).unwrap();
        std::os::unix::fs::symlink(outside, fixture.root.join("worker")).unwrap();
        assert!(matches!(fixture.open(), Err(Error::Path(_))));
    }
}
