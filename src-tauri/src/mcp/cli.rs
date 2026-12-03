use std::sync::Mutex;

use tauri::{Manager, State, WebviewWindow};

use super::{check_window, listen, McpService, Session};
use crate::{
    desktop::{message, Result},
    mcp_instances::{self, Endpoint, Registration},
};

#[derive(Default)]
pub(crate) struct CliDesktop(Mutex<Option<Instance>>);

struct Instance {
    registration: Registration,
    session: Option<Session>,
}

impl Drop for Instance {
    fn drop(&mut self) {
        if let Some(session) = &self.session {
            session.stopped.cancel();
        }
    }
}

impl CliDesktop {
    pub(crate) fn register(&self) -> Result<()> {
        #[cfg(windows)]
        if crate::windows_elevation::is_elevated() {
            return Ok(());
        }

        let registration =
            Registration::new(&mcp_instances::directory().map_err(message)?).map_err(message)?;
        *self.0.lock().map_err(message)? = Some(Instance {
            registration,
            session: None,
        });
        Ok(())
    }

    pub(crate) fn focus(&self) -> Result<()> {
        if let Some(instance) = self.0.lock().map_err(message)?.as_mut() {
            instance.registration.focus().map_err(message)?;
        }
        Ok(())
    }

    pub(crate) fn close(&self) {
        if let Ok(mut current) = self.0.lock() {
            current.take();
        }
    }
}

#[tauri::command]
pub(crate) async fn mcp_cli_ready(
    window: WebviewWindow,
    desktop: State<'_, CliDesktop>,
    service: State<'_, McpService>,
) -> Result<()> {
    check_window(&window)?;
    let (listener, session) = Session::bind(window.app_handle().clone(), &service).await?;
    let mut current = desktop.0.lock().map_err(message)?;
    let Some(instance) = current
        .as_mut()
        .filter(|instance| instance.session.is_none())
    else {
        return Ok(());
    };
    instance
        .registration
        .ready(Endpoint {
            port: session.port,
            token: session.token.clone(),
        })
        .map_err(message)?;
    listen(listener, &session);
    instance.session = Some(session);
    Ok(())
}
