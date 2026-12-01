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
