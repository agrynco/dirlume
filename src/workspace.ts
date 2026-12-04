import { api, smbHost, type CollectionPlace, type ExtensionPlace, type FtpPlace, type GitFileLaunch, type Listing, type NamedFile, type Place } from "./api";
import { reportFrontendError } from "./diagnostics";
import { readFileSort } from "./fileSort";
import { applyListing, closeSearchResults, emptyPane, type PaneState, type Side } from "./panes";
import type { DocumentLayout } from "./DocumentTabs";
import type { EnvironmentMode } from "./EnvironmentPane";
import type { SpaceAnalyzerView } from "./preferences";

export type DocumentWindow = { id: number; file: NamedFile; editing: boolean; imageOrigin?: Side; diagnosticLog?: true };
type LocalPlace = Extract<Place, { kind: "local" }>;
export type SavedFtpLocation = Pick<FtpPlace, "profileId" | "segments">;
export type SavedExtensionLocation = Omit<ExtensionPlace, "session" | "root" | "viewers">;
export type SavedRemoteLocation = { address: string; segments: string[] } & (
  { kind: "lan"; peer: string } | { kind: "ssh" | "server"; profileId: string }
);
export type SavedAnalysis = { root: string; location: string; reveal?: string; view: SpaceAnalyzerView };
export type WorkspaceViews = {
  terminalVisible: boolean;
  panelsHidden: boolean;
  quickView: { source: Side; text: boolean } | null;
  gitView: { source: Side; side: Side; path: string; file?: GitFileLaunch } | null;
  gitChanges: { source: Side; path: string } | null;
  analysis: Partial<Record<Side, SavedAnalysis>>;
  disks: Partial<Record<Side, string>>;
  recent: Record<Side, boolean>;
  environment: Record<Side, EnvironmentMode | null>;
};
type SavedPane = Pick<PaneState, "selected" | "marked" | "filter" | "sort" | "position"> & {
  place: LocalPlace | null;
  history: LocalPlace[];
  ftp?: SavedFtpLocation;
  extension?: SavedExtensionLocation;
  collection?: CollectionPlace["folders"];
  remote?: SavedRemoteLocation;
};

export interface Workspace {
  panels: Record<Side, SavedPane>;
  active: Side;
  split: number;
  terminalHeightStep?: number;
  terminalHeight?: number;
  documents: DocumentWindow[];
  activeDocument: number | null;
  documentLayout?: DocumentLayout;
  views?: WorkspaceViews;
}

const storageKey = "dirlume.workspace.v1";

function isSide(value: unknown): value is Side { return value === "left" || value === "right"; }

function validSegments(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 1024 && value.every((segment) =>
    typeof segment === "string" && !!segment && segment !== "." && segment !== ".." && !/[\/\0]/.test(segment));
}

function validRemote(value: SavedRemoteLocation | undefined): value is SavedRemoteLocation {
  if (!value || typeof value.address !== "string" || !validSegments(value.segments)) return false;
  return value.kind === "lan" ? typeof value.peer === "string" && !!value.peer :
    (value.kind === "ssh" || value.kind === "server") && typeof value.profileId === "string" && !!value.profileId;
}

function validFolderChain(folders: unknown): folders is CollectionPlace["folders"] {
  return Array.isArray(folders) && folders.length <= 1024 && folders.every((folder) =>
    typeof folder?.id === "string" && !!folder.id && typeof folder.name === "string");
}

function verifyViews(views: WorkspaceViews | undefined): WorkspaceViews | undefined {
  if (!views || typeof views !== "object") return undefined;
  const sides = ["left", "right"] as const;
  const analysis: WorkspaceViews["analysis"] = {};
  const disks: WorkspaceViews["disks"] = {};
  const recent = { left: false, right: false };
  const environment: WorkspaceViews["environment"] = { left: null, right: null };
  for (const side of sides) {
    const saved = views.analysis?.[side];
    if (saved && typeof saved.root === "string" && typeof saved.location === "string" &&
        (saved.view === "tree" || saved.view === "treemap" || saved.view === "sunburst")) {
      analysis[side] = { ...saved, reveal: typeof saved.reveal === "string" ? saved.reveal : undefined };
    }
    if (typeof views.disks?.[side] === "string") disks[side] = views.disks[side];
    recent[side] = views.recent?.[side] === true;
    const mode = views.environment?.[side];
    if (mode === "root" || mode === "user" || mode === "system" || mode === "process") environment[side] = mode;
  }
  const git = views.gitView;
  const changes = views.gitChanges;
  return { terminalVisible: views.terminalVisible === true, panelsHidden: views.panelsHidden === true,
    quickView: isSide(views.quickView?.source) ? { source: views.quickView.source, text: views.quickView.text === true } : null,
    gitView: isSide(git?.source) && isSide(git.side) && typeof git.path === "string" ? git : null,
    gitChanges: isSide(changes?.source) && typeof changes.path === "string" ? changes : null,
    analysis, disks, recent, environment };
}

