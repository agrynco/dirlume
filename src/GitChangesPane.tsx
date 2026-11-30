import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ArrowUpFromLine, ClipboardCopy, Copy, Eye, FileDiff, FolderOutput, GitBranch, History,
  Pencil, RefreshCw, Scissors, Trash2, X } from "lucide-react";
import { api, describeError, watchDirectory, type GitChangeGroup, type GitPaneSource, type GitPaneStatus, type GitWorkingChange,
  type GitWorkingIndex } from "./api";
import type { FileTypeIndex } from "./appearance";
import { Button } from "./Button";
import { ContextMenuAction, FileContextMenu, FileContextSubmenu } from "./FileContextMenu";
import { GitFilename } from "./GitStatusSettings";
import type { GitStatusColors } from "./gitStatusColors";
import { gitChangeFileCommands, readGitChangeFiles, type GitChangeFile, type GitChangeFileCommand } from "./gitChangeFiles";
import { gitPaneWriteError, GitPaneWriteReview, readGitPaneWriteReview, type GitPaneWriteAction } from "./GitPaneWriteReview";
import { gitChangeGroups, gitChangeId, gitChangeMarker, gitChangePath, gitChangeStatus } from "./gitPane";
import type { GitPaneTarget } from "./GitPaneInspection";
import { canEditImage, imageType } from "./ImageViewport";
import { errorText, t } from "./i18n";
import type { Side } from "./panes";
import { bindingMatches, eventShortcut, showShortcut, showShortcuts, type Bindings } from "./preferences";

type Props = {
  side: Side;
  directory: string;
  active: boolean;
  actionbar: HTMLElement | null;
  showActionIcons: boolean;
  fileTypes: FileTypeIndex;
  statusColors: GitStatusColors;
  shortcuts: Bindings;
  fileRevision: number;
  onFocus: () => void;
  onInspect: (target: GitPaneTarget) => void;
  onFileAction: (command: GitChangeFileCommand, root: string, files: GitChangeFile[], row: string) => void | Promise<void>;
  onGitChanged: () => void;
  onClose: () => void;
};

const groups = Object.keys(gitChangeGroups) as GitChangeGroup[];
const commands = {
  view: { label: "View", Icon: Eye },
  edit: { label: "Edit", Icon: Pencil },
  copy: { label: "Copy", Icon: Copy },
  move: { label: "Move", Icon: FolderOutput },
  rename: { label: "Rename", Icon: Pencil },
  copyClipboard: { label: "Copy files to clipboard", Icon: ClipboardCopy },
  recycle: { label: "Move to Trash", Icon: Trash2 },
  delete: { label: "Delete permanently", Icon: Trash2 },
} as const;

function readError(error: unknown) {
  switch (error instanceof Error ? error.message : error) {
    case "missingGit": return "Git is unavailable. Install Git to review changes.";
    case "notRepository": return "This folder is outside a Git working tree.";
    default: return "Could not read the Git repository.";
  }
}

function availableFileAction(command: GitChangeFileCommand, rowCount: number, files: readonly GitChangeFile[]) {
  if (!files.length || files.some(({ entry }) => entry.directory && !entry.link)) return false;
  if (command !== "view" && command !== "edit" && command !== "rename") return true;
  if (rowCount !== 1) return false;
  const { entry, place } = files[0];
  if (command === "rename") return true;
  return !entry.directory && !entry.link && (command === "view" || !imageType(entry.name) || canEditImage({ name: entry.name, place }));
}

type ChangeAction = {
  label: string;
  Icon: typeof FileDiff;
  bindings?: readonly string[];
  run: () => void;
  destructive?: boolean;
};

function MenuAction({ label, Icon, bindings, run, destructive }: ChangeAction) {
  return <ContextMenuAction bindings={bindings} className={destructive ? "negative" : undefined} onClick={run}>
    <Icon aria-hidden="true" /><span>{label}</span>
  </ContextMenuAction>;
}

