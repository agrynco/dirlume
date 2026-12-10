use std::{
    fs,
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, SystemTime},
};

use serde::{Deserialize, Serialize};

#[cfg(unix)]
mod files;
#[cfg(windows)]
mod registry;
#[cfg(unix)]
use files as platform;
#[cfg(windows)]
use registry as platform;

const HELPER: &str = "--dirlume-environment-helper";
const MAX_REQUEST: u64 = 8 * 1024 * 1024;
static WRITES: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    User,
    System,
    Process,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ValueKind {
    Literal,
    Expandable,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    name: String,
    value: String,
    kind: ValueKind,
    source: String,
    overridden_by: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Variable {
    name: String,
    source: String,
    overridden_by: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Information {
    target: String,
    activation: &'static str,
    startup_file: Option<String>,
    integration_enabled: bool,
    expandable: bool,
}

#[derive(Serialize)]
pub struct Listing {
    rows: Vec<Variable>,
    info: Information,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    name: String,
    value: String,
    kind: ValueKind,
    expected: Option<Definition>,
    replace_path: bool,
}

#[derive(Serialize, Deserialize)]
enum Change {
    Save(Edit),
    Delete(Definition),
    Rename { expected: Definition, name: String },
}

impl Change {
    fn name(&self) -> &str {
        match self {
            Self::Save(edit) => &edit.name,
            Self::Delete(definition)
            | Self::Rename {
                expected: definition,
                ..
            } => &definition.name,
        }
    }

    fn expected(&self) -> Option<&Definition> {
        match self {
            Self::Save(edit) => edit.expected.as_ref(),
            Self::Delete(definition)
            | Self::Rename {
                expected: definition,
                ..
            } => Some(definition),
        }
    }

    fn valid(&self) -> bool {
        platform::valid_name(self.name())
            && match self {
                Self::Save(edit) => {
                    platform::valid_value(&edit.value, edit.kind)
                        && (!platform::same_name(&edit.name, "PATH")
                            || edit.expected.is_none()
                            || edit.replace_path)
                }
                Self::Delete(_) => true,
                Self::Rename { name, .. } => platform::valid_name(name),
            }
    }

    fn apply(&self, scope: Scope) -> io::Result<()> {
        match self {
            Self::Save(edit) => platform::write(scope, edit),
            Self::Delete(definition) => platform::remove(scope, definition),
            Self::Rename { expected, name } => platform::rename(scope, expected, name),
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ResultKind {
    Saved,
    Conflict,
    Invalid,
    Denied,
    Failed,
}

#[derive(Serialize, Deserialize)]
pub struct Outcome {
    name: String,
    result: ResultKind,
}

#[derive(Serialize, Deserialize)]
struct Request {
    changes: Vec<Change>,
    integrate: bool,
    port: u16,
    nonce: String,
}

#[derive(Serialize, Deserialize)]
pub struct SaveResult {
    outcomes: Vec<Outcome>,
    integration: Option<ResultKind>,
}

fn process_variables() -> Vec<Definition> {
    std::env::vars_os()
        .filter_map(|(name, value)| {
            Some(Definition {
                name: name.into_string().ok()?,
                value: value.into_string().ok()?,
                kind: ValueKind::Literal,
                source: "Dirlume process".to_owned(),
                overridden_by: None,
            })
        })
        .collect()
}

fn definitions(scope: Scope) -> io::Result<Vec<Definition>> {
    if scope == Scope::Process {
        return Ok(process_variables());
    }
    platform::definitions(scope)
}

fn info(scope: Scope) -> io::Result<Information> {
    if scope == Scope::Process {
        return Ok(Information {
            target: "Dirlume process".into(),
            activation: "These values were inherited when Dirlume started.",
            startup_file: None,
            integration_enabled: false,
            expandable: false,
        });
    }
    platform::info(scope)
}

fn sanitized(_: io::Error) -> String {
    "Could not read the selected environment scope.".to_owned()
}

#[tauri::command]
pub async fn environment_scope(scope: Scope) -> Result<Listing, String> {
    crate::desktop::blocking(move || {
        let mut rows: Vec<_> = definitions(scope)
            .map_err(sanitized)?
            .into_iter()
            .map(|row| Variable {
                name: row.name,
                source: row.source,
                overridden_by: row.overridden_by,
            })
            .collect();
        rows.sort_by_cached_key(|row| row.name.to_lowercase());
        Ok(Listing {
            rows,
            info: info(scope).map_err(sanitized)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn environment_value(scope: Scope, name: String) -> Result<Option<Definition>, String> {
    crate::desktop::blocking(move || {
        Ok(definitions(scope)
            .map_err(sanitized)?
            .into_iter()
            .find(|row| platform::same_name(&row.name, &name)))
    })
    .await
}

fn error(error: io::Error) -> ResultKind {
    match error.kind() {
        io::ErrorKind::PermissionDenied => ResultKind::Denied,
        io::ErrorKind::AlreadyExists => ResultKind::Conflict,
        _ => ResultKind::Failed,
    }
}

fn apply(scope: Scope, changes: &[Change], integrate: bool) -> SaveResult {
    let Ok(_guard) = WRITES.lock() else {
        return unavailable(changes, integrate, ResultKind::Failed);
    };
    let outcomes = changes
        .iter()
        .map(|change| {
            let result = if !change.valid() || scope == Scope::Process {
                ResultKind::Invalid
            } else {
                match definitions(scope) {
                    Ok(rows) => {
                        let current = rows
                            .iter()
                            .find(|row| platform::same_name(change.name(), &row.name));
                        let matches = match (current, change.expected()) {
                            (Some(current), Some(expected)) => {
                                current.name == expected.name
                                    && current.value == expected.value
                                    && current.kind == expected.kind
                                    && current.source == expected.source
                            }
                            (None, None) => true,
                            _ => false,
                        };
                        let destination_exists = matches!(change, Change::Rename { name, .. }
                            if rows.iter().any(|row| platform::same_name(name, &row.name)));
                        if !matches || destination_exists {
                            ResultKind::Conflict
                        } else {
                            change
                                .apply(scope)
                                .map_or_else(error, |()| ResultKind::Saved)
                        }
                    }
                    Err(failure) => error(failure),
                }
            };
            Outcome {
                name: change.name().to_owned(),
                result,
            }
        })
        .collect();
    let integration = integrate.then(|| {
        if scope == Scope::Process {
            ResultKind::Invalid
        } else {
            platform::integrate(scope).map_or_else(error, |()| ResultKind::Saved)
        }
    });
    SaveResult {
        outcomes,
        integration,
    }
}

fn unavailable(changes: &[Change], integrate: bool, result: ResultKind) -> SaveResult {
    SaveResult {
        outcomes: changes
            .iter()
            .map(|change| Outcome {
                name: change.name().to_owned(),
                result,
            })
            .collect(),
        integration: integrate.then_some(result),
    }
}

fn elevated(changes: Vec<Change>, integrate: bool) -> io::Result<SaveResult> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let mut file = tempfile::Builder::new().prefix("dirlume-env-").tempfile()?;
    let request = Request {
        changes,
        integrate,
        port: listener.local_addr()?.port(),
        nonce: uuid::Uuid::new_v4().to_string(),
    };
    serde_json::to_writer(file.as_file_mut(), &request)?;
    file.as_file().sync_all()?;
    if file.as_file().metadata()?.len() > MAX_REQUEST {
        return Ok(unavailable(
            &request.changes,
            integrate,
            ResultKind::Invalid,
        ));
    }
    // The helper returns statuses using a local connection. It never writes to the request path.
    listener.set_nonblocking(true)?;
    let finished = AtomicBool::new(false);
    thread::scope(|threads| {
        let receiver_finished = &finished;
        let nonce = &request.nonce;
        let receiver = threads.spawn(move || -> io::Result<Option<SaveResult>> {
            loop {
                match listener.accept() {
                    Ok((stream, _)) => {
                        stream.set_read_timeout(Some(Duration::from_secs(2)))?;
                        let mut answer = Vec::new();
                        stream.take(MAX_REQUEST + 1).read_to_end(&mut answer)?;
                        if let Ok((received, result)) =
                            serde_json::from_slice::<(String, SaveResult)>(&answer)
                        {
                            if &received == nonce {
                                return Ok(Some(result));
                            }
                        }
                    }
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                        if receiver_finished.load(Ordering::Acquire) {
                            return Ok(None);
                        }
                        thread::sleep(Duration::from_millis(25));
                    }
                    Err(error) => return Err(error),
                }
            }
        });
        let launcher = platform::elevate(file.path());
        finished.store(true, Ordering::Release);
        let result = receiver
            .join()
            .map_err(|_| io::Error::other("Environment authorization failed."))??;
        if !launcher? {
            return Ok(unavailable(&request.changes, integrate, ResultKind::Denied));
        }
        Ok(result.unwrap_or_else(|| unavailable(&request.changes, integrate, ResultKind::Failed)))
    })
}

fn change_environment(
    scope: Scope,
    changes: Vec<Change>,
    integrate: bool,
) -> Result<SaveResult, String> {
    if scope == Scope::System
        && platform::needs_admin()
        && (integrate || changes.iter().any(Change::valid))
    {
        elevated(changes, integrate)
            .map_err(|_| "Could not authorize the environment change.".to_owned())
    } else {
        Ok(apply(scope, &changes, integrate))
    }
}

#[tauri::command]
pub async fn save_environment(
    scope: Scope,
    edits: Vec<Edit>,
    integrate: bool,
) -> Result<SaveResult, String> {
    crate::desktop::blocking(move || {
        change_environment(
            scope,
            edits.into_iter().map(Change::Save).collect(),
            integrate,
        )
    })
    .await
}

#[tauri::command]
pub async fn delete_environment(scope: Scope, expected: Definition) -> Result<ResultKind, String> {
    environment_definition_change(scope, Change::Delete(expected)).await
}

#[tauri::command]
pub async fn rename_environment(
    scope: Scope,
    expected: Definition,
    name: String,
) -> Result<ResultKind, String> {
    environment_definition_change(scope, Change::Rename { expected, name }).await
}

#[tauri::command]
pub async fn delete_environment_definitions(
    scope: Scope,
    expected: Vec<Definition>,
) -> Result<SaveResult, String> {
    crate::desktop::blocking(move || {
        change_environment(
            scope,
            expected.into_iter().map(Change::Delete).collect(),
            false,
        )
    })
    .await
}

fn export_path(directory: &str, name: &str) -> io::Result<PathBuf> {
    Ok(crate::local::absolute(directory)?.join(crate::local::name_component(name)?))
}

pub(crate) fn write_export_file(
    directory: &str,
    variable: &str,
    text: &str,
    check: impl Fn() -> io::Result<()>,
    mut ask: impl FnMut(crate::local_transfer::Conflict) -> io::Result<crate::local_transfer::Decision>,
) -> io::Result<bool> {
    use crate::{local, local_transfer};

    if text.len() as u64 > MAX_REQUEST {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The environment export is too large.",
        ));
    }
    let directory = local::absolute(directory)?.canonicalize()?;
    let name = format!("{variable}.json");
    let target = directory.join(local::name_component(&name)?);
    let incoming = local_transfer::Incoming::remote_metadata(
        Some(text.len() as u64),
        Some(SystemTime::now()),
        false,
        true,
    );
    let options = local_transfer::Options {
        moving: false,
        policy: local_transfer::Policy::Ask,
        ask_read_only: true,
        copy: Default::default(),
    };
    check()?;
    let Some(plan) = local_transfer::plan_target(&target, incoming, None, &options, &mut ask)?
    else {
        return Ok(false);
    };
    check()?;
    let mut staged = tempfile::NamedTempFile::new_in(directory)?;
    staged.write_all(text.as_bytes())?;
    staged.as_file().sync_all()?;
    check()?;
    if let Some(existing) = plan.replace {
        let staged = staged.into_temp_path();
        existing.verify(&plan.path)?;
        local::replace_file(&staged, &plan.path)?;
    } else {
        staged
            .persist_noclobber(plan.path)
            .map_err(|error| error.error)?;
    }
    Ok(true)
}

fn read_export(path: &Path) -> io::Result<String> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.len() > MAX_REQUEST {
        return Err(io::Error::from(io::ErrorKind::InvalidInput));
    }
    let mut contents = String::new();
    fs::File::open(path)?
        .take(MAX_REQUEST + 1)
        .read_to_string(&mut contents)?;
    if contents.len() as u64 > MAX_REQUEST {
        return Err(io::Error::from(io::ErrorKind::InvalidInput));
    }
    Ok(contents)
}

#[tauri::command]
pub async fn read_environment_export(directory: String, name: String) -> Result<String, String> {
    crate::desktop::blocking(move || {
        export_path(&directory, &name)
            .and_then(|path| read_export(&path))
            .map_err(|_| "Could not read the environment export file.".to_owned())
    })
    .await
}

fn remove_export(path: &Path, expected: &str) -> Result<(), String> {
    if expected.len() as u64 > MAX_REQUEST {
        return Err("The environment export is too large.".to_owned());
    }
    let payload: serde_json::Value = serde_json::from_str(expected)
        .map_err(|_| "This data is not a Dirlume environment export.".to_owned())?;
    if payload["format"] != "dirlume-environment"
        || payload["version"] != 1
        || !payload["variables"]
            .as_array()
            .is_some_and(|rows| !rows.is_empty())
    {
        return Err("This data is not a Dirlume environment export.".to_owned());
    }
    let contents =
        read_export(path).map_err(|_| "Could not read the environment export file.".to_owned())?;
    if contents != expected {
        return Err("The export file changed after review.".to_owned());
    }
    fs::remove_file(path).map_err(|_| "Could not remove the source export file.".to_owned())
}

#[cfg(test)]
mod transfer_tests {
    use super::*;
    use crate::local_transfer::Decision;

    #[test]
    fn environment_export_reuses_safe_overwrite_and_read_only_checks() {
        let temporary = tempfile::tempdir().unwrap();
        let directory = temporary.path().to_str().unwrap();
        let target = temporary.path().join("EXAMPLE.json");
        let written =
            write_export_file(directory, "EXAMPLE", "first", || Ok(()), |_| unreachable!());
        assert!(written.unwrap());
        let mut permissions = fs::metadata(&target).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&target, permissions).unwrap();

        let skipped = write_export_file(
            directory,
            "EXAMPLE",
            "next",
            || Ok(()),
            |conflict| {
                assert!(conflict.confirm_read_only);
                assert!(conflict.replaceable);
                assert!(conflict.allow_remember);
                Ok(Decision::Skip)
            },
        );
        assert!(!skipped.unwrap());
        assert_eq!(fs::read_to_string(&target).unwrap(), "first");
        let replaced = write_export_file(
            directory,
            "EXAMPLE",
            "next",
            || Ok(()),
            |_| Ok(Decision::Overwrite),
        );
        assert!(replaced.unwrap());
        assert_eq!(fs::read_to_string(&target).unwrap(), "next");

        let changed = write_export_file(
            directory,
            "EXAMPLE",
            "unwritten",
            || Ok(()),
            |_| {
                fs::write(&target, "concurrent replacement")?;
                Ok(Decision::Overwrite)
            },
        );
        assert!(changed.is_err());
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            "concurrent replacement"
        );
        let canceled = write_export_file(
            directory,
            "EXAMPLE",
            "unwritten",
            || Ok(()),
            |_| Err(io::ErrorKind::Interrupted.into()),
        );
        assert_eq!(canceled.unwrap_err().kind(), io::ErrorKind::Interrupted);
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            "concurrent replacement"
        );
        assert!(write_export_file(
            directory,
            "../escape",
            "unwritten",
            || Ok(()),
            |_| unreachable!()
        )
        .is_err());
    }

    #[test]
    fn moving_an_export_file_keeps_a_changed_or_unrecognized_source() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("variables.dirlume-env.json");
        let export = r#"{"format":"dirlume-environment","version":1,"variables":[{"name":"EXAMPLE","kind":"literal","value":"example","scope":"user","source":"fixture","overriddenBy":null}]}"#;
        let changed = export.replace(r#""value":"example""#, r#""value":"new value""#);
        fs::write(&path, &changed).unwrap();
        assert!(remove_export(&path, export).is_err());
        assert_eq!(read_export(&path).unwrap(), changed);
        fs::write(&path, "ordinary source file").unwrap();
        assert!(remove_export(&path, "ordinary source file").is_err());
        assert_eq!(read_export(&path).unwrap(), "ordinary source file");
        fs::write(&path, export).unwrap();
        remove_export(&path, export).unwrap();
        assert!(!path.exists());
    }
}

#[tauri::command]
pub async fn remove_environment_export(
    directory: String,
    name: String,
    expected: String,
) -> Result<(), String> {
    crate::desktop::blocking(move || {
        let path = export_path(&directory, &name)
            .map_err(|_| "Could not remove the source export file.".to_owned())?;
        remove_export(&path, &expected)
    })
    .await
}

async fn environment_definition_change(scope: Scope, change: Change) -> Result<ResultKind, String> {
    crate::desktop::blocking(move || {
        let result = change_environment(scope, vec![change], false)?;
        Ok(result
            .outcomes
            .first()
            .map_or(ResultKind::Failed, |outcome| outcome.result))
    })
    .await
}

pub fn helper() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(HELPER)) {
        return None;
    }
    Some(i32::from(!args.next().is_some_and(|path| {
        helper_request(Path::new(&path)).is_ok()
    })))
}

fn helper_request(path: &Path) -> io::Result<()> {
    let request_file = fs::File::open(path)?;
    let request: Request = serde_json::from_reader(request_file.take(MAX_REQUEST))?;
    let result = apply(Scope::System, &request.changes, request.integrate);
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, request.port).into();
    let mut response = TcpStream::connect_timeout(&address, Duration::from_secs(2))?;
    response.set_write_timeout(Some(Duration::from_secs(2)))?;
    serde_json::to_writer(&mut response, &(request.nonce, result))?;
    response.flush()
}
