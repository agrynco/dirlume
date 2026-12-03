#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--mcp") {
        std::process::exit(dirlume_lib::mcp_cli::run());
    }
    if let Some(status) = dirlume_lib::environment::helper() {
        std::process::exit(status);
    }
    dirlume_lib::run();
}
