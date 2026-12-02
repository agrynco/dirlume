use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;

use super::{
    package::Package,
    wire::Frame,
    worker::{Failure, Worker},
};

const SESSION_GRACE: Duration = Duration::from_secs(12);
const WORKER_GRACE: Duration = Duration::from_secs(6);

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Node {
    pub reference: String,
    pub name: String,
    pub kind: NodeKind,
    pub capabilities: BTreeSet<Capability>,
    pub size: Option<u64>,
    pub modified: Option<i64>,
    pub mime_type: Option<String>,
    pub revision: Option<String>,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum NodeKind {
    File,
    Folder,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Capability {
    Read,
    Write,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Page {
    nodes: Vec<Node>,
    cursor: Option<String>,
}

#[derive(Deserialize)]
struct Opened {
    session: String,
    root: Node,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenedSource {
    pub session: u32,
    pub root: Node,
}

pub(crate) struct Session {
    pub(super) worker: Arc<Worker>,
    pub(super) remote: String,
}

struct SessionEntry {
    session: Arc<Session>,
    retained: bool,
    touched: Instant,
}

struct Slot {
    worker: Option<Arc<Worker>>,
    checked_out: Instant,
}

type Slots = HashMap<String, Arc<AsyncMutex<Slot>>>;

#[derive(Default)]
pub struct ExtensionHost {
    slots: Mutex<Slots>,
    sessions: Mutex<HashMap<u32, SessionEntry>>,
    next: AtomicU32,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn invalid_response() -> Failure {
    Failure::new(
        "protocol",
        "The extension returned invalid file source metadata.",
    )
}

pub(super) fn valid_reference(reference: &str) -> bool {
    !reference.is_empty() && reference.len() <= 4096 && !reference.contains('\0')
}

fn valid_node(node: &Node) -> bool {
    valid_reference(&node.reference)
        && !node.name.trim().is_empty()
        && node.name.len() <= 512
        && !node.name.chars().any(char::is_control)
        && node
            .revision
            .as_ref()
            .is_none_or(|revision| valid_reference(revision))
        && node
            .mime_type
            .as_ref()
            .is_none_or(|mime| mime.len() <= 256 && mime.contains('/'))
}

fn unpack<T: DeserializeOwned>(reply: Frame) -> Result<T, Failure> {
    if !reply.payload.is_empty() {
        return Err(invalid_response());
    }
    serde_json::from_value(reply.header.data).map_err(|_| invalid_response())
}

impl ExtensionHost {
    pub(super) async fn worker(&self, package: &Package) -> Result<Arc<Worker>, Failure> {
        let slot = lock(&self.slots)
            .entry(package.manifest.id.clone())
            .or_insert_with(|| {
                Arc::new(AsyncMutex::new(Slot {
                    worker: None,
                    checked_out: Instant::now(),
                }))
            })
            .clone();
        let mut slot = slot.lock().await;
        slot.checked_out = Instant::now();
        if let Some(worker) = &slot.worker {
            if worker.is_running() {
                return Ok(worker.clone());
            }
        }
        if let Some(old) = slot.worker.take() {
            old.shutdown().await;
        }
        let worker = Worker::start(package).await?;
        slot.worker = Some(worker.clone());
        Ok(worker)
    }

    pub(super) async fn open_source(
        &self,
        package: &Package,
        source: &str,
        profile: Value,
    ) -> Result<OpenedSource, Failure> {
        if !package
            .manifest
            .sources
            .iter()
            .any(|item| item.id == source)
        {
            return Err(Failure::new(
                "staleReference",
                "The installed extension no longer provides this source.",
            ));
        }
        let worker = self.worker(package).await?;
        let reply = worker
            .request(
                "openSource",
                json!({ "source": source, "profile": profile }),
                vec![],
                &CancellationToken::new(),
            )
            .await?;
        let opened: Opened = unpack(reply)?;
        if !valid_reference(&opened.session)
            || opened.root.kind != NodeKind::Folder
            || !valid_node(&opened.root)
        {
            return Err(invalid_response());
        }
        let entry = SessionEntry {
            session: Arc::new(Session {
                worker,
                remote: opened.session,
            }),
            retained: false,
            touched: Instant::now(),
        };
        let id = self.next.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        lock(&self.sessions).insert(id, entry);
        Ok(OpenedSource {
            session: id,
            root: opened.root,
        })
    }

    pub(crate) fn session(&self, id: u32) -> Result<Arc<Session>, Failure> {
        let mut sessions = lock(&self.sessions);
        let session = sessions.get_mut(&id).ok_or_else(|| {
            Failure::new(
                "staleReference",
                "This extension source is closed. Open it again to reconnect.",
            )
        })?;
        if !session.session.worker.is_running() {
            sessions.remove(&id);
            return Err(Failure::new(
                "workerUnavailable",
                "The extension worker disconnected. Open the source again to reconnect.",
            ));
        }
        session.touched = Instant::now();
        Ok(session.session.clone())
    }

    pub(super) fn retain(&self, ids: &[u32]) {
        let ids: BTreeSet<_> = ids.iter().copied().collect();
        for (id, entry) in &mut *lock(&self.sessions) {
            let retained = ids.contains(id);
            if entry.retained && !retained {
                entry.touched = Instant::now();
            }
            entry.retained = retained;
        }
    }

    pub(super) async fn reap(&self) {
        let expired = {
            let mut sessions = lock(&self.sessions);
            sessions
                .extract_if(|_, entry| {
                    !entry.retained
                        && Arc::strong_count(&entry.session) == 1
                        && entry.touched.elapsed() >= SESSION_GRACE
                })
                .map(|(_, entry)| entry.session)
                .collect::<Vec<_>>()
        };
        for session in expired {
            let cancel = CancellationToken::new();
            let close = session.worker.request(
                "closeSource",
                json!({ "session": session.remote }),
                vec![],
                &cancel,
            );
            if tokio::time::timeout(Duration::from_secs(2), close)
                .await
                .is_err()
            {
                cancel.cancel();
                session.worker.shutdown().await;
            }
        }

        let slots: Vec<_> = lock(&self.slots).values().cloned().collect();
        for slot in slots {
            let mut slot = slot.lock().await;
            if let Some(worker) = &slot.worker {
                if Arc::strong_count(worker) == 1 && slot.checked_out.elapsed() >= WORKER_GRACE {
                    let worker = slot.worker.take().expect("worker was present");
                    worker.shutdown().await;
                }
            }
        }
    }
}

impl Session {
    pub(super) async fn list(&self, folder: &str, cursor: Option<&str>) -> Result<Page, Failure> {
        if !valid_reference(folder) || cursor.is_some_and(|value| !valid_reference(value)) {
            return Err(Failure::new(
                "staleReference",
                "The extension folder reference is invalid.",
            ));
        }
        let args = json!({ "session": self.remote, "folder": folder, "cursor": cursor });
        let reply = self
            .worker
            .request("list", args, vec![], &CancellationToken::new())
            .await?;
        let page: Page = unpack(reply)?;
        if page.nodes.len() > 2048
            || page.nodes.iter().any(|node| !valid_node(node))
            || page
                .cursor
                .as_ref()
                .is_some_and(|value| !valid_reference(value) || cursor == Some(value))
        {
            return Err(invalid_response());
        }
        Ok(page)
    }

    pub(crate) async fn stat(&self, reference: &str) -> Result<Node, Failure> {
        if !valid_reference(reference) {
            return Err(Failure::new(
                "staleReference",
                "The extension file reference is invalid.",
            ));
        }
        let args = json!({ "session": self.remote, "node": reference });
        let reply = self
            .worker
            .request("stat", args, vec![], &CancellationToken::new())
            .await?;
        let node: Node = unpack(reply)?;
        if !valid_node(&node) || node.reference != reference {
            return Err(invalid_response());
        }
        Ok(node)
    }
}
