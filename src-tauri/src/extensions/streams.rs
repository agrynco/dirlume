use std::{
    io::SeekFrom,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

use super::{
    host::{valid_reference, Capability, Node, NodeKind, Session},
    wire::{Frame, PAYLOAD_LIMIT},
    worker::Failure,
};
use crate::protocol::{BytePage, BYTE_PAGE_SIZE};

pub(super) struct BytePreview {
    reference: String,
    revision: Option<String>,
    generation: u64,
    created: Instant,
    file: tokio::fs::File,
    length: u64,
}

#[derive(Deserialize)]
struct Stream {
    stream: String,
    revision: Option<String>,
}

#[derive(Deserialize)]
struct Chunk {
    eof: bool,
}

#[derive(Deserialize)]
struct Saved {
    revision: Option<String>,
}

fn protocol() -> Failure {
    Failure::new(
        "protocol",
        "The extension returned an invalid stream response.",
    )
}

fn result<T: serde::de::DeserializeOwned>(frame: Frame) -> Result<T, Failure> {
    if !frame.payload.is_empty() {
        return Err(protocol());
    }
    serde_json::from_value(frame.header.data).map_err(|_| protocol())
}

fn write_failure() -> Failure {
    Failure::new(
        "writeFailed",
        "Could not write the extension file to its destination.",
    )
}

impl Session {
    pub(super) async fn byte_page(
        &self,
        reference: &str,
        offset: u64,
    ) -> Result<BytePage, Failure> {
        let node = self.stat(reference).await?;
        let mut preview = self.byte_preview.lock().await;
        let generation = self.byte_generation.load(Ordering::Acquire);
        if !preview.as_ref().is_some_and(|cached| {
            cached.reference == reference
                && cached.revision == node.revision
                && cached.generation == generation
                && cached.created.elapsed()
                    < Duration::from_secs(if node.revision.is_some() { 60 } else { 5 })
        }) {
            let staged = tokio::task::spawn_blocking(tempfile::tempfile)
                .await
                .map_err(|_| write_failure())?
                .map_err(|_| write_failure())?;
            let mut file = tokio::fs::File::from_std(staged);
            let revision = self
                .copy_to(
                    &node,
                    &mut file,
                    u64::MAX,
                    &CancellationToken::new(),
                    |_, _| {},
                )
                .await?;
            let length = file.metadata().await.map_err(|_| write_failure())?.len();
            *preview = Some(BytePreview {
                reference: reference.into(),
                revision,
                generation,
                created: Instant::now(),
                file,
                length,
            });
        }
        let preview = preview.as_mut().expect("preview is available");
        let offset = offset.min(preview.length);
        let mut data = vec![0; BYTE_PAGE_SIZE.min(preview.length - offset) as usize];
        preview
            .file
            .seek(SeekFrom::Start(offset))
            .await
            .map_err(|_| write_failure())?;
        preview
            .file
            .read_exact(&mut data)
            .await
            .map_err(|_| write_failure())?;
        Ok(BytePage {
            length: preview.length,
            data,
        })
    }

    async fn close_stream(&self, method: &str, stream: &str) {
        let cancel = CancellationToken::new();
        let cleanup = self.worker.request_with_timeout(
            method,
            json!({ "session": self.remote, "stream": stream }),
            vec![],
            &cancel,
            Duration::from_secs(2),
        );
        let _ = cleanup.await;
    }

    pub(crate) async fn copy_to(
        &self,
        node: &Node,
        destination: &mut (impl AsyncWrite + Unpin),
        limit: u64,
        cancel: &CancellationToken,
        mut progress: impl FnMut(u64, Option<u64>),
    ) -> Result<Option<String>, Failure> {
        if node.kind != NodeKind::File || !node.capabilities.contains(&Capability::Read) {
            return Err(Failure::new(
                "unsupported",
                "The extension does not allow reading this item.",
            ));
        }
        if node.size.is_some_and(|size| size > limit) {
            return Err(Failure::new(
                "sizeLimit",
                "This file is too large for the Viewer.",
            ));
        }
        let open = self
            .worker
            .request(
                "openRead",
                json!({ "session": self.remote, "node": node.reference }),
                vec![],
                cancel,
            )
            .await?;
        let opened: Stream = result(open)?;
        if !valid_reference(&opened.stream)
            || opened
                .revision
                .as_ref()
                .is_some_and(|revision| !valid_reference(revision))
        {
            return Err(protocol());
        }
        let transfer = async {
            if matches!((&node.revision, &opened.revision), (Some(expected), Some(actual)) if expected != actual) {
                return Err(Failure::new("conflict", "The extension file changed before it could be read. Refresh and try again."));
            }
            let mut bytes = 0u64;
            loop {
                let frame = self.worker.request(
                    "readChunk",
                    json!({ "session": self.remote, "stream": opened.stream, "limit": PAYLOAD_LIMIT }),
                    vec![],
                    cancel,
                ).await?;
                let part: Chunk = serde_json::from_value(frame.header.data).map_err(|_| protocol())?;
                if frame.payload.is_empty() && !part.eof {
                    return Err(protocol());
                }
                bytes = bytes.checked_add(frame.payload.len() as u64).ok_or_else(protocol)?;
                if bytes > limit {
                    return Err(Failure::new("sizeLimit", "This file is too large for the Viewer."));
                }
                destination.write_all(&frame.payload).await.map_err(|_| write_failure())?;
                progress(bytes, node.size);
                if part.eof {
                    if node.size.is_some_and(|size| size != bytes) {
                        return Err(Failure::new("conflict", "The extension file size changed while it was being read. Refresh and try again."));
                    }
                    return destination.flush().await.map_err(|_| write_failure());
                }
            }
        }.await;
        self.close_stream("closeRead", &opened.stream).await;
        transfer?;
        if cancel.is_cancelled() {
            return Err(Failure::new(
                "cancelled",
                "The extension operation was canceled.",
            ));
        }
        Ok(opened.revision.or_else(|| node.revision.clone()))
    }

    pub(super) async fn write_file(
        &self,
        reference: &str,
        revision: Option<&str>,
        bytes: &[u8],
        cancel: &CancellationToken,
    ) -> Result<Option<String>, Failure> {
        let node = self.stat(reference).await?;
        if node.kind != NodeKind::File || !node.capabilities.contains(&Capability::Write) {
            return Err(Failure::new(
                "unsupported",
                "The extension does not allow saving this item.",
            ));
        }
        let open = self.worker.request(
            "openWrite",
            json!({ "session": self.remote, "node": reference, "revision": revision, "length": bytes.len() }),
            vec![],
            cancel,
        ).await?;
        let opened: Stream = result(open)?;
        if !valid_reference(&opened.stream) {
            return Err(protocol());
        }
        let transfer = async {
            for chunk in bytes.chunks(PAYLOAD_LIMIT) {
                let response = self
                    .worker
                    .request(
                        "writeChunk",
                        json!({ "session": self.remote, "stream": opened.stream }),
                        chunk.to_vec(),
                        cancel,
                    )
                    .await?;
                if !response.payload.is_empty() {
                    return Err(protocol());
                }
            }
            Ok(())
        }
        .await;
        if let Err(error) = transfer {
            self.close_stream("abortWrite", &opened.stream).await;
            return Err(error);
        }
        if cancel.is_cancelled() {
            self.close_stream("abortWrite", &opened.stream).await;
            return Err(Failure::new(
                "cancelled",
                "The extension operation was canceled.",
            ));
        }
        let committed = self
            .worker
            .request(
                "commitWrite",
                json!({ "session": self.remote, "stream": opened.stream }),
                vec![],
                cancel,
            )
            .await;
        let saved: Saved = match committed {
            Ok(frame) => result(frame).map_err(|_| unknown_commit())?,
            Err(error)
                if matches!(
                    error.code.as_str(),
                    "workerUnavailable" | "requestTimeout" | "protocol" | "cancelled"
                ) =>
            {
                return Err(unknown_commit());
            }
            Err(error) => {
                self.close_stream("abortWrite", &opened.stream).await;
                return Err(error);
            }
        };
        if saved
            .revision
            .as_ref()
            .is_some_and(|revision| !valid_reference(revision))
        {
            return Err(unknown_commit());
        }
        self.byte_generation.fetch_add(1, Ordering::AcqRel);
        Ok(saved.revision)
    }
}

fn unknown_commit() -> Failure {
    Failure::new(
        "unknownCommit",
        "The extension did not confirm the save. Refresh and review the file before retrying.",
    )
}
