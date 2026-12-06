import { describeError, isFileServer, windowsClient, type Entry, type FilePlace, type FileServerPlace, type NamedFile, type Place } from "./api";
import { childPlace, placeKey, readPlace, type Side } from "./panes";

export type ComparisonFolder = Extract<Place, { kind: "local" }> | FileServerPlace;
export type FolderComparisonRoots = Record<Side, ComparisonFolder>;
export type FolderComparisonWindow = { key: string; roots: FolderComparisonRoots };
type Metadata = Pick<Entry, "directory" | "link" | "size" | "modified">;
export type FolderFinding = "Left only" | "Right only" | "File and folder differ" | "Left is newer" | "Right is newer" |
  "Modification time unavailable" | "File size unavailable" | "Sizes differ";

interface FolderScan {
  entries: Map<string, Metadata>;
  listed: Set<string>;
}

type ComparisonProblem = { side: Side; path: string; error?: string };
export interface FolderComparisonRow {
  path: string;
  left?: Metadata;
  right?: Metadata;
  findings: FolderFinding[];
  matches: boolean;
}

export function isComparisonFolder(place: Place | null): place is ComparisonFolder {
  return place?.kind === "local" || isFileServer(place);
}

function comparisonPlaceKey(place: FilePlace): string {
  // Use the saved endpoint identity so two sessions to the same location can share a viewer.
  if (isFileServer(place)) return JSON.stringify([place.kind, place.profileId, place.origin, place.segments]);
  if (place.kind === "server") return JSON.stringify([place.kind, place.groupPeer, place.origin, place.share, place.segments]);
  if (place.kind === "archive") {
    const source = place.remoteArchive
      ? [comparisonPlaceKey(place.remoteArchive.folder), place.remoteArchive.name]
      : windowsClient ? place.path.replaceAll("/", "\\").toLowerCase() : place.path;
    return JSON.stringify([place.kind, source, place.segments]);
  }
  return placeKey(place);
}

function comparisonFileKey({ place, name, driveItem, extension }: NamedFile) {
  if (place.kind === "googleDrive") return JSON.stringify([place.kind, place.id, driveItem]);
  if (place.kind === "extension") return JSON.stringify([place.kind, place.plugin, place.source, place.connection, extension?.reference]);
  return JSON.stringify([comparisonPlaceKey(place), windowsClient && place.kind === "local" ? name.toLowerCase() : name]);
}

export function fileComparisonKey(pair: Record<Side, NamedFile>) {
  return JSON.stringify([comparisonFileKey(pair.left), comparisonFileKey(pair.right)].sort());
}

export function folderComparisonKey(roots: FolderComparisonRoots) {
  return JSON.stringify([comparisonPlaceKey(roots.left), comparisonPlaceKey(roots.right)].sort());
}

function missingFrom(scan: FolderScan, path: string) {
  while (path) {
    const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const item = scan.entries.get(parent);
    if (scan.listed.has(parent) || item && !item.directory) return true;
    if (item) return false;
    path = parent;
  }
  return false;
}

export function folderComparisonFiles(roots: FolderComparisonRoots, path: string) {
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  const name = parts.pop()!;
  function file(root: ComparisonFolder): NamedFile | null {
    const place = parts.reduce<Place>((directory, segment) => isComparisonFolder(directory) ? childPlace(directory, segment) : directory, root);
    return isComparisonFolder(place) ? { place, name } : null;
  }
  const left = file(roots.left);
  const right = file(roots.right);
  return left && right ? { left, right } : null;
}

function compareEntries(left: Metadata | undefined, right: Metadata | undefined): FolderFinding[] {
  if (!left) return ["Right only"];
  if (!right) return ["Left only"];
  if (left.directory !== right.directory) return ["File and folder differ"];
  if (left.directory) return [];

  const findings: FolderFinding[] = [];
  if (left.modified === null || right.modified === null) findings.push("Modification time unavailable");
  else if (left.modified !== right.modified) findings.push(left.modified > right.modified ? "Left is newer" : "Right is newer");
  if (left.size === null || right.size === null) findings.push("File size unavailable");
  else if (left.size !== right.size) findings.push("Sizes differ");
  return findings;
}

export async function compareFolders(roots: FolderComparisonRoots, recursive: boolean, signal: AbortSignal,
  progress: (side: Side, count: number) => void) {
  const problems: ComparisonProblem[] = [];
  let count = 0;
  async function scan(side: Side): Promise<FolderScan> {
    const entries = new Map<string, Metadata>();
    const listed = new Set<string>();
    const pending: { place: ComparisonFolder; relative: string }[] = [{ place: roots[side], relative: "" }];

    while (pending.length && !signal.aborted) {
      const { place, relative } = pending.pop()!;
      progress(side, count);
      try {
        const { listing, place: opened } = await readPlace(place, undefined, true, signal);
        if (signal.aborted) break;
        count++;
        if (listing.omitted) problems.push({ side, path: relative });
        else listed.add(relative);
        for (const { name, directory, link, size, modified } of listing.entries) {
          if (name === "." || name === "..") continue;
          const path = relative ? `${relative}/${name}` : name;
          entries.set(path, { directory, link, size: size ?? null, modified: modified ?? null });
          if (recursive && directory && !link) {
            const child = childPlace(opened, name);
            if (isComparisonFolder(child)) pending.push({ place: child, relative: path });
          }
        }
      } catch (error) {
        if (!signal.aborted) problems.push({ side, path: relative, error: describeError(error) });
      }
    }
    return { entries, listed };
  }

  const left = await scan("left");
  const right = await scan("right");
  const rows: FolderComparisonRow[] = [];
  const paths = new Set([...left.entries.keys(), ...right.entries.keys()]);
  for (const path of paths) {
    const l = left.entries.get(path);
    const r = right.entries.get(path);
    if ((!l && !missingFrom(left, path)) || (!r && !missingFrom(right, path))) continue;
    if (l?.directory && r?.directory) continue;
    const findings = compareEntries(l, r);
    rows.push({ path, left: l, right: r, findings, matches: findings.length === 0 });
  }
  rows.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { rows, problems, cancelled: signal.aborted, count };
}
