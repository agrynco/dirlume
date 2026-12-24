#[cfg(windows)]
use std::ffi::OsString;
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{Arc, Mutex},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, State};

use crate::{
    desktop::{blocking, blocking_for, message, Result},
    diagnostics::{failure, FailureCode},
    local, ssh, user_menu,
};

#[cfg(windows)]
const POWERSHELL_PROMPT: &str = r#"
$global:DirlumeOriginalPrompt = (Get-Item Function:prompt).ScriptBlock
$global:DirlumePromptCount = 0
$global:DirlumeLastHistoryId = 0
$global:DirlumeCommandCount = 0
$global:DirlumeLatestCommand = ''
Microsoft.PowerShell.Core\Import-Module -Name PSReadLine -ErrorAction SilentlyContinue
$dirlumeReadLine = Get-Item Function:PSConsoleHostReadLine -ErrorAction SilentlyContinue
$global:DirlumeTracksSubmissions = [bool]$dirlumeReadLine
$global:DirlumeInsertModeKey = ''
$global:DirlumeSelectionAvailable = ''
$global:DirlumeSelectionCount = 0
$global:DirlumeDirectoryCapability = ''
$global:DirlumeDirectoryResult = ''
$global:DirlumeMcpCompletion = ''
if ($dirlumeReadLine) {
    $insertBinding = Get-PSReadLineKeyHandler -Bound | Where-Object Key -eq 'Insert' | Select-Object -First 1
    if (!$insertBinding) {
        $overwrite = Get-PSReadLineKeyHandler -Unbound | Where-Object Function -match '^(Toggle)?OverwriteMode$' | Select-Object -First 1
        if ($overwrite) {
            Set-PSReadLineKeyHandler -Key Insert -Function $overwrite.Function
            $insertBinding = $overwrite
        }
    }
    if ($insertBinding.Function -match '^(Toggle)?OverwriteMode$') { $global:DirlumeInsertModeKey = 'overwrite' }
    if ([Microsoft.PowerShell.PSConsoleReadLine].GetMethod('GetSelectionState')) {
        try {
            Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F12' -ErrorAction Stop -ScriptBlock {
                $start = [int]0
                $length = [int]0
                $text = ''
                $cursor = [int]0
                [Microsoft.PowerShell.PSConsoleReadLine]::GetSelectionState([ref]$start, [ref]$length)
                [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$text, [ref]$cursor)
                $selection = if ($start -ge 0 -and $length -gt 0) { $text.Substring($start, $length) } else { '' }
                $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($selection))
                $global:DirlumeSelectionCount++
                $edge = if ($cursor -eq $start) { 'start' } elseif ($cursor -eq ($start + $length)) { 'end' } else { '' }
                [Console]::Title = '{0}:selection:{1}:{2}:{3}' -f $env:DIRLUME_PROMPT_TOKEN, $global:DirlumeSelectionCount, $encoded, $edge
            }
            $global:DirlumeSelectionAvailable = 'selection'
        } catch {}
        try {
            $selectionKeys = @{
                'Ctrl+Alt+Shift+F5' = 'SelectBackwardChar'
                'Ctrl+Alt+Shift+F6' = 'SelectForwardChar'
                'Ctrl+Alt+Shift+F7' = 'SelectBackwardWord'
                'Ctrl+Alt+Shift+F8' = 'SelectNextWord'
            }
            foreach ($key in $selectionKeys.Keys) {
                $binding = @{ Chord = $key; Function = $selectionKeys[$key]; ErrorAction = 'Stop' }
                if ((Get-PSReadLineOption).EditMode -eq 'Vi') {
                    Set-PSReadLineKeyHandler @binding -ViMode Insert
                } else {
                    Set-PSReadLineKeyHandler @binding
                }
            }
            if ($global:DirlumeSelectionAvailable) { $global:DirlumeSelectionAvailable = 'selection-keys' }
        } catch {}
    }
    if ($env:DIRLUME_DIRECTORY_REQUEST -and [Microsoft.PowerShell.PSConsoleReadLine].GetMethod('InvokePrompt')) {
        try {
            $directoryHandler = {
                if (![IO.File]::Exists($env:DIRLUME_DIRECTORY_REQUEST)) { return }
                try {
                    $target = [IO.File]::ReadAllText($env:DIRLUME_DIRECTORY_REQUEST)
                    [IO.File]::Delete($env:DIRLUME_DIRECTORY_REQUEST)
                    $line = ''
                    $cursor = [int]0
                    [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)
                    if ($line.Length) { $global:DirlumeDirectoryResult = 'deferred' }
                    else {
                        Microsoft.PowerShell.Management\Set-Location -LiteralPath $target -ErrorAction Stop
                        $global:DirlumeDirectoryResult = 'success'
                    }
                } catch {
                    $global:DirlumeDirectoryResult = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.Exception.Message))
                }
                $encoding = [Console]::OutputEncoding
                try {
                    # PSReadLine writes the new prompt through the console's current code page.
                    if ($encoding.CodePage -ne 65001) { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) }
                    [Microsoft.PowerShell.PSConsoleReadLine]::InvokePrompt()
                } finally {
                    if ($encoding.CodePage -ne 65001) { [Console]::OutputEncoding = $encoding }
                }
            }
            $binding = @{ Chord = 'Ctrl+Alt+Shift+F11'; ScriptBlock = $directoryHandler; ErrorAction = 'Stop' }
            if ((Get-PSReadLineOption).EditMode -eq 'Vi') {
                Set-PSReadLineKeyHandler @binding -ViMode Insert
                Set-PSReadLineKeyHandler @binding -ViMode Command
            } else {
                Set-PSReadLineKeyHandler @binding
            }
            $global:DirlumeDirectoryCapability = 'directory'
        } catch {}
    }
}
function global:Send-DirlumeCommand([string]$line) {
    if ($line.Trim()) {
        $global:DirlumeCommandCount++
        $global:DirlumeLatestCommand = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($line))
        [Console]::Title = '{0}:command:{1}:{2}' -f $env:DIRLUME_PROMPT_TOKEN, $global:DirlumeCommandCount, $global:DirlumeLatestCommand
    }
}
function global:Invoke-DirlumeMcpCommand([string]$DirlumeMcpId, [string]$DirlumeMcpDirectory, [string]$DirlumeMcpText) {
    if ((Microsoft.PowerShell.Management\Get-Location).ProviderPath -cne $DirlumeMcpDirectory) {
        $global:DirlumeMcpCompletion = "$($DirlumeMcpId):changed"
        return
    }
    [Console]::Title = "$($env:DIRLUME_PROMPT_TOKEN):mcp-start:$DirlumeMcpId"
    try {
        . ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($DirlumeMcpText))))
        if ($?) { $global:DirlumeMcpCompletion = "$($DirlumeMcpId):success" }
        else { $global:DirlumeMcpCompletion = "$($DirlumeMcpId):error" }
    } catch {
        Write-Error -ErrorRecord $_ -ErrorAction Continue
        $global:DirlumeMcpCompletion = "$($DirlumeMcpId):error"
    }
}
function global:Invoke-DirlumeDnsFlush([string]$program, [string]$option) {
    if ($program -notmatch '\Aipconfig(?:\.exe)?\z' -or $option -notmatch '\A/flushdns\z') {
        throw 'The command is not supported for elevation.'
    }
    $systemIpConfig = [IO.Path]::Combine([Environment]::SystemDirectory, 'ipconfig.exe')
    $resolved = Microsoft.PowerShell.Core\Get-Command -Name $program -ErrorAction SilentlyContinue
    $location = Microsoft.PowerShell.Management\Get-Location
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        $elevated = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole(
            [Security.Principal.WindowsBuiltInRole]::Administrator)
    } finally {
        $identity.Dispose()
    }
    if ($elevated -or !$resolved -or $resolved.CommandType -ne 'Application' -or $resolved.Path -ine $systemIpConfig -or
        $location.Provider.Name -ne 'FileSystem') {
        & $program $option
        return
    }
    $output = @(& $systemIpConfig $option 2>&1)
    $exitCode = $LASTEXITCODE
    $lines = @($output | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
    $requiresElevation = [ComponentModel.Win32Exception]::new(740).Message.TrimEnd([char[]]'.。')
    # ipconfig returns 1 for this error. Match the entire result of the resolved system command.
    if ($exitCode -ne 1 -or $lines.Count -ne 1 -or $lines[0].TrimEnd([char[]]'.。') -ne $requiresElevation) {
        $output
        return
    }
    $launch = @{
        FilePath = $systemIpConfig; ArgumentList = $option; WorkingDirectory = $location.ProviderPath
        Verb = 'RunAs'; WindowStyle = 'Hidden'; Wait = $true; PassThru = $true; ErrorAction = 'Stop'
    }
    try {
        $result = Microsoft.PowerShell.Management\Start-Process @launch
        $global:LASTEXITCODE = $result.ExitCode
        if ($result.ExitCode -eq 0) {
            [ComponentModel.Win32Exception]::new(0).Message
        } else {
            Write-Error ("ipconfig exited with code {0}." -f $result.ExitCode)
        }
    } catch {
        $cause = $_.Exception
        while ($cause.InnerException) { $cause = $cause.InnerException }
        if ($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223) {
            $cause.Message
        } else {
            throw
        }
    }
}
if ($dirlumeReadLine) {
    $global:DirlumeOriginalReadLine = $dirlumeReadLine.ScriptBlock
    function global:PSConsoleHostReadLine {
        $line = & $global:DirlumeOriginalReadLine
        if ($line -is [string]) {
            Send-DirlumeCommand $line
            if ($line -match '\A[ \t]*(ipconfig(?:\.exe)?)[ \t]+(/flushdns)[ \t]*\z') {
                return "Invoke-DirlumeDnsFlush '$($Matches[1])' '$($Matches[2])'"
            }
        }
        $line
    }
}
function global:prompt {
    $text = & $global:DirlumeOriginalPrompt
    if (-not $global:DirlumeTracksSubmissions) {
        $previous = Microsoft.PowerShell.Core\Get-History -Count 1
        if ($previous -and $previous.Id -gt $global:DirlumeLastHistoryId) {
            $global:DirlumeLastHistoryId = $previous.Id
            # The first prompt can see the encoded startup script in PowerShell history.
            if ($global:DirlumePromptCount -gt 0) {
                Send-DirlumeCommand $previous.CommandLine
            }
        }
    }
    $location = Get-Location
    $path = if ($location.Provider.Name -eq 'FileSystem') {
        [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($location.ProviderPath))
    }
    $global:DirlumePromptCount++
    $editor = 'powershell'
    $settings = @{
        PATH = $env:PATH
        DOCKER_CONFIG = $env:DOCKER_CONFIG
        DOCKER_CONTEXT = $env:DOCKER_CONTEXT
        DOCKER_HOST = $env:DOCKER_HOST
        DOCKER_TLS = $env:DOCKER_TLS
        DOCKER_TLS_VERIFY = $env:DOCKER_TLS_VERIFY
        DOCKER_CERT_PATH = $env:DOCKER_CERT_PATH
        DOCKER_API_VERSION = $env:DOCKER_API_VERSION
        COMPOSE_FILE = $env:COMPOSE_FILE
        COMPOSE_PATH_SEPARATOR = $env:COMPOSE_PATH_SEPARATOR
        COMPOSE_PROJECT_NAME = $env:COMPOSE_PROJECT_NAME
        COMPOSE_PROFILES = $env:COMPOSE_PROFILES
        COMPOSE_ENV_FILES = $env:COMPOSE_ENV_FILES
        COMPOSE_DISABLE_ENV_FILE = $env:COMPOSE_DISABLE_ENV_FILE
    }
    $settingsBytes = [Text.Encoding]::UTF8.GetBytes((Microsoft.PowerShell.Utility\ConvertTo-Json $settings -Compress))
    $settingsMarker = if ($settingsBytes.Length -le 12288) { [Convert]::ToBase64String($settingsBytes) }
    [Console]::Title = '{0}:{1}:{2}:{3}:{4}:{5}:{6}::{7}:{8}:{9}:{10}:{11}' -f $env:DIRLUME_PROMPT_TOKEN, $global:DirlumePromptCount, $path, $global:DirlumeCommandCount, $global:DirlumeLatestCommand, $editor, $settingsMarker, $global:DirlumeInsertModeKey, $global:DirlumeSelectionAvailable, $global:DirlumeDirectoryCapability, $global:DirlumeDirectoryResult, $global:DirlumeMcpCompletion
    $global:DirlumeDirectoryResult = ''
    $global:DirlumeMcpCompletion = ''
    $text
}
"#;

