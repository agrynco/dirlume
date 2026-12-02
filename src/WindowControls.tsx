import { useEffect, useMemo, useState, type ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow, type Window as NativeWindow } from "@tauri-apps/api/window";
import { Minus, Square, X, Copy } from "lucide-react";
import { Button } from "./Button";
import { reportFrontendError } from "./diagnostics";
import { t } from "./i18n";
import appIcon from "../src-tauri/icons/128x128.png";

export function hasThemedWindowFrame() {
  return isTauri() && /Windows|Linux/.test(navigator.userAgent);
}

export function WindowTitleBar({ title, heading, handle, children }: {
  title: string;
  heading?: string;
  handle?: NativeWindow;
  children: ReactNode;
}) {
  return <header className="dialog-heading dialog-window-titlebar" data-tauri-drag-region={handle ? undefined : "deep"}
    onMouseDown={handle ? (event) => {
      if (event.button !== 0 || (event.target as Element).closest?.('button, [data-tauri-drag-region="false"]')) return;
      event.preventDefault();
      const action = event.detail === 2 ? handle.toggleMaximize() : handle.startDragging();
      void action.catch((error: unknown) => reportFrontendError("window_control", error));
    } : undefined}>
    <img className="dialog-window-icon" src={appIcon} alt="" />
    {heading ? <h2 id={heading} className="window-title-text" title={title}>{title}</h2> :
      <span className="window-title-text" title={title}>{title}</span>}
    {children}
  </header>;
}

export function WindowControls({ handle, onClose, closeDisabled = false }: {
  handle?: NativeWindow; onClose?: () => void; closeDisabled?: boolean;
} = {}) {
  const window = useMemo(() => handle ?? getCurrentWindow(), [handle]);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    const sync = () => {
      void window.isMaximized().then((value) => {
        if (active) setMaximized(value);
      }).catch((error: unknown) => reportFrontendError("window_state", error));
    };
    const resize = window.onResized(sync);
    sync();
    return () => {
      active = false;
      void resize.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [window]);

  const run = (action: Promise<void>) => {
    void action.catch((error: unknown) => reportFrontendError("window_control", error));
  };
  return <div className="window-controls" aria-label={t("Window controls")} role="group" data-tauri-drag-region="false">
    <Button type="button" aria-label={t("Minimize window")} onClick={() => run(window.minimize())}><Minus /></Button>
    <Button type="button" aria-label={t(maximized ? "Restore window" : "Maximize window")} onClick={() => run(window.toggleMaximize())}>
      {maximized ? <Copy /> : <Square />}
    </Button>
    <Button type="button" className="window-close" aria-label={t("Close window")} disabled={closeDisabled}
      onClick={onClose ?? (() => run(window.close()))}><X /></Button>
  </div>;
}