export function GitChangesPane({ side, directory, active, actionbar, showActionIcons, fileTypes, statusColors, shortcuts, fileRevision,
  onFocus, onInspect, onFileAction, onGitChanged, onClose }: Props) {
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ refresh: number; fileRevision: number; status: GitPaneStatus } |
    { refresh: number; fileRevision: number; error: string }>();
  const [selected, setSelected] = useState("");
  const [marked, setMarked] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; row: string }>();
  const [files, setFiles] = useState<{ key: string; items: GitChangeFile[] }>();
  const [writeIndex, setWriteIndex] = useState<{ status: GitPaneStatus; index: GitWorkingIndex }>();
  const [writeReview, setWriteReview] = useState<Awaited<ReturnType<typeof readGitPaneWriteReview>>>();
  const [feedback, setFeedback] = useState("");
  const [hunkTarget, setHunkTarget] = useState<{ key: string; eligible: boolean }>();
  const [pending, setPending] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const rangeAnchor = useRef("");
  const restoreFocus = useRef(false);
  const writing = useRef(false);

  useEffect(() => {
    let current = true;
    void api.gitPaneStatus({ kind: "local", directory }).then((status) => {
      if (current) setResult({ refresh, fileRevision, status });
    }, (error) => {
      if (current) setResult({ refresh, fileRevision, error: readError(error) });
    });
    return () => { current = false; };
  }, [directory, refresh, fileRevision]);

  const loading = result?.refresh !== refresh || result.fileRevision !== fileRevision;
  const status = result && "status" in result ? result.status : undefined;
  const sections = groups.map((group) => ({ group, rows: status?.changes.filter((change) => change.group === group) ?? [] }));
  const rows = sections.flatMap(({ rows }) => rows);
  const current = rows.find((change) => gitChangeId(change) === selected) ?? rows[0];
  const currentId = current ? gitChangeId(current) : "";
  const markedRows = rows.filter((row) => marked.includes(gitChangeId(row)));
  const selection = markedRows.length ? markedRows : current ? [current] : [];
  const single = selection.length === 1 ? selection[0] : undefined;
  const selectionKey = JSON.stringify(selection);
  const root = status?.root;
  const workingKey = JSON.stringify([root, selectionKey, refresh, fileRevision]);
  const workingFiles = files?.key === workingKey ? files.items : [];
  const busy = loading || pending || !!writeReview;
  const metadata = status?.metadata;
  const index = !loading && writeIndex && writeIndex.status === status ? writeIndex.index : undefined;
  const canWrite = index && !index.writeBlocked && selection.length > 0 && selection.every(({ path }) => !index.submodules.includes(path));

  useEffect(() => {
    if (!metadata) return;
    const watch = watchDirectory(metadata, () => setRefresh((value) => value + 1));
    void watch.ready.catch(() => {});
    return watch.stop;
  }, [metadata]);

  useEffect(() => {
    if (!status || loading) return;
    let live = true;
    void api.gitIndexState(status.root).then((index) => {
      if (live) setWriteIndex({ status, index });
    }, () => {
      if (live) setWriteIndex(undefined);
    });
    return () => { live = false; };
  }, [status, loading]);

  function focusRow(id: string) {
    const options = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-change-id]") ?? [])];
    (options.find((option) => option.dataset.changeId === id) ?? options.find((option) => option.tabIndex === 0) ?? list.current)
      ?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => { list.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (loading) return;
    if (restoreFocus.current || document.activeElement === list.current ||
      active && document.activeElement === document.body) focusRow(currentId);
    restoreFocus.current = false;
    const valid = new Set(status?.changes.map(gitChangeId));
    setMarked((old) => old.every((id) => valid.has(id)) ? old : old.filter((id) => valid.has(id)));
  }, [loading, currentId, status, active]);

  useEffect(() => {
    if (!root || loading || selectionKey === "[]") return;
    let live = true;
    void readGitChangeFiles(root, JSON.parse(selectionKey) as GitWorkingChange[]).then((items) => {
      if (live) setFiles({ key: workingKey, items });
    });
    return () => { live = false; };
  }, [root, workingKey, selectionKey, loading]);

  const hunkKey = canWrite && single?.status === "M" && single.group !== "untracked" ? workingKey : "";
  useEffect(() => {
    if (!root || !index || !hunkKey) return;
    let live = true;
    const change = (JSON.parse(selectionKey) as GitWorkingChange[])[0];
    void api.gitHunkPlan(root, index.snapshot, change).then((plan) => {
      if (live) setHunkTarget({ key: hunkKey, eligible: !!plan });
    }, () => {
      if (live) setHunkTarget({ key: hunkKey, eligible: false });
    });
    return () => { live = false; };
  }, [root, hunkKey, selectionKey, index]);

  function reload(focus = false) {
    setMenu(undefined);
    restoreFocus.current = focus;
    setRefresh((value) => value + 1);
  }

  function inspect(action: GitPaneTarget["action"], change: GitWorkingChange) {
    if (!status || busy) return;
    const source: GitPaneSource = { kind: "local", directory };
    onInspect({ action, source, root: status.root, head: status.head,
      path: change.path, previousPath: change.previousPath ?? undefined, group: change.group });
  }

  function markRange(first: string, last: string) {
    const a = rows.findIndex((row) => gitChangeId(row) === first);
    const b = rows.findIndex((row) => gitChangeId(row) === last);
    if (a >= 0 && b >= 0) setMarked(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(gitChangeId));
  }

  function toggleMark(id: string) {
    setMarked((old) => old.includes(id) ? old.filter((item) => item !== id) : [...old, id]);
  }

  function selectRow(event: MouseEvent<HTMLButtonElement>, id: string) {
    if (event.shiftKey) markRange(rangeAnchor.current || currentId, id);
    else {
      if (event.ctrlKey || event.metaKey) toggleMark(id);
      else setMarked([]);
      rangeAnchor.current = id;
    }
    setSelected(id);
    event.currentTarget.focus();
  }

  function openMenu(row: string, x: number, y: number) {
    if (busy) return;
    if (markedRows.length && !marked.includes(row)) setMarked([]);
    rangeAnchor.current = row;
    setSelected(row);
    setMenu({ row, x, y });
  }

  function closeMenu(restore = false) {
    setMenu(undefined);
    if (restore && menu) focusRow(menu.row);
  }

  async function fileAction(command: GitChangeFileCommand) {
    if (!root || busy || !selection.length || writing.current) return;
    writing.current = true;
    setFeedback("");
    try {
      const items = await readGitChangeFiles(root, selection);
      if (!availableFileAction(command, selection.length, items)) {
        setFeedback(t("The selected working files are unavailable for this action."));
        reload(true);
        return;
      }
      await onFileAction(command, root, items, menu?.row ?? currentId);
    } catch (error) {
      setFeedback(errorText(describeError(error)));
      reload(true);
    } finally {
      writing.current = false;
    }
  }

  async function reviewWrite(action: GitPaneWriteAction) {
    if (!root || busy || !selection.length || writing.current) return;
    writing.current = true;
    setPending(true);
    setFeedback("");
    try { setWriteReview(await readGitPaneWriteReview({ root, action, changes: selection })); }
    catch (error) { setFeedback(gitPaneWriteError(error)); reload(true); }
    finally { writing.current = false; setPending(false); }
  }

  function handleKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.getModifierState("AltGraph")) return;
    const key = eventShortcut(event);
    if (event.key === "Escape" || bindingMatches(shortcuts.refresh, key)) {
      event.preventDefault();
      if (!event.repeat) event.key === "Escape" ? onClose() : reload(true);
      return;
    }
    if (!list.current?.contains(event.target as Node) || !current) return;
    if (event.key === "ContextMenu" || bindingMatches(shortcuts.gitContextMenu, key)) {
      event.preventDefault();
      const bounds = (event.target as HTMLElement).getBoundingClientRect();
      if (!event.repeat) openMenu(currentId, bounds.left + 8, bounds.bottom);
      return;
    }
    if (bindingMatches(shortcuts.gitChangesDiff, key)) {
      event.preventDefault();
      if (!event.repeat && single) inspect("diff", single);
      return;
    }
    const fileCommand = gitChangeFileCommands.find((command) => bindingMatches(shortcuts[command], key));
    if (fileCommand) {
      event.preventDefault();
      const singleOnly = fileCommand === "view" || fileCommand === "edit" || fileCommand === "rename";
      if (!event.repeat && (!singleOnly || single) && (files?.key !== workingKey ||
        availableFileAction(fileCommand, selection.length, workingFiles))) void fileAction(fileCommand);
      return;
    }
    if (bindingMatches(shortcuts.mark, key)) {
      event.preventDefault();
      if (!event.repeat) toggleMark(currentId);
      return;
    }
    const direction = bindingMatches(shortcuts.selectDownRow, key) ? 1 : bindingMatches(shortcuts.selectUpRow, key) ? -1 : 0;
    if (!direction && (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)) return;
    const index = rows.indexOf(current);
    const next = direction ? index + direction : event.key === "ArrowDown" ? index + 1 :
      event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    const offset = Math.max(0, Math.min(next, rows.length - 1));
    const id = gitChangeId(rows[offset]);
    if (direction) {
      if (!rangeAnchor.current) rangeAnchor.current = currentId;
      markRange(rangeAnchor.current, id);
    } else rangeAnchor.current = id;
    const button = list.current?.querySelectorAll<HTMLButtonElement>("[data-change-id]")[offset];
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
  }

  const fileActions = gitChangeFileCommands.filter((command) => availableFileAction(command, selection.length, workingFiles));
  const canStage = selection.every(({ group }) => group !== "staged");
  const canUnstage = selection.every(({ group }) => group === "staged");
  const canDiscard = single?.group === "unstaged" && !["R", "C", "U"].includes(single.status);
  const selectionCount = selection.length > 1 ? t("{0} selected items", selection.length) : "";
  const menuTarget = selectionCount || (single ? gitChangePath(single) : "");
  const actions: ChangeAction[] = [];
  if (single) {
    actions.push({ label: t("Show diff"), Icon: FileDiff, bindings: shortcuts.gitChangesDiff, run: () => inspect("diff", single) });
    if (status?.head && single.group !== "untracked") {
      actions.push({ label: t("Compare with HEAD"), Icon: FileDiff, run: () => inspect("compare", single) },
        { label: t("Show history"), Icon: History, run: () => inspect("history", single) });
    }
  }
  if (canWrite) {
    if (canStage) actions.push({ label: t(single ? "Stage" : "Stage selected files…"), Icon: ArrowDownToLine,
      run: () => void reviewWrite("stage") });
    if (canUnstage) actions.push({ label: t(single ? "Unstage" : "Unstage selected files…"), Icon: ArrowUpFromLine,
      run: () => void reviewWrite("unstage") });
    if (single && hunkTarget?.key === hunkKey && hunkTarget.eligible) {
      actions.push({ label: t(single.group === "staged" ? "Unstage hunk…" : "Stage hunk…"), Icon: Scissors,
        run: () => void reviewWrite("hunks") });
    }
    if (canDiscard) actions.push({ label: t("Discard…"), Icon: Trash2, run: () => void reviewWrite("discard"), destructive: true });
  }
  function useMenu(run: () => void) { closeMenu(true); run(); }

  return <section className={"pane git-pane git-pane-" + side + " git-changes-pane" + (active ? " active" : "")}
    aria-label={t("Git Changes")} data-pane-side={side} data-help-topic="gitView" onFocus={onFocus} onKeyDown={handleKeys}>
    <header className="pane-heading">
      <div className="pane-title"><GitBranch aria-hidden="true" /><h2>{t("Git Changes")}</h2></div>
      <Button className="git-action" shortcut={showShortcut(shortcuts.gitChangesDiff[0])} disabled={!single || busy}
        onClick={() => { if (single) inspect("diff", single); }}><FileDiff aria-hidden="true" />{t("Show diff")}</Button>
      <Button className="icon-button" aria-label={t("Refresh")} shortcut={showShortcut(shortcuts.refresh[0])}
        onClick={() => reload(true)}><RefreshCw aria-hidden="true" /></Button>
      <Button className="icon-button" aria-label={t("Close Git Changes")} onClick={onClose}><X aria-hidden="true" /></Button>
    </header>
    <div className="git-repository">
      {status?.headRef && <strong>{status.headRef.replace(/^refs\/heads\//, "")}</strong>}
      <span title={root ?? directory}>{root ?? directory}</span>
    </div>
    {feedback && <p className="git-write-feedback git-error" role="alert">{feedback}</p>}
    {loading && <p className="pane-empty" role="status">{t("Reading Git repository…")}</p>}
    {!loading && result && "error" in result && <p className="pane-empty git-error" role="alert">{t(result.error)}</p>}
    {!loading && status && !rows.length && <p className="pane-empty" role="status">{t("No changed paths.")}</p>}
    <div id={side + "-git-changes"} className="git-scroll" ref={list} role="listbox" aria-label={t("Changed paths")}
      aria-multiselectable="true" aria-busy={loading} tabIndex={current ? -1 : 0}>
      {sections.map(({ group, rows }) => rows.length > 0 && <div className="git-branch-group" role="group"
        key={group} aria-label={t(gitChangeGroups[group])}>
        <h3>{t(gitChangeGroups[group])}</h3>
        {rows.map((change) => {
          const id = gitChangeId(change);
          const label = gitChangePath(change);
          const statusLabel = gitChangeStatus(change);
          const isCurrent = currentId === id;
          const isMarked = marked.includes(id);
          return <Button key={id} type="button" role="option" aria-label={label + " · " + statusLabel}
            aria-selected={markedRows.length ? isMarked : isCurrent} tabIndex={isCurrent ? 0 : -1}
            data-change-id={id} data-current={isCurrent} data-marked={isMarked || undefined}
            onFocus={() => setSelected(id)} onClick={(event) => selectRow(event, id)}
            onDoubleClick={(event) => {
              if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) inspect("diff", change);
            }}
            onMouseDown={(event) => { if (event.button === 2 || event.ctrlKey && /Mac/i.test(navigator.userAgent)) event.preventDefault(); }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (event.button >= 0) openMenu(id, event.clientX, event.clientY);
            }}>
            <GitFilename path={change.path} label={label} status={change.status} fileTypes={fileTypes} colors={statusColors} />
            <span className="file-git-status"><span data-git-group={group} aria-hidden="true" data-tooltip={statusLabel}>{gitChangeMarker(change)}</span></span>
          </Button>;
        })}
      </div>)}
    </div>
    {active && actionbar && createPortal(actions.map(({ label, Icon, bindings, run, destructive }) =>
      <Button key={label} type="button" className={destructive ? "negative" : undefined}
        disabled={busy} shortcut={bindings && showShortcuts(bindings)} aria-keyshortcuts={bindings?.join(" ") || undefined}
        onClick={() => { focusRow(currentId); run(); }}>
        {bindings?.[0] && <kbd aria-hidden="true">{showShortcut(bindings[0])}</kbd>}
        {showActionIcons && <Icon aria-hidden="true" />}<span>{label}</span>
      </Button>), actionbar)}
    {menu && !busy && <FileContextMenu x={menu.x} y={menu.y}
      label={t("Git actions for {0}", menuTarget)} helpTopic="gitView" className="git-pane-actions-menu"
      onClose={() => closeMenu()} onReturn={() => focusRow(menu.row)}>
      {selectionCount && <div className="process-menu-heading" role="presentation"><strong>{selectionCount}</strong></div>}
      {actions.map((action) => <MenuAction key={action.label} {...action} run={() => useMenu(action.run)} />)}
      {!!fileActions.length && <FileContextSubmenu label={t("File actions")}>
        {fileActions.map((command) => {
          const { Icon, label } = commands[command];
          const displayLabel = t(label) + (!single && command !== "copyClipboard" ? "…" : "");
          return <MenuAction key={command} label={displayLabel} Icon={Icon} bindings={shortcuts[command]}
            destructive={command === "recycle" || command === "delete"} run={() => useMenu(() => { void fileAction(command); })} />;
        })}
      </FileContextSubmenu>}
    </FileContextMenu>}
    {writeReview && root && <GitPaneWriteReview root={root} review={writeReview} onClose={() => setWriteReview(undefined)}
      onFinished={(error) => {
        setWriteReview(undefined);
        if (error) setFeedback(error);
        else onGitChanged();
        reload(true);
      }} />}
  </section>;
}
