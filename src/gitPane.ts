import { useCallback, useEffect, useMemo, useState } from "react";
import { api, documentPath, remoteFileAddress, smbHost, watchDirectory, windowsClient, type Entry, type GitPaneSource, type GitPaneStatus, type GitWorkingChange, type NamedFile, type Place } from "./api";
import { summaries, worktreeKey } from "./gitStatusCache";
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

export function refreshGitFolder(place: Place, entries: readonly Entry[]) {
  const source = gitSource(place);
  if (source?.kind === "local") summaries.invalidate([...childPaths(source.directory, entries).keys()]);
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

export type GitPaneListing = {
  source: GitPaneSource;
  status: GitPaneStatus;
  files: ReadonlyMap<string, GitWorkingChange[]>;
  folders: ReadonlySet<string>;
};

export function useGitPane(place: Place | null, pending: boolean, entries: readonly Entry[], revision: number, tree: boolean) {
  const key = JSON.stringify(gitSource(place));
  const [result, setResult] = useState<{ key: string; listing?: GitPaneListing; unavailable?: string }>();
  const [metadataRevision, setMetadataRevision] = useState(0);
  const metadata = result?.key === key ? result.listing?.status.metadata : null;
  useEffect(() => {
    if (!metadata) return;
    const watch = watchDirectory(metadata, () => setMetadataRevision((value) => value + 1));
    void watch.ready.catch(() => {});
    return watch.stop;
  }, [metadata]);
  useEffect(() => {
    const source = JSON.parse(key) as GitPaneSource | null;
    if (!source || pending) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void api.gitPaneStatus(source).then((status) => {
        if (!current || !status) return;
        const files = new Map<string, GitWorkingChange[]>();
        const folders = new Set<string>();
        for (const change of status.changes) {
          const atPath = files.get(change.path);
          if (atPath) atPath.push(change);
          else files.set(change.path, [change]);
          for (const path of [change.path, change.previousPath]) {
            if (!path) continue;
            for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", end + 1)) folders.add(path.slice(0, end));
          }
        }
        setResult({ key, listing: { source, status, files, folders } });
      }, (failure: unknown) => {
        if (!current) return;
        const error = String(failure);
        setResult({ key, unavailable: error === "notRepository" ? undefined : error });
      });
    }, 100);
    return () => { current = false; window.clearTimeout(timer); };
  }, [key, pending, entries, revision, metadataRevision]);
  const current = result?.key === key ? result : undefined;
  const listing = current?.listing;
  const roots = useChildRepositories(tree ? null : place, entries, pending);
  const sortValue = useCallback((entry: Entry) => {
    const { changed, gitFolder, gitChanges } = gitRowStatus(entry, listing, roots);
    const marker = gitFolder ? "Δ" : gitChanges?.map(gitChangeMarker).join("");
    if (changed === undefined) return marker;
    return (changed ? "0" : "1") + (marker ?? "");
  }, [listing, roots]);
  return { ...current, roots, sortValue };
}

export function gitRowStatus(entry: Entry, listing?: GitPaneListing, roots?: ReadonlyMap<string, boolean>) {
  const path = listing && entry.name !== ".." ? gitPanePath(listing, entry) : undefined;
  return {
    changed: entry.directory && entry.name !== ".." ? roots?.get(entry.name) : undefined,
    gitChanges: path !== undefined ? listing?.files.get(path) : undefined,
    gitFolder: !!(entry.directory && path !== undefined && listing?.folders.has(path)),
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
