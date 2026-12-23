import { api, extensionApi, isFileServer, supportsFileTree, placePath, smbHost, smbLocation, uncParts, windowsClient, type ArchivePreparation, type ConnectionSource, type Entry, type ExtensionPlace, type FileLocation, type FilePlace, type Listing, type Place, type SizeResult, type SshPlace } from "./api";
import type { BackgroundListing } from "./diagnostics";
import { locale, t } from "./i18n";
import type { ExtensionNode } from "./api";
import { connectionEntries } from "./savedConnections";

export type Side = "left" | "right";
export type FilePaneView = "list" | "tree";
import { compareFileEntries, defaultFileSort, sortMode, type FileSort, type SortMode, type SortSettings } from "./fileSort";
import type { PanelMetadata } from "./api";
import type { PaneFolder } from "./api";
export type { SortColumn } from "./fileSort";
export type ListingAction = "push" | "refresh" | number;

export interface DeniedSshListing {
  place: SshPlace;
  action: ListingAction;
  reveal?: string;
}

export interface SearchMatch {
  directory: FileLocation;
  entry: Entry;
  relativePath: string;
}

export type SearchQuery = { root: FileLocation; mask: string; showHidden: boolean; text?: string };

interface SearchResults {
  query: SearchQuery;
  matches: ReadonlyMap<string, SearchMatch>;
  incomplete: boolean;
  previous: Pick<PaneState, "selected" | "marked" | "filter">;
}

export type PaneBackgroundSize = SizeResult & { pending?: boolean; unavailable?: boolean };

export interface PaneState {
  place: Place | null;
  entries: Entry[];
  selected: string | null;
  revealedHidden?: string;
  marked: string[];
  sizes: ReadonlyMap<string, SizeResult>;
  backgroundSizes?: ReadonlyMap<string, PaneBackgroundSize>;
  measuring: string[];
  history: Place[];
  position: number;
  filter: string;
  loading: boolean;
  loadingPath?: string;
  archivePreparation?: ArchivePreparation;
  addressRevision?: number;
  addressTrail?: PaneFolder;
  omitted: number;
  error: string;
  kswitcherAvailabilityError?: string;
  elevationPath?: string;
  deniedSshListing?: DeniedSshListing;
  sudoListing?: boolean;
  cachedListing?: boolean;
  search: SearchResults | null;
  sort: FileSort;
}

export const emptyPane: PaneState = {
  place: null, entries: [], selected: null, marked: [], sizes: new Map(), measuring: [], history: [], position: -1,
  filter: "", loading: false, omitted: 0, error: "", search: null, sort: defaultFileSort,
};



export function folderMeasurement(pane: Pick<PaneState, "search" | "backgroundSizes" | "sizes">, entry: Entry) {
  if (!entry.directory || entry.link || pane.search) return undefined;
  const computed = pane.backgroundSizes?.get(entry.name) ?? pane.sizes.get(entry.name);
  return computed?.unavailable ? undefined : computed;
}

export function entryLabel(entry: Entry) {
  return entry.environmentName ?? entry.collection?.name ?? entry.googleDrive?.name ?? entry.extension?.name ??
    (entry.connection?.kind === "googleDrive" ? entry.connection.label : entry.name);
}

export type ListingInputs = Pick<PaneState, "place" | "entries" | "filter" | "sort" | "search" | "marked" |
  "backgroundSizes" | "sizes" | "selected" | "revealedHidden">;

