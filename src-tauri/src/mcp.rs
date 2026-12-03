use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions, TryLockError},
    io,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, SystemTime},
};

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, State as HttpState},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use subtle::ConstantTimeEq;
use tauri::{Emitter, Manager, State, WebviewWindow};
use tokio::{
    net::TcpListener,
    sync::{oneshot, Mutex as AsyncMutex, Semaphore},
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{
    desktop::{blocking, message, Result},
    local, processes,
};

const TOOLS: &str = include_str!("mcp_tools.json");
const PROTOCOL: &str = "2025-11-25";

fn tool_definitions() -> &'static [Value] {
    static DEFINITIONS: OnceLock<Vec<Value>> = OnceLock::new();
    DEFINITIONS.get_or_init(|| serde_json::from_str(TOOLS).expect("valid MCP tool definitions"))
}

#[derive(Clone)]
struct Session {
    app: tauri::AppHandle,
    port: u16,
    token: Arc<Mutex<zeroize::Zeroizing<String>>>,
    stopped: CancellationToken,
    calls: Arc<Semaphore>,
}

#[derive(Default)]
pub struct McpService {
    runtime: AsyncMutex<McpRuntime>,
    calls: Mutex<HashMap<String, Pending>>,
}

#[derive(Default)]
struct McpRuntime {
    active: Option<RunningMcp>,
    last_error: Option<String>,
}

struct RunningMcp {
    session: Session,
    task: tauri::async_runtime::JoinHandle<()>,
    profile: Option<McpProfile>,
    _lease: Option<File>,
}

#[derive(Clone)]
struct McpProfile {
    account: String,
    directory: PathBuf,
}

#[derive(Deserialize, Serialize)]
struct SavedConnection {
    port: u16,
    token: zeroize::Zeroizing<String>,
}

const MCP_IN_USE: &str = "Another Dirlume instance is serving MCP.";
const MCP_PORT_BUSY: &str = "The saved MCP port is in use by another application.";
const MCP_KEYRING: &str = "Could not access the MCP connection in the system credential store.";

impl McpProfile {
    fn for_app(app: &tauri::AppHandle) -> Result<Self> {
        let directory = app.path().app_local_data_dir().map_err(message)?;
        #[cfg(windows)]
        let directory = crate::portable::root().map_or(directory, Path::to_path_buf);
        #[cfg(feature = "ui-automation")]
        let directory = fixture_profile().unwrap_or(directory);
        let directory = if cfg!(debug_assertions) {
            directory.join("mcp-debug")
        } else {
            directory.join("mcp")
        };
        let account = URL_SAFE_NO_PAD.encode(ring::digest::digest(
            &ring::digest::SHA256,
            directory.as_os_str().as_encoded_bytes(),
        ));
        Ok(Self { account, directory })
    }

    fn lock(&self) -> Result<File> {
        fs::create_dir_all(&self.directory).map_err(message)?;
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(self.directory.join("endpoint.lock"))
            .map_err(message)?;
        match file.try_lock() {
            Ok(()) => Ok(file),
            Err(TryLockError::WouldBlock) => Err(MCP_IN_USE.to_owned()),
            Err(TryLockError::Error(error)) => Err(message(error)),
        }
    }

    fn entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new("Dirlume MCP", &self.account).map_err(|_| MCP_KEYRING.to_owned())
    }

    fn read(&self) -> Result<Option<SavedConnection>> {
        match self.entry()?.get_password() {
            Ok(value) => {
                let value = zeroize::Zeroizing::new(value);
                let connection: SavedConnection =
                    serde_json::from_str(&value).map_err(|_| MCP_KEYRING.to_owned())?;
                if connection.port == 0
                    || !URL_SAFE_NO_PAD
                        .decode(&*connection.token)
                        .is_ok_and(|value| value.len() == 32)
                {
                    return Err(MCP_KEYRING.to_owned());
                }
                Ok(Some(connection))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(MCP_KEYRING.to_owned()),
        }
    }

    fn write(&self, connection: &SavedConnection) -> Result<()> {
        let value = zeroize::Zeroizing::new(
            serde_json::to_string(connection).map_err(|_| MCP_KEYRING.to_owned())?,
        );
        self.entry()?
            .set_password(&value)
            .map_err(|_| MCP_KEYRING.to_owned())
    }
}

