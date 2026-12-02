mod host;
mod package;
mod streams;
mod wire;
mod worker;

use std::{fs, io, path::PathBuf, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

use crate::desktop::{blocking, message, Result};
use crate::text_format::{Encoding, TEXT_LIMIT};
pub(crate) use host::ExtensionHost;
pub(crate) use host::{Capability, NodeKind};
use host::{Node, OpenedSource, Page};
use package::{Help, Package, Source, Viewer};
use worker::Failure;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    plugins: Vec<Registration>,
    problems: Vec<Problem>,
}

#[derive(Serialize)]
struct Registration {
    id: String,
    name: String,
    version: String,
    sources: Vec<Source>,
    viewers: Vec<Viewer>,
    help: Vec<Help>,
}

#[derive(Serialize)]
struct Problem {
    plugin: String,
    reason: String,
}

fn root(app: &AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(message)?
        .join("extensions"))
}

fn signing_key() -> Option<[u8; 32]> {
    STANDARD
        .decode(option_env!("DIRLUME_EXTENSION_PUBLIC_KEY")?.trim())
        .ok()?
        .try_into()
        .ok()
}

async fn load_package(app: &AppHandle, plugin: String) -> std::result::Result<Package, Failure> {
    let key = signing_key().ok_or_else(|| {
        Failure::new(
            "untrusted",
            "This build has no trusted extension signing key.",
        )
    })?;
    let root = root(app).map_err(|error| Failure::new("invalidPackage", &error.to_string()))?;
    blocking(move || Package::open(&root.join(&plugin), &plugin, &key).map_err(message))
        .await
        .map_err(|error| Failure::new("invalidPackage", &error.to_string()))
}

pub(crate) fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            if app.get_webview_window("main").is_none() {
                break;
            }
            app.state::<ExtensionHost>().reap().await;
        }
    });
}

#[tauri::command]
pub(crate) async fn open_extension_source(
    app: AppHandle,
    host: State<'_, ExtensionHost>,
    plugin: String,
    source: String,
    profile: Value,
) -> std::result::Result<OpenedSource, Failure> {
    let package = load_package(&app, plugin).await?;
    host.open_source(&package, &source, profile).await
}

#[tauri::command]
pub(crate) async fn list_extension_folder(
    host: State<'_, ExtensionHost>,
    session: u32,
    folder: String,
    cursor: Option<String>,
) -> std::result::Result<Page, Failure> {
    host.session(session)?
        .list(&folder, cursor.as_deref())
        .await
}

#[tauri::command]
pub(crate) async fn stat_extension_node(
    host: State<'_, ExtensionHost>,
    session: u32,
    reference: String,
) -> std::result::Result<Node, Failure> {
    host.session(session)?.stat(&reference).await
}

#[tauri::command]
pub(crate) fn retain_extension_sessions(host: State<'_, ExtensionHost>, sessions: Vec<u32>) {
    host.retain(&sessions);
}

#[tauri::command]
pub(crate) async fn read_extension_text(
    host: State<'_, ExtensionHost>,
    session: u32,
    reference: String,
) -> std::result::Result<crate::desktop::TextDocument, Failure> {
    let source = host.session(session)?;
    let node = source.stat(&reference).await?;
    let mut bytes = Vec::new();
    let revision = source
        .copy_to(
            &node,
            &mut bytes,
            TEXT_LIMIT,
            &CancellationToken::new(),
            |_, _| {},
        )
        .await?;
    let mut document = crate::desktop::decode_text(bytes.as_slice())
        .map_err(|error| Failure::new("decode", &error.to_string()))?;
    document.revision = revision;
    Ok(document)
}

#[tauri::command]
pub(crate) async fn write_extension_text(
    host: State<'_, ExtensionHost>,
    session: u32,
    reference: String,
    revision: Option<String>,
    encoding: Encoding,
    text: String,
) -> std::result::Result<Option<String>, Failure> {
    let source = host.session(session)?;
    let bytes = crate::text_format::encode(encoding, &text);
    if bytes.len() as u64 > TEXT_LIMIT {
        return Err(Failure::new(
            "sizeLimit",
            "Text files can be at most 8 MiB.",
        ));
    }
    source
        .write_file(
            &reference,
            revision.as_deref(),
            &bytes,
            &CancellationToken::new(),
        )
        .await
}

#[tauri::command]
pub async fn list_extensions(app: AppHandle) -> Result<Catalog> {
    let root = root(&app)?;
    blocking(move || {
        let mut catalog = Catalog {
            plugins: Vec::new(),
            problems: Vec::new(),
        };
        let entries = match fs::read_dir(root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(catalog),
            Err(error) => return Err(message(error)),
        };
        let key = signing_key();
        for entry in entries {
            let entry = entry.map_err(message)?;
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let id = entry.file_name().to_string_lossy().into_owned();
            let kind = entry.file_type().map_err(message)?;
            if !kind.is_dir() && !kind.is_symlink() {
                continue;
            }
            let Some(key) = &key else {
                catalog.problems.push(Problem {
                    plugin: id,
                    reason: "This build has no trusted extension signing key.".into(),
                });
                continue;
            };
            match Package::open(&entry.path(), &id, key) {
                Ok(package) => {
                    let manifest = package.manifest;
                    catalog.plugins.push(Registration {
                        id: manifest.id,
                        name: manifest.name,
                        version: manifest.version,
                        sources: manifest.sources,
                        viewers: manifest.viewers,
                        help: manifest.help,
                    });
                }
                Err(error) => catalog.problems.push(Problem {
                    plugin: id,
                    reason: error.to_string(),
                }),
            }
        }
        catalog.plugins.sort_by(|a, b| a.id.cmp(&b.id));
        catalog.problems.sort_by(|a, b| a.plugin.cmp(&b.plugin));
        Ok(catalog)
    })
    .await
}

#[tauri::command]
pub async fn read_extension_help(
    app: AppHandle,
    plugin: String,
    topic: String,
    language: String,
) -> Result<String> {
    let root = root(&app)?;
    blocking(move || {
        let key = signing_key().ok_or("This build has no trusted extension signing key.")?;
        let package = Package::open(&root.join(&plugin), &plugin, &key).map_err(message)?;
        let topic = package
            .manifest
            .help
            .iter()
            .find(|item| item.id == topic)
            .ok_or("The extension Help topic is unavailable.")?;
        let path = topic
            .documents
            .get(&language)
            .or_else(|| topic.documents.get("en"))
            .ok_or("The extension Help document is unavailable.")?;
        package.help_text(path).map_err(message)
    })
    .await
}
