use std::{
    collections::{BTreeSet, HashMap},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard, Weak,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{
    io::{self, AsyncRead, AsyncWrite},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, Mutex as AsyncMutex},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

use super::{
    package::Package,
    wire::{self, Frame},
};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(8);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const WRITE_TIMEOUT: Duration = Duration::from_secs(2);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const ABANDONED_LIMIT: usize = 128;
const PENDING_LIMIT: usize = 256;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Failure {
    pub code: String,
    pub message: String,
}

impl Failure {
    pub(super) fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    fn unavailable() -> Self {
        Self::new(
            "workerUnavailable",
            "The extension worker disconnected. Retry the operation to reconnect.",
        )
    }

    fn protocol() -> Self {
        Self::new(
            "protocol",
            "The extension worker returned an invalid or unexpected response.",
        )
    }

    fn cancelled() -> Self {
        Self::new("cancelled", "The extension operation was canceled.")
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

type Reply = Result<Frame, Failure>;

#[derive(Default)]
struct Pending {
    waiting: HashMap<u64, oneshot::Sender<Reply>>,
    abandoned: BTreeSet<u64>,
}

pub(super) struct Worker {
    stdin: AsyncMutex<ChildStdin>,
    child: AsyncMutex<Child>,
    pending: Mutex<Pending>,
    next_id: AtomicU64,
    alive: AtomicBool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hello {
    plugin_id: String,
    protocol_version: u16,
}

async fn negotiate(
    plugin_id: &str,
    versions: &[u16],
    stdin: &mut (impl AsyncWrite + Unpin),
    stdout: &mut (impl AsyncRead + Unpin),
) -> Result<(), Failure> {
    wire::write(
        stdin,
        &Frame::new("hello", None, json!({ "versions": [1] }), vec![]),
    )
    .await
    .map_err(|_| Failure::unavailable())?;
    let reply = wire::read(stdout)
        .await
        .map_err(|_| Failure::protocol())?
        .ok_or_else(Failure::unavailable)?;
    if reply.header.kind != "hello" || reply.header.id.is_some() || !reply.payload.is_empty() {
        return Err(Failure::protocol());
    }
    let hello: Hello =
        serde_json::from_value(reply.header.data).map_err(|_| Failure::protocol())?;
    if hello.plugin_id != plugin_id
        || hello.protocol_version != 1
        || !versions.contains(&hello.protocol_version)
    {
        return Err(Failure::protocol());
    }
    Ok(())
}

impl Worker {
    pub(super) async fn start(package: &Package) -> Result<Arc<Self>, Failure> {
        let verified = package.clone();
        let executable = tokio::task::spawn_blocking(move || verified.executable())
            .await
            .map_err(|_| Failure::new("invalidPackage", "Could not verify the extension worker."))?
            .map_err(|error| Failure::new("invalidPackage", &error.to_string()))?;
        let mut command = Command::new(&executable);
        command
            .current_dir(executable.parent().ok_or_else(Failure::protocol)?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW

        let mut child = command.spawn().map_err(|_| Failure::unavailable())?;
        let mut stdin = child.stdin.take().ok_or_else(Failure::protocol)?;
        let mut stdout = child.stdout.take().ok_or_else(Failure::protocol)?;
        let mut stderr = child.stderr.take().ok_or_else(Failure::protocol)?;
        // Diagnostics never share the framing stream or delay the worker if the user has no log viewer open.
        tokio::spawn(async move {
            let _ = io::copy(&mut stderr, &mut io::sink()).await;
        });
        timeout(
            STARTUP_TIMEOUT,
            negotiate(
                &package.manifest.id,
                &package.manifest.protocol_versions,
                &mut stdin,
                &mut stdout,
            ),
        )
        .await
        .map_err(|_| {
            Failure::new(
                "startupTimeout",
                "The extension did not complete its startup handshake.",
            )
        })??;
        let worker = Arc::new(Self {
            stdin: AsyncMutex::new(stdin),
            child: AsyncMutex::new(child),
            pending: Mutex::new(Pending::default()),
            next_id: AtomicU64::new(1),
            alive: AtomicBool::new(true),
        });
        tokio::spawn(Self::read_replies(Arc::downgrade(&worker), stdout));
        Ok(worker)
    }

    fn pending(&self) -> MutexGuard<'_, Pending> {
        self.pending
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    pub(super) fn is_running(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    fn fail(&self, failure: Failure) {
        self.alive.store(false, Ordering::Release);
        let mut pending = self.pending();
        for (_, sender) in pending.waiting.drain() {
            let _ = sender.send(Err(failure.clone()));
        }
        pending.abandoned.clear();
    }

    async fn read_replies(worker: Weak<Self>, mut reader: impl AsyncRead + Unpin) {
        loop {
            let reply = wire::read(&mut reader).await;
            let Some(worker) = worker.upgrade() else {
                break;
            };
            match reply {
                Ok(Some(frame)) => {
                    if let Err(failure) = worker.deliver(frame) {
                        worker.fail(failure);
                        let _ = worker.child.lock().await.start_kill();
                        break;
                    }
                }
                result => {
                    worker.fail(if result.is_ok() {
                        Failure::unavailable()
                    } else {
                        Failure::protocol()
                    });
                    let _ = worker.child.lock().await.start_kill();
                    break;
                }
            }
        }
    }

    fn deliver(&self, frame: Frame) -> Result<(), Failure> {
        let id = frame.header.id.ok_or_else(Failure::protocol)?;
        let result = match frame.header.kind.as_str() {
            "result" => Ok(frame),
            "error" if frame.payload.is_empty() => {
                let failure: Failure =
                    serde_json::from_value(frame.header.data).map_err(|_| Failure::protocol())?;
                if failure.code.is_empty() || failure.message.len() > 8192 {
                    return Err(Failure::protocol());
                }
                Err(failure)
            }
            _ => return Err(Failure::protocol()),
        };
        let mut pending = self.pending();
        if let Some(reply) = pending.waiting.remove(&id) {
            let _ = reply.send(result);
        } else if !pending.abandoned.remove(&id) {
            return Err(Failure::protocol());
        }
        Ok(())
    }

    async fn send(&self, frame: &Frame) -> Result<(), Failure> {
        timeout(WRITE_TIMEOUT, async {
            let mut stdin = self.stdin.lock().await;
            wire::write(&mut *stdin, frame).await
        })
        .await
        .map_err(|_| Failure::unavailable())?
        .map_err(|_| Failure::unavailable())
    }

    async fn abandon(&self, id: u64) {
        let exhausted = {
            let mut pending = self.pending();
            if pending.waiting.remove(&id).is_none() {
                return;
            }
            pending.abandoned.insert(id);
            pending.abandoned.len() >= ABANDONED_LIMIT
        };
        if exhausted
            || self
                .send(&Frame::new("cancel", Some(id), Value::Null, vec![]))
                .await
                .is_err()
        {
            self.fail(Failure::unavailable());
            let _ = self.child.lock().await.start_kill();
        }
    }

    pub(super) async fn request(
        &self,
        method: &str,
        args: Value,
        payload: Vec<u8>,
        cancel: &CancellationToken,
    ) -> Reply {
        self.request_with_timeout(method, args, payload, cancel, REQUEST_TIMEOUT)
            .await
    }

    pub(super) async fn request_with_timeout(
        &self,
        method: &str,
        args: Value,
        payload: Vec<u8>,
        cancel: &CancellationToken,
        deadline: Duration,
    ) -> Reply {
        if cancel.is_cancelled() {
            return Err(Failure::cancelled());
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        {
            let mut pending = self.pending();
            if !self.is_running() {
                return Err(Failure::unavailable());
            }
            if pending.waiting.len() >= PENDING_LIMIT {
                return Err(Failure::new(
                    "busy",
                    "The extension is busy. Retry the operation.",
                ));
            }
            pending.waiting.insert(id, sender);
        }
        let frame = Frame::new(
            "request",
            Some(id),
            json!({ "method": method, "args": args }),
            payload,
        );
        if let Err(failure) = self.send(&frame).await {
            self.fail(failure.clone());
            let _ = self.child.lock().await.start_kill();
            return Err(failure);
        }
        tokio::select! {
            response = timeout(deadline, receiver) => match response {
                Ok(Ok(result)) => result,
                Ok(Err(_)) => Err(Failure::unavailable()),
                Err(_) => {
                    self.abandon(id).await;
                    Err(Failure::new("requestTimeout", "The extension did not finish the requested operation in time."))
                }
            },
            _ = cancel.cancelled() => {
                self.abandon(id).await;
                Err(Failure::cancelled())
            },
        }
    }

    pub(super) async fn shutdown(&self) {
        self.fail(Failure::unavailable());
        let _ = self
            .send(&Frame::new("shutdown", None, Value::Null, vec![]))
            .await;
        let mut child = self.child.lock().await;
        if timeout(SHUTDOWN_TIMEOUT, child.wait()).await.is_err() {
            let _ = child.kill().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn negotiates_the_declared_protocol_and_plugin_identity() {
        for (plugin, version, declared, expected) in [
            ("example", 1, vec![1], true),
            ("impostor", 1, vec![1], false),
            ("example", 2, vec![1, 2], false),
            ("example", 1, vec![2], false),
        ] {
            let (client, mut server) = io::duplex(1024);
            let (mut reader, mut writer) = io::split(client);
            let server = tokio::spawn(async move {
                let hello = wire::read(&mut server).await.unwrap().unwrap();
                assert_eq!(hello.header.kind, "hello");
                assert_eq!(hello.header.data, json!({ "versions": [1] }));
                wire::write(
                    &mut server,
                    &Frame::new(
                        "hello",
                        None,
                        json!({ "pluginId": plugin, "protocolVersion": version }),
                        vec![],
                    ),
                )
                .await
                .unwrap();
            });
            assert_eq!(
                negotiate("example", &declared, &mut writer, &mut reader)
                    .await
                    .is_ok(),
                expected
            );
            server.await.unwrap();
        }
    }
}
