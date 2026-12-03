use std::{net::IpAddr, path::Path, time::Duration};

use russh::{ChannelMsg, Sig};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{quote, Connection, Session};
use crate::{
    local_transfer::{Conflict, Decision, EntryDetails, Policy},
    message, netbox_connection,
    remote_transfer::{self, DownloadSession, Entry as _, Session as _, UploadSession},
    Result,
};

pub(crate) struct DirectCopy<'a> {
    pub source: &'a Connection,
    pub destination: &'a Connection,
    pub path: &'a str,
    pub multiple: bool,
    pub policy: Policy,
    pub stop: &'a CancellationToken,
}

impl DirectCopy<'_> {
    pub(crate) fn can_copy_on_server(&self) -> bool {
        self.source.same_copy_route(self.destination)
            && self.source.profile.compatibility.sftp_command.is_empty()
            && !self.stop.is_cancelled()
            && self
                .source
                .git_read(
                    "command -v rsync >/dev/null 2>&1 && printf dirlume-rsync",
                    64,
                )
                .is_ok_and(|result| {
                    result.status == 0 && result.stdout.as_deref() == Some(b"dirlume-rsync")
                })
    }

    pub(crate) fn run(
        &self,
        segments: &[String],
        mut progress: impl FnMut(&Path, u64, Option<u64>) -> std::io::Result<()>,
        mut ask: impl FnMut(Conflict) -> std::io::Result<Decision>,
    ) -> Result<bool> {
        let name = segments.last().ok_or("Choose an SSH file or folder.")?;
        let mut source_path = Session::absolute(segments)?;
        let same_server = self.source.same_copy_route(self.destination);
        if !same_server
            && self
                .source
                .address()
                .eq_ignore_ascii_case(&self.destination.address())
        {
            return Err("Choose different SSH servers for a direct copy.".to_owned());
        }
        let mut source = self.source.open_with_cancel(Some(self.stop.clone()))?;
        let original = source
            .stat(segments)?
            .ok_or("The SSH source item no longer exists.")?;
        if original.is_directory() {
            source_path.push('/');
        }
        let total = inspect_tree(&mut source, segments, &original, self.stop)?;
        let mut target = self.destination.open_with_cancel(Some(self.stop.clone()))?;
        let target_path =
            remote_transfer::upload_destination(&mut target, self.path, name, self.multiple)?;
        let (target_name, parent) = target_path
            .split_last()
            .ok_or("Choose an SSH destination folder.")?;
        if same_server {
            let source = source.canonical_segments(segments)?;
            let target = remote_transfer::child(&target.canonical_segments(parent)?, target_name);
            if source.starts_with(&target) || target.starts_with(&source) {
                return Err("Choose an SSH destination outside the source item.".to_owned());
            }
        }
        let stage_name = format!(".dirlume-copy-{}.part", Uuid::new_v4());
        let stage = remote_transfer::child(parent, &stage_name);
        let payload = remote_transfer::child(&stage, "item");
        let stage_path = Session::absolute(&stage)?;
        let payload_path = Session::absolute(&payload)?;
        target.create_private_directory(&stage)?;
        let result = (|| {
            let shell = if same_server {
                format!(
                    "test -d {stage} && test ! -L {stage} || {{ printf '%s\\n' 'The SSH shell cannot access the destination folder.' >&2; exit 1; }}; \
                     command -v rsync >/dev/null || {{ printf '%s\\n' 'Install rsync on the SSH server.' >&2; exit 127; }}; \
                     exec env LC_ALL=C rsync --recursive --times --links --info=progress2,name0 --no-inc-recursive -- {source} {destination}",
                    stage = quote(&stage_path),
                    source = quote(&source_path),
                    destination = quote(&payload_path),
                )
            } else {
                let destination = &self.destination.profile.destination.settings;
                let ssh = destination_command(
                    &destination.endpoint.host,
                    destination.endpoint.port,
                    &destination.username,
                )?;
                let preflight = format!(
                "test -d {stage} && test ! -L {stage} || {{ printf '%s\\n' 'Direct SSH did not reach the selected destination folder.' >&2; exit 1; }}; command -v rsync >/dev/null || {{ printf '%s\\n' 'Install rsync on the destination server.' >&2; exit 127; }}",
                stage = quote(&stage_path),
            );
                format!(
                "command -v rsync >/dev/null || {{ printf '%s\\n' 'Install rsync on the source server.' >&2; exit 127; }}; \
                 {ssh} -- {host} {preflight} || exit $?; \
                 exec env LC_ALL=C rsync --recursive --times --links --protect-args \
                 --info=progress2,name0 --no-inc-recursive --timeout=45 --exclude={exclude} \
                 -e {remote_shell} -- {source} {destination}",
                ssh = ssh.command,
                host = quote(&ssh.host),
                preflight = quote(&preflight),
                exclude = quote(&stage_name),
                remote_shell = quote(&ssh.command),
                source = quote(&source_path),
                destination = quote(&format!("{}:{payload_path}", ssh.rsync_host)),
                )
            };
            progress(Path::new(name), 0, total).map_err(message)?;
            let client = source.completion_client();
            tauri::async_runtime::block_on(transfer(&client, shell, self.stop, |bytes| {
                progress(Path::new(name), bytes, total).map_err(message)
            }))?;
            if source.stat(segments)?.as_ref() != Some(&original) {
                return Err("The SSH source item changed during the copy.".to_owned());
            }
            let staged = target
                .stat(&payload)?
                .ok_or("The direct copy did not produce a destination item.")?;
            let actual = inspect_tree(&mut target, &payload, &staged, self.stop)?;
            if staged.is_directory() != original.is_directory()
                || (total.is_some() && total != actual)
            {
                return Err("The direct copy did not match the selected item.".to_owned());
            }
            if let Some(bytes) = total {
                progress(Path::new(name), bytes, total).map_err(message)?;
            }
            target.publish_direct_copy(&payload, &target_path, staged, self.policy, &mut ask)
        })();
        target.clear_copy_stage(&stage);
        result
    }
}

