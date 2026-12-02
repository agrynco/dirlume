use std::{io, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

const MAX_SOURCE: usize = 512 * 1024;
const MAX_OUTPUT: u64 = 2 * 1024 * 1024;

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Analyzer {
    Sh,
    Bash,
    Roslyn,
}

#[tauri::command]
pub(crate) async fn analyze_editor_text(
    analyzer: Analyzer,
    source: String,
    request: Option<uuid::Uuid>,
    requests: tauri::State<'_, crate::netbox_connection::Requests>,
) -> Result<serde_json::Value, String> {
    let stop = requests.token(request)?;
    let result = crate::netbox_connection::wait(
        Some(Duration::from_secs(20)),
        stop.as_ref(),
        run(analyzer, &source),
    )
    .await;
    match result {
        Ok(result) => result,
        Err(crate::netbox_connection::WaitError::TimedOut) => {
            Err("The editor analyzer did not respond in time.".to_owned())
        }
        Err(crate::netbox_connection::WaitError::Canceled) => {
            Err("The editor analysis was canceled.".to_owned())
        }
    }
}

async fn run(analyzer: Analyzer, source: &str) -> Result<serde_json::Value, String> {
    if source.len() > MAX_SOURCE {
        return Err("This file is too large for live analysis.".to_owned());
    }
    let workspace = tempfile::tempdir().map_err(|error| error.to_string())?;
    let program = match analyzer {
        Analyzer::Roslyn => "dotnet-script",
        Analyzer::Sh | Analyzer::Bash => "shellcheck",
    };
    let mut command = Command::new(program);
    command
        .current_dir(workspace.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    match analyzer {
        Analyzer::Roslyn => {
            let script = workspace.path().join("diagnostics.csx");
            tokio::fs::write(&script, include_str!("editor_syntax.csx"))
                .await
                .map_err(|error| error.to_string())?;
            command
                .arg(script)
                .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
                .env("DOTNET_NOLOGO", "1");
        }
        Analyzer::Sh | Analyzer::Bash => {
            let has_shebang = source.starts_with("#!");
            command
                .env_remove("SHELLCHECK_OPTS")
                .args(["--norc", "--format=json1"]);
            if !has_shebang {
                let shell = if matches!(analyzer, Analyzer::Bash) {
                    "bash"
                } else {
                    "sh"
                };
                command.args(["--shell", shell]);
            }
            command.arg("-");
        }
    }
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            match analyzer {
                Analyzer::Roslyn => "Install dotnet-script to use Roslyn diagnostics.",
                Analyzer::Sh | Analyzer::Bash => "Install ShellCheck to check shell scripts.",
            }
            .to_owned()
        } else {
            "Could not start the editor analyzer.".to_owned()
        }
    })?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let send = async move {
        stdin.write_all(source.as_bytes()).await?;
        stdin.shutdown().await
    };
    let receive = async move {
        let mut bytes = Vec::new();
        stdout.take(MAX_OUTPUT + 1).read_to_end(&mut bytes).await?;
        Ok(bytes)
    };
    let (_, bytes, status) = tokio::try_join!(send, receive, child.wait())
        .map_err(|_| "Could not read the editor analyzer result.".to_owned())?;
    let found_shell_issues = !matches!(analyzer, Analyzer::Roslyn) && status.code() == Some(1);
    if (!status.success() && !found_shell_issues) || bytes.len() as u64 > MAX_OUTPUT {
        return Err("The editor analyzer did not complete successfully.".to_owned());
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "The editor analyzer returned an unreadable result.".to_owned())
}