fn quiet_ssh_directory(shell: &str) -> String {
    let binding = match shell {
        "bash" => {
            // Readline in Bash 3.2 can dispatch a shell command through one prefix map.
            // Keep the same terminal sequence by mapping it to a shorter binding there.
            r#"__dirlume_bind_directory() {
                local map;
                for map in emacs-standard vi-insert vi-command; do
                    if (( BASH_VERSINFO[0] < 4 )); then
                        builtin bind -m "$map" -x '"\C-x\C-^":__dirlume_directory' &&
                            builtin bind -m "$map" '"\e[999~":"\C-x\C-^"' || return 1;
                    else
                        builtin bind -m "$map" -x '"\e[999~":__dirlume_directory' || return 1;
                    fi;
                done;
            }; if [[ -o emacs || -o vi ]] && __dirlume_bind_directory; then"#
        }
        "zsh" => {
            r#"if [[ -o zle ]] && zle -N __dirlume_directory && bindkey -M main '\e[999~' __dirlume_directory && bindkey -M emacs '\e[999~' __dirlume_directory && bindkey -M viins '\e[999~' __dirlume_directory && bindkey -M vicmd '\e[999~' __dirlume_directory; then"#
        }
        _ => return String::new(),
    };
    // Readline and ZLE invoke this widget outside command submission. The path
    // crosses the PTY as a silent, colon-terminated Base64 frame, never as input text.
    format!(
        r#"; __dirlume_directory() {{
            local encoded target;
            printf '\033]2;%s:directory-input\007' "$DIRLUME_PROMPT_TOKEN";
            if IFS= builtin read -r -s -d : -t 5 encoded </dev/tty &&
                target=$(printf '%s' "$encoded" | /usr/bin/base64 -d && printf .); then
                CDPATH= builtin cd -- "${{target%.}}";
            fi;
            printf '\033]2;%s:directory-done\007' "$DIRLUME_PROMPT_TOKEN";
        }}; {binding} printf '\033]2;%s:quiet-directory\007' "$DIRLUME_PROMPT_TOKEN"; fi"#
    )
}

