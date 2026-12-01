import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { ChevronDown, ChevronRight, Folder, GitBranch as BranchIcon, GitCommitHorizontal } from "lucide-react";
import type { GitBranch, GitRepository } from "./api";
import { Button } from "./Button";
import { useGitMenu, type GitAction } from "./GitActions";
import { gitPathTree, toggleGitFolder, type GitPathFolder } from "./GitPathTree";
import { t } from "./i18n";

type TreeRow = {
  id: string;
  name: string;
  level: number;
  parent?: string;
  position: number;
  siblings: number;
} & ({ branch: GitBranch } | { expanded: boolean; section: boolean });

function branchRows(branches: GitBranch[], filter: string, collapsed: ReadonlySet<string>) {
  const query = filter.trim().toLocaleLowerCase();
  const matches = branches.filter(({ name }) => name.toLocaleLowerCase().includes(query));
  const sections = [
    { id: "local", title: "Local branches", branches: matches.filter(({ remote }) => !remote) },
    { id: "remote", title: "Remote-tracking branches", branches: matches.filter(({ remote }) => remote) },
  ].filter(({ branches }) => branches.length > 0);
  const rows: TreeRow[] = [];
  function addFolder(folder: GitPathFolder<GitBranch>, id: string, name: string, level: number, position: number, siblings: number, parent?: string) {
    const expanded = !collapsed.has(id);
    rows.push({ id, name, level, position, siblings, parent, expanded, section: level === 1 });
    if (!expanded) return;
    const total = folder.folders.size + folder.files.length;
    let index = 0;
    for (const child of folder.folders.values()) {
      addFolder(child, id + "/" + child.name, child.name, level + 1, ++index, total, id);
    }
    for (const { name, value } of folder.files) {
      rows.push({ id: value.reference, name, level: level + 1, position: ++index, siblings: total, parent: id, branch: value });
    }
  }
  sections.forEach(({ id, title, branches }, index) =>
    addFolder(gitPathTree(branches, ({ name }) => name), id, title, 1, index + 1, sections.length));
  return rows;
}

export function GitBranchTree({ repository, filter, onFilter, filterField, selected, onSelect, branchMenu }: {
  repository: GitRepository;
  filter: string;
  onFilter: (filter: string) => void;
  filterField: RefObject<HTMLInputElement | null>;
  selected: string;
  onSelect: (reference: string) => void;
  branchMenu: (branch: GitBranch) => GitAction[];
}) {
  const menu = useGitMenu();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [filteredCollapsed, setFilteredCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [focused, setFocused] = useState<string>();
  const tree = useRef<HTMLDivElement>(null);
  const hidden = filter.trim() ? filteredCollapsed : collapsed;
  const rows = useMemo(() => branchRows(repository.branches, filter, hidden), [repository.branches, filter, hidden]);
  const checkedOut = repository.headRef ?? "HEAD";
  const head = repository.branches.find(({ reference }) => reference === checkedOut) ?? {
    reference: checkedOut, name: repository.headRef?.replace(/^refs\/heads\//, "") ?? t("Detached HEAD"),
    tip: repository.head ?? "", remote: false,
  };
  const tabRow = rows.find(({ id }) => id === focused) ?? rows.find(({ id }) => id === selected) ?? rows[0];

  function focusRow(index: number) {
    tree.current?.querySelectorAll<HTMLElement>("[role=treeitem]")[index]?.focus();
  }

  function toggle(row: TreeRow) {
    const update = filter.trim() ? setFilteredCollapsed : setCollapsed;
    update((current) => toggleGitFolder(current, row.id));
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = rows.findIndex(({ id }) => id === focused);
    const row = rows[index];
    if (!row) return;
    let next = index;
    switch (event.key) {
      case "ArrowDown": next++; break;
      case "ArrowUp": next--; break;
      case "Home": next = 0; break;
      case "End": next = rows.length - 1; break;
      case "ArrowRight":
        if (!("branch" in row)) {
          if (row.expanded) next++;
          else toggle(row);
        }
        break;
      case "ArrowLeft":
        if (!("branch" in row) && row.expanded) toggle(row);
        else if (row.parent) next = rows.findIndex(({ id }) => id === row.parent);
        break;
      default: return;
    }
    event.preventDefault();
    focusRow(Math.max(0, Math.min(next, rows.length - 1)));
  }

  return <>
    <input className="git-filter" ref={filterField} type="search" value={filter} aria-label={t("Filter branches")}
      placeholder={t("Filter branches")} onChange={(event) => {
        setFilteredCollapsed(new Set());
        onFilter(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" || !tabRow) return;
        event.preventDefault();
        focusRow(rows.indexOf(tabRow));
      }} />
    <Button className="git-head-row" title={head.name} onClick={() => onSelect(head.reference)} {...menu(branchMenu(head), head.name)}>
      <GitCommitHorizontal aria-hidden="true" /><strong>HEAD</strong><span>{head.name}</span>
    </Button>
    {rows.length ? <div ref={tree} className="git-scroll git-branch-tree" role="tree" aria-label={t("Git branches")} onKeyDown={navigate}>
      {rows.map((row) => {
        const leaf = "branch" in row;
        const current = leaf && row.id === checkedOut;
        const label = leaf ? row.branch.name : row.section ? t(row.name) : row.name;
        const expanded = leaf ? undefined : row.expanded;
        const Chevron = expanded ? ChevronDown : ChevronRight;
        return <Button key={row.id} className="git-branch-tree-row" role="treeitem" aria-level={row.level}
          aria-posinset={row.position} aria-setsize={row.siblings} aria-expanded={expanded}
          aria-selected={leaf ? row.id === selected : undefined} aria-current={current ? "true" : undefined}
          aria-label={label} title={label} tabIndex={row === tabRow ? 0 : -1}
          style={{ "--git-tree-depth": row.level - 1 } as CSSProperties}
          onFocus={() => { setFocused(row.id); if (leaf) onSelect(row.id); }}
          onClick={() => leaf ? onSelect(row.id) : toggle(row)} {...(leaf ? menu(branchMenu(row.branch), label) : {})}>
          {leaf ? <><span className="git-tree-disclosure" /><BranchIcon aria-hidden="true" /></> :
            <><Chevron className="git-tree-disclosure" aria-hidden="true" /><Folder aria-hidden="true" /></>}
          <span className="git-tree-name" data-section={!leaf && row.section || undefined}>{leaf ? row.name : label}</span>
          {current && <small>{t("Checked out")}</small>}
        </Button>;
      })}
    </div> : <p className="pane-empty">{t("No matching branches.")}</p>}
  </>;
}