#[cfg(feature = "ui-automation")]
fn fixture_profile() -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var_os("DIRLUME_MCP_TEST_PROFILE")?);
    (path.is_absolute()
        && path
            .file_name()
            .is_some_and(|name| name == "mcp-credential"))
    .then_some(path)
}

#[cfg(feature = "ui-automation")]
#[tauri::command]
pub async fn clear_mcp_fixture(
    app: tauri::AppHandle,
    service: State<'_, McpService>,
) -> Result<()> {
    if fixture_profile().is_none() {
        return Err("No MCP fixture is active.".into());
    }
    let current = service.runtime.lock().await;
    if current.active.is_some() {
        return Err("Stop the MCP fixture before clearing it.".into());
    }
    let profile = McpProfile::for_app(&app)?;
    blocking(move || {
        let _lease = profile.lock()?;
        match profile.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(MCP_KEYRING.to_owned()),
        }
    })
    .await
}

enum Pending {
    Approval(oneshot::Sender<bool>),
    Action(oneshot::Sender<FrontendResult>),
}

#[derive(Deserialize)]
pub struct FrontendResult {
    result: Option<Value>,
    error: Option<String>,
}

#[derive(Serialize)]
pub struct McpConnection {
    endpoint: String,
    token: String,
}

#[derive(Serialize)]
pub struct McpStatus {
    connection: Option<McpConnection>,
    error: Option<String>,
}

fn elevated() -> bool {
    #[cfg(windows)]
    {
        crate::windows_elevation::is_elevated()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn new_token() -> Result<zeroize::Zeroizing<String>> {
    let mut secret = zeroize::Zeroizing::new([0u8; 32]);
    SystemRandom::new()
        .fill(&mut *secret)
        .map_err(|_| "Unable to create an MCP access token.")?;
    Ok(zeroize::Zeroizing::new(
        URL_SAFE_NO_PAD.encode(secret.as_slice()),
    ))
}

fn loopback(port: u16) -> SocketAddr {
    SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)
}

fn bind_loopback(port: u16) -> io::Result<std::net::TcpListener> {
    let socket = socket2::Socket::new(
        socket2::Domain::IPV4,
        socket2::Type::STREAM,
        Some(socket2::Protocol::TCP),
    )?;
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.bind(&loopback(port).into())?;
    socket.listen(128)?;
    Ok(socket.into())
}

type BoundMcp = (std::net::TcpListener, File, zeroize::Zeroizing<String>);

fn bind_profile(profile: &McpProfile) -> Result<BoundMcp> {
    let lease = profile.lock()?;
    if let Some(saved) = profile.read()? {
        let listener = bind_loopback(saved.port).map_err(|error| {
            if error.kind() == io::ErrorKind::AddrInUse {
                MCP_PORT_BUSY.to_owned()
            } else {
                message(error)
            }
        })?;
        return Ok((listener, lease, saved.token));
    }
    let listener = bind_loopback(0).map_err(message)?;
    let port = listener.local_addr().map_err(message)?.port();
    let saved = SavedConnection {
        port,
        token: new_token()?,
    };
    profile.write(&saved)?;
    Ok((listener, lease, saved.token))
}

impl Session {
    fn connection(&self) -> Result<McpConnection> {
        Ok(McpConnection {
            endpoint: format!("http://127.0.0.1:{}/mcp", self.port),
            token: self.token.lock().map_err(message)?.as_str().to_owned(),
        })
    }
}

#[tauri::command]
pub async fn start_mcp(
    app: tauri::AppHandle,
    service: State<'_, McpService>,
    automatic: Option<bool>,
) -> Result<McpConnection> {
    let mut current = service.runtime.lock().await;
    if let Some(running) = &current.active {
        return running.session.connection();
    }
    if automatic == Some(true) && elevated() {
        return Err("Start MCP manually in an administrator window.".into());
    }
    let outcome = start_runtime(app.clone()).await;
    let result = match outcome {
        Ok(running) => {
            let connection = running.session.connection();
            current.active = Some(running);
            current.last_error = None;
            connection
        }
        Err(error) => {
            current.last_error = Some(error.clone());
            Err(error)
        }
    };
    let _ = app.emit("dirlume:mcp-status", ());
    result
}

async fn start_runtime(app: tauri::AppHandle) -> Result<RunningMcp> {
    let (listener, profile, lease, token) = if elevated() {
        let listener = TcpListener::bind(loopback(0)).await.map_err(message)?;
        (listener, None, None, new_token()?)
    } else {
        let profile = McpProfile::for_app(&app)?;
        let storage = profile.clone();
        let (listener, lease, token) = blocking(move || bind_profile(&storage)).await?;
        listener.set_nonblocking(true).map_err(message)?;
        (
            TcpListener::from_std(listener).map_err(message)?,
            Some(profile),
            Some(lease),
            token,
        )
    };
    let session = Session {
        app,
        port: listener.local_addr().map_err(message)?.port(),
        token: Arc::new(Mutex::new(token)),
        stopped: CancellationToken::new(),
        calls: Arc::new(Semaphore::new(1)),
    };
    let stop = session.stopped.clone();
    let router = Router::new()
        .route("/mcp", post(rpc))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(session.clone());
    let task = tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(stop.cancelled_owned())
            .await;
    });
    Ok(RunningMcp {
        session,
        task,
        profile,
        _lease: lease,
    })
}

