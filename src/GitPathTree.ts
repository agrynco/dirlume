type Leaf<T> = { name: string; value: T };

export type GitPathFolder<T> = {
  name: string;
  count: number;
  folders: Map<string, GitPathFolder<T>>;
  files: Leaf<T>[];
};

function folder<T>(name: string): GitPathFolder<T> {
  return { name, count: 0, folders: new Map(), files: [] };
}

export function gitPathTree<T>(values: readonly T[], pathOf: (value: T) => string): GitPathFolder<T> {
  const root = folder<T>("");
  for (const value of values) {
    const path = pathOf(value).split("/");
    const name = path.pop()!;
    let parent = root;
    parent.count++;
    for (const segment of path) {
      let child = parent.folders.get(segment);
      if (!child) {
        child = folder<T>(segment);
        parent.folders.set(segment, child);
      }
      parent = child;
      parent.count++;
    }
    parent.files.push({ name, value });
  }
  return root;
}

export function toggleGitFolder(folders: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(folders);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export type GitPathRow<T> = {
  name: string;
  path: string;
  parent: string;
  depth: number;
} & ({ kind: "folder"; count: number } | { kind: "file"; value: T });

export function gitPathRows<T>(tree: GitPathFolder<T>, expanded: (path: string) => boolean): GitPathRow<T>[] {
  const rows: GitPathRow<T>[] = [];
  function append(folder: GitPathFolder<T>, parent: string, depth: number) {
    const prefix = parent ? parent + "/" : "";
    for (const child of folder.folders.values()) {
      let group = child;
      let name = child.name;
      while (!group.files.length && group.folders.size === 1) {
        group = group.folders.values().next().value!;
        name += "/" + group.name;
      }
      const path = prefix + name;
      rows.push({ kind: "folder", name, path, parent, depth, count: group.count });
      if (expanded(path)) append(group, path, depth + 1);
    }
    for (const { name, value } of folder.files) rows.push({ kind: "file", name, path: prefix + name, parent, depth, value });
  }
  append(tree, "", 0);
  return rows;
}
