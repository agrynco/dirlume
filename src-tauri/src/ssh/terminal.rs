use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};

use russh::{client::Msg, ChannelMsg, ChannelWriteHalf};
use tauri::async_runtime;
use tokio::sync::{mpsc, Mutex};

use super::{quote, AuthenticatedRoute, Connection, Session};
use crate::{
    desktop::{message, Result},
    remote_transfer::UploadSession as _,
    terminal::Output,
};

pub struct RemoteTerminal {
    client: Arc<AuthenticatedRoute>,
    writer: ChannelWriteHalf<Msg>,
    reader: async_runtime::JoinHandle<()>,
    output: Arc<Mutex<mpsc::Receiver<Output>>>,
    completion_serial: AtomicU64,
    completion_worker: Mutex<()>,
}

impl RemoteTerminal {
    pub(crate) fn output(&self) -> Arc<Mutex<mpsc::Receiver<Output>>> {
        Arc::clone(&self.output)
    }

    pub fn write(&self, data: String) -> Result<()> {
        self.client.1.wait(self.writer.data_bytes(data))
    }

    pub fn resize(&self, rows: u16, cols: u16) -> Result<()> {
        self.client
            .1
            .wait(self.writer.window_change(cols.into(), rows.into(), 0, 0))
    }

    pub(crate) async fn complete(&self, script: &str) -> Result<Vec<u8>> {
        complete(&self.client, script).await
    }

    pub(crate) fn next_completion(&self) -> u64 {
        self.completion_serial.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub(crate) async fn completion_turn(
        &self,
        serial: u64,
    ) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        let turn = self.completion_worker.lock().await;
        (self.completion_serial.load(Ordering::Relaxed) == serial).then_some(turn)
    }
}

pub(super) async fn complete(client: &AuthenticatedRoute, script: &str) -> Result<Vec<u8>> {
    let quick_response = Duration::from_secs(3);
    let timeout = client
        .1
        .timeout()
        .map_or(quick_response, |timeout| timeout.min(quick_response));
    let deadline = tokio::time::Instant::now() + timeout;
    let mut channel = tokio::time::timeout_at(deadline, client.channel_open_session())
        .await
        .map_err(message)?
        .map_err(message)?;
    let result = tokio::time::timeout_at(deadline, async {
        channel
            .exec(true, format!("exec /bin/sh -c {}", quote(script)))
            .await
            .map_err(message)?;
        let mut output = Vec::new();
        while let Some(event) = channel.wait().await {
            match event {
                ChannelMsg::Data { data } if output.len() + data.len() <= 64 * 1024 => {
                    output.extend_from_slice(&data);
                }
                ChannelMsg::Data { .. } | ChannelMsg::Failure => return Ok(Vec::new()),
                ChannelMsg::ExitStatus { exit_status } if exit_status != 0 => return Ok(Vec::new()),
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        Ok(output)
    })
    .await;
    let _ = tokio::time::timeout(Duration::from_millis(100), channel.close()).await;
    result.map_err(message)?
}

impl Drop for RemoteTerminal {
    fn drop(&mut self) {
        self.reader.abort();
    }
}

pub fn open_shell(
    connection: &Connection,
    segments: &[String],
    prompt_token: &str,
    rows: u16,
    cols: u16,
) -> Result<RemoteTerminal> {
    let path = Session::absolute(segments)?;
    if prompt_token.is_empty()
        || prompt_token.len() > 80
        || !prompt_token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("Invalid terminal prompt token.".to_owned());
    }
    let client = Arc::new(connection.authenticated_client()?);
    let bash = quote(&crate::terminal::unix_prompt("bash", true));
    let zsh = quote(&crate::terminal::unix_prompt("zsh", true));
    let fallback = quote(&crate::terminal::unix_prompt("sh", true));
    let shell = client.1.compatibility.shell.assignment();
    let command = format!(
        "CDPATH= cd -- {} || exit\n\
        {shell}\n\
        case \"${{shell##*/}}\" in bash|zsh|sh|dash|ksh) ;; *) shell=/bin/sh ;; esac\n\
        command -v \"$shell\" >/dev/null 2>&1 || {{ printf '%s\\n' 'The selected SSH shell is unavailable.' >&2; exit 127; }}\n\
        case \"${{shell##*/}}\" in bash) DIRLUME_SHELL_INIT={bash} ;; zsh) DIRLUME_SHELL_INIT={zsh} ;; *) DIRLUME_SHELL_INIT={fallback} ;; esac\n\
        export DIRLUME_SHELL_INIT DIRLUME_PROMPT_TOKEN={prompt_token}\n\
        printf '\\033]2;{prompt_token}:init\\007'\n\
        exec \"$shell\" -i",
        quote(&path)
    );
    let channel = client.1.wait(async {
        let mut channel = client.channel_open_session().await.map_err(message)?;
        channel
            .request_pty(true, "xterm-256color", cols.into(), rows.into(), 0, 0, &[])
            .await
            .map_err(message)?;
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => break,
                Some(ChannelMsg::Failure | ChannelMsg::Eof | ChannelMsg::Close) | None => {
                    return Err("The SSH server did not allocate a terminal.".to_owned())
                }
                _ => {}
            }
        }
        channel
            .exec(true, format!("exec /bin/sh -c {}", quote(&command)))
            .await
            .map_err(message)?;
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => return Ok(channel),
                Some(ChannelMsg::Failure | ChannelMsg::Eof | ChannelMsg::Close) | None => {
                    return Err("The SSH server did not open an interactive shell.".to_owned())
                }
                _ => {}
            }
        }
    })?;
    let (mut reader, writer) = channel.split();
    // Keep read-ahead bounded while the WebView works through the previous packet.
    let (send, output) = mpsc::channel(8);
    let reader = async_runtime::spawn(async move {
        let mut exited = false;
        let mut eof = false;
        loop {
            let message = if eof {
                tokio::time::timeout(Duration::from_secs(1), reader.wait())
                    .await
                    .ok()
                    .flatten()
            } else {
                reader.wait().await
            };
            let Some(message) = message else { break };
            match message {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    if send
                        .send(Output::Data {
                            data: STANDARD.encode(data),
                        })
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
                ChannelMsg::ExitStatus { .. } => {
                    exited = true;
                    if eof {
                        break;
                    }
                }
                ChannelMsg::Eof if exited => break,
                ChannelMsg::Eof => eof = true,
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        let _ = send
            .send(if exited {
                Output::Closed
            } else {
                Output::Disconnected
            })
            .await;
    });
    Ok(RemoteTerminal {
        client,
        writer,
        reader,
        output: Arc::new(Mutex::new(output)),
        completion_serial: AtomicU64::new(0),
        completion_worker: Mutex::new(()),
    })
}
