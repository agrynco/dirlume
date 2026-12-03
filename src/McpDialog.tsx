import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api, describeError, type McpConnection } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { DialogIconButton } from "./DialogActions";
import { errorText, t } from "./i18n";
import { executeMcp, prepareMcpFileChange, type McpAction, type McpApproval, type McpContext, type McpFileChange, type McpRevisions } from "./mcp";

export function McpRequests({ context, startAutomatically }: { context: McpContext; startAutomatically: boolean }) {
  const current = useRef(context);
  current.current = context;
  const [approval, setApproval] = useState<McpApproval | null>(null);
  const activeRequest = useRef("");
  const plan = useRef<{ id: string; tool: string; change: McpFileChange } | null>(null);
  const revisions = useRef<McpRevisions>(new Map());
  const [listening, setListening] = useState(false);
  const startRequested = useRef(false);
  useEffect(() => {
    if (!isTauri()) return;
    const subscriptions = [
      listen<McpAction>("mcp-action", ({ payload }) => {
        const state = current.current;
        activeRequest.current = payload.id;
        const previous = plan.current;
        plan.current = null;
        async function handle() {
          if (payload.phase === "prepare") {
            const change = await prepareMcpFileChange(payload, state);
            if (activeRequest.current !== payload.id) throw new Error("The MCP request has expired.");
            plan.current = { id: payload.id, tool: payload.tool, change };
            return { local: change.local, files: change.files };
          }
          if (payload.phase === "commit") {
            if (previous?.id !== payload.plan || previous.tool !== payload.tool) {
              throw new Error("The file operation approval has expired.");
            }
            return previous.change.apply(current.current);
          }
          return executeMcp(payload, { ...state, setPreferences: async (preferences) => {
            await state.setPreferences(preferences);
            current.current = { ...current.current, preferences };
          } }, revisions.current);
        }
        void handle().then(
          (result) => api.mcpResult(payload.id, { result }),
          (failure: unknown) => api.mcpResult(payload.id, { error: describeError(failure) }),
        ).catch(() => {});
      }),
      listen<McpApproval>("mcp-approval", ({ payload }) => {
        if (current.current.canConfirm) setApproval(payload);
        else void api.mcpDecision(payload.id, false).catch(() => {});
      }),
    ];
    let live = true;
    void Promise.all(subscriptions).then(() => { if (live) setListening(true); }).catch(() => {});
    return () => {
      live = false;
      for (const subscription of subscriptions) void subscription.then((close) => close()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!listening || !startAutomatically || startRequested.current) return;
    startRequested.current = true;
    void api.startMcp(true).catch(() => {});
  }, [listening, startAutomatically]);
  useEffect(() => {
    if (!approval) return;
    const timer = window.setTimeout(() => setApproval((current) => current?.id === approval.id ? null : current), 60_000);
    return () => window.clearTimeout(timer);
  }, [approval]);

  if (!approval) return null;
  const titles = { trash: "Move to Trash", permanent: "Delete permanently", terminate: "End processes", move: "Move", rename: "Rename" };
  async function decide(approved: boolean) {
    if (!approval) return;
    try { await api.mcpDecision(approval.id, approved); }
    finally { setApproval((current) => current?.id === approval.id ? null : current); }
  }
  const decline = () => { void decide(false).catch(() => {}); };
  return <Dialog title={t("Confirm MCP request")} helpTopic="mcp" tone="warning" onClose={decline}>
    <div className="dialog-body end-processes">
      <strong>{t(titles[approval.action])}</strong>
      <ul className="mcp-approval-paths">{approval.targets.map((target, index) => <li key={target}>
        <span>{target}</span>
        {approval.destinations[index] && <span className="mcp-approval-destination">
          <span className="mcp-approval-label">{t("Destination")}</span> <span>{approval.destinations[index]}</span>
        </span>}
      </li>)}</ul>
      {approval.action === "permanent" && <p>{t("This action cannot be undone.")}</p>}
      {approval.action === "terminate" && <p>{t("Ending processes may cause unsaved work to be lost.")}</p>}
    </div>
    <footer className="dialog-footer">
      <Button type="button" data-initial-focus onClick={decline}>{t("Cancel")}</Button>
      <Button type="button" className="alert-confirm" onClick={() => { void decide(true).catch(() => {}); }}>{t(titles[approval.action])}</Button>
    </footer>
  </Dialog>;
}

export function McpDialog({ onClose, administrator, autoStart, onAutoStart }: {
  onClose: () => void; administrator?: boolean; autoStart: boolean; onAutoStart: (enabled: boolean) => Promise<void>;
}) {
  const [connection, setConnection] = useState<McpConnection | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(true);
  const [copied, setCopied] = useState(false);
  const [reset, setReset] = useState(false);
  useEffect(() => {
    let live = true;
    const refresh = () => api.mcpConnection().then(
      (current) => { if (live && current) { setConnection(current.connection); setError(current.error ?? ""); } },
      (failure: unknown) => { if (live) setError(describeError(failure)); },
    );
    const listening = isTauri() ? listen("dirlume:mcp-status", () => { void refresh(); }) : Promise.resolve(() => {});
    void listening.catch(() => {}).then(refresh).finally(() => { if (live) setWorking(false); });
    return () => { live = false; void listening.then((close) => close()).catch(() => {}); };
  }, []);

  async function perform(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    setCopied(false);
    setReset(false);
    try {
      await action();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setWorking(false);
    }
  }
  const toggle = () => perform(async () => {
    if (connection) {
      await api.stopMcp();
      setConnection(null);
    } else setConnection(await api.startMcp());
  });
  const configuration = connection ? JSON.stringify({
    url: connection.endpoint,
    headers: { Authorization: "Bearer " + connection.token },
  }, null, 2) : "";
  return <Dialog title={t("MCP server")} helpTopic="mcp" onClose={onClose}>
    <div className="dialog-body">
      {!administrator && <label className="field-checkbox">
        <input type="checkbox" checked={autoStart} disabled={working} onChange={(event) => {
          const enabled = event.currentTarget.checked;
          void perform(() => onAutoStart(enabled));
        }} />
        {t("Start server automatically")}
      </label>}
      {connection ? <>
        <div className="mcp-configuration">
          <label className="field">{t("MCP connection configuration")}
            <textarea aria-label={t("MCP connection configuration")} readOnly rows={6} value={configuration}
              onFocus={(event) => event.currentTarget.select()} />
          </label>
          <DialogIconButton label={t("Copy connection configuration")} onClick={() => {
            void navigator.clipboard.writeText(configuration).then(() => setCopied(true),
              (failure: unknown) => setError(describeError(failure)));
          }}>{copied ? <Check /> : <Copy />}</DialogIconButton>
        </div>
        {copied && <span className="mcp-copy-status" role="status">{t("Copied")}</span>}
        {reset && <p role="status">{t("Access token reset. Copy the new configuration to reconnect your client.")}</p>}
        <p>{t("Use this configuration in a trusted MCP client on this computer.")}</p>
      </> : <p>{t("Start the local MCP server to connect an AI client.")}</p>}
      {error && <p role="alert" className="dialog-error">{errorText(error)}</p>}
    </div>
    <footer className="dialog-footer">
      {connection && <Button type="button" disabled={working} onClick={() => { void perform(async () => {
        setConnection(await api.resetMcpToken());
        setReset(true);
      }); }}>{t("Reset access token")}</Button>}
      <Button type="button" onClick={onClose}>{t("Close")}</Button>
      <Button type="button" className="primary" onClick={() => { void toggle(); }} disabled={working}>
        {t(connection ? "Stop server" : "Start server")}
      </Button>
    </footer>
  </Dialog>;
}
