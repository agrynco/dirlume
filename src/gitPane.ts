import { useCallback, useEffect, useMemo, useState } from "react";
import { api, documentPath, remoteFileAddress, smbHost, windowsClient, type Entry, type GitPaneSource, type GitWorkingChange, type NamedFile, type Place } from "./api";
import { indexGitPaths, type GitPaths } from "./gitPathStatus";
import { details, summaries, worktreeKey } from "./gitStatusCache";
import { t } from "./i18n";
import { gitStatusName } from "./gitStatusColors";

function gitSource(place: Place | null): GitPaneSource | null {
  if (place?.kind === "local" && !smbHost(place) && !place.smb) return { kind: "local", directory: place.path };
  if (place?.kind === "ssh") return { kind: "ssh", id: place.id, segments: place.segments };
  return null;
}

function childPaths(parent: string, entries: readonly Entry[]) {
  const prefix = worktreeKey(parent).replace(/\/$/, "") + "/";
  const paths = new Map<string, string>();
  for (const entry of entries) {
    if (entry.directory && entry.name !== "..") paths.set(worktreeKey(prefix + entry.name), entry.name);
  }
  return paths;
}

export function refreshGitFolder(place: Place, entries: readonly Entry[], root?: string) {
  const source = gitSource(place);
  if (source?.kind !== "local") return;
  summaries.invalidate([...childPaths(source.directory, entries).keys()]);
  if (root) details.invalidate(root);
}

function useChildRepositories(place: Place | null, entries: readonly Entry[], pending: boolean) {
  const source = gitSource(place);
  const parent = source?.kind === "local" ? source.directory : null;
  const paths = useMemo(() => parent ? childPaths(parent, entries) : new Map<string, string>(), [parent, entries]);
  const [snapshot, setSnapshot] = useState<{ paths: typeof paths; roots: Map<string, boolean> }>();
  useEffect(() => {
    if (!parent || pending || !paths.size) return;
    const check = () => summaries.check(parent, paths, api.gitChildStatus);
    const update = () => {
      const roots = summaries.read(paths);
      setSnapshot(old => old?.paths === paths && old.roots.size === roots.size &&
        [...roots].every(([name, value]) => old.roots.get(name) === value) ? old : { paths, roots });
    };
    const unsubscribe = summaries.subscribe(paths, () => { check(); update(); });
    update();
    const first = window.setTimeout(check, 150);
    const timer = window.setInterval(check, 1000);
    return () => { unsubscribe(); window.clearTimeout(first); window.clearInterval(timer); };
  }, [parent, paths, pending]);
  return useMemo(() => snapshot?.paths === paths ? snapshot.roots : summaries.read(paths), [paths, snapshot]);
}

export function gitComparisonFile(root: string, path: string): NamedFile {
  const slash = path.lastIndexOf("/");
  const directory = slash < 0 ? root : root.replace(windowsClient ? /[\\/]$/ : /\/$/, "") + "/" + path.slice(0, slash);
  return { name: path.slice(slash + 1), place: { kind: "local", parent: null, path: directory } };
}

export function gitComparisonPath(root: string, path: string, remoteOrigin?: string) {
  if (remoteOrigin) return remoteFileAddress(remoteOrigin, (root + "/" + path).split("/").filter(Boolean));
  const file = gitComparisonFile(root, path);
  if (windowsClient && file.place.kind === "local") file.place.path = file.place.path.replaceAll("/", "\\");
  return documentPath(file);
}

export type GitPaneListing = GitPaths & { source: GitPaneSource };

export function useGitPane(place: Place | null, pending: boolean, entries: readonly Entry[], revision: number, tree: boolean) {
  const key = JSON.stringify(gitSource(place));
  const [result, setResult] = useState<{ key: string; root?: string; listing?: GitPaneListing; unavailable?: string }>();
  useEffect(() => {
    const source = JSON.parse(key) as GitPaneSource | null;
    if (!source || pending) return;
    let current = true;
    let stop: (() => void) | undefined;
    const fail = (error: unknown, root?: string) => {
      if (current) setResult({ key, root, unavailable: error === "notRepository" ? undefined : String(error) });
    };
    const timer = window.setTimeout(async () => {
      try {
        if (source.kind === "ssh") {
          const status = await api.gitPaneStatus(source);
          if (current && status) setResult({ key, listing: { source, ...indexGitPaths(status) } });
          return;
        }
        const location = await api.gitPaneLocation(source.directory);
        if (!current || !location) return;
        const [root, prefix] = location;
        stop = details.watch(root, async () => {
          const status = await api.gitPaneStatus({ kind: "local", directory: root });
          if (worktreeKey(status.root) !== worktreeKey(root)) throw Error("Worktree changed");
          return indexGitPaths(status);
        }, (snapshot, error) => {
          if (!snapshot) return fail(error, root);
          if (current) setResult({ key, root, listing: { ...snapshot, source, status: { ...snapshot.status, prefix } } });
        });
      } catch (error) { fail(error); }
    }, 100);
    return () => { current = false; stop?.(); window.clearTimeout(timer); };
  }, [key, pending, entries, revision]);
  const current = result?.key === key ? result : undefined;
  const listing = current?.listing;
  const roots = useChildRepositories(tree ? null : place, entries, pending);
  const sortValue = useCallback((entry: Entry) => {
    const { changed, gitFolder, gitChanges, state } = gitRowStatus(entry, listing, roots);
    const marker = gitFolder ? "Δ" : gitChanges?.map(gitChangeMarker).join("");
    if (changed === undefined) return state ?? marker;
    return (changed ? "0" : "1") + (marker ?? "");
  }, [listing, roots]);
  return { ...current, roots, sortValue };
}

export function gitRowStatus(entry: Entry, listing?: GitPaneListing, roots?: ReadonlyMap<string, boolean>) {
  const path = listing && entry.name !== ".." ? gitPanePath(listing, entry) : undefined;
  const state = path !== undefined && listing?.source.kind === "local"
    ? (entry.directory ? listing.folders : listing.states).get(path) : undefined;
  return {
    state,
    changed: entry.directory && entry.name !== ".." ? roots?.get(entry.name) : undefined,
    gitChanges: path !== undefined ? listing?.files.get(path) : undefined,
    gitFolder: !!(entry.directory && path !== undefined && listing?.folders.has(path) && state !== "Clean"),
  };
}

export function gitPanePath(listing: GitPaneListing, entry: Entry) {
  return listing.status.prefix + (entry.tree?.segments.join("/") ?? entry.name);
}

export const gitChangeGroups = { staged: "Staged", unstaged: "Unstaged", untracked: "Untracked" } as const;

export const gitChangeId = ({ group, path }: GitWorkingChange) => JSON.stringify([group, path]);
export const gitChangePath = ({ path, previousPath }: GitWorkingChange) => previousPath ? previousPath + " → " + path : path;
export const gitChangeStatus = ({ status }: GitWorkingChange) => t(gitStatusName(status) ?? status);
export const gitChangeMarker = ({ group, status }: GitWorkingChange) => (group === "staged" ? "S" : group === "unstaged" ? "W" : "") + status;

export function gitChangeLabel({ group, status }: GitWorkingChange) {
  const state = status === "?" ? undefined : gitStatusName(status);
  return state ? t("{0}: {1}", t(gitChangeGroups[group]), t(state)) : t(gitChangeGroups[group]);
}

export type GitPaneAction = "diff" | "compare" | "history";
