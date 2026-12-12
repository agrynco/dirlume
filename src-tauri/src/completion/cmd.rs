use std::{collections::BTreeMap, ffi::OsStr};

use super::*;

const BUILT_INS: &str = "assoc break call cd chdir cls color copy date del dir echo endlocal erase exit for ftype goto if md mkdir mklink move path pause popd prompt pushd rd rem ren rename rmdir set setlocal shift start time title type ver verify vol";

fn quote(path: &str) -> Option<String> {
    // An expansion in an inserted filename could change which file CMD opens.
    if path.contains(['%', '"']) || path.chars().any(char::is_control) {
        return None;
    }
    Some(
        if path
            .chars()
            .any(|c| c.is_whitespace() || "&|<>^()@".contains(c))
        {
            format!("\"{path}\"")
        } else {
            path.to_owned()
        },
    )
}

fn command_matches(context: &Context, cwd: &Path, path: &OsStr) -> Vec<Suggestion> {
    let mut matches = BTreeMap::new();
    for command in BUILT_INS.split_whitespace() {
        if starts_with(command, &context.prefix) {
            matches.insert(
                command.to_owned(),
                Suggestion {
                    label: command.to_owned(),
                    text: command.to_owned(),
                    directory: false,
                },
            );
        }
    }
    for directory in std::iter::once(cwd.to_owned())
        .chain(std::env::split_paths(path).map(|part| cwd.join(part)))
    {
        let Ok(entries) = fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(label) = entry.file_name().into_string() else {
                continue;
            };
            if !starts_with(&label, &context.prefix) || !executable(&entry.path()) {
                continue;
            }
            let invocation = if directory == cwd {
                format!(".\\{label}")
            } else {
                label.clone()
            };
            if let Some(text) = quote(&invocation) {
                matches
                    .entry(label.to_ascii_lowercase())
                    .or_insert(Suggestion {
                        label,
                        text,
                        directory: false,
                    });
            }
        }
    }
    matches.into_values().collect()
}

fn built_in_options(command: &str) -> &'static str {
    match command {
        "cd" | "chdir" => "/d /?",
        "copy" => "/a /b /d /v /n /y /-y /z /?",
        "del" | "erase" => "/p /f /s /q /a /?",
        "dir" => "/a /b /c /d /l /n /o /p /q /r /s /t /w /x /4 /?",
        "move" => "/y /-y /?",
        "rd" | "rmdir" => "/s /q /?",
        _ => "/?",
    }
}

pub(super) fn complete(request: &CompletionRequest, path: &OsStr) -> LocalCompletion {
    let Ok(cwd) = local::absolute(&request.directory) else {
        return LocalCompletion::default();
    };
    let Some(context) = shell_context_with_syntax(&request.line, request.caret, true, true) else {
        return LocalCompletion::default();
    };
    let command = context
        .words
        .first()
        .map(|word| word.to_ascii_lowercase())
        .unwrap_or_default();
    let directories_only = matches!(command.as_str(), "cd" | "chdir" | "pushd" | "rd" | "rmdir");
    let explicit_path = context.explicit_path(true);
    let path_operand = explicit_path || !command.is_empty() && !context.prefix.starts_with('/');
    let mut matches = if command.is_empty() && !explicit_path {
        command_matches(&context, cwd, path)
    } else if context.prefix.starts_with('/') && !explicit_path {
        if BUILT_INS.split_whitespace().any(|name| name == command) {
            built_in_options(&command)
                .split_whitespace()
                .filter(|option| starts_with(option, &context.prefix))
                .map(|option| Suggestion {
                    label: option.to_owned(),
                    text: option.to_owned(),
                    directory: false,
                })
                .collect()
        } else {
            platform::windows_options(&context)
                .unwrap_or_default()
                .matches
        }
    } else {
        Vec::new()
    };
    if path_operand {
        matches.extend(path_suggestions(
            cwd,
            &context.prefix,
            directories_only,
            true,
            quote,
        ));
    }
    matches.truncate(MAX_MATCHES);
    LocalCompletion {
        batch: CompletionBatch {
            index: context.index,
            length: context.length,
            matches,
            exclusive: false,
        },
        working_directory: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cmd_suggestions_match_the_working_directory_and_inherited_path() {
        let fixture = tempfile::tempdir().unwrap();
        let bin = fixture.path().join("bin");
        fs::create_dir(&bin).unwrap();
        fs::write(bin.join("fixture-tool.cmd"), "").unwrap();
        fs::write(fixture.path().join("fixture with spaces.bat"), "").unwrap();
        fs::create_dir(fixture.path().join("Work folder")).unwrap();
        let suggestions = |line: &str| {
            let batch = complete(
                &CompletionRequest {
                    session_key: None,
                    line: line.to_owned(),
                    caret: line.encode_utf16().count(),
                    directory: fixture.path().display().to_string(),
                    refresh_environment: false,
                    shell_environment: None,
                },
                bin.as_os_str(),
            )
            .batch;
            batch
                .matches
                .into_iter()
                .map(|item| item.text)
                .collect::<Vec<_>>()
        };
        assert_eq!(suggestions("di"), ["dir"]);
        assert_eq!(suggestions("dir /w"), ["/w"]);
        assert_eq!(
            suggestions("fixture"),
            ["\".\\fixture with spaces.bat\"", "fixture-tool.cmd"]
        );
        assert_eq!(suggestions("cd Work"), ["\"Work folder\\\""]);
        assert_eq!(suggestions("echo ok & cd \"Work"), ["\"Work folder\\\""]);
    }
}