export function visibleEntries(pane: ListingInputs, hidden: boolean, settings: SortSettings,
  canSort: (mode: SortMode) => boolean, metadata: ReadonlyMap<string, PanelMetadata>, descriptions: ReadonlyMap<string, string>, pending: boolean,
  gitValue?: (entry: Entry) => string | undefined) {
  const filter = pane.filter.toLocaleLowerCase();
  const chosen = sortMode(pane.sort.column);
  const available = canSort(chosen) && !pending;
  const sort = available ? pane.sort : { ...pane.sort, asc: true };
  const entries = pane.search
    ? Array.from(pane.search.matches.values(), ({ entry, relativePath }) => ({ ...entry, name: relativePath }))
    : pane.entries;
  const visible = compareFileEntries(
    entries.filter((entry) => (hidden || !entry.hidden || entry.name === pane.revealedHidden && entry.name === pane.selected) &&
      (!filter || entryLabel(entry).toLocaleLowerCase().includes(filter) ||
        entry.connection?.kind === "googleDrive" && entry.connection.email.toLocaleLowerCase().includes(filter))),
    sort, available ? chosen : "name", settings, pane.marked,
    (entry) => pane.search?.matches.get(entry.name)?.entry.name ?? entry.tree?.segments.at(-1) ?? entryLabel(entry),
    (entry, field) => {
      switch (field) {
        case "git": return gitValue?.(entry);
        case "modified": return entry.modified;
        case "size": {
          const computed = pane.backgroundSizes?.get(entry.name);
          return computed?.unavailable ? undefined : computed?.bytes ?? folderMeasurement(pane, entry)?.bytes ?? entry.size;
        }
        case "description": return entry.description ?? descriptions.get(entry.name);
        case "hardLinks": return entry.directory || entry.link ? undefined : entry.hardLinks ?? metadata.get(entry.name)?.hardLinks;
        case "owner":
        case "created":
        case "accessed":
        case "changed":
        case "allocated":
        case "streamCount":
        case "streamSize":
          return entry[field] ?? metadata.get(entry.name)?.[field];
        default: return undefined;
      }
    },
  );
  if (!pane.search && hasParentRow(pane.place)) {
    visible.unshift({ name: "..", directory: true, link: false, hidden: false, size: null, modified: null });
  }
  return visible;
}

export function paneCursorIndex(pane: PaneState, entries: readonly Entry[]) {
  const selected = entries.findIndex((entry) => entry.name === pane.selected);
  if (selected >= 0 || !entries.length) return selected;
  if (!pane.search && pane.selected?.includes("/")) {
    const parents = pane.selected.split("/");
    while (parents.length > 1) {
      parents.pop();
      const key = parents.join("/");
      const ancestor = entries.findIndex((entry) => entry.name === key);
      if (ancestor >= 0) return ancestor;
    }
  }
  return 0;
}

export function selectableRange(entries: readonly Entry[], first: number, last: number) {
  return entries.slice(Math.min(first, last), Math.max(first, last) + 1)
    .map(({ name }) => name).filter((name) => name !== "..");
}

export function toggleMarkAndMoveCursor(pane: PaneState, entries: readonly Entry[], from: number, to: number,
  wholeRange = false): PaneState {
  const selected = entries[to].name;
  const { name } = entries[from];
  const affected = new Set(selectableRange(entries, from, wholeRange ? to : from));
  const marked = pane.marked.includes(name)
    ? pane.marked.filter((item) => !affected.has(item))
    : [...new Set([...pane.marked, ...affected])];
  return { ...pane, selected, marked };
}

export function showSearchResults(pane: PaneState, query: SearchQuery, matches: readonly SearchMatch[], incomplete: boolean, selected: string) {
  const previous = pane.search?.previous ?? { selected: pane.selected, marked: pane.marked, filter: pane.filter };
  return {
    ...pane, selected, marked: [], filter: "", error: "",
    search: { query, matches: searchMatches(matches), incomplete, previous },
  };
}

function searchMatches(matches: readonly SearchMatch[]) {
  return new Map(matches.map((match) => [match.relativePath, match]));
}

export function updateSearchMatches(pane: PaneState, matches: ReadonlyMap<string, SearchMatch>): PaneState {
  if (!pane.search) return pane;
  return { ...pane, selected: pane.selected && matches.has(pane.selected) ? pane.selected : null,
    marked: pane.marked.filter((key) => matches.has(key)), search: { ...pane.search, matches } };
}

export function replaceSearchMatches(pane: PaneState, matches: readonly SearchMatch[], incomplete: boolean): PaneState {
  const updated = updateSearchMatches(pane, searchMatches(matches));
  return updated.search ? { ...updated, loading: false, loadingPath: undefined,
    search: { ...updated.search, incomplete } } : updated;
}

export function closeSearchResults(pane: PaneState): PaneState {
  return pane.search ? { ...pane, ...pane.search.previous, search: null } : pane;
}

export function paneItem(pane: PaneState, entry?: Entry): { place: FilePlace; entry: Entry } | null {
  if (!entry || entry.name === ".." || !pane.place || pane.place.kind === "smbRoot" ||
      pane.place.kind === "connections" || pane.place.kind === "collection" || pane.place.kind === "environment") return null;
  if (pane.search) {
    const match = pane.search.matches.get(entry.name);
    return match && match.directory.kind !== "smbRoot" ? { place: match.directory, entry: match.entry } : null;
  }
  if (entry.tree) return {
    place: entry.tree.parent,
    entry: { ...entry, name: entry.tree.segments.at(-1) ?? entry.name, tree: undefined },
  };
  return { place: pane.place, entry };
}