struct DestinationCommand {
    host: String,
    rsync_host: String,
    command: String,
}

fn destination_command(host: &str, port: u16, user: &str) -> Result<DestinationCommand> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let ipv6 = matches!(host.parse::<IpAddr>(), Ok(IpAddr::V6(_)));
    let literal = |value: &str| {
        !value.is_empty()
            && !value.starts_with(['-', '.'])
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    };
    if (!ipv6 && !literal(host)) || !literal(user) {
        return Err(
            "Direct copy needs an SSH host and user name that rsync can address.".to_owned(),
        );
    }
    Ok(DestinationCommand {
        host: host.to_owned(),
        rsync_host: if ipv6 {
            format!("[{host}]")
        } else {
            host.to_owned()
        },
        command: format!(
            "ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 \
            -o ServerAliveInterval=10 -o ServerAliveCountMax=2 -p {port} -l {user}"
        ),
    })
}

fn inspect_tree(
    session: &mut Session,
    path: &[String],
    entry: &super::Entry,
    stop: &CancellationToken,
) -> Result<Option<u64>> {
    if stop.is_cancelled() {
        return Err("The transfer was canceled.".to_owned());
    }
    if entry.is_file() {
        return Ok(entry.size());
    }
    if !entry.is_directory() {
        return Err("Choose regular SSH files and folders without symbolic links.".to_owned());
    }
    let mut sum = Some(0u64);
    for child in session.children(path)? {
        let bytes = inspect_tree(
            session,
            &remote_transfer::child(path, child.name()),
            &child,
            stop,
        )?;
        sum = sum.zip(bytes).and_then(|(a, b)| a.checked_add(b));
    }
    Ok(sum)
}