function isLocal(place: Place | null | undefined): place is LocalPlace {
  return place?.kind === "local" && typeof place.path === "string" && !!place.path;
}

export function validExtensionLocation(value: unknown): value is SavedExtensionLocation {
  if (!value || typeof value !== "object") return false;
  const place = value as Partial<SavedExtensionLocation>;
  return place.kind === "extension" && [place.plugin, place.source, place.connection, place.address].every(
    (field) => typeof field === "string" && !!field && field.length <= 4096) &&
    (place.help == null || typeof place.help === "string") && Array.isArray(place.folders) &&
    place.folders.length <= 1024 && place.folders.every((folder) => folder && typeof folder.id === "string" &&
      !!folder.id && folder.id.length <= 4096 && typeof folder.name === "string" && folder.name.length <= 512);
}

function readWorkspace(): Workspace | null {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? "null") as Workspace | null;
    if (!value || !value.panels?.left || !value.panels.right || !Array.isArray(value.documents)) return null;
    for (const pane of Object.values(value.panels)) {
      if (!isLocal(pane.place)) {
        const history = Array.isArray(pane.history) ? pane.history : [];
        const position = Number.isInteger(pane.position) && pane.position >= 0 ? pane.position : history.length - 1;
        pane.place = history.slice(0, position + 1).reverse().find(isLocal) ?? null;
        pane.history = history.filter(isLocal);
        if (pane.place) {
          pane.position = pane.history.indexOf(pane.place);
          pane.selected = null;
          pane.marked = [];
          pane.filter = "";
        }
      }
      const ftp = pane.ftp;
      if (typeof ftp?.profileId !== "string" || !Array.isArray(ftp.segments) ||
          ftp.segments.some((segment) => typeof segment !== "string")) delete pane.ftp;
      if (!validExtensionLocation(pane.extension)) delete pane.extension;
      if (!validFolderChain(pane.collection)) delete pane.collection;
      if (!validRemote(pane.remote)) delete pane.remote;
    }
    value.documents = value.documents.filter((document) => typeof document?.id === "number" &&
      typeof document.file?.name === "string" && isLocal(document.file.place));
    for (const document of value.documents) {
      if (document.imageOrigin !== "left" && document.imageOrigin !== "right") delete document.imageOrigin;
      if (document.diagnosticLog !== true || document.editing) delete document.diagnosticLog;
    }
    if (!value.documents.some(({ id }) => id === value.activeDocument)) value.activeDocument = null;
    value.views = verifyViews(value.views);
    return value;
  } catch (error) {
    reportFrontendError("load_workspace", error);
    return null;
  }
}

export async function restoreWorkspace(): Promise<Workspace | null> {
  const workspace = readWorkspace();
  if (!workspace?.documents.length) return workspace;
  const missing = new Set<number>();
  const checks = workspace.documents.flatMap(({ id, file }) =>
    isLocal(file.place) && !smbHost(file.place) ? [api.localDocumentPresent(file.place.path, file.name).then((present) => {
      if (present === false) missing.add(id);
    }).catch(() => {})] : []);
  // An unavailable volume should neither hold up startup nor cause a tab to be dropped.
  let deadline: number | undefined;
  await Promise.race([
    Promise.all(checks),
    new Promise<void>((resolve) => { deadline = window.setTimeout(resolve, 1500); }),
  ]);
  window.clearTimeout(deadline);
  if (!missing.size) return workspace;

  const documents = workspace.documents.filter(({ id }) => !missing.has(id));
  const ids = new Set(documents.map(({ id }) => id));
  const saved = workspace.documentLayout;
  const order = saved && Array.isArray(saved.order) ? saved.order.filter((id) => ids.has(id)) : undefined;
  const activeDocument = workspace.activeDocument !== null && missing.has(workspace.activeDocument)
    ? order?.[0] ?? documents[0]?.id ?? null : workspace.activeDocument;
  const documentLayout: DocumentLayout | undefined = saved && {
    ...saved, order,
    locations: Object.fromEntries(documents.map(({ id }) => [id, saved.locations?.[id] === 1 ? 1 : 0] as const)),
    selected: Object.fromEntries(([0, 1] as const).flatMap((group) => {
      const id = saved.selected?.[group];
      return id !== undefined && ids.has(id) ? [[group, id]] : [];
    })),
    maximized: activeDocument !== null && (saved.locations?.[activeDocument] ?? 0) === saved.maximized ? saved.maximized : null,
    detached: Array.isArray(saved.detached) ? saved.detached.filter((id) => ids.has(id)) : [],
  };
  return { ...workspace, documents, activeDocument, documentLayout };
}