export const opposite = (side: Side): Side => side === "left" ? "right" : "left";

export function localPath(path: string): Extract<Place, { kind: "local" }> {
  return { kind: "local", path, parent: null };
}

export function filesystemPlace(path: string): FileLocation {
  if (/^smb:\/\//i.test(path) || !windowsClient && path.startsWith("\\\\")) return { kind: "smbRoot", path };
  const [host, share] = uncParts(path);
  return host && !share ? { kind: "smbRoot", path: "\\\\" + host } : localPath(path);
}

export function childPlace(place: FileLocation, name: string): FileLocation {
  if (place.kind === "googleDrive" || place.kind === "extension") return place;
  if (!windowsClient && place.kind === "smbRoot") {
    return { kind: "smbRoot", path: place.path.replace(/\/+$/, "") + "/" + encodeURIComponent(name) };
  }
  if (place.kind === "server" || isFileServer(place) || place.kind === "archive") return { ...place, segments: [...place.segments, name] };
  if (place.kind === "kswitcher") {
    const path = place.path ? place.path + (place.path.endsWith("\\") ? "" : "\\") + name : name + "\\";
    return { ...place, path, parent: null };
  }
  const separator = windowsClient ? "\\" : "/";
  const child = localPath(place.path + (place.path.endsWith(separator) ? "" : separator) + name);
  return place.kind === "local" && place.smb ? { ...child, smb: place.smb } : child;
}

export function parentPlace(place: FileLocation | null): FileLocation | null;
export function parentPlace(place: Place | null): PaneFolder | null;
export function parentPlace(place: Place | null): PaneFolder | null {
  if (!place || place.kind === "connections") return null;
  if (place.kind === "environment") return place.scope ? { kind: "environment", scope: null } : null;
  if (place.kind === "googleDrive" || place.kind === "extension") return place.folders.length ? { ...place, folders: place.folders.slice(0, -1) } : null;
  if (place.kind === "collection") return place.folders.length ? { ...place, folders: place.folders.slice(0, -1) } : null;
  if (place.kind === "archive") return place.segments.length
    ? { ...place, segments: place.segments.slice(0, -1) } : place.remoteArchive?.folder ?? localPath(place.parent);
  if (place.kind === "server" || isFileServer(place)) {
    return place.segments.length ? { ...place, segments: place.segments.slice(0, -1) } : null;
  }
  if (place.kind === "kswitcher") return place.parent === null ? null : { ...place, path: place.parent, parent: null };
  if (place.kind === "smbRoot") return null;
  if (place.smb) {
    if (place.path === place.smb.root) return { kind: "smbRoot", path: place.smb.server };
    return place.parent ? { kind: "local", path: place.parent, parent: null, smb: place.smb } : null;
  }
  const [host, share, folder] = uncParts(place.path);
  if (host && share && !folder) return { kind: "smbRoot", path: "\\\\" + host };
  return place.parent ? filesystemPlace(place.parent) : null;
}

export function hasParentRow(place: Place | null) {
  return place?.kind === "googleDrive" || place?.kind === "environment" || parentPlace(place) !== null;
}

export function parentPath(path: string, windows: boolean) {
  const trimmed = path.replace(windows ? /[\\/]+$/ : /\/+$/, "");
  if (windows && /^(?:[a-z]:|[\\/]{2}[^\\/]+[\\/][^\\/]+)$/i.test(trimmed)) return null;
  const end = Math.max(trimmed.lastIndexOf("/"), windows ? trimmed.lastIndexOf("\\") : -1);
  if (end < 0) return null;
  const root = end === 0 || (windows && end === 2 && /^[a-z]:/i.test(trimmed));
  return trimmed.slice(0, root ? end + 1 : end);
}

export function placeKey(place: PaneFolder) {
  if (place.kind === "environment") return JSON.stringify([place.kind, place.scope]);
  if (place.kind === "collection") return JSON.stringify([place.kind, ...place.folders.map(({ id }) => id)]);
  if (place.kind === "googleDrive") return JSON.stringify([place.kind, place.id, ...place.folders.map(({ id }) => id)]);
  if (place.kind === "extension") return JSON.stringify([place.kind, place.plugin, place.source, place.connection, extensionFolder(place)]);
  const source = place.kind === "local" || place.kind === "smbRoot" ? [] :
    place.kind === "kswitcher" ? [place.directory, place.peer] : [place.id];
  const path = placePath(place);
  const windowsPath = windowsClient && (place.kind === "local" || place.kind === "smbRoot" || place.kind === "kswitcher");
  return JSON.stringify([place.kind, ...source, windowsPath ? path.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase() : path]);
}

export function connectionSource(place: PaneFolder | null): ConnectionSource | undefined {
  switch (place?.kind) {
    case "googleDrive": return "googleDrive";
    case "ftp":
    case "ssh": return "netbox";
    case "server":
    case "kswitcher": return "remote";
    case "local":
    case "smbRoot": return smbHost(place) ? "smb" : undefined;
  }
}

export function breadcrumbPlaces(place: PaneFolder | null) {
  const places: PaneFolder[] = [];
  while (place) {
    places.push(place);
    let parent = parentPlace(place);
    if (parent?.kind === "local") parent = { ...parent, parent: parentPath(parent.path, windowsClient) };
    if (parent?.kind === "kswitcher" && parent.path) parent = { ...parent, parent: parentPath(parent.path, true) ?? "" };
    place = parent;
  }
  return places.reverse();
}

export function previousPath(place: Place | null, leaf?: PaneFolder): PaneFolder[] {
  if (place?.kind === "connections") return breadcrumbPlaces(place.trail ?? null);
  if (!place || !leaf) return [];
  const trail = breadcrumbPlaces(leaf);
  const current = placeKey(place);
  const index = trail.findIndex((folder) => placeKey(folder) === current);
  return index < 0 ? [] : trail.slice(index + 1);
}

export function breadcrumbTrail(from: Place | null, to: Place, leaf?: PaneFolder): PaneFolder | undefined {
  if (to.kind === "connections") return to.trail;
  const current = placeKey(to);
  const trailLeaf = from?.kind === "connections" ? from.trail : leaf;
  if (trailLeaf && breadcrumbPlaces(trailLeaf).some((place) => placeKey(place) === current)) return trailLeaf;
  if (!from || from.kind === "connections" || placeKey(from) === current) return undefined;
  return breadcrumbPlaces(from).slice(0, -1).some((place) => placeKey(place) === current) ? from : undefined;
}

export class SmbCredentialsRequired extends Error {
  constructor() { super(t("Enter your SMB credentials.")); }
}

function folderInAncestor(from: Place | null, to: Place) {
  if (from?.kind === "extension" && to.kind === "extension" &&
    from.plugin === to.plugin && from.source === to.source && from.connection === to.connection) {
    const next = from.folders[to.folders.length];
    return next && to.folders.every(({ id }, index) => id === from.folders[index]?.id) ? extensionRowKey(next.id) : undefined;
  }
  if ((from?.kind === "googleDrive" && to.kind === "googleDrive" && from.id === to.id) ||
      (from?.kind === "collection" && to.kind === "collection")) {
    return to.folders.every((folder, index) => folder.id === from.folders[index]?.id) ? from.folders[to.folders.length]?.id : undefined;
  }
  if (!from || from.kind !== to.kind) return;
  if ((to.kind === "server" || isFileServer(to)) && (!("id" in from) || from.id !== to.id)) return;
  if (to.kind === "kswitcher" && (from.kind !== "kswitcher" || from.peer !== to.peer || from.directory !== to.directory)) return;
  const windowsPath = to.kind === "local" && windowsClient;
  const parts = (place: Place) => placePath(place).split(windowsPath ? /[\\/]/ : "/").filter(Boolean);
  const source = parts(from);
  const ancestor = parts(to);
  if (ancestor.length >= source.length) return;
  if (ancestor.every((part, index) => windowsPath ? part.toLowerCase() === source[index].toLowerCase() : part === source[index])) {
    return source[ancestor.length];
  }
}

type PlaceListing<Location extends Place> = { place: Location; listing: Listing; elevated?: boolean };
export function extensionFolder(place: ExtensionPlace) {
  return place.folders.at(-1)?.id ?? place.root;
}

export function extensionRowKey(reference: string) {
  return "extension:" + reference;
}

export function extensionEntry(node: ExtensionNode): Entry {
  return { name: extensionRowKey(node.reference), directory: node.kind === "folder", size: node.size,
    modified: node.modified, hidden: false, link: false, extension: node };
}

export async function connectExtension(place: Omit<ExtensionPlace, "session" | "root">): Promise<ExtensionPlace> {
  const viewerData = place.viewers === undefined ? extensionApi.catalog().then(({ plugins }) => {
    const plugin = plugins.find(({ id }) => id === place.plugin);
    return plugin?.viewers.filter(({ source }) => source === place.source) ?? [];
  }) : place.viewers;
  const [{ session, root }, viewers] = await Promise.all([
    extensionApi.open(place.plugin, place.source, place.connection === "default" ? null : place.connection), viewerData,
  ]);
  return { ...place, session, root: root.reference, viewers };
}

export function extensionDisconnected(error: unknown) {
  const cause = error instanceof Error ? error.cause : error;
  return typeof cause === "object" && cause !== null && "code" in cause &&
    (cause.code === "workerUnavailable" || cause.code === "sourceClosed");
}

async function readExtension(place: ExtensionPlace, signal?: AbortSignal, background?: BackgroundListing): Promise<Listing> {
  const entries = new Map<string, Entry>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    signal?.throwIfAborted();
    const page = await extensionApi.list(place.session, extensionFolder(place), cursor, background);
    for (const node of page.nodes) {
      const entry = extensionEntry(node);
      entries.set(entry.name, entry);
    }
    cursor = page.cursor;
    if (cursor !== null) {
      if (cursors.has(cursor)) throw new Error(t("The extension repeated a folder page."));
      if (entries.size >= 100_000 || cursors.size >= 1_000) {
        return { entries: [...entries.values()], omitted: 1 };
      }
      cursors.add(cursor);
    }
  } while (cursor !== null);
  return { entries: [...entries.values()], omitted: 0 };
}

