import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, ChevronRight, ClipboardCopy, Copy, Eye, FileDiff, Folder, FolderOpen, FolderOutput, GitBranch, History,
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
import { gitPathRows, gitPathTree, toggleGitFolder } from "./GitPathTree";
import type { GitPaneTarget } from "./GitPaneInspection";
import { canEditImage, imageType } from "./ImageViewport";
import { countText, errorText, t } from "./i18n";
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
const folderId = (group: GitChangeGroup, path: string) => JSON.stringify([group, "folder", path]);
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
  const [focusedFolder, setFocusedFolder] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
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
  const trees = useMemo(() => groups.map((group) => {
    const rows = status?.changes.filter((change) => change.group === group) ?? [];
    return { group, rows, tree: gitPathTree(rows, ({ path }) => path) };
  }), [status]);
  const rows = trees.flatMap(({ rows }) => rows);
  const sections = useMemo(() => trees.map(({ group, tree }) => ({ group, nodes:
    gitPathRows(tree, (path) => !collapsed.has(folderId(group, path))).map((node) => ({
      ...node, group, id: node.kind === "folder" ? folderId(group, node.path) : gitChangeId(node.value),
    })),
  })), [trees, collapsed]);
  const visible = sections.flatMap(({ nodes }) => nodes);
  const current = rows.find((change) => gitChangeId(change) === selected) ?? rows[0];
  const currentId = current ? gitChangeId(current) : "";
  const focusId = visible.find(({ id }) => id === focusedFolder)?.id ??
    visible.find(({ id }) => id === currentId)?.id ?? visible[0]?.id;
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

  function focusRow(id: string, scroll = false) {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-git-node]") ?? [])];
    const target = buttons.find((button) => button.dataset.gitNode === id) ?? buttons.find((button) => button.tabIndex === 0) ?? list.current;
    target?.focus({ preventScroll: true });
    if (scroll) target?.scrollIntoView({ block: "nearest" });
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
    const files = visible.filter((node) => node.kind === "file");
    const end = files.findIndex(({ id }) => id === last);
    if (end < 0) return;
    const anchor = files.findIndex(({ id }) => id === first);
    const start = anchor < 0 ? end : anchor;
    setMarked(files.slice(Math.min(start, end), Math.max(start, end) + 1).map(({ id }) => id));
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
    const nodeId = (event.target as HTMLElement).dataset.gitNode;
    const index = visible.findIndex(({ id }) => id === nodeId);
    if (index < 0) return;
    const node = visible[index];
    if (node.kind === "file" && (event.key === "ContextMenu" || bindingMatches(shortcuts.gitContextMenu, key))) {
      event.preventDefault();
      const bounds = (event.target as HTMLElement).getBoundingClientRect();
      if (!event.repeat) openMenu(node.id, bounds.left + 8, bounds.bottom);
      return;
    }
    if (node.kind === "file" && bindingMatches(shortcuts.gitChangesDiff, key)) {
      event.preventDefault();
      if (!event.repeat && single) inspect("diff", single);
      return;
    }
    const fileCommand = gitChangeFileCommands.find((command) => bindingMatches(shortcuts[command], key));
    if (node.kind === "file" && fileCommand) {
      event.preventDefault();
      const singleOnly = fileCommand === "view" || fileCommand === "edit" || fileCommand === "rename";
      if (!event.repeat && (!singleOnly || single) && (files?.key !== workingKey ||
        availableFileAction(fileCommand, selection.length, workingFiles))) void fileAction(fileCommand);
      return;
    }
    if (node.kind === "file" && bindingMatches(shortcuts.mark, key)) {
      event.preventDefault();
      if (!event.repeat) toggleMark(node.id);
      return;
    }
    const direction = bindingMatches(shortcuts.selectDownRow, key) ? 1 : bindingMatches(shortcuts.selectUpRow, key) ? -1 : 0;
    if (!direction && (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)) return;
    if (event.key === "ArrowRight" && node.kind === "folder") {
      event.preventDefault();
      if (collapsed.has(node.id)) setCollapsed((old) => toggleGitFolder(old, node.id));
      else if (visible[index + 1]) focusRow(visible[index + 1].id, true);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (node.kind === "folder" && !collapsed.has(node.id)) setCollapsed((old) => toggleGitFolder(old, node.id));
      else if (node.parent) focusRow(folderId(node.group, node.parent), true);
      return;
    }
    const next = direction ? index + direction : event.key === "ArrowDown" ? index + 1 :
      event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    let offset = Math.max(0, Math.min(next, visible.length - 1));
    if (direction) {
      while (visible[offset]?.kind === "folder") offset += direction;
      if (!visible[offset]) return;
      if (!rangeAnchor.current) rangeAnchor.current = currentId;
      markRange(rangeAnchor.current, visible[offset].id);
    } else if (visible[offset].kind === "file") rangeAnchor.current = visible[offset].id;
    focusRow(visible[offset].id, true);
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
    <div id={side + "-git-changes"} className="git-scroll" ref={list} role="tree" aria-label={t("Changed paths")}
      aria-multiselectable="true" aria-busy={loading} tabIndex={visible.length ? -1 : 0}>
      {sections.map(({ group, nodes }) => nodes.length > 0 && <div className="git-branch-group" role="group"
        key={group} aria-label={t(gitChangeGroups[group])}>
        <h3>{t(gitChangeGroups[group])}</h3>
        {nodes.map((node) => {
          const { id, depth, name } = node;
          const style = { "--git-tree-depth": depth } as CSSProperties;
          const tabIndex = focusId === id ? 0 : -1;
          if (node.kind === "folder") {
            const expanded = !collapsed.has(id);
            const Chevron = expanded ? ChevronDown : ChevronRight;
            const FolderIcon = expanded ? FolderOpen : Folder;
            return <Button key={id} className="git-change-folder" role="treeitem" aria-level={depth + 1}
              aria-expanded={expanded} data-git-node={id} tabIndex={tabIndex} style={style}
              title={node.path} onFocus={() => setFocusedFolder(id)}
              onClick={(event) => { if (event.detail < 2) setCollapsed((old) => toggleGitFolder(old, id)); }}>
              <Chevron aria-hidden="true" /><FolderIcon aria-hidden="true" />
              <span className="git-tree-name">{name}</span><small>{countText(node.count, "file")}</small>
            </Button>;
          }
          const change = node.value;
          const label = gitChangePath(change);
          const statusLabel = gitChangeStatus(change);
          const isCurrent = currentId === id;
          const isMarked = marked.includes(id);
          return <Button key={id} className="git-change-file" type="button" role="treeitem" aria-level={depth + 1}
            aria-label={label + " · " + statusLabel} tooltip={label} style={style}
            aria-selected={markedRows.length ? isMarked : isCurrent} tabIndex={tabIndex} data-git-node={id}
            data-change-id={id} data-current={isCurrent} data-marked={isMarked || undefined}
            onFocus={() => { setFocusedFolder(""); setSelected(id); }} onClick={(event) => selectRow(event, id)}
            onDoubleClick={(event) => {
              if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) inspect("diff", change);
            }}
            onMouseDown={(event) => { if (event.button === 2 || event.ctrlKey && /Mac/i.test(navigator.userAgent)) event.preventDefault(); }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (event.button >= 0) openMenu(id, event.clientX, event.clientY);
            }}>
            <GitFilename path={change.path} label={name} tooltip={label} status={change.status} fileTypes={fileTypes} colors={statusColors} />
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
