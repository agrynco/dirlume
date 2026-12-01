import { useMemo, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight, File, Folder, FolderOpen } from "lucide-react";
import type { GitDetails } from "./api";
import { Button } from "./Button";
import { useGitMenu, type GitAction } from "./GitActions";
import { gitPathRows, gitPathTree, toggleGitFolder } from "./GitPathTree";
import { countText, t } from "./i18n";

type Change = GitDetails["changes"][number];

const statusLabels: Readonly<Record<string, string>> = {
  A: "Added", M: "Modified", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed",
};

export function GitChangedPaths({ changes, highlight, actions, onOpen }: {
  changes: Change[];
  highlight?: string;
  actions: (change: Change) => GitAction[];
  onOpen: (change: Change) => void;
}) {
  const menu = useGitMenu();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const tree = useMemo(() => gitPathTree(changes, ({ path }) => path), [changes]);

  return <ul className="git-changed-paths">{gitPathRows(tree, (path) => !collapsed.has(path)).map((row) => {
    const { path, name, depth } = row;
    const style = { "--git-tree-depth": depth } as CSSProperties;
    if (row.kind === "folder") {
      const expanded = !collapsed.has(path);
      const Chevron = expanded ? ChevronDown : ChevronRight;
      const FolderIcon = expanded ? FolderOpen : Folder;
      return <li key={path} className="git-changed-folder" style={style}>
        <Button aria-expanded={expanded} title={path} onClick={() => setCollapsed((current) => toggleGitFolder(current, path))}>
          <Chevron aria-hidden="true" /><FolderIcon aria-hidden="true" />
          <span className="git-tree-name">{name}</span><small>{countText(row.count, "file")}</small>
        </Button>
      </li>;
    }
    const change = row.value;
    const { status, previousPath } = change;
    const fullPath = previousPath ? previousPath + " → " + path : path;
    return <li key={path} className="git-changed-file" data-highlight={path === highlight || previousPath === highlight || undefined}
      style={style}>
      <Button title={fullPath} onDoubleClick={() => onOpen(change)}
        onClick={(event) => { if (event.detail === 0) onOpen(change); }} {...menu(actions(change), fullPath)}>
        <span className="git-changed-status">{t(statusLabels[status] ?? status)}</span>
        <span className="git-changed-path"><File aria-hidden="true" /><span className="git-tree-name">{name}</span></span>
      </Button>
    </li>;
  })}</ul>;
}