export function readPlace(place: FileLocation, sudoPassword?: string, reuseSudo?: boolean, signal?: AbortSignal, background?: BackgroundListing): Promise<PlaceListing<FileLocation>>;
export function readPlace(place: Place, sudoPassword?: string, reuseSudo?: boolean, signal?: AbortSignal, background?: BackgroundListing): Promise<PlaceListing<Place>>;
export async function readPlace(place: Place, sudoPassword?: string, reuseSudo?: boolean, signal?: AbortSignal, background?: BackgroundListing): Promise<PlaceListing<Place>> {
  if (place.kind === "collection") throw new Error("Open this folder through the Collections source.");
  if (place.kind === "environment") throw new Error("Open this folder through Environment variables.");
  if (place.kind === "extension") return { place, listing: await readExtension(place, signal, background) };
  if (place.kind === "googleDrive") {
    const items = await api.listGoogleDrive(place.id, place.folders.at(-1)?.id ?? "root", background);
    return { place, listing: { omitted: 0, entries: items.map((item) => ({
      name: item.id, directory: item.directory, size: item.size, modified: item.modified,
      hidden: false, link: false, googleDrive: item,
    })) } };
  }
  if (place.kind === "connections") return { place, listing: { entries: await connectionEntries(place.source), omitted: 0 } };
  if (place.kind === "archive") return { place, listing: await api.listArchive(place.id, place.segments) };
  if (place.kind === "ftp") return { place, listing: await api.listFtp(place.id, place.segments, signal, background) };
  if (place.kind === "ssh") {
    const { elevated, segments, ...listing } = await api.listSsh(place.id, place.segments, sudoPassword, reuseSudo, signal, background);
    const canonical = segments && JSON.stringify(segments) !== JSON.stringify(place.segments)
      ? { ...place, segments } : place;
    return { place: canonical, listing, elevated };
  }
  if (place.kind === "server") return { place, listing: await api.listServer(place.id, place.segments, background) };
  if (place.kind === "kswitcher") {
    const listing = await api.listKSwitcher(place.directory, place.peer, place.path);
    return { place: { ...place, parent: listing.parent }, listing };
  }
  const unc = uncParts(place.path);
  if (place.kind === "smbRoot" || unc.length === 2) {
    const path = windowsClient && unc.length ? "\\\\" + unc.join("\\") : place.path;
    const result = await api.connectSmb(path, null, false, background);
    if (result.kind === "credentials_required") throw new SmbCredentialsRequired();
    return smbLocation(result);
  }
  const listing = await api.listLocal(place.path, background);
  return { place: { kind: "local", path: listing.path, parent: listing.parent, smb: place.smb }, listing };
}

