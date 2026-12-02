use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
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
    pub(super) plugin: String,
    pub(super) source: String,
    pub(super) root: String,
    pub(super) address: String,
    pub(super) connection: String,
    pub(super) byte_preview: AsyncMutex<Option<super::streams::BytePreview>>,
    pub(super) byte_generation: AtomicU64,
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
    closing: AtomicBool,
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
        let slot = {
            let mut slots = lock(&self.slots);
            if self.closing.load(Ordering::Acquire) {
                return Err(Failure::new("cancelled", "Dirlume is closing."));
            }
            slots
                .entry(package.manifest.id.clone())
                .or_insert_with(|| {
                    Arc::new(AsyncMutex::new(Slot {
                        worker: None,
                        checked_out: Instant::now(),
                    }))
                })
                .clone()
        };
        let mut slot = slot.lock().await;
        if self.closing.load(Ordering::Acquire) {
            return Err(Failure::new("cancelled", "Dirlume is closing."));
        }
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
                plugin: package.manifest.id.clone(),
                source: source.into(),
                root: opened.root.reference.clone(),
                address: opened.root.name.clone(),
                connection: profile.as_str().unwrap_or("default").into(),
                byte_preview: AsyncMutex::new(None),
                byte_generation: AtomicU64::new(0),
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
                "sourceClosed",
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
            let close = session.worker.request_with_timeout(
                "closeSource",
                json!({ "session": session.remote }),
                vec![],
                &cancel,
                Duration::from_secs(2),
            );
            if close
                .await
                .is_err_and(|error| error.code == "requestTimeout")
            {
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

    pub(crate) async fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
        lock(&self.sessions).clear();
        let slots = std::mem::take(&mut *lock(&self.slots));
        let mut closing = tokio::task::JoinSet::new();
        for slot in slots.into_values() {
            closing.spawn(async move {
                if let Some(worker) = slot.lock().await.worker.take() {
                    worker.shutdown().await;
                }
            });
        }
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            while closing.join_next().await.is_some() {}
        })
        .await;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extensions::package::tests::Fixture;

    #[tokio::test]
    async fn signed_worker_shares_startup_streams_files_and_recovers_from_a_crash() {
        let mut fixture = Fixture::new();
        fixture.compile_worker();
        let package = fixture.open().unwrap();
        let host = ExtensionHost::default();
        assert!(lock(&host.slots).is_empty());
        assert!(package.help_text("help/en.md").unwrap().contains("Example"));
        assert!(lock(&host.slots).is_empty());
        let (left, right) = tokio::join!(
            host.open_source(&package, "source", Value::Null),
            host.open_source(&package, "source", Value::Null)
        );
        let left = host.session(left.unwrap().session).unwrap();
        let right = host.session(right.unwrap().session).unwrap();
        assert!(Arc::ptr_eq(&left.worker, &right.worker));
        let first = left.list("root", None).await.unwrap();
        let second = left.list("root", first.cursor.as_deref()).await.unwrap();
        assert!(second.nodes.is_empty());
        assert!(second.cursor.is_none());
        let node = &first.nodes[0];
        assert_eq!(node.reference, "ref/opaque");
        let page = left.byte_page(&node.reference, 3).await.unwrap();
        assert_eq!(page.data, b"ple");
        assert_eq!(page.length, 6);
        let canceled_read = CancellationToken::new();
        let mut partial = Vec::new();
        let stopped = left
            .copy_to(node, &mut partial, 8192, &canceled_read, |_, _| {
                canceled_read.cancel()
            })
            .await
            .unwrap_err();
        assert_eq!(stopped.code, "cancelled");
        assert_eq!(partial, b"sam");
        let mut bytes = Vec::new();
        let token = CancellationToken::new();
        let revision = left
            .copy_to(node, &mut bytes, 8192, &token, |_, _| {})
            .await
            .unwrap();
        assert_eq!(bytes, b"sample");
        let updated = left
            .write_file(&node.reference, revision.as_deref(), b"changed", &token)
            .await
            .unwrap();
        assert_eq!(updated.as_deref(), Some("2"));
        let conflict = left
            .write_file(
                &node.reference,
                revision.as_deref(),
                b"unsaved draft",
                &token,
            )
            .await
            .unwrap_err();
        assert_eq!(conflict.code, "conflict");
        let cancel = CancellationToken::new();
        let (result, ()) = tokio::join!(
            left.worker.request("wait", Value::Null, vec![], &cancel),
            async {
                tokio::time::sleep(Duration::from_millis(20)).await;
                cancel.cancel();
            }
        );
        assert_eq!(result.unwrap_err().code, "cancelled");
        assert_eq!(
            right.stat("ref/opaque").await.unwrap().revision.as_deref(),
            Some("2")
        );
        let failure = left
            .worker
            .request("crash", Value::Null, vec![], &token)
            .await
            .unwrap_err();
        assert_eq!(failure.code, "workerUnavailable");
        let reopened = host
            .open_source(&package, "source", Value::Null)
            .await
            .unwrap();
        let replacement = host.session(reopened.session).unwrap();
        assert!(!Arc::ptr_eq(&left.worker, &replacement.worker));
        assert_eq!(
            replacement
                .stat("ref/opaque")
                .await
                .unwrap()
                .revision
                .as_deref(),
            Some("1")
        );
        host.shutdown().await;
        assert!(!replacement.worker.is_running());
    }

    #[tokio::test]
    async fn retained_source_survives_idle_reaping_and_closes_after_release() {
        let mut fixture = Fixture::new();
        fixture.compile_worker();
        let package = fixture.open().unwrap();
        let host = ExtensionHost::default();
        let session = host
            .open_source(&package, "source", Value::Null)
            .await
            .unwrap()
            .session;
        let worker = Arc::downgrade(&host.session(session).unwrap().worker);
        lock(&host.sessions).get_mut(&session).unwrap().touched = Instant::now() - SESSION_GRACE;
        host.retain(&[session]);
        host.reap().await;
        assert!(host.session(session).is_ok());
        host.retain(&[]);
        lock(&host.sessions).get_mut(&session).unwrap().touched = Instant::now() - SESSION_GRACE;
        let slot = lock(&host.slots).get("example").unwrap().clone();
        slot.lock().await.checked_out = Instant::now() - WORKER_GRACE;
        host.reap().await;
        assert!(host.session(session).is_err());
        assert!(worker.upgrade().is_none_or(|worker| !worker.is_running()));
        let reopened = host
            .open_source(&package, "source", Value::Null)
            .await
            .unwrap();
        assert_eq!(
            host.session(reopened.session)
                .unwrap()
                .stat("ref/opaque")
                .await
                .unwrap()
                .name,
            "sample.txt"
        );
        host.shutdown().await;
    }
}
