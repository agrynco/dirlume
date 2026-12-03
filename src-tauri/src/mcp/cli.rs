use std::{
    net::{Ipv4Addr, TcpListener},
    sync::Mutex,
};

use axum_server::{tls_rustls::RustlsConfig, Handle};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};

use tauri::{Manager, State, WebviewWindow};

use super::{check_window, router, McpService, Session};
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
    if desktop
        .0
        .lock()
        .map_err(message)?
        .as_ref()
        .is_none_or(|instance| instance.session.is_some())
    {
        return Ok(());
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(message)?;
    listener.set_nonblocking(true).map_err(message)?;
    let session = Session::new(
        window.app_handle().clone(),
        listener.local_addr().map_err(message)?.port(),
        &service,
    )?;
    let rcgen::CertifiedKey { cert, signing_key } =
        rcgen::generate_simple_self_signed(vec![Ipv4Addr::LOCALHOST.to_string()])
            .map_err(message)?;
    let tls = RustlsConfig::from_der(vec![cert.der().to_vec()], signing_key.serialize_der())
        .await
        .map_err(message)?;
    let shutdown = Handle::new();
    let server = axum_server::from_tcp_rustls(listener, tls)
        .map_err(message)?
        .handle(shutdown.clone());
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
            certificate: URL_SAFE_NO_PAD.encode(cert.der()),
        })
        .map_err(message)?;
    let routes = router(session.clone());
    let stop = session.stopped.clone();
    tauri::async_runtime::spawn(async move {
        let serve = server.serve(routes.into_make_service());
        tokio::pin!(serve);
        tokio::select! {
            _ = &mut serve => {}
            () = stop.cancelled() => {
                shutdown.shutdown();
                let _ = serve.await;
            }
        }
    });
    instance.session = Some(session);
    Ok(())
}
