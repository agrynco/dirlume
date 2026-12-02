mod host;
mod package;
mod streams;
mod wire;
mod worker;

use std::{collections::BTreeMap, fs, io, path::PathBuf, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tokio_util::sync::CancellationToken;

use crate::desktop::{blocking, message, Result};
use crate::protocol::BytePage;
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

#[derive(Deserialize, Serialize)]
struct ViewField {
    label: String,
    value: String,
}

#[derive(Deserialize, Serialize)]
struct ViewLink {
    label: String,
    reference: String,
}

#[derive(Deserialize, Serialize)]
struct ExtensionView {
    title: String,
    #[serde(default)]
    fields: Vec<ViewField>,
    #[serde(default)]
    links: Vec<ViewLink>,
    text: Option<String>,
    #[serde(default)]
    markdown: bool,
}

#[tauri::command]
pub(crate) async fn open_extension_viewer(
    window: WebviewWindow,
    host: State<'_, ExtensionHost>,
    session: u32,
    viewer: String,
    reference: String,
) -> std::result::Result<(), Failure> {
    if window.label() != "main" {
        return Err(Failure::new(
            "unsupported",
            "Open this window from the main Dirlume window.",
        ));
    }
    let source = host.session(session)?;
    let package = load_package(window.app_handle(), source.plugin.clone()).await?;
    let node = source.stat(&reference).await?;
    let kind = if node.kind == NodeKind::File {
        "file"
    } else {
        "folder"
    };
    let registration = package
        .manifest
        .viewers
        .iter()
        .find(|item| {
            item.id == viewer
                && item.source == source.source
                && item
                    .node_kind
                    .as_ref()
                    .is_none_or(|pattern| pattern == kind)
                && item.mime_type.as_ref().is_none_or(|pattern| {
                    node.mime_type.as_deref().is_some_and(|mime| {
                        pattern == mime
                            || pattern
                                .strip_suffix('*')
                                .is_some_and(|prefix| mime.starts_with(prefix))
                    })
                })
        })
        .ok_or_else(|| {
            Failure::new(
                "staleReference",
                "The extension viewer is unavailable for this item.",
            )
        })?;
    let reply = source
        .worker
        .request(
            "view",
            json!({ "session": source.remote, "node": reference, "viewer": viewer }),
            vec![],
            &CancellationToken::new(),
        )
        .await?;
    let invalid = || {
        Failure::new(
            "protocol",
            "The extension returned invalid viewer information.",
        )
    };
    if !reply.payload.is_empty() {
        return Err(invalid());
    }
    let view: ExtensionView = serde_json::from_value(reply.header.data).map_err(|_| invalid())?;
    if !short_label(&view.title)
        || view.fields.len() > 128
        || view.links.len() > 128
        || view
            .fields
            .iter()
            .any(|field| !short_label(&field.label) || field.value.len() > 8192)
        || view
            .links
            .iter()
            .any(|link| !short_label(&link.label) || !host::valid_reference(&link.reference))
    {
        return Err(invalid());
    }
    let title = view.title.clone();
    let data = json!({ "view": view, "place": { "kind": "extension", "session": session, "plugin": source.plugin,
        "source": source.source, "connection": source.connection, "root": source.root, "address": source.address,
        "folders": [], "help": registration.help } });
    let opened = crate::desktop::open_extension_window(window, title, data).await;
    drop(source);
    opened.map_err(|error| Failure::new("window", &error))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SetupField {
    id: String,
    label: String,
    required: bool,
    secret: bool,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct SavedExtensionConnection {
    id: String,
    label: String,
}

fn short_label(label: &str) -> bool {
    !label.trim().is_empty() && label.len() <= 512 && !label.chars().any(char::is_control)
}

fn setup_field_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

async fn setup_worker(
    app: &AppHandle,
    host: &ExtensionHost,
    plugin: String,
    source: &str,
) -> std::result::Result<std::sync::Arc<worker::Worker>, Failure> {
    let package = load_package(app, plugin).await?;
    if !package
        .manifest
        .sources
        .iter()
        .any(|item| item.id == source && item.can_add_connection)
    {
        return Err(Failure::new(
            "unsupported",
            "This extension does not support adding a connection.",
        ));
    }
    host.worker(&package).await
}

#[tauri::command]
pub(crate) async fn extension_connection_setup(
    app: AppHandle,
    host: State<'_, ExtensionHost>,
    plugin: String,
    source: String,
) -> std::result::Result<Vec<SetupField>, Failure> {
    let worker = setup_worker(&app, &host, plugin, &source).await?;
    let response = worker
        .request(
            "connectionSetup",
            json!({ "source": source }),
            vec![],
            &CancellationToken::new(),
        )
        .await?;
    let failed = || Failure::new("protocol", "The extension returned invalid setup fields.");
    if !response.payload.is_empty() {
        return Err(failed());
    }
    let fields: Vec<SetupField> =
        serde_json::from_value(response.header.data).map_err(|_| failed())?;
    if fields.len() > 32
        || fields
            .iter()
            .any(|field| !setup_field_id(&field.id) || !short_label(&field.label))
        || fields
            .iter()
            .map(|field| &field.id)
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            != fields.len()
    {
        return Err(failed());
    }
    Ok(fields)
}

#[tauri::command]
pub(crate) async fn add_extension_connection(
    app: AppHandle,
    host: State<'_, ExtensionHost>,
    plugin: String,
    source: String,
    values: BTreeMap<String, String>,
) -> std::result::Result<SavedExtensionConnection, Failure> {
    if values.len() > 32
        || values
            .iter()
            .any(|(id, value)| !setup_field_id(id) || value.len() > 1024)
    {
        return Err(Failure::new(
            "invalidSetup",
            "The extension connection details are too large.",
        ));
    }
    let worker = setup_worker(&app, &host, plugin, &source).await?;
    let response = worker
        .request(
            "addConnection",
            json!({ "source": source, "values": values }),
            vec![],
            &CancellationToken::new(),
        )
        .await?;
    let failed = || {
        Failure::new(
            "protocol",
            "The extension returned an invalid saved connection.",
        )
    };
    if !response.payload.is_empty() {
        return Err(failed());
    }
    let connection: SavedExtensionConnection =
        serde_json::from_value(response.header.data).map_err(|_| failed())?;
    if connection.id == "default"
        || !host::valid_reference(&connection.id)
        || !short_label(&connection.label)
    {
        return Err(failed());
    }
    Ok(connection)
}

fn root(app: &AppHandle) -> Result<PathBuf> {
    #[cfg(all(debug_assertions, feature = "ui-automation"))]
    if let Some(path) = std::env::var_os("DIRLUME_EXTENSION_TEST_DIR") {
        return Ok(PathBuf::from(path));
    }
    Ok(app
        .path()
        .app_data_dir()
        .map_err(message)?
        .join("extensions"))
}

fn signing_key() -> [u8; 32] {
    #[cfg(all(debug_assertions, feature = "ui-automation"))]
    if let Some(key) = option_env!("DIRLUME_EXTENSION_TEST_PUBLIC_KEY") {
        use base64::{engine::general_purpose::STANDARD, Engine};
        return STANDARD
            .decode(key.trim())
            .expect("valid test key encoding")
            .try_into()
            .expect("32-byte Ed25519 test public key");
    }
    // Production Ed25519 key for packages signed in the extension-release environment.
    [
        0xec, 0xa8, 0x0b, 0xb3, 0x3d, 0x41, 0x21, 0xc6, 0x34, 0xf1, 0x3c, 0x9a, 0xbd, 0xc8, 0x57,
        0x35, 0x04, 0x08, 0x16, 0x90, 0xd6, 0xf9, 0xa1, 0x10, 0x12, 0x61, 0x45, 0x3c, 0xd9, 0x25,
        0x94, 0xfa,
    ]
}

async fn load_package(app: &AppHandle, plugin: String) -> std::result::Result<Package, Failure> {
    let key = signing_key();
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
    profile: Option<String>,
) -> std::result::Result<OpenedSource, Failure> {
    if profile
        .as_deref()
        .is_some_and(|id| !host::valid_reference(id))
    {
        return Err(Failure::new(
            "staleReference",
            "The extension connection reference is invalid.",
        ));
    }
    let package = load_package(&app, plugin).await?;
    host.open_source(&package, &source, json!(profile)).await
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

async fn preview_bytes(
    host: &ExtensionHost,
    session: u32,
    reference: &str,
) -> std::result::Result<Vec<u8>, Failure> {
    let source = host.session(session)?;
    let node = source.stat(reference).await?;
    let mut bytes = Vec::new();
    source
        .copy_to(
            &node,
            &mut bytes,
            16 * 1024 * 1024,
            &CancellationToken::new(),
            |_, _| {},
        )
        .await?;
    Ok(bytes)
}

#[tauri::command]
pub(crate) async fn read_extension_preview_bytes(
    host: State<'_, ExtensionHost>,
    session: u32,
    reference: String,
) -> std::result::Result<tauri::ipc::Response, Failure> {
    preview_bytes(&host, session, &reference)
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub(crate) async fn read_extension_byte_page(
    host: State<'_, ExtensionHost>,
    session: u32,
    reference: String,
    offset: u64,
) -> std::result::Result<BytePage, Failure> {
    host.session(session)?.byte_page(&reference, offset).await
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
            match Package::open(&entry.path(), &id, &key) {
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
        let key = signing_key();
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