#[tauri::command]
pub async fn stop_mcp(service: State<'_, McpService>) -> Result<()> {
    let mut current = service.runtime.lock().await;
    if let Some(mut running) = current.active.take() {
        running.session.stopped.cancel();
        if timeout(Duration::from_secs(2), &mut running.task)
            .await
            .is_err()
        {
            running.task.abort();
            let _ = running.task.await;
        }
    }
    current.last_error = None;
    Ok(())
}

#[tauri::command]
pub async fn mcp_connection(
    app: tauri::AppHandle,
    service: State<'_, McpService>,
) -> Result<McpStatus> {
    let current = service.runtime.lock().await;
    if let Some(running) = &current.active {
        return Ok(McpStatus {
            connection: Some(running.session.connection()?),
            error: None,
        });
    }
    let mut error = current.last_error.clone();
    if !elevated() {
        let profile = McpProfile::for_app(&app)?;
        let owned_elsewhere =
            blocking(move || Ok(profile.lock().err().as_deref() == Some(MCP_IN_USE))).await?;
        if owned_elsewhere {
            error = Some(MCP_IN_USE.into());
        } else if error.as_deref() == Some(MCP_IN_USE) {
            error = None;
        }
    }
    Ok(McpStatus {
        connection: None,
        error,
    })
}

#[tauri::command]
pub async fn reset_mcp_token(service: State<'_, McpService>) -> Result<McpConnection> {
    let current = service.runtime.lock().await;
    let running = current
        .active
        .as_ref()
        .ok_or("Start the MCP server before resetting its token.")?;
    let token = new_token()?;
    if let Some(profile) = running.profile.clone() {
        let saved = SavedConnection {
            port: running.session.port,
            token: token.clone(),
        };
        blocking(move || profile.write(&saved)).await?;
    }
    *running.session.token.lock().map_err(message)? = token;
    running.session.connection()
}

fn check_window(window: &WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Use the Dirlume window.".to_owned())
    }
}

