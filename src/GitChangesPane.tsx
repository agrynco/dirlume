import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { FileDiff, GitBranch, RefreshCw, X } from "lucide-react";
import { api, type GitChangeGroup, type GitPaneSource, type GitPaneStatus, type GitWorkingChange } from "./api";
import { Button } from "./Button";
import type { FileTypeIndex } from "./appearance";
import { GitFilename } from "./GitStatusSettings";
import type { GitStatusColors } from "./gitStatusColors";
import { GitActionMenuProvider, useGitMenu } from "./GitActions";
import { gitChangeGroups, gitChangeId, gitChangePath, gitChangeStatus } from "./gitPane";
import type { GitPaneDiffTarget } from "./GitPaneInspection";
import { t } from "./i18n";
import type { Side } from "./panes";
import { bindingMatches, eventShortcut, showShortcut, type Bindings } from "./preferences";

type Props = {
  side: Side;
  directory: string;
  active: boolean;
  fileTypes: FileTypeIndex;
  statusColors: GitStatusColors;
  shortcuts: Bindings;
  onFocus: () => void;
  onDiff: (target: GitPaneDiffTarget) => void;
  onClose: () => void;
};

const groups = Object.keys(gitChangeGroups) as GitChangeGroup[];

function readError(error: unknown) {
  switch (error instanceof Error ? error.message : error) {
    case "missingGit": return "Git is unavailable. Install Git to review changes.";
    case "notRepository": return "This folder is outside a Git working tree.";
    default: return "Could not read the Git repository.";
  }
}

export function GitChangesPane(props: Props) {
  const [refresh, setRefresh] = useState(0);
  return <GitActionMenuProvider shortcut={props.shortcuts.gitContextMenu} revision={refresh}>
    <ChangesList {...props} refresh={refresh} onRefresh={() => setRefresh((value) => value + 1)} />
  </GitActionMenuProvider>;
}

function ChangesList({ side, directory, active, fileTypes, statusColors, shortcuts, refresh, onFocus, onDiff, onRefresh, onClose }:
  Props & { refresh: number; onRefresh: () => void }) {
  const [result, setResult] = useState<{ refresh: number; status: GitPaneStatus } | { refresh: number; error: string }>();
  const [selected, setSelected] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const menu = useGitMenu();

  useEffect(() => {
    let current = true;
    void api.gitPaneStatus({ kind: "local", directory }).then((status) => {
      if (current) setResult({ refresh, status });
    }, (error) => {
      if (current) setResult({ refresh, error: readError(error) });
    });
    return () => { current = false; };
  }, [directory, refresh]);

  const loading = result?.refresh !== refresh;
  const status = result && "status" in result ? result.status : undefined;
  const sections = groups.map((group) => ({ group, rows: status?.changes.filter((change) => change.group === group) ?? [] }));
  const rows = sections.flatMap(({ rows }) => rows);
  const selection = rows.find((change) => gitChangeId(change) === selected) ?? rows[0];

  useLayoutEffect(() => { list.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (!loading && document.activeElement === list.current) {
      list.current?.querySelector<HTMLElement>("[role=option][aria-selected=true]")?.focus();
    }
  }, [loading]);

  function show(change: GitWorkingChange) {
    if (!status || loading) return;
    const source: GitPaneSource = { kind: "local", directory };
    onDiff({ action: "diff", source, root: status.root, head: status.head,
      path: change.path, previousPath: change.previousPath ?? undefined, group: change.group });
  }

  function handleKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.getModifierState("AltGraph")) return;
    const key = eventShortcut(event);
    if (event.key === "Escape" || bindingMatches(shortcuts.refresh, key)) {
      event.preventDefault();
      if (!event.repeat) (event.key === "Escape" ? onClose : onRefresh)();
      return;
    }
    if (!list.current?.contains(event.target as Node)) return;
    if (bindingMatches(shortcuts.gitChangesDiff, key)) {
      event.preventDefault();
      if (!event.repeat && selection) show(selection);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !rows.length) return;
    const index = selection ? rows.indexOf(selection) : 0;
    const next = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 :
      event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    list.current.querySelectorAll<HTMLElement>("[role=option]")[Math.max(0, Math.min(next, rows.length - 1))]?.focus();
  }

  return <section className={`pane git-pane git-pane-${side} git-changes-pane${active ? " active" : ""}`}
    aria-label={t("Git Changes")} data-pane-side={side} data-help-topic="gitView" onFocus={onFocus} onKeyDown={handleKeys}>
    <header className="pane-heading">
      <div className="pane-title"><GitBranch aria-hidden="true" /><h2>{t("Git Changes")}</h2></div>
      <Button className="git-action" shortcut={showShortcut(shortcuts.gitChangesDiff[0])} disabled={!selection || loading}
        onClick={() => { if (selection) show(selection); }}><FileDiff aria-hidden="true" />{t("Show diff")}</Button>
      <Button className="icon-button" aria-label={t("Refresh")} shortcut={showShortcut(shortcuts.refresh[0])}
        onClick={onRefresh}><RefreshCw aria-hidden="true" /></Button>
      <Button className="icon-button" aria-label={t("Close Git Changes")} onClick={onClose}><X aria-hidden="true" /></Button>
    </header>
    <div className="git-repository">
      {status?.headRef && <strong>{status.headRef.replace(/^refs\/heads\//, "")}</strong>}
      <span title={status?.root ?? directory}>{status?.root ?? directory}</span>
    </div>
    {loading && <p className="pane-empty" role="status">{t("Reading Git repository…")}</p>}
    {!loading && result && "error" in result && <p className="pane-empty git-error" role="alert">{t(result.error)}</p>}
    {!loading && status && !rows.length && <p className="pane-empty" role="status">{t("No changed paths.")}</p>}
    <div id={side + "-git-changes"} className="git-scroll" ref={list} role="listbox" aria-label={t("Changed paths")}
      aria-busy={loading} tabIndex={selection ? -1 : 0}>
      {sections.map(({ group, rows }) => rows.length > 0 && <div className="git-branch-group" role="group"
        key={group} aria-label={t(gitChangeGroups[group])}>
        <h3>{t(gitChangeGroups[group])}</h3>
        {rows.map((change) => {
          const id = gitChangeId(change);
          const label = gitChangePath(change);
          const current = selection === change;
          return <Button key={id} role="option" aria-selected={current} tabIndex={current ? 0 : -1}
            onFocus={() => setSelected(id)} onClick={() => setSelected(id)}
            {...menu([{ label: "Show diff", icon: FileDiff, disabled: loading, run: () => show(change) }],
              t(gitChangeGroups[group]) + " · " + label)}>
            <GitFilename path={change.path} label={label} status={change.status} fileTypes={fileTypes} colors={statusColors} />
            <small>{gitChangeStatus(change)}</small>
          </Button>;
        })}
      </div>)}
    </div>
  </section>;
}