function pushHistory(pane: PaneState, place: Place) {
  const history = [...pane.history.slice(0, pane.position + 1), place];
  if (place.kind !== "archive") return history;
  // Each distinct open archive retains a native index, file handle and possibly a password.
  const archives = new Set<number>();
  for (let i = history.length - 1; i >= 0 && archives.size < 8; i--) {
    const previous = history[i];
    if (previous.kind === "archive") archives.add(previous.id);
  }
  return history.filter((item) => item.kind !== "archive" || archives.has(item.id));
}

export function applyListing(pane: PaneState, place: Place, listing: Listing, action: "push" | "refresh" | "background" | number,
  addressFrom = pane.place): PaneState {
  if ((action === "refresh" || action === "background") && pane.search) {
    const updated = applyListing(closeSearchResults(pane), place, listing, action);
    return { ...updated, selected: pane.selected, marked: pane.marked, filter: pane.filter,
      search: { ...pane.search, previous: { selected: updated.selected, marked: updated.marked, filter: updated.filter } } };
  }
  pane = closeSearchResults(pane);
  const samePlace = pane.place?.kind === "collection" && place.kind === "collection"
    ? placeKey(pane.place) === placeKey(place) : JSON.stringify(pane.place) === JSON.stringify(place);
  const current = new Map(listing.entries.map((entry) => [entry.name, entry]));
  const retained = (key: string) => {
    if (current.has(key)) return true;
    const slash = key.indexOf("/");
    if (slash < 0 || !supportsFileTree(place)) return false;
    const branch = current.get(key.slice(0, slash));
    return !!branch?.directory && !branch.link;
  };
  const keepMeasurements = samePlace && action === "background";
  const unchangedFolders = new Set(keepMeasurements ? pane.entries.flatMap((entry) => {
    const next = current.get(entry.name);
    return entry.directory && !entry.link && next?.directory && !next.link && next.modified === entry.modified
      ? [entry.name] : [];
  }) : []);
  const departed = action === "refresh" || action === "background" ? undefined : folderInAncestor(pane.place, place);
  const history = action === "push" && !samePlace
    ? pushHistory(pane, place)
    : pane.history;
  return {
    ...pane,
    place,
    addressTrail: action === "refresh" || action === "background" ? pane.addressTrail : breadcrumbTrail(addressFrom, place, pane.addressTrail),
    entries: listing.entries,
    omitted: listing.omitted,
    selected: samePlace && pane.selected &&
      (pane.selected === ".." ? hasParentRow(place) : retained(pane.selected)) ? pane.selected : departed && current.has(departed) ? departed : null,
    revealedHidden: samePlace && pane.revealedHidden && current.has(pane.revealedHidden) ? pane.revealedHidden : undefined,
    marked: samePlace ? pane.marked.filter(retained) : [],
    sizes: new Map([...pane.sizes].filter(([name]) => unchangedFolders.has(name))),
    measuring: pane.measuring.filter((name) => unchangedFolders.has(name)),

    filter: samePlace ? pane.filter : "",
    history,
    position: typeof action === "number" ? action : history === pane.history ? pane.position : history.length - 1,
    loading: false,
    loadingPath: undefined,
    archivePreparation: undefined,
    error: "",
    kswitcherAvailabilityError: undefined,
    elevationPath: undefined,
    deniedSshListing: undefined,
    sudoListing: undefined,
    cachedListing: undefined,
  };
}

type DatePart = "timestamp" | "date" | "time";
const formats = new Map<string, { number: Intl.NumberFormat } & Record<DatePart, Intl.DateTimeFormat>>();

function currentFormats() {
  const language = locale();
  let format = formats.get(language);
  if (!format) {
    format = {
      number: new Intl.NumberFormat(language, { maximumFractionDigits: 1 }),
      timestamp: new Intl.DateTimeFormat(language, { dateStyle: "short", timeStyle: "short" }),
      date: new Intl.DateTimeFormat(language, { dateStyle: "short" }),
      time: new Intl.DateTimeFormat(language, { timeStyle: "short" }),
    };
    formats.set(language, format);
  }
  return format;
}

export function formatSize(size: number | null) {
  if (size === null) return "–";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${currentFormats().number.format(size)} ${units[unit]}`;
}

export function formatDate(time: number | null, part: DatePart = "timestamp") {
  return time === null ? "–" : currentFormats()[part].format(new Date(time * 1000));
}