#[tauri::command]
pub fn mcp_decision(
    window: WebviewWindow,
    id: String,
    approved: bool,
    service: State<'_, McpService>,
) -> Result<()> {
    check_window(&window)?;
    let mut pending = service.calls.lock().map_err(message)?;
    let Some(Pending::Approval(_)) = pending.get(&id) else {
        return Err("The confirmation has expired.".to_owned());
    };
    if let Some(Pending::Approval(reply)) = pending.remove(&id) {
        reply
            .send(approved)
            .map_err(|_| "The confirmation has expired.".to_owned())?;
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_result(
    window: WebviewWindow,
    id: String,
    output: FrontendResult,
    service: State<'_, McpService>,
) -> Result<()> {
    check_window(&window)?;
    let mut pending = service.calls.lock().map_err(message)?;
    let Some(Pending::Action(_)) = pending.get(&id) else {
        return Err("The MCP request has expired.".to_owned());
    };
    if let Some(Pending::Action(reply)) = pending.remove(&id) {
        reply
            .send(output)
            .map_err(|_| "The MCP request has expired.".to_owned())?;
    }
    Ok(())
}

fn error(id: Value, code: i32, message: &str) -> Response {
    Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }))
        .into_response()
}

fn result(id: Value, value: Value) -> Response {
    Json(json!({ "jsonrpc": "2.0", "id": id, "result": value })).into_response()
}

async fn rpc(HttpState(session): HttpState<Session>, headers: HeaderMap, bytes: Bytes) -> Response {
    let host = format!("127.0.0.1:{}", session.port);
    if headers.contains_key(header::ORIGIN)
        || headers
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            != Some(host.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or_default();
    if !session
        .token
        .lock()
        .is_ok_and(|token| bool::from(bearer.as_bytes().ct_eq(token.as_bytes())))
        || session.stopped.is_cancelled()
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(request) = serde_json::from_slice::<Value>(&bytes) else {
        return error(Value::Null, -32700, "Invalid JSON.");
    };
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    if request["jsonrpc"] != "2.0"
        || !matches!(id, Value::Null | Value::Number(_) | Value::String(_))
    {
        return error(Value::Null, -32600, "Invalid JSON-RPC request.");
    }
    let Some(method) = request["method"].as_str() else {
        return error(id, -32600, "A method is required.");
    };
    if id.is_null() {
        return StatusCode::ACCEPTED.into_response();
    }
    match method {
        "initialize" => {
            let requested = request["params"]["protocolVersion"]
                .as_str()
                .unwrap_or(PROTOCOL);
            let version = if matches!(requested, "2025-03-26" | "2025-06-18" | "2025-11-25") {
                requested
            } else {
                PROTOCOL
            };
            result(
                id,
                json!({ "protocolVersion": version, "capabilities": { "tools": {} },
              "serverInfo": { "name": "dirlume", "version": env!("CARGO_PKG_VERSION") } }),
            )
        }
        "ping" => result(id, json!({})),
        "tools/list" => result(id, json!({ "tools": tool_definitions() })),
        "tools/call" => {
            let params = &request["params"];
            let Some(name) = params["name"].as_str() else {
                return error(id, -32602, "A tool name is required.");
            };
            let arguments = match params.get("arguments") {
                None => Map::new(),
                Some(Value::Object(arguments)) => arguments.clone(),
                Some(_) => return error(id, -32602, "Tool arguments must be an object."),
            };
            match validate(name, &arguments) {
                Ok(()) => {}
                Err(problem) => return error(id, -32602, &problem),
            }
            let contents = match session.call(name, arguments).await {
                Ok(value) => json!({ "content": [{ "type": "text", "text": value.to_string() }] }),
                Err(problem) => {
                    json!({ "isError": true, "content": [{ "type": "text", "text": problem }] })
                }
            };
            result(id, contents)
        }
        _ => error(id, -32601, "Method not found."),
    }
}

fn validate(name: &str, arguments: &Map<String, Value>) -> Result<()> {
    let tool = tool_definitions()
        .iter()
        .find(|tool| tool["name"] == name)
        .ok_or("Unknown Dirlume tool.")?;
    let schema = &tool["inputSchema"];
    if schema["required"].as_array().is_some_and(|fields| {
        fields.iter().any(|field| {
            field
                .as_str()
                .is_some_and(|key| !arguments.contains_key(key))
        })
    }) {
        return Err("Required tool arguments are missing.".to_owned());
    }
    for (key, value) in arguments {
        let property = &schema["properties"][key];
        let valid = match property["type"].as_str() {
            Some("string") => value.is_string(),
            Some("boolean") => value.is_boolean(),
            Some("integer") => value.as_u64().is_some(),
            Some("object") => value.is_object(),
            Some("array") => value.as_array().is_some_and(|entries| {
                entries.len() <= 100
                    && match property["items"]["type"].as_str() {
                        Some("string") => entries.iter().all(Value::is_string),
                        Some("integer") => entries.iter().all(|item| item.as_u64().is_some()),
                        _ => false,
                    }
            }),
            _ => false,
        } && !property["enum"]
            .as_array()
            .is_some_and(|options| !options.contains(value));
        if !valid {
            return Err(format!("Invalid tool argument: {key}."));
        }
    }
    Ok(())
}

struct Request<'a> {
    service: State<'a, McpService>,
    id: String,
}