async fn transfer(
    client: &super::AuthenticatedRoute,
    script: String,
    stop: &CancellationToken,
    mut progress: impl FnMut(u64) -> Result<()>,
) -> Result<()> {
    let mut channel = netbox_connection::wait(
        client.1.timeout(),
        Some(stop),
        client.channel_open_session(),
    )
    .await
    .map_err(|error| message(std::io::Error::from(error)))?
    .map_err(message)?;
    let result = async {
        channel
            .exec(true, format!("exec /bin/sh -c {}", quote(&script)))
            .await
            .map_err(message)?;
        let mut status = None;
        let mut output = Vec::new();
        let mut stderr = Vec::new();
        while let Some(event) =
            netbox_connection::wait(Some(Duration::from_secs(120)), Some(stop), channel.wait())
                .await
                .map_err(|error| message(std::io::Error::from(error)))?
        {
            match event {
                ChannelMsg::Data { data } => {
                    for &byte in data.iter() {
                        if matches!(byte, b'\r' | b'\n') {
                            if let Some(bytes) = progress_bytes(&output) {
                                progress(bytes)?;
                            }
                            output.clear();
                        } else if output.len() < 512 {
                            output.push(byte);
                        }
                    }
                }
                ChannelMsg::ExtendedData { data, ext: 1 } => {
                    stderr.extend_from_slice(
                        &data[..data.len().min(1024usize.saturating_sub(stderr.len()))],
                    );
                }
                ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                ChannelMsg::Failure => {
                    return Err(
                        "SSH command execution is unavailable on the source server.".to_owned()
                    )
                }
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        if let Some(bytes) = progress_bytes(&output) {
            progress(bytes)?;
        }
        match status {
            Some(0) => Ok(()),
            status => {
                let error = String::from_utf8_lossy(&stderr);
                let detail: String = error
                    .chars()
                    .map(|ch| if ch.is_control() { ' ' } else { ch })
                    .collect();
                if detail.trim().is_empty() {
                    return Err(match status {
                        Some(code) => format!("The direct SSH copy failed (rsync exit {code})."),
                        None => {
                            "The direct SSH copy ended before rsync reported a result.".to_owned()
                        }
                    });
                }
                Err(detail.trim().to_owned())
            }
        }
    }
    .await;
    if result.is_err() {
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            channel.signal(Sig::TERM).await?;
            while let Some(event) = channel.wait().await {
                if matches!(
                    event,
                    ChannelMsg::ExitStatus { .. }
                        | ChannelMsg::ExitSignal { .. }
                        | ChannelMsg::Close
                ) {
                    break;
                }
            }
            Ok::<_, russh::Error>(())
        })
        .await;
    }
    let _ = tokio::time::timeout(Duration::from_millis(250), channel.close()).await;
    result
}

fn progress_bytes(line: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(line).ok()?;
    let mut parts = text.split_ascii_whitespace();
    let number = parts.next()?;
    parts.next()?.strip_suffix('%')?.parse::<u8>().ok()?;
    number.replace(',', "").parse().ok()
}

impl Session {
    fn publish_direct_copy(
        &mut self,
        source: &[String],
        target: &[String],
        incoming: super::Entry,
        policy: Policy,
        ask: &mut impl FnMut(Conflict) -> std::io::Result<Decision>,
    ) -> Result<bool> {
        let existing = self.stat(target)?;
        if incoming.is_directory() {
            if existing.is_none() {
                self.move_directory_exclusive(source, target)?;
                return Ok(true);
            }
            if existing.as_ref().is_some_and(|entry| entry.is_directory()) {
                let mut complete = true;
                for child in self.children(source)? {
                    let from = remote_transfer::child(source, child.name());
                    let to = remote_transfer::child(target, child.name());
                    complete &= self.publish_direct_copy(&from, &to, child, policy, ask)?;
                }
                return Ok(complete);
            }
        }
        if let Some(found) = &existing {
            if policy == Policy::Skip {
                return Ok(false);
            }
            let replace = incoming.is_file() && found.is_file();
            if policy != Policy::Overwrite || !replace {
                let details = |entry: &super::Entry| {
                    EntryDetails::network(entry.size(), entry.modified(), entry.is_directory())
                };
                let conflict = Conflict::paired(
                    Self::absolute(target)?,
                    details(&incoming),
                    details(found),
                    replace,
                    false,
                );
                if matches!(ask(conflict).map_err(message)?, Decision::Skip) {
                    return Ok(false);
                }
            }
            if !replace {
                return Err("The SSH destination cannot be replaced.".to_owned());
            }
        }
        self.check_publication(existing.is_some())?;
        if self.stat(target)? != existing {
            return Err("The SSH destination changed during the copy.".to_owned());
        }
        self.rename_stage(&Self::absolute(source)?, target, existing.is_some())?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_verified_noninteractive_ssh_and_brackets_ipv6() {
        let route = destination_command("2001:db8::4", 2222, "storage-user").unwrap();
        assert_eq!(route.rsync_host, "[2001:db8::4]");
        assert!(route.command.contains("StrictHostKeyChecking=yes"));
        assert!(route.command.contains("BatchMode=yes"));
        assert!(route.command.ends_with("-p 2222 -l storage-user"));
        assert!(destination_command("-oBad", 22, "user").is_err());
        assert!(destination_command("server", 22, "a b").is_err());
    }

    #[test]
    fn reads_rsync_byte_progress_and_ignores_status_lines() {
        assert_eq!(
            progress_bytes(b"   1,204,789   45%  23.10MB/s    0:00:01"),
            Some(1_204_789)
        );
        assert_eq!(
            progress_bytes(b"100 100%  12.20kB/s    0:00:00 (xfr#1, to-chk=0/1)"),
            Some(100)
        );
        assert_eq!(progress_bytes(b"sending incremental file list"), None);
    }
}
