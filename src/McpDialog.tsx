import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api, describeError, type McpConnection } from "./api";
import { reportFrontendError } from "./diagnostics";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { DialogIconButton } from "./DialogActions";
import { errorText, t } from "./i18n";
import { executeMcp, prepareMcpFileChange, prepareMcpTerminalCommand, type McpAction, type McpApproval, type McpContext, type McpRevisions } from "./mcp";

export function McpRequests({ context, ready }: { context: McpContext; ready: boolean }) {
  const current = useRef(context);
  current.current = context;
  const [approval, setApproval] = useState<McpApproval | null>(null);
  const activeRequest = useRef("");
  const plan = useRef<{ id: string; tool: string; apply: (context: McpContext) => Promise<unknown> } | null>(null);
  const revisions = useRef<McpRevisions>(new Map());
  const listeners = useRef<Promise<unknown> | null>(null);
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
            if (payload.tool === "run_terminal_command") {
              const command = prepareMcpTerminalCommand(payload, state);
              plan.current = { id: payload.id, tool: payload.tool, apply: command.apply };
              return command.target;
            }
            const change = await prepareMcpFileChange(payload, state);
            if (activeRequest.current !== payload.id) throw new Error("The MCP request has expired.");
            plan.current = { id: payload.id, tool: payload.tool, apply: change.apply };
            return { local: change.local, files: change.files };
          }
          if (payload.phase === "commit") {
            if (previous?.id !== payload.plan || previous.tool !== payload.tool) {
              throw new Error("The MCP approval has expired.");
            }
            return previous.apply(current.current);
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
    listeners.current = Promise.all(subscriptions);
    void listeners.current.catch(() => {});
    return () => { for (const subscription of subscriptions) void subscription.then((close) => close()).catch(() => {}); };
  }, []);
  useEffect(() => {
    if (!ready || !listeners.current) return;
    void listeners.current.then(() => api.mcpCliReady()).catch((error: unknown) => {
      reportFrontendError("mcp_cli_ready", error, "native_error");
    });
  }, [ready]);
  useEffect(() => {
    if (!approval) return;
    const timer = window.setTimeout(() => setApproval((current) => current?.id === approval.id ? null : current), 60_000);
    return () => window.clearTimeout(timer);
  }, [approval]);

  if (!approval) return null;
  const titles = { trash: "Move to Trash", permanent: "Delete permanently", terminate: "End processes",
    move: "Move", rename: "Rename", terminal: "Run command" };
  async function decide(approved: boolean) {
    if (!approval) return;
    try { await api.mcpDecision(approval.id, approved); }
    finally { setApproval((current) => current?.id === approval.id ? null : current); }
  }
  const decline = () => { void decide(false).catch(() => {}); };
  return <Dialog title={t("Confirm MCP request")} helpTopic="mcp" tone="warning" onClose={decline}>
    <div className="dialog-body end-processes">
      <strong>{t(titles[approval.action])}</strong>
      {approval.action === "terminal" ? <div className="mcp-terminal-approval">
        <dl>
          <dt>{t("Terminal session")}</dt>
          <dd>{approval.terminal.kind === "ssh" ? approval.terminal.address : t("Local Terminal")} · #{approval.terminal.sessionId}</dd>
          <dt>{t("Working directory")}</dt>
          <dd dir="auto">{approval.terminal.directory}</dd>
        </dl>
        <pre tabIndex={0} aria-label={t("Terminal command")} dir="ltr">{approval.command}</pre>
      </div> : <ul className="mcp-approval-paths">{approval.targets.map((target, index) => <li key={target}>
        <span>{target}</span>
        {approval.destinations[index] && <span className="mcp-approval-destination">
          <span className="mcp-approval-label">{t("Destination")}</span> <span>{approval.destinations[index]}</span>
        </span>}
      </li>)}</ul>}
      {approval.action === "permanent" && <p>{t("This action cannot be undone.")}</p>}
      {approval.action === "terminate" && <p>{t("Ending processes may cause unsaved work to be lost.")}</p>}
    </div>
    <footer className="dialog-footer">
      <Button className="secondary" type="button" data-initial-focus onClick={decline}>{t("Cancel")}</Button>
      <Button type="button" className="alert-confirm" onClick={() => { void decide(true).catch(() => {}); }}>{t(titles[approval.action])}</Button>
    </footer>
  </Dialog>;
}

export function McpDialog({ onClose }: { onClose: () => void }) {
  const [connection, setConnection] = useState<McpConnection | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(true);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    void api.mcpConnection().then(
      (current) => { if (live) setConnection(current); },
      (failure: unknown) => { if (live) setError(describeError(failure)); },
    ).finally(() => { if (live) setWorking(false); });
    return () => { live = false; };
  }, []);

  async function toggle() {
    setWorking(true);
    setError("");
    setCopied(false);
    try {
      if (connection) {
        await api.stopMcp();
        setConnection(null);
      } else setConnection(await api.startMcp());
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setWorking(false);
    }
  }
  const configuration = connection ? JSON.stringify({
    url: connection.endpoint,
    headers: { Authorization: "Bearer " + connection.token },
  }, null, 2) : "";
  return <Dialog title={t("MCP server")} helpTopic="mcp" onClose={onClose}>
    <div className="dialog-body">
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
        <p>{t("Use this configuration in a trusted MCP client on this computer.")}</p>
      </> : <p>{t("Start the local MCP server to connect an AI client.")}</p>}
      {error && <p role="alert" className="dialog-error">{errorText(error)}</p>}
    </div>
    <footer className="dialog-footer">
      <Button type="button" onClick={onClose}>{t("Close")}</Button>
      <Button type="button" className="primary" onClick={() => { void toggle(); }} disabled={working}>
        {t(connection ? "Stop server" : "Start server")}
      </Button>
    </footer>
  </Dialog>;
}