impl Drop for Request<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.service.calls.lock() {
            pending.remove(&self.id);
        }
    }
}

impl Session {
    fn show_request(
        &self,
        pending: Pending,
        event: &str,
        mut payload: Value,
    ) -> Result<Request<'_>> {
        let window = self
            .app
            .get_webview_window("main")
            .ok_or("Open Dirlume to use its MCP server.")?;
        if matches!(pending, Pending::Approval(_))
            && (!window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false))
        {
            return Err("Open the Dirlume window to handle the MCP request.".to_owned());
        }
        let service = self.app.state::<McpService>();
        let id = Uuid::new_v4().to_string();
        service
            .calls
            .lock()
            .map_err(message)?
            .insert(id.clone(), pending);
        payload["id"] = json!(id);
        let request = Request { id, service };
        window.emit(event, payload).map_err(message)?;
        Ok(request)
    }

    async fn await_reply<T>(&self, reply: oneshot::Receiver<T>) -> Result<T> {
        tokio::select! {
            () = self.stopped.cancelled() => Err("The MCP server has stopped.".to_owned()),
            response = timeout(Duration::from_secs(60), reply) => response.ok().and_then(std::result::Result::ok)
                .ok_or_else(|| "The Dirlume window did not respond in time.".to_owned()),
        }
    }

    async fn approve(
        &self,
        action: &str,
        targets: Vec<String>,
        destinations: Vec<String>,
    ) -> Result<()> {
        let (accept, reply) = oneshot::channel();
        let _request = self.show_request(
            Pending::Approval(accept),
            "mcp-approval",
            json!({ "action": action, "targets": targets, "destinations": destinations }),
        )?;
        if !self.await_reply(reply).await? || self.stopped.is_cancelled() {
            return Err("The request was declined.".to_owned());
        }
        Ok(())
    }

    async fn action(
        &self,
        name: &str,
        arguments: Value,
        phase: &str,
        plan: Option<String>,
    ) -> Result<(String, Value)> {
        let (complete, reply) = oneshot::channel();
        let request = self.show_request(
            Pending::Action(complete),
            "mcp-action",
            json!({ "tool": name, "arguments": arguments, "phase": phase, "plan": plan }),
        )?;
        let output = self.await_reply(reply).await?;
        match output.error {
            Some(problem) => Err(problem),
            None => Ok((request.id.clone(), output.result.unwrap_or(Value::Null))),
        }
    }

    async fn change_files(&self, tool: &str, operation: &str, arguments: Value) -> Result<Value> {
        let (plan, details) = self.action(tool, arguments, "prepare", None).await?;
        let review: ChangeReview = serde_json::from_value(details).map_err(message)?;
        if review.files.is_empty() {
            return Err("Choose file or folder paths.".to_owned());
        }
        let (targets, destinations) = review
            .files
            .iter()
            .map(|file| (file.source.clone(), file.destination.clone()))
            .unzip();
        let local_targets = if review.local {
            blocking(move || {
                review
                    .files
                    .iter()
                    .map(LocalChange::capture)
                    .collect::<Result<Vec<_>>>()
            })
            .await?
        } else {
            Vec::new()
        };
        self.approve(operation, targets, destinations).await?;
        blocking(move || local_targets.iter().try_for_each(LocalChange::verify)).await?;
        if self.stopped.is_cancelled() {
            return Err("The MCP server has stopped.".to_owned());
        }
        self.action(tool, Value::Null, "commit", Some(plan))
            .await
            .map(|(_, result)| result)
    }

    async fn call(&self, name: &str, arguments: Map<String, Value>) -> Result<Value> {
        let _permit = self
            .calls
            .try_acquire()
            .map_err(|_| "Another MCP request is pending in Dirlume.")?;
        let args = Value::Object(arguments);
        match name {
            "rename_item" => self.change_files(name, "rename", args).await,
            "transfer_items" if args["operation"] == "move" => {
                self.change_files(name, "move", args).await
            }
            "delete_items" => {
                let mode = if args["permanent"] == true {
                    "permanent"
                } else {
                    "trash"
                };
                let plans = blocking(move || delete_targets(&args["paths"])).await?;
                let targets = plans
                    .iter()
                    .map(|target| local::display_path(&target.path).map_err(message))
                    .collect::<Result<Vec<_>>>()?;
                self.approve(mode, targets, Vec::new()).await?;
                blocking(move || {
                    for target in &plans {
                        target.verify()?;
                    }
                    for target in &plans {
                        target.verify()?;
                        if mode == "permanent" {
                            local::permanently_delete(&target.path).map_err(message)?;
                        } else {
                            trash::delete(&target.path).map_err(message)?;
                        }
                    }
                    Ok(json!({ "deleted": plans.len() }))
                })
                .await
            }
            "terminate_processes" => {
                let pids = args["pids"].as_array().ok_or("Choose process IDs.")?;
                if pids.is_empty() {
                    return Err("Choose process IDs.".to_owned());
                }
                let mut running = processes::list_processes(self.app.clone()).await?;
                let mut ids = Vec::new();
                let mut targets = Vec::new();
                for pid in pids {
                    let pid = pid.as_u64().ok_or("Invalid PID.")?;
                    let index = running
                        .iter()
                        .position(|process| {
                            u64::from(process.id.pid) == pid && process.can_terminate
                        })
                        .ok_or("The process cannot be terminated.")?;
                    let process = running.swap_remove(index);
                    targets.push(format!("{} (PID {})", process.name, process.id.pid));
                    ids.push(process.id);
                }
                self.approve("terminate", targets, Vec::new()).await?;
                let errors = processes::terminate_processes(ids).await?;
                if errors.is_empty() {
                    Ok(json!({ "ended": pids.len() }))
                } else {
                    Err(errors.join("\n"))
                }
            }
            _ => {
                let args = if name == "create_collection" {
                    blocking(move || {
                        let references = collection_references(&args["paths"])?;
                        Ok(json!({ "name": args["name"], "references": references }))
                    })
                    .await?
                } else {
                    args
                };
                self.action(name, args, "run", None)
                    .await
                    .map(|(_, result)| result)
            }
        }
    }
}