export function restorePane(saved?: SavedPane): PaneState {
  if (!saved || !isLocal(saved.place)) return { ...emptyPane, sort: readFileSort(saved?.sort) };
  const history = Array.isArray(saved.history) ? saved.history.filter(isLocal) : [saved.place];
  const position = Number.isInteger(saved.position) && saved.position >= 0 && saved.position < history.length
    ? saved.position : history.findIndex(({ path }) => path === saved.place?.path);
  return {
    ...emptyPane, place: saved.place, history: position < 0 ? [saved.place] : history, position: Math.max(position, 0),
    selected: typeof saved.selected === "string" ? saved.selected : null,
    marked: Array.isArray(saved.marked) ? saved.marked.filter((name) => typeof name === "string") : [],
    filter: typeof saved.filter === "string" ? saved.filter : "",
    sort: readFileSort(saved.sort),
  };
}

export function restoreWorkspaceListing(pane: PaneState, place: Place, listing: Listing, saved: SavedPane) {
  const opened = applyListing(pane, place, listing, "push");
  return applyListing({ ...opened, selected: typeof saved.selected === "string" ? saved.selected : null,
    marked: Array.isArray(saved.marked) ? saved.marked.filter((name) => typeof name === "string") : [],
    filter: typeof saved.filter === "string" ? saved.filter : "" }, place, listing, "refresh");
}

function savePane(pane: PaneState, failedFtp?: SavedFtpLocation, failedRemote?: SavedRemoteLocation): SavedPane {
  const { place: shown, history, position, selected, marked, filter, sort } = closeSearchResults(pane);
  const catalog = shown?.kind === "connections";
  const place = catalog ? shown.from : shown;
  const localHistory = history.filter(isLocal);
  const local = isLocal(place);
  const extension: SavedExtensionLocation | undefined = place?.kind === "extension" ? {
    kind: "extension", plugin: place.plugin, source: place.source, connection: place.connection, address: place.address,
    folders: place.folders, help: place.help,
  } : undefined;
  const remote: SavedRemoteLocation | undefined = place?.kind === "server" && place.groupPeer ? {
    kind: "lan", peer: place.groupPeer, address: place.address, segments: place.segments,
  } : (place?.kind === "ssh" || place?.kind === "server") && place.profileId ? {
    kind: place.kind, profileId: place.profileId, address: place.address, segments: place.segments,
  } : failedRemote;
  const collection = place?.kind === "collection" ? place.folders : undefined;
  const selection = local || collection || place?.kind === "ftp" || place?.kind === "ssh" || place?.kind === "server" || extension;
  const localPosition = local ? history.slice(0, position + 1).filter(isLocal).length - 1 : localHistory.length - 1;
  return {
    place: local ? place : localHistory[localPosition] ?? null,
    history: localHistory, position: localPosition, selected: selection && !catalog ? selected : null,
    marked: selection && !catalog ? marked : [], filter: selection && !catalog ? filter : "", sort,
    ftp: place?.kind === "ftp" ? { profileId: place.profileId, segments: place.segments } : failedFtp,
    extension, collection, remote,
  };
}

export function saveWorkspace({ panes, failedFtp, failedRemote, ...snapshot }: Omit<Workspace, "panels"> & {
  panes: Record<Side, PaneState>;
  failedFtp: Partial<Record<Side, SavedFtpLocation>>;
  failedRemote: Partial<Record<Side, SavedRemoteLocation>>;
}) {
  const workspace: Workspace = {
    ...snapshot,
    panels: { left: savePane(panes.left, failedFtp.left, failedRemote.left), right: savePane(panes.right, failedFtp.right, failedRemote.right) },
    documents: snapshot.documents.filter(({ file }) => isLocal(file.place))
      .map(({ id, file, editing, imageOrigin, diagnosticLog }) => ({ id, file, editing, imageOrigin, diagnosticLog })),
  };
  try { localStorage.setItem(storageKey, JSON.stringify(workspace)); }
  catch (error) { reportFrontendError("save_workspace", error); }
}
