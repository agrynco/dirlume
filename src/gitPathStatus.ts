import type { GitPaneStatus, GitWorkingChange } from "./api";

export type PathState = "Clean" | "Modified" | "Added" | "Renamed" | "Conflict" | "Untracked" | "Changed";

export function indexGitPaths(status: GitPaneStatus) {
  const files = new Map<string, GitWorkingChange[]>();
  const states = new Map<string, PathState>();
  const folders = new Map<string, PathState>();

  function ancestors(path: string, state: "Clean" | "Changed" | "Conflict") {
    for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
      const folder = path.slice(0, end);
      const previous = folders.get(folder);
      if (previous === state || previous === "Conflict" || (previous && state === "Clean")) break;
      folders.set(folder, state);
    }
  }

  for (const path of status.tracked ?? []) {
    states.set(path, "Clean");
    ancestors(path, "Clean");
  }
  for (const change of status.changes) {
    const { path, previousPath } = change;
    const changes = files.get(path) ?? [];
    changes.push(change);
    files.set(path, changes);
    const state = changes.some(item => item.status === "U") ? "Conflict"
      : changes.some(item => item.status === "R") ? "Renamed"
      : changes.some(item => item.status === "A" || item.status === "C") ? "Added"
      : change.status === "?" ? "Untracked" : "Modified";
    states.set(path, state);
    const parent = state === "Conflict" ? "Conflict" : "Changed";
    ancestors(path, parent);
    if (previousPath) ancestors(previousPath, parent);
  }
  return { status, files, states, folders };
}

export type GitPaths = ReturnType<typeof indexGitPaths>;