#[derive(Deserialize)]
struct ChangeReview {
    local: bool,
    files: Vec<ChangePaths>,
}

#[derive(Deserialize)]
struct ChangePaths {
    source: String,
    destination: String,
}

struct LocalChange {
    source: ReviewedFile,
    source_parent: same_file::Handle,
    destination: PathBuf,
    existing_destination: Option<ReviewedFile>,
    destination_parent: same_file::Handle,
}

impl LocalChange {
    fn capture(change: &ChangePaths) -> Result<Self> {
        let source = local::absolute(&change.source)
            .map_err(message)?
            .to_path_buf();
        let destination = local::absolute(&change.destination)
            .map_err(message)?
            .to_path_buf();
        local::name_component(
            destination
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("Enter a valid file or folder name.")?,
        )
        .map_err(message)?;
        let source_parent = Self::parent(&source)?;
        let destination_parent = Self::parent(&destination)?;
        let existing_destination = match fs::symlink_metadata(&destination) {
            Ok(_) => Some(ReviewedFile::capture(destination.clone())?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(message(error)),
        };
        Ok(Self {
            source: ReviewedFile::capture(source)?,
            source_parent,
            destination,
            existing_destination,
            destination_parent,
        })
    }

    fn parent(path: &Path) -> Result<same_file::Handle> {
        let parent = path
            .parent()
            .ok_or("Choose a file or folder below a volume root.")?;
        same_file::Handle::from_path(parent).map_err(message)
    }

    fn verify(&self) -> Result<()> {
        let destination_unchanged = match &self.existing_destination {
            Some(file) => file.verify().is_ok(),
            None => fs::symlink_metadata(&self.destination)
                .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound),
        };
        if self.source.verify().is_err()
            || !destination_unchanged
            || Self::parent(&self.source.path).ok().as_ref() != Some(&self.source_parent)
            || Self::parent(&self.destination).ok().as_ref() != Some(&self.destination_parent)
        {
            return Err("A file operation target changed. Submit a new MCP request.".to_owned());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CollectionReference {
    directory_path: String,
    name: String,
    directory: bool,
}

fn collection_references(paths: &Value) -> Result<Vec<CollectionReference>> {
    let paths = paths
        .as_array()
        .filter(|paths| !paths.is_empty())
        .ok_or("Choose at least one file or folder path.")?;
    paths
        .iter()
        .map(|path| {
            let path = path.as_str().ok_or("Choose an absolute path.")?;
            let resolve = || -> Result<CollectionReference> {
                let input = local::absolute(path).map_err(message)?;
                if !local::is_local_location(input) {
                    return Err("Choose a local file or folder.".to_owned());
                }
                let original = input.canonicalize().map_err(message)?;
                if !local::is_local_location(&original) {
                    return Err("Choose a local file or folder.".to_owned());
                }
                let metadata = original.metadata().map_err(message)?;
                if !(metadata.is_file() || metadata.is_dir()) {
                    return Err("Choose a regular file or folder.".to_owned());
                }
                let parent = original.parent().ok_or("Choose an item within a drive.")?;
                let name = original
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or("This item's name cannot be represented as text.")?;
                Ok(CollectionReference {
                    directory_path: local::display_path(parent).map_err(message)?,
                    name: name.to_owned(),
                    directory: metadata.is_dir(),
                })
            };
            resolve().map_err(|problem| format!("Could not reference {path}. {problem}"))
        })
        .collect()
}

struct ReviewedFile {
    path: PathBuf,
    identity: same_file::Handle,
    directory: bool,
    modified: SystemTime,
    size: u64,
}

impl ReviewedFile {
    fn capture(path: PathBuf) -> Result<Self> {
        let meta = fs::symlink_metadata(&path).map_err(message)?;
        if local::is_link(&meta) || !(meta.is_file() || meta.is_dir()) {
            return Err("MCP confirmation requires a regular file or folder.".to_owned());
        }
        Ok(Self {
            identity: same_file::Handle::from_path(&path).map_err(message)?,
            path,
            directory: meta.is_dir(),
            modified: meta.modified().map_err(message)?,
            size: meta.len(),
        })
    }

    fn verify(&self) -> Result<()> {
        let current = Self::capture(self.path.clone())?;
        if current.identity != self.identity
            || current.directory != self.directory
            || current.modified != self.modified
            || current.size != self.size
        {
            return Err("A file operation target changed. Submit a new MCP request.".to_owned());
        }
        Ok(())
    }
}

fn delete_targets(paths: &Value) -> Result<Vec<ReviewedFile>> {
    let paths = paths.as_array().ok_or("Choose file or folder paths.")?;
    if paths.is_empty() {
        return Err("Choose file or folder paths.".to_owned());
    }
    let mut targets: Vec<ReviewedFile> = Vec::new();
    for path in paths {
        let input =
            local::absolute(path.as_str().ok_or("Choose an absolute path.")?).map_err(message)?;
        let parent = input
            .parent()
            .ok_or("A filesystem root cannot be deleted.")?
            .canonicalize()
            .map_err(message)?;
        let target = parent.join(
            input
                .file_name()
                .ok_or("A filesystem root cannot be deleted.")?,
        );
        if targets
            .iter()
            .any(|earlier| earlier.path.starts_with(&target) || target.starts_with(&earlier.path))
        {
            return Err("Choose distinct deletion targets without overlap.".to_owned());
        }
        targets.push(ReviewedFile::capture(target)?);
    }
    Ok(targets)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_profile_lease_has_one_owner_and_is_reusable() {
        let temporary = tempfile::tempdir().unwrap();
        let profile = McpProfile {
            account: "lease-fixture".into(),
            directory: temporary.path().join("mcp"),
        };
        let lease = profile.lock().unwrap();
        assert_eq!(profile.lock().unwrap_err(), MCP_IN_USE);
        drop(lease);
        assert!(profile.lock().is_ok());
    }

    #[test]
    fn a_loopback_listener_rebinds_to_the_same_port_after_it_closes() {
        let listener = bind_loopback(0).unwrap();
        let address = listener.local_addr().unwrap();
        assert!(address.ip().is_loopback());
        assert_eq!(
            bind_loopback(address.port()).unwrap_err().kind(),
            io::ErrorKind::AddrInUse
        );
        drop(listener);
        assert_eq!(
            bind_loopback(address.port()).unwrap().local_addr().unwrap(),
            address
        );
    }

    #[test]
    fn file_confirmation_detects_a_replaced_source_or_destination() {
        let home = tempfile::tempdir().unwrap();
        let source = home.path().join("source.txt");
        let destination = home.path().join("target.txt");
        fs::write(&source, "original").unwrap();
        let paths = ChangePaths {
            source: source.to_str().unwrap().to_owned(),
            destination: destination.to_str().unwrap().to_owned(),
        };
        let review = LocalChange::capture(&paths).unwrap();
        review.verify().unwrap();
        fs::write(&destination, "arrived after confirmation").unwrap();
        assert!(review.verify().is_err());

        let review = LocalChange::capture(&paths).unwrap();
        review.verify().unwrap();
        fs::rename(&source, home.path().join("previous.txt")).unwrap();
        fs::write(&source, "replaced").unwrap();
        assert!(review.verify().is_err());
        assert_eq!(
            fs::read_to_string(&destination).unwrap(),
            "arrived after confirmation"
        );
    }

    #[test]
    fn resolves_local_collection_paths_and_rejects_invalid_batches() {
        let home = tempfile::tempdir().unwrap();
        let nested = home.path().join("folder");
        fs::create_dir(&nested).unwrap();
        let first = home.path().join("same.txt");
        let second = nested.join("same.txt");
        fs::write(&first, "first").unwrap();
        fs::write(&second, "second").unwrap();
        let names = collection_references(&json!([first, nested, second])).unwrap();
        let original_parent = local::display_path(&home.path().canonicalize().unwrap()).unwrap();
        assert_eq!(names[0].directory_path, original_parent);
        assert_eq!(names[0].name, names[2].name);
        assert_ne!(names[0].directory_path, names[2].directory_path);
        assert!(names[1].directory);
        assert!(!names[0].directory && !names[2].directory);
        assert!(collection_references(&json!([first, nested.join("missing.txt")])).is_err());
        assert!(collection_references(&json!(["relative.txt"])).is_err());
        assert!(collection_references(&json!([])).is_err());
        assert_eq!(fs::read_to_string(&first).unwrap(), "first");
        assert_eq!(fs::read_to_string(&second).unwrap(), "second");
    }
}