pub(crate) fn unix_prompt(shell: &str, remote: bool) -> String {
    let editor = if matches!(shell, "bash" | "zsh") {
        shell
    } else {
        ""
    };
    let search_path = if remote {
        r#" "$(printf '%s' "$PATH" | /usr/bin/base64 | /usr/bin/tr -d '\n')""#
    } else {
        ""
    };
    // A noninteractive subprocess sees the shell's exported environment, including variables set after startup.
    let environment = crate::completion::DOCKER_COMPLETION_ENVIRONMENT.iter().map(|name| {
        format!(r#"if [ "${{{name}+x}}" ]; then printf '%s=%s\000' {name} "${{{name}}}"; else printf '%s\000' {name}; fi"#)
    }).collect::<Vec<_>>().join("; ");
    let environment = crate::ssh::quote(&environment);
    let marker = format!(
        r#"printf '\033]2;%s:0:%s:::{editor}{}:%s:%s\007' "$DIRLUME_PROMPT_TOKEN" "$(printf '%s' "$PWD" | base64 | tr -d '\n')"{search_path} "$(/bin/sh -c {environment} | /usr/bin/base64 | /usr/bin/tr -d '\n')" "${{__dirlume_insert_key-}}""#,
        if remote { ":%s" } else { ":" }
    );
    let bash_input = if remote {
        r#"printf -v __dirlume_bash_input '\\[\\e]2;%s:bash-input\\a\\]' "$DIRLUME_PROMPT_TOKEN"; PS0=$'\033]2;'"$DIRLUME_PROMPT_TOKEN"$':bash-submit\007'"$PS0";"#
    } else {
        ""
    };
    let mut prompt = match shell {
        "bash" => [
            r#"case "$(builtin bind -p; builtin bind -s; builtin bind -X 2>/dev/null)" in *'"\e[2~":'*) ;; *) builtin bind '"\e[2~":overwrite-mode' ;; esac;"#,
            r#"case "$(builtin bind -q overwrite-mode)" in *'"\e[2~"'*) __dirlume_insert_key=overwrite ;; esac;"#,
            r#"__dirlume_history() { local command id pattern='^[[:blank:]]*([0-9]+)[ *] (.*)$';"#,
            r#"command=$(HISTTIMEFORMAT= builtin history 1; printf .); command=${command%.}; command=${command%$'\n'};"#,
            r#"if [[ ! $command =~ $pattern || -z ${BASH_REMATCH[2]} ]]; then return; fi;"#,
            r#"id=${BASH_REMATCH[1]}; command=${BASH_REMATCH[2]};"#,
            // Bash 3 can temporarily disable history while evaluating PROMPT_COMMAND.
            r#"local previous=${__dirlume_history_id-}; __dirlume_history_id=$id; [[ $1 != baseline && ${__dirlume_history_ready-} && $previous != "$id" ]] && { [[ -o history ]] || (( BASH_VERSINFO[0] < 4 )); } || return;"#,
            r#"printf '\033]2;%s:command:%s\007' "$DIRLUME_PROMPT_TOKEN" "$(printf '%s' "$command" | base64 | tr -d '\n')"; };"#,
            r#"__dirlume_prompt() { local status=$?; __dirlume_history "$__dirlume_prompt_mode"; __dirlume_history_ready=1;"#,
            r#"if [[ -n ${__dirlume_bash_input-} ]]; then PS1=${PS1-}; PS1=${PS1%"$__dirlume_bash_input"}; if [[ -o emacs || -o vi ]]; then PS1+=$__dirlume_bash_input; fi; fi;"#,
            &marker,
            r#"; return "$status"; };"#,
            r#"if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then __dirlume_prompt_mode=baseline; PS0='$(__dirlume_history submitted)'"${PS0-}";"#,
            bash_input,
            r#"else __dirlume_prompt_mode=prompt; fi;"#,
            r#"if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a '* ]]; then PROMPT_COMMAND+=(__dirlume_prompt); else PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND; }__dirlume_prompt"; fi"#,
        ].join(" "),
        "zsh" => format!(r#"case "$(bindkey '\e[2~')" in *' undefined-key') bindkey '\e[2~' overwrite-mode ;; esac; case "$(bindkey '\e[2~')" in *' overwrite-mode') __dirlume_insert_key=overwrite ;; esac; __dirlume_prompt() {{ {marker}; }}; __dirlume_history() {{ printf '\033]2;%s:command:%s\007' "$DIRLUME_PROMPT_TOKEN" "$(printf '%s' "$1" | base64 | tr -d '\n')"; }}; precmd_functions+=(__dirlume_prompt); preexec_functions+=(__dirlume_history)"#),
        _ => format!("PS1='$(__dirlume_prompt)'\"$PS1\"; __dirlume_prompt() {{ {marker}; }}"),
    };
    if remote {
        prompt.push_str(&quiet_ssh_directory(shell));
    }
    prompt
}

#[cfg(any(not(windows), test))]
fn install_prompt(shell: &std::ffi::OsStr, writer: &mut dyn Write) -> std::io::Result<bool> {
    let Some(shell @ ("bash" | "zsh" | "sh" | "dash" | "ksh")) = std::path::Path::new(shell)
        .file_name()
        .and_then(std::ffi::OsStr::to_str)
    else {
        return Ok(false);
    };
    let init = unix_prompt(shell, false);
    writeln!(writer, "{init}")?;
    writer.flush()?;
    Ok(true)
}

#[cfg(unix)]
fn configure_zsh(
    command: &mut CommandBuilder,
    cwd: &std::path::Path,
) -> std::io::Result<tempfile::TempDir> {
    // Source the user's startup files before installing the hook. A long command
    // written to the PTY during startup can be echoed or clipped by the line discipline.
    let startup = tempfile::Builder::new().prefix("dirlume-zsh-").tempdir()?;
    let dotdir = command
        .get_env("ZDOTDIR")
        .map(std::ffi::OsStr::to_os_string);
    if let Some(dotdir) = dotdir {
        command.env("DIRLUME_ZSH_USER_DOTDIR", dotdir);
    } else {
        command.env_remove("DIRLUME_ZSH_USER_DOTDIR");
    }
    command.env("ZDOTDIR", startup.path());
    command.env("DIRLUME_ZSH_STARTUP", startup.path());
    command.env("DIRLUME_ZSH_DIRECTORY", cwd);
    std::fs::write(
        startup.path().join(".zshenv"),
        r#"
if (( ${+DIRLUME_ZSH_USER_DOTDIR} )); then
    export ZDOTDIR="$DIRLUME_ZSH_USER_DOTDIR"
else
    unset ZDOTDIR
fi
unset DIRLUME_ZSH_USER_DOTDIR
if [[ -r "${ZDOTDIR-$HOME}/.zshenv" ]]; then
    builtin source "${ZDOTDIR-$HOME}/.zshenv"
fi
if [[ -o rcs ]]; then
    if (( ${+ZDOTDIR} )); then
        export DIRLUME_ZSH_USER_DOTDIR="$ZDOTDIR"
    fi
    export ZDOTDIR="$DIRLUME_ZSH_STARTUP"
else
    builtin source "$DIRLUME_ZSH_STARTUP/dirlume-prompt"
fi
"#,
    )?;
    std::fs::write(
        startup.path().join(".zshrc"),
        r#"
if (( ${+DIRLUME_ZSH_USER_DOTDIR} )); then
    export ZDOTDIR="$DIRLUME_ZSH_USER_DOTDIR"
else
    unset ZDOTDIR
fi
unset DIRLUME_ZSH_USER_DOTDIR
if [[ -r "${ZDOTDIR-$HOME}/.zshrc" ]]; then
    builtin source "${ZDOTDIR-$HOME}/.zshrc"
fi
builtin source "$DIRLUME_ZSH_STARTUP/dirlume-prompt"
"#,
    )?;
    let prompt = format!(
        "{}\n{}\n",
        r#"if [[ "$PWD" != "$DIRLUME_ZSH_DIRECTORY" ]]; then builtin cd -- "$DIRLUME_ZSH_DIRECTORY"; fi
unset DIRLUME_ZSH_STARTUP DIRLUME_ZSH_DIRECTORY"#,
        unix_prompt("zsh", false)
    );
    std::fs::write(startup.path().join("dirlume-prompt"), prompt)?;
    Ok(startup)
}

struct Terminal {
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn ChildKiller + Send + Sync>,
    #[cfg(windows)]
    directory_requests: Option<tempfile::TempDir>,
    #[cfg(windows)]
    cmd_path: Option<OsString>,
    #[cfg(unix)]
    _zsh_startup: Option<tempfile::TempDir>,
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

#[derive(Clone)]
enum SharedTerminal {
    Local(Arc<Mutex<Terminal>>),
    Ssh(Arc<ssh::RemoteTerminal>),
}

#[derive(Default)]
pub struct Terminals(Mutex<HashMap<u32, SharedTerminal>>);

impl Terminals {
    fn get(&self, id: u32) -> Result<SharedTerminal> {
        self.0
            .lock()
            .map_err(message)?
            .get(&id)
            .cloned()
            .ok_or_else(|| "This terminal session has closed.".to_owned())
    }

    pub(crate) fn remote(&self, id: u32) -> Result<Arc<ssh::RemoteTerminal>> {
        match self.get(id)? {
            SharedTerminal::Ssh(terminal) => Ok(terminal),
            SharedTerminal::Local(_) => Err("This terminal is not an SSH session.".to_owned()),
        }
    }

    #[cfg(windows)]
    pub(crate) fn cmd_path(&self, id: u32) -> Result<OsString> {
        match self.get(id)? {
            SharedTerminal::Local(terminal) => terminal.lock().map_err(message)?.cmd_path.clone(),
            SharedTerminal::Ssh(_) => None,
        }
        .ok_or_else(|| "This terminal is not a Command Prompt session.".to_owned())
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum Output {
    Data { data: String },
    Finished { code: u32 },
    Closed,
    Disconnected,
}

fn size(rows: u16, cols: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(1, 256),
        cols: cols.clamp(1, 512),
        pixel_width: 0,
        pixel_height: 0,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTerminal {
    id: u32,
    directory: String,
    prompt_token: String,
    rows: u16,
    cols: u16,
    refresh_environment: bool,
    ssh: Option<SshSource>,
    user_menu: Option<user_menu::Run>,
    #[cfg(windows)]
    #[serde(default)]
    shell: WindowsShell,
}

#[cfg(windows)]
#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum WindowsShell {
    #[default]
    Powershell,
    Cmd,
}

#[derive(Deserialize)]
struct SshSource {
    connection: u32,
    segments: Vec<String>,
}

pub fn shell_program() -> std::ffi::OsString {
    #[cfg(windows)]
    {
        "powershell.exe".into()
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into())
    }
}

fn create(request: OpenTerminal, output: Channel<Output>) -> Result<(Arc<Mutex<Terminal>>, bool)> {
    let cwd = local::absolute(&request.directory).map_err(message)?;
    let shell = shell_program();
    #[cfg(windows)]
    let cmd = request.shell == WindowsShell::Cmd;
    #[cfg(windows)]
    let directory_requests = (!cmd).then(|| tempfile::tempdir().ok()).flatten();
    #[cfg(windows)]
    let mut command = {
        let program = if cmd {
            let root = std::env::var_os("SystemRoot")
                .ok_or("The Windows system folder is unavailable.")?;
            std::path::PathBuf::from(root)
                .join("System32")
                .join("cmd.exe")
                .into_os_string()
        } else {
            shell.clone()
        };
        let mut command = CommandBuilder::new(program);
        crate::windows_environment::apply(&mut command, request.refresh_environment)
            .map_err(message)?;
        if cmd {
            command.args(["/d", "/v:off"]);
            command.env(
                "PROMPT",
                format!(
                    "$E]133;A;{0}:$P$E\\$P$G$S$E]133;B;{0}$E\\",
                    request.prompt_token
                ),
            );
            command
        } else {
            if let Some(requests) = &directory_requests {
                command.env(
                    "DIRLUME_DIRECTORY_REQUEST",
                    requests.path().join("directory"),
                );
            }
            // Pass the bootstrap as one argument through the Windows command line.
            let startup = STANDARD.encode(
                POWERSHELL_PROMPT
                    .encode_utf16()
                    .flat_map(u16::to_le_bytes)
                    .collect::<Vec<_>>(),
            );
            command.args(["-NoLogo", "-NoExit", "-EncodedCommand", &startup]);
            command
        }
    };
    #[cfg(not(windows))]
    let mut command = CommandBuilder::new(&shell);
    #[cfg(unix)]
    let zsh_startup = (std::path::Path::new(&shell).file_name()
        == Some(std::ffi::OsStr::new("zsh")))
    .then(|| configure_zsh(&mut command, cwd))
    .transpose()
    .map_err(message)?;
    #[cfg(unix)]
    let zsh_tracks_prompt = zsh_startup.is_some();
    #[cfg(not(windows))]
    let _ = request.refresh_environment;
    command.cwd(cwd);
    command.env("TERM", "xterm-256color");
    command.env("DIRLUME_PROMPT_TOKEN", request.prompt_token);
    #[cfg(windows)]
    let cmd_path = cmd.then(|| command.get_env("PATH").unwrap_or_default().to_os_string());
    let terminal = start_pty(
        command,
        size(request.rows, request.cols),
        output,
        None,
        #[cfg(windows)]
        directory_requests,
        #[cfg(unix)]
        zsh_startup,
    )?;
    #[cfg(windows)]
    if let Some(path) = cmd_path {
        terminal.lock().map_err(message)?.cmd_path = Some(path);
    }
    #[cfg(not(windows))]
    let tracks_prompt = zsh_tracks_prompt
        || install_prompt(&shell, &mut *terminal.lock().map_err(message)?.writer)
            .map_err(message)?;
    #[cfg(windows)]
    let tracks_prompt = true;
    Ok((terminal, tracks_prompt))
}

fn start_pty(
    command: CommandBuilder,
    dimensions: PtySize,
    output: Channel<Output>,
    menu_label: Option<String>,
    #[cfg(windows)] directory_requests: Option<tempfile::TempDir>,
    #[cfg(unix)] zsh_startup: Option<tempfile::TempDir>,
) -> Result<Arc<Mutex<Terminal>>> {
    let pair = native_pty_system().openpty(dimensions).map_err(message)?;
    let mut reader = pair.master.try_clone_reader().map_err(message)?;
    let writer = pair.master.take_writer().map_err(message)?;
    let mut child = pair.slave.spawn_command(command).map_err(message)?;
    drop(pair.slave);
    let terminal = Arc::new(Mutex::new(Terminal {
        master: Some(pair.master),
        writer,
        child: child.clone_killer(),
        #[cfg(windows)]
        directory_requests,
        #[cfg(windows)]
        cmd_path: None,
        #[cfg(unix)]
        _zsh_startup: zsh_startup,
    }));
    let (child, menu_status) = if menu_label.is_some() {
        let terminal = Arc::downgrade(&terminal);
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("dirlume-menu-wait".into())
            .spawn(move || {
                let _ = send.send(child.wait());
                // ConPTY keeps its output open until the pseudoconsole closes, even
                // after the shell has exited. Release it while the reader drains.
                let master = terminal
                    .upgrade()
                    .and_then(|terminal| terminal.lock().ok()?.master.take());
                drop(master);
            })
            .map_err(message)?;
        (None, Some(receive))
    } else {
        (Some(child), None)
    };
    std::thread::Builder::new()
        .name("dirlume-terminal".into())
        .spawn(move || {
            if let Some(label) = &menu_label {
                let label: String = label
                    .chars()
                    .filter(|character| !character.is_control())
                    .collect();
                let _ = output.send(Output::Data {
                    data: STANDARD.encode(format!("{label}\r\n")),
                });
            }
            let mut bytes = [0; 8192];
            loop {
                let length = match reader.read(&mut bytes) {
                    Ok(length) => length,
                    Err(error) => {
                        // Unplugging the child side of a PTY commonly returns EIO on Linux.
                        let closed = matches!(
                            error.kind(),
                            std::io::ErrorKind::BrokenPipe | std::io::ErrorKind::UnexpectedEof
                        ) || (cfg!(unix) && error.raw_os_error() == Some(5));
                        if !closed {
                            failure("read_terminal", FailureCode::Io, error.raw_os_error());
                        }
                        break;
                    }
                };
                if length == 0
                    || output
                        .send(Output::Data {
                            data: STANDARD.encode(&bytes[..length]),
                        })
                        .is_err()
                {
                    break;
                }
            }
            if let Some(status) = menu_status
                .and_then(|receiver| receiver.recv().ok())
                .and_then(std::result::Result::ok)
            {
                let _ = output.send(Output::Finished {
                    code: status.exit_code(),
                });
            } else {
                let _ = output.send(Output::Closed);
            }
            if let Some(mut child) = child {
                if let Err(error) = child.wait() {
                    failure("wait_terminal", FailureCode::Io, error.raw_os_error());
                }
            }
        })
        .map_err(message)?;
    Ok(terminal)
}

#[tauri::command]
pub async fn open_terminal(
    mut request: OpenTerminal,
    output: Channel<Output>,
    state: State<'_, Terminals>,
    ssh_state: State<'_, ssh::SshState>,
    app: AppHandle,
    menus: State<'_, user_menu::UserMenus>,
) -> Result<bool> {
    let id = request.id;
    let connection = request
        .ssh
        .as_ref()
        .map(|source| ssh_state.connection(source.connection))
        .transpose()?;
    let user_menu = request
        .user_menu
        .take()
        .map(|run| user_menu::config_path(&app).map(|personal| (run, personal)))
        .transpose()?;
    if connection.is_some() && user_menu.is_some() {
        return Err("Choose a local file pane to use the User Menu.".into());
    }
    let menus = menus.inner().clone();
    let (terminal, tracks_prompt) = blocking_for("open_terminal", move || {
        if let (Some(source), Some(connection)) = (&request.ssh, connection) {
            let dimensions = size(request.rows, request.cols);
            let terminal = ssh::open_shell(
                &connection,
                &source.segments,
                &request.prompt_token,
                dimensions.rows,
                dimensions.cols,
            )?;
            Ok((SharedTerminal::Ssh(Arc::new(terminal)), true))
        } else if let Some((run, personal)) = user_menu {
            let (command, label) = menus.prepare(run, &personal, request.refresh_environment)?;
            let terminal = start_pty(
                command,
                size(request.rows, request.cols),
                output,
                Some(label),
                #[cfg(windows)]
                None,
                #[cfg(unix)]
                None,
            )?;
            Ok((SharedTerminal::Local(terminal), false))
        } else {
            create(request, output)
                .map(|(terminal, tracks_prompt)| (SharedTerminal::Local(terminal), tracks_prompt))
        }
    })
    .await?;
    state.0.lock().map_err(message)?.insert(id, terminal);
    Ok(tracks_prompt)
}

#[tauri::command]
pub async fn read_ssh_terminal(id: u32, state: State<'_, Terminals>) -> Result<Output> {
    // A pending read owns only the receiver, so closing the terminal can abort the producer.
    let output = state.remote(id)?.output();
    let event = output.lock().await.recv().await;
    Ok(event.unwrap_or(Output::Disconnected))
}

#[tauri::command]
pub async fn write_terminal(id: u32, data: String, state: State<'_, Terminals>) -> Result<()> {
    let terminal = state.get(id)?;
    blocking(move || match terminal {
        SharedTerminal::Local(terminal) => {
            let mut terminal = terminal.lock().map_err(message)?;
            terminal
                .writer
                .write_all(data.as_bytes())
                .map_err(message)?;
            terminal.writer.flush().map_err(message)
        }
        SharedTerminal::Ssh(terminal) => terminal.write(data),
    })
    .await
}

#[tauri::command]
pub async fn follow_terminal_directory(
    id: u32,
    directory: String,
    state: State<'_, Terminals>,
) -> Result<()> {
    #[cfg(windows)]
    {
        let SharedTerminal::Local(terminal) = state.get(id)? else {
            return Err("This terminal is not a local PowerShell session.".into());
        };
        blocking(move || {
            let directory = local::absolute(&directory).map_err(message)?;
            let mut terminal = terminal.lock().map_err(message)?;
            let requests = terminal
                .directory_requests
                .as_ref()
                .ok_or("This terminal cannot change directories automatically.")?;
            std::fs::write(
                requests.path().join("directory"),
                local::display_path(directory).map_err(message)?,
            )
            .map_err(message)?;
            // Ctrl+Alt+Shift+F11 invokes the PSReadLine handler without accepting the input line.
            terminal.writer.write_all(b"\x1b[23;8~").map_err(message)?;
            terminal.writer.flush().map_err(message)
        })
        .await
    }
    #[cfg(not(windows))]
    {
        let _ = (id, directory, state);
        Err("This terminal is not a local PowerShell session.".into())
    }
}

#[tauri::command]
pub async fn resize_terminal(
    id: u32,
    rows: u16,
    cols: u16,
    state: State<'_, Terminals>,
) -> Result<()> {
    let terminal = state.get(id)?;
    let size = size(rows, cols);
    blocking(move || match terminal {
        SharedTerminal::Local(terminal) => {
            if let Some(master) = &terminal.lock().map_err(message)?.master {
                master.resize(size).map_err(message)?;
            }
            Ok(())
        }
        SharedTerminal::Ssh(terminal) => terminal.resize(size.rows, size.cols),
    })
    .await
}

#[tauri::command]
pub async fn close_terminal(id: u32, state: State<'_, Terminals>) -> Result<()> {
    let terminal = state.0.lock().map_err(message)?.remove(&id);
    blocking(move || {
        drop(terminal);
        Ok(())
    })
    .await
}

#[cfg(test)]
pub(crate) fn run_menu_fixture(command: CommandBuilder) -> (u32, String) {
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };

    let (send, receive) = mpsc::channel();
    let output = Channel::new(move |value| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = value {
            let _ = send.send(serde_json::from_str::<serde_json::Value>(&json).unwrap());
        }
        Ok(())
    });
    let terminal = start_pty(
        command,
        size(24, 80),
        output,
        Some("Fixture".into()),
        #[cfg(windows)]
        None,
        #[cfg(unix)]
        None,
    )
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut bytes = Vec::new();
    let mut answered = [
        ("\x1b[6n", b"\x1b[1;1R".as_slice(), 0),
        ("\x1b[c", b"\x1b[?1;2c".as_slice(), 0),
    ];
    loop {
        let value = receive
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap_or_else(|_| {
                panic!(
                    "No menu exit result after output: {}",
                    String::from_utf8_lossy(&bytes)
                )
            });
        if let Some(code) = value["code"].as_u64() {
            return (code as u32, String::from_utf8_lossy(&bytes).into_owned());
        }
        let data = value["data"]
            .as_str()
            .expect("Expected terminal output or an exit code");
        bytes.extend(STANDARD.decode(data).unwrap());
        let transcript = String::from_utf8_lossy(&bytes);
        for (query, response, count) in &mut answered {
            let requests = transcript.matches(*query).count();
            if requests > *count {
                let mut terminal = terminal.lock().unwrap();
                for _ in *count..requests {
                    let _ = terminal.writer.write_all(response);
                }
                let _ = terminal.writer.flush();
                *count = requests;
            }
        }
    }
}

#[cfg(all(test, unix))]
#[test]
fn zsh_initializes_from_files_before_the_first_pty_prompt() {
    use std::{fs, path::Path, sync::mpsc, time::Duration};

    let shell = ["/bin/zsh", "/usr/bin/zsh"]
        .into_iter()
        .find(|shell| Path::new(shell).is_file());
    let Some(shell) = shell else { return };
    let fixture = tempfile::tempdir().unwrap();
    let dotdir = fixture.path().join("user startup");
    fs::create_dir(&dotdir).unwrap();
    fs::write(dotdir.join(".zshenv"), "export STARTUP_FROM_USER=present\n").unwrap();
    fs::write(dotdir.join(".zshrc"), "cd /\n").unwrap();
    // Keep distro first-run helpers away from the build user's actual home.
    fs::write(fixture.path().join(".zshenv"), "# Test home\n").unwrap();
    let token = "Dirlume-zsh-startup-test";
    for pane in ["left", "right"] {
        let root = fixture.path().join(pane);
        let next = root.join("test directory");
        fs::create_dir_all(&next).unwrap();
        let root = root.canonicalize().unwrap();
        let next = next.canonicalize().unwrap();
        let pair = native_pty_system().openpty(size(24, 80)).unwrap();
        let mut command = CommandBuilder::new(shell);
        command.arg("-d");
        command.cwd(&root);
        command.env("HOME", fixture.path());
        command.env("ZDOTDIR", &dotdir);
        command.env("DIRLUME_PROMPT_TOKEN", token);
        command.env("TERM", "xterm-256color");
        command.env("PS1", "dirlume-startup-test> ");
        command.env("HISTFILE", "/dev/null");
        let _startup = configure_zsh(&mut command, &root).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let mut child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let (send, receive) = mpsc::channel();
        let (ready, prompt_ready) = mpsc::channel();
        std::thread::spawn(move || {
            let mut transcript = Vec::new();
            let mut chunk = [0; 4096];
            let first_prompt = b"dirlume-startup-test> ";
            while let Ok(count @ 1..) = reader.read(&mut chunk) {
                transcript.extend(&chunk[..count]);
                if transcript
                    .windows(first_prompt.len())
                    .any(|part| part == first_prompt)
                {
                    let _ = ready.send(());
                    break;
                }
            }
            let _ = reader.read_to_end(&mut transcript);
            let _ = send.send(String::from_utf8_lossy(&transcript).into_owned());
        });
        if let Err(error) = prompt_ready.recv_timeout(Duration::from_secs(15)) {
            let _ = child.kill();
            let _ = child.wait();
            let transcript = receive.recv_timeout(Duration::from_secs(2)).ok();
            panic!("Zsh did not reach its first prompt: {error}; output was {transcript:?}");
        }
        writer.write_all(b"printf 'profile:%s\\n' \"$STARTUP_FROM_USER\"\ncd -- 'test directory'\npwd\nexit\n").unwrap();
        writer.flush().unwrap();
        let transcript = receive
            .recv_timeout(Duration::from_secs(15))
            .unwrap_or_else(|error| {
                let _ = child.kill();
                panic!("Zsh did not finish: {error}");
            });
        assert!(child.wait().unwrap().success(), "{transcript:?}");
        assert!(transcript.contains("profile:present"), "{transcript:?}");
        assert!(!transcript.contains("__dirlume_prompt"), "{transcript:?}");
        let marker = format!("\x1b]2;{token}:0:");
        let directories: Vec<_> = transcript
            .split(&marker)
            .skip(1)
            .map(|tail| STANDARD.decode(tail.split_once(':').unwrap().0).unwrap())
            .collect();
        assert_eq!(
            directories.first().map(Vec::as_slice),
            Some(root.as_os_str().as_encoded_bytes()),
            "{transcript:?}"
        );
        assert!(
            directories
                .iter()
                .any(|path| path.as_slice() == next.as_os_str().as_encoded_bytes()),
            "{transcript:?}"
        );
    }
}

#[cfg(all(test, unix))]
#[test]
fn ssh_directory_widget_preserves_bash_history() {
    let shell = std::env::var("DIRLUME_TEST_BASH").unwrap_or_else(|_| "/bin/bash".to_owned());
    check_ssh_directory_widget(&shell, &["--noprofile", "--norc", "-i"]);
}

#[cfg(all(test, unix))]
#[test]
fn ssh_directory_widget_preserves_zsh_history() {
    if let Some(shell) = ["/bin/zsh", "/usr/bin/zsh"]
        .into_iter()
        .find(|shell| std::path::Path::new(shell).is_file())
    {
        check_ssh_directory_widget(shell, &["-f", "-i"]);
    }
}

#[cfg(all(test, unix))]
fn check_ssh_directory_widget(shell: &str, args: &[&str]) {
    use std::{fs, path::Path, sync::mpsc, time::Duration};

    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    let first = root.join("first folder");
    let destination = root.join("Привіт 'folder'\n");
    fs::create_dir(&first).unwrap();
    fs::create_dir(&destination).unwrap();
    let history = root.join("shell-history");
    let token = "Dirlume-SSH-directory-fixture";
    let title = |suffix: &str| format!("\x1b]2;{token}:{suffix}\x07");
    let path_marker = |path: &Path| {
        format!(
            "\x1b]2;{token}:0:{}:",
            STANDARD.encode(path.as_os_str().as_encoded_bytes())
        )
    };
    let shell_name = Path::new(shell).file_name().unwrap().to_str().unwrap();
    let mut command = CommandBuilder::new(shell);
    command.args(args);
    command.cwd(&root);
    command.env("TERM", "xterm-256color");
    command.env("HOME", &root);
    command.env("ZDOTDIR", &root);
    command.env("INPUTRC", "/dev/null");
    command.env("HISTFILE", &history);
    command.env("PS1", "quiet-fixture> ");
    command.env("DIRLUME_PROMPT_TOKEN", token);
    command.env("DIRLUME_SHELL_INIT", unix_prompt(shell_name, true));
    let pair = native_pty_system().openpty(size(24, 120)).unwrap();
    let mut reader = pair.master.try_clone_reader().unwrap();
    let mut writer = pair.master.take_writer().unwrap();
    let mut child = pair.slave.spawn_command(command).unwrap();
    drop(pair.slave);
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = [0; 4096];
        while let Ok(count @ 1..) = reader.read(&mut bytes) {
            if send.send(bytes[..count].to_vec()).is_err() {
                break;
            }
        }
    });
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut pending = Vec::new();
        let mut wait = |marker: &str| loop {
            if let Some(index) = pending
                .windows(marker.len())
                .position(|bytes| bytes == marker.as_bytes())
            {
                return String::from_utf8_lossy(
                    &pending.drain(..index + marker.len()).collect::<Vec<_>>(),
                )
                .into_owned();
            }
            let bytes = receive
                .recv_timeout(Duration::from_secs(8))
                .unwrap_or_else(|error| {
                    panic!(
                        "{shell}: missing {marker:?}: {error}; output was {:?}",
                        String::from_utf8_lossy(&pending)
                    );
                });
            pending.extend(bytes);
        };
        let mut send = |bytes: &[u8]| {
            writer.write_all(bytes).unwrap();
            writer.flush().unwrap();
        };
        wait("quiet-fixture> ");
        // Zsh -f bypasses first-run/profile scripts. Re-enable history persistence once it is running.
        let history_setting = if shell_name == "zsh" {
            "setopt rcs; "
        } else {
            ""
        };
        send(
            format!(": '{token}'; {history_setting}HISTSIZE=100; SAVEHIST=100; eval \"$DIRLUME_SHELL_INIT\"\r").as_bytes(),
        );
        wait(&title("quiet-directory"));
        wait(&path_marker(&root));
        wait("quiet-fixture> ");
        let marks_bash_input = cfg!(target_os = "linux") && shell_name == "bash";
        if marks_bash_input {
            wait(&title("bash-input"));
        }
        let manual = "printf 'manual command\\n'";
        send(format!("{manual}\r").as_bytes());
        if marks_bash_input {
            let input = wait(&title("bash-submit"));
            assert!(input.contains(manual), "{input:?}");
        }
        wait(&title(&format!("command:{}", STANDARD.encode(manual))));
        wait(&path_marker(&root));
        wait("quiet-fixture> ");
        for (request, expected) in [
            (&first, &first),
            (&destination, &destination),
            (&root.join("missing directory"), &destination),
        ] {
            let encoded = STANDARD.encode(request.as_os_str().as_encoded_bytes());
            send(b"\x1b[999~");
            let mut output = wait(&title("directory-input"));
            send(format!("{encoded}:").as_bytes());
            output.push_str(&wait(&title("directory-done")));
            send(b"\r");
            let prompt = path_marker(expected);
            let before_prompt = wait(&prompt);
            output.push_str(before_prompt.strip_suffix(&prompt).unwrap());
            output.push_str(&wait("quiet-fixture> "));
            assert!(!output.contains(&format!("{encoded}:")), "{output:?}");
            assert!(!output.contains(&format!(": '{token}';")), "{output:?}");
            assert!(
                !output.contains(&format!("\x1b]2;{token}:command:")),
                "{output:?}"
            );
            if request != expected {
                assert!(output.contains("missing directory"), "{output:?}");
            }
        }
        // Up Arrow still recalls the user's most recent command after both synchronizations.
        send(b"\x1bOA\r");
        wait("manual command\r\n");
        wait(&path_marker(&destination));
        wait("quiet-fixture> ");
        send(b"pwd\r");
        wait(&format!(
            "{}\r\n",
            destination.display().to_string().replace('\n', "\r\n")
        ));
        wait(&path_marker(&destination));
        wait("quiet-fixture> ");
        send(b"cd ..\r");
        wait(&title(&format!("command:{}", STANDARD.encode("cd .."))));
        wait(&path_marker(&root));
        wait("quiet-fixture> ");
        if shell_name == "bash" {
            for (keys, command) in [
                (b"echo abc\x1b[DX\r".as_slice(), "echo abXc"),
                (b"echo abc\x1b[D\x1b[2~X\r".as_slice(), "echo abX"),
            ] {
                send(keys);
                wait(&title(&format!("command:{}", STANDARD.encode(command))));
                wait(&path_marker(&root));
                wait("quiet-fixture> ");
            }
        }
        send(b"exit\r");
        assert!(child.wait().unwrap().success());
        let history = fs::read_to_string(history).unwrap();
        assert!(history.contains(manual), "{history:?}");
        assert!(history.contains("cd .."), "{history:?}");
        assert!(!history.contains("cd --"), "{history:?}");
        assert!(!history.contains("missing directory"), "{history:?}");
        assert!(
            !history.contains(&STANDARD.encode(destination.as_os_str().as_encoded_bytes())),
            "{history:?}"
        );
    }));
    if let Err(error) = result {
        let _ = child.kill();
        let _ = child.wait();
        std::panic::resume_unwind(error);
    }
}

