import { useCallback, useEffect, useState } from "react";
import { api, documentPath, remoteFileAddress, smbHost, watchDirectory, windowsClient, type Entry, type GitPaneSource, type GitPaneStatus, type GitWorkingChange, type NamedFile, type Place } from "./api";
import { t } from "./i18n";
import { gitStatusName } from "./gitStatusColors";

function gitSource(place: Place | null): GitPaneSource | null {
  if (place?.kind === "local" && !smbHost(place) && !place.smb) return { kind: "local", directory: place.path };
  if (place?.kind === "ssh") return { kind: "ssh", id: place.id, segments: place.segments };
  return null;
}

function useChildRepositories(place: Place | null, entries: readonly Entry[]) {
  const source = gitSource(place);
  const parent = source?.kind === "local" ? source.directory : null;
  const [result, setResult] = useState<{ parent: string; entries: readonly Entry[]; roots: Map<string, boolean> }>();
  useEffect(() => {
    if (!parent) return;
    const names = entries.filter(e => e.directory && e.name !== "..").map(e => e.name);
    if (!names.length) return;
    let current = true;
    // The parent watcher misses edits deep inside a worktree. Serialize
    // refreshes and stop scheduling batches as soon as the pane navigates.
    const refresh = async () => {
      const roots = new Map<string, boolean>();
      for (let i = 0; i < names.length; i += 12) {
        const batch = await api.gitChildStatus(parent, names.slice(i, i + 12)).catch(() => []);
        if (!current) return;
        for (const [name, changed] of batch ?? []) roots.set(name, changed);
      }
      setResult(previous => previous?.parent === parent && previous.entries === entries &&
        previous.roots.size === roots.size && [...roots].every(([name, changed]) => previous.roots.get(name) === changed)
        ? previous : { parent, entries, roots });
      timer = window.setTimeout(refresh, roots.size ? 4000 : 15000);
    };
    let timer = window.setTimeout(refresh, 150);
    return () => { current = false; window.clearTimeout(timer); };
  }, [parent, entries]);
  return result?.parent === parent && result.entries === entries ? result.roots : undefined;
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
  const roots = useChildRepositories(tree || pending ? null : place, entries);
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
