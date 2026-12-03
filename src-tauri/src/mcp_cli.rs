use std::{
    fs::TryLockError,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{redirect::Policy, Certificate, Client, StatusCode};
use tokio::time::{self, Instant};

use crate::mcp_instances::{self, Instance};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(45);
const DISCOVERY_INTERVAL: Duration = Duration::from_millis(100);
const MAX_MESSAGE_SIZE: usize = 2 * 1024 * 1024;

pub fn run() -> i32 {
    let result = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())
        .and_then(|runtime| runtime.block_on(serve()));
    match result {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("dirlume-mcp: {error}");
            1
        }
    }
}

async fn serve() -> Result<(), String> {
    let root = mcp_instances::directory().map_err(|error| error.to_string())?;
    let instance = select_instance(&root).await?;
    let endpoint = instance.endpoint().expect("selected instance is ready");
    let certificate = URL_SAFE_NO_PAD
        .decode(&endpoint.certificate)
        .map_err(|_| "The selected Dirlume instance has an invalid certificate.")?;
    let certificate = Certificate::from_der(&certificate).map_err(|error| error.to_string())?;
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .http1_only()
        .tls_built_in_root_certs(false)
        .add_root_certificate(certificate)
        .connect_timeout(Duration::from_secs(2))
        .build()
        .map_err(|error| error.to_string())?;
    let address = format!("https://127.0.0.1:{}/mcp", endpoint.port);
    let (sender, mut receiver) = tokio::sync::mpsc::channel::<io::Result<Vec<u8>>>(1);

    // A dedicated reader lets the bridge exit on disconnect even while the client holds stdin open.
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        loop {
            let line = match read_message(&mut stdin) {
                Ok(Some(line)) => Ok(line),
                Ok(None) => break,
                Err(error) => {
                    let _ = sender.blocking_send(Err(error));
                    break;
                }
            };
            if sender.blocking_send(line).is_err() {
                break;
            }
        }
    });

    let mut stdout = io::stdout().lock();
    let disconnected = wait_for_disconnect(&instance);
    tokio::pin!(disconnected);
    loop {
        let request = tokio::select! {
            () = &mut disconnected => return Err(disconnect_message()),
            line = receiver.recv() => match line {
                Some(line) => line.map_err(|error| error.to_string())?,
                None => return Ok(()),
            },
        };
        let relay = async {
            let response = client
                .post(&address)
                .bearer_auth(&endpoint.token)
                .header("content-type", "application/json")
                .header("accept", "application/json, text/event-stream")
                .body(request)
                .send()
                .await
                .map_err(|_| disconnect_message())?;
            match response.status() {
                StatusCode::ACCEPTED => Ok(None),
                StatusCode::OK => response
                    .bytes()
                    .await
                    .map(Some)
                    .map_err(|_| disconnect_message()),
                _ => Err(disconnect_message()),
            }
        };
        let response = tokio::select! {
            () = &mut disconnected => return Err(disconnect_message()),
            response = relay => response?,
        };
        if let Some(response) = response {
            stdout
                .write_all(&response)
                .and_then(|()| stdout.write_all(b"\n"))
                .and_then(|()| stdout.flush())
                .map_err(|error| error.to_string())?;
        }
    }
}

fn read_message(input: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    use io::Read;

    let mut message = Vec::new();
    if input
        .take((MAX_MESSAGE_SIZE + 3) as u64)
        .read_until(b'\n', &mut message)?
        == 0
    {
        return Ok(None);
    }
    if message.last() == Some(&b'\n') {
        message.pop();
        if message.last() == Some(&b'\r') {
            message.pop();
        }
    }
    if message.len() > MAX_MESSAGE_SIZE {
        return Err(io::Error::other("The MCP message exceeds 2 MiB."));
    }
    Ok(Some(message))
}

async fn wait_for_disconnect(instance: &Instance) {
    while instance.is_running() {
        time::sleep(DISCOVERY_INTERVAL).await;
    }
}

fn disconnect_message() -> String {
    "The selected Dirlume instance disconnected. Open a new MCP session to reconnect.".into()
}

async fn select_instance(root: &Path) -> Result<Instance, String> {
    let lock = mcp_instances::launch_lock(root).map_err(|error| error.to_string())?;
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                time::sleep(DISCOVERY_INTERVAL).await;
            }
            Err(TryLockError::WouldBlock) => {
                return Err("Timed out waiting for another MCP session to start Dirlume.".into());
            }
            Err(TryLockError::Error(error)) => return Err(error.to_string()),
        }
    }

    let mut launched: Option<Child> = None;
    loop {
        if let Some(instance) = mcp_instances::latest(root).map_err(|error| error.to_string())? {
            if instance.endpoint().is_some() {
                return Ok(instance);
            }
        } else if let Some(child) = &mut launched {
            if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
                return Err(format!(
                    "Dirlume exited before the workspace was ready ({status})."
                ));
            }
        } else {
            launched = Some(launch_desktop()?);
        }
        if Instant::now() >= deadline {
            return Err("Timed out waiting for the Dirlume workspace.".into());
        }
        time::sleep(DISCOVERY_INTERVAL).await;
    }
}

fn launch_desktop() -> Result<Child, String> {
    #[cfg(windows)]
    if crate::windows_elevation::is_elevated() {
        return Err(
            "Start the MCP client without administrator privileges to launch Dirlume.".into(),
        );
    }

    let program = desktop_program().map_err(|error| error.to_string())?;
    Command::new(&program)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Could not start Dirlume ({}): {error}", program.display()))
}

fn desktop_program() -> io::Result<PathBuf> {
    let current = std::env::current_exe()?;
    #[cfg(target_os = "linux")]
    if let (Some(appimage), Some(appdir)) =
        (std::env::var_os("APPIMAGE"), std::env::var_os("APPDIR"))
    {
        if current.starts_with(appdir) {
            return Ok(PathBuf::from(appimage));
        }
    }
    Ok(current.with_file_name(format!("dirlume{}", std::env::consts::EXE_SUFFIX)))
}