#[cfg(all(test, unix))]
#[test]
fn reports_directory_changes_at_the_unix_shell_prompt() {
    use std::process::{Command, Stdio};

    let (shell, args): (&str, &[&str]) = if cfg!(target_os = "macos") {
        ("/bin/zsh", &["-f", "-i"])
    } else {
        ("/bin/bash", &["--noprofile", "--norc", "-i"])
    };
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    let next = root.join("test directory");
    std::fs::create_dir(&next).unwrap();
    let token = "Dirlume-directory-fixture";
    let mut child = Command::new(shell)
        .args(args)
        .current_dir(&root)
        .env("DIRLUME_PROMPT_TOKEN", token)
        .env("HISTFILE", "/dev/null")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    assert!(install_prompt(shell.as_ref(), &mut stdin).unwrap());
    writeln!(stdin, "cd -- 'test directory'").unwrap();
    writeln!(stdin, "cd -- 'missing directory'").unwrap();
    writeln!(stdin, "exit 0").unwrap();
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let prompt = format!("\x1b]2;{token}:0:");
    let directories: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .split(&prompt)
        .skip(1)
        .map(|marker| {
            let encoded = marker.split_once(':').unwrap().0;
            String::from_utf8(STANDARD.decode(encoded).unwrap()).unwrap()
        })
        .collect();
    assert_eq!(
        directories,
        [
            root.to_string_lossy().into_owned(),
            next.to_string_lossy().into_owned(),
            next.to_string_lossy().into_owned(),
        ]
    );
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };
    use tauri::ipc::InvokeResponseBody;

    const PROMPT_TOKEN: &str = "Dirlume-terminal-fixture";

    fn open_fixture(
        directory: &str,
        shell: WindowsShell,
    ) -> (Arc<Mutex<Terminal>>, mpsc::Receiver<Vec<u8>>) {
        let (send, receive) = mpsc::channel();
        let output = Channel::new(move |body| {
            if let InvokeResponseBody::Json(body) = body {
                let value: serde_json::Value = serde_json::from_str(&body).unwrap();
                if let Some(encoded) = value["data"].as_str() {
                    let _ = send.send(STANDARD.decode(encoded).unwrap());
                }
            }
            Ok(())
        });
        let (terminal, _) = create(
            OpenTerminal {
                id: 1,
                directory: directory.to_owned(),
                prompt_token: PROMPT_TOKEN.to_owned(),
                rows: 25,
                cols: 120,
                refresh_environment: false,
                ssh: None,
                user_menu: None,
                shell,
            },
            output,
        )
        .unwrap();
        (terminal, receive)
    }

    fn read_until(
        terminal: &Arc<Mutex<Terminal>>,
        receive: &mpsc::Receiver<Vec<u8>>,
        found: impl Fn(&str) -> bool,
    ) -> Option<String> {
        let expires = Instant::now() + Duration::from_secs(15);
        let mut bytes = Vec::new();
        let mut responses = [
            ("\x1b[6n", b"\x1b[1;1R".as_slice(), 0),
            ("\x1b[c", b"\x1b[?1;2c".as_slice(), 0),
        ];
        while let Ok(chunk) =
            receive.recv_timeout(expires.saturating_duration_since(Instant::now()))
        {
            bytes.extend(chunk);
            let output = String::from_utf8_lossy(&bytes);
            for (query, reply, answered) in &mut responses {
                let requests = output.matches(*query).count();
                if requests > *answered {
                    let mut terminal = terminal.lock().unwrap();
                    for _ in *answered..requests {
                        terminal.writer.write_all(reply).unwrap();
                    }
                    terminal.writer.flush().unwrap();
                    *answered = requests;
                }
            }
            if found(&output) {
                return None;
            }
        }
        Some(String::from_utf8_lossy(&bytes[..bytes.len().min(2200)]).into_owned())
    }

    #[test]
    fn cmd_prompt_and_batch_scripts_work_in_the_real_pty() {
        let fixture = tempfile::tempdir().unwrap();
        let cwd = fixture.path().join("folder with spaces");
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(
            cwd.join("first script.bat"),
            "@echo off\r\necho CMD-bat-%DIRLUME_PROMPT_TOKEN%\r\n",
        )
        .unwrap();
        std::fs::write(
            cwd.join("second script.cmd"),
            "@echo off\r\necho CMD-cmd-%DIRLUME_PROMPT_TOKEN%\r\n",
        )
        .unwrap();
        let directory = local::display_path(&cwd).unwrap();
        let marker = format!("\x1b]133;A;{PROMPT_TOKEN}:{}", cwd.display());
        let (terminal, receive) = open_fixture(&directory, WindowsShell::Cmd);
        let missed = read_until(&terminal, &receive, |output| output.contains(&marker));
        assert!(
            missed.is_none(),
            "Missing CMD prompt {marker:?}: {missed:?}"
        );
        for (command, echo_end, expected) in [
            (
                "echo BUILTIN-%DIRLUME_PROMPT_TOKEN%",
                "TOKEN%",
                format!("BUILTIN-{PROMPT_TOKEN}"),
            ),
            (
                "fir\x7f\x7f\x7f\".\\first script.bat\"",
                "bat\"",
                format!("CMD-bat-{PROMPT_TOKEN}"),
            ),
            (
                "\".\\second script.cmd\"",
                "cmd\"",
                format!("CMD-cmd-{PROMPT_TOKEN}"),
            ),
        ] {
            {
                let mut terminal = terminal.lock().unwrap();
                terminal.writer.write_all(command.as_bytes()).unwrap();
                terminal.writer.flush().unwrap();
            }
            // Synchronize with CMD's line editor before submitting a separate Enter key.
            let missed = read_until(&terminal, &receive, |output| output.contains(echo_end));
            assert!(missed.is_none(), "CMD did not echo {command}: {missed:?}");
            {
                let mut terminal = terminal.lock().unwrap();
                terminal.writer.write_all(b"\r").unwrap();
                terminal.writer.flush().unwrap();
            }
            let missed = read_until(&terminal, &receive, |output| {
                output
                    .find(&expected)
                    .is_some_and(|at| output[at..].contains(&marker))
            });
            assert!(
                missed.is_none(),
                "CMD did not reach the prompt after {command}: {missed:?}"
            );
        }
    }

    #[test]
    fn reports_powershell_submission_from_the_real_pty() {
        let fixture = tempfile::tempdir().unwrap();
        let directory = local::display_path(fixture.path()).unwrap();
        let initial_prompt = format!("{PROMPT_TOKEN}:1:");
        let mut attempt = 1;
        let (terminal, receive) = loop {
            let (terminal, receive) = open_fixture(&directory, WindowsShell::Powershell);
            let Some(output) = read_until(&terminal, &receive, |output| {
                output.contains(&initial_prompt)
            }) else {
                break (terminal, receive);
            };
            // A hosted Windows runner can stall while ConPTY negotiates its initial cursor position.
            // Retry only the startup handshake. The submission assertion still requires a live shell.
            assert!(
                attempt < 3 && output.contains("\x1b[6n"),
                "Initial PowerShell prompt missing on attempt {attempt}; received: {output:?}"
            );
            eprintln!("Retrying ConPTY startup after attempt {attempt}: {output:?}");
            attempt += 1;
        };
        let submitted = "Write-Output 'terminal-history-fixture'";
        {
            let mut terminal = terminal.lock().unwrap();
            write!(terminal.writer, "{submitted}\r").unwrap();
            terminal.writer.flush().unwrap();
        }
        let command = STANDARD.encode(submitted);
        let submitted_marker = format!("Dirlume-terminal-fixture:command:1:{command}\x07");
        let prompt_marker = format!(":1:{command}:");
        // ConPTY can coalesce the submission and prompt title updates for a fast command.
        let missed = read_until(&terminal, &receive, |output| {
            output.contains(&submitted_marker)
                || output.split("\x1b]").any(|title| {
                    title.contains("Dirlume-terminal-fixture:2:") && title.contains(&prompt_marker)
                })
        });
        assert!(
            missed.is_none(),
            "Submitted command marker missing: {missed:?}"
        );
    }
}

#[cfg(test)]
mod bash_history_tests {
    use super::install_prompt;
    use std::{
        ffi::OsStr,
        io::Write,
        process::{Command, Stdio},
    };
    #[test]
    fn reports_only_history_eligible_submissions() {
        #[cfg(windows)]
        let bash = std::path::PathBuf::from(std::env::var_os("ProgramFiles").unwrap_or_default())
            .join("Git/bin/bash.exe");
        #[cfg(windows)]
        if !bash.is_file() {
            return;
        }
        #[cfg(unix)]
        let bash = "bash";
        let mut shell = Command::new(bash)
            .args(["--noprofile", "--norc", "-i"])
            .env("HISTFILE", "/dev/null")
            .env("HISTCONTROL", "ignorespace")
            .env("HISTIGNORE", "*ignored-marker*")
            .env("DIRLUME_PROMPT_TOKEN", "fixture")
            .env("PS1", "")
            .env("PS2", "")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = shell.stdin.take().unwrap();
        install_prompt(OsStr::new("bash"), &mut input).unwrap();
        writeln!(
            input,
            ": allowed-marker\n: ignored-marker\n : private-marker\nexit"
        )
        .unwrap();
        drop(input);
        let result = shell.wait_with_output().unwrap();
        assert!(result.status.success());
        use base64::{engine::general_purpose::STANDARD, Engine};
        let output = format!(
            "{}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        for (command, count) in [
            (": allowed-marker", 1),
            (": ignored-marker", 0),
            (" : private-marker", 0),
        ] {
            let marker = format!("fixture:command:{}\x07", STANDARD.encode(command));
            assert_eq!(output.matches(&marker).count(), count, "{command}");
        }
    }
}
