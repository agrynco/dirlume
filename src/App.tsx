import { workspaceResources, type Resource } from "./workspaceResources";
import appIcon from "../src-tauri/icons/128x128.png";
import { Button } from "./Button";
import { placesReorderTarget } from "./DrivesAndPlaces";
import { MenuEntry } from "./Menu";
import { DocumentTabSurface, useDocumentTabs } from "./DocumentTabs";
import { WindowControls } from "./WindowControls";
import { WindowResizeMarker } from "./ResizeGrip";
import { StatusFeedback, type WorkspaceStatus } from "./StatusFeedback";
import { HistoryField } from "./HistoryField";
import { TitlebarScheme } from "./SchemeOptions";
import { clampSplit, SplitDivider } from "./SplitDivider";
import { timestampSeconds, useTimestamps } from "./useTimestamps";
import { commandHistoryGroups, commandHistoryParts, historyLimit, readCommandHistory, appendCommandHistory, historyKey, type CommandEntry } from "./commandHistory";
import { Fragment, lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import type { TerminalMcpHandle } from "./terminalMcp";
import {
  Archive, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, ArrowUpDown, ArrowUpRight, Bookmark, Braces, Calculator,
  CheckSquare, CircleHelp, ClipboardCopy, ClipboardPaste, Coffee, Columns2, Columns3, Copy, Eye, EyeOff, FileClock, FileDiff,
  File as FileGlyph, FilePlus, Folder, FolderPlus, FolderTree, GitBranch, GitCompareArrows, HardDrive, History, Link2, LockKeyhole, Moon, Pencil,
  Plug, Redo2, RefreshCw, Rows3, ScanEye, Search, Settings2, ShieldAlert, Sun, Table, TableProperties, Terminal as TerminalIcon,
  TextCursorInput, Trash2, Undo2, Users, Wrench, type LucideIcon,
} from "lucide-react";
import { Channel, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import { api, connectFtpLocation, describeError, documentPath, folderLabel, isFileServer, isLockError, isPermissionError, kswitcherPath, placePath, smbHost, watchDirectory, writableTextPlace, windowsClient, type ArchivePlace, type ArchivePreparation, type Entry, type FtpPlace, type KSwitcherPlace, type Listing, type NamedFile, type Operation, type Place, type QuickLocation, type RemoteArchiveSource, type RemotePlace, type SizeResult, type SshPlace } from "./api";
import { extensionApi, googleDriveSignInRequired, retiredKSwitcherLan, smbLocation, uncParts, type AdministratorWorkspace, type ConnectionSource, type ExtensionChoice, type ExtensionConnection, type FileLocation, type GoogleDrivePlace, type SavedConnection, type SshHostVerification } from "./api";
import { connectExtension, entryLabel, extensionDisconnected, extensionEntry, extensionRowKey } from "./panes";
import type { ExtensionLinkAction } from "./ExtensionViewerWindow";
import { isFileLocation, isFilePlace, isLanGroupPlace, isWritableServerPlace, supportsFileTree, type TreePlace, type WritableServerPlace } from "./api";
import type { GitFileContext, GitFileLaunch } from "./api";
import { GitCommitDiff, GitPaneInspection, gitDiffTitle, type GitCommitDiffTarget, type GitDiffTarget, type GitPaneTarget } from "./GitPaneInspection";
import { openGitInspection, type GitInspectionTarget } from "./gitInspection";
import { GitChangesPane } from "./GitChangesPane";
import type { GitChangeFile, GitChangeFileCommand } from "./gitChangeFiles";
import { gitPanePath, refreshGitFolder, useGitPane, type GitPaneAction } from "./gitPane";
import { canAnalyze, scanSpace, spaceRelativePath, type SpaceItemCommand, type SpaceLocalItem, type SpacePlace } from "./spaceScan";
import { useSudoFolderScan } from "./useSudoFolderScan";
import type { SpaceAnalyzerHandle, SpaceNavigation } from "./SpaceAnalyzer";
import { useFilePaneTree, usePaneTreeRevision } from "./filePaneTree";
import { usePaneFolderSizes } from "./paneFolderSizes";
import type { EnvironmentMode, EnvironmentPaneBindings, EnvironmentSelection } from "./EnvironmentPane";
import { writableEnvironmentScope, type EnvironmentTransfer, type EnvironmentTransferTarget } from "./environmentTransfer";
import { environmentScopeNames, textEncodingLabels, type AppUpdate, type EnvironmentValue,
  type InstalledRelease, type TerminalCommand, type TerminalSession, type TextEncoding, type UpdateProgress } from "./api";
import { Dialog, readDialogSize } from "./Dialog";
import { ReleaseNotes } from "./ReleaseNotes";
import { KSwitcherUnavailableError, reportFrontendError, SshConnectionLostError } from "./diagnostics";
import { AttributesDialog } from "./AttributesDialog";
import { GoogleDriveConnectionDialog } from "./GoogleDriveConnectionDialog";
import { connectionCommands, RemoveConnectionDialog, SavedConnectionDialog } from "./SavedConnectionDialog";
import { FileHistoryDialog } from "./FileHistoryDialog";
import { UserMenuDialog } from "./UserMenuDialog";
import { interactiveMenuScript, type MenuContext, type MenuRun } from "./userMenu";
import { VerifyHostDialog } from "./SshDialog";
import { RemoteScriptDialog } from "./RemoteScriptDialog";
import { remoteScriptDirectory, remoteScriptSource, type RemoteScriptRoute } from "./remoteScripts";
import type { CollectionPlace, FilePlace, PaneFolder } from "./api";
import { SmbDialog } from "./SmbDialog";
import { SudoDialog } from "./SudoDialog";
import { ContextMenuAction, FileContextMenu, FileContextSubmenu } from "./FileContextMenu";
import { canCreateIn, canRenameItem, fileSourceActions } from "./fileSourceActions";
import { FolderShortcutsDialog, type FolderShortcutScreen } from "./FolderShortcutsDialog";
import { FileBookmarksDialog } from "./FileBookmarksDialog";
import { bookmarkFile, bookmarkKey, bookmarksForFile, fileBookmarkKey, readFileBookmarks, replaceLineBookmarks, saveFileBookmarks,
  type BookmarkJump, type FileBookmark, type LineFileBookmark } from "./fileBookmarks";
import { folderShortcutKey, persistFolderShortcuts, persistPlacesBar, readFolderShortcuts, readPlacesBar, shortcutFromPlace, shortcutFromRecent, type FolderGroup, type FolderShortcut, type PlacesBar } from "./folderShortcuts";
import type { HelpTopic } from "./helpTopics";
import { TerminalShortcutHint } from "./TerminalShortcutHint";
import { FileOpenFeedback, FileOpensTerminal, useFileOpens } from "./FileOpens";
import { topicForControl, useHelpShortcut } from "./contextHelp";
import { AboutDialog, DonationButton, donationUrl, InstalledVersion, MainMenu, type MainMenuHandle, type MenuGroup } from "./MainMenu";
import { McpDialog, McpRequests } from "./McpDialog";
import type { McpCollectionReference, McpFileView } from "./mcp";
import { Pane } from "./Pane";
import { PaneSources, type PaneSource } from "./PaneSources";
import { RecentLocationsPane } from "./RecentLocationsPane";
import {
  addCollectionReferences, collectionContents, collectionEntries, collectionListing, collectionName, collectionPath, collectionReference,
  collectionReferenceFromRecent, collectionReferencePath, collectionTrail, copyCollectionEntries, createCollectionFolder,
  editCollectionEntries, persistCollections, readCollections, resolveCollectionReference,
  type CollectionEntry, type CollectionFolder, type CollectionReference,
} from "./collections";
import { persistRecentLocations, readRecentLocations, recentLocation, recentLocationKey, recentLocationLimit, type RecentLocation } from "./recentLocations";
import { connectionEntries, readRemoteProfiles, retireLegacyDesktopPairings } from "./savedConnections";
import { cacheDirectory, directoryCacheRevision, forgetDirectoryProfile, invalidateDirectories, readCachedDirectory, registerDirectorySession, rememberDirectory,
  rememberedDirectory } from "./netboxDirectories";
import { folderParts } from "./newFolderPath";
import { NewFolderDialog } from "./NewFolderDialog";
import { ArchiveDialog, ArchivePasswordDialog, isArchiveName, passwordError } from "./ArchiveDialog";
import { findFiles, SearchDialog } from "./SearchDialog";
import { ElevationButton, ElevationContext, LockDialog } from "./ProcessTools";
import { DeletionDialog, DeletionMeter } from "./DeletionDialog";
import { DiskInformation, type DiskInformationTarget } from "./DiskInformation";
import type { Deletion } from "./api";
import { Settings } from "./Settings";
import { SortCriteriaDialog, SortMenu } from "./FileSortMenu";
import { defaultSortCriteria, sortMode, sortModes, type SortMode } from "./fileSort";
import { useFileSortMetadata } from "./useFileSortMetadata";
import { panelModeIds, panelModeName, type PanelModeId } from "./panelModes";
import { AppearancePicker } from "./AppearancePicker";
import type { AppearancePick } from "./appearancePick";
import type { FeaturePage } from "./featureOptions";
import { applyAppearance, fileTypeIndex, isLightTheme, resolveAppearance, selectAppearance, useSystemTheme } from "./appearance";
import { TextWindow, CompareDialog } from "./TextTools";
import { FolderComparisonDialog } from "./FolderComparisonDialog";
import { fileComparisonKey, folderComparisonFiles, folderComparisonKey, isComparisonFolder, type FolderComparisonRoots } from "./folderComparison";
import { ImageDocument } from "./ImageDocument";
import { ImageEditor, type ImageEditorHandle } from "./ImageEditor";
import { canEditImage, imageType } from "./ImageViewport";
import { isMarkdownFile, type MarkdownLocation, type MarkdownPosition } from "./markdown";
import { CollectionTransferDialog, TransferDialog, nextTransferId, TransferSudoPrompt, type Transfer } from "./TransferDialog";
import type { TransferEvent, TransferSudoRequest } from "./api";
import { useArchiveChange } from "./useArchiveChange";
import {
  applyListing, breadcrumbTrail, childPlace, closeSearchResults, connectionSource, filesystemPlace, formatSize, hasParentRow, localPath, opposite,
  paneCursorIndex, paneItem, parentPath, parentPlace, placeKey, previousPath,
  readPlace, replaceSearchMatches, selectableRange, showSearchResults, SmbCredentialsRequired, toggleMarkAndMoveCursor,
  updateSearchMatches, visibleEntries, type DeniedSshListing, type FilePaneView, type ListingAction, type PaneState, type SearchMatch,
  type SearchQuery, type Side, type SortColumn,
} from "./panes";
import { acceptWindowsPreferences, commandNames, commands, commandScope, driveSourceCommand, eventShortcut, flushWindowsPreferences, folderGroupCommand, persistPreferences, bindingMatches, commandPanelMode, panelModeCommand, commandSortMode,
  compactShortcut, defaultBindings, preferenceKey, preferenceSnapshot, quickSearchSeed, readPreferences, shortcutBindings, showShortcut, type Command, type Preferences, type SpaceAnalyzerView } from "./preferences";
import { countText, errorText, setLanguage, t } from "./i18n";
import { Message } from "./Message";
import { restorePane, restoreWorkspaceListing, saveWorkspace, type DocumentWindow, type SavedFtpLocation, type SavedRemoteLocation, type Workspace, type WorkspaceViews } from "./workspace";
import type { EditorJump } from "./editorAnalysis";
import type { EditorTarget } from "./editorProject";
import { resizeViewFont } from "./viewFonts";
import { useFontZoom } from "./useFontZoom";
import { remoteShellScriptCommand, shellArgument, shellScriptCommand } from "./shell";

const panelModeIcons: Record<PanelModeId, LucideIcon> = {
  brief: Columns3, medium: Columns2, full: TableProperties, wide: Rows3,
  owners: Users, links: Link2, alternativeFull: Table,
};

const paneNavigationIcons = { back: ArrowLeft, forward: ArrowRight, parent: ArrowUp, refresh: RefreshCw } as const;

const TerminalPanel = lazy(() => import("./TerminalPanel"));
const HelpDialog = lazy(() => import("./HelpDialog"));
const ExtensionConnections = lazy(() => import("./ExtensionConnections"));
const QuickView = lazy(() => import("./QuickView"));
const SpaceAnalyzer = lazy(() => import("./SpaceAnalyzer"));
const GitView = lazy(() => import("./GitView"));
const EnvironmentPane = lazy(() => import("./EnvironmentPane"));
const EnvironmentTransferDialog = lazy(() => import("./EnvironmentPane").then((module) => ({ default: module.EnvironmentTransferDialog })));
const ignoreVirtualPane = () => {};
const previousTerminalHeights = [28, 28, 38, 48, 58];
const noCommands: TerminalCommand[] = [];

function waitForListing<T>(listing: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return Promise.race([listing, new Promise<undefined>((resolve) => {
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener("abort", () => resolve(undefined), { once: true });
  })]);
}

type NetworkPlace = Extract<RemotePlace, { kind: "server" | "ftp" | "ssh" }>;
type SshPaneTarget = { side: Side; place: SshPlace; revision: number };
type SavedConnectionTarget = SavedConnection |
  { kind: "ftp" | "ssh"; id: string; label: string };
type ConnectionOpenOptions = {
  approvals?: readonly SshHostVerification[];
  segments?: string[];
  fromRecent?: boolean;
};
type RenameLocation = Extract<Place, { kind: "local" | "ftp" }>;
type RowRename = { side: Side; place: RenameLocation; name: string; treeKey?: string };
type AnalysisPane = {
  id: number; root: SpacePlace; location: { place: SpacePlace; reveal?: string };
  navigation: SpaceNavigation; initialView: SpaceAnalyzerView;
};
type PaneDocumentOrigin = { kind: "pane"; side: Side; file: NamedFile };
type GitChangeDocumentOrigin = { kind: "gitChange"; side: Side; row: string };
type DocumentOrigin = PaneDocumentOrigin | GitChangeDocumentOrigin | { kind: "document"; id: number };
type DocumentTab = DocumentWindow & {
  viewingDraft?: boolean;
  returnTo?: DocumentOrigin;
  position?: MarkdownPosition;
  bookmarkJump?: BookmarkJump;
  codeJump?: EditorJump;
  back?: MarkdownLocation[];
  forward?: MarkdownLocation[];
  imageIndex?: number;
  imageEditorOpened?: boolean;
  imageRevision?: number;
  missingFromDisk?: boolean;
};

function sameRenameLocation(current: Place | null, place: RenameLocation) {
  return current !== null && current.kind === place.kind && placePath(current) === placePath(place) &&
    (place.kind === "local" || sameConnection(current, place));
}

function localSearchRoot(pane: PaneState) {
  const root = pane.search?.query.root;
  return root?.kind === "local" && !smbHost(root) ? root : null;
}

type OperationMarks = {
  location: string;
  search: SearchQuery | undefined;
  tree: boolean;
  original: readonly string[];
  removed: Set<string>;
  deletion?: { order: string[]; removed: Set<string> };
};

type DeletionSource = { side: Side; started?: true };

type ActionModal = (
  | { kind: "rename" | "newFile"; path: string; name: string; side?: Side }
  | { kind: "recycle" | "delete"; path: string; names: string[]; directories?: string[]; relativePaths?: string[][]; searchSide?: Side; source?: DeletionSource; showPaths?: boolean }
) & { remote?: FtpPlace | SshPlace; archive?: ArchivePlace; kswitcher?: KSwitcherPlace; shared?: WritableServerPlace;
  drive?: { place: GoogleDrivePlace; itemIds: string[]; side: Side };
  collection?: { place: CollectionPlace; itemIds: string[]; side: Side };
  environment?: { scope: "user" | "system"; expected: EnvironmentValue } };
type DeleteAction = Extract<ActionModal, { names: string[] }>;

function localRemovalContains(directory: string, segments: string[], file: NamedFile) {
  if (file.place.kind !== "local") return false;
  const separator = windowsClient ? "\\" : "/";
  const normalize = (path: string) => windowsClient ? path.replaceAll("/", "\\") : path;
  const join = (parent: string, child: string) => parent.endsWith(separator) ? parent + child : parent + separator + child;
  const removed = normalize(join(directory, segments.join(separator)));
  const path = normalize(join(file.place.path, file.name));
  return path === removed || path.startsWith(removed + separator);
}

function removalContains(action: DeleteAction, index: number, file: NamedFile) {
  const { place } = file;
  if (action.collection || action.environment) return false;
  if (action.drive) {
    const item = action.drive.itemIds[index];
    return place.kind === "googleDrive" && place.id === action.drive.place.id &&
      (file.driveItem === item || place.folders.some(({ id }) => id === item));
  }
  const segments = action.relativePaths?.[index] ?? [action.names[index]];
  const source = action.remote ?? action.shared ?? action.archive;
  if (source) {
    if (!(isFileServer(place) || place.kind === "server" || place.kind === "archive") ||
        place.kind !== source.kind || place.id !== source.id) return false;
    const location = [...place.segments, file.name];
    return [...source.segments, ...segments].every((segment, offset) => location[offset] === segment);
  }
  if (action.kswitcher) {
    if (place.kind !== "kswitcher" || place.peer !== action.kswitcher.peer) return false;
    const removed = kswitcherPath(action.path, segments.join("\\")).toLowerCase();
    const location = kswitcherPath(place.path, file.name).toLowerCase();
    return location === removed || location.startsWith(removed + "\\");
  }
  return localRemovalContains(action.path, segments, file);
}

type RemoteDeletionProgress = {
  signal: AbortSignal;
  completed: (count: number) => void;
  ssh?: { id: number; output: Channel<TransferEvent> };
};

type Modal =
  | { kind: "settings"; page?: FeaturePage }
  | { kind: "collect"; side: Side; path: string[]; references: CollectionReference[] }
  | { kind: "collectionTransfer"; side: Side; path: string[]; from: string[]; entries: CollectionEntry[]; moving: boolean }
  | { kind: "collectionExport"; side: Side; stop: AbortController }
  | { kind: "collectionArchivePassword"; submit: (password: string) => Promise<void>; cancel: () => void }
  | { kind: "smb"; side: Side; navigation: { path: string; complete: (place: Place, listing: Listing) => boolean } }
  | { kind: "connectionEditor"; side: Side; source: ConnectionSource; profile?: SavedConnection }
  | { kind: "removeConnection"; side: Side; profile: SavedConnection }
  | { kind: "verifyConnection"; side: Side; profile: SavedConnectionTarget; verification: SshHostVerification; options: ConnectionOpenOptions }
  | { kind: "remoteScript"; side: Side; place: FilePlace; name: string }
  | { kind: "verifyRemoteScript"; side: Side; place: FilePlace; name: string; route: RemoteScriptRoute;
      approvals: readonly SshHostVerification[]; verification: SshHostVerification }
  | { kind: "compare"; left: NamedFile; right: NamedFile }
  | { kind: "gitPane"; side: Side; target: GitPaneTarget | GitCommitDiffTarget }
  | { kind: "transfer"; side: Side; transfer: Transfer; temporary?: Resource[] }
  | { kind: "environmentTransfer"; transfer: EnvironmentTransfer }
  | { kind: "fileHistory"; direction?: "undo" | "redo" }
  | { kind: "userMenu"; side: Side; context: MenuContext; target: Extract<Place, { kind: "local" | "ssh" }> | null }
  | { kind: "deletion"; deletion: Deletion; searchSide?: Side; sourceSide?: Side }
  | { kind: "search"; side: Side; place: FileLocation }
  | { kind: "mkdir"; side: Side; place: Extract<Place, { kind: "local" | "archive" | "kswitcher" | "ftp" | "ssh" }> |
      WritableServerPlace | GoogleDrivePlace | CollectionPlace }
  | { kind: "createArchive"; side: Side; directory: string; names: string[] }
  | { kind: "archivePassword"; side: Side; path: string; segments?: string[]; prepared?: { id: number; source: RemoteArchiveSource } }
  | { kind: "sudoBrowse"; side: Side; target: DeniedSshListing }
  | { kind: "attributes"; item: NonNullable<ReturnType<typeof paneItem>> }
  | { kind: "folderShortcuts"; side: Side; screen: FolderShortcutScreen }
  | { kind: "sortMenu"; side: Side }
  | { kind: "sortCriteria"; side: Side; mode: SortMode }
  | { kind: "about" | "commandHistory" | "mcp" }
  | { kind: "exit"; update?: AppUpdate }
  | { kind: "update"; update: AppUpdate }
  | { kind: "whatsNew" }
  | { kind: "upToDate" }
  | { kind: "installUpdate"; version: string }
  | ActionModal;

const rowCommands = {
  firstRow: 0, lastRow: Number.POSITIVE_INFINITY, leftRow: 0, rightRow: Number.POSITIVE_INFINITY,
  upRow: -1, downRow: 1, pageUp: -12, pageDown: 12,
  selectUpRow: -1, selectDownRow: 1,
};

function isRangeCommand(command: Command) {
  return command === "selectUpRow" || command === "selectDownRow" || command === "selectLeftRow" || command === "selectRightRow";
}

function isTerminalInput(target: EventTarget | null) {
  return target instanceof Element && target.closest(".terminal-surface") !== null;
}

function hasTerminalShortcutFocus(target: EventTarget | null) {
  return isTerminalInput(target) || (target instanceof Element && !!target.closest("[data-terminal-shortcut-help]"));
}

function contextHelpTopic(modal: Modal["kind"] | undefined, editing: boolean | undefined): HelpTopic {
  if (modal === "settings") return "general";
  if (modal === "search" || modal === "compare") return modal;
  if (modal === "smb" || modal === "connectionEditor") return "remote";
  if (modal === "createArchive" || modal === "archivePassword") return "archives";
  if (modal === "transfer" || modal === "mkdir" || modal === "delete" || modal === "recycle" || modal === "rename" || modal === "deletion") return "actionDialogs";
  return editing === undefined ? "files" : editing ? "editor" : "viewer";
}

function sameConnection(left: Place | null, right: Place) {
  return (left?.kind === "server" || isFileServer(left) || left?.kind === "archive") && left.kind === right.kind && left.id === right.id;
}

function treeRelativePath(root: Place | null, destination: FileLocation) {
  if (root?.kind === "googleDrive" && destination.kind === "googleDrive" && root.id === destination.id &&
    root.folders.every((folder, index) => folder.id === destination.folders[index]?.id)) {
    return destination.folders.slice(root.folders.length).map(({ id }) => id);
  }
  if (root?.kind === "archive" && destination.kind === "archive") {
    return root.id === destination.id && root.segments.every((part, index) => part === destination.segments[index])
      ? destination.segments.slice(root.segments.length) : null;
  }
  return canAnalyze(root) && canAnalyze(destination) ? spaceRelativePath(root, destination) : null;
}

function sameDocumentFile(left: NamedFile, right: NamedFile) {
  if (left.place.kind === "extension" || right.place.kind === "extension") {
    return left.place.kind === "extension" && right.place.kind === "extension" &&
      left.place.plugin === right.place.plugin && left.place.source === right.place.source &&
      left.place.connection === right.place.connection && left.extension?.reference === right.extension?.reference;
  }
  if (left.place.kind === "googleDrive" || right.place.kind === "googleDrive") {
    return left.place.kind === "googleDrive" && right.place.kind === "googleDrive" &&
      left.place.id === right.place.id && left.driveItem === right.driveItem;
  }
  return left.name === right.name && left.place.kind === right.place.kind &&
    placePath(left.place) === placePath(right.place) &&
    (right.place.kind === "local" || right.place.kind === "kswitcher" &&
      left.place.kind === "kswitcher" && left.place.peer === right.place.peer || sameConnection(left.place, right.place));
}

function driveEditorLink(entry: Entry | undefined) {
  const item = entry?.googleDrive;
  if (!item || item.directory) return null;
  if (item.webViewLink && /^https:\/\/docs\.google\.com\/(?:document|spreadsheets|presentation)\//i.test(item.webViewLink)) {
    return item.webViewLink;
  }
  if (/\.(?:docx?|xlsx?|pptx?)$/i.test(item.name)) {
    return item.webViewLink ?? `https://drive.google.com/file/d/${encodeURIComponent(item.id)}/view`;
  }
  return null;
}

function canRenameTransferItem({ place, entry }: Transfer["items"][number]) {
  return place.kind === "local" || isFileServer(place) ||
    place.kind === "googleDrive" && !!entry.googleDrive ||
    !entry.link && (isWritableServerPlace(place) || place.kind === "archive" && place.canAdd ||
      place.kind === "kswitcher" && !!place.capabilities?.write);
}

function disconnect(place: Resource) {
  const close = place.kind === "archive" ? api.closeArchive : place.kind === "ssh" ? api.disconnectSsh : place.kind === "ftp" ? api.disconnectFtp : api.disconnect;
  void close(place.id).catch(() => {});
}

function swapSides<T>(panes: Record<Side, T>): Record<Side, T> {
  return { left: panes.right, right: panes.left };
}

async function connectWorkspaceRemote(location: SavedRemoteLocation, signal: AbortSignal):
  Promise<{ place: Extract<RemotePlace, { kind: "ssh" | "server" }>; listing: Listing }> {
  const { segments, address } = location;
  if (location.kind === "lan") {
    const { peer } = location;
    const { listing, ...connection } = await api.connectLanGroupPeer(peer, segments).catch(async () => {
      if (signal.aborted) throw signal.reason;
      await api.listLanGroupDrives(peer, true);
      if (signal.aborted) throw signal.reason;
      return api.connectLanGroupPeer(peer, segments);
    });
    return { place: { ...connection, kind: "server", address, segments, pairedComputer: true, groupPeer: peer }, listing };
  }
  if (location.kind === "ssh") {
    const result = await api.connectSsh(location.profileId, undefined, segments, undefined, signal);
    if (result.kind === "verifyHost") throw new Error(t("Open this connection again to verify its host key."));
    const { id, address, origin, segments: path, listing, directories, environment } = result;
    return { place: { kind: "ssh", id, address, origin, segments: path, directories, environment, profileId: location.profileId }, listing };
  }
  const profile = readRemoteProfiles().find((entry) => entry.kind === "server" && entry.id === location.profileId);
  if (profile?.kind !== "server") throw new Error(t("The saved connection is unavailable."));
  const { listing, ...connection } = await api.connectSavedServer(profile.credential, segments);
  return { place: { ...connection, kind: "server", segments, profileId: profile.id }, listing };
}

const noSortMarks: string[] = [];

function useListingInputs(pane: PaneState, backgroundSizes: PaneState["backgroundSizes"]) {
  const { place, entries, filter, sort, search, sizes } = pane;
  const marked = sort.markedFirst ? pane.marked : noSortMarks;
  // A temporarily revealed hidden row disappears when the cursor leaves it.
  const revealedHidden = pane.selected === pane.revealedHidden ? pane.revealedHidden : undefined;
  return useMemo(() => ({ place, entries, filter, sort, search, marked, sizes, backgroundSizes,
    revealedHidden, selected: revealedHidden ?? null }),
  [place, entries, filter, sort, search, marked, sizes, backgroundSizes, revealedHidden]);
}

export default function App({ initialPreferences, initialWorkspace: startup, portableUpdateError, windowsSettingsError, administrator,
  administratorWorkspace, administratorWorkspaceUnavailable }: {
  initialPreferences: Preferences;
  initialWorkspace: Workspace | null;
  portableUpdateError?: string | null;
  windowsSettingsError?: string | null;
  administrator?: boolean;
  administratorWorkspace?: AdministratorWorkspace | null;
  administratorWorkspaceUnavailable?: boolean;
}) {
  const [ready, setReady] = useState(false);
  const [panes, setPanes] = useState(() => ({
    left: { ...restorePane(startup?.panels.left), loading: true },
    right: { ...restorePane(startup?.panels.right), loading: true },
  }));
  const visiblePanes = useRef(panes);
  visiblePanes.current = panes;
  const operationMarks = useRef<Record<Side, OperationMarks | undefined>>({ left: undefined, right: undefined });
  const [rowRename, setRowRename] = useState<RowRename | null>(null);
  const transferArchiveRename = useArchiveChange();
  const [locations, setLocations] = useState<QuickLocation[]>([]);
  const [userFolders, setUserFolders] = useState<QuickLocation[]>([]);
  const [sourceMenu, setSourceMenu] = useState<{ side: Side; returnFocus: HTMLElement | null; remote?: boolean } | null>(null);
  const [focusedSide, setActive] = useState<Side>(administratorWorkspace?.side ?? (startup?.active === "right" ? "right" : "left"));
  const [quickViewSource, setQuickViewSource] = useState<Side | null>(startup?.views?.quickView?.source ?? null);
  const [quickViewSourceText, setQuickViewSourceText] = useState(startup?.views?.quickView?.text ?? false);
  const [analysisPanes, setAnalysisPanes] = useState<Record<Side, AnalysisPane | null>>(() => {
    const panes: Record<Side, AnalysisPane | null> = { left: null, right: null };
    if (administratorWorkspace?.otherAnalyzer) {
      const place = localPath(administratorWorkspace.otherAnalyzer);
      panes[opposite(administratorWorkspace.side)] = { id: 1, root: place, location: { place },
        navigation: { segments: [], focus: false }, initialView: initialPreferences.spaceAnalyzerView ?? "tree" };
    }
    for (const [index, side] of (["left", "right"] as const).entries()) {
      const saved = startup?.views?.analysis[side];
      if (!saved) continue;
      const root = localPath(saved.root);
      const place = localPath(saved.location);
      const segments = spaceRelativePath(root, place);
      if (segments) panes[side] = { id: index + 1, root, location: { place, reveal: saved.reveal },
        navigation: { segments, focus: false }, initialView: saved.view };
    }
    return panes;
  });
  const [diskPanes, setDiskPanes] = useState<Record<Side, DiskInformationTarget | null>>(() => {
    const disks = startup?.views?.disks;
    return { left: disks?.left ? localPath(disks.left) : null, right: disks?.right ? localPath(disks.right) : null };
  });
  const analysisHandles = useRef<Record<Side, SpaceAnalyzerHandle | null>>({ left: null, right: null });
  const nextAnalysis = useRef(Math.max(analysisPanes.left?.id ?? 0, analysisPanes.right?.id ?? 0));
  const treeNavigation = useRef<Record<Side, number>>({ left: 0, right: 0 });
  const [fileRevision, setFileRevision] = useState(0);
  const [sshUploadRefresh, setSshUploadRefresh] = useState<number | null>(null);
  const [folderSizesEnabled, setFolderSizesEnabled] = useState({ left: false, right: false });
  const folderScanSudo = useSudoFolderScan();
  const treeBrowseSudo = useSudoFolderScan("browse");
  const [gitView, setGitView] = useState<{ side: Side; source: Side; path: string; file?: GitFileLaunch; terminal?: { path: string; request: number } } | null>(startup?.views?.gitView ?? null);
  const [gitChanges, setGitChanges] = useState<{ source: Side; path: string } | null>(startup?.views?.gitChanges ?? null);
  const gitChangesSide = gitChanges ? opposite(gitChanges.source) : null;
  const [gitRefresh, setGitRefresh] = useState(0);
  const [swappedPanes, setSwappedPanes] = useState(false);
  const [environmentPanels, setEnvironmentPanels] = useState<Record<Side, EnvironmentMode | null>>(startup?.views?.environment ?? { left: null, right: null });
  const [environmentSelections, setEnvironmentSelections] = useState<Record<Side, EnvironmentSelection | null>>({ left: null, right: null });
  const [environmentRevision, setEnvironmentRevision] = useState(0);
  const [recentPanes, setRecentPanes] = useState(startup?.views?.recent ?? { left: false, right: false });
  const [recentLocations, setRecentLocations] = useState(readRecentLocations);
  const recentSelection = useRef<Partial<Record<Side, RecentLocation>>>({});
  const [collectionState, setCollectionState] = useState(() => {
    try { return { items: readCollections(), error: "" }; }
    catch (failure) { return { items: [] as CollectionFolder[], error: describeError(failure) }; }
  });
  const collectionsRef = useRef(collectionState);
  collectionsRef.current = collectionState;
  const collectionPanes = {
    left: panes.left.place?.kind === "collection" ? collectionPath(panes.left.place) : null,
    right: panes.right.place?.kind === "collection" ? collectionPath(panes.right.place) : null,
  };
  const active = gitChanges ? focusedSide : quickViewSource ?? focusedSide;
  const gitChangesActive = active === gitChangesSide;
  const recentActive = !gitChangesActive && recentPanes[active];
  const collectionActive = collectionPanes[active] !== null;
  const diskActive = !gitChangesActive && diskPanes[active] !== null;
  const diskSide = diskPanes.left ? "left" : diskPanes.right ? "right" : null;
  const analysis = diskActive || gitChangesActive ? null : analysisPanes[active];
  const showingAnalysis = Boolean(analysisPanes.left || analysisPanes.right);
  const environmentActive = !diskActive && !gitChangesActive && environmentPanels[active] !== null;
  const showingEnvironment = environmentPanels.left !== null || environmentPanels.right !== null;
  const previewSide = quickViewSource === null ? null : opposite(quickViewSource);
  const [processPanels, setProcessPanels] = useState<Record<Side, { path?: string } | null>>({ left: null, right: null });
  const [preferences, setPreferences] = useState(initialPreferences);
  const savedPreferences = useRef(new WeakSet<Preferences>());
  const rowsPerGroup = useRef<Record<Side, number>>({ left: 0, right: 0 });
  const groupPageSize = useRef<Record<Side, number>>({ left: 0, right: 0 });
  const { theme, scheme } = resolveAppearance(preferences, useSystemTheme());
  const fileTypes = useMemo(() => fileTypeIndex(scheme?.fileTypes), [scheme?.fileTypes]);
  const followSystem = preferences.theme === "system" && preferences.activeScheme === null;
  const [modal, setModal] = useState<Modal | null>(null);
  const [folderComparison, setFolderComparison] = useState<FolderComparisonRoots | null>(null);
  const [folderWindows, setFolderWindows] = useState<FolderComparisonRoots[]>([]);
  const desktopFolderComparisons = useRef(new Map<string, { roots: FolderComparisonRoots; requests: number }>());
  const desktopFileComparisons = useRef(new Map<string, { requests: number; returnTo?: string }>());
  const [reopenedLocks, setReopenedLocks] = useState(() => administrator ? administratorWorkspace?.lockingPaths : undefined);
  const [localAppearancePick, setLocalAppearancePick] = useState<((pick: AppearancePick | null) => void) | null>(null);
  const [fileMenu, setFileMenu] = useState<{ side: Side; x: number; y: number; entry?: Entry; git?: GitFileContext;
    paneGit?: Omit<GitPaneTarget, "action"> } | null>(null);
  const fileMenuRequest = useRef(0);
  const workspaceState = useRef({ active, panes, modal, gitView });
  workspaceState.current = { active, panes, modal, gitView };
  useEffect(() => {
    const invalidate = () => { fileMenuRequest.current++; };
    window.addEventListener("pointerdown", invalidate, true);
    window.addEventListener("blur", invalidate);
    return () => {
      window.removeEventListener("pointerdown", invalidate, true);
      window.removeEventListener("blur", invalidate);
    };
  }, []);
  const [updateNotice, setUpdateNotice] = useState<Extract<Modal, { kind: "update" | "upToDate" }> | null>(null);
  const [installedRelease, setInstalledRelease] = useState<InstalledRelease | null | undefined>(undefined);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const checkingUpdates = useRef(false);
  const manualUpdateCheck = useRef(false);
  const installingUpdate = useRef(false);
  const [documents, setDocuments] = useState<DocumentTab[]>(startup?.documents ?? []);
  const latestDocuments = useRef(documents);
  latestDocuments.current = documents;
  const closedDocuments = useRef<Pick<DocumentTab, "file" | "editing" | "diagnosticLog">[]>([]);
  const [codeHistory, setCodeHistory] = useState<{ file: NamedFile; offset: number }[]>([]);
  const [editorSymbolsOpen, setEditorSymbolsOpen] = useState(false);
  const [editorProblemsOpen, setEditorProblemsOpen] = useState(false);
  const codeJumpRequest = useRef(0);
  const [extensionConnections, setExtensionConnections] = useState<{ side: Side; choice: ExtensionChoice } | null>(null);
  const [fileBookmarks, setFileBookmarks] = useState(readFileBookmarks);
  const [bookmarkDrafts, setBookmarkDrafts] = useState<Partial<Record<number, { path: string; lines: LineFileBookmark[] }>>>({});
  const [fileBookmarksOpen, setFileBookmarksOpen] = useState(false);
  const bookmarkRequest = useRef(0);
  const [activeDocument, updateActiveDocument] = useState<number | null>(startup?.activeDocument ?? null);
  const currentDocumentId = useRef(activeDocument);
  const setActiveDocument = useCallback((id: number | null) => {
    currentDocumentId.current = id;
    updateActiveDocument(id);
  }, []);
  const activeBookmarkDraft = activeDocument === null || documents.some((tab) => tab.id === activeDocument && tab.viewingDraft)
    ? undefined : bookmarkDrafts[activeDocument];
  const nextDocument = useRef(Math.max(0, ...(startup?.documents ?? []).map(({ id }) => id)));
  const [dirtyDocumentIds, setDirtyDocumentIds] = useState<ReadonlySet<number>>(() => new Set());
  const dirtyDocuments = useRef(dirtyDocumentIds);
  function setDocumentDirty(id: number, dirty: boolean) {
    if (dirty === dirtyDocuments.current.has(id)) return;
    const next = new Set(dirtyDocuments.current);
    if (dirty) next.add(id);
    else next.delete(id);
    dirtyDocuments.current = next;
    setDirtyDocumentIds(next);
  }
  const imageEditors = useRef(new Map<number, ImageEditorHandle>());
  const exitPending = useRef(false);
  const exitConfirmed = useRef(false);
  const busy = modal?.kind === "transfer";
  const [terminals, setTerminals] = useState<Record<string, TerminalSession>>({});
  const mcpTerminals = useRef(new Map<number, TerminalMcpHandle>());
  const [attachedTerminals, setAttachedTerminals] = useState<Partial<Record<Side, { sourceKey: string; place: SshPlace }>>>({});
  const [fileOpensVisible, setFileOpensVisible] = useState(false);
  const fileOpens = useFileOpens();
  const [terminalInputFocused, setTerminalInputFocused] = useState(false);
  const [terminalHeight, setTerminalHeight] = useState(() => {
    const height = startup?.terminalHeight;
    if (typeof height === "number" && Number.isFinite(height) && height > 0 && height < 100) return height;
    return previousTerminalHeights[startup?.terminalHeightStep ?? 1] ?? 28;
  });
  const [terminalShare, setTerminalShare] = useState(startup?.views?.terminalVisible ? terminalHeight : 0);
  const terminalRowHeight = useRef(0);
  const terminalFocus = useRef<number | null>(null);
  const scriptOpenRequest = useRef(0);
  const terminalDrag = useRef<{ y: number; height: number; available: number; minimum: number; maximum: number } | null>(null);
  const [panelsHidden, setPanelsHidden] = useState(startup?.views?.panelsHidden ?? false);
  const terminalVisible = panelsHidden || terminalShare > 0;
  const initialSplit = administratorWorkspace?.split ?? startup?.split;
  const [split, setSplit] = useState(initialSplit !== undefined && Number.isFinite(initialSplit) ? clampSplit(initialSplit) : 50);
  const [pendingCommands, setPendingCommands] = useState<Record<number, TerminalCommand[]>>({});
  const terminalReturnSide = useRef<Side>(active);
  const [historyItems, setHistoryItems] = useState(readCommandHistory);
  const commandTexts = useMemo(() => commandHistoryGroups(historyItems, "",
    (seconds) => seconds === null ? null : new Date(seconds * 1000).toDateString(), "")
    .flatMap(({ commands }) => commands.map(({ text }) => text)), [historyItems]);
  const localTerminalHistory = useMemo(() => historyItems.filter(({ source }) => source === "local").map(({ text }) => text), [historyItems]);
  const historyIndex = useRef(-1);
  const selectionAnchor = useRef<{ left: string | null; right: string | null }>({ left: null, right: null });
  const startupError = (administratorWorkspaceUnavailable ? t("Could not restore the administrator workspace.") : undefined) ?? portableUpdateError ??
    (windowsSettingsError ? errorText(windowsSettingsError) : undefined);
  const [status, setStatus] = useState<WorkspaceStatus>({ text: startupError ?? "Ready", error: !!startupError });
  const [folderShortcuts, setFolderShortcuts] = useState(readFolderShortcuts);
  const [placesBar, setPlacesBar] = useState(readPlacesBar);
  const request = useRef({ left: 0, right: 0 });
  const foregroundRevision = useRef({ left: 0, right: 0 });
  const pendingListings = useRef<Partial<Record<Side, { controller: AbortController; background: boolean }>>>({});
  const remoteRetries = useRef<Partial<Record<Side, {
    location: string; scope: number; failures: number; retryAt: number; error?: string;
  }>>>({});
  const nextRetryScope = useRef(0);
  const terminalListings = useRef<Partial<Record<Side, number>>>({});
  const nextSession = useRef(0);
  const measureId = useRef(0);
  const scans = useRef<Record<Side, { id: number; controller?: AbortController } | null>>({ left: null, right: null });
  const drag = useRef<({
    kind: "files"; source: Transfer["source"]; items: Transfer["items"]; shortcuts: FolderShortcut[];
  } | { kind: "place"; key: string }) & {
    side: Side; label: string; icon: string; pointer: number; x: number; y: number; moving: boolean;
  } | null>(null);
  const dragPreview = useRef<HTMLDivElement>(null);
  const outboundDrag = useRef<Side | null>(null);
  const placeMarker = useRef<HTMLButtonElement | null>(null);
  const [dropTarget, setDropTarget] = useState<Side | null>(null);
  const [placesDropTarget, setPlacesDropTarget] = useState<Side | null>(null);
  const latest = useRef(panes);
  const terminalSessions = useRef(terminals);
  terminalSessions.current = terminals;
  const mainMenu = useRef<MainMenuHandle>(null);
  latest.current = panes;
  const connected = useRef<Record<Side, NetworkPlace | null>>({ left: null, right: null });
  const failedFtp = useRef<Partial<Record<Side, SavedFtpLocation>>>({});
  const failedRemote = useRef<Partial<Record<Side, SavedRemoteLocation>>>({});
  const activeModal = useRef(modal);
  activeModal.current = modal;
  const [comparisons, setComparisons] = useState<{ left: NamedFile; right: NamedFile }[]>([]);
  const retained = useRef(new Map<string, Resource>());
  useEffect(() => {
    const next = workspaceResources({
      panes, connections: connected.current, documents, analyzers: [analysisPanes.left?.root, analysisPanes.right?.root],
      attachedTerminals: Object.values(attachedTerminals).map((terminal) => terminal?.place),
      comparisons: modal?.kind === "compare" ? [...comparisons, modal] : comparisons,
      folderComparisons: folderComparison ? [...folderWindows, folderComparison] : folderWindows,
      transfer: modal?.kind === "transfer" ? modal.transfer : undefined,
    });
    for (const [key, place] of retained.current) if (!next.has(key)) disconnect(place);
    retained.current = next;
  }, [panes, documents, comparisons, folderComparison, folderWindows, modal, analysisPanes, attachedTerminals]);
  const pane = panes[active];
  const markedNames = {
    left: useMemo(() => new Set(panes.left.marked), [panes.left.marked]),
    right: useMemo(() => new Set(panes.right.marked), [panes.right.marked]),
  };
  const catalog = pane.place?.kind === "connections" ? pane.place : null;
  const panesAvailable = !panelsHidden && activeDocument === null;
  const environmentCommandAvailable = panesAvailable && !gitView && (gitChangesActive || (!gitChanges && !showingAnalysis));
  const canSwapPanes = panesAvailable && !gitChanges && (gitView !== null || !panes.left.loading && !panes.right.loading && !busy);
  const showingSortMenu = modal?.kind === "sortMenu" ? modal.side : undefined;
  const leftSort = useFileSortMetadata(panes.left, preferences.sortSettings, showingSortMenu === "left");
  const rightSort = useFileSortMetadata(panes.right, preferences.sortSettings, showingSortMenu === "right");
  const leftCanSort = leftSort.canSort;
  const rightCanSort = rightSort.canSort;
  const leftRoot = !panes.left.search && supportsFileTree(panes.left.place) ? panes.left.place : null;
  const rightRoot = !panes.right.search && supportsFileTree(panes.right.place) ? panes.right.place : null;
  const leftTreeOn = preferences.paneViews.left === "tree";
  const rightTreeOn = preferences.paneViews.right === "tree";
  const leftRevision = usePaneTreeRevision(leftRoot?.kind === "local" ? leftRoot.path : undefined, leftTreeOn, fileRevision);
  const rightRevision = usePaneTreeRevision(rightRoot?.kind === "local" ? rightRoot.path : undefined, rightTreeOn, fileRevision);
  const leftTree = useFilePaneTree(leftRoot, leftTreeOn, leftRevision, treeBrowseSudo.authorize);
  const rightTree = useFilePaneTree(rightRoot, rightTreeOn, rightRevision, treeBrowseSudo.authorize);
  const trees = { left: leftTree, right: rightTree };
  const gitPanes = {
    left: useGitPane(panes.left.search || processPanels.left ? null : panes.left.place, panes.left.loading, panes.left.entries, fileRevision, leftTree.enabled),
    right: useGitPane(panes.right.search || processPanels.right ? null : panes.right.place, panes.right.loading, panes.right.entries, fileRevision, rightTree.enabled),
  };
  const folderSizes = {
    left: usePaneFolderSizes(panes.left, folderSizesEnabled.left, leftTreeOn, disconnect),
    right: usePaneFolderSizes(panes.right, folderSizesEnabled.right, rightTreeOn, disconnect),
  };
  const leftRootSizes = useMemo(() => folderSizes.left.measures(panes.left.entries), [folderSizes.left.measures, panes.left.entries]);
  const rightRootSizes = useMemo(() => folderSizes.right.measures(panes.right.entries), [folderSizes.right.measures, panes.right.entries]);
  const leftInputs = useListingInputs(panes.left, leftRootSizes);
  const rightInputs = useListingInputs(panes.right, rightRootSizes);
  const lists = {
    left: useMemo(() => visibleEntries(leftInputs,
      preferences.hidden, preferences.sortSettings, leftCanSort,
      leftSort.metadata, leftSort.descriptions, leftSort.pending, gitPanes.left.sortValue),
    [leftInputs, preferences.hidden, preferences.sortSettings, leftCanSort, leftSort.metadata, leftSort.descriptions, leftSort.pending, gitPanes.left.sortValue]),
    right: useMemo(() => visibleEntries(rightInputs,
      preferences.hidden, preferences.sortSettings, rightCanSort,
      rightSort.metadata, rightSort.descriptions, rightSort.pending, gitPanes.right.sortValue),
    [rightInputs, preferences.hidden, preferences.sortSettings, rightCanSort, rightSort.metadata, rightSort.descriptions, rightSort.pending, gitPanes.right.sortValue]),
  };
  const entries = {
    left: useMemo(() => leftTree.visible(leftInputs, lists.left, preferences.hidden, preferences.sortSettings, leftCanSort, folderSizes.left.measures, gitPanes.left.sortValue),
      [leftTree.visible, leftInputs, lists.left, preferences.hidden, preferences.sortSettings, leftCanSort, folderSizes.left.measures, gitPanes.left.sortValue]),
    right: useMemo(() => rightTree.visible(rightInputs, lists.right, preferences.hidden, preferences.sortSettings, rightCanSort, folderSizes.right.measures, gitPanes.right.sortValue),
      [rightTree.visible, rightInputs, lists.right, preferences.hidden, preferences.sortSettings, rightCanSort, folderSizes.right.measures, gitPanes.right.sortValue]),
  };
  const paneSizes = {
    left: useMemo(() => leftTree.enabled ? folderSizes.left.measures(entries.left) : leftRootSizes,
      [leftTree.enabled, folderSizes.left.measures, entries.left, leftRootSizes]),
    right: useMemo(() => rightTree.enabled ? folderSizes.right.measures(entries.right) : rightRootSizes,
      [rightTree.enabled, folderSizes.right.measures, entries.right, rightRootSizes]),
  };
  const reconcileTreeMarks = useEffectEvent((side: Side) => {
    if (!trees[side].enabled) return;
    updatePane(side, (pane) => {
      const marked = pane.marked.filter((key) => trees[side].lookup(pane, key) !== null);
      return marked.length === pane.marked.length ? pane : { ...pane, marked };
    });
  });
  useEffect(() => { reconcileTreeMarks("left"); }, [leftTree.branches]);
  useEffect(() => { reconcileTreeMarks("right"); }, [rightTree.branches]);
  const sorts = { left: leftSort, right: rightSort };
  const currentRow = entries[active][paneCursorIndex(pane, entries[active])];
  const current = currentRow?.name === ".." ? undefined : currentRow;
  const currentItem = paneItem(pane, current);
  const local = pane.place?.kind === "local" ? pane.place : null;
  const gitViewSource = gitPanes[active]?.listing?.source;
  function treeFolder(side: Side) {
    const state = panes[side];
    if (!trees[side].enabled || !state.selected) return null;
    const item = paneItem(state, trees[side].lookup(state, state.selected) ?? undefined);
    if (!item || !supportsFileTree(item.place)) return null;
    const folder = item.entry.directory && item.place.kind === "googleDrive" && item.entry.googleDrive
      ? { ...item.place, folders: [...item.place.folders, { id: item.entry.googleDrive.id, name: item.entry.googleDrive.name }] }
      : item.entry.directory ? childPlace(item.place, item.entry.name) : item.place;
    return folder.kind === "local" ? { ...folder, parent: parentPath(folder.path, windowsClient) } :
      supportsFileTree(folder) ? folder : null;
  }
  async function selectChangedItem(side: Side, directory: TreePlace, name: string) {
    const pane = latest.current[side];
    const root = pane.place;
    const segments = trees[side].enabled && root ? treeRelativePath(root, directory) : null;
    if (root && segments) {
      const branch = segments.length ? trees[side].lookup(pane, segments.join("/")) : null;
      if (branch?.tree && !branch.tree.expanded) trees[side].toggle(branch);
      setFileRevision((revision) => revision + 1);
      if (await load(side, root, "refresh")) updatePane(side, (current) => ({
        ...current, selected: [...segments, name].join("/"),
      }));
    } else {
      await load(side, directory, "refresh", name);
    }
  }
  const terminalLocation = gitView?.terminal ? localPath(gitView.terminal.path) :
    analysis?.location.place ?? treeFolder(active) ?? pane.place;
  const attachedTerminal = attachedTerminals[active];
  const terminalSource = terminalLocation?.kind === "collection" ? placeKey(terminalLocation) : remoteScriptSource(terminalLocation)?.key;
  const attachedPlace = attachedTerminal?.sourceKey === terminalSource ? attachedTerminal?.place : undefined;
  const terminalPlace = attachedPlace ?? (terminalLocation?.kind === "local" || terminalLocation?.kind === "ssh" ? terminalLocation : null);
  const terminalKey = terminalPlace ? terminalPlace.kind === "ssh" ? "ssh:" + terminalPlace.id : "local" : null;
  const terminal = terminalKey ? terminals[terminalKey] : undefined;
  const compactTerminal = !!terminalKey && !terminalVisible && panesAvailable && !processPanels[active];
  const terminalShown = terminalVisible || compactTerminal;
  const visibleTerminalKey = useRef<string | null>(null);
  visibleTerminalKey.current = terminalShown && !fileOpensVisible && activeDocument === null ? terminalKey : null;
  const mcpTerminalSelection = useRef<{ id?: number; location: string; revision: number }>({ location: "", revision: 0 });
  const mcpTerminalId = visibleTerminalKey.current ? terminal?.id : undefined;
  const mcpTerminalLocation = mcpTerminalId !== undefined && terminalPlace ? placePath(terminalPlace) : "";
  if (mcpTerminalSelection.current.id !== mcpTerminalId || mcpTerminalSelection.current.location !== mcpTerminalLocation) {
    mcpTerminalSelection.current = { id: mcpTerminalId, location: mcpTerminalLocation, revision: mcpTerminalSelection.current.revision + 1 };
  }
  const ftp = pane.place?.kind === "ftp" ? pane.place : undefined;
  const archive = pane.place?.kind === "archive" ? pane.place : undefined;
  const fileServer = isFileServer(pane.place) ? pane.place : undefined;
  const writableServer = isWritableServerPlace(pane.place) ? pane.place : undefined;
  const actionDirectory = treeFolder(active) ?? pane.place;
  const canCreateItem = canCreateIn(actionDirectory);
  const remoteTrash = Boolean(fileServer?.environment?.recycleBin?.keepDeleted);
  const permanentDelete = Boolean(fileServer && !remoteTrash || writableServer || smbHost(local));
  const selectionActions = fileSourceActions(collectionActive ? pane.place : currentItem?.place ?? null);
  const canTransfer = selectionActions.copy && (currentItem?.place.kind !== "kswitcher" || !currentItem.entry.link);
  const shortcuts = shortcutBindings(preferences);
  const tabsByMode = useMemo(() => documents.map((tab) => tab.viewingDraft ? { ...tab, editing: false } : tab), [documents]);
  const documentTabs = useDocumentTabs(tabsByMode, activeDocument, setActiveDocument, shortcuts, () => {
    setStatus({ text: "Could not open the document window.", error: true });
  }, dirtyDocumentIds, startup?.documentLayout);
  const detachedDocuments = useMemo(() => Object.values(documentTabs.detached).map(({ content }) => content.ownerDocument), [documentTabs.detached]);
  const editingDocument = tabsByMode.find(({ id }) => id === activeDocument)?.editing;
  const usedExtensionSessions = JSON.stringify([...new Set([
    panes.left.place, panes.right.place, ...documents.map(({ file }) => file.place),
    ...(modal?.kind === "transfer" ? modal.transfer.items.map(({ place }) => place) : []),
  ].flatMap((place) => place?.kind === "extension" ? [place.session] : []))].sort((left, right) => left - right));
  const previousExtensionSessions = useRef("[]");
  useEffect(() => {
    if (previousExtensionSessions.current === usedExtensionSessions) return;
    previousExtensionSessions.current = usedExtensionSessions;
    void extensionApi.retain(JSON.parse(usedExtensionSessions) as number[]).catch(() => {});
  }, [usedExtensionSessions]);
  const [helpRequest, setHelpTopic] = useHelpShortcut(shortcuts.help, contextHelpTopic(modal?.kind, editingDocument), (topic, side) => {
    if (modal || !["files", "paneSources", "paneNavigation", "paneSelection", "viewer", "editor"].includes(topic)) return;
    const place = side ? panes[side].place : documents.find(({ id }) => id === activeDocument)?.file.place ?? panes[active].place;
    return place?.kind === "extension" ? { plugin: place.plugin, topic: place.help } : undefined;
  });
  const helpTopic = helpRequest?.topic;
  const terminalFocusHint = (terminalInputFocused || helpTopic === "terminalShortcuts") && terminalShown && terminal && activeDocument === null
    ? <TerminalShortcutHint panelsHidden={panelsHidden} onHelp={() => setHelpTopic("terminalShortcuts")} /> : undefined;

  const checkUpdates = useCallback(async (manual: boolean) => {
    if (manual) {
      manualUpdateCheck.current = true;
      setStatus({ text: "Checking for updates…" });
    }
    if (checkingUpdates.current) return;
    checkingUpdates.current = true;
    try {
      const update = await api.checkForUpdate(manual ? "manual" : "automatic");
      if (update) setUpdateNotice({ kind: "update", update });
      else if (manualUpdateCheck.current) setUpdateNotice({ kind: "upToDate" });
      if (manualUpdateCheck.current) setStatus({ text: "Ready" });
    } catch (error) {
      if (manualUpdateCheck.current) setStatus({ text: describeError(error), error: true });
    } finally {
      checkingUpdates.current = false;
      manualUpdateCheck.current = false;
    }
  }, []);

  useEffect(() => {
    if (isTauri() && !portableUpdateError) void checkUpdates(false);
  }, [checkUpdates, portableUpdateError]);

  useEffect(() => {
    void retireLegacyDesktopPairings().catch(() => {});
    if (!isTauri()) return;
    let current = true;
    void api.installedRelease().then((release) => {
      if (current) setInstalledRelease(release);
    }, (error: unknown) => {
      if (current) setInstalledRelease(null);
      reportFrontendError("installed_release", error);
    });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (modal || helpTopic || installedRelease === undefined) return;
    if (installedRelease?.showOnStartup) {
      setInstalledRelease({ ...installedRelease, showOnStartup: false });
      setModal({ kind: "whatsNew" });
      return;
    }
    if (!updateNotice) return;
    setModal(updateNotice);
    setUpdateNotice(null);
  }, [updateNotice, installedRelease, modal, helpTopic]);

  useEffect(() => {
    if (!shortcuts.menuAlternate.includes("Alt")) return;
    let singleAlt = false;
    function down(event: globalThis.KeyboardEvent) {
      if (event.target instanceof Element && event.target.closest(".terminal-card")) { singleAlt = false; return; }
      if (event.repeat && event.key === "Alt") return;
      singleAlt = event.key === "Alt" && !event.ctrlKey && !event.shiftKey && !event.metaKey && !event.isComposing && !modal && !helpTopic;
      if (singleAlt) event.preventDefault();
    }
    function up(event: globalThis.KeyboardEvent) {
      if (event.key !== "Alt" || !singleAlt) return;
      singleAlt = false;
      event.preventDefault();
      mainMenu.current?.open();
    }
    const reset = () => { singleAlt = false; };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", reset);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("wheel", reset, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", reset);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("wheel", reset, true);
    };
  }, [shortcuts.menuAlternate, modal, helpTopic]);

  const updatePane = useCallback((side: Side, updater: (pane: PaneState) => PaneState) => {
    setPanes((previous) => ({ ...previous, [side]: updater(previous[side]) }));
  }, []);

  const rememberRecentLocation = useCallback((place: Place) => {
    if (isFileServer(place)) rememberDirectory(place);
    const entry = recentLocation(place);
    if (!entry) return;
    const key = recentLocationKey(entry);
    setRecentLocations((items) => [entry, ...items.filter((item) => recentLocationKey(item) !== key)].slice(0, recentLocationLimit));
  }, []);

  useEffect(() => {
    try { persistRecentLocations(recentLocations); }
    catch (error) { reportFrontendError("recent_locations", error); }
  }, [recentLocations]);

  const cancelScan = useCallback((side: Side) => {
    const previous = scans.current[side];
    if (previous === null) return false;
    scans.current[side] = null;
    if (previous.controller) previous.controller.abort();
    else void api.cancelMeasurement(previous.id).catch(() => {});
    updatePane(side, (pane) => ({ ...pane, measuring: [] }));
    return true;
  }, [updatePane]);

  const invalidateListing = useCallback((side: Side, foreground = true) => {
    if (foreground) ++foregroundRevision.current[side];
    ++request.current[side];
    pendingListings.current[side]?.controller.abort();
    delete pendingListings.current[side];
    return request.current[side];
  }, []);

  const beginListing = useCallback((side: Side, background = false) => {
    const ticket = invalidateListing(side, !background);
    const controller = new AbortController();
    pendingListings.current[side] = { controller, background };
    return { ticket, signal: controller.signal };
  }, [invalidateListing]);

  function cancelLoading(side: Side, pending = latest.current[side].loading) {
    if (!pending) return false;
    const addressRevision = invalidateListing(side);
    updatePane(side, (pane) => ({ ...pane, loading: false, loadingPath: undefined, archivePreparation: undefined, addressRevision }));
    return true;
  }

  function cancelFolderOperation(side: Side) {
    const cancelledLoading = cancelLoading(side);
    const cancelledMeasurement = cancelScan(side);
    return cancelledLoading || cancelledMeasurement;
  }

  const clearTerminalState = useCallback((id: number) => {
    setPendingCommands(({ [id]: _closed, ...remaining }) => remaining);
  }, []);

  const dropTerminal = useCallback((key: string) => {
    const session = terminalSessions.current[key];
    if (!session) return;
    setTerminals((current) => {
      const { [key]: closed, ...remaining } = current;
      return closed?.id === session.id ? remaining : current;
    });
    clearTerminalState(session.id);
  }, [clearTerminalState]);

  const sshPaneTargets = useCallback((connection: number, failingSide?: Side): SshPaneTarget[] =>
    (["left", "right"] as const).flatMap((side) => {
      const { place } = latest.current[side];
      if (place?.kind !== "ssh" || place.id !== connection ||
          side !== failingSide && pendingListings.current[side]?.background === false) return [];
      return [{ side, place, revision: foregroundRevision.current[side] }];
    }), []);

  const returnFromLostSsh = useCallback((targets: readonly SshPaneTarget[],
    openCatalog: (side: Side, place: Place) => Promise<boolean>, failingSide?: Side) => {
    const current = targets.filter(({ side, place, revision }) =>
      latest.current[side].place === place && foregroundRevision.current[side] === revision &&
      (side === failingSide || pendingListings.current[side]?.background !== false));
    if (!current.length) return false;
    const focusedTerminal = document.activeElement?.closest(".terminal-card:not([hidden])");
    const key = "ssh:" + current[0].place.id;
    dropTerminal(key);
    if (visibleTerminalKey.current === key) {
      setTerminalInputFocused(false);
      setTerminalShare(0);
      setPanelsHidden(false);
    }
    setStatus({ text: "SSH connection lost. Select a saved connection to reconnect." });
    for (const { side, place } of current) {
      const catalog = { kind: "connections", source: "netbox", from: null } as const;
      const restoreFocus = focusedTerminal && document.getElementById(side + "-pane")?.classList.contains("active");
      void openCatalog(side, catalog).then((opened) => {
        if (!opened) return;
        updatePane(side, (pane) => {
          if (pane.place !== catalog) return pane;
          const profile = pane.entries.find(({ connection }) => connection?.kind === "ssh" && connection.id === place.profileId);
          return profile ? { ...pane, selected: profile.name } : pane;
        });
        if (restoreFocus) requestAnimationFrame(() => {
          if (latest.current[side].place === catalog && document.activeElement === document.body) {
            document.getElementById(side + "-files")?.focus({ preventScroll: true });
          }
        });
      });
    }
    return true;
  }, [dropTerminal, updatePane]);

  const load = useCallback(async function loadPlace(side: Side, place: Place, action: ListingAction | "background" | "startup" = "push",
    reveal?: string, sudoPassword?: string, addressFrom?: PaneFolder, onLoaded?: (place: Place, found: boolean) => void,
    revealLabel = reveal): Promise<boolean> {
    if (place.kind === "kswitcher") {
      if (action !== "background") updatePane(side, (pane) => ({ ...pane, error: retiredKSwitcherLan }));
      return false;
    }
    if (place.kind === "connections" && place.source === "remote") {
      const previous = place.from?.kind === "kswitcher" ? null : place.from;
      const fallback = previous ?? latest.current[side].history.slice(0, latest.current[side].position + 1)
        .reverse().find((item) => item.kind === "local") ?? (await api.locations().catch(() => []))[0];
      if (!fallback) return false;
      place = "kind" in fallback ? fallback : filesystemPlace(fallback.path);
    }
    const background = action === "background";
    const elevated = sudoPassword !== undefined;
    const dialog = activeModal.current;
    if (background && (pendingListings.current[side] || latest.current[side].sudoListing ||
        (dialog?.kind === "smb" && dialog.side === side && dialog.navigation))) return false;
    let retry = remoteRetries.current[side];
    const location = place.kind !== "archive" && place.kind !== "collection" && place.kind !== "connections" &&
      (place.kind !== "local" || place.smb) ? JSON.stringify([
        place.kind, place.kind === "extension" ? place.session : "id" in place ? place.id : null,
        place.kind === "googleDrive" || place.kind === "extension" ? place.folders.at(-1)?.id : placePath(place),
      ]) : undefined;
    if (retry && retry.location !== location) {
      delete remoteRetries.current[side];
      retry = undefined;
    }
    if (background && location) {
      retry ??= remoteRetries.current[side] = { location, scope: ++nextRetryScope.current, failures: 0, retryAt: 0 };
      if (retry.retryAt > Date.now()) return false;
    }
    if (action !== "refresh" && !background) cancelScan(side);
    const { ticket, signal } = beginListing(side, background);
    if (!background) updatePane(side, (pane) => ({
      ...pane, loading: true, loadingPath: placePath(place), archivePreparation: undefined, error: "", elevationPath: undefined,
      kswitcherAvailabilityError: undefined,
      deniedSshListing: elevated ? pane.deniedSshListing : undefined,
    }));
    const complete = (openedPlace: Place, openedListing: Listing, sudoListing?: boolean, cachedListing = false) => {
      if (ticket !== request.current[side]) return false;
      const previousBackgroundError = retry?.error;
      if (retry && !cachedListing) {
        retry.failures = 0;
        retry.retryAt = 0;
        retry.error = undefined;
      }
      if (action === "push" || typeof action === "number") {
        delete failedFtp.current[side];
        delete failedRemote.current[side];
      }
      const revealed = reveal !== undefined ? openedListing.entries.find((entry) => entry.name === reveal) : undefined;
      const found = reveal === ".." ? hasParentRow(openedPlace) : !!revealed;
      if (reveal !== undefined && reveal !== ".." && !found) setStatus({ text: t("Item no longer found: {0}", revealLabel ?? reveal), error: true });
      updatePane(side, (pane) => {
        if (background && pane.place !== place) return pane;
        const listing = { ...applyListing(pane, openedPlace, openedListing, action === "startup" ? "push" : action, addressFrom), sudoListing, cachedListing };
        if (background && pane.error !== pane.kswitcherAvailabilityError && pane.error !== previousBackgroundError) {
          Object.assign(listing, { error: pane.error, elevationPath: pane.elevationPath, deniedSshListing: pane.deniedSshListing });
        }
        const source = openedPlace.kind === "connections" ? openedPlace.from : null;
        if (openedPlace.kind === "connections" && openedPlace.source === "googleDrive" && action !== "refresh" && !background) {
          const drive = pane.place?.kind === "googleDrive" ? pane.place : source?.kind === "googleDrive" ? source : undefined;
          if (drive && listing.entries.some((entry) => entry.name === drive.id)) listing.selected = drive.id;
        }
        if (action === "push" && openedPlace.kind === "connections" && openedPlace.source === "netbox" && isFileServer(source)) {
          const profile = listing.entries.find(({ connection }) => connection?.kind === source.kind && connection.id === source.profileId);
          if (profile) listing.selected = profile.name;
        }
        return found && reveal !== undefined ? { ...listing, selected: reveal, revealedHidden: revealed?.hidden ? reveal : undefined, filter: "", marked: [] } : listing;
      });
      if (action === "push" || typeof action === "number") rememberRecentLocation(openedPlace);
      onLoaded?.(openedPlace, found);
      return true;
    };
    try {
      if (place.kind === "collection") {
        const { items, error } = collectionsRef.current;
        const folder = collectionListing(items, collectionPath(place));
        const loaded = complete(folder.place, folder.listing);
        if (loaded && error) updatePane(side, (pane) => ({ ...pane, error }));
        return loaded;
      }
      if (isFileServer(place)) {
        if (action === "refresh") invalidateDirectories({ kind: place.kind, id: place.profileId });
        if (!elevated && !latest.current[side].sudoListing && (action === "push" && place.directories?.cacheChanges ||
          typeof action === "number" && place.directories?.cacheListings)) {
          const cached = readCachedDirectory(place);
          if (cached) return complete({ ...place, segments: cached.segments }, cached.listing, false, true);
        }
      }
      const cacheRevision = isFileServer(place) ? directoryCacheRevision(place) : undefined;
      const capabilities = !background && place.kind === "kswitcher" && place.path
        ? api.kswitcherCapabilities(place.peer).catch(() => undefined) : undefined;
      const listing = readPlace(place, sudoPassword, !background, signal,
        background && retry ? { scope: retry.scope, signal } : undefined).catch(async (error: unknown) => {
        if (place.kind !== "extension" || background || signal.aborted || !extensionDisconnected(error)) throw error;
        const reopened = await connectExtension({ ...place, viewers: undefined });
        signal.throwIfAborted();
        return readPlace(reopened, undefined, false, signal);
      });
      const result = await waitForListing(listing, signal);
      if (capabilities && result?.place.kind === "kswitcher") result.place.capabilities = await capabilities;
      if (result && ticket === request.current[side] && isFileServer(place) && isFileServer(result.place) && !result.elevated) {
        cacheDirectory(place, result.place, result.listing, cacheRevision);
      }
      return result ? complete(result.place, result.listing, result.elevated) : false;
    } catch (error) {
      if (ticket === request.current[side]) {
        const openPlace = latest.current[side].place;
        if (!background && action !== "startup" && place.kind === "ssh" && error instanceof SshConnectionLostError &&
          openPlace?.kind === "ssh" && openPlace.id === place.id &&
          returnFromLostSsh(sshPaneTargets(place.id, side), loadPlace, side)) return false;
        const credentialsRequired = error instanceof SmbCredentialsRequired;
        const prompt = credentialsRequired && !background && !activeModal.current && (action !== "refresh" || place.kind === "smbRoot");
        if (prompt) {
          const credentialsDialog = { kind: "smb", side, navigation: { path: placePath(place), complete } } as const;
          activeModal.current = credentialsDialog;
          setModal(credentialsDialog);
        }
        const text = credentialsRequired ? (prompt ? "" : error.message) : describeError(error);
        const previousBackgroundError = retry?.error;
        if (background && retry) {
          retry.failures = Math.min(retry.failures + 1, 4);
          retry.retryAt = Date.now() + Math.min(60_000, 5_000 * 2 ** retry.failures);
          retry.error = text;
        }
        if (place.kind === "googleDrive" && text === googleDriveSignInRequired) {
          for (const shown of ["left", "right"] as const) {
            updatePane(shown, (pane) => pane.place?.kind === "connections" && pane.place.source === "googleDrive"
              ? { ...pane, entries: pane.entries.map((entry) => entry.connection?.kind === "googleDrive" && entry.connection.id === place.id
                ? { ...entry, connection: { ...entry.connection, signInNeeded: true } } : entry) } : pane);
          }
        }
        updatePane(side, (pane) => {
          if (background && (pane.place !== place || pane.error === text ||
            pane.error && pane.error !== pane.kswitcherAvailabilityError && pane.error !== previousBackgroundError)) return pane;
          if (place.kind === "connections" && (place.source === "netbox" || place.source === "googleDrive") &&
            (action === "push" || typeof action === "number")) {
            return { ...applyListing(pane, place, { entries: [], omitted: 0 }, action, addressFrom), error: text };
          }
          return {
            ...pane, loading: false, loadingPath: undefined, error: text,
            kswitcherAvailabilityError: pane.place === place && error instanceof KSwitcherUnavailableError ? text : undefined,
            elevationPath: windowsClient && place.kind === "local" && isPermissionError(text) ? place.path : undefined,
            deniedSshListing: elevated ? pane.deniedSshListing : place.kind === "ssh" && isPermissionError(text)
              ? { place, action: background ? "refresh" : action === "startup" ? "push" : action, reveal } : undefined,
          };
        });
      }
      if (elevated) throw error;
      return false;
    } finally {
      if (request.current[side] === ticket) delete pendingListings.current[side];
    }
  }, [beginListing, cancelScan, rememberRecentLocation, returnFromLostSsh, sshPaneTargets, updatePane]);

  useEffect(() => {
    if (sshUploadRefresh === null) return;
    const folders = (["left", "right"] as const).flatMap((side) => {
      const { place, loading } = panes[side];
      return place?.kind === "ssh" && place.id === sshUploadRefresh ? [{ side, place, loading }] : [];
    });
    // Let any navigation settle before rereading the directory on the upload's connection.
    if (folders.some(({ side, loading }) => loading || pendingListings.current[side]?.background === false)) return;
    setSshUploadRefresh(null);
    for (const { side, place } of folders) void load(side, place, "refresh");
  }, [sshUploadRefresh, panes, load]);

  useEffect(() => {
    let cancelled = false;
    // Show the native window after React commits the controls, before restoring any listings.
    const shown = isTauri() ? getCurrentWindow().show().catch((error: unknown) => {
      reportFrontendError("show_window", error, "native_error");
    }) : Promise.resolve();
    void shown.then(() => api.userFolders()).then((folders) => {
      if (!cancelled) setUserFolders(folders ?? []);
    }).catch(() => {});
    void shown.then(() => Promise.all([api.locations(), administratorWorkspace ? null : api.requestedLocation()])).then(async ([locations, requested]) => {
      if (cancelled) return;
      setLocations(locations);
      const home = locations[0];
      const alternate = locations.find(({ label }) => label === "Downloads") ?? home;
      if (home && alternate) {
        await Promise.all(([["left", home.path], ["right", alternate.path]] as const).map(async ([side, fallback]) => {
          if (request.current[side] !== 0) return;
          const elevationTarget = administratorWorkspace?.side === side ? administratorWorkspace : null;
          const elevationFolder = elevationTarget?.directory ?? administratorWorkspace?.otherFolder;
          const requestedFolder = elevationFolder ? localPath(elevationFolder) : side === "left" && requested ? filesystemPlace(requested) : null;
          const saved = startup?.panels[side];
          const savedFtp = !requestedFolder ? saved?.ftp : undefined;
          const savedRemote = !requestedFolder ? saved?.remote : undefined;
          let failure: string | undefined;
          if (!requestedFolder && saved?.collection) {
            const { place, listing } = collectionListing(collectionsRef.current.items, saved.collection.map(({ id }) => id));
            if (place.folders.length === saved.collection.length) {
              updatePane(side, (pane) => restoreWorkspaceListing(pane, place, listing, saved));
              return;
            }
            failure = t("The collection folder is unavailable.");
          }
          if (!requestedFolder && saved?.extension) {
            const { ticket, signal } = beginListing(side);
            try {
              const place = await waitForListing(connectExtension(saved.extension), signal);
              if (cancelled || request.current[side] !== ticket) return;
              if (place && await load(side, place, "startup")) return;
              if (cancelled || request.current[side] !== ticket + 1) return;
              failure = t("The saved extension folder is unavailable.");
            } catch (error) {
              if (cancelled || request.current[side] !== ticket) return;
              failure = describeError(error);
            } finally {
              if (request.current[side] === ticket) delete pendingListings.current[side];
            }
          }
          const restoreConnection = savedRemote ? (signal: AbortSignal) => connectWorkspaceRemote(savedRemote, signal) :
            savedFtp ? (signal: AbortSignal) => connectFtpLocation(savedFtp.profileId, savedFtp.segments, undefined, signal) : undefined;
          if (restoreConnection && saved) {
            const { ticket, signal } = beginListing(side);
            const segments = savedRemote?.segments ?? savedFtp?.segments ?? [];
            updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: "/" + segments.join("/") }));
            try {
              const connection = restoreConnection(signal).then((result) => {
                if (signal.aborted || cancelled) {
                  disconnect(result.place);
                  return;
                }
                return result;
              });
              const result = await waitForListing(connection, signal);
              if (!result) return;
              const { place, listing } = result;
              if (cancelled || request.current[side] !== ticket) {
                disconnect(place);
                return;
              }
              connected.current[side] = place;
              if (isFileServer(place)) {
                registerDirectorySession(place);
                cacheDirectory(place, place, listing);
              }
              updatePane(side, (pane) => restoreWorkspaceListing(pane, place, listing, saved));
              return;
            } catch (error) {
              if (cancelled || request.current[side] !== ticket) return;
              failure = t(savedRemote ? "Could not restore the remote folder." : "Could not restore the FTP folder.") + " " + errorText(describeError(error));
            } finally {
              if (request.current[side] === ticket) delete pendingListings.current[side];
            }
          }
          const local = requestedFolder ?? saved?.place;
          let ticket = request.current[side] + 1;
          if (!local || !await load(side, local, requestedFolder ? "startup" : "refresh", elevationTarget?.selected ?? undefined)) {
            if (cancelled || (local && request.current[side] !== ticket)) return;
            if (local && !requestedFolder) failure ??= t("Could not restore {0}.", placePath(local));
            ticket = request.current[side] + 1;
            await load(side, localPath(fallback), "startup");
          }
          if (failure && !cancelled && request.current[side] === ticket) {
            if (savedFtp) failedFtp.current[side] = savedFtp;
            if (savedRemote) failedRemote.current[side] = savedRemote;
            updatePane(side, (pane) => ({ ...pane, error: failure }));
          }
        }));
      }
    }).catch((error: unknown) => {
      if (!cancelled) setStatus({ text: describeError(error), error: true });
    }).finally(() => {
      if (cancelled) return;
      for (const side of ["left", "right"] as const) {
        if (request.current[side] === 0) updatePane(side, (pane) => ({ ...pane, loading: false }));
      }
      setReady(true);
    });
    return () => { cancelled = true; };
  }, [administratorWorkspace, beginListing, load, startup, updatePane]);

  useEffect(() => {
    if (!ready || !administratorWorkspace) return;
    const frame = requestAnimationFrame(() => document.getElementById(administratorWorkspace.side + "-files")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [administratorWorkspace, ready]);

  const administratorTitle = administrator ? `Dirlume (${t("Administrator")})` : undefined;
  useEffect(() => {
    if (administratorTitle && isTauri()) void getCurrentWindow().setTitle(administratorTitle).catch(() => {});
  }, [administratorTitle]);

  function persistCurrentWorkspace() {
    if (!ready) return;
    const analysis: WorkspaceViews["analysis"] = {};
    const disks: WorkspaceViews["disks"] = {};
    for (const side of ["left", "right"] as const) {
      const analyzer = analysisPanes[side];
      if (analyzer?.root.kind === "local" && analyzer.location.place.kind === "local") {
        analysis[side] = { root: analyzer.root.path, location: analyzer.location.place.path,
          reveal: analyzer.location.reveal, view: analyzer.initialView };
      }
      const disk = currentDiskTarget(side);
      if (disk?.kind === "local") disks[side] = disk.path;
    }
    const views: WorkspaceViews = { terminalVisible, panelsHidden,
      quickView: quickViewSource ? { source: quickViewSource, text: quickViewSourceText } : null,
      gitView: gitView ? { source: gitView.source, side: gitView.side, path: gitView.path, file: gitView.file } : null,
      gitChanges, analysis, disks, recent: recentPanes, environment: environmentPanels };
    saveWorkspace({ panes, active, split, terminalHeight, documents: tabsByMode, activeDocument, failedFtp: failedFtp.current,
      failedRemote: failedRemote.current, views, documentLayout: documentTabs.layout });
  }

  const saveCurrentWorkspace = useEffectEvent(persistCurrentWorkspace);
  // Coalesce cursor movement only. Structural changes save immediately and
  // supersede any pending cursor save, including one from the same render.
  const pendingCursorSave = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!ready) return;
    const flush = () => {
      if (pendingCursorSave.current === undefined) return;
      window.clearTimeout(pendingCursorSave.current);
      pendingCursorSave.current = undefined;
      saveCurrentWorkspace();
    };
    pendingCursorSave.current = window.setTimeout(flush, 150);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearTimeout(pendingCursorSave.current);
      window.removeEventListener("pagehide", flush);
    };
  }, [ready, panes.left.selected, panes.right.selected]);
  useEffect(() => {
    window.clearTimeout(pendingCursorSave.current);
    pendingCursorSave.current = undefined;
    saveCurrentWorkspace();
  }, [ready, panes.left.place, panes.left.history, panes.left.position, panes.left.marked, panes.left.filter, panes.left.sort, panes.left.search,
    panes.right.place, panes.right.history, panes.right.position, panes.right.marked, panes.right.filter, panes.right.sort, panes.right.search,
    active, split, terminalHeight, documents, activeDocument, terminalVisible, panelsHidden, quickViewSource,
    quickViewSourceText, gitView, gitChanges, analysisPanes, diskPanes, recentPanes, environmentPanels, documentTabs.layout]);

  useEffect(() => {
    try { saveFileBookmarks(fileBookmarks); }
    catch (error) { setStatus({ text: describeError(error), error: true }); }
  }, [fileBookmarks]);

  const leftPath = (ready || !panes.left.loading) && panes.left.place?.kind === "local" ? panes.left.place.path : null;
  const rightPath = (ready || !panes.right.loading) && panes.right.place?.kind === "local" ? panes.right.place.path : null;
  const showingGit = gitView !== null;
  const leftEnvironment = environmentPanels.left !== null;
  const rightEnvironment = environmentPanels.right !== null;
  const leftAnalyzing = analysisPanes.left !== null;
  const rightAnalyzing = analysisPanes.right !== null;
  useEffect(() => {
    const locations = [["left", leftPath, leftEnvironment || leftAnalyzing], ["right", rightPath, rightEnvironment || rightAnalyzing]] as const;
    const stopWatching = locations.map(([side, path, covered]) => {
      if (!path || covered || showingGit) return () => {};
      let stopped = false;
      let timer: number | undefined;
      const refreshWatchedFolder = () => {
        const current = latest.current[side];
        if (stopped || current.place?.kind !== "local" || current.place.path !== path) return;
        if (pendingListings.current[side]) timer = window.setTimeout(refreshWatchedFolder, 150);
        else void load(side, current.place, "background");
      };
      const watch = watchDirectory(path, () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(refreshWatchedFolder, 150);
      });
      void watch.ready.catch(() => {});
      return () => {
        stopped = true;
        window.clearTimeout(timer);
        watch.stop();
      };
    });
    return () => stopWatching.forEach((stop) => stop());
  }, [leftPath, rightPath, load, leftAnalyzing, rightAnalyzing, showingGit, leftEnvironment, rightEnvironment]);

  const leftRemote = panes.left.place?.kind !== "local" ? panes.left.place : null;
  const rightRemote = panes.right.place?.kind !== "local" ? panes.right.place : null;
  useEffect(() => {
    if (!leftRemote && !rightRemote) return;
    const timer = window.setInterval(() => {
      for (const side of ["left", "right"] as const) {
        if (showingGit || recentPanes[side] || (side === "left" ? leftEnvironment || leftAnalyzing : rightEnvironment || rightAnalyzing)) continue;
        const { place } = latest.current[side];
        if (place && place.kind !== "local" && place.kind !== "connections") void load(side, place, "background");
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [leftRemote, rightRemote, load, leftAnalyzing, rightAnalyzing, showingGit, leftEnvironment, rightEnvironment, recentPanes]);

  useEffect(() => {
    if (savedPreferences.current.has(preferences)) return;
    void persistPreferences(preferences).catch((error: unknown) => {
      setStatus({ text: errorText(describeError(error)), error: true });
    });
  }, [preferences]);

  async function applyPreferences(next: Preferences) {
    await persistPreferences(next);
    // The caller already saved this snapshot. Replaying it from the effect can
    // overwrite a more recent settings request that has entered the write queue.
    savedPreferences.current.add(next);
    setLanguage(next.language);
    setPreferences(next);
    return next;
  }

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === historyKey || event.key === null) {
        setHistoryItems(readCommandHistory());
        historyIndex.current = -1;
      }
      if (event.key !== preferenceKey) return;
      const next = readPreferences();
      acceptWindowsPreferences(next);
      setLanguage(next.language);
      setPreferences(next);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  useFontZoom(shortcuts.zoomFont, preferences.viewFontSizes, (view, change, base) => {
    setPreferences((current) => {
      const sizes = resizeViewFont(current.viewFontSizes, view, change, base);
      return sizes === current.viewFontSizes ? current : { ...current, viewFontSizes: sizes };
    });
  }, detachedDocuments);

  useLayoutEffect(() => applyAppearance(theme, scheme, document.documentElement, preferences.retainedFonts, preferences.alternatingRows),
    [theme, scheme, preferences.retainedFonts, preferences.alternatingRows]);

  const [actionbar, setActionbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const bar = actionbar;
    if (!bar) return;
    const fitButtons = () => {
      for (const content of ["all", "text-and-shortcuts", "text-only"]) {
        bar.dataset.buttonContent = content;
        const clipped = [...bar.querySelectorAll<HTMLElement>("button, button > span")]
          .some(item => item.scrollWidth > item.clientWidth + 1);
        if (!clipped && bar.scrollWidth <= bar.clientWidth) break;
      }
    };
    const resize = new ResizeObserver(fitButtons);
    const labels = new MutationObserver(fitButtons);
    resize.observe(bar);
    labels.observe(bar, { childList: true, characterData: true, subtree: true });
    document.fonts.addEventListener("loadingdone", fitButtons);
    fitButtons();
    return () => {
      resize.disconnect();
      labels.disconnect();
      document.fonts.removeEventListener("loadingdone", fitButtons);
    };
  }, [actionbar, scheme, theme, preferences.actionButtonWidth, preferences.hideActionButtonIcons, preferences.layout]);

  useEffect(() => {
    function preventWorkspaceSelectAll(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || (!event.ctrlKey && !event.metaKey)) return;
      const shortcut = eventShortcut(event, event.code === "KeyA" ? "a" : event.key);
      if (shortcut !== "Ctrl+A" && shortcut !== "Meta+A") return;
      const target = event.target;
      if (target instanceof Element && (target.closest("input, textarea, dialog, .document-workspace, .terminal-card") ||
          (target instanceof HTMLElement && target.isContentEditable))) return;
      event.preventDefault();
    }
    // Handle the WebView default even when a click leaves focus on the body.
    window.addEventListener("keydown", preventWorkspaceSelectAll);
    return () => window.removeEventListener("keydown", preventWorkspaceSelectAll);
  }, []);

  useEffect(() => {
    if (isTauri() && !windowsClient) {
      // On Windows the native window theme also controls WebView2's system color query.
      const nativeTheme = followSystem ? null : isLightTheme(theme) ? "light" : "dark";
      void getCurrentWindow().setTheme(nativeTheme).catch(() => {});
    }
  }, [followSystem, theme]);

  const dirtyComparisons = useRef(new Set<string>());
  const askToSaveComparison = useCallback(() => {
    if (!dirtyComparisons.current.size) return false;
    void getAllWebviewWindows().then((windows) => {
      const labels = new Set(windows.map(({ label }) => label));
      for (const label of dirtyComparisons.current) if (!labels.has(label)) dirtyComparisons.current.delete(label);
      const comparison = windows.find(({ label }) => dirtyComparisons.current.has(label));
      if (comparison) void comparison.setFocus().finally(() => comparison.close()).catch(() => {});
    }).catch(() => {});
    return true;
  }, []);

  async function confirmExit(update?: AppUpdate) {
    if (update) { installUpdate(update); return; }
    exitConfirmed.current = true;
    try {
      await getCurrentWindow().close();
    } catch (error) {
      exitConfirmed.current = false;
      setModal(null);
      setStatus({ text: describeError(error), error: true });
    }
  }

  async function requestExit(update?: AppUpdate) {
    if (exitPending.current) return;
    exitPending.current = true;
    try {
      setModal(null);
      for (const id of dirtyDocuments.current) {
        const editor = imageEditors.current.get(id);
        if (editor && !await editor.confirmClose()) {
          if (update) setModal({ kind: "update", update });
          return;
        }
      }
      if (Array.from(dirtyDocuments.current).some((id) => !imageEditors.current.has(id))) setModal({ kind: "exit", update });
      else await confirmExit(update);
    } finally {
      exitPending.current = false;
    }
  }

  const requestWindowExit = useEffectEvent(() => { void requestExit(); });

  useEffect(() => {
    if (!isTauri()) return;
    const dirtyListener = listen<{ label: string; dirty: boolean }>("dirlume:comparison-dirty", ({ payload }) => {
      if (!payload.label.startsWith("compare-")) return;
      if (payload.dirty) dirtyComparisons.current.add(payload.label);
      else dirtyComparisons.current.delete(payload.label);
    });
    const listener = getCurrentWindow().onCloseRequested((event) => {
      if (installingUpdate.current) {
        event.preventDefault();
        return;
      }
      if (askToSaveComparison()) { event.preventDefault(); return; }
      if (!exitConfirmed.current && dirtyDocuments.current.size) {
        event.preventDefault();
        requestWindowExit();
      } else {
        saveCurrentWorkspace();
      }
    });
    return () => {
      void listener.then((unlisten) => unlisten()).catch(() => {});
      void dirtyListener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [askToSaveComparison]);

  function installUpdate(update: AppUpdate) {
    if (update.kind !== "install") {
      void api.openWebLink(update.url).catch((error: unknown) => setStatus({ text: describeError(error), error: true }));
      return;
    }
    if (askToSaveComparison()) return;
    installingUpdate.current = true;
    setUpdateProgress(null);
    setModal({ kind: "installUpdate", version: update.version });
    const progress = new Channel<UpdateProgress>();
    progress.onmessage = setUpdateProgress;
    void flushWindowsPreferences().then(() => api.installUpdate(update.version, progress)).catch((error: unknown) => {
      installingUpdate.current = false;
      setModal(null);
      setStatus({ text: describeError(error), error: true });
    });
  }

  function dismissWhatsNew() {
    void api.acknowledgeRelease().catch((error: unknown) => {
      setStatus({ text: describeError(error), error: true });
    }).finally(() => setModal((current) => current?.kind === "whatsNew" ? null : current));
  }

  function workspaceMenuHasFocus() {
    return !!document.activeElement?.closest(".main-menu, .location-popup");
  }

  function focus(side: Side) {
    if (workspaceMenuHasFocus()) return;
    if (side === gitChangesSide) {
      const list = document.getElementById(side + "-git-changes");
      (list?.querySelector<HTMLElement>('[role=treeitem][tabindex="0"]') ?? list)?.focus({ preventScroll: true });
      return;
    }
    side = quickViewSource ?? side;
    setActive(side);
    const disk = document.getElementById(side + "-disk-information");
    if (disk) {
      disk.focus({ preventScroll: true });
      return;
    }
    if (analysisHandles.current[side]) {
      analysisHandles.current[side]?.focus();
      return;
    }
    document.getElementById(side + (environmentPanels[side] ? "-environment" : recentPanes[side] ? "-recent" : "-files"))
      ?.focus({ preventScroll: true });
  }

  function paneCovered(side: Side) {
    return !!gitView || environmentPanels[side] !== null || recentPanes[side] ||
      side === previewSide || side === gitChangesSide || !!analysisPanes[side] || !!diskPanes[side];
  }

  function closeSourceMenu(restoreFocus: boolean) {
    setSourceMenu(null);
    if (restoreFocus) requestAnimationFrame(() => {
      if (workspaceMenuHasFocus()) return;
      const previous = sourceMenu?.returnFocus;
      if (previous?.isConnected && !previous.closest("[inert], [hidden]")) previous.focus({ preventScroll: true });
      else focus(active);
    });
  }

  function toggleSourceMenu(side: Side) {
    if (sourceMenu?.side === side) { closeSourceMenu(true); return; }
    const previous = sourceMenu?.returnFocus ?? document.activeElement;
    setPanelsHidden(false);
    setSourceMenu({ side, returnFocus: previous instanceof HTMLElement ? previous : null });
  }

  function revealWorkspaceSide(side: Side) {
    if (gitView) setGitView(null);
    if (side === gitChangesSide) setGitChanges(null);
    if (environmentPanels[side]) setEnvironmentPanels((panels) => ({ ...panels, [side]: null }));
    if (analysisPanes[side]) setAnalysisPanes((current) => ({ ...current, [side]: null }));
    if (diskPanes[side]) setDiskPanes((current) => ({ ...current, [side]: null }));
    if (recentPanes[side]) setRecentPanes((current) => ({ ...current, [side]: false }));
    if (side === previewSide) setQuickViewSource(null);
  }

  function focusRevealedSide(side: Side) {
    requestAnimationFrame(() => {
      if (workspaceMenuHasFocus()) return;
      setActive(side);
      document.getElementById(side + "-files")?.focus({ preventScroll: true });
    });
  }

  const openShellLocation = useEffectEvent(async () => {
    if (!ready || modal || helpTopic) return;
    try {
      const target = await api.takeShellLocation();
      if (!target) return;
      const side = active;
      setActiveDocument(null);
      setPanelsHidden(false);
      setSourceMenu(null);
      revealWorkspaceSide(side);
      if (processPanels[side]) setProcessPanels((panels) => ({ ...panels, [side]: null }));
      if (await load(side, filesystemPlace(target.directory), "push", target.selected ?? undefined)) focusRevealedSide(side);
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
    }
  });

  useEffect(() => {
    if (!isTauri() || !ready || modal || helpTopic) return;
    let stopped = false;
    const listening = listen("dirlume:shell-location", () => { if (!stopped) void openShellLocation(); });
    void listening.catch(() => {}).then(() => { if (!stopped) void openShellLocation(); });
    return () => {
      stopped = true;
      void listening.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [ready, modal, helpTopic]);

  function otherPaneFolder(side: Side) {
    const other = opposite(side);
    const place = panes[other].place;
    return place && place.kind !== "connections" && place.kind !== "kswitcher" &&
      !paneCovered(other) && !processPanels[other] ? place : null;
  }

  function otherPaneSshPath(side: Side) {
    const current = panes[side];
    const other = otherPaneFolder(side);
    if (current.place?.kind !== "ssh" || other?.kind !== "ssh" || paneCovered(side) || processPanels[side] ||
        current.search || panes[opposite(side)].search) return null;
    return { ...current.place, segments: other.segments };
  }

  function openPaneSource(side: Side, source: PaneSource) {
    closeSourceMenu(false);
    revealWorkspaceSide(side);
    if (source === "otherPane" || source === "otherPanePath") {
      const otherFolder = source === "otherPane" ? otherPaneFolder(side) : otherPaneSshPath(side);
      if (!otherFolder) return;
      showProcesses(side, false);
      void load(side, otherFolder, "push", undefined, undefined, undefined, (opened) => {
        if (opened.kind === "server" || isFileServer(opened)) connected.current[side] = opened;
      });
      focusRevealedSide(side);
      return;
    }
    if (source === "recent" || source === "collections") {
      showProcesses(side, false);
      cancelFolderOperation(side);
      updatePane(side, (pane) => ({ ...pane, error: "" }));
      if (source === "recent") setRecentPanes((current) => ({ ...current, [side]: true }));
      else {
        void load(side, { kind: "collection", folders: [] });
        focusRevealedSide(side);
      }
      setActive(side);
      return;
    }
    if (source === "processes") showProcesses(side, true);
    else if (typeof source === "string") openConnections(side, source);
    else if ("extension" in source) {
      showProcesses(side, false);
      if (source.extension.source.canAddConnection) setExtensionConnections({ side, choice: source.extension });
      else void openExtension(side, source.extension);
    }
    else if ("profile" in source) {
      showProcesses(side, false);
      void openSavedConnection(side, source.profile);
    } else if ("drive" in source) {
      showProcesses(side, false);
      const { host, drive } = source;
      void openLanGroupDrive(side, host.id, host.name, [drive]);
    } else {
      const other = panes[opposite(side)].place;
      const otherPath = other?.kind === "local" || (other?.kind === "archive" && !other.remoteArchive) ? other.path : "";
      const otherDrive = /^([a-z]:)(?:[\\/]|$)/i.exec(otherPath)?.[1]?.toUpperCase();
      const place = other && driveSourceCommand(source) && otherDrive === source.label.toUpperCase()
        ? other : filesystemPlace(source.path);
      showProcesses(side, false);
      void load(side, place);
    }
    focusRevealedSide(side);
  }

  async function openExtension(side: Side, choice: ExtensionChoice, connection?: ExtensionConnection) {
    const { ticket, signal } = beginListing(side);
    updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: connection?.label ?? choice.source.name, error: "" }));
    try {
      const place = await waitForListing(connectExtension({ kind: "extension", plugin: choice.plugin, source: choice.source.id,
        connection: connection?.id ?? "default", address: connection?.label ?? choice.source.name, help: choice.source.help,
        viewers: choice.viewers, folders: [] }), signal);
      if (!place || request.current[side] !== ticket) return;
      await load(side, place);
      requestAnimationFrame(() => focusRevealedSide(side));
    } catch (error) {
      if (!signal.aborted && request.current[side] === ticket) setStatus({ text: describeError(error), error: true });
    } finally {
      if (request.current[side] === ticket) {
        delete pendingListings.current[side];
        updatePane(side, (pane) => ({ ...pane, loading: false, loadingPath: undefined }));
      }
    }
  }

  async function openLanGroupDrive(side: Side, peer: string, name: string, segments: string[]) {
    const { ticket, signal } = beginListing(side);
    updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: name, error: "" }));
    try {
      const { listing, ...connection } = await api.connectLanGroupPeer(peer, segments);
      const place = { ...connection, kind: "server" as const, address: name, segments, pairedComputer: true, groupPeer: peer };
      if (signal.aborted || ticket !== request.current[side]) { disconnect(place); return; }
      routeLocation(side, place, listing);
    } catch (failure) {
      if (ticket === request.current[side]) updatePane(side, (pane) => ({ ...pane, error: describeError(failure) }));
    } finally {
      if (ticket === request.current[side]) {
        delete pendingListings.current[side];
        updatePane(side, (pane) => ({ ...pane, loading: false, loadingPath: undefined }));
      }
    }
  }

  function retryWorkspaceLocation(side: Side) {
    const remote = failedRemote.current[side];
    const ftp = failedFtp.current[side];
    if (remote?.kind === "lan") {
      void openLanGroupDrive(side, remote.peer, remote.address, remote.segments);
    } else if (remote?.kind === "server") {
      const profile = readRemoteProfiles().find((entry) => entry.kind === "server" && entry.id === remote.profileId);
      if (profile) void openSavedConnection(side, profile, { segments: remote.segments });
      else updatePane(side, (pane) => ({ ...pane, error: t("The saved connection is unavailable.") }));
    } else if (remote?.kind === "ssh") {
      void openSavedConnection(side, { kind: "ssh", id: remote.profileId, label: remote.address }, { segments: remote.segments });
    } else if (ftp) {
      void openSavedConnection(side, { kind: "ftp", id: ftp.profileId, label: t("FTP connection") }, { segments: ftp.segments });
    }
  }

  function environmentPaneCovered(side: Side) {
    return side === previewSide || !!analysisPanes[side] || !!diskPanes[side];
  }

  function paneSources(side: Side, placement: "files" | "environment" | "overlay" = "files") {
    const place = otherPaneFolder(side);
    const sshPath = otherPaneSshPath(side);
    const otherPaneLocation = place && (isFileServer(place) || place.kind === "server"
      ? `${place.address} › ${placePath(place)}` : placePath(place));
    const covered = placement === "files" ? paneCovered(side) : placement === "environment" ? environmentPaneCovered(side) : false;
    return <PaneSources side={side} overlay={placement === "overlay"} open={sourceMenu?.side === side && !covered}
      locations={locations} userFolders={preferences.showUserFolders ? userFolders : undefined}
      otherPaneLocation={otherPaneLocation ?? undefined}
      otherPanePath={sshPath ? `${sshPath.address} › ${placePath(sshPath)}` : undefined}
      shortcuts={shortcuts} initialRemote={sourceMenu?.side === side && sourceMenu.remote}
      onToggle={() => toggleSourceMenu(side)} onClose={closeSourceMenu}
      onPick={(source) => openPaneSource(side, source)} />;
  }

  function saveCollections(items: CollectionFolder[]) {
    if (collectionsRef.current.error) throw new Error(collectionsRef.current.error);
    persistCollections(items);
    const state = { items, error: "" };
    collectionsRef.current = state;
    setCollectionState(state);
    setPanes((current) => {
      function refresh(pane: PaneState) {
        if (pane.place?.kind !== "collection") return pane;
        const { place, listing } = collectionListing(items, collectionPath(pane.place));
        const history = pane.history.map((location) => location.kind === "collection"
          ? collectionListing(items, collectionPath(location)).place : location);
        const addressTrail = pane.addressTrail?.kind === "collection"
          ? collectionListing(items, collectionPath(pane.addressTrail)).place : pane.addressTrail;
        return { ...applyListing(pane, place, listing, "refresh"), history, addressTrail };
      }
      return { left: refresh(current.left), right: refresh(current.right) };
    });
  }

  function createMcpCollection(name: string, references: McpCollectionReference[]) {
    const { items } = collectionsRef.current;
    const collection = addCollectionReferences(createCollectionFolder(items, name), references.map((reference) =>
      collectionReference(localPath(reference.directoryPath), reference)));
    saveCollections([...items, collection]);
    return { id: collection.id, name: collection.name, location: ["Collections", collection.name], referenceCount: collection.children.length };
  }

  function confirmCollectionTransfer(target: Extract<Modal, { kind: "collect" | "collectionTransfer" }>, path: string[], name?: string) {
    let { items } = collectionsRef.current;
    if (name !== undefined) {
      const folder = createCollectionFolder(items, name);
      items = [...items, folder];
      path = [folder.id];
    }
    if (target.kind === "collectionTransfer") {
      saveCollections(copyCollectionEntries(items, target.from, path, target.entries, target.moving));
      setModal(null);
      return;
    }
    const trail = collectionTrail(items, path);
    const folder = trail.at(-1);
    if (!folder || path.length !== trail.length) throw new Error("Open a collection folder first.");
    const merged = addCollectionReferences(folder, target.references);
    saveCollections(editCollectionEntries(items, path.slice(0, -1), (entries) =>
      entries.map((entry) => entry.id === folder.id ? merged : entry)));
    setModal(null);
  }

  function collectReferences(side: Side, references: CollectionReference[]) {
    const path = collectionPanes[opposite(side)];
    if (!references.length || !path) return;
    setModal({ kind: "collect", side, path, references });
  }

  function collectFileItems(side: Side, items: ReturnType<typeof transferItems>) {
    try {
      collectReferences(side, items.map(({ place, entry }) => collectionReference(place, entry)));
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
    }
  }

  async function openCollectionOriginal(side: Side, reference: CollectionReference, action: "open" | "reveal" | "view" | "edit") {
    const original = latest.current[side].place;
    const ticket = invalidateListing(side);
    const temporary: Resource[] = [];
    const current = () => request.current[side] === ticket && latest.current[side].place === original;
    const resolve = (password?: string) => resolveCollectionReference(reference, (place) => {
      if ("id" in place && place.kind !== "googleDrive") temporary.push(place);
    }, password, [connected.current.left, connected.current.right, panes.left.place, panes.right.place].filter(isFilePlace));
    const show = ({ place, entry, listing }: Awaited<ReturnType<typeof resolve>>) => {
      if (!current()) { temporary.forEach(disconnect); return; }
      if (action === "reveal") {
        routeLocation(side, place, listing, entry.name);
        focusRevealedSide(side);
      } else if (action === "open") {
        open(side, entry, true, { place, entry });
      } else {
        const link = action === "edit" ? driveEditorLink(entry) : undefined;
        const file = documentForItem({ place, entry }, action === "edit");
        if (link) openGoogleDriveLink(link);
        else if (file && (action === "view" || imageType(file.name) || writableTextPlace(place, file.extension))) {
          openDocument(file, action === "edit", { fromPane: side });
        } else {
          temporary.forEach(disconnect);
          setStatus({ text: t(action === "edit" ? "This source does not allow editing this file." :
            "Copy the remote file to a local folder to open it."), error: true });
        }
      }
    };
    try { show(await resolve()); }
    catch (failure) {
      temporary.forEach(disconnect);
      temporary.length = 0;
      if (!current()) return;
      const error = describeError(failure);
      if (reference.origin.kind === "archive" && error === passwordError) {
        setModal({ kind: "collectionArchivePassword",
          submit: async (password) => { show(await resolve(password)); setModal(null); }, cancel: () => setModal(null) });
      } else setStatus({ text: t("Could not open {0}. {1}", collectionReferencePath(reference), error), error: true });
    }
  }

  async function exportCollection(side: Side, entries: CollectionEntry[]) {
    if (modal || !entries.length) return;
    const other = opposite(side);
    const target = !paneCovered(other) && !panes[other].search && !processPanels[other] ? panes[other].place : null;
    const localTarget = target?.kind === "local" ? target : null;
    const { folders, references } = collectionContents(entries);
    const stop = new AbortController();
    setModal({ kind: "collectionExport", side, stop });
    const temporary: Resource[] = [];
    const items: Transfer["items"] = [];
    const unavailable: string[] = [];
    for (const { reference, destination } of references) {
      if (stop.signal.aborted) break;
      try {
        const resolve = (password?: string) => resolveCollectionReference(reference, (place) => {
          if ("id" in place && place.kind !== "googleDrive") temporary.push(place);
        }, password, [
          connected.current.left, connected.current.right,
          ...[panes.left.place, panes.right.place].map((place) => place?.kind === "archive" ? place : null),
        ]);
        const resolved = await resolve().catch(async (failure: unknown) => {
          if (reference.origin.kind !== "archive" || stop.signal.aborted || describeError(failure) !== passwordError) throw failure;
          return new Promise<Awaited<ReturnType<typeof resolve>>>((accept, reject) => {
            const finish = () => setModal({ kind: "collectionExport", side, stop });
            setModal({ kind: "collectionArchivePassword",
              submit: async (password) => { const result = await resolve(password); finish(); accept(result); },
              cancel: () => { finish(); reject(failure); },
            });
          });
        });
        if (resolved.entry.link && resolved.place.kind !== "local") throw new Error("Choose an original item without a remote link.");
        items.push({ ...resolved, collectionDestination: destination });
      } catch (failure) {
        unavailable.push(collectionReferencePath(reference) + " · " + errorText(describeError(failure)));
      }
    }
    if (stop.signal.aborted || !items.length && !folders.length) {
      temporary.forEach(disconnect);
      if (!stop.signal.aborted) {
        setStatus({ text: unavailable.join("\n"), error: true });
        setModal(null);
        requestAnimationFrame(() => focus(side));
      }
      return;
    }
    const remoteDestination = isFileServer(target) ? target : undefined;
    const archiveDestination = target?.kind === "archive" && target.canAdd &&
      items.every(({ entry }) => !entry.link) ? target : undefined;
    const kswitcherDestination = target?.kind === "kswitcher" && target.path && target.capabilities?.write &&
      items.every(({ entry }) => !entry.link) ? target : undefined;
    const googleDriveDestination = target?.kind === "googleDrive" ? target : undefined;
    const serverDestination = isWritableServerPlace(target) ? target : undefined;
    const destination = localTarget ?? remoteDestination ?? archiveDestination ?? kswitcherDestination ?? googleDriveDestination ?? serverDestination;
    const source = items[0]?.place ?? localTarget ?? localPath("");
    setModal({ kind: "transfer", side, temporary, transfer: {
      kind: "copy", source, items, target: destination ? placePath(destination) : "",
      archiveDestination, remoteDestination, kswitcherDestination, googleDriveDestination, serverDestination,
      kswitcherBroker: !!kswitcherDestination && items.every(({ place }) => place.kind === "local"),
      collection: { folders, unavailable, needsLocalDestination: !!target && !destination },
    } });
  }

  function selectDocument(id: number | null, origin?: PaneDocumentOrigin | GitChangeDocumentOrigin) {
    if (id !== null) { documentTabs.select(id); return; }
    setActiveDocument(null);
    if (id === null && !panelsHidden) {
      const document = documents.find((tab) => tab.id === activeDocument);
      const source = origin?.side ?? document?.imageOrigin ?? active;
      const file = origin?.kind === "pane" ? origin.file : document?.imageOrigin ? document.file : undefined;
      if (file) {
        const row = entries[source].find((entry) => {
          const candidate = fileFor(source, entry);
          return candidate && sameDocumentFile(candidate, file);
        });
        if (row) updatePane(source, (pane) => ({ ...pane, selected: row.name }));
      }
      requestAnimationFrame(() => {
        if (gitView) (window.document.querySelector<HTMLElement>(".git-branch-tree [aria-selected=true], .git-pane [role=option][aria-selected=true]") ??
          window.document.querySelector<HTMLElement>(".git-pane .git-filter"))?.focus();
        else if (origin?.kind === "gitChange" && source === gitChangesSide) {
          const list = window.document.getElementById(source + "-git-changes");
          const row = [...(list?.querySelectorAll<HTMLElement>("[data-change-id]") ?? [])]
            .find((option) => option.dataset.changeId === origin.row);
          if (row) row.focus({ preventScroll: true });
          else focus(source);
        } else focus(source);
      });
    }
  }

  const workspaceKeys = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (modal || helpTopic || event.defaultPrevented || event.isComposing || isTerminalInput(event.target)) return;
    if (event.target instanceof Element && event.target.closest("dialog[open]")) return;
    const shortcut = eventShortcut(event);
    if (event.getModifierState("AltGraph") && /^Digit[0-9]$/.test(event.code)) return;
    const settingsMatch = bindingMatches(shortcuts.settings, shortcut) ||
      (shortcuts.settings.includes(commands.settings.key) && event.code === "KeyS" &&
        !event.getModifierState("AltGraph") && eventShortcut(event, "S") === commands.settings.key);
    if (settingsMatch) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) openSettings();
      return;
    }
    const element = event.target instanceof HTMLElement ? event.target : null;
    if (element?.closest("[role=menu], .inline-rename")) return;
    if (bindingMatches(shortcuts.reopenClosedDocument, shortcut)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) reopenClosedDocument();
      return;
    }
    if (activeDocument === null && shortcut) {
      const command = commandNames.find((name) => name !== "settings" && commandScope(name) === "main" && bindingMatches(shortcuts[name], shortcut));
      const sourceSide = command === "leftLocations" ? "left" : command === "rightLocations" ? "right" : null;
      const bookmark = command && folderGroupCommand(command);
      const inField = element?.closest("input, select, textarea, [contenteditable]");
      const inSources = element?.closest(".location-popup");
      const openBookmark = bookmark && !bookmark.add && !panelsHidden && !inSources &&
        (!inField || !!inField.closest(".git-pane, .environment-pane, .quick-view, .space-analyzer"));
      if (sourceSide || openBookmark) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (sourceSide) toggleSourceMenu(sourceSide);
        else if (openBookmark) {
          const focused = element?.closest<HTMLElement>("[data-pane-side]")?.dataset.paneSide;
          openFolderGroup(focused === "left" || focused === "right" ? focused : active, bookmark.group);
        }
        return;
      }
      if (inSources) return;
    }
    if (!gitView && !environmentActive && bindingMatches(shortcuts.cancelMeasure, shortcut) && activeDocument === null &&
        !panelsHidden && cancelFolderOperation(active)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const direction = bindingMatches(shortcuts.nextDocument, shortcut) ? 1 : bindingMatches(shortcuts.previousDocument, shortcut) ? -1 : 0;
    if (shortcut && direction && documentTabs.local.length) {
      event.preventDefault();
      event.stopPropagation();
      const ids = [null, ...documentTabs.local.map(({ id }) => id)];
      const index = ids.indexOf(activeDocument);
      selectDocument(ids[(index + direction + ids.length) % ids.length]);
      return;
    }
    const noControl = !element?.closest(".app");
    if (noControl && bindingMatches(shortcuts.attributes, shortcut)) return;
    const inTitlebar = element?.closest(".topbar") && !element.closest("select, input");
    const hasModifier = event.ctrlKey || event.altKey || event.metaKey || /^F\d+$/.test(event.key);
    if ((!noControl && (!inTitlebar || !hasModifier)) ||
        !shortcut || !commandNames.some((command) => bindingMatches(shortcuts[command], shortcut))) return;
    const selector = activeDocument !== null ? `[data-document-id="${activeDocument}"] .text-window:not([hidden])` : panelsHidden ? ".terminal-card:not([hidden])" :
      gitView ? ".git-pane" : environmentActive ? "#" + active + "-environment" : recentActive ? `#${active}-recent` : `#${active}-files`;
    const target = document.querySelector(selector);
    if (target && !target.dispatchEvent(new globalThis.KeyboardEvent("keydown", {
      key: event.key, code: event.code, altKey: event.altKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, metaKey: event.metaKey,
      repeat: event.repeat, bubbles: true, cancelable: true,
    }))) {
      event.preventDefault();
      event.stopPropagation();
    }
  });

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => workspaceKeys(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  function openDocument(file: NamedFile, editing: boolean, { position, fromPane, origin, diagnosticLog, bookmarkJump, codeJump }: {
    position?: MarkdownPosition;
    fromPane?: Side;
    origin?: DocumentOrigin;
    diagnosticLog?: true;
    bookmarkJump?: BookmarkJump;
    codeJump?: EditorJump;
  } = {}) {
    const image = !!imageType(file.name);
    const existing = documents.find((item) => item.diagnosticLog === diagnosticLog &&
      (image || item.editing === editing) && sameDocumentFile(item.file, file));
    const id = existing?.id ?? ++nextDocument.current;
    const imageOrigin = image ? fromPane : undefined;
    const imageIndex = imageOrigin ? imagesInPane(imageOrigin, file).findIndex((candidate) => sameDocumentFile(candidate, file)) : undefined;
    const returnTo: DocumentOrigin | undefined = origin?.kind === "gitChange" ? origin : image ? undefined : fromPane ? { kind: "pane", side: fromPane, file } :
      origin?.kind === "document" && origin.id === id ? existing?.returnTo : origin;
    const canEdit = editing && (!image || canEditImage(file));
    if (!existing) {
      setDocuments((current) => [...current, { id, file, editing: canEdit, position, imageOrigin, imageIndex, diagnosticLog, bookmarkJump, codeJump, returnTo }]);
      documentTabs.register(id);
    } else {
      setDocuments((current) => current.map((tab) => tab.id === id
        ? { ...tab, position: bookmarkJump ? undefined : position ?? tab.position,
          bookmarkJump: position || bookmarkJump || image ? bookmarkJump : tab.bookmarkJump, codeJump, returnTo,
          imageOrigin: imageOrigin ?? tab.imageOrigin, imageIndex: imageIndex ?? tab.imageIndex,
          editing: canEdit, viewingDraft: false, imageEditorOpened: image && (tab.imageEditorOpened || tab.editing) }
        : tab));
      selectDocument(id);
    }
  }

  function followCodeTarget(id: number, file: NamedFile, target: EditorTarget, offset: number) {
    if (sameDocumentFile(file, target.file) && target.offset === offset) return;
    const jump = { request: ++codeJumpRequest.current, offset: target.offset };
    setCodeHistory((history) => [...history.slice(-99), { file, offset }]);
    openDocument(target.file, true, { origin: { kind: "document", id }, codeJump: jump });
  }

  function navigateCodeBack() {
    const previous = codeHistory.at(-1);
    if (!previous) return;
    const jump = { request: ++codeJumpRequest.current, offset: previous.offset };
    setCodeHistory((history) => history.slice(0, -1));
    const tab = documents.find((item) => item.editing && sameDocumentFile(item.file, previous.file));
    if (tab) {
      setDocuments((items) => items.map((item) => item.id === tab.id ? { ...item, codeJump: jump } : item));
      selectDocument(tab.id);
    } else {
      openDocument(previous.file, true, { codeJump: jump });
    }
  }

  function updateFileBookmark(bookmark: FileBookmark, change: (current: FileBookmark) => FileBookmark | null) {
    const key = fileBookmarkKey(bookmark);
    if ("line" in bookmark && activeDocument !== null && activeBookmarkDraft &&
      bookmarkKey(bookmark.path) === bookmarkKey(activeBookmarkDraft.path)) {
      updateBookmarkDraft(activeDocument, activeBookmarkDraft.path, (lines) => lines.flatMap((item) => {
        if (fileBookmarkKey(item) !== key) return [item];
        const next = change(item);
        return next && "line" in next ? [next] : [];
      }));
      return;
    }
    setFileBookmarks((items) => items.flatMap((item) => {
      if (fileBookmarkKey(item) !== key) return [item];
      const next = change(item);
      return next ? [next] : [];
    }));
  }

  function updateBookmarkDraft(id: number, path: string, change: (lines: readonly LineFileBookmark[]) => LineFileBookmark[]) {
    setBookmarkDrafts((drafts) => ({ ...drafts, [id]: { path, lines: change(drafts[id]?.lines ?? bookmarksForFile(fileBookmarks, path)) } }));
  }

  function clearBookmarkDraft(id: number) {
    setBookmarkDrafts((drafts) => {
      if (!drafts[id]) return drafts;
      const remaining = { ...drafts };
      delete remaining[id];
      return remaining;
    });
  }

  function addFileBookmark(bookmark: FileBookmark) {
    const key = fileBookmarkKey(bookmark);
    setFileBookmarks((items) => items.some((item) => fileBookmarkKey(item) === key) ? items : [...items, bookmark]);
  }

  function showFileBookmarks() {
    setFileBookmarksOpen(true);
    if (fileBookmarksOpen) {
      const window = document.querySelector('dialog[data-help-topic="fileBookmarks"]');
      (window?.querySelector<HTMLElement>('[role="listbox"]') ?? window?.querySelector("button"))?.focus();
    }
  }

  async function openFileBookmark(bookmark: FileBookmark) {
    const file = bookmarkFile(bookmark.path);
    if (!file) return;
    const request = ++bookmarkRequest.current;
    const bookmarkJump = "anchor" in bookmark ? { anchor: bookmark.anchor, request }
      : { line: bookmark.line, fingerprint: bookmark.fingerprint, request };
    const editor = documents.find((tab) => tab.id === activeDocument && tab.editing && !tab.viewingDraft && sameDocumentFile(tab.file, file));
    if (editor && "line" in bookmark) {
      setDocuments((tabs) => tabs.map((tab) => tab.id === editor.id ? { ...tab, bookmarkJump } : tab));
      return;
    }
    if (file.place.kind === "extension" && file.extension) {
      try {
        const place = await connectExtension(file.place);
        const node = await extensionApi.stat(place.session, file.extension.reference);
        if (bookmarkRequest.current !== request) return;
        const opened = documentForItem({ place, entry: extensionEntry(node) });
        if (!opened) throw new Error("Choose a readable file from the extension source.");
        openDocument(opened, false, { bookmarkJump });
      } catch (error) {
        if (bookmarkRequest.current === request) setStatus({ text: describeError(error), error: true });
      }
      return;
    }
    openDocument(file, false, { bookmarkJump });
  }

  function followMarkdownLink(id: number, from: NamedFile, file: NamedFile, position: MarkdownPosition, scrollTop: number) {
    setDocuments((current) => current.map((tab) => tab.id !== id || tab.file !== from ? tab : {
      ...tab, file, position, bookmarkJump: undefined, forward: [],
      back: [...(tab.back ?? []), { file: from, position: { scrollTop } }],
    }));
  }

  function navigateMarkdown(id: number, direction: "back" | "forward", scrollTop: number) {
    const opposite = direction === "back" ? "forward" : "back";
    setDocuments((current) => current.map((tab) => {
      const history = tab[direction];
      const target = history?.at(-1);
      if (tab.id !== id || !history || !target) return tab;
      return {
        ...tab, ...target, bookmarkJump: undefined,
        [direction]: history.slice(0, -1),
        [opposite]: [...(tab[opposite] ?? []), { file: tab.file, position: { scrollTop } }],
      };
    }));
  }

  function closeDocument(id: number) {
    closeDocuments([id], true);
  }

  function closeDocuments(ids: number[], remember = false) {
    const removing = new Set(ids);
    const removed = latestDocuments.current.filter(({ id }) => removing.has(id));
    if (!removed.length) return;
    const remaining = latestDocuments.current.filter(({ id }) => !removing.has(id));
    const activeTab = removed.find(({ id }) => id === currentDocumentId.current);
    let neighbor: number | undefined;
    for (const { id, file, editing, viewingDraft, diagnosticLog } of removed) {
      if (remember) closedDocuments.current.push({ file, editing: editing && !viewingDraft, diagnosticLog });
      const next = documentTabs.remove(id);
      if (id === activeTab?.id) neighbor = next;
      clearBookmarkDraft(id);
      setDocumentDirty(id, false);
    }
    latestDocuments.current = remaining;
    setDocuments((current) => current.filter(({ id }) => !removing.has(id)));
    if (activeTab) {
      const { returnTo } = activeTab;
      if (returnTo?.kind === "document" && remaining.some((tab) => tab.id === returnTo.id)) selectDocument(returnTo.id);
      else if (neighbor !== undefined && remaining.some(({ id }) => id === neighbor)) selectDocument(neighbor);
      else selectDocument(null, returnTo?.kind !== "document" ? returnTo : undefined);
    }
  }

  function closeDeletedDocuments(matches: (file: NamedFile) => boolean) {
    closeDocuments(latestDocuments.current.filter(({ file }) => matches(file)).map(({ id }) => id));
  }

  async function closeMissingDeletionTargets(deletion: Deletion) {
    const roots = deletion.relativePaths ?? deletion.names.map((name) => [name]);
    const candidates = latestDocuments.current.filter(({ file }) => roots.some((segments) =>
      localRemovalContains(deletion.directory, segments, file)));
    const removed = await Promise.all(candidates.map(async ({ id, file }) => {
      if (file.place.kind !== "local") return null;
      const present = await api.localDocumentPresent(file.place.path, file.name).catch(() => undefined);
      return present === false ? { id, file } : null;
    }));
    closeDocuments(latestDocuments.current.filter(({ id, file }) =>
      removed.some((tab) => tab?.id === id && sameDocumentFile(file, tab.file))).map(({ id }) => id));
  }

  function followSavedCopy(id: number, source: NamedFile, path: string) {
    const separator = Math.max(path.lastIndexOf("/"), windowsClient ? path.lastIndexOf("\\") : -1);
    const root = separator === 0 || windowsClient && /^[A-Za-z]:$/.test(path.slice(0, separator));
    const destination = { place: localPath(path.slice(0, root ? separator + 1 : separator)), name: path.slice(separator + 1) };
    setDocumentDirty(id, false);
    clearBookmarkDraft(id);
    setDocuments((current) => current.map((tab) => tab.id === id && sameDocumentFile(tab.file, source)
      ? { ...tab, file: destination, missingFromDisk: false, position: undefined, bookmarkJump: undefined, codeJump: undefined }
      : tab));
    fileLocationsChanged();
  }

  const observedDocument = useEffectEvent((id: number, directory: string, name: string, present: boolean) => {
    const tab = latestDocuments.current.find((tab) => tab.id === id);
    if (!tab || tab.file.place.kind !== "local" || tab.file.place.path !== directory || tab.file.name !== name) return;
    if (!present && !tab.missingFromDisk && !dirtyDocuments.current.has(id)) closeDocuments([id]);
    else if (Boolean(tab.missingFromDisk) === present) {
      setDocuments((current) => current.map((tab) => tab.id === id ? { ...tab, missingFromDisk: !present } : tab));
    }
  });
  const localDocumentPaths = JSON.stringify(documents.flatMap(({ id, file }) => file.place.kind === "local" && !smbHost(file.place)
    ? [[id, file.place.path, file.name]] : []));
  useEffect(() => {
    const groups = new Map<string, { id: number; name: string }[]>();
    for (const [id, directory, name] of JSON.parse(localDocumentPaths) as [number, string, string][]) {
      if (!groups.has(directory)) groups.set(directory, []);
      groups.get(directory)!.push({ id, name });
    }
    const stop = [...groups].map(([directory, files]) => {
      let mounted = true;
      let generation = 0;
      let timer: number | undefined;
      let poll: number | undefined;
      function schedule() {
        const current = ++generation;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          for (const { id, name } of files) {
            void api.localDocumentPresent(directory, name).then((present) => {
              if (mounted && generation === current && typeof present === "boolean") {
                observedDocument(id, directory, name, present);
              }
            }).catch(() => {});
          }
        }, 175);
      }
      const watch = watchDirectory(directory, schedule);
      void watch.ready.then(schedule, () => {
        if (!mounted) return;
        schedule();
        poll = window.setInterval(schedule, 2000);
      });
      return () => {
        mounted = false;
        window.clearTimeout(timer);
        window.clearInterval(poll);
        watch.stop();
      };
    });
    return () => stop.forEach((stop) => stop());
  }, [localDocumentPaths]);

  function reopenClosedDocument() {
    const closed = closedDocuments.current.pop();
    if (!closed) return;
    const { file, editing, diagnosticLog } = closed;
    const editable = imageType(file.name) ? canEditImage(file) : writableTextPlace(file.place, file.extension);
    openDocument(file, editing && editable, { diagnosticLog });
  }

  async function openErrorLog() {
    try {
      const path = await api.errorLog();
      if (!path) {
        setStatus({ text: "No errors have been logged yet." });
        return;
      }
      const end = Math.max(path.lastIndexOf("/"), windowsClient ? path.lastIndexOf("\\") : -1);
      openDocument({ place: { kind: "local", path: path.slice(0, end), parent: null }, name: path.slice(end + 1) },
        false, { diagnosticLog: true });
      setStatus({ text: "Ready" });
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
    }
  }

  function documentKeys(event: KeyboardEvent) {
    if (event.key === "Escape" && drag.current?.moving) {
      event.preventDefault();
      event.stopPropagation();
      stopDrag();
      return;
    }
    if (modal || helpTopic || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if ((event.target as HTMLElement).closest("dialog[open]")) return;
    const shortcut = eventShortcut(event);
    if (!shortcut) return;
    const resize = bindingMatches(shortcuts.expandTerminal, shortcut) ? 1 : bindingMatches(shortcuts.collapseTerminal, shortcut) ? -1 : 0;
    if (resize && activeDocument === null) {
      event.preventDefault();
      event.stopPropagation();
      resizeTerminal(resize);
      return;
    }
    if (isTerminalInput(event.target)) {
      // Only terminal layout shortcuts need to intercept keys before xterm processes them.
      const toggle = bindingMatches(shortcuts.toggleTerminal, shortcut);
      if (bindingMatches(shortcuts.commandHistory, shortcut)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) setModal({ kind: "commandHistory" });
        return;
      }
      if (toggle || bindingMatches(shortcuts.terminal, shortcut)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          if (toggle) toggleTerminal();
          else perform("terminal");
        }
      }
      return;
    }
    if (bindingMatches(shortcuts.menu, shortcut) || bindingMatches(shortcuts.menuAlternate, shortcut)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) perform("menu");
    }
  }

  function routeLocation(side: Side, place: Place, listing: Listing, reveal?: string) {
    showProcesses(side, false);
    cancelScan(side);
    invalidateListing(side);
    delete failedFtp.current[side];
    delete failedRemote.current[side];
    const previous = connected.current[side];
    if (previous && !sameConnection(previous, place) && !sameConnection(connected.current[opposite(side)], previous)) {
      if (previous.kind === "ssh") dropTerminal("ssh:" + previous.id);
    }
    connected.current[side] = place.kind === "server" || isFileServer(place) ? place : null;
    if (isFileServer(place)) {
      registerDirectorySession(place);
      cacheDirectory(place, place, listing);
    }
    rememberRecentLocation(place);
    setActive(side);
    updatePane(side, (pane) => {
      if (place.kind === "smbRoot" && pane.place?.kind === "smbRoot" && pane.place.path === place.path) {
        return applyListing(pane, place, listing, "refresh");
      }
      const history = pane.history.slice(0, pane.position + 1).filter((location) => location.kind === "local" || location.kind === "collection");
      const opened = applyListing({ ...pane, history, position: history.length - 1 }, place, listing, "push");
      const revealed = reveal === undefined ? undefined : listing.entries.find((entry) => entry.name === reveal);
      return revealed ? { ...opened, selected: revealed.name, revealedHidden: revealed.hidden ? revealed.name : undefined, marked: [], filter: "" } : opened;
    });
  }

  const resolveSpacePlace = useCallback((place: SpacePlace): SpacePlace => {
    if (place.kind !== "server" && !isFileServer(place)) return place;
    const connections = Object.values(connected.current);
    if (connections.some((connection) => sameConnection(connection, place))) return place;
    const shared = connections.find((connection) => connection?.kind === place.kind &&
      (connection.kind === "server" ? place.kind === "server" && connection.origin === place.origin && connection.share === place.share
        : isFileServer(place) && connection.profileId === place.profileId));
    return shared ? { ...place, id: shared.id } : place;
  }, []);

  function diskTarget(side: Side) {
    return analysisPanes[side]?.location.place ?? treeFolder(side) ?? panes[side].place;
  }

  function currentDiskTarget(side: Side) {
    const open = diskPanes[side];
    return open ? diskTarget(opposite(side)) ?? open : null;
  }

  function toggleDiskInformation(side: Side) {
    if (diskSide) {
      closeDiskInformation(diskSide);
      return;
    }
    const target = diskTarget(side);
    if (!target || !canSelectPanelMode(side, true)) return;
    setDiskPanes((current) => ({ ...current, [opposite(side)]: target }));
  }

  function closeDiskInformation(side: Side) {
    setDiskPanes((current) => ({ ...current, [side]: null }));
    if (active === side) requestAnimationFrame(() => focus(side));
  }

  function openSpaceAnalyzer(side: Side, place: SpacePlace, moveFocus = true, defaultView: SpaceAnalyzerView = "tree") {
    if (pendingListings.current[side]) invalidateListing(side);
    setQuickViewSource(null);
    if (diskPanes[side]) setDiskPanes((current) => ({ ...current, [side]: null }));
    const next = { id: ++nextAnalysis.current, root: place, location: { place }, navigation: { segments: [], focus: moveFocus },
      initialView: preferences.spaceAnalyzerView ?? defaultView };
    setAnalysisPanes((current) => ({ ...current, [side]: next }));
    if (moveFocus) setActive(side);
  }

  function closeSpaceAnalyzer(side: Side) {
    setAnalysisPanes((current) => ({ ...current, [side]: null }));
    setActive(side);
    requestAnimationFrame(() => focus(side));
  }

  function navigateAnalysis(side: Side, place: SpacePlace, focusTree: boolean) {
    const current = analysisPanes[side];
    const segments = current ? spaceRelativePath(current.root, place) : null;
    if (!current || !segments) {
      openSpaceAnalyzer(side, place, focusTree);
      return;
    }
    setAnalysisPanes((panes) => panes[side]?.id !== current.id ? panes : ({
      ...panes, [side]: { ...current, location: { place }, navigation: { segments, focus: focusTree, revealTree: focusTree } },
    }));
  }

  function selectAnalysisLocation(side: Side, id: number, location: AnalysisPane["location"]) {
    setAnalysisPanes((panes) => {
      const current = panes[side];
      if (!current || current.id !== id) return panes;
      const sameFolder = location.place.kind === "googleDrive"
        ? spaceRelativePath(current.location.place, location.place)?.length === 0
        : placePath(current.location.place) === placePath(location.place);
      if (current.location.reveal === location.reveal && sameFolder) return panes;
      return { ...panes, [side]: { ...current, location } };
    });
  }

  function closeGitView() {
    if (!gitView) return;
    const { source } = gitView;
    setGitView(null);
    setActive(source);
    requestAnimationFrame(() => focus(source));
  }

  function gitChangesPath(side: Side, row?: Entry | null) {
    const state = panes[side];
    if (!panesAvailable || paneCovered(side) || processPanels[side] || state.loading || state.search) return null;
    if (state.place?.kind === "collection") {
      const item = (row === undefined ? entries[side][paneCursorIndex(state, entries[side])] : row)?.collection;
      if (item?.kind !== "reference" || !item.directory || item.origin.kind !== "local") return null;
      const parent = localPath(item.origin.path);
      if (smbHost(parent) || /^smb:\/\//i.test(parent.path)) return null;
      return placePath(childPlace(parent, item.originalName ?? item.name));
    }
    const place = treeFolder(side) ?? state.place;
    return place?.kind === "local" && !smbHost(place) && !place.smb ? place.path : null;
  }

  function openGitChanges(side: Side, row?: Entry | null) {
    const path = gitChangesPath(side, row);
    if (!path) return;
    setFileMenu(null);
    setGitChanges({ source: side, path });
    setActive(opposite(side));
  }

  function closeGitChanges() {
    if (!gitChanges) return;
    const { source } = gitChanges;
    setGitChanges(null);
    setActive(source);
    requestAnimationFrame(() => focus(source));
  }

  function openGitView(side: Side, path: string, file?: GitFileLaunch) {
    for (const side of ["left", "right"] as const) {
      if (pendingListings.current[side] && !panes[side].loading) invalidateListing(side);
    }
    setQuickViewSource(null);
    setGitChanges(null);
    setActive(side);
    setGitView({ side, source: side, path, file });
  }

  function showEnvironment(side: Side, mode: EnvironmentMode | null) {
    if (mode && !environmentPanels[side] && pendingListings.current[side] && !cancelLoading(side)) {
      invalidateListing(side);
    }
    if (!mode || quickViewSource !== side || !environmentPanels[side]) setQuickViewSource(null);
    if (mode) {
      setRecentPanes((current) => ({ ...current, [side]: false }));
    }
    setEnvironmentPanels((panels) => ({ ...panels, [side]: mode }));
    setActive(side);
    if (!mode) focusRevealedSide(side);
  }

  async function confirmEnvironmentDeletion(scope: "user" | "system", name: string, target: string) {
    try {
      const expected = await api.environmentValue(scope, name);
      if (!expected || expected.source !== target) {
        setStatus({ text: t("The variable is no longer available."), error: true });
        return;
      }
      setModal((current) => current ?? { kind: "delete", names: [expected.name], path: target, environment: { scope, expected } });
    } catch (error) {
      setStatus({ text: errorText(describeError(error)), error: true });
    }
  }

  function environmentTransferTarget(side: Side): EnvironmentTransferTarget | null {
    const mode = environmentPanels[side];
    if (mode) return writableEnvironmentScope(mode) ? { kind: "scope", scope: mode } : null;
    const pane = panes[side];
    const place = treeFolder(side) ?? pane.place;
    return !paneCovered(side) && !processPanels[side] && !pane.loading && !pane.search && place?.kind === "local" && !smbHost(place)
      ? { kind: "folder", directory: place.path } : null;
  }

  function openEnvironmentTransfer(transfer: EnvironmentTransfer) {
    setModal((current) => current ?? { kind: "environmentTransfer", transfer });
  }

  function environmentTransferChanged(transfer: EnvironmentTransfer) {
    setEnvironmentRevision((revision) => revision + 1);
    const directory = transfer.target.kind === "folder" ? transfer.target.directory :
      transfer.source.kind === "file" ? transfer.source.directory : undefined;
    if (!directory) return;
    fileLocationsChanged();
    for (const side of ["left", "right"] as const) {
      const place = panes[side].place;
      if (!paneCovered(side) && place?.kind === "local" && place.path === directory) refresh(side);
    }
  }

  async function revealSpace(side: Side, place: SpacePlace, reveal?: string) {
    const target = opposite(side);
    if (place.kind !== "server" && !isFileServer(place) || sameConnection(connected.current[target], place)) {
      if (processPanels[target]) showProcesses(target, false);
      if (!await load(target, place, "push", reveal)) throw new Error(t("Could not open the selected location."));
      revealWorkspaceSide(target);
      requestAnimationFrame(() => focus(target));
      return;
    }
    const { ticket, signal } = beginListing(target);
    try {
      const result = await waitForListing(readPlace(place, undefined, undefined, signal), signal);
      if (!result || ticket !== request.current[target]) return;
      if (reveal !== undefined && !result.listing.entries.some((entry) => entry.name === reveal)) {
        throw new Error(t("File no longer found: {0}", reveal));
      }
      routeLocation(target, result.place, result.listing, reveal);
    } finally {
      if (ticket === request.current[target]) delete pendingListings.current[target];
    }
  }

  async function revealProcessExecutable(side: Side, path: string) {
    const split = Math.max(path.lastIndexOf("/"), windowsClient ? path.lastIndexOf("\\") : -1);
    if (split < 0 || split + 1 === path.length) throw new Error(t("The process executable path is unavailable."));
    await revealSpace(side, localPath(path.slice(0, split + 1)), path.slice(split + 1));
  }

  function localArchivePath(item: ReturnType<typeof paneItem> | undefined) {
    return item?.place.kind === "local" && !item.entry.directory && !item.entry.link && isArchiveName(item.entry.name)
      ? placePath(childPlace(item.place, item.entry.name)) : undefined;
  }

  function browseLocalArchive(side: Side, path: string) {
    if (panes[side].loading) return;
    focus(side);
    void openArchive(side, path).catch((error: unknown) => {
      const text = describeError(error);
      if (text === passwordError) setModal({ kind: "archivePassword", side, path });
      else setStatus({ text, error: true });
    });
  }

  function open(side: Side, entry: Entry, runRemote = true, original?: NonNullable<ReturnType<typeof paneItem>>) {
    if (entry.name === "..") { parentAction(side)?.(); return; }
    const pane = panes[side];
    if (pane.loading) return;
    if (!original && pane.place?.kind === "collection" && entry.collection) {
      if (entry.collection.kind === "folder") {
        void load(side, { kind: "collection", folders: [...pane.place.folders, { id: entry.collection.id, name: entry.collection.name }] });
      } else void openCollectionOriginal(side, entry.collection, "open");
      return;
    }
    if (pane.place?.kind === "connections" && entry.connection) {
      void openSavedConnection(side, entry.connection);
      return;
    }
    if (pane.place?.kind === "smbRoot" && entry.directory) {
      void load(side, childPlace(pane.place, entry.name));
      return;
    }
    const item = original ?? paneItem(pane, entry);
    if (!item) return;
    const { place, entry: file } = item;
    if (runRemote && !file.directory && /\.sh$/i.test(file.name) && (place.kind === "ssh" || remoteScriptSource(place))) {
      void openRemoteScript(side, place, file.name);
      return;
    }
    if (place.kind === "googleDrive") {
      const item = file.googleDrive;
      if (!item) return;
      if (item.directory) {
        if (entry.tree) toggleTreeBranch(side, entry);
        else void load(side, { ...place, folders: [...place.folders, { id: item.id, name: item.name }] });
      } else if (item.webViewLink) {
        openGoogleDriveLink(item.webViewLink);
      } else {
        setStatus({ text: "Copy the remote file to a local folder to open it." });
      }
      return;
    }
    if (place.kind === "extension") {
      const node = file.extension;
      if (!node) return;
      const viewer = place.viewers?.find(({ nodeKind, mimeType }) => (!nodeKind || nodeKind === node.kind) &&
        (!mimeType || mimeType === node.mimeType || mimeType.endsWith("*") && node.mimeType?.startsWith(mimeType.slice(0, -1))));
      if (viewer) {
        void extensionApi.openViewer(place.session, viewer.id, node.reference).catch((error: unknown) =>
          setStatus({ text: describeError(error), error: true }));
      } else if (node.kind === "folder") {
        void load(side, { ...place, folders: [...place.folders, { id: node.reference, name: node.name }] });
      } else if (node.capabilities.includes("read")) {
        openDocument({ place, name: node.name, extension: node }, false, { fromPane: side });
      }
      return;
    }
    if (file.directory) {
      if (entry.tree && !file.link) { toggleTreeBranch(side, entry); return; }
      void load(side, childPlace(place, file.name));
    } else if (place.kind === "ssh" && !file.link && isArchiveName(file.name)) {
      void openSshArchive(side, { folder: place, name: file.name });
    } else if ((isFileServer(place) || place.kind === "archive" ||
        place.kind === "kswitcher" && place.capabilities?.revisionRead) && !file.link) {
      openDocument({ place, name: file.name }, false, { fromPane: side });
    } else if (place.kind === "local") {
      const archivePath = localArchivePath(item);
      if (archivePath) browseLocalArchive(side, archivePath);
      else if (smbHost(place)) {
        void api.operate(place.path, { kind: "open", name: file.name }).catch((error: unknown) =>
          setStatus({ text: describeError(error), error: true }));
      } else void fileOpens.openFile(side, place, file.name);
    } else {
      setStatus({ text: "Copy the remote file to a local folder to open it." });
    }
  }

  async function openScript(side: Side, row: Entry, directory: Extract<Place, { kind: "local" }>, name: string) {
    const ticket = ++scriptOpenRequest.current;
    const { place, selected } = panes[side];
    const executable = await api.executableShellScript(directory.path, name).catch(() => false);
    const current = workspaceState.current;
    if (scriptOpenRequest.current !== ticket || current.active !== side || current.modal || current.gitView ||
        current.panes[side].place !== place || current.panes[side].selected !== selected || current.panes[side].loading) return;
    if (!executable) {
      open(side, row, false);
      return;
    }
    const session = openTerminal(true, directory);
    if (!session) return;
    setFileOpensVisible(false);
    if (!terminalVisible) setTerminalShare(terminalHeight);
    queueTerminalCommand(session, shellScriptCommand(name), directory.path);
    focusTerminalInput();
  }

  function runRemoteScript(place: SshPlace, name: string) {
    const session = openTerminal(true, place);
    if (!session) return;
    setFileOpensVisible(false);
    if (!terminalVisible) setTerminalShare(terminalHeight);
    queueTerminalCommand(session, remoteShellScriptCommand(name,
      t("Cannot run {0}. Check that it exists and is executable on the SSH host.", name)), placePath(place));
    focusTerminalInput();
  }

  async function openRemoteScript(side: Side, place: FilePlace, name: string, configured?: RemoteScriptRoute,
    approvals: readonly SshHostVerification[] = []) {
    const panel = latest.current[side].place;
    const collectionKey = panel?.kind === "collection" ? placeKey(panel) : undefined;
    const attached = attachedTerminals[side];
    function attach(sourceKey: string, directory: SshPlace) {
      if (attached && attached.place.id !== directory.id) dropTerminal("ssh:" + attached.place.id);
      setAttachedTerminals((current) => ({ ...current, [side]: { sourceKey, place: directory } }));
    }
    if (place.kind === "ssh") {
      if (collectionKey) attach(collectionKey, place);
      runRemoteScript(place, name);
      return;
    }
    const source = remoteScriptSource(place);
    if (!source) return;
    const sourceKey = collectionKey ?? source.key;
    const route = configured ?? preferences.remoteScriptRoutes[source.key];
    const segments = route && remoteScriptDirectory(source, route);
    const configure = { kind: "remoteScript", side, place, name } as const;
    if (!route || !segments) {
      setModal(configure);
      return;
    }
    if (attached?.sourceKey === sourceKey && attached.place.profileId === route.profileId) {
      const directory = { ...attached.place, segments };
      if (configured) setPreferences((current) => ({ ...current,
        remoteScriptRoutes: { ...current.remoteScriptRoutes, [source.key]: route } }));
      attach(sourceKey, directory);
      runRemoteScript(directory, name);
      return;
    }
    const ticket = ++scriptOpenRequest.current;
    const root = latest.current[side].place;
    const stillCurrent = () => scriptOpenRequest.current === ticket && workspaceState.current.active === side &&
      latest.current[side].place === root && !workspaceState.current.modal && !workspaceState.current.gitView;
    try {
      const result = await api.connectSsh(route.profileId, approvals);
      if (!stillCurrent()) {
        if (result.kind === "connected") disconnect({ kind: "ssh", id: result.id });
        return;
      }
      if (result.kind === "verifyHost") {
        setModal({ kind: "verifyRemoteScript", side, place, name, route, approvals, verification: result.verification });
        return;
      }
      const directory: SshPlace = { kind: "ssh", profileId: route.profileId, id: result.id,
        address: result.address, origin: result.origin, segments, environment: result.environment };
      setPreferences((current) => ({ ...current, remoteScriptRoutes: { ...current.remoteScriptRoutes, [source.key]: route } }));
      attach(sourceKey, directory);
      runRemoteScript(directory, name);
    } catch (error) {
      if (!stillCurrent()) return;
      setStatus({ text: t("Could not connect to the remote terminal. {0}", errorText(describeError(error))), error: true });
      setModal(configure);
    }
  }

  function openGoogleDriveLink(link: string) {
    void api.openWebLink(link).catch((failure: unknown) => setStatus({ text: describeError(failure), error: true }));
  }

  async function reconnectGoogleDrive(side: Side) {
    const place = latest.current[side].place;
    if (place?.kind !== "googleDrive") return;
    try {
      const profile = (await api.googleDriveProfiles()).find(({ id }) => id === place.id);
      if (profile && latest.current[side].place === place) editConnection(side, "googleDrive", { ...profile, kind: "googleDrive" });
    } catch (failure) {
      setStatus({ text: describeError(failure), error: true });
    }
  }

  function openConnections(side: Side, source: ConnectionSource) {
    if (source === "remote") {
      const previous = document.activeElement;
      revealWorkspaceSide(side);
      setPanelsHidden(false);
      setActive(side);
      setSourceMenu({ side, returnFocus: previous instanceof HTMLElement ? previous : null, remote: true });
      return;
    }
    const { place, addressTrail } = panes[side];
    const from = place?.kind === "connections" ? place.from : isFileLocation(place) ? place : null;
    showProcesses(side, false);
    if (place?.kind === "connections" && place.source === source) refresh(side);
    else {
      const descendant = previousPath(place, addressTrail).at(-1);
      const trail = from && place?.kind !== "connections" && connectionSource(from) === source
        ? isFileLocation(descendant) ? descendant : from : undefined;
      void load(side, { kind: "connections", source, from, trail });
    }
  }

  function editConnection(side: Side, source: ConnectionSource, profile?: SavedConnection) {
    if (panes[side].loading) return;
    setModal({ kind: "connectionEditor", side, source, profile });
  }

  function connectionDialogsClosed(side: Side) {
    activeModal.current = null;
    setModal(null);
    requestAnimationFrame(() => focus(side));
  }

  function reloadConnectionLists(side: Side, selected?: { kind: SavedConnection["kind"]; id: string }) {
    connectionDialogsClosed(side);
    for (const shown of ["left", "right"] as const) {
      const { place, loading } = latest.current[shown];
      if (place?.kind !== "connections" || loading && place.source !== "googleDrive") continue;
      void load(shown, place, "refresh").then((loaded) => {
        if (!loaded || shown !== side || !selected) return;
        updatePane(shown, (pane) => {
          if (pane.place !== place) return pane;
          const entry = pane.entries.find(({ connection }) => connection?.kind === selected.kind && connection.id === selected.id);
          return entry ? { ...pane, selected: entry.name, filter: "" } : pane;
        });
      });
    }
  }

  async function openSavedConnection(side: Side, profile: SavedConnectionTarget, options: ConnectionOpenOptions = {}) {
    if (profile.kind === "googleDrive") {
      if (profile.signInNeeded) editConnection(side, "googleDrive", profile);
      else await load(side, { kind: "googleDrive", id: profile.id, address: profile.label, email: profile.email, folders: [] });
      return;
    }
    const { approvals = [], segments, fromRecent } = options;
    const remembered = segments === undefined && "host" in profile ? rememberedDirectory(profile) : undefined;
    const { ticket, signal } = beginListing(side);
    updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: profile.label, error: "" }));
    function complete(place: Place, listing: Listing, unavailable?: string[]) {
      if (request.current[side] !== ticket) {
        if (place.kind === "server" || isFileServer(place)) disconnect(place);
        return false;
      }
      routeLocation(side, place, listing);
      if (unavailable?.length && isFileServer(place)) {
        setStatus({ text: t("Could not open {0}. Opened {1} instead.", unavailable.join(", "), placePath(place)) });
      }
      if (fromRecent) closeRecent(side, false);
      else requestAnimationFrame(() => focus(side));
      return true;
    }
    try {
      switch (profile.kind) {
        case "ftp": {
          const { place, listing, unavailableFolders } = await connectFtpLocation(profile.id, segments, remembered, signal);
          complete(place, listing, unavailableFolders);
          break;
        }
        case "ssh": {
          const result = await api.connectSsh(profile.id, approvals, segments, remembered, signal);
          if (result.kind === "verifyHost") {
            if (request.current[side] !== ticket) break;
            if (activeModal.current) throw new Error(t("Open this connection again to verify its host key."));
            const verification = { kind: "verifyConnection", side, profile, verification: result.verification, options } as const;
            activeModal.current = verification;
            setModal(verification);
          } else {
            const { id, address, origin, segments, listing, directories, environment, unavailableFolders } = result;
            complete({ kind: "ssh", profileId: profile.id, id, address, origin, segments, directories, environment }, listing, unavailableFolders);
          }
          break;
        }
        case "smb": {
          const result = await api.connectSmb(profile.path, null, false);
          if (request.current[side] !== ticket) break;
          if (result.kind === "credentials_required") {
            if (activeModal.current) throw new SmbCredentialsRequired();
            const credentials = { kind: "smb", side, navigation: { path: profile.path, complete } } as const;
            activeModal.current = credentials;
            setModal(credentials);
          } else {
            const { place, listing } = smbLocation(result);
            if (complete(place, listing) && result.warning) {
              setStatus({ text: t("Could not save SMB credentials. {0}", result.warning), error: true });
            }
          }
          break;
        }
        case "server": {
          const { listing, ...connected } = await api.connectSavedServer(profile.credential, segments ?? []);
          complete({ kind: "server", ...connected, segments: segments ?? [], profileId: profile.id }, listing);
          break;
        }
        case "kswitcher": throw new Error(retiredKSwitcherLan);
      }
    } catch (failure) {
      if (request.current[side] === ticket) updatePane(side, (pane) => ({ ...pane, error: describeError(failure) }));
    } finally {
      if (request.current[side] === ticket) {
        delete pendingListings.current[side];
        updatePane(side, (pane) => ({ ...pane, loading: false, loadingPath: undefined }));
      }
    }
  }

  function closeRecent(side: Side, cancelPending = true) {
    if (cancelPending) cancelLoading(side);
    setRecentPanes((current) => ({ ...current, [side]: false }));
    focusRevealedSide(side);
  }

  async function openRecent(side: Side, location: RecentLocation) {
    if (latest.current[side].loading) return;
    if (location.kind === "kswitcher") {
      updatePane(side, (pane) => ({ ...pane, error: retiredKSwitcherLan }));
      return;
    }
    if (location.kind === "smb") {
      const parts = uncParts(location.path);
      const path = parts.length ? "\\\\" + parts.join("\\") : location.path;
      await openSavedConnection(side, { kind: "smb", id: path, label: location.source, path }, { fromRecent: true });
      return;
    }
    if ("path" in location) {
      const place = filesystemPlace(location.path);
      if (await load(side, place)) closeRecent(side, false);
      return;
    }
    if (location.kind === "server") {
      const profile = readRemoteProfiles().find((profile) => profile.kind === "server" && profile.id === location.profileId);
      if (!profile) {
        updatePane(side, (pane) => ({ ...pane, error: t("This saved connection is missing. Add it in the pane sources or remove this recent location.") }));
        return;
      }
      await openSavedConnection(side, profile, { segments: location.segments, fromRecent: true });
    } else {
      await openSavedConnection(side, { kind: location.kind, id: location.profileId, label: location.source },
        { segments: location.segments, fromRecent: true });
    }
  }

  async function editRecentConnection(side: Side, location: RecentLocation) {
    if (!("profileId" in location)) return;
    const source = location.kind === "server" ? "remote" : "netbox";
    const stillOpen = () => document.getElementById(side + "-recent") && !activeModal.current;
    try {
      const entries = await connectionEntries(source);
      const profile = entries.find(({ connection }) => connection?.kind === location.kind && connection.id === location.profileId)?.connection;
      if (!stillOpen()) return;
      if (!profile) {
        updatePane(side, (pane) => ({ ...pane, error: t("This saved connection is missing. Add it in the pane sources or remove this recent location.") }));
      } else editConnection(side, source, profile);
    } catch (error) {
      if (stillOpen()) updatePane(side, (pane) => ({ ...pane, error: describeError(error) }));
    }
  }

  async function openArchive(side: Side, path: string, password?: string, segments: string[] = []) {
    const { ticket, signal } = beginListing(side);
    updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: path }));
    try {
      const { listing: rootListing, ...opened } = await api.openArchive(path, password);
      if (signal.aborted || ticket !== request.current[side]) { await api.closeArchive(opened.id); return; }
      let listing = rootListing;
      try { if (segments.length) listing = await api.listArchive(opened.id, segments); }
      catch (error) { void api.closeArchive(opened.id).catch(() => {}); throw error; }
      if (signal.aborted || ticket !== request.current[side]) { await api.closeArchive(opened.id); return; }
      const place: ArchivePlace = { ...opened, kind: "archive", segments,
        address: opened.writable ? "Archive" : "Read-only archive" };
      updatePane(side, (pane) => applyListing(pane, place, listing, "push"));
    } catch (error) {
      if (!signal.aborted && ticket === request.current[side]) throw error;
    } finally {
      if (ticket === request.current[side]) {
        delete pendingListings.current[side];
        updatePane(side, (pane) => ({ ...pane, loading: false, loadingPath: undefined }));
      }
    }
  }

  async function openSshArchive(side: Side, source: RemoteArchiveSource, prepared?: number, password?: string) {
    const path = documentPath({ place: source.folder, name: source.name });
    const { ticket, signal } = beginListing(side);
    const current = () => ticket === request.current[side] && !signal.aborted;
    const output = new Channel<ArchivePreparation>((archivePreparation) => {
      if (current()) updatePane(side, (pane) => ({ ...pane, archivePreparation }));
    });
    let keep = false;
    updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: path,
      archivePreparation: { bytes: 0, total: null }, error: "" }));
    try {
      prepared ??= await api.prepareSshArchive(source, output, signal);
      if (!current()) return;
      const { listing, id } = await api.openPreparedArchive(prepared, password);
      if (!current()) return;
      const place: ArchivePlace = { kind: "archive", id, path, parent: placePath(source.folder), segments: [],
        address: "Read-only archive", writable: false, canAdd: false, remoteArchive: source };
      keep = true;
      updatePane(side, (pane) => applyListing(pane, place, listing, "push"));
    } catch (error) {
      if (!current()) return;
      const text = describeError(error);
      if (password !== undefined) {
        keep = true;
        throw error;
      }
      if (prepared !== undefined && text === passwordError) {
        keep = true;
        setModal({ kind: "archivePassword", side, path, prepared: { id: prepared, source } });
      } else {
        updatePane(side, (pane) => ({ ...pane, error: text }));
      }
    } finally {
      output.onmessage = () => {};
      if (!keep && prepared !== undefined) void api.closeArchive(prepared).catch(() => {});
      if (ticket === request.current[side]) {
        delete pendingListings.current[side];
        updatePane(side, (pane) => ({ ...pane, loading: false, loadingPath: undefined, archivePreparation: undefined }));
      }
    }
  }

  function parentAction(side: Side) {
    if (processPanels[side]) return () => showProcesses(side, false);
    if (panes[side].search) return () => closeResults(side);
    const place = panes[side].place;
    const target = parentPlace(place);
    if ((place?.kind === "server" || place?.kind === "kswitcher") && !target) return () => openConnections(side, "remote");
    if (place?.kind === "googleDrive" && !target) return () => {
      openConnections(side, "googleDrive");
      focus(side);
    };
    if (!place || !target) return undefined;
    return () => {
      const reveal = place.kind === "googleDrive" ? place.folders.at(-1)?.id : target.kind === "smbRoot" || (place.kind === "archive" && !place.segments.length) ? folderLabel(place) : undefined;
      void load(side, target, "push", reveal, undefined, treeFolder(side) ?? undefined);
      focus(side);
    };
  }

  function currentFolderShortcut(side: Side) {
    const target = panes[side];
    if (panelsHidden || processPanels[side] || target.loading) return;
    if (collectionPanes[side]) {
      const folders = collectionPanes[side];
      const trail = collectionTrail(collectionState.items, folders);
      if (trail.length === folders.length) return { title: "", path: [t("Collections"), ...trail.map(({ name }) => name)].join(" / "),
        location: { kind: "collection", folders } } satisfies FolderShortcut;
      return;
    }
    if (recentPanes[side]) {
      const current = recentSelection.current[side];
      return current ? shortcutFromRecent(current) : undefined;
    }
    if (target.search) {
      const match = target.selected ? target.search.matches.get(target.selected) : undefined;
      if (!match || match.directory.kind === "smbRoot") return;
      return shortcutFromPlace(match.entry.directory ? childPlace(match.directory, match.entry.name) : match.directory);
    }
    return shortcutFromPlace(treeFolder(side) ?? target.place);
  }

  function addFolderShortcut(group: FolderGroup) {
    const entry = currentFolderShortcut(active);
    if (entry) setModal({ kind: "folderShortcuts", side: active, screen: { kind: "edit", group, entry } });
  }

  function openFolderGroup(side: Side, number: FolderGroup) {
    const group = folderShortcuts[number];
    if (!group.length) setStatus({ text: t("No folder shortcuts in group {0}.", number) });
    else if (group.length === 1) void openFolderShortcut(side, group[0]);
    else setModal({ kind: "folderShortcuts", side, screen: { kind: "picker", group: number, selection: 0 } });
  }

  function closeFolderShortcuts(side: Side) {
    activeModal.current = null;
    setModal(null);
    requestAnimationFrame(() => {
      if (!document.activeElement?.closest(".pane")) focus(side);
    });
  }

  async function openFolderShortcut(side: Side, entry: FolderShortcut) {
    if (entry.peer) {
      setStatus({ text: retiredKSwitcherLan, error: true });
      return;
    }
    if (recentPanes[side]) setRecentPanes((current) => ({ ...current, [side]: false }));
    if (paneCovered(side)) {
      revealWorkspaceSide(side);
      focusRevealedSide(side);
    }
    const location = entry.location;
    if (location) {
      if (processPanels[side]) showProcesses(side, false);
      switch (location.kind) {
        case "extension": {
          const ticket = request.current[side];
          try {
            const place = await connectExtension(location);
            if (request.current[side] !== ticket) return;
            await load(side, place);
            focusRevealedSide(side);
          } catch (error) {
            setStatus({ text: describeError(error), error: true });
          }
          return;
        }
        case "smb": await openSavedConnection(side, { kind: "smb", id: location.url, label: entry.path, path: location.url }); return;
        case "lan": await openLanGroupDrive(side, location.peer, location.name, location.segments); return;
        case "collection": {
          if (collectionTrail(collectionState.items, location.folders).length !== location.folders.length) {
            setStatus({ text: t("The saved collection folder is unavailable: {0}", entry.path), error: true });
            return;
          }
          void load(side, collectionListing(collectionState.items, location.folders).place);
          focusRevealedSide(side);
          return;
        }
        case "archive":
          try { await openArchive(side, location.file, undefined, location.segments); }
          catch (failure) {
            const error = describeError(failure);
            if (error === passwordError) setModal({ kind: "archivePassword", side, path: location.file, segments: location.segments });
            else setStatus({ text: t("Could not open {0}. {1}", entry.path, error), error: true });
          }
          return;
        case "googleDrive": {
          const requestBefore = request.current[side];
          try {
            const profile = (await api.googleDriveProfiles()).find(({ id }) => id === location.id);
            if (requestBefore !== request.current[side]) return;
            if (!profile) throw new Error(t("Add this Google Drive account again from the pane sources."));
            if (profile.signInNeeded) {
              setStatus({ text: t(googleDriveSignInRequired), error: true });
              editConnection(side, "googleDrive", { ...profile, kind: "googleDrive" });
            } else await load(side, { kind: "googleDrive", id: profile.id, address: profile.label, email: profile.email, folders: location.folders });
          } catch (failure) {
            if (requestBefore === request.current[side]) {
              setStatus({ text: t("Could not open {0}. {1}", entry.path, describeError(failure)), error: true });
            }
          }
          return;
        }
      }
    }
    if (entry.remote) {
      if (entry.remote.kind === "server" && entry.remote.profileId) {
        const profile = readRemoteProfiles().find(({ id }) => id === entry.remote?.profileId);
        if (profile?.kind === "server") {
          await openSavedConnection(side, profile, { segments: entry.path.split("/").filter(Boolean) });
          return;
        }
      }
      await openNetworkFolderShortcut(side, entry.remote, entry.path);
      return;
    }
    const state = latest.current[side];
    const savedPath = (path: string) => windowsClient ? path.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase() : path;
    if (!state.search && !state.loading && !processPanels[side] && state.place) {
      const current = state.place;
      const matches = current.kind === "local";
      if (matches && savedPath(placePath(current)) === savedPath(entry.path)) {
        focus(side);
        return;
      }
    }
    if (processPanels[side]) showProcesses(side, false);
    else focus(side);
    await load(side, localPath(entry.path), "push", "..");
  }

  async function openNetworkFolderShortcut(side: Side, remote: NonNullable<FolderShortcut["remote"]>, path: string) {
    const segments = path.split("/").filter(Boolean);
    const existing = connected.current[side];
    const matches = (place: NetworkPlace | null) => place?.kind === remote.kind &&
      (place.kind === "server" ? place.share : place.profileId) === remote.id;
    if (processPanels[side]) showProcesses(side, false);
    else focus(side);
    if (existing && matches(existing)) {
      await load(side, { ...existing, segments });
      return;
    }
    if (remote.kind !== "server") {
      await openSavedConnection(side, { kind: remote.kind, id: remote.id, label: remote.name }, { segments });
      return;
    }

    const { ticket, signal } = beginListing(side);
    updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: path, error: "", elevationPath: undefined }));
    try {
      const shared = connected.current[opposite(side)];
      if (shared?.kind !== "server" || !matches(shared)) {
        throw new Error(t("Connect to the Dirlume server at {0} before opening this shortcut.", remote.name));
      }
      const listing = await api.listServer(shared.id, segments);
      if (signal.aborted || ticket !== request.current[side]) return;
      if (!sameConnection(connected.current[opposite(side)], shared)) {
        throw new Error(t("Connect to the Dirlume server at {0} before opening this shortcut.", remote.name));
      }
      routeLocation(side, { ...shared, segments }, listing);
    } catch (error) {
      if (!signal.aborted && ticket === request.current[side]) {
        updatePane(side, (pane) => ({ ...pane, loading: false, loadingPath: undefined, error: describeError(error) }));
      }
    } finally {
      if (ticket === request.current[side]) delete pendingListings.current[side];
    }
  }

  function history(side: Side, offset: number) {
    if (processPanels[side]) {
      showProcesses(side, false);
      return;
    }
    const pane = panes[side];
    if (pane.search && offset < 0) {
      closeResults(side);
      return;
    }
    const position = pane.position + offset;
    const place = pane.history[position];
    if (place) void load(side, place, position);
  }

  function showProcesses(side: Side, visible: boolean, path?: string) {
    if (visible) cancelFolderOperation(side);
    setProcessPanels((panels) => ({ ...panels, [side]: visible ? { path } : null }));
    requestAnimationFrame(() => focus(side));
  }

  function showLockingProcesses(side: Side, item: ReturnType<typeof paneItem>) {
    if (previewSide || showingAnalysis || environmentPanels[opposite(side)] || !windowsClient || item?.place.kind !== "local") return;
    const { place, entry } = item;
    showProcesses(opposite(side), true, placePath(childPlace(place, entry.name)));
  }

  function closeResults(side: Side) {
    cancelLoading(side);
    selectionAnchor.current[side] = null;
    updatePane(side, closeSearchResults);
    requestAnimationFrame(() => focus(side));
  }

  function revealResult(side: Side, directory: Place, name: string) {
    setModal(null);
    setPanelsHidden(false);
    setActive(side);
    void load(side, directory, "push", name);
    requestAnimationFrame(() => focus(side));
  }

  function showDocumentInFiles(file: NamedFile) {
    if (file.place.kind === "kswitcher") return undefined;
    const key = file.place.kind === "googleDrive" ? file.driveItem : file.place.kind === "extension"
      ? file.extension && extensionRowKey(file.extension.reference) : file.name;
    if (!key) return undefined;
    return () => {
      const side = active;
      setActiveDocument(null);
      setPanelsHidden(false);
      revealWorkspaceSide(side);
      if (processPanels[side]) setProcessPanels((panels) => ({ ...panels, [side]: null }));
      if (isTauri() && !document.hasFocus()) void getCurrentWindow().setFocus().catch(() => {});
      void load(side, file.place, "push", key, undefined, undefined, (_place, found) => {
        if (found) focusRevealedSide(side);
        else requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".document-files-tab")?.focus({ preventScroll: true }));
      }, file.name);
    };
  }

  async function refreshSearch(side: Side, query: SearchQuery) {
    const { ticket, signal } = beginListing(side);
    updatePane(side, (pane) => ({ ...pane, loading: true, loadingPath: placePath(query.root), error: "" }));
    try {
      const matches: SearchMatch[] = [];
      const skipped = await findFiles(query, signal, (found) => {
        for (const match of found) matches.push(match);
      });
      if (ticket === request.current[side]) updatePane(side, (pane) => replaceSearchMatches(pane, matches, skipped > 0));
    } catch (error) {
      if (ticket === request.current[side]) updatePane(side, (pane) => ({
        ...pane, loading: false, loadingPath: undefined, error: describeError(error),
      }));
    } finally {
      if (ticket === request.current[side]) delete pendingListings.current[side];
    }
  }

  function refresh(side: Side, explicit = false) {
    const { place, loading, search } = latest.current[side];
    if (place && !loading) {
      if (explicit && search?.query.root.kind === "local") {
        void refreshSearch(side, search.query);
        return;
      }
      if (trees[side].enabled) setFileRevision((revision) => revision + 1);
      if (explicit) {
        folderSizes[side].refresh();
        refreshGitFolder(place, latest.current[side].entries, gitPanes[side].root);
      }
      void load(side, place, "refresh");
    }
  }

  function removeSearchMatches(side: Side, removed: (match: SearchMatch) => boolean) {
    updatePane(side, (pane) => {
      if (!pane.search) return pane;
      const matches = new Map(pane.search.matches);
      for (const [key, match] of matches) if (removed(match)) matches.delete(key);
      return matches.size === pane.search.matches.size ? pane : updateSearchMatches(pane, matches);
    });
  }

  function toggleTreeBranch(side: Side, entry: Entry) {
    if (!entry.tree || !entry.directory || entry.link) return;
    trees[side].toggle(entry);
    if (entry.tree.expanded) updatePane(side, (pane) => pane.selected?.startsWith(entry.name + "/")
      ? { ...pane, selected: entry.name } : pane);
  }

  function setFilePaneView(side: Side, view: FilePaneView) {
    const pane = panes[side];
    if (pane.loading || pane.search || !supportsFileTree(pane.place) ||
        preferences.paneViews[side] === view) return;
    const nested = view === "list" && pane.selected?.includes("/") ? trees[side].lookup(pane, pane.selected) : null;
    const item = nested && paneItem(pane, nested);
    if (view === "list") updatePane(side, (current) => ({ ...current,
      selected: current.selected?.includes("/") ? null : current.selected,
      marked: current.marked.filter((key) => !key.includes("/")),
    }));
    setPreferences((before) => ({ ...before, paneViews: { ...before.paneViews, [side]: view } }));
    if (item) void load(side, item.place, "push", item.entry.name);
    requestAnimationFrame(() => focus(side));
  }

  function sort(side: Side, column: SortColumn, fromHeading = false) {
    const mode = sortMode(column);
    const catalog = panes[side].place?.kind === "connections";
    if ((!canSelectPanelMode(side) && !(fromHeading && catalog)) || !sorts[side].canSort(mode)) return;
    updatePane(side, (pane) => ({
      ...pane, sort: { ...pane.sort, column, asc: mode === sortMode(pane.sort.column) ? !pane.sort.asc : sortModes[mode].asc },
    }));
  }

  function showSortMenu(side: Side) {
    if (canSelectPanelMode(side)) setModal({ kind: "sortMenu", side });
  }

  function changeSortDirection(side: Side, asc: boolean) {
    updatePane(side, (pane) => ({ ...pane, sort: { ...pane.sort, asc } }));
  }

  function toggleSortPriority(side: Side, field: "directoriesFirst" | "markedFirst" | "groups") {
    if (!canSelectPanelMode(side)) return;
    updatePane(side, (pane) => ({ ...pane, sort: { ...pane.sort, [field]: !pane.sort[field] } }));
  }

  function closeSortMenu(side: Side) {
    setModal(null);
    requestAnimationFrame(() => focus(side));
  }

  async function batch(items: string[], action: (name: string, index: number) => Promise<void>, progress?: RemoteDeletionProgress) {
    for (const [index, name] of items.entries()) {
      if (progress?.signal.aborted) break;
      try {
        await action(name, index);
        progress?.completed(index + 1);
      } catch (error) {
        throw new Error(`${name} · ${errorText(describeError(error))}${index > 0 ? ` (${t("{0} of {1} completed", index, items.length)})` : ""}`, { cause: error });
      }
    }
  }

  function selectedEntries(side: Side, selected: Entry, useMarks = true, recursive = true) {
    const state = panes[side];
    if (useMarks && localSearchRoot(state) && state.marked.length) return state.marked.flatMap((key) => {
      const match = state.search?.matches.get(key);
      return match ? [{ ...match.entry, name: key }] : [];
    });
    if (useMarks && trees[side].enabled && state.marked.some((key) => trees[side].lookup(state, key) === undefined)) {
      setStatus({ text: "Wait for the marked folders to finish loading." });
      return [];
    }
    const marks = !useMarks ? [] : trees[side].enabled ? state.marked.flatMap((key) => {
      const row = trees[side].lookup(state, key);
      return row ? [row] : [];
    }) : entries[side].filter(({ name }) => markedNames[side].has(name));
    const selection = marks.length ? marks : [selected];
    if (!recursive || !trees[side].enabled) return selection;
    const folders = new Set(selection.filter(({ directory, link }) => directory && !link).map(({ name }) => name));
    return selection.filter(({ tree }) => !tree?.segments.some((_, index) =>
      index > 0 && folders.has(tree.segments.slice(0, index).join("/"))));
  }

  function transferItems(side: Side, selected: Entry, useMarks = true) {
    const state = panes[side];
    return selectedEntries(side, selected, useMarks).flatMap((entry) => {
      const item = paneItem(state, entry);
      return item ? [{ ...item, sourceKey: entry.name, searchPath: state.search ? entry.name : undefined }] : [];
    });
  }

  function operationViewMatches(state: PaneState, side: Side, snapshot: OperationMarks) {
    return state.place && state.place.kind !== "connections" && placeKey(state.place) === snapshot.location &&
      state.search?.query === snapshot.search && trees[side].enabled === snapshot.tree;
  }

  function rememberOperationMarks(side: Side, deletion = false) {
    const state = visiblePanes.current[side];
    if (!state.place || state.place.kind === "connections") return;
    operationMarks.current[side] = { location: placeKey(state.place), search: state.search?.query,
      tree: trees[side].enabled, original: state.marked, removed: new Set(),
      deletion: deletion ? { order: entries[side].map(({ name }) => name).filter((name) => name !== ".."), removed: new Set() } : undefined };
  }

  function completeOperationItem(side: Side, key: string, removed: boolean) {
    const snapshot = operationMarks.current[side];
    if (!snapshot) return;
    const includes = (name: string) => name === key || removed && name.startsWith(key + "/");
    if (removed) {
      for (const name of snapshot.original) if (includes(name)) snapshot.removed.add(name);
    }
    const deletion = snapshot.deletion;
    if (removed && deletion) {
      for (const name of deletion.order) if (includes(name)) deletion.removed.add(name);
    }
    const lastRemoved = deletion ? deletion.order.reduce((last, name, index) => deletion.removed.has(name) ? index : last, -1) : -1;
    updatePane(side, (state) => {
      if (!operationViewMatches(state, side, snapshot)) return state;
      const marked = state.marked.filter((name) => !includes(name));
      if (!deletion || lastRemoved < 0 || !removed) return marked.length === state.marked.length ? state : { ...state, marked };
      const survives = (name: string) => !deletion.removed.has(name);
      const selected = deletion.order.slice(lastRemoved + 1).find(survives) ??
        deletion.order.slice(0, lastRemoved).reverse().find(survives) ??
        (state.place && hasParentRow(state.place) ? ".." : null);
      return { ...state, marked, selected };
    });
  }

  function restoreOperationMarks(side: Side) {
    const snapshot = operationMarks.current[side];
    if (!snapshot) return;
    updatePane(side, (state) => {
      if (state.loading || !operationViewMatches(state, side, snapshot)) return state;
      const present = new Set(state.entries.map(({ name }) => name));
      const marked = snapshot.original.filter((name) => !snapshot.removed.has(name) && (state.search
        ? state.search.matches.has(name) : snapshot.tree ? Boolean(trees[side].lookup(state, name)) : present.has(name)));
      return { ...state, marked };
    });
  }

  async function openAdministrator({ directory, side = active, selected, lockingPaths, beforeRestart }: {
    directory: string; side?: Side; selected?: string; lockingPaths?: readonly string[]; beforeRestart?: () => Promise<void>;
  }) {
    const other = opposite(side);
    const otherPlace = visiblePanes.current[other].place;
    const otherAnalyzer = analysisPanes[other]?.root;
    if (lockingPaths && installingUpdate.current) throw new Error(t("Wait for the current operation to finish."));
    await flushWindowsPreferences();
    const opened = await api.openElevated({ directory, side, selected, split, lockingPaths, preferences: preferenceSnapshot(preferences),
      otherFolder: otherPlace?.kind === "local" ? otherPlace.path : undefined,
      otherAnalyzer: otherAnalyzer?.kind === "local" ? otherAnalyzer.path : undefined });
    if (opened && lockingPaths) {
      await beforeRestart?.();
      await requestExit();
    }
    return opened;
  }

  function openTransfer(kind: Transfer["kind"], source: Transfer["source"], items: Transfer["items"], target: Place | null,
    chooseOperation = false, side = active, autoStart = false) {
    if (!items.length) return;
    if (kind === "move" && (source.kind === "archive" && !source.writable ||
      source.kind === "server" && !isWritableServerPlace(source))) {
      setStatus({ text: "This source is read-only.", error: true });
      return;
    }
    const remoteDestination = isFileServer(target) ? target : undefined;
    const serverDestination = isWritableServerPlace(target) ? target : undefined;
    const archiveDestination = target?.kind === "archive" ? target : undefined;
    const kswitcherDestination = target?.kind === "kswitcher" && target.path ? target : undefined;
    if (items.some(({ place }) => place.kind === "extension")) {
      if (kind !== "copy" || target && target.kind !== "local") {
        setStatus({ text: "Choose a local folder to copy files from this extension.", error: true });
        return;
      }
      if (items.some(({ place, entry }) => place.kind === "extension" &&
          (entry.extension?.kind !== "file" || !entry.extension.capabilities.includes("read")))) {
        setStatus({ text: "Choose a readable file from the extension source.", error: true });
        return;
      }
    }
    const fromKSwitcher = source.kind === "kswitcher";
    const kswitcherBroker = Boolean(
      kswitcherDestination && source.kind === "local" ||
      fromKSwitcher && (source.capabilities?.write || kind === "move" && source.capabilities?.delete) &&
        (!target || target.kind === "local" || kswitcherDestination),
    );
    if (kind === "copy" && target?.kind === "server" && !serverDestination) {
      setStatus({ text: isLanGroupPlace(target) ? "Choose a location inside a remote drive." : "This source is read-only.", error: true });
      return;
    }
    if (kind === "copy" && kswitcherDestination && !kswitcherDestination.capabilities?.write ||
      kind === "move" && fromKSwitcher && !source.capabilities?.delete) {
      setStatus({ text: "Grant the required file permission in Trusted clients.", error: true });
      return;
    }
    if (kind === "copy" && archiveDestination && !archiveDestination.canAdd) {
      setStatus({ text: "Choose a writable ZIP or 7z archive.", error: true });
      return;
    }
    const maySkipSftpLinks = (!target || target.kind === "local") && items.every(({ place }) => place.kind === "ssh");
    if (kind === "copy" && !maySkipSftpLinks && (source.kind !== "local" || remoteDestination || serverDestination || archiveDestination || kswitcherBroker) &&
      items.some(({ entry }) => entry.link)) {
      setStatus({ text: "Choose files or folders without symbolic links.", error: true });
      return;
    }
    setModal({ kind: "transfer", side, transfer: {
      kind, source, items, chooseOperation, autoStart,
      target: target && (archiveDestination || kswitcherDestination || serverDestination || target.kind === "local" || target.kind === "googleDrive" || isFileServer(target)) ? placePath(target) : "",
      remoteDestination, serverDestination, archiveDestination, kswitcherDestination, kswitcherBroker,
      googleDriveDestination: target?.kind === "googleDrive" ? target : undefined,
      moveTarget: kind === "move" && isFilePlace(target) ? target : undefined,
      connectedPlaces: kind === "move" ? [source, target, connected.current.left, connected.current.right,
        panes.left.place, panes.right.place].filter(isFilePlace) : undefined,
    } });
  }

  function fileLocationsChanged() {
    refresh("left");
    refresh("right");
    setFileRevision((revision) => revision + 1);
  }

  function openUserMenu() {
    if (!canOpenUserMenu) return;
    const otherSide = opposite(active);
    const other = treeFolder(otherSide) ?? panes[otherSide].place;
    const place = treeFolder(active) ?? pane.place;
    const target = !pane.search && terminalPlace && (terminalPlace.kind === "ssh" || !smbHost(terminalPlace)) ? terminalPlace : null;
    const compatible = (place: Place | null): place is NonNullable<typeof target> => target?.kind === "ssh" ? place?.kind === "ssh" && place.id === target.id :
      place?.kind === "local" && !smbHost(place);
    const itemDetails = (item: typeof currentItem) => item && compatible(item.place)
      ? { path: placePath(childPlace(item.place, item.entry.name)), name: item.entry.name, directory: item.entry.directory } : null;
    const marked = pane.marked.flatMap((name) => {
      const row = trees[active].enabled ? trees[active].lookup(pane, name) : pane.entries.find((entry) => entry.name === name);
      const item = itemDetails(paneItem(pane, row ?? undefined));
      return item ? [item.path] : [];
    });
    const contextPlace = target ?? place;
    setModal({ kind: "userMenu", side: active, target, context: { folder: contextPlace ? placePath(contextPlace) || null : null,
      localFolder: target?.kind !== "ssh" && local && !smbHost(local) && !pane.search ? local.path : null,
      opposite: !panes[otherSide].search && !processPanels[otherSide] && compatible(other) ? placePath(other) : null,
      focused: itemDetails(currentItem), marked } });
  }

  async function runUserMenu(userMenu: MenuRun) {
    const launcher = modal?.kind === "userMenu" ? modal : null;
    const target = launcher?.target;
    if (!target) throw new Error(t("Choose a local or SSH folder to run User Menu commands."));
    const prepared = await api.prepareUserMenuCommand(userMenu, target.kind === "ssh" ? target.id : null);
    if (workspaceState.current.modal !== launcher) return;
    const command = interactiveMenuScript(prepared, windowsClient && target.kind === "local");
    const session = openTerminal(true, target);
    if (!session) return;
    setFileOpensVisible(false);
    if (!terminalVisible) setTerminalShare(terminalHeight);
    queueTerminalCommand(session, command, placePath(target), true);
    setModal(null);
    focusTerminalInput();
  }

  function confirmDeletion(command: "recycle" | "delete", place: RenameLocation | SshPlace | ArchivePlace | KSwitcherPlace | WritableServerPlace,
    entries: readonly Entry[], tree = false, sourceSide?: Side, searchSide?: Side) {
    if (!entries.length) return;
    const remote = place.kind === "ftp" || place.kind === "ssh" ? place : undefined;
    const archive = place.kind === "archive" ? place : undefined;
    const kswitcher = place.kind === "kswitcher" ? place : undefined;
    const shared = isWritableServerPlace(place) ? place : undefined;
    setModal({
      kind: remote && !remote.environment?.recycleBin?.keepDeleted || archive || shared || smbHost(place) ? "delete" : command,
      path: placePath(place), remote, archive, kswitcher, shared, names: entries.map(({ name }) => name),
      directories: entries.filter(({ directory, link }) => directory && !link).map(({ name }) => name),
      relativePaths: searchSide ? entries.map(({ name }) => name.split("/")) :
        tree ? entries.map((entry) => [...(entry.tree?.segments ?? [entry.name])]) : undefined,
      source: sourceSide ? { side: sourceSide } : undefined, searchSide,
    });
  }

  function deleteSelection(side: Side, command: "recycle" | "delete", selected: Entry, useMarks = true) {
    const state = panes[side];
    if (busy || state.loading) return;
    if (state.search) {
      const root = localSearchRoot(state);
      if (root) confirmDeletion(command, root, selectedEntries(side, selected, useMarks), false, side, side);
      return;
    }
    const place = state.place;
    if (place?.kind === "collection") {
      const items = selectedEntries(side, selected, useMarks, false).flatMap(({ collection }) => collection ? [collection] : []);
      if (items.length) setModal({ kind: "delete", path: placePath(place), names: items.map(({ name }) => name),
        collection: { place, side, itemIds: items.map(({ id }) => id) } });
      return;
    }
    if (place?.kind === "googleDrive") {
      const items = selectedEntries(side, selected, useMarks, false).filter((entry) => entry.googleDrive);
      if (items.length) setModal({
        kind: command, path: placePath(place), source: { side },
        names: items.map(({ googleDrive }) => googleDrive!.name),
        drive: { place, side, itemIds: items.map(({ googleDrive }) => googleDrive!.id) },
      });
      return;
    }
    if (place?.kind === "local" || isFileServer(place) || isWritableServerPlace(place) || place?.kind === "archive" && place.writable ||
      place?.kind === "kswitcher" && place.path && place.capabilities?.delete) {
      confirmDeletion(command, place, selectedEntries(side, selected, useMarks), trees[side].enabled, side);
    }
  }

  async function gitChangesFileAction(side: Side, command: GitChangeFileCommand, root: string, items: GitChangeFile[], row: string) {
    if (modal || busy || !items.length) return;
    const { place, entry } = items[0];
    if (command === "view" || command === "edit") {
      const file = documentForItem({ place, entry });
      if (file) openDocument(file, command === "edit", { origin: { kind: "gitChange", side, row } });
    } else if (command === "copyClipboard") {
      await copyFileReferences(items);
    } else if (command === "rename") {
      setModal({ kind: "rename", path: place.path, name: entry.name });
    } else if (command === "recycle" || command === "delete") {
      setModal({ kind: command, path: root, names: items.map(({ path }) => path),
        relativePaths: items.map(({ path }) => path.split("/")), showPaths: true });
    } else {
      const targetSide = opposite(side);
      const target = panes[targetSide];
      if (command === "copy" && collectionPanes[targetSide]) {
        collectReferences(side, items.map((item) => collectionReference(item.place, item.entry)));
        return;
      }
      if (command === "move" && collectionPanes[targetSide]) return;
      const targetFolder = paneCovered(targetSide) || processPanels[targetSide] || target.search ? null : treeFolder(targetSide) ?? target.place;
      openTransfer(command, items.length === 1 ? place : localPath(root), items, targetFolder, false, side);
    }
  }

  function spaceItemAction(side: Side, items: readonly SpaceLocalItem[], command: SpaceItemCommand) {
    if (busy || modal || !items.length) return;
    const root = analysisPanes[side]?.root;
    if (root?.kind !== "local") return;
    if (command === "copy" || command === "move") {
      const targetSide = opposite(side);
      const target = panes[targetSide];
      const location = analysisPanes[targetSide]?.location.place ?? treeFolder(targetSide) ?? target.place;
      openTransfer(command, items.length === 1 ? items[0].place : root, [...items],
        gitView || environmentPanels[targetSide] || previewSide === targetSide || processPanels[targetSide] || target.search ||
          command === "move" && isFileServer(location) ? null : location, false, side);
    } else {
      const entries = items.flatMap(({ place, entry }) => {
        const parent = spaceRelativePath(root, place);
        if (!parent) return [];
        const segments = [...parent, entry.name];
        return [{ ...entry, name: segments.join("/"), tree: { parent: place, segments, expanded: false, loading: false } }];
      });
      if (entries.length) confirmDeletion(command, root, entries, true);
    }
  }

  function extractHere(side = active, selected = current, useMarks = true) {
    const state = panes[side];
    if (busy || state.loading || !selected || state.place?.kind !== "archive") return;
    const source = state.place;
    const items = transferItems(side, selected, useMarks);
    if (!items.length || items.some(({ place }) => place.kind !== "archive" || place.id !== source.id)) return;
    const destination = source.remoteArchive?.folder ?? (source.parent ? localPath(source.parent) : null);
    if (!destination) {
      setStatus({ text: t("The archive's containing folder is unavailable."), error: true });
      return;
    }
    openTransfer("copy", source, items, destination, false, side, true);
  }

  function transfer(kind: "copy" | "move", side = active, selected = current, useMarks = true) {
    const state = panes[side];
    const source = state.place;
    const targetSide = opposite(side);
    const environmentScope = environmentPanels[targetSide];
    if (environmentScope) {
      if (!writableEnvironmentScope(environmentScope)) {
        setStatus({ text: t("Choose a writable environment scope."), error: true });
        return;
      }
      const items = selected && !state.loading ? transferItems(side, selected, useMarks) : [];
      const item = items.length === 1 ? items[0] : undefined;
      if (item?.place.kind !== "local" || smbHost(item.place) || item.entry.directory || item.entry.link) {
        setStatus({ text: t("Select one Dirlume environment export file."), error: true });
        return;
      }
      openEnvironmentTransfer({ source: { kind: "file", directory: item.place.path, name: item.entry.name },
        target: { kind: "scope", scope: environmentScope }, moving: kind === "move" });
      return;
    }
    if ((!isFilePlace(source) && source?.kind !== "collection") || !selected || state.loading) {
      setStatus({ text: "Select a file or folder in the active pane." });
      return;
    }
    const path = collectionPanes[targetSide];
    if (source.kind === "collection") {
      const items = selectedEntries(side, selected, useMarks, false).flatMap(({ collection }) => collection ? [collection] : []);
      if (!items.length) return;
      if (path) setModal({ kind: "collectionTransfer", side, path, from: collectionPath(source), entries: items, moving: kind === "move" });
      else if (kind === "copy") void exportCollection(side, items);
      return;
    }
    if (kind === "copy" && collectionPanes[targetSide]) {
      collectFileItems(side, transferItems(side, selected, useMarks));
      return;
    }
    if (kind === "move" && (path || state.search && !localSearchRoot(state) || !fileSourceActions(source).remove)) return;
    const otherPane = panes[targetSide];
    const target = collectionPanes[targetSide] || otherPane.search || kind === "move" && state.search &&
      (otherPane.place?.kind !== "local" || smbHost(otherPane.place) || paneCovered(targetSide) ||
        processPanels[targetSide] || otherPane.loading) ? null :
      treeFolder(targetSide) ?? otherPane.place;
    openTransfer(kind, source, transferItems(side, selected, useMarks), target, false, side);
  }

  function savePlacesBar(next: PlacesBar) {
    try {
      persistPlacesBar(next);
      setPlacesBar(next);
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
    }
  }

  function removePlace(item: FolderShortcut | string) {
    if (typeof item === "string") savePlacesBar({ ...placesBar, hidden: [...placesBar.hidden, item] });
    else {
      const key = folderShortcutKey(item);
      savePlacesBar({ ...placesBar, order: placesBar.order.filter((entry) => entry !== key),
        shortcuts: placesBar.shortcuts.filter((shortcut) => folderShortcutKey(shortcut) !== key) });
    }
  }

  function addPlaces(shortcuts: FolderShortcut[]) {
    const hidden = new Set(placesBar.hidden);
    const entries = new Map(placesBar.shortcuts.map((shortcut) => [folderShortcutKey(shortcut), shortcut]));
    const defaults = new Map(locations.filter((location) => location.userFolder).map((location) => [
      folderShortcutKey(shortcutFromPlace(localPath(location.path))!), location.label,
    ]));
    for (const shortcut of shortcuts) {
      const key = folderShortcutKey(shortcut);
      const builtIn = defaults.get(key);
      if (builtIn) hidden.delete(builtIn);
      else if (!entries.has(key)) entries.set(key, shortcut);
    }
    if (hidden.size !== placesBar.hidden.length || entries.size !== placesBar.shortcuts.length) {
      savePlacesBar({ ...placesBar, hidden: [...hidden], shortcuts: [...entries.values()] });
    }
  }

  function startDrag(side: Side, entry: Entry, event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch" || outboundDrag.current) return;
    const state = panes[side];
    if (!isFilePlace(state.place) || state.loading || modal) return;
    const items = transferItems(side, entry, state.marked.includes(entry.name));
    if (!items.length) return;
    const shortcuts = items.flatMap(({ place, entry }) => {
      if (!entry.directory || entry.name === "..") return [];
      const target = place.kind === "googleDrive" ? entry.googleDrive && {
        ...place, folders: [...place.folders, { id: entry.googleDrive.id, name: entry.googleDrive.name }],
      } : place.kind === "extension" ? entry.extension && {
        ...place, folders: [...place.folders, { id: entry.extension.reference, name: entry.extension.name }],
      } : childPlace(place, entry.name);
      const shortcut = target && shortcutFromPlace(target);
      return shortcut ? [{ ...shortcut, title: entry.googleDrive?.name ?? entry.extension?.name ?? entry.name }] : [];
    });
    drag.current = { kind: "files", side, source: state.place, items, shortcuts, pointer: event.pointerId,
      label: entryLabel(entry), icon: entry.directory ? "folder" :
        event.currentTarget.querySelector<HTMLImageElement>("img.native-file-icon")?.src ?? "file",
      x: event.clientX, y: event.clientY, moving: false };
  }

  function startPlaceReorder(side: Side, key: string, folder: string, event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch" || modal) return;
    drag.current = { kind: "place", side, key, label: folder, icon: "folder", pointer: event.pointerId, x: event.clientX, y: event.clientY, moving: false };
  }

  function placesSide(x: number, y: number): Side | null {
    const side = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-places-drop]")?.dataset.placesDrop;
    return side === "left" || side === "right" ? side : null;
  }

  function dropSide(x: number, y: number, local: boolean, source?: Side): Side | null {
    const side = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-pane]")?.dataset.dropPane;
    if ((side !== "left" && side !== "right") || side === source || !!analysisPanes[side] || environmentPanels[side] || collectionPanes[side] ||
        gitView || modal || helpTopic || activeDocument !== null) return null;
    const pane = panes[side];
    return !pane.search && !pane.loading && !processPanels[side] &&
      (pane.place?.kind === "local" || pane.place?.kind === "googleDrive" && (local || source !== undefined &&
        panes[source].place?.kind === "googleDrive") || (local && isFileServer(pane.place))) ? side : null;
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer || !(event.buttons & 1)) return;
    if (!current.moving) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      current.moving = true;
    }
    positionDragPreview(current, event.clientX, event.clientY);
    if (current.kind === "place") {
      const target = placesReorderTarget(current.side, current.key, event.clientX, event.clientY);
      if (placeMarker.current && placeMarker.current !== target?.marker) delete placeMarker.current.dataset.insertPlace;
      if (target) target.marker.dataset.insertPlace = target.edge;
      placeMarker.current = target?.marker ?? null;
      return;
    }
    if (windowsClient && isTauri() &&
        (event.clientX < 0 || event.clientX >= window.innerWidth || event.clientY < 0 || event.clientY >= window.innerHeight) &&
        current.items.every(({ place }) => place.kind === "local" && !smbHost(place))) {
      const items = current.items.flatMap(({ place, entry }) => place.kind === "local"
        ? [{ directory: place.path, name: entry.name }] : []);
      stopDrag();
      event.currentTarget.releasePointerCapture(event.pointerId);
      outboundDrag.current = current.side;
      void api.windowsDragFiles(items).then((moved) => {
        if (moved && latest.current[current.side].place === current.source) refresh(current.side, true);
      }).catch((error: unknown) => {
        setStatus({ text: describeError(error), error: true });
      }).finally(() => { outboundDrag.current = null; });
      return;
    }
    const bar = placesSide(event.clientX, event.clientY);
    setPlacesDropTarget(current.shortcuts.length ? bar : null);
    setDropTarget(bar ? null : dropSide(event.clientX, event.clientY, current.source.kind === "local", current.side));
  }

  function positionDragPreview(current: NonNullable<typeof drag.current>, x: number, y: number) {
    const preview = dragPreview.current;
    if (!preview) return;
    if (preview.hidden) {
      const { icon, label } = current;
      preview.dataset.icon = icon === "folder" || icon === "file" ? icon : "native";
      const image = preview.querySelector("img")!;
      if (preview.dataset.icon === "native") image.src = icon;
      else image.removeAttribute("src");
      preview.querySelector("span")!.textContent = label;
      const count = current.kind === "files" ? current.items.length : 1;
      preview.querySelector("strong")!.textContent = count > 1 ? String(count) : "";
      preview.hidden = false;
    }
    const width = preview.offsetWidth;
    const height = preview.offsetHeight;
    const gap = 12;
    const edge = 6;
    const left = x + gap + width <= window.innerWidth - edge ? x + gap : x - gap - width;
    const top = y + gap + height <= window.innerHeight - edge ? y + gap : y - gap - height;
    const fit = (start: number, size: number, viewport: number) => Math.max(edge, Math.min(start, viewport - size - edge));
    preview.style.transform = `translate(${fit(left, width, window.innerWidth)}px, ${fit(top, height, window.innerHeight)}px)`;
  }

  function stopDrag() {
    drag.current = null;
    if (dragPreview.current) dragPreview.current.hidden = true;
    if (placeMarker.current) delete placeMarker.current.dataset.insertPlace;
    placeMarker.current = null;
    setDropTarget(null);
    setPlacesDropTarget(null);
  }

  const handleNativeDrop = useEffectEvent(async (payload: DragDropEvent) => {
    if (payload.type === "leave") { setDropTarget(null); return; }
    const { x, y } = payload.position;
    const side = dropSide(x / window.devicePixelRatio, y / window.devicePixelRatio, true, outboundDrag.current ?? undefined);
    if (payload.type !== "drop") { setDropTarget(side); return; }
    setDropTarget(null);
    if (!side || !payload.paths.length) return;
    try {
      const files = await api.droppedFiles(payload.paths);
      const items = files.map(({ directory, entry }) => ({ place: localPath(directory), entry }));
      if (items.length) openTransfer("copy", items[0].place, items, treeFolder(side) ?? panes[side].place, panes[side].place?.kind === "local");
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
    }
  });

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const listener = getCurrentWebview().onDragDropEvent(({ payload }) => { if (active) void handleNativeDrop(payload); });
    void listener.catch((error: unknown) => reportFrontendError("file_drop", error));
    return () => { active = false; void listener.then((unlisten) => unlisten()).catch(() => {}); };
  }, []);

  async function copyClipboard(side: Side, entry?: Entry, useMarks?: boolean) {
    if (!entry) return;
    const items = transferItems(side, entry, useMarks ?? (panes[side].marked.includes(entry.name) || entry === current));
    try { await copyFileReferences(items); }
    catch (failure) { setStatus({ text: describeError(failure), error: true }); }
  }

  async function copyFileReferences(items: Transfer["items"]) {
    await api.copyFileReferences(items.map(({ place, entry }) => {
      if (place.kind !== "local") throw new Error("Choose local files to copy to the system clipboard.");
      return { directory: place.path, name: entry.name };
    }));
    setStatus({ text: t(items.length === 1 ? "{0} item copied to the clipboard." : "{0} items copied to the clipboard.", items.length) });
  }

  async function pasteClipboard(side: Side) {
    const pane = panes[side];
    if (pane.place?.kind !== "local" && pane.place?.kind !== "googleDrive" || pane.search || processPanels[side] || pane.loading) return;
    try {
      const files = await api.clipboardFiles();
      if (!files.length) {
        setStatus({ text: "The clipboard contains no files." });
        return;
      }
      const items = files.map(({ directory, entry }) => ({ place: localPath(directory), entry }));
      openTransfer("copy", items[0].place, items, treeFolder(side) ?? pane.place);
    } catch (failure) { setStatus({ text: describeError(failure), error: true }); }
  }

  function contextActions(side: Side, x: number, y: number, entry?: Entry, held = false) {
    const request = ++fileMenuRequest.current;
    setActive(side);
    setFileMenu(null);
    if (entry) {
      if (rowRename && (rowRename.side !== side || (rowRename.treeKey ?? rowRename.name) !== entry.name)) setRowRename(null);
      selectionAnchor.current[side] = entry.name;
      updatePane(side, (pane) => ({ ...pane, selected: entry.name }));
    }
    const state = panes[side];
    const item = entry ? paneItem(state, entry) : null;
    const place = entry ? item?.place : state.search ? null : state.place;
    const multiple = !!entry && state.marked.includes(entry.name) && state.marked.length > 1;
    const gitListing = multiple ? undefined : gitPanes[side]?.listing;
    const path = entry && item && !item.entry.directory && gitListing ? gitPanePath(gitListing, entry) : undefined;
    const paneGit = path !== undefined && gitListing ? { source: gitListing.source, root: gitListing.status.root, path,
      remoteOrigin: place?.kind === "ssh" ? place.origin : undefined,
      head: gitListing.status.head, previousPath: gitListing.files.get(path)?.find(({ status }) => status === "R")?.previousPath ?? undefined } : undefined;
    const menu = { side, x, y, entry, paneGit };
    function stillCurrent() {
      const current = workspaceState.current;
      return fileMenuRequest.current === request && current.active === side && !current.modal && !current.gitView &&
        current.panes[side].place === state.place && current.panes[side].search === state.search;
    }
    if (held && isTauri() && windowsClient && place?.kind === "local" && !smbHost(place)) {
      void api.windowsItemMenu(place.path, item?.entry.name).catch((failure: unknown) => {
        if (!stillCurrent()) return;
        setStatus({ text: describeError(failure), error: true });
        setFileMenu(menu);
      });
      return;
    }
    setFileMenu(menu);
    if (isTauri() && !multiple && item && !item.entry.directory && !item.entry.link && item.place.kind === "local" && !smbHost(item.place)) {
      void api.gitFileContext(item.place.path, item.entry.name).then((git) => {
        if (stillCurrent() && git && (git.head || git.hasDiff)) setFileMenu((current) => current === menu ? { ...current, git } : current);
      }, () => {});
    }
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>) {
    const payload = drag.current;
    if (!payload || payload.pointer !== event.pointerId) return;
    stopDrag();
    if (payload.kind === "place") {
      const target = payload.moving && placesReorderTarget(payload.side, payload.key, event.clientX, event.clientY);
      if (target) savePlacesBar({ ...placesBar, order: target.order });
      return;
    }
    if (payload.moving && placesSide(event.clientX, event.clientY)) {
      if (payload.shortcuts.length) addPlaces(payload.shortcuts);
      return;
    }
    const side = payload.moving ? dropSide(event.clientX, event.clientY, payload.source.kind === "local", payload.side) : null;
    if (!side) return;
    openTransfer("copy", payload.source, payload.items, panes[side].place,
      payload.source.kind === "local" && panes[side].place?.kind === "local" && !panes[payload.side].search, payload.side);
  }

  function selectRow(side: Side, entry: Entry, range: boolean, mark: boolean) {
    if (panes[side].place?.kind === "connections") {
      updatePane(side, (pane) => ({ ...pane, selected: entry.name }));
      return;
    }
    if (rowRename && (rowRename.side !== side || (rowRename.treeKey ?? rowRename.name) !== entry.name)) setRowRename(null);
    const items = entries[side];
    const index = items.findIndex(({ name }) => name === entry.name);
    const anchorName = selectionAnchor.current[side] ?? panes[side].selected ?? entry.name;
    const anchor = items.findIndex(({ name }) => name === anchorName);
    if (!range) selectionAnchor.current[side] = entry.name;
    const group = range && index >= 0 ? selectableRange(items, anchor < 0 ? index : anchor, index) : [];
    updatePane(side, (pane) => ({
      ...pane, selected: entry.name,
      marked: range ? [...new Set([...pane.marked, ...group])] : mark && entry.name !== ".."
        ? pane.marked.includes(entry.name) ? pane.marked.filter((name) => name !== entry.name) : [...pane.marked, entry.name]
        : pane.marked.includes(entry.name) ? pane.marked : [],
    }));
  }

  function setRightClickMarks(side: Side, names: readonly string[], mark: boolean) {
    const selected = names.at(-1);
    if (!selected) return;
    selectionAnchor.current[side] = selected;
    updatePane(side, (pane) => {
      const marked = new Set(pane.marked);
      for (const name of names) {
        if (mark) marked.add(name);
        else marked.delete(name);
      }
      return { ...pane, selected, marked: [...marked] };
    });
  }

  async function renameItem(place: RenameLocation, name: string, newName: string) {
    if (place.kind === "ftp") {
      await api.renameFtp(place.id, [...place.segments, name], newName);
      invalidateDirectories({ kind: place.kind, id: place.profileId });
    }
    else await api.operate(place.path, { kind: "rename", name, new_name: newName });
  }

  async function renameTransferItem(side: Side, { place, entry }: Transfer["items"][number], name: string) {
    if (name === (entry.googleDrive?.name ?? entry.name)) return;
    let selected = name;
    if (place.kind === "local" || place.kind === "ftp") await renameItem(place, entry.name, name);
    else if (place.kind === "googleDrive" && entry.googleDrive) {
      selected = entry.googleDrive.id;
      await api.changeGoogleDrive(place.id, { kind: "rename", item: selected, name });
    } else if (place.kind === "ssh") {
      await api.renameSsh(place.id, [...place.segments, entry.name], name);
      invalidateDirectories({ kind: place.kind, id: place.profileId });
    } else if (place.kind === "archive") {
      await transferArchiveRename.run(place.id, { kind: "rename", segments: [...place.segments, entry.name], name });
    } else if (place.kind === "kswitcher") {
      await api.changeKSwitcher(place.peer, kswitcherPath(place.path, entry.name), { kind: "rename", name });
    } else if (isWritableServerPlace(place)) {
      await api.changeServerItem(place, [entry.name], { kind: "rename", name });
    } else {
      throw new Error("This source is read-only.");
    }
    await selectChangedItem(side, place, selected);
    refresh(opposite(side));
  }

  function closeRowRename(side: Side) {
    setRowRename(null);
    requestAnimationFrame(() => document.getElementById(side + "-files")?.focus());
  }

  async function submitRowRename(rename: RowRename, name: string) {
    if (name !== rename.name) {
      await renameItem(rename.place, rename.name, name);
      if (rename.treeKey) {
        const renamedKey = [...rename.treeKey.split("/").slice(0, -1), name].join("/");
        updatePane(rename.side, (pane) => ({ ...pane,
          selected: renamedKey, marked: pane.marked.map((key) => key === rename.treeKey ? renamedKey : key),
        }));
      }
      if (rename.treeKey || sameRenameLocation(visiblePanes.current[rename.side].place, rename.place)) {
        await selectChangedItem(rename.side, rename.place, name);
        refresh(opposite(rename.side));
      } else if (rename.place.kind === "local") {
        setFileRevision((revision) => revision + 1);
      }
    }
    setRowRename((current) => current === rename ? null : current);
    if (rename.treeKey || sameRenameLocation(visiblePanes.current[rename.side].place, rename.place)) {
      requestAnimationFrame(() => document.getElementById(rename.side + "-files")?.focus());
    }
  }

  function openTerminal(moveFocus = true, place = terminalPlace, replaceId?: number) {
    if (!place) {
      setStatus({ text: "Choose a local or SSH folder to open a terminal.", error: true });
      return;
    }
    const key = place.kind === "ssh" ? "ssh:" + place.id : "local";
    const existing = terminals[key];
    if (replaceId !== undefined && existing?.id !== replaceId) return;
    if (existing && replaceId === undefined) {
      if (moveFocus) terminalFocus.current = existing.id;
      return existing;
    }
    const common = { id: ++nextSession.current, path: placePath(place), refreshEnvironment: preferences.refreshEnvironment };
    const session: TerminalSession = place.kind === "ssh"
      ? { ...common, kind: "ssh", connection: place.id, address: place.address, segments: place.segments }
      : { ...common, kind: "local", shell: windowsClient ? preferences.windowsTerminalShell : undefined };
    if (moveFocus) terminalFocus.current = session.id;
    if (existing) clearTerminalState(existing.id);
    setTerminals((current) => ({ ...current, [key]: session }));
    return session;
  }

  function focusTerminalInput() {
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>(".terminal-card:not([hidden]) .xterm-helper-textarea");
      if (!input) return;
      input.focus({ preventScroll: true });
      setTerminalInputFocused(document.hasFocus() && document.activeElement === input);
      if (input && document.activeElement === input) setTerminalInputFocused(document.hasFocus());
    });
  }

  function openGitTerminal(path: string) {
    const session = openTerminal(true, localPath(path));
    if (!session) return;
    setGitView((current) => current && { ...current, terminal: { path, request: (current.terminal?.request ?? 0) + 1 } });
    setFileOpensVisible(false);
    setTerminalShare(terminalHeight);
    focusTerminalInput();
  }

  function followShellDirectory(session: TerminalSession, path: string) {
    if (session.id !== terminal?.id || !terminalVisible || fileOpensVisible || activeDocument !== null || processPanels[active] ||
        diskActive || gitView?.terminal || attachedPlace) return;
    const place = terminalPlace;
    if (!place || (session.kind === "local" ? place.kind !== "local" :
      place.kind !== "ssh" || place.id !== session.connection)) return;

    const fromShell = terminalListings.current[active] === request.current[active];
    const pending = pendingListings.current[active];
    if (pending && !pending.background && !fromShell) return;
    const absolute = session.kind === "local" && windowsClient ? /^[a-z]:[\\/]|^[\\/]{2}[^\\/]/i.test(path) : path.startsWith("/");
    if (!absolute) return;
    if (path === placePath(place)) {
      if (fromShell && pending) cancelLoading(active, true);
      return;
    }
    const destination = place.kind === "ssh" ? { ...place, segments: path.split("/").filter(Boolean) } : filesystemPlace(path);
    if (analysis && canAnalyze(destination)) {
      navigateAnalysis(active, destination, false);
      return;
    }
    if (trees[active].enabled && destination.kind === "local") {
      void navigateTree(active, destination, false);
      return;
    }
    void loadTerminalFolder(active, destination);
  }

  function loadTerminalFolder(side: Side, destination: FileLocation) {
    const listing = load(side, destination);
    const ticket = request.current[side];
    terminalListings.current[side] = ticket;
    return listing.finally(() => {
      if (terminalListings.current[side] === ticket) delete terminalListings.current[side];
    });
  }

  async function navigateTree(side: Side, destination: FileLocation, focusTree: boolean) {
    const pane = latest.current[side];
    const root = pane.place;
    const addressFrom = treeFolder(side);
    const segments = treeRelativePath(root, destination);
    const ticket = ++treeNavigation.current[side];
    const current = () => treeNavigation.current[side] === ticket && latest.current[side].place === root &&
      latest.current[side].selected === pane.selected;
    const selected = segments ? await trees[side].reveal(pane, segments, current) : null;
    if (!current()) return;
    if (selected !== null) {
      updatePane(side, (state) => ({ ...state, selected, revealedHidden: selected,
        addressTrail: breadcrumbTrail(addressFrom ?? root, destination, state.addressTrail) }));
      rememberRecentLocation(destination);
    }
    else if (!await (focusTree ? load(side, destination, "push", undefined, undefined, addressFrom ?? undefined) :
      loadTerminalFolder(side, destination))) return;
    if (focusTree) requestAnimationFrame(() => focus(side));
  }

  const followTerminal = useEffectEvent(() => { openTerminal(false); });
  useEffect(() => {
    if (ready && terminalShown && !fileOpensVisible && terminalKey && !terminal && activeDocument === null) followTerminal();
  }, [ready, terminalShown, fileOpensVisible, terminalKey, terminal, activeDocument]);
  useEffect(() => {
    const syncFocus = () => setTerminalInputFocused(document.hasFocus() && hasTerminalShortcutFocus(document.activeElement));
    window.addEventListener("focus", syncFocus);
    window.addEventListener("blur", syncFocus);
    return () => {
      window.removeEventListener("focus", syncFocus);
      window.removeEventListener("blur", syncFocus);
    };
  }, []);

  function collapseTerminal() {
    const retainInput = terminal && activeDocument === null && !processPanels[active] &&
      isTerminalInput(document.activeElement);
    setFileOpensVisible(false);
    setTerminalShare(0);
    setPanelsHidden(false);
    if (!terminalKey) requestAnimationFrame(() => focus(terminalReturnSide.current));
    else if (retainInput) focusTerminalInput();
  }

  function returnFromTerminal() {
    const side = terminalReturnSide.current;
    if (panelsHidden) {
      setPanelsHidden(false);
      requestAnimationFrame(() => focus(side));
    } else focus(side);
  }

  async function checkSshTerminal(session: Extract<TerminalSession, { kind: "ssh" }>) {
    const key = "ssh:" + session.connection;
    if (terminalSessions.current[key]?.id !== session.id) return;
    const targets = sshPaneTargets(session.connection);
    const target = targets[0];
    if (!target) {
      const side = (["left", "right"] as const).find((side) => attachedTerminals[side]?.place.id === session.connection);
      if (side) {
        dropTerminal(key);
        setAttachedTerminals((current) => current[side]?.place.id === session.connection
          ? { ...current, [side]: undefined } : current);
      }
      return;
    }
    try {
      await api.listSsh(session.connection, target.place.segments);
    } catch (error) {
      if (error instanceof SshConnectionLostError && terminalSessions.current[key]?.id === session.id) {
        returnFromLostSsh(targets, load);
      }
    }
  }

  function toggleTerminal() {
    if (terminalVisible) collapseTerminal();
    else if (!terminalPlace && fileOpens.history.length) {
      setTerminalShare(terminalHeight);
      setFileOpensVisible(true);
    }
    else if (openTerminal()) setTerminalShare(terminalHeight);
  }

  function showFileOpens() {
    setTerminalInputFocused(false);
    setFileOpensVisible(true);
  }

  function backFromFileOpens() {
    setFileOpensVisible(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".terminal-card:not([hidden]) [data-file-opens]")?.focus());
  }

  function terminalBounds() {
    const card = document.querySelector<HTMLElement>(".terminal-card:not([hidden])");
    const surface = card?.querySelector<HTMLElement>(".terminal-surface, .file-open-history");
    const workspace = document.querySelector(".workspace");
    if (!card || !surface || !workspace) return;
    const style = getComputedStyle(card);
    const margin = parseFloat(style.marginTop) + parseFloat(style.marginBottom);
    const height = card.getBoundingClientRect().height + margin;
    const available = height + workspace.getBoundingClientRect().height;
    const row = terminalRowHeight.current || parseFloat(style.getPropertyValue("--terminal-size")) || 18;
    const minimum = height - surface.getBoundingClientRect().height + row;
    const maximum = available - Math.min(150, window.innerHeight * .35);
    return { height, available, row, minimum, maximum };
  }

  function storeTerminalHeight(height: number, available: number) {
    const share = height / available * 100;
    setTerminalShare(share);
    setTerminalHeight(share);
  }

  function resizeTerminal(direction: 1 | -1) {
    if (panelsHidden) {
      if (direction === -1) {
        setTerminalShare(terminalHeight);
        setPanelsHidden(false);
      }
      return;
    }
    if (terminalShare === 0) {
      if (direction === 1 && openTerminal()) setTerminalShare(terminalHeight);
      return;
    }
    const bounds = terminalBounds();
    if (!bounds) return;
    const { height, available, row, minimum, maximum } = bounds;
    const next = Math.min(maximum, height + direction * row * preferences.terminalResizeRows);
    if (direction === -1 && next < minimum - .5) {
      collapseTerminal();
    } else if (next > 0 && Math.abs(next - height) > .1) {
      storeTerminalHeight(next, available);
    }
  }

  function recordCommand(text: string, source?: "local" | "ssh") {
    if (!text.trim()) return;
    const date = Date.now();
    const entry = { text, date, source };
    appendCommandHistory(entry, setHistoryItems, () =>
      setHistoryItems((history) => [entry, ...history].slice(0, historyLimit)));
    historyIndex.current = -1;
  }

  function queueTerminalCommand(session: TerminalSession, command: string, directory: string, menu = false) {
    setPendingCommands((commands) => ({
      ...commands, [session.id]: [...(commands[session.id] ?? []), { command, directory, menu: menu || undefined }],
    }));
    if (!menu) recordCommand(command, session.kind);
  }

  function editTerminalDraft(text: string, replace = false) {
    const session = openTerminal(false);
    if (!session) return;
    setFileOpensVisible(false);
    const entry = { type: "draft", text, replace } as const;
    const surface = document.querySelector(`.terminal-card:not([hidden]) [data-terminal-session="${session.id}"]`);
    if (surface && !surface.dispatchEvent(new CustomEvent("dirlume-terminal-draft", { cancelable: true, detail: entry }))) return;
    terminalFocus.current = session.id;
    setPendingCommands((commands) => ({
      ...commands, [session.id]: [...(commands[session.id] ?? []), entry],
    }));
    focusTerminalInput();
  }

  function insertCommand(value: string, windows = windowsClient) {
    const cmd = windows && (terminals.local?.kind === "local" ? terminals.local.shell : preferences.windowsTerminalShell) === "cmd";
    const quoted = /^[\p{Letter}\p{Number}_.:/\\-]+$/u.test(value) ? value : cmd ? `"${value}"` : shellArgument(value, windows);
    editTerminalDraft(quoted);
  }

  function copyPath(path: string) {
    void api.copyText(path).then(() => setStatus({ text: "Path copied to the clipboard." }),
      (error: unknown) => setStatus({ text: t("Could not copy the path. {0}", errorText(describeError(error))), error: true }));
  }

  function copyItemNames() {
    if (!canCopyItemNames) return;
    const marks = new Set(pane.marked);
    const marked = marks.size ? entries[active].filter(({ name }) => marks.has(name)) : [];
    const items = trees[active].enabled && current ? selectedEntries(active, current, true, false) :
      marked.length ? marked : current ? [current] : [];
    const names = items.map(({ name, tree, googleDrive, collection, extension }) =>
      pane.search?.matches.get(name)?.entry.name ?? tree?.segments.at(-1) ?? collection?.name ?? googleDrive?.name ?? extension?.name ?? name);
    if (!names.length) return;
    void api.copyText(names.join("\n")).then(() => setStatus({ text: "Item names copied to the clipboard." }),
      (error: unknown) => setStatus({ text: describeError(error), error: true }));
  }

  function fileFor(side: Side, entry = entries[side][paneCursorIndex(panes[side], entries[side])], editing = false): NamedFile | null {
    return documentForItem(paneItem(panes[side], entry), editing);
  }

  function openMcpFileView(side: Side, name: string, mode: McpFileView) {
    const matches = entries[side].filter((entry) => entry.name !== ".." &&
      (entry.name === name || entry.googleDrive?.name === name));
    if (!matches.length || panes[side].loading) throw new Error("The named item is not in the selected folder.");
    if (matches.length !== 1) throw new Error("More than one file has that name in the selected pane.");
    const file = fileFor(side, matches[0]);
    if (!file) throw new Error("Choose a readable file in the selected pane.");
    if (mode === "viewer") openDocument(file, false, { fromPane: side });
    else {
      if (!canToggleQuickView) throw new Error("Quick View is unavailable in the current workspace view.");
      selectionAnchor.current[side] = matches[0].name;
      updatePane(side, (pane) => ({ ...pane, selected: matches[0].name }));
      setQuickViewSourceText(false);
      setQuickViewSource(side);
      focus(side);
    }
    return documentPath(file);
  }

  function documentForItem(item: ReturnType<typeof paneItem>, editing = false): NamedFile | null {
    if (item?.place.kind === "extension") {
      const node = item.entry.extension;
      return node?.kind === "file" && node.capabilities.includes("read")
        ? { place: item.place, name: node.name, extension: node } : null;
    }
    if (item?.place.kind === "googleDrive") return item.entry.googleDrive?.download
      ? { place: item.place, name: item.entry.googleDrive.name, driveItem: item.entry.googleDrive.id } : null;
    if (editing && item?.place.kind === "ssh" && item.entry.link && !imageType(item.entry.name)) {
      return { place: item.place, name: item.entry.name };
    }
    return item && (item.place.kind !== "kswitcher" || item.place.capabilities?.revisionRead) && !item.entry.directory && !item.entry.link
      ? { place: item.place, name: item.entry.name } : null;
  }

  const openExtensionLink = useEffectEvent(async ({ action, place, reference }: ExtensionLinkAction) => {
    try {
      const node = await extensionApi.stat(place.session, reference);
      const entry = extensionEntry(node);
      const file = documentForItem({ place, entry });
      if (!file) throw new Error("Choose a readable file from the extension source.");
      await getCurrentWindow().setFocus();
      if (action === "view") openDocument(file, false);
      else if (action === "copy" && !busy && !modal) {
        const target = [panes[opposite(active)].place, panes[active].place].find((place) => place?.kind === "local");
        openTransfer("copy", place, [{ place, entry }], target ?? null, false, active);
      }
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
      void getCurrentWindow().setFocus().catch(() => {});
    }
  });
  useEffect(() => {
    if (!isTauri()) return;
    const listening = listen<ExtensionLinkAction>("dirlume:extension-link", ({ payload }) => void openExtensionLink(payload));
    return () => { void listening.then((stop) => stop()).catch(() => {}); };
  }, []);

  function adjacentQuickViewFile(direction: -1 | 1) {
    if (quickViewSource === null || !filesAvailable) return undefined;
    const rows = entries[quickViewSource];
    for (let index = paneCursorIndex(pane, rows) + direction; index >= 0 && index < rows.length; index += direction) {
      if (fileFor(quickViewSource, rows[index])) return rows[index];
    }
  }

  function navigateQuickView(entry: Entry | undefined) {
    if (entry === undefined || quickViewSource === null) return;
    selectionAnchor.current[quickViewSource] = entry.name;
    updatePane(quickViewSource, (source) => ({ ...source, selected: entry.name }));
    focus(quickViewSource);
  }

  function imagesInPane(side: Side, file: NamedFile) {
    const source = panes[side];
    const place = source.place;
    if (!source.search && !trees[side].enabled) {
      if (place?.kind === "googleDrive" && file.place.kind === "googleDrive") {
        if (place.id !== file.place.id || place.folders.at(-1)?.id !== file.place.folders.at(-1)?.id) return [];
      } else if (place?.kind !== file.place.kind || placePath(place) !== placePath(file.place) ||
        (place.kind !== "local" && !sameConnection(place, file.place))) return [];
    }
    return entries[side].flatMap((entry) => {
      if (!imageType(entry.name)) return [];
      const image = fileFor(side, entry);
      return image ? [image] : [];
    });
  }

  const markedRows = useMemo(() => markedNames[active].size
    ? entries[active].filter(({ name }) => markedNames[active].has(name)) : [], [entries[active], markedNames[active]]);
  const comparisonMarked = pane.marked.length < 2 ? [] : markedRows
    .map((entry) => fileFor(active, entry))
    .filter((file): file is NamedFile => file !== null);
  const comparisonLeft = comparisonMarked.length === 2 ? comparisonMarked[0] : fileFor("left");
  const comparisonRight = comparisonMarked.length === 2 ? comparisonMarked[1] : fileFor("right");
  const comparison = comparisonLeft && comparisonRight ? { left: comparisonLeft, right: comparisonRight } : null;
  const leftFolder = panes.left.place;
  const rightFolder = panes.right.place;
  const comparisonFolders = panesAvailable && !folderComparison &&
    (["left", "right"] as const).every((side) => !paneCovered(side) && !processPanels[side] && !panes[side].loading && !panes[side].search) &&
    isComparisonFolder(leftFolder) && isComparisonFolder(rightFolder) ? { left: leftFolder, right: rightFolder } : null;

  const markedFolders = markedRows.filter((entry) => entry.directory && !entry.link);
  const measurePlace = pane.place && (pane.place.kind === "googleDrive" || pane.place.kind === "archive" || canAnalyze(pane.place)) && !pane.search ? pane.place : null;
  const measureParent = !!measurePlace && currentRow?.name === "..";
  const measureEntries = !measurePlace || pane.loading ? [] : measureParent
    ? lists[active].filter((entry) => entry.directory && !entry.link && entry.name !== "..")
    : (!trees[active].enabled || measurePlace.kind === "googleDrive") && markedFolders.length ? markedFolders
      : current?.directory && !current.link ? [current] : [];

  function measure(side = active, place = measurePlace, folders = measureEntries) {
    const measurePlace = place;
    const measureEntries = folders;
    if (!measurePlace || !measureEntries.length) return;
    cancelScan(side);
    const id = ++measureId.current;
    const nativeMeasure = measurePlace.kind === "local" || measurePlace.kind === "googleDrive" ||
      measurePlace.kind === "ftp" && !trees[side].enabled;
    const controller = nativeMeasure ? undefined : new AbortController();
    scans.current[side] = { id, controller };
    const names = measureEntries.map(({ name }) => name);
    updatePane(side, (pane) => ({ ...pane, measuring: names }));
    const measuringSide = (): Side | undefined =>
      scans.current.left?.id === id ? "left" : scans.current.right?.id === id ? "right" : undefined;
    const storeResult = (result: SizeResult) => {
      const side = measuringSide();
      if (!side) return;
      updatePane(side, (pane) => pane.measuring.includes(result.name) ? ({
        ...pane, sizes: new Map(pane.sizes).set(result.name, result),
        measuring: pane.measuring.filter((name) => name !== result.name),
      }) : pane);
    };
    async function run() {
      if (!measurePlace) return;
      if (nativeMeasure && (measurePlace.kind === "local" || measurePlace.kind === "ftp" || measurePlace.kind === "googleDrive")) {
        const source = measurePlace.kind === "googleDrive" ? {
          kind: "google_drive" as const, profile: measurePlace.id,
          folders: Object.fromEntries(measureEntries.flatMap(({ name, googleDrive }) => googleDrive ? [[name, googleDrive.id]] : [])),
        } : measurePlace.kind === "ftp" ? { kind: "ftp" as const, connection: measurePlace.id, segments: measurePlace.segments }
          : { kind: "local" as const, directory: measurePlace.path };
        const output = new Channel<SizeResult>(storeResult);
        try { await api.measureFolders(id, source, names, output); }
        finally { output.onmessage = () => {}; }
        return;
      }
      const signal = controller!.signal;
      for (const entry of measureEntries) {
        if (signal.aborted) break;
        const child = (entry.tree?.segments ?? [entry.name]).reduce<FileLocation>((place, name) => childPlace(place, name), measurePlace);
        if (child.kind === "smbRoot") continue;
        await scanSpace(child, signal, (result) => {
          if (result.phase === "scanning") return;
          storeResult({ name: entry.name, bytes: result.root.logical,
            incomplete: result.phase !== "complete" || result.root.missingLogical > 0,
            unavailable: result.phase === "error" });
        }, folderScanSudo.authorize);
      }
    }
    void run().catch((error: unknown) => {
      if (measuringSide()) setStatus({ text: describeError(error), error: true });
    }).finally(() => {
      const side = measuringSide();
      if (side) {
        scans.current[side] = null;
        updatePane(side, (pane) => ({ ...pane, measuring: [] }));
      }
    });
  }

  function canSelectPanelMode(side: Side, includeCatalog = false) {
    const place = panes[side].place;
    return !gitView && !environmentPanels[side] && side !== previewSide && side !== gitChangesSide && !panelsHidden && activeDocument === null && !processPanels[side] &&
      !!place && (includeCatalog || place.kind !== "connections");
  }

  async function setPanelMode(side: Side, id: PanelModeId) {
    if (!canSelectPanelMode(side)) return;
    const analyzer = analysisPanes[side];
    if (analyzer) {
      const { place, reveal } = analyzer.location;
      if (!await load(side, place, "push", reveal)) return;
      closeSpaceAnalyzer(side);
    }
    if (diskPanes[side]) closeDiskInformation(side);
    setPreferences((before) => before.selectedPanelModes[side] === id ? before : ({
      ...before, selectedPanelModes: { ...before.selectedPanelModes, [side]: id },
    }));
  }

  function swapPanes() {
    if (!canSwapPanes) return;
    if (gitView) {
      setGitView({ ...gitView, side: opposite(gitView.side) });
      return;
    }
    const sides = ["left", "right"] as const;
    if (sides.some((side) => pendingListings.current[side] && !pendingListings.current[side]?.background)) return;
    for (const side of sides) if (pendingListings.current[side]) invalidateListing(side);

    const next = opposite(active);
    const focused = document.activeElement;
    const movedFocus = focused instanceof HTMLElement && focused.closest(".workspace .pane") ? focused : null;
    setSwappedPanes((swapped) => !swapped);
    setPanes(swapSides);
    setAttachedTerminals((current) => ({ left: current.right, right: current.left }));
    setProcessPanels(swapSides);
    setEnvironmentPanels(swapSides);
    setRecentPanes(swapSides);
    setQuickViewSource((side) => side === null ? null : opposite(side));
    setAnalysisPanes(swapSides);
    setDiskPanes(swapSides);
    setRowRename((rename) => rename && { ...rename, side: opposite(rename.side) });
    connected.current = swapSides(connected.current);
    failedFtp.current = { left: failedFtp.current.right, right: failedFtp.current.left };
    failedRemote.current = { left: failedRemote.current.right, right: failedRemote.current.left };
    selectionAnchor.current = swapSides(selectionAnchor.current);
    operationMarks.current = swapSides(operationMarks.current);
    scans.current = swapSides(scans.current);
    setActive(opposite(focusedSide));
    const id = next + (diskActive ? "-disk-information" : environmentActive ? "-environment" : recentActive ? "-recent" : "-files");
    requestAnimationFrame(() => {
      if (movedFocus?.isConnected) movedFocus.focus({ preventScroll: true });
      else if (!diskActive && analysisHandles.current[next]) analysisHandles.current[next]?.focus();
      else document.getElementById(id)?.focus({ preventScroll: true });
    });
  }

  function moveGroupPage(side: Side, capacity: number, direction: number, markRange = false) {
    const items = entries[side];
    updatePane(side, (pane) => {
      const index = paneCursorIndex(pane, items);
      if (index < 0) return pane;
      const target = (Math.floor(index / capacity) + direction) * capacity;
      const next = target < 0 || target >= items.length ? index : Math.min(items.length - 1, index + direction * capacity);
      if (markRange) return toggleMarkAndMoveCursor(pane, items, index, next, true);
      return index === next ? pane : { ...pane, selected: items[next].name };
    });
  }

  function perform(command: Command) {
    if (command === "fileBookmarks") {
      showFileBookmarks();
      return;
    }
    if (command === "leftLocations" || command === "rightLocations") {
      toggleSourceMenu(command === "leftLocations" ? "left" : "right");
      return;
    }
    if (command === "swap") {
      swapPanes();
      return;
    }
    if (command === "gitChanges") {
      if (gitChanges) closeGitChanges();
      else openGitChanges(active);
      return;
    }
    if (command === "environmentVariables") {
      if (!environmentCommandAvailable) return;
      if (gitChangesActive) {
        revealWorkspaceSide(active);
        showEnvironment(active, "root");
        requestAnimationFrame(() => document.getElementById(active + "-environment")?.focus({ preventScroll: true }));
      } else {
        showEnvironment(active, environmentPanels[active] ? null : "root");
      }
      return;
    }
    const bookmark = folderGroupCommand(command);
    const folderShortcutCommand = !!bookmark || command === "folderShortcuts" || command === "addFolderShortcut";
    if (environmentActive && ["open", "view", "edit", "newFile", "copy", "move", "copyClipboard", "pasteClipboard", "recycle", "recycleAlternate",
        "delete", "parent", "back", "forward", "refresh"].includes(command)) {
      document.getElementById(active + "-environment-pane")?.dispatchEvent(new CustomEvent("dirlume-environment-command", { detail: command }));
      return;
    }
    if ((environmentActive || recentActive) &&
        !["switchPane", "menu", "help", "settings", "close", "shrinkLeft", "growLeft"].includes(command) &&
        !(environmentActive && command === "quickView") &&
        !((recentActive || collectionActive) && folderShortcutCommand)) return;
    if (command === "gitView") {
      if (!canToggleGitView) return;
      if (gitView) closeGitView();
      else if (gitViewSource?.kind === "local") openGitView(active, gitViewSource.directory);
      return;
    }
    if (gitView) {
      if (command === "refresh") setGitRefresh((revision) => revision + 1);
      if (!["menu", "help", "settings", "close", "shrinkLeft", "growLeft"].includes(command)) return;
    }
    if (command === "analyzeSpace") {
      if (!panesAvailable || showingEnvironment) return;
      if (analysis) analysisHandles.current[active]?.focus();
      else if (filesAvailable && canAnalyze(pane.place)) openSpaceAnalyzer(active, pane.place);
      return;
    }
    if (command === "diskInformation") {
      toggleDiskInformation(active);
      return;
    }
    if (analysis && (command === "copy" || command === "move" || command === "recycle" || command === "recycleAlternate" || command === "delete")) {
      analysisHandles.current[active]?.runAction(command === "recycleAlternate" ? "recycle" : command);
      return;
    }
    if (command === "quickView") {
      if (!canToggleQuickView) return;
      setQuickViewSource(quickViewSource === null ? active : null);
      setQuickViewSourceText(false);
      focus(active);
      return;
    }
    if (command === "sortMenu") {
      showSortMenu(active);
      return;
    }
    if (command === "sortGroups" || command === "sortMarkedFirst" || command === "sortDirectoriesFirst") {
      toggleSortPriority(active, command === "sortGroups" ? "groups" : command === "sortMarkedFirst" ? "markedFirst" : "directoriesFirst");
      return;
    }
    const sortCriterion = commandSortMode(command);
    if (sortCriterion) {
      sort(active, sortCriterion);
      return;
    }
    const mode = commandPanelMode(command);
    if (mode) {
      setPanelMode(active, mode);
      return;
    }
    if (command === "recycleAlternate") command = "recycle";
    if (command === "toggleTerminal") {
      toggleTerminal();
      return;
    }
    if (bookmark) {
      if (bookmark.add) addFolderShortcut(bookmark.group);
      else if (!panelsHidden) openFolderGroup(active, bookmark.group);
      return;
    }
    if (command === "addFolderShortcut") {
      addFolderShortcut(8);
      return;
    }
    if (command === "folderShortcuts") {
      if (!panelsHidden) setModal({ kind: "folderShortcuts", side: active, screen: { kind: "groups" } });
      return;
    }
    if ((analysis || diskActive) && !["switchPane", "settings", "help", "menu", "close", "shrinkLeft", "growLeft", "terminal", "commandHistory", "previousCommand"].includes(command)) return;
    if (processPanels[active]) {
      if (command === "recycle") {
        document.getElementById(`${active}-pane`)?.dispatchEvent(new Event("dirlume-end-processes"));
        return;
      }
      if (command === "cancelMeasure") {
        showProcesses(active, false);
        return;
      }
      if (!["switchPane", "swap", "back", "forward", "parent",
        "shrinkLeft", "growLeft", "settings", "help", "menu", "close", "terminal", "commandHistory"].includes(command)) return;
    }
    if (catalog && !processPanels[active]) {
      const [add, edit] = connectionCommands[catalog.source];
      if (command === add || command === edit) {
        if (command === add || current?.connection) editConnection(active, catalog.source, command === edit ? current?.connection : undefined);
        return;
      }
      if (command === "recycle" || command === "delete") {
        if (current?.connection && !pane.loading) setModal({ kind: "removeConnection", side: active, profile: current.connection });
        return;
      }
      if (isRangeCommand(command) || command === "mark") return;
    }
    const markHorizontalRange = command === "selectLeftRow" || command === "selectRightRow";
    if (markHorizontalRange) {
      command = command === "selectLeftRow" ? "leftRow" : "rightRow";
    }
    if (command in rowCommands) {
      const items = entries[active];
      if (trees[active].enabled && currentRow && (command === "leftRow" || command === "rightRow")) {
        let destination = currentRow.name;
        if (command === "rightRow" && currentRow.tree?.expanded) {
          const next = items[paneCursorIndex(pane, items) + 1];
          if (next?.name.startsWith(currentRow.name + "/")) destination = next.name;
        } else if (command === "rightRow" || currentRow.tree?.expanded) toggleTreeBranch(active, currentRow);
        else if (currentRow.tree && currentRow.tree.segments.length > 1) {
          destination = currentRow.tree.segments.slice(0, -1).join("/");
        }
        if (markHorizontalRange) {
          const from = items.findIndex(({ name }) => name === currentRow.name);
          const to = items.findIndex(({ name }) => name === destination);
          if (from >= 0) updatePane(active, (state) => toggleMarkAndMoveCursor(state, items, from, to < 0 ? from : to, true));
        } else if (destination !== currentRow.name) {
          updatePane(active, (state) => ({ ...state, selected: destination }));
        }
        return;
      }
      if (!items.length) return;
      const direction = command === "pageUp" || command === "leftRow" ? -1 :
        command === "pageDown" || command === "rightRow" ? 1 : 0;
      const capacity = groupPageSize.current[active];
      if (capacity && direction) {
        moveGroupPage(active, capacity, direction, markHorizontalRange);
        return;
      }
      const offset = rowCommands[command as keyof typeof rowCommands];
      const groupStep = command === "leftRow" || command === "rightRow" ? direction * rowsPerGroup.current[active] : 0;
      updatePane(active, (pane) => {
        const index = paneCursorIndex(pane, items);
        if (groupStep && (index + groupStep < 0 || index + groupStep >= items.length)) {
          return markHorizontalRange ? toggleMarkAndMoveCursor(pane, items, index, index, true) : pane;
        }
        const next = Math.max(0, Math.min(items.length - 1, groupStep ? index + groupStep : offset === 0 ? 0 : index + offset));
        return markHorizontalRange || isRangeCommand(command)
          ? toggleMarkAndMoveCursor(pane, items, index, next, markHorizontalRange)
          : { ...pane, selected: items[next].name };
      });
      return;
    }
    switch (command) {
      case "switchPane":
        if (panelsHidden || previewSide && !gitChanges) break;
        focus(opposite(active));
        break;
      case "address": {
        document.getElementById(`${active}-path`)?.dispatchEvent(new Event("dirlume-edit-path"));
        break;
      }
      case "open": if (currentRow) open(active, currentRow); break;
      case "browseArchive":
        if (filesAvailable && currentArchivePath) browseLocalArchive(active, currentArchivePath);
        break;
      case "openInSystem":
        if (!canOpenInSystem || !currentRow) break;
        if (systemFolderPath !== null) {
          void api.operate(systemFolderPath, { kind: "open_directory" }).catch((error: unknown) =>
            setStatus({ text: describeError(error), error: true }));
        } else if (currentItem?.place.kind === "local" && !smbHost(currentItem.place)) {
          void fileOpens.openFile(active, currentItem.place, currentItem.entry.name);
        } else open(active, currentRow, false);
        break;
      case "attributes":
        if (currentItem && !pane.loading && !busy) setModal({ kind: "attributes", item: currentItem });
        break;
      case "parent": parentAction(active)?.(); break;
      case "back": history(active, -1); break;
      case "forward": history(active, 1); break;
      case "refresh": refresh(active, true); break;
      case "filter": document.getElementById(`${active}-pane`)?.dispatchEvent(new Event("dirlume-filter")); break;
      case "hidden": setPreferences({ ...preferences, hidden: !preferences.hidden }); break;
      case "settings": openSettings(); break;
      case "help": setHelpTopic(topicForControl(document.activeElement, contextHelpTopic(undefined, editingDocument))); break;
      case "menu": mainMenu.current?.open(); break;
      case "close": void getCurrentWindow().close().catch((error: unknown) => setStatus({ text: describeError(error), error: true })); break;
      case "shrinkLeft": setSplit(clampSplit(split - 1)); break;
      case "growLeft": setSplit(clampSplit(split + 1)); break;
      case "terminal":
        if (panelsHidden) {
          if (terminalShare) setPanelsHidden(false);
          else collapseTerminal();
        } else if (openTerminal()) {
          setPanelsHidden(true);
          focusTerminalInput();
        }
        break;
      case "commandPath":
      case "commandName":
        if (command === "commandPath" && currentRow?.name === ".." &&
            (pane.place?.kind === "local" || pane.place?.kind === "ssh")) {
          insertCommand(placePath(pane.place), pane.place.kind === "local" && windowsClient);
        } else if (currentItem && (currentItem.place.kind === "local" || currentItem.place.kind === "ssh")) {
          insertCommand(command === "commandPath"
            ? placePath(childPlace(currentItem.place, currentItem.entry.name)) : currentItem.entry.name,
          currentItem.place.kind === "local" && windowsClient);
        }
        break;
      case "copyFullPath":
        if (currentFullPath !== null) copyPath(currentFullPath);
        break;
      case "copyItemNames": copyItemNames(); break;
      case "previousCommand": {
        const previous = commandTexts[historyIndex.current + 1];
        if (previous !== undefined) {
          historyIndex.current++;
          editTerminalDraft(previous, true);
        }
        break;
      }
      case "commandHistory": setModal({ kind: "commandHistory" }); break;
      case "userMenu": openUserMenu(); break;
      case "mark": {
        if (current) {
          selectRow(active, current, false, true);
          const index = entries[active].findIndex(({ name }) => name === current.name);
          const following = entries[active][index + 1];
          if (following) updatePane(active, (pane) => ({ ...pane, selected: following.name }));
        }
        break;
      }
      case "clearMarks":
        if (pane.marked.length) {
          selectionAnchor.current[active] = currentRow?.name ?? null;
          updatePane(active, (state) => ({ ...state, marked: [], selected: currentRow?.name ?? state.selected }));
        }
        break;
      case "restoreOperationMarks": restoreOperationMarks(active); break;
      case "copy": if (!busy) transfer("copy"); break;
      case "move": if (!busy) transfer("move"); break;
      case "extractHere": extractHere(); break;
      case "fileOperationHistory": if (!modal) setModal({ kind: "fileHistory" }); break;
      case "undoFileOperation": if (!modal) setModal({ kind: "fileHistory", direction: "undo" }); break;
      case "redoFileOperation": if (!modal) setModal({ kind: "fileHistory", direction: "redo" }); break;
      case "copyClipboard": if (current) void copyClipboard(active, current); break;
      case "lockingProcesses": if (current) showLockingProcesses(active, currentItem); break;
      case "pasteClipboard": void pasteClipboard(active); break;
      case "search":
        if (isFilePlace(pane.place) && !pane.loading) {
          setModal({ kind: "search", side: active, place: pane.place });
        }
        break;
      case "mkdir":
        if ((canCreateItem || actionDirectory?.kind === "collection") && !pane.search && !busy && !pane.loading) {
          setModal({ kind: "mkdir", side: active, place: actionDirectory });
        }
        break;
      case "createArchive":
        if (local && current && !pane.search && !busy && !pane.loading) {
          setModal({ kind: "createArchive", side: active, directory: local.path,
            names: transferItems(active, current).map(({ entry }) => entry.name) });
        }
        break;
      case "rename": {
        if (pane.place?.kind === "collection" && current?.collection) {
          setModal({ kind: "rename", path: placePath(pane.place), name: current.collection.name,
            collection: { place: pane.place, side: active, itemIds: [current.collection.id] } });
          break;
        }
        if (!currentItem || !canRenameItem(currentItem.place, currentItem.entry)) break;
        if (currentItem?.place.kind === "googleDrive" && currentItem.entry.googleDrive && !busy && !pane.loading && !pane.search) {
          setModal({ kind: "rename", path: placePath(currentItem.place), name: currentItem.entry.googleDrive.name,
            drive: { side: active, place: currentItem.place, itemIds: [currentItem.entry.googleDrive.id] } });
          break;
        }
        const nested = current?.tree ? currentItem?.place : undefined;
        const place = nested?.kind === "local" || nested?.kind === "ftp" ? nested : local ?? ftp;
        if (place && current && !pane.search && !busy && !pane.loading) {
          setRowRename({ side: active, place, name: currentItem?.entry.name ?? current.name, treeKey: current.tree ? current.name : undefined });
        } else if (currentItem?.place.kind === "ssh" && !pane.search && !busy && !pane.loading) {
          setModal({ kind: "rename", side: active, path: placePath(currentItem.place), name: currentItem.entry.name, remote: currentItem.place });
        } else if (writableServer && currentItem && isWritableServerPlace(currentItem.place) &&
          !currentItem.entry.link && !pane.search && !busy && !pane.loading) {
          setModal({ kind: "rename", side: active, path: placePath(currentItem.place), name: currentItem.entry.name, shared: currentItem.place });
        } else if (currentItem?.place.kind === "archive" && currentItem.place.canAdd &&
          !currentItem.entry.link && !pane.search && !busy && !pane.loading) {
          setModal({ kind: "rename", side: active, path: placePath(currentItem.place),
            name: currentItem.entry.name, archive: currentItem.place });
        } else if (currentItem?.place.kind === "kswitcher" && currentItem.place.capabilities?.write &&
          !currentItem.entry.link && !pane.search && !busy && !pane.loading) {
          setModal({ kind: "rename", side: active, path: currentItem.place.path, name: currentItem.entry.name, kswitcher: currentItem.place });
        }
        break;
      }
      case "newFile": {
        if (canCreateItem && !pane.search && !busy && !pane.loading) {
          setModal({ kind: "newFile", side: active, path: placePath(actionDirectory), name: "",
            drive: actionDirectory.kind === "googleDrive" ? { side: active, place: actionDirectory, itemIds: [] } : undefined,
            archive: actionDirectory.kind === "archive" ? actionDirectory : undefined,
            kswitcher: actionDirectory.kind === "kswitcher" ? actionDirectory : undefined,
            shared: isWritableServerPlace(actionDirectory) ? actionDirectory : undefined,
            remote: isFileServer(actionDirectory) ? actionDirectory : undefined });
        }
        break;
      }
      case "delete":
      case "recycle": {
        if (current) deleteSelection(active, command, current);
        break;
      }
      case "cancelMeasure":
        if (pane.search && !panelsHidden) closeResults(active);
        break;
      case "view":
      case "edit": {
        if (current?.collection?.kind === "reference" && !current.collection.directory) {
          void openCollectionOriginal(active, current.collection, command);
          break;
        }
        if (command === "edit") {
          const link = driveEditorLink(currentItem?.entry);
          if (link) {
            openGoogleDriveLink(link);
            break;
          }
        }
        if (command === "view" && measureEntries.length) {
          if (local && trees[active].enabled && !measureParent) {
            const folder = measureEntries[0];
            folderSizes[active].measureBranch(folder.tree?.segments ?? [folder.name]);
          }
          else measure();
          break;
        }
        const file = fileFor(active, undefined, command === "edit");
        if (file && (command === "view" || (imageType(file.name) ? file.place.kind !== "kswitcher" && file.place.kind !== "extension" : writableTextPlace(file.place, file.extension)))) {
          openDocument(file, command === "edit", { fromPane: active });
        }
        break;
      }
      case "compareFolders": {
        if (comparisonFolders) openFolderComparison(comparisonFolders);
        break;
      }
      case "compare": {
        if (!comparison) {
          setStatus({ text: "Choose a text file in each pane to compare.", error: true });
        } else void openFileComparison(comparison);
        break;
      }
    }
  }

  async function openFolderComparison(roots: FolderComparisonRoots) {
    if (!isTauri()) { setFolderComparison(roots); return; }
    const key = folderComparisonKey(roots);
    const existing = desktopFolderComparisons.current.get(key);
    const owner = existing ?? { roots, requests: 0 };
    if (!existing) {
      desktopFolderComparisons.current.set(key, owner);
      setFolderWindows((open) => [...open, roots]);
    }
    owner.requests++;
    try {
      await api.openFolderComparisonWindow({ key, roots: owner.roots });
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
    } finally {
      if (--owner.requests === 0) {
        desktopFolderComparisons.current.delete(key);
        setFolderWindows((open) => open.filter((pair) => pair !== owner.roots));
      }
    }
  }

  async function openFileComparison(comparison: { left: NamedFile; right: NamedFile }, returnTo?: string) {
    if (!isTauri()) { setModal({ kind: "compare", ...comparison }); return; }
    const key = fileComparisonKey(comparison);
    const owner = desktopFileComparisons.current.get(key) ?? { requests: 0 };
    owner.requests++;
    owner.returnTo = returnTo;
    desktopFileComparisons.current.set(key, owner);
    const retainedFiles = { ...comparison, key };
    setComparisons((open) => [...open, retainedFiles]);
    try {
      await api.openToolWindow(t("Compare files"), undefined, retainedFiles);
    } catch (error) {
      setStatus({ text: describeError(error), error: true });
    } finally {
      setComparisons((open) => open.filter((pair) => pair !== retainedFiles));
      if (--owner.requests === 0) {
        desktopFileComparisons.current.delete(key);
        const windows = owner.returnTo ? await getAllWebviewWindows().catch(() => []) : [];
        const target = windows.find(({ label }) => label === owner.returnTo) ?? getCurrentWindow();
        void target.setFocus().catch(() => {});
      }
    }
  }

  const onCompareFolderFile = useEffectEvent((request: { key: string; label: string; path: string }) => {
    if (!request || typeof request.path !== "string" || typeof request.label !== "string" || !request.label.startsWith("compare-folders-")) return;
    const owner = desktopFolderComparisons.current.get(request.key);
    const files = owner && folderComparisonFiles(owner.roots, request.path);
    if (files) void openFileComparison(files, request.label);
  });
  useEffect(() => {
    if (!isTauri()) return;
    const listening = listen<{ key: string; label: string; path: string }>("dirlume:compare-folder-file", ({ payload }) => onCompareFolderFile(payload));
    return () => { void listening.then((stop) => stop()).catch(() => {}); };
  }, []);

  const openingOptions = useRef(false);
  function openSettings(page?: FeaturePage) {
    if (!isTauri()) { setModal({ kind: "settings", page }); return; }
    if (openingOptions.current) return;
    openingOptions.current = true;
    void api.openToolWindow(t("Options"), readDialogSize("options"), undefined, page)
      .catch((error: unknown) => setStatus({ text: describeError(error), error: true })).finally(() => {
      openingOptions.current = false;
    });
  }

  function openGitDiff(side: Side, target: GitDiffTarget) {
    if (!isTauri()) { setModal({ kind: "gitPane", side, target }); return; }
    void api.openGitDiffWindow(gitDiffTitle(target.path, "kind" in target ? target.commit : undefined), target)
      .catch((error: unknown) => setStatus({ text: describeError(error), error: true }));
  }

  function showGitInspection(target: GitInspectionTarget) {
    void openGitInspection(target).catch((error: unknown) => setStatus({ text: describeError(error), error: true }));
  }

  function keyDown(event: KeyboardEvent) {
    handlePaneKey(event, event.target as HTMLElement);
  }

  function handlePaneKey(event: KeyboardEvent | globalThis.KeyboardEvent, target: HTMLElement, atTerminal = false) {
    const native = "nativeEvent" in event ? event.nativeEvent : event;
    if (target.closest(".inline-rename")) return;
    if (modal || helpTopic || event.defaultPrevented || native.isComposing || native.getModifierState("AltGraph")) return;
    if (target.closest("dialog[open]") || isTerminalInput(target)) return;
    const shortcut = eventShortcut(event);
    const fileKey = /^F\d{1,2}$/.test(event.key);
    // Use the physical letter for these defaults when the keyboard layout changes.
    const physical = /^Key[A-Z]$/.test(event.code) && !event.getModifierState("AltGraph")
      ? eventShortcut(event, event.code.slice(3)) : "";
    const onFiles = target.closest(".file-list");
    const profileCommand = catalog && !processPanels[active] && onFiles
      ? connectionCommands[catalog.source].find((command) => bindingMatches(shortcuts[command], shortcut)) : undefined;
    const command = profileCommand ?? commandNames.find((command) => shortcut && command !== "settings" && commandScope(command) === "main" &&
      bindingMatches(shortcuts[command], shortcut)) ?? (["hidden", "attributes", "copyFullPath"] as const).find((command) =>
      commands[command].key === physical && shortcuts[command].includes(physical));
    // WebView2 can still recognize Find by physical key on a non-Latin layout.
    // Explicit bindings take priority, including reassignment of the default key.
    const findKey = defaultBindings.commandPath[0];
    if (!command && onFiles && pane.place && !catalog && !processPanels[active] &&
        activeDocument === null && !panelsHidden && !target.closest("input, select, textarea, [contenteditable]") &&
        (physical === findKey || shortcut === findKey)) {
      event.preventDefault();
      if (!event.repeat && bindingMatches(shortcuts.commandPath, findKey)) perform("commandPath");
      return;
    }
    if (atTerminal && (!command || command === "quickSearch" || command === "close" ||
        command === "terminal" || command === "toggleTerminal")) return;
    if (command === "commandSearch") {
      event.preventDefault();
      if (!event.repeat) mainMenu.current?.search();
      return;
    }
    if (activeDocument !== null) return;
    const inGitChanges = target.closest(".git-changes-pane, [data-git-changes-actions]");
    if (command === "gitChanges") {
      if ((onFiles && (gitChanges || gitChangesPath(active))) || inGitChanges) {
        event.preventDefault();
        if (!event.repeat) perform(command);
      }
      return;
    }
    if (inGitChanges) {
      if (command && ["switchPane", "leftLocations", "rightLocations", "menu", "help", "close", "shrinkLeft", "growLeft",
        "environmentVariables"].includes(command)) {
        event.preventDefault();
        if (!event.repeat) perform(command);
      }
      return;
    }
    if (command === "swap") {
      if (canSwapPanes) {
        event.preventDefault();
        if (!event.repeat) perform(command);
      }
      return;
    }
    if (environmentActive || recentActive) {
      const fromList = target.id === active + (recentActive ? "-recent" : "-environment");
      const tabThroughRecent = recentActive && event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey;
      if (command && (["environmentVariables", "menu", "help", "close", "shrinkLeft", "growLeft", "leftLocations", "rightLocations"].includes(command) ||
          recentActive && fromList && (folderGroupCommand(command) || command === "folderShortcuts" || command === "addFolderShortcut") ||
          environmentActive && command === "quickView" && (fromList || !!target.closest(".quick-view")) ||
          command === "switchPane" && fromList && !tabThroughRecent)) {
        event.preventDefault();
        if (!event.repeat) perform(command);
      }
      return;
    }
    if (gitView) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeGitView();
      } else if (command && ["gitView", "refresh", "menu", "help", "close", "shrinkLeft", "growLeft"].includes(command)) {
        event.preventDefault();
        if (!event.repeat) perform(command);
      }
      return;
    }
    if (target.closest(".space-analyzer, .disk-information")) {
      if (command && (command === "analyzeSpace" || command === "diskInformation" || command === "menu" || command === "help" || command === "close" || command === "toggleTerminal" || command === "terminal" ||
          command === "switchPane" && (target.getAttribute("role") === "treegrid" || target.id.endsWith("-disk-information")) ||
          commandPanelMode(command) || folderGroupCommand(command))) {
        event.preventDefault();
        if (!event.repeat) perform(command);
      }
      return;
    }
    if (command === "cancelMeasure" && event.repeat) return;
    const inField = target.closest("input, select, textarea, [contenteditable]");
    if (command === "userMenu" && (!canOpenUserMenu || !onFiles || inField || event.repeat)) return;
    if (command === "quickViewPrevious" || command === "quickViewNext") {
      if (quickViewSource !== null && !inField && !target.closest("[role=menu]") &&
          (onFiles?.id === quickViewSource + "-files" || target.closest(".quick-view"))) {
        event.preventDefault();
        navigateQuickView(command === "quickViewPrevious" ? previousPreview : nextPreview);
      }
      return;
    }
    if ((command === "clearMarks" || command === "restoreOperationMarks") &&
        (!onFiles || inField || !filesAvailable || catalog || event.repeat)) return;
    if (command === "openInSystem" && (!onFiles || inField || !canOpenInSystem || event.repeat)) return;
    if (command === "browseArchive" && (!onFiles || inField || !filesAvailable || !currentArchivePath || event.repeat)) return;
    if (command?.startsWith("sort") && (inField || target.closest("[role=menu]") || !canSelectPanelMode(active))) return;
    if (command && (commandPanelMode(command) || (folderGroupCommand(command)?.add === false)) &&
        (inField || target.closest("[role=menu]") || (commandPanelMode(command) && !canSelectPanelMode(active)))) return;
    if (!command || command === "quickSearch") {
      const unavailable = processPanels[active] ? target !== onFiles || !onFiles?.classList.contains("process-table") : !pane.place;
      if (panelsHidden || unavailable || inField) return;
      const seed = quickSearchSeed(native, shortcuts.quickSearch);
      if (seed !== null) {
        event.preventDefault();
        openPaneQuickSearch(seed);
      } else if (!command && terminalPlace && filesAvailable && !catalog && target.id === active + "-files" &&
          !native.ctrlKey && !native.altKey && !native.metaKey && Array.from(native.key).length === 1 && !/[\p{Cc}\p{Cf}]/u.test(native.key)) {
        event.preventDefault();
        historyIndex.current = -1;
        editTerminalDraft(native.key);
      }
      return;
    }
    if (inField && (event.key === "Backspace" || event.key === "Delete" || command === "copyClipboard" || command === "pasteClipboard")) return;
    if (command === "copyFullPath" && (!onFiles || inField || currentFullPath === null)) return;
    if (command === "copyItemNames" && (!onFiles || inField || !canCopyItemNames)) return;
    if (command === "attributes" && (!onFiles || inField || panelsHidden || processPanels[active])) return;
    if (isRangeCommand(command) && (!onFiles || processPanels[active])) return;
    const fileNavigation = command in rowCommands || command === "open" || isRangeCommand(command);
    if (inField && !fileKey && command !== "terminal" && command !== "toggleTerminal") return;
    if ((fileNavigation || command === "switchPane" || command === "mark") && !onFiles) return;
    if (panelsHidden && (fileNavigation || (["mark", "copy", "move", "extractHere", "recycle", "recycleAlternate", "delete"].includes(command)))) return;
    event.preventDefault();
    if (command === "open" && onFiles?.id === active + "-files" && !inField && /Linux/i.test(navigator.userAgent) && currentRow &&
        currentItem?.place.kind === "local" && !smbHost(currentItem.place) && !currentItem.entry.directory && /\.sh$/i.test(currentItem.entry.name)) {
      if (!event.repeat) void openScript(active, currentRow, currentItem.place, currentItem.entry.name);
      return;
    }
    if (command === "open" && event.repeat && currentItem && !currentItem.entry.directory &&
        /\.sh$/i.test(currentItem.entry.name) && (currentItem.place.kind === "ssh" || remoteScriptSource(currentItem.place))) return;
    if (command === "refresh" && (onFiles?.id === "left-files" || onFiles?.id === "right-files")) {
      refresh(onFiles.id === "left-files" ? "left" : "right", true);
      return;
    }
    if (!event.repeat || (!["hidden", "attributes", "quickView", "gitView", "analyzeSpace", "diskInformation", "copyFullPath", "copyItemNames", "addFolderShortcut", "folderShortcuts", "terminal", "toggleTerminal"].includes(command) &&
        !folderGroupCommand(command) && !commandPanelMode(command) && !command.startsWith("sort"))) {
      perform(command);
    }
  }

  function openPaneQuickSearch(seed: string, focus?: () => void) {
    document.getElementById(active + "-pane")?.dispatchEvent(new CustomEvent("dirlume-quick-search", { detail: { seed, focus } }));
  }

  function terminalPromptKey(event: globalThis.KeyboardEvent, focus: () => void) {
    if (modal || helpTopic || !filesAvailable || panelsHidden || !pane.place || catalog ||
        processPanels[active] || event.getModifierState("AltGraph")) return false;
    const shortcut = eventShortcut(event);
    if ([shortcuts.returnToFilePane, shortcuts.copyTerminalText, shortcuts.pasteTerminalText].some((binding) =>
      bindingMatches(binding, shortcut)) || shortcut === "Ctrl+C" || shortcut === "Meta+C" ||
      shortcut === "Ctrl+V" || shortcut === "Meta+V") return false;
    const insert = bindingMatches(shortcuts.commandPath, shortcut) ? "commandPath" :
      bindingMatches(shortcuts.commandName, shortcut) ? "commandName" : undefined;
    if (insert) {
      if (!event.repeat) perform(insert);
      return true;
    }
    // Keep the line editor's ordinary input, Ctrl-letter commands, and navigation keys.
    const functionKey = /^F\d{1,2}$/.test(event.key);
    const chord = (event.altKey || event.metaKey || event.ctrlKey && event.shiftKey) &&
      Array.from(event.key).length === 1 && event.key !== " ";
    const list = document.getElementById(active + "-files");
    if ((functionKey || chord) && list?.matches(".file-list") && !list.closest("[hidden]")) {
      if (bindingMatches(shortcuts.fileContextMenu, shortcut)) {
        if (!event.repeat) {
          const bounds = (list.querySelector(".file-row[data-current=true]") ?? list).getBoundingClientRect();
          contextActions(active, bounds.left + 8, bounds.bottom, currentRow?.name === ".." ? undefined : currentRow);
        }
        return true;
      }
      handlePaneKey(event, list, true);
      if (event.defaultPrevented) return true;
    }
    const seed = quickSearchSeed(event, shortcuts.quickSearch);
    if (seed === null) return false;
    if (!event.repeat) openPaneQuickSearch(seed, focus);
    return true;
  }

  function keyLabel(command: Command) {
    return showShortcut(shortcuts[command][0]);
  }

  const currentFile = documentForItem(currentItem, true);
  const collectionFile = current?.collection?.kind === "reference" && !current.collection.directory;
  const currentDriveEditor = driveEditorLink(currentItem?.entry);
  const standardFileActions = [
    { command: "view", label: measureParent || measureEntries.length ? "Measure" : "View", Icon: measureParent || measureEntries.length ? Calculator : Eye,
      disabled: !collectionFile && !fileFor(active) && !measureEntries.length },
    { command: "edit", label: currentDriveEditor ? "Edit in browser" : "Edit", Icon: Pencil,
      disabled: !collectionFile && !currentDriveEditor && (!currentFile || !(imageType(currentFile.name)
        ? currentFile.place.kind !== "kswitcher" && currentFile.place.kind !== "extension" : writableTextPlace(currentFile.place, currentFile.extension))) },
    { command: "copy", label: "Copy", Icon: Copy, disabled: !current || !canTransfer || busy },
    { command: "move", label: "Move", Icon: ArrowLeftRight,
      disabled: !selectionActions.remove || !!pane.search && !localSearchRoot(pane) ||
        (collectionActive ? !current?.collection || !collectionPanes[opposite(active)] :
          !currentItem || !!collectionPanes[opposite(active)]) || busy },
    { command: "rename", label: "Rename", Icon: TextCursorInput,
      disabled: !(current?.collection || currentItem && canRenameItem(currentItem.place, currentItem.entry)) || !!pane.search || busy },
    { command: "newFile", label: "New file", Icon: FilePlus, disabled: !canCreateItem || !!pane.search || busy },
    { command: "mkdir", label: collectionActive && !collectionPanes[active]?.length ? "New collection" : "New folder",
      Icon: FolderPlus, disabled: !(canCreateItem || collectionActive) || !!pane.search || busy },
    { command: "recycle", label: collectionActive || permanentDelete || archive ? "Delete" : "Trash", Icon: Trash2,
      disabled: !selectionActions.remove || !!pane.search && !localSearchRoot(pane) || !current || busy },
    { command: "compare", label: "Compare", Icon: FileDiff, disabled: comparison === null },
    { command: "mark", label: "Mark", Icon: CheckSquare, disabled: !current },
  ] as const;
  const fileActions = diskActive ? [] : analysis ? ([
    { command: "copy", label: "Copy", Icon: Copy, disabled: analysis.root.kind !== "local" || busy },
    { command: "move", label: "Move", Icon: ArrowLeftRight, disabled: analysis.root.kind !== "local" || busy },
    { command: "recycle", label: "Trash", Icon: Trash2, disabled: analysis.root.kind !== "local" || busy },
  ] as const) : catalog ? ([
    { command: connectionCommands[catalog.source][0], label: "Add connection", Icon: FilePlus, disabled: pane.loading },
    { command: connectionCommands[catalog.source][1], label: "Edit connection", Icon: Pencil, disabled: !current?.connection || pane.loading },
    { command: "recycle", label: "Remove connection", Icon: Trash2, disabled: !current?.connection || pane.loading },
  ] as const) : standardFileActions;
  const filesAvailable = panesAvailable && !analysis && !diskActive && !gitView && !gitChangesActive &&
    !environmentActive && !recentActive && !processPanels[active] && !pane.loading;
  const navigateActivePaneHistory = useEffectEvent((offset: number) => {
    if (filesAvailable && !modal && !helpTopic && !pane.search && (offset === -1 || offset === 1)) {
      history(active, offset);
    }
  });
  useEffect(() => {
    if (!windowsClient || !isTauri()) return;
    const listening = listen<number>("dirlume:pane-history", ({ payload }) => navigateActivePaneHistory(payload));
    return () => { void listening.then((stop) => stop()).catch(() => {}); };
  }, [windowsClient]);
  const startupFocusPending = useRef(true);
  const canFocusInitialPane = ready && !administratorWorkspace && filesAvailable && !modal && !helpTopic;
  const focusInitialPane = useEffectEvent(() => {
    if (!canFocusInitialPane || !startupFocusPending.current) return;
    startupFocusPending.current = false;
    if (document.activeElement === document.body) focus(active);
  });
  useEffect(() => {
    if (!canFocusInitialPane || !startupFocusPending.current) return;
    const frame = requestAnimationFrame(() => focusInitialPane());
    return () => cancelAnimationFrame(frame);
  }, [canFocusInitialPane]);
  const canOpenUserMenu = filesAvailable && !modal && !panelsHidden;
  const systemFolder = currentRow?.name === ".." ? pane.place :
    currentItem?.entry.directory && currentItem.place.kind === "local" ? childPlace(currentItem.place, currentItem.entry.name) : null;
  const systemFolderPath = systemFolder?.kind === "local" && !smbHost(systemFolder) ? systemFolder.path : null;
  const canOpenInSystem = filesAvailable && (systemFolderPath !== null || !!currentItem && currentItem.place.kind !== "googleDrive" &&
    currentItem.place.kind !== "extension" && !currentItem.entry.directory);
  const currentArchivePath = localArchivePath(currentItem);
  const canToggleQuickView = panesAvailable && !recentPanes.left && !recentPanes.right &&
    !collectionPanes.left && !collectionPanes.right && !gitView && !gitChanges && !showingAnalysis &&
    (quickViewSource !== null || environmentActive || filesAvailable && !!pane.place && !catalog && pane.place.kind !== "smbRoot");
  const canToggleGitView = panesAvailable && !gitChanges && !showingEnvironment && !recentPanes.left && !recentPanes.right &&
    (!!gitView || filesAvailable && gitViewSource?.kind === "local" && !showingAnalysis && !busy && !panes[opposite(active)].loading);
  const environmentPreview = quickViewSource ? environmentPanels[quickViewSource] : null;
  const previewVariable = environmentPreview && quickViewSource ? environmentSelections[quickViewSource] : null;
  const previewFile = quickViewSource && !environmentPreview && (filesAvailable || gitChangesActive) ? fileFor(quickViewSource) : null;
  const previousPreview = adjacentQuickViewFile(-1);
  const nextPreview = adjacentQuickViewFile(1);
  const previewItem = gitChangesActive && quickViewSource ? paneItem(panes[quickViewSource],
    entries[quickViewSource][paneCursorIndex(panes[quickViewSource], entries[quickViewSource])]) : currentItem;
  const previewName = environmentPreview ? previewVariable?.name : previewItem?.entry.name ?? current?.name;
  const previewKey = previewFile ? JSON.stringify([
    previewFile.place.kind, "id" in previewFile.place ? previewFile.place.id : null, placePath(previewFile.place),
    previewFile.name, previewItem?.entry.size, previewItem?.entry.modified,
  ]) : "";
  const previewMessage = t(pane.loading ? "Loading preview…" :
    !current || processPanels[active] ? "Select a file to preview." :
    current.directory ? "Folders cannot be previewed." : "This file type cannot be previewed.");
  const formattedPreview = previewFile && (isMarkdownFile(previewFile.name) || /\.html?$/i.test(previewFile.name));
  const canCopyItemNames = filesAvailable && !catalog && (pane.marked.length > 0 || !!current);
  const currentFullPath = filesAvailable && currentItem ? placePath(childPlace(currentItem.place, currentItem.entry.name)) : null;

  function menuCommand(command: Command, disabled = false, label: string = commands[command].label) {
    return { label, disabled, shortcut: keyLabel(command), run: () => perform(command) };
  }

  const commandWithIcon = (Icon: LucideIcon, command: Command, disabled = false, label?: string) =>
    ({ ...menuCommand(command, disabled, label), Icon });

  function paneMenu(side: Side): MenuGroup {
    const target = panes[side];
    const parent = parentAction(side);
    const available = panesAvailable && !paneCovered(side) && !target.loading;
    function inPane(command: "back" | "forward" | "parent" | "refresh", disabled: boolean) {
      return {
        ...commandWithIcon(paneNavigationIcons[command], command, !available || disabled),
        run: () => {
          focus(side);
          if (command === "parent") parent?.();
          else if (command === "refresh") refresh(side, true);
          else history(side, command === "back" ? -1 : 1);
        },
      };
    }
    return {
      label: side === "left" ? "Left" : "Right",
      items: [
        ...panelModeIds.map((id) => ({
          id,
          label: panelModeName(id, preferences.panelModes),
          Icon: panelModeIcons[id],
          translated: true,
          checked: !analysisPanes[side] && !diskPanes[side] && preferences.selectedPanelModes[side] === id,
          shortcut: keyLabel(panelModeCommand(id)),
          disabled: !canSelectPanelMode(side),
          run: () => setPanelMode(side, id),
        })),
        { ...commandWithIcon(FolderTree, "analyzeSpace", !canSelectPanelMode(side) || !canAnalyze(target.place), "Space Analyzer"),
          checked: Boolean(analysisPanes[side]), run: () => {
            if (analysisPanes[side]) focus(side);
            else if (canAnalyze(target.place)) openSpaceAnalyzer(side, target.place);
          } },
        { ...commandWithIcon(HardDrive, "diskInformation", !diskSide && (!canSelectPanelMode(side, true) || !diskTarget(side))),
          checked: diskSide === opposite(side), run: () => toggleDiskInformation(side) },
        { ...commandWithIcon(ArrowUpDown, "sortMenu", !canSelectPanelMode(side)), separatorBefore: true, run: () => showSortMenu(side) },
        commandWithIcon(HardDrive, side === "left" ? "leftLocations" : "rightLocations", activeDocument !== null, "Sources"),
        inPane("back", !processPanels[side] && !target.search && target.position <= 0),
        inPane("forward", !processPanels[side] && target.position >= target.history.length - 1),
        inPane("parent", !parent),
        inPane("refresh", !!processPanels[side] || !target.place),
      ],
    };
  }

  const commandSearchItems = standardFileActions.filter(({ command }) => command !== "compare" && command !== "mark")
    .map(({ Icon, command, disabled, label }) => ({ ...commandWithIcon(Icon, command, disabled || !filesAvailable || !!catalog, label), section: "File operations" }));
  const primaryCommands = [
    commandWithIcon(Search, "search", !filesAvailable || !pane.place || pane.place.kind === "smbRoot"),
    commandWithIcon(Bookmark, "folderShortcuts", !panesAvailable),
    commandWithIcon(Bookmark, "fileBookmarks"),
    { ...commandWithIcon(ScanEye, "quickView", !canToggleQuickView), checked: quickViewSource !== null },
    commandWithIcon(TerminalIcon, "toggleTerminal", activeDocument !== null),
  ];
  const toolCommands = [
    { ...commandWithIcon(GitBranch, "gitView", !canToggleGitView), checked: showingGit },
    { ...commandWithIcon(FileDiff, "gitChanges", !gitChanges && !gitChangesPath(active)), checked: !!gitChanges },
    commandWithIcon(FileDiff, "compare", !filesAvailable || comparison === null),
    commandWithIcon(FolderTree, "compareFolders", !comparisonFolders),
    commandWithIcon(FolderTree, "analyzeSpace", !analysis && (!filesAvailable || showingEnvironment || !canAnalyze(pane.place))),
    { ...commandWithIcon(Braces, "environmentVariables", !environmentCommandAvailable), checked: environmentActive },
    commandWithIcon(History, "commandHistory", activeDocument !== null),
    commandWithIcon(TerminalIcon, "userMenu", !canOpenUserMenu, "User Menu"),
    ...(isTauri() ? [{ label: "MCP server", Icon: Plug, run: () => setModal({ kind: "mcp" }) }] : []),
  ];
  const fileUtilityCommands = [
    commandWithIcon(ClipboardCopy, "copyFullPath", currentFullPath === null),
    commandWithIcon(Copy, "copyItemNames", !canCopyItemNames),
    commandWithIcon(History, "fileOperationHistory", !!modal || activeDocument !== null),
    commandWithIcon(Undo2, "undoFileOperation", !!modal || activeDocument !== null),
    commandWithIcon(Redo2, "redoFileOperation", !!modal || activeDocument !== null),
  ];
  const browseArchiveCommand = commandWithIcon(Archive, "browseArchive", !filesAvailable || !currentArchivePath);
  const updateCommands = isTauri()
    ? [{ label: "Check for updates", Icon: RefreshCw, run: () => { void checkUpdates(true); } }] : [];

  const menuGroups: MenuGroup[] = [
    paneMenu("left"),
    { label: "Files", items: [
      ...fileActions.map(({ Icon, command, label, disabled }) => commandWithIcon(Icon, command, (!analysis && !filesAvailable) || disabled, label)),
      commandWithIcon(FolderTree, "compareFolders", !comparisonFolders),
      commandWithIcon(ArrowUpRight, "openInSystem", !canOpenInSystem),
      browseArchiveCommand,
      commandWithIcon(Archive, "createArchive", !filesAvailable || !local || !current || !!pane.search, "Create archive"),
      commandWithIcon(Archive, "extractHere", !filesAvailable || !archive || !current || busy),
      commandWithIcon(Settings2, "attributes", !filesAvailable || !currentItem || busy),
      ...(windowsClient ? [commandWithIcon(LockKeyhole, "lockingProcesses", !!previewSide || !filesAvailable || currentItem?.place.kind !== "local" || busy)] : []),
      commandWithIcon(ClipboardCopy, "copyClipboard", !filesAvailable || currentItem?.place.kind !== "local"),
      commandWithIcon(ClipboardPaste, "pasteClipboard", !filesAvailable || !local || !!pane.search),
      ...(permanentDelete || archive ? [] : [commandWithIcon(Trash2, "delete", !filesAvailable || !local && !remoteTrash ||
        !!pane.search && !localSearchRoot(pane) || !current || busy)]),
      ...fileUtilityCommands.map((action, index) => ({ ...action, separatorBefore: index === 0 })),
    ] },
    { label: "Commands", items: [...primaryCommands, { label: "Tools", Icon: Wrench, items: toolCommands }],
      search: { shortcut: keyLabel("commandSearch"), actions: [
        ...commandSearchItems,
        ...[
          commandWithIcon(ArrowLeftRight, "switchPane", !panesAvailable || panelsHidden || !!previewSide && !gitChanges),
          commandWithIcon(ArrowLeftRight, "swap", !panesAvailable || !canSwapPanes),
          ...primaryCommands,
        ].map((action) => ({ ...action, section: "Navigation" })),
        ...toolCommands.map((action) => ({ ...action, section: "Tools" })),
        ...[browseArchiveCommand, ...fileUtilityCommands].map((action) => ({ ...action, section: "Files" })),
        ...updateCommands.map((action) => ({ ...action, section: "Help" })),
      ] } },
    { label: "Options", items: [commandWithIcon(Settings2, "settings"), commandWithIcon(preferences.hidden ? Eye : EyeOff, "hidden")] },
    paneMenu("right"),
    { label: "Help", items: [menuCommand("help"),
      ...(installedRelease ? [{ label: "What's new", run: () => setModal({ kind: "whatsNew" }) }] : []),
      { label: "About", run: () => setModal({ kind: "about" }) },
      ...updateCommands,
      { label: "Open error log", separatorBefore: true, run: () => void openErrorLog() }] },
  ];

  const showFileActions = !showingGit && !gitChangesActive && !environmentActive && !recentActive && activeDocument === null;
  const showGitChangeActions = panesAvailable && gitChangesActive && activeDocument === null;
  const resizeInDocuments = !preferences.showStatusBar && documents.length > 0;
  const resizeInFileActions = !preferences.showStatusBar && !resizeInDocuments && (showFileActions || showGitChangeActions);
  const terminalPlaceholder = terminalShown && !fileOpensVisible && activeDocument === null ?
    <section className="terminal-card" data-compact={compactTerminal || undefined} data-font-zoom="terminal" data-help-topic="terminal" aria-label={t("Terminal")}>
      <header><h2>{t("Terminal")}</h2><Button type="button" data-file-opens onClick={showFileOpens}>{t("File opens")}</Button></header>
      <div className={terminalKey ? "pane-empty" : "pane-empty terminal-empty"} role="status">{t(terminalKey ? "Opening terminal…" : "Choose a local or SSH folder to open a terminal.")}</div>
    </section> : null;

  function renderFilePane(side: Side, bindings?: EnvironmentPaneBindings) {
    return <Pane key={swappedPanes ? opposite(side) : side} side={side}
      active={active === side && (!!bindings || !environmentPanels[side])}
      covered={bindings ? environmentPaneCovered(side) : paneCovered(side)}
      layout={preferences.layout} showHidden={preferences.hidden} rightClickSelection={preferences.rightClickSelection}
      pane={paneSizes[side] ? { ...panes[side], backgroundSizes: paneSizes[side] } : panes[side]}
      entries={entries[side]} fileTypes={fileTypes} locations={locations} addressPlace={treeFolder(side)}
      repositories={gitPanes[side].roots} gitListing={gitPanes[side].listing} gitUnavailable={!!gitPanes[side]?.unavailable}
      fileView={trees[side].enabled ? "tree" : "list"} onFileView={(view) => void setFilePaneView(side, view)}
      onTreeBranch={(entry) => toggleTreeBranch(side, entry)} folderSizes={folderSizes[side]}
      onFolderSizes={() => {
        const place = panes[side].place;
        if (place?.kind === "googleDrive") {
          measure(side, place, lists[side].filter(({ googleDrive }) => googleDrive?.directory));
        } else {
          setFolderSizesEnabled((before) => ({ ...before, [side]: !before[side] }));
        }
      }}
      preserveScroll={showingGit || side === gitChangesSide || !!environmentPanels[side] || !!analysisPanes[side] || !!diskPanes[side]}
      onAnalyze={(place) => openSpaceAnalyzer(side, place)} spaceDisabled={showingEnvironment}
      modeId={preferences.selectedPanelModes[side]} mode={preferences.panelModes[preferences.selectedPanelModes[side]]}
      sortAvailable={!sorts[side].pending && sorts[side].canSort(sortMode(panes[side].sort.column))} sortPending={sorts[side].pending}
      onGroupLayout={(rows, capacity) => {
        rowsPerGroup.current[side] = rows;
        groupPageSize.current[side] = capacity;
      }}
      onPage={(capacity, direction) => moveGroupPage(side, capacity, direction)}
      rename={rowRename?.side === side && !panes[side].search &&
        (rowRename.treeKey ? trees[side].enabled : sameRenameLocation(panes[side].place, rowRename.place))
        ? { name: rowRename.name, rowKey: rowRename.treeKey ?? rowRename.name,
          onCancel: () => closeRowRename(side), onSave: (name) => submitRowRename(rowRename, name) } : undefined}
      activate={() => setActive(side)} onRow={(entry, range, mark) => selectRow(side, entry, range, mark)}
      onRightClickMark={(names, mark) => setRightClickMarks(side, names, mark)}
      onQuickMatch={(name) => updatePane(side, (pane) => pane.selected === name ? pane : { ...pane, selected: name })}
      recentLocations={recentLocations} onOpenRecent={(location) => void openRecent(side, location)}
      fileOpenFeedback={<FileOpenFeedback attempts={fileOpens.notices.filter((attempt) => attempt.side === side)} onDismiss={fileOpens.dismiss} />}
      onOpen={(entry) => open(side, entry)} onPath={(path) => {
        const place = panes[side].place;
        showProcesses(side, false);
        if (isFileServer(place)) {
          if (!path.startsWith("/")) {
            setStatus({ text: place.kind === "ssh" ? "Enter an absolute SSH path starting with /." :
              "Enter an absolute FTP path starting with /.", error: true });
            return;
          }
          const destination = { ...place, segments: path.split("/").filter(Boolean) };
          if (trees[side].enabled) void navigateTree(side, destination, true);
          else void load(side, destination);
        } else if (trees[side].enabled) void navigateTree(side, filesystemPlace(path), true);
        else void load(side, filesystemPlace(path));
      }}
      onLocalLocation={(location) => openPaneSource(side, location)}
      placesBar={placesBar} placesDropTarget={placesDropTarget === side}
      onOpenPlaceShortcut={(shortcut) => { void openFolderShortcut(side, shortcut); }} onRemovePlace={removePlace}
      onReorderPlaces={(order) => savePlacesBar({ ...placesBar, order })}
      onStartPlaceReorder={(key, name, event) => startPlaceReorder(side, key, name, event)}
      onPathAncestor={(place) => {
        showProcesses(side, false);
        if (trees[side].enabled && supportsFileTree(place)) void navigateTree(side, place, true);
        else void load(side, place);
      }}
      onOpenConnections={(source) => openConnections(side, source)}
      onAddConnection={(source) => editConnection(side, source)}
      onReconnectGoogleDrive={() => { void reconnectGoogleDrive(side); }}
      onCreateCollection={() => {
        const place = panes[side].place;
        if (place?.kind === "collection") setModal({ kind: "mkdir", side, place });
      }}
      onCopyPath={copyPath}
      onHistory={(offset) => history(side, offset)} onParent={parentAction(side)} onRefresh={() => refresh(side, true)}
      onRetryWorkspaceLocation={failedRemote.current[side] || failedFtp.current[side] ? () => retryWorkspaceLocation(side) : undefined}
      onDismissError={() => {
        updatePane(side, (pane) => ({ ...pane, error: "", elevationPath: undefined, deniedSshListing: undefined }));
        requestAnimationFrame(() => focus(side));
      }} onRetryWithSudo={() => {
        const target = panes[side].deniedSshListing;
        if (target) setModal({ kind: "sudoBrowse", side, target });
      }}
      onCancelFolderOperation={() => {
        if (cancelFolderOperation(side)) requestAnimationFrame(() => focus(side));
      }} cancelFolderShortcut={shortcuts.cancelMeasure}
      onCloseResults={() => closeResults(side)}
      onStartDrag={(entry, event) => startDrag(side, entry, event)} dropTarget={dropTarget === side}
      processView={processPanels[side]} onProcesses={(visible) => showProcesses(side, visible)}
      processContextMenuShortcut={shortcuts.processContextMenu}
      fileContextMenuShortcut={shortcuts.fileContextMenu}
      onShowExecutable={(path) => revealProcessExecutable(side, path)}
      onProcessFeedback={(text, error) => setStatus({ text, error })}
      onContext={(x, y, entry, held) => contextActions(side, x, y, entry, held)}
      onRevealResult={(entry) => {
        const item = paneItem(panes[side], entry);
        if (item) revealResult(side, item.place, item.entry.name);
      }}
      onFilter={(filter) => updatePane(side, (pane) => ({ ...pane, filter }))} onSort={(column) => sort(side, column, true)}
      sourceMenu={paneSources(side)} fontSize={preferences.viewFontSizes[side]} {...(bindings && {
        addressPlace: undefined, rename: undefined, repositories: undefined, gitListing: undefined, gitUnavailable: false, locations: [],
        fileView: "list", processView: null, dropTarget: false, preserveScroll: false,
        folderSizes: { ...folderSizes[side], active: false, branchActive: false, scanning: false, support: false, error: undefined },
        fileOpenFeedback: null, onGroupLayout: ignoreVirtualPane, onPage: ignoreVirtualPane,
        sortAvailable: true, sortPending: false,
        onStartDrag: ignoreVirtualPane, onPath: ignoreVirtualPane, onLocalLocation: ignoreVirtualPane,
        onRetryWorkspaceLocation: undefined, onAnalyze: undefined,
        sourceMenu: paneSources(side, "environment"),
        ...bindings,
      } as const)} />;
  }

  return (
    <ElevationContext value={{ open: openAdministrator, administrator }}>
    <div data-font-zoom="ui" className={`app${terminalVisible ? " has-terminal" : ""}${panelsHidden ? " panels-hidden" : ""}${activeDocument !== null ? " document-active" : ""}`}
      data-layout={preferences.layout} data-status-bar={preferences.showStatusBar ? undefined : "hidden"}
      style={{ "--terminal-height": `${terminalShare}fr`, "--panes-height": `${100 - terminalShare}fr` } as CSSProperties}
      onKeyDown={keyDown} onKeyDownCapture={documentKeys}
      onFocusCapture={(event) => {
        const terminalFocused = hasTerminalShortcutFocus(event.target);
        if (terminalFocused && !hasTerminalShortcutFocus(event.relatedTarget)) terminalReturnSide.current = active;
        setTerminalInputFocused(terminalFocused);
      }}
      onBlurCapture={(event) => {
        if (hasTerminalShortcutFocus(event.target) && !hasTerminalShortcutFocus(event.relatedTarget)) setTerminalInputFocused(false);
      }}
      onPointerMove={moveDrag} onPointerUp={finishDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}>
      <div className="folder-drag-preview" ref={dragPreview} hidden aria-hidden="true">
        <Folder /><FileGlyph /><img alt="" /><span dir="auto" /><strong />
      </div>
      <header className={windowsClient && isTauri() ? "topbar window-titlebar" : "topbar"} data-help-topic="workspace"
        data-menu-position={preferences.mainMenuAlignment} data-tauri-drag-region={windowsClient && isTauri() ? "deep" : undefined}>
        <div className="brand">
          <img className="brand-icon" src={appIcon} alt="" /><h1 aria-label={administratorTitle}>Dirlume</h1>
          {administrator && <span className="administrator-label" aria-hidden="true"><ShieldAlert />{t("Administrator")}</span>}
        </div>
        <MainMenu ref={mainMenu} groups={menuGroups} shortcut={keyLabel("menu")} hiddenByDefault={!preferences.showMainMenu} />
        <div className="top-actions">
          <Button type="button" className="icon-button donation-button titlebar-donation" aria-label={t("Donate via monobank")}
            data-tauri-drag-region="false" onClick={() => {
              void api.openWebLink(donationUrl).catch((error: unknown) => setStatus({ text: describeError(error), error: true }));
            }}><Coffee aria-hidden="true" /></Button>
          {panesAvailable && formattedPreview && <div className="quick-view-modes" role="group" data-help-topic="quickView" aria-label={t("Quick View format")}>
            <Button aria-pressed={!quickViewSourceText} onClick={() => { setQuickViewSourceText(false); focus(active); }}>{t("Rendered")}</Button>
            <Button aria-pressed={quickViewSourceText} onClick={() => { setQuickViewSourceText(true); focus(active); }}>{t("Source")}</Button>
          </div>}
          <Button className="icon-button" data-help-topic="quickView" aria-label={t("Quick View")} aria-pressed={quickViewSource !== null}
            shortcut={keyLabel("quickView")} disabled={!canToggleQuickView} onClick={() => perform("quickView")}><ScanEye /></Button>
          <Button className="icon-button" data-help-topic="gitView" aria-label={t("Git View")} aria-pressed={showingGit} shortcut={keyLabel("gitView")}
            disabled={!canToggleGitView} onClick={() => perform("gitView")}><GitBranch /></Button>
          <Button className="icon-button" data-help-topic="search" aria-label={t("Find files")} shortcut={keyLabel("search")}
            disabled={!filesAvailable || !pane.place || pane.place.kind === "smbRoot"}
            onClick={() => perform("search")}><Search /></Button>
          <span className="separator" />
          <Button className="icon-button" aria-label={t("Swap panes")} shortcut={keyLabel("swap")}
            disabled={!canSwapPanes} onClick={() => perform("swap")}><ArrowLeftRight /></Button>
          <Button className="icon-button" aria-label={t("Show hidden files")} aria-pressed={preferences.hidden}
            shortcut={keyLabel("hidden")} disabled={showingGit} onClick={() => perform("hidden")}>{preferences.hidden ? <Eye /> : <EyeOff />}</Button>
          <Button className="icon-button" data-help-topic="terminal" aria-label={t("Toggle terminal")} aria-pressed={terminalVisible}
            shortcut={keyLabel("toggleTerminal")} disabled={activeDocument !== null} onClick={toggleTerminal}><TerminalIcon /></Button>
          <Button className="icon-button" aria-label={t(isLightTheme(theme) ? "Switch to favorite dark scheme" : "Switch to favorite light scheme")}
            onClick={() => setPreferences((current) => selectAppearance(current,
              isLightTheme(theme) ? current.systemDarkScheme : current.systemLightScheme))}>
            {isLightTheme(theme) ? <Moon /> : <Sun />}
          </Button>
          {preferences.showTitlebarScheme && <TitlebarScheme schemes={preferences.schemes}
            activeScheme={preferences.activeScheme} theme={preferences.theme}
            onChange={(value) => setPreferences((current) => selectAppearance(current, value))} />}
          <Button className="icon-button" aria-label={t("Options")} shortcut={keyLabel("settings")} onClick={() => perform("settings")}><Settings2 /></Button>
        </div>
        {windowsClient && isTauri() && <WindowControls />}
      </header>
      <main className="workspace" hidden={panelsHidden} data-git-changes-side={gitChangesSide ?? undefined}
        style={{ "--left-pane-width": `${split}fr`, "--right-pane-width": `${100 - split}fr` } as CSSProperties}>
        {(["left", "right"] as const).map((side) => renderFilePane(side))}
        {(["left", "right"] as const).map((side) => recentPanes[side] &&
          <RecentLocationsPane key={swappedPanes ? opposite(side) : side} side={side} active={active === side}
            locations={recentLocations} sourceMenu={paneSources(side)} error={panes[side].error} loading={panes[side].loading}
            onFocus={() => setActive(side)} onClose={() => closeRecent(side)} onOpen={(location) => void openRecent(side, location)}
            onSelection={(location) => { recentSelection.current[side] = location; }}
            onRemove={(location) => setRecentLocations((items) => items.filter((item) => recentLocationKey(item) !== recentLocationKey(location)))}
            onClear={() => setRecentLocations([])} onEdit={(location) => void editRecentConnection(side, location)}
            copyBindings={shortcuts.copy} onCollect={collectionPanes[opposite(side)] ? (location) => {
              const reference = collectionReferenceFromRecent(location);
              if (reference) collectReferences(side, [reference]);
              else setStatus({ text: "This location cannot be added as a folder reference.", error: true });
            } : undefined} />)}
        {(["left", "right"] as const).map((side) => {
          const mode = environmentPanels[side];
          return mode && <Suspense key={swappedPanes ? opposite(side) : side} fallback={<section className={"pane environment-pane environment-" + side} data-pane-side={side}>
            <p className="pane-empty" role="status">{t("Loading environment variables…")}</p>
          </section>}>
            <EnvironmentPane side={side} mode={mode} oppositeTarget={environmentTransferTarget(opposite(side))}
              shortcuts={shortcuts} revision={environmentRevision} onMode={(mode) => showEnvironment(side, mode)}
              onClose={() => showEnvironment(side, null)} renderPane={(bindings) => renderFilePane(side, bindings)}
              onSelection={(selection) => setEnvironmentSelections((before) => ({ ...before, [side]: selection }))}
              onDelete={(scope, name, target) => { void confirmEnvironmentDeletion(scope, name, target); }}
              onTransfer={openEnvironmentTransfer} onStatus={(text, error) => setStatus({ text, error })}
              onChanged={() => setEnvironmentRevision((revision) => revision + 1)} />
          </Suspense>;
        })}
        {gitView && <Suspense fallback={<section className={"pane git-pane git-pane-" + gitView.side}>
          <p className="pane-empty" role="status">{t("Reading Git repository…")}</p>
        </section>}>
          <GitView key={gitView.path} side={gitView.side} path={gitView.path} file={gitView.file} refresh={gitRefresh} menuShortcut={shortcuts.gitContextMenu}
            compareShortcuts={{ previousShortcut: shortcuts.previousChange, nextShortcut: shortcuts.nextChange, swapShortcut: shortcuts.swap }}
            onOpen={openDocument} canEdit={(file) => imageType(file.name) ? canEditImage(file) : writableTextPlace(file.place, file.extension)}
            onOpenDiff={(target) => openGitDiff(opposite(gitView.side), target)}
            onOpenInspection={showGitInspection}
            onOpenWorktree={(path) => setGitView((current) => current && { ...current, path, file: undefined })}
            onTerminal={openGitTerminal}
            onRefresh={() => setGitRefresh((revision) => revision + 1)} onClose={closeGitView} />
        </Suspense>}
        {(["left", "right"] as const).map((side) => {
          const target = currentDiskTarget(side);
          return target && <DiskInformation key={side + (target.kind === "connections" ? target.source : placeKey(target))}
            side={side} target={target} active={active === side} onFocus={() => setActive(side)}
            light={isLightTheme(theme)} markdownSize={preferences.viewFontSizes.markdown} mermaidScale={preferences.mermaidScale}
            onClose={() => closeDiskInformation(side)} onScan={(root) => openSpaceAnalyzer(side, root, true, root.kind === "googleDrive" ? "treemap" : "sunburst")}
            onViewReadme={(name) => {
              if (target.kind === "local") openDocument({ place: localPath(target.path), name }, false, { fromPane: opposite(side) });
            }} />;
        })}
        {(["left", "right"] as const).map((side) => {
          const analyzer = analysisPanes[side];
          return analyzer && <Suspense key={analyzer.id} fallback={<section className={"pane space-analyzer space-analyzer-" + side} data-pane-side={side}>
            <p className="pane-empty" role="status">{t("Scanning…")}</p>
          </section>}>
            <SpaceAnalyzer ref={(view) => { analysisHandles.current[side] = view; }} side={side} place={analyzer.root}
              currentFolder={analyzer.location.place} navigation={analyzer.navigation} active={active === side} layout={preferences.layout}
              fontSize={preferences.viewFontSizes[side]}
              initialView={analyzer.initialView} onViewChoice={(view) => {
                setPreferences((current) => ({ ...current, spaceAnalyzerView: view }));
                setAnalysisPanes((current) => current[side]?.id === analyzer.id ?
                  { ...current, [side]: { ...current[side], initialView: view } } : current);
              }}
              shortcuts={shortcuts} operationsAvailable={!busy && !modal}
              rightClickSelection={preferences.rightClickSelection}
              onItemAction={(items, command) => spaceItemAction(side, items, command)}
              authorize={folderScanSudo.authorize}
              resolvePlace={resolveSpacePlace} onClose={() => closeSpaceAnalyzer(side)} onFocus={() => setActive(side)}
              onNavigate={(place) => navigateAnalysis(side, place, true)}
              onLocation={(location) => selectAnalysisLocation(side, analyzer.id, location)}
              onReveal={(place, reveal) => revealSpace(side, place, reveal)} />
          </Suspense>;
        })}
        {panesAvailable && previewSide && <Suspense fallback={<section className={`pane quick-view quick-view-${previewSide}`} data-pane-side={previewSide}>
          <p className="pane-empty" role="status">{t("Loading preview…")}</p>
        </section>}>
          <QuickView side={previewSide} file={previewFile} fileKey={previewKey} name={previewName}
            environment={environmentPreview ? { selection: previewVariable, revision: environmentRevision } : undefined}
            message={previewMessage} source={quickViewSourceText} light={isLightTheme(theme)} markdownSize={preferences.viewFontSizes.markdown}
            mermaidScale={preferences.mermaidScale} onFocusFiles={() => focus(active)}
            onPrevious={!environmentPreview && previousPreview ? () => navigateQuickView(previousPreview) : undefined}
            onNext={!environmentPreview && nextPreview ? () => navigateQuickView(nextPreview) : undefined}
            previousShortcut={keyLabel("quickViewPrevious")} nextShortcut={keyLabel("quickViewNext")} />
        </Suspense>}
        {panesAvailable && gitChanges && gitChangesSide && <GitChangesPane key={JSON.stringify(gitChanges)}
          side={gitChangesSide} directory={gitChanges.path} active={active === gitChangesSide} shortcuts={shortcuts}
          actionbar={showGitChangeActions ? actionbar : null} showActionIcons={!preferences.hideActionButtonIcons}
          fileTypes={fileTypes} statusColors={preferences.gitStatusColors} fileRevision={fileRevision}
          onFocus={() => setActive(gitChangesSide)} onClose={closeGitChanges}
          onFileAction={(command, root, files, row) => gitChangesFileAction(gitChangesSide, command, root, files, row)}
          onGitChanged={fileLocationsChanged}
          onInspect={(target) => target.action === "diff" ? openGitDiff(gitChangesSide, { ...target, action: "diff" }) :
            setModal({ kind: "gitPane", side: gitChangesSide, target })} />}
        {sourceMenu && paneCovered(sourceMenu.side) &&
          (!environmentPanels[sourceMenu.side] || environmentPaneCovered(sourceMenu.side)) && paneSources(sourceMenu.side, "overlay")}
        {terminalShown && !panelsHidden && <div className="terminal-divider" role="separator" data-help-topic="workspace"
          aria-label={t("Resize terminal")} aria-orientation="horizontal" aria-valuenow={Math.round(terminalShare)} tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            const bounds = terminalBounds();
            if (!bounds || bounds.maximum < bounds.minimum) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            terminalDrag.current = { ...bounds, y: event.clientY };
          }}
          onPointerMove={(event) => {
            const start = terminalDrag.current;
            if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const height = Math.min(start.maximum, Math.max(start.minimum, start.height + start.y - event.clientY));
            if (start.height + start.y - event.clientY <= start.minimum) collapseTerminal();
            else storeTerminalHeight(height, start.available);
          }}
          onLostPointerCapture={() => { terminalDrag.current = null; }}
          onKeyDown={(event) => {
            if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
                (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
            event.preventDefault();
            event.stopPropagation();
            resizeTerminal(event.key === "ArrowUp" ? 1 : -1);
          }} />}
        <SplitDivider label={t("Pane divider")} className="pane-divider" value={split} onResize={setSplit} />
      </main>
      {documentTabs.render(documents.map(({ id, file, editing, viewingDraft, position, bookmarkJump, codeJump, back, forward, imageOrigin, imageIndex, imageEditorOpened, imageRevision = 0, diagnosticLog, missingFromDisk }) => {
          const documentKey = JSON.stringify([id, placePath(file.place), file.name]);
          const documentActive = documentTabs.isVisible(id);
          const mount = (contents: React.ReactNode) => <DocumentTabSurface key={documentKey}
            id={id} visible={documentActive} owner={documentTabs.detached[id]?.content.ownerDocument} slot={() => documentTabs.mount(id)}
            foreground={activeDocument === id}
            captureRef={documentTabs.captureRef}
            activate={() => { if (!documentTabs.detached[id] && activeDocument !== id) selectDocument(id); }}>{contents}</DocumentTabSurface>;
          if (imageType(file.name)) {
            const candidates = documentActive ? imagesInPane(imageOrigin ?? active, file) : [];
            const index = candidates.findIndex((image) => sameDocumentFile(file, image));
            const current = index >= 0 ? index : Math.max(0, imageIndex ?? 0);
            const editable = file.place.kind === "local" && canEditImage(file);
            const mode = (editing: boolean) => setDocuments((current) => current.map((tab) => tab.id === id
              ? { ...tab, editing, imageEditorOpened: true } : tab));
            function afterConfirmation(run: () => void, canceled?: () => void) {
              const editor = imageEditors.current.get(id);
              if (!editor) run();
              else void editor.confirmClose().then((confirmed) => { if (confirmed) run(); else canceled?.(); });
            }
            const close = () => afterConfirmation(() => closeDocument(id), () => documentTabs.cancelClose(id));
            return mount(<>
              {!editing && <ImageDocument key={imageRevision} file={file} active={documentActive} shortcuts={shortcuts} revision={imageRevision}
                previous={candidates[current - 1]} next={candidates[index >= 0 ? current + 1 : current]}
                onNavigate={(image) => afterConfirmation(() => {
                  setDocumentDirty(id, false);
                  setDocuments((current) => current.map((tab) => tab.id === id
                    ? { ...tab, file: image, imageIndex: candidates.indexOf(image), imageEditorOpened: false } : tab));
                })} onEdit={() => mode(true)} onClose={close} />}
              {(editing || imageEditorOpened) && editable && file.place.kind === "local" && <ImageEditor
                ref={(handle) => { if (handle) imageEditors.current.set(id, handle); else imageEditors.current.delete(id); }}
                directory={file.place.path} name={file.name} active={documentActive && editing} shortcuts={shortcuts}
                revision={imageRevision} missingFromDisk={missingFromDisk}
                onSwitch={() => mode(false)} onClose={close} onDirty={(dirty) => setDocumentDirty(id, dirty)} onSaved={(replaced) => {
                  if (gitView) setGitRefresh((revision) => revision + 1);
                  if (replaced) setDocuments((current) => current.map((tab) => sameDocumentFile(tab.file, file)
                    ? { ...tab, imageRevision: (tab.imageRevision ?? 0) + 1 } : tab));
                  for (const side of ["left", "right"] as const) if (!latest.current[side].sudoListing) refresh(side);
                  setStatus({ text: replaced ? t("The original image was replaced.") : t("Image copy saved."), error: false });
                }} />}
            </>);
          }
          return mount(
          <TextWindow
            file={file} editing={editing} viewingDraft={viewingDraft} active={documentActive} theme={theme}
            diagnosticLog={diagnosticLog} missingFromDisk={missingFromDisk}
            onMoveLogToMain={diagnosticLog && documentTabs.detached[id] ? () => documentTabs.reattach(id) : undefined}
            onSavedCopy={(path) => followSavedCopy(id, file, path)}
            editorNavigation={editing ? { jump: codeJump, canBack: codeHistory.length > 0, back: navigateCodeBack,
              symbolsOpen: editorSymbolsOpen, setSymbolsOpen: setEditorSymbolsOpen,
              problemsOpen: editorProblemsOpen, setProblemsOpen: setEditorProblemsOpen,
              shellCheck: preferences.shellCheckEnabled, roslynChecks: preferences.roslynChecksEnabled,
              follow: (target, origin) => followCodeTarget(id, file, target, origin) } : undefined}
            fileBookmarks={fileBookmarks} draftLineBookmarks={bookmarkDrafts[id]?.lines} bookmarkJump={bookmarkJump} onBookmark={addFileBookmark}
            onUpdateLineBookmarks={(path, change) => updateBookmarkDraft(id, path, change)} onResetLineBookmarks={() => clearBookmarkDraft(id)}
            onFileBookmarks={showFileBookmarks}
            viewerContentWidth={preferences.viewerContentWidth} viewerMarkdownContentWidth={preferences.viewerMarkdownContentWidth}
            showViewerToolbar={preferences.showViewerToolbar}
            mermaidScale={preferences.mermaidScale}
            colors={scheme?.colors}
            shortcuts={shortcuts}
            fontSizes={preferences.viewFontSizes}
            textTabWidth={preferences.textTabWidth} showTextWhitespace={preferences.showTextWhitespace}
            onToggleTextWhitespace={() => setPreferences((previous) => ({ ...previous, showTextWhitespace: !previous.showTextWhitespace }))}
            onOptions={(section) => openSettings(section ?? (editing && !viewingDraft ? "editor" : "viewer"))}
            onCopyPath={copyPath}
            onSwitchMode={({ reopenAsViewer } = {}) => setDocuments((current) => current.map((tab) => {
              if (tab.id !== id) return tab;
              if (reopenAsViewer) return { ...tab, editing: false, viewingDraft: false };
              // Keep the editor session mounted so previewing retains its draft and undo history.
              if (tab.editing) return { ...tab, viewingDraft: !tab.viewingDraft };
              return { ...tab, editing: true, position: undefined, bookmarkJump: undefined, back: undefined, forward: undefined };
            }))}
            position={position} canGoBack={!!back?.length} canGoForward={!!forward?.length}
            onNavigate={(direction, scrollTop) => navigateMarkdown(id, direction, scrollTop)}
            onOpenDocument={(target, newTab, next, scrollTop) => {
              if (newTab || (editing && target !== file)) openDocument(target, false, { position: next, origin: { kind: "document", id } });
              else if (editing) setDocuments((current) => current.map((tab) => tab.id === id ? { ...tab, position: next } : tab));
              else followMarkdownLink(id, file, target, next ?? { scrollTop: 0 }, scrollTop);
            }}
            onDirtyChange={(dirty) => setDocumentDirty(id, dirty)}
            onSaved={() => {
              const draft = bookmarkDrafts[id];
              if (draft) {
                setFileBookmarks((items) => replaceLineBookmarks(items, draft.path, draft.lines));
                clearBookmarkDraft(id);
              }
              if (isFileServer(file.place)) invalidateDirectories({ kind: file.place.kind, id: file.place.profileId });
              if (gitView) setGitRefresh((revision) => revision + 1);
              if (editing && file.place.kind !== "local") {
                // A remote Viewer reloads after a save because it has no local directory watch.
                setDocuments((current) => current.map((tab) => !tab.editing && sameDocumentFile(tab.file, file)
                  ? { ...tab, file: { ...tab.file } } : tab));
              }
              for (const side of ["left", "right"] as const) if (!latest.current[side].sudoListing) refresh(side);
            }} onClose={() => closeDocument(id)} onCloseCanceled={() => documentTabs.cancelClose(id)} />
          );
        }), showDocumentInFiles)}
      <Suspense fallback={terminalPlaceholder}>
        {Object.entries(terminals).map(([key, session]) => (
          <TerminalPanel key={session.id} session={session} mcpTerminals={mcpTerminals.current}
            directory={key === terminalKey && terminalPlace && !processPanels[active] ? placePath(terminalPlace) : null}
            directoryRequest={key === terminalKey ? gitView?.terminal?.request : undefined}
            visible={key === terminalKey && terminalShown && !fileOpensVisible && activeDocument === null}
            compact={compactTerminal} theme={theme} scheme={scheme} debugMode={preferences.debugMode}
            fontSize={preferences.viewFontSizes[compactTerminal ? "command" : "terminal"]}
            history={localTerminalHistory} commandHistory={commandTexts}
            rowHeight={terminalRowHeight} focusRequested={terminalFocus}
            focusHint={!preferences.showStatusBar && key === terminalKey ? terminalFocusHint : undefined}
            watchEnvironment={session.kind === "local" && !session.userMenu && preferences.refreshEnvironment}
            copyShortcut={shortcuts.copyTerminalText} pasteShortcut={shortcuts.pasteTerminalText} pasteOnRightClick={preferences.terminalPasteOnRightClick}
            selectionShortcuts={shortcuts}
            onClipboardError={(error) => setStatus({ text: describeError(error), error: true })}
            onTerminalError={(message) => setStatus({ text: message, error: true })}
            onDisconnected={session.kind === "ssh" ? () => { void checkSshTerminal(session); } : undefined}
            pendingCommands={pendingCommands[session.id] ?? noCommands}
            onCommandsQueued={(count) => setPendingCommands((commands) => ({ ...commands,
              [session.id]: (commands[session.id] ?? []).slice(count),
            }))}
            onCommandSubmitted={(text) => recordCommand(text, session.kind === "local" && session.shell === "cmd" ? undefined : session.kind)} onDirectoryChange={(path) => followShellDirectory(session, path)}
            onRestart={session.kind === "local" && !session.userMenu && terminalPlace?.kind === "local"
              ? () => openTerminal(true, terminalPlace, session.id) : undefined}
            onFileOpens={showFileOpens}
            returnShortcut={shortcuts.returnToFilePane} onReturnToPane={returnFromTerminal}
            onPromptKey={key === terminalKey ? terminalPromptKey : undefined}
            onDraftSubmitted={compactTerminal ? () => setTerminalShare(terminalHeight) : undefined}
            onRunFinished={fileLocationsChanged}
            onClose={() => {
              dropTerminal(key);
              collapseTerminal();
              requestAnimationFrame(() => focus(active));
            }} />
        ))}
        {!(terminalKey && terminals[terminalKey]) && terminalPlaceholder}
      </Suspense>
      {terminalVisible && fileOpensVisible && activeDocument === null &&
        <FileOpensTerminal history={fileOpens.history} onBack={backFromFileOpens} onClose={collapseTerminal} />}
      <div className="actionbar-row" hidden={!showFileActions && !showGitChangeActions}>
        <nav ref={setActionbar} className="actionbar" data-help-topic={showGitChangeActions ? "gitView" : "operations"}
          data-git-changes-actions={showGitChangeActions || undefined} data-button-width={preferences.actionButtonWidth}
          aria-label={t(showGitChangeActions ? "Git Changes actions" : "File actions")}>
          {showFileActions && <>
            {processPanels[active] ? <Button type="button" onClick={() => showProcesses(active, false)}>{t("Back to files")}</Button> :
              fileActions.map(({ command, label, Icon, disabled }) => (
              <Button key={command} data-command={command} disabled={disabled} onClick={() => perform(command)} shortcut={keyLabel(command)}
                aria-keyshortcuts={shortcuts[command].join(" ") || undefined}>
                {keyLabel(command) && <kbd aria-hidden="true" data-shortcut={keyLabel(command)}>{compactShortcut(shortcuts[command][0])}</kbd>}
                {!preferences.hideActionButtonIcons && <Icon />}<span>{t(label)}</span>
              </Button>
            ))}
            <Button type="button" aria-pressed={terminalVisible} onClick={toggleTerminal} shortcut={keyLabel("toggleTerminal")}>
              {!preferences.hideActionButtonIcons && <TerminalIcon />}<span>{t("Terminal")}</span>
              {keyLabel("toggleTerminal") && <kbd aria-hidden="true">{keyLabel("toggleTerminal")}</kbd>}
            </Button>
          </>}
        </nav>
        {resizeInFileActions && <WindowResizeMarker />}
      </div>
      {documentTabs.bar(resizeInDocuments && <WindowResizeMarker />, () => selectDocument(null))}
      {preferences.showStatusBar ? <footer data-help-topic="workspace" className={`statusbar${status.error ? " danger" : ""}`}>
        <span className="statusbar-message" role={status.error ? "alert" : "status"} data-tooltip={errorText(status.text)}>
          {errorText(status.text)}
        </span>
        {terminalFocusHint}
        <span className="statusbar-location">{pane.place?.kind === "collection" ? t("Collections") :
          pane.place?.kind === "connections" ? t("Saved connections") : pane.place?.kind === "archive" ? t(pane.place.address) :
          pane.place?.kind === "environment" ? folderLabel(pane.place) :
          pane.place && pane.place.kind !== "local" && pane.place.kind !== "smbRoot" ? pane.place.address :
            smbHost(pane.place) ?? t("Local file system")}</span>
        <WindowResizeMarker />
      </footer> : <>
        <StatusFeedback status={status} />
        {!resizeInDocuments && !resizeInFileActions && <WindowResizeMarker />}
      </>}
      {modal?.kind === "settings" && <Settings initialPage={modal.page} preferences={preferences}
        onPick={() => new Promise((resolve) => setLocalAppearancePick(() => resolve))} onChange={applyPreferences} onClose={() => setModal(null)} />}
      {localAppearancePick && <AppearancePicker onFinish={(pick) => {
        setLocalAppearancePick(null);
        localAppearancePick(pick);
      }} />}
      {modal?.kind === "exit" && (
        <Dialog title={t("Unsaved changes")} tone="warning" onClose={() => setModal(modal.update ? { kind: "update", update: modal.update } : null)}>
          <div className="dialog-body"><p>{t(modal.update ? "Some editors have unsaved changes. Discard them and install the update?" :
            "Some editors have unsaved changes. Discard them and exit Dirlume?")}</p></div>
          <footer className="dialog-footer">
            <Button type="button" data-initial-focus onClick={() => setModal(null)}>{t("Keep working")}</Button>
            <Button type="button" className="alert-confirm" onClick={() => void confirmExit(modal.update)}>
              {t(modal.update ? "Discard changes and update" : "Discard changes and exit")}</Button>
          </footer>
        </Dialog>
      )}
      {modal?.kind === "update" && (
        <Dialog title={t("Update available")} onClose={() => setModal(null)}>
          <div className="dialog-body transfer-body">
            <p>{t("Dirlume {0} is available.", modal.update.version)}</p>
            <ReleaseNotes release={modal.update} onError={(text) => setStatus({ text, error: true })} />
            {modal.update.kind === "debian" && <>
              <p>{t("Download the Debian package and run this command in the download folder.")}</p>
              <code>sudo apt install ./{modal.update.url.split("/").at(-1)}</code>
            </>}
          </div>
          <footer className="dialog-footer">
            <Button type="button" data-initial-focus onClick={() => setModal(null)}>{t("Later")}</Button>
            <Button type="button" className="primary" onClick={() => {
              if (modal.update.kind === "install" && dirtyDocuments.current.size) void requestExit(modal.update);
              else installUpdate(modal.update);
            }}>{t(modal.update.kind === "debian" ? "Download Debian package" : "Install and restart")}</Button>
          </footer>
        </Dialog>
      )}
      {modal?.kind === "whatsNew" && installedRelease && (
        <Dialog title={t("What's new")} onClose={dismissWhatsNew}
          footer={<Button type="button" data-initial-focus onClick={dismissWhatsNew}>{t("Close")}</Button>}>
          <div className="dialog-body transfer-body">
            <p>{t("Dirlume {0}", installedRelease.version)}</p>
            <ReleaseNotes release={installedRelease} onError={(text) => setStatus({ text, error: true })} />
          </div>
        </Dialog>
      )}
      {modal?.kind === "upToDate" && (
        <UpToDateDialog onClose={() => setModal(null)} />
      )}
      {modal?.kind === "installUpdate" && (
        <Dialog title={t("Installing update")}>
          <div className="dialog-body transfer-body">
            <p>{t("Downloading and verifying Dirlume {0}…", modal.version)}</p>
            <progress aria-label={t("Update download progress")} max={updateProgress?.total || 1}
              value={updateProgress?.total ? updateProgress.downloaded : undefined} />
            {updateProgress && <p>{t("{0} transferred", formatSize(updateProgress.downloaded))}</p>}
          </div>
        </Dialog>
      )}
      {modal?.kind === "collectionExport" && <Dialog title={t("Copy from collection")}
        onClose={() => { modal.stop.abort(); setModal(null); requestAnimationFrame(() => focus(modal.side)); }}>
        <div className="dialog-body"><p role="status">{t("Checking original files and folders…")}</p></div>
      </Dialog>}
      {modal?.kind === "collectionArchivePassword" && <ArchivePasswordDialog onOpen={modal.submit} onClose={modal.cancel} />}
      {modal?.kind === "transfer" && (
        <TransferDialog transfer={modal.transfer} side={modal.side} showHidden={preferences.hidden}
          onStarted={modal.transfer.items.some(({ sourceKey }) => sourceKey !== undefined)
            ? () => rememberOperationMarks(modal.side) : undefined}
          onItemCompleted={(item, moved) => {
            if (item.sourceKey !== undefined) completeOperationItem(modal.side, item.sourceKey, moved);
          }}
          onRename={modal.transfer.kind === "move" && !panes[modal.side].search && modal.transfer.items.length === 1 &&
            canRenameTransferItem(modal.transfer.items[0]) ? (name) => renameTransferItem(modal.side, modal.transfer.items[0], name) : undefined}
          onClose={() => {
          modal.temporary?.forEach(disconnect);
          setModal(null);
          if (modal.transfer.collection) requestAnimationFrame(() => focus(modal.side));
        }}
          onFinished={(success, movedPaths, resolved) => {
            if (movedPaths.length) {
              const removed = new Set(movedPaths);
              removeSearchMatches(modal.side, (match) => removed.has(match.relativePath));
            }
            const destination = resolved ? resolved.remote : modal.transfer.remoteDestination;
            if (destination) invalidateDirectories({ kind: destination.kind, id: destination.profileId });
            if (modal.transfer.kind === "move") {
              for (const { place } of modal.transfer.items) {
                if (isFileServer(place)) invalidateDirectories({ kind: place.kind, id: place.profileId });
              }
            }
            if (destination?.kind === "ssh") {
              setSshUploadRefresh(destination.id);
              if (modal.transfer.kind === "move") refresh(modal.side);
            } else fileLocationsChanged();
            if (success) setStatus({ text: "Transfer complete" });
          }} />
      )}
      {modal?.kind === "fileHistory" && (
        <FileHistoryDialog initial={modal.direction} onClose={() => { setModal(null); requestAnimationFrame(() => focus(active)); }}
          onChanged={fileLocationsChanged} />
      )}
      {modal?.kind === "userMenu" && <UserMenuDialog context={modal.context} canRun={!!modal.target} onRun={runUserMenu}
        commandSyntax={modal.target ? windowsClient && modal.target.kind === "local" ? "PowerShell" : "Shell" : "plain"}
        onClose={() => { setModal(null); requestAnimationFrame(() => focus(modal.side)); }} />}
      {modal?.kind === "search" && (
        <SearchDialog root={modal.place} showHidden={preferences.hidden} onClose={() => setModal(null)}
          onReveal={(directory, name) => revealResult(modal.side, directory, name)}
          onShowResults={(query, matches, incomplete, selected) => {
            const { side } = modal;
            cancelScan(side);
            selectionAnchor.current[side] = null;
            updatePane(side, (pane) => showSearchResults(pane, query, matches, incomplete, selected));
            setModal(null);
            setPanelsHidden(false);
            setActive(side);
            requestAnimationFrame(() => focus(side));
          }} />
      )}
      {modal?.kind === "about" && <AboutDialog onClose={() => setModal(null)} onOpenGuide={() => {
        setModal(null);
        setHelpTopic("files");
      }} />}
      {folderScanSudo.prompt}
      {treeBrowseSudo.prompt}
      {modal?.kind === "sudoBrowse" && <SudoDialog operation="browse" address={modal.target.place.address}
        path={placePath(modal.target.place)} onClose={() => { setModal(null); requestAnimationFrame(() => focus(modal.side)); }}
        onConfirm={async (password) => {
          const { place, action, reveal } = modal.target;
          await load(modal.side, place, action, reveal, password);
        }} />}
      {modal?.kind === "mcp" && <McpDialog onClose={() => setModal(null)} />}
      {modal?.kind === "gitPane" && ("kind" in modal.target ? <GitCommitDiff target={modal.target}
        shortcuts={{ previousShortcut: shortcuts.previousChange, nextShortcut: shortcuts.nextChange, swapShortcut: shortcuts.swap }}
        onClose={() => setModal(null)} /> : <GitPaneInspection target={modal.target}
        shortcuts={{ previousShortcut: shortcuts.previousChange, nextShortcut: shortcuts.nextChange, swapShortcut: shortcuts.swap }}
        onClose={() => { setModal(null); requestAnimationFrame(() => focus(modal.side)); }} />)}
      {modal?.kind === "commandHistory" && <CommandHistory commands={historyItems} onClose={() => setModal(null)}
        onChoose={(line) => {
          historyIndex.current = -1;
          setModal(null);
          requestAnimationFrame(() => editTerminalDraft(line, true));
        }} />}
      {fileMenu && !modal && (() => {
        const { side, x, y, entry, git, paneGit } = fileMenu;
        const state = panes[side];
        const canReviewGit = !!gitChangesPath(side, entry ?? null);
        const item = entry ? paneItem(state, entry) : null;
        const useMarks = !!entry && state.marked.includes(entry.name);
        const itemCount = useMarks ? state.marked.length : 1;
        const single = itemCount === 1;
        const archivePath = single ? localArchivePath(item) : undefined;
        const systemOpen = single && item?.place.kind === "local" && !item.entry.directory && !smbHost(item.place)
          ? { place: item.place, name: item.entry.name } : null;
        const document = single ? fileFor(side, entry) : null;
        const editableDocument = single ? documentForItem(item, true) : null;
        const scriptFile = item && !item.entry.directory && /\.sh$/i.test(item.entry.name);
        const scriptSource = scriptFile ? remoteScriptSource(item.place) : null;
        const driveEditor = single ? driveEditorLink(item?.entry) : null;
        const driveLink = driveEditor ?? (single ? item?.entry.googleDrive?.webViewLink : undefined);
        const target = panes[opposite(side)];
        const toCollection = collectionPanes[opposite(side)] !== null;
        const canChange = !!entry && !!item && !state.loading && !busy && (!state.search || !!localSearchRoot(state));
        const canRemove = canChange && fileSourceActions(item.place).remove;
        const trash = item?.place.kind === "googleDrive" || item?.place.kind === "local" && !smbHost(item.place) ? "Move to Trash" :
          item?.place.kind === "kswitcher" || isFileServer(item?.place) && item.place.environment?.recycleBin?.keepDeleted
            ? "Move to remote recycle bin" : null;
        const usesWindowsMenu = windowsClient && isTauri() && item?.place.kind === "local" && !smbHost(item.place);
        const actionLabel = (label: string) => itemCount > 1 ? t("{0} ({1})", t(label), itemCount) : t(label);

        function openGitFile(action: GitFileLaunch["action"]) {
          if (!git) return;
          const file: GitFileLaunch | undefined = action === "diff" ? { action, path: git.path } :
            git.head ? { action, path: git.path, head: git.head } : undefined;
          if (file) {
            setFileMenu(null);
            if (isTauri() && file.action === "blame") showGitInspection({ kind: "blame", root: git.root, path: file.path, revision: file.head });
            else if (isTauri() && file.action === "compare") showGitInspection({ kind: "compareRevision", root: git.root, path: file.path,
              initial: file.head, right: { revision: null, path: file.path, label: t("Working file"), working: true } });
            else openGitView(side, git.root, file);
          }
        }
        function inspectGitPane(action: Exclude<GitPaneAction, "diff">) {
          if (!paneGit) return;
          setFileMenu(null);
          const file = { ...paneGit, action };
          if (isTauri()) showGitInspection({ kind: "paneRead", root: file.root, path: file.path, file });
          else setModal({ kind: "gitPane", side, target: file });
        }
        function showGitFileDiff() {
          setFileMenu(null);
          if (paneGit) openGitDiff(side, { ...paneGit, action: "diff" });
          else if (git && isTauri()) openGitDiff(side, { source: { kind: "local", directory: git.root }, root: git.root,
            path: git.path, head: git.head, action: "diff" });
          else openGitFile("diff");
        }
        return <FileContextMenu x={x} y={y} className="file-item-menu" onClose={() => setFileMenu(null)} onReturn={() => focus(side)}>
          {state.place?.kind === "collection" && <>
            {entry?.collection && <>
              {single && <ContextMenuAction bindings={shortcuts.open} onClick={() => { setFileMenu(null); open(side, entry); }}>{t("Open")}</ContextMenuAction>}
              {single && entry.collection.kind === "reference" && <>
                <MenuEntry onClick={() => {
                  setFileMenu(null);
                  if (entry.collection?.kind === "reference") void openCollectionOriginal(side, entry.collection, "reveal");
                }}>{t("Open original location")}</MenuEntry>
                {!entry.collection.directory && <>
                  <ContextMenuAction bindings={shortcuts.view} onClick={() => { setFileMenu(null); perform("view"); }} icon={<Eye />}>{t("View")}</ContextMenuAction>
                  <ContextMenuAction bindings={shortcuts.edit} onClick={() => { setFileMenu(null); perform("edit"); }} icon={<Pencil />}>{t("Edit")}</ContextMenuAction>
                </>}
              </>}
              <MenuEntry onClick={() => { setFileMenu(null); transfer("copy", side, entry, useMarks); }} icon={<Copy />}>
                {actionLabel("Copy")}
              </MenuEntry>
              {toCollection && <MenuEntry onClick={() => { setFileMenu(null); transfer("move", side, entry, useMarks); }} icon={<ArrowLeftRight />}>
                {actionLabel("Move")}
              </MenuEntry>}
              {single && <MenuEntry onClick={() => { setFileMenu(null); perform("rename"); }} icon={<TextCursorInput />}>
                {t("Rename")}
              </MenuEntry>}
              <MenuEntry onClick={() => { setFileMenu(null); deleteSelection(side, "delete", entry, useMarks); }} icon={<Trash2 />}>
                {actionLabel("Delete")}
              </MenuEntry>
            </>}
            <ContextMenuAction bindings={shortcuts.mkdir} onClick={() => { setFileMenu(null); perform("mkdir"); }} icon={<FolderPlus />}>
              {t(state.place.folders.length ? "New folder" : "New collection")}
            </ContextMenuAction>
          </>}
          {state.place?.kind === "connections" && (() => {
            const { source } = state.place;
            return <>
              <ContextMenuAction bindings={shortcuts[connectionCommands[source][0]]} onClick={() => { setFileMenu(null); editConnection(side, source); }}>{t("Add connection")}</ContextMenuAction>
              {entry?.connection && <>
                <ContextMenuAction bindings={shortcuts.open} onClick={() => { setFileMenu(null); open(side, entry); }}>{t("Open")}</ContextMenuAction>
                <ContextMenuAction bindings={shortcuts[connectionCommands[source][1]]} onClick={() => { setFileMenu(null); editConnection(side, source, entry.connection); }}>
                  {t("Edit connection")}</ContextMenuAction>
                <MenuEntry onClick={() => {
                  setFileMenu(null);
                  setModal({ kind: "removeConnection", side, profile: entry.connection! });
                }}>{t("Remove connection")}</MenuEntry>
              </>}
            </>;
          })()}
          {state.place?.kind === "smbRoot" && entry && <ContextMenuAction bindings={shortcuts.open} onClick={() => {
            setFileMenu(null);
            open(side, entry);
          }}>{t("Open")}</ContextMenuAction>}
          {state.search && item && single && <MenuEntry onClick={() => {
            setFileMenu(null);
            revealResult(side, item.place, item.entry.name);
          }}>{t("Open original location")}</MenuEntry>}
          {item && entry && <>
            {single && (item.entry.directory || scriptSource || scriptFile && item.place.kind === "ssh") && <ContextMenuAction bindings={shortcuts.open} onClick={() => {
              setFileMenu(null);
              open(side, entry);
            }}>{t("Open")}</ContextMenuAction>}
            {systemOpen && <ContextMenuAction bindings={shortcuts.openInSystem} icon={<ArrowUpRight />} onClick={() => {
                setFileMenu(null);
                focus(side);
                void fileOpens.openFile(side, systemOpen.place, systemOpen.name);
              }}>{t("Open in system")}</ContextMenuAction>}
            {single && archivePath && <ContextMenuAction bindings={shortcuts.browseArchive} icon={<Archive />} onClick={() => {
              setFileMenu(null);
              browseLocalArchive(side, archivePath);
            }}>{t("Browse archive")}</ContextMenuAction>}
            {single && scriptSource && <MenuEntry onClick={() => {
              setFileMenu(null);
              setModal({ kind: "remoteScript", side, place: item.place, name: item.entry.name });
            }}>{t("Configure remote terminal")}</MenuEntry>}
            {driveLink && <ContextMenuAction bindings={driveEditor ? shortcuts.edit : shortcuts.open} onClick={() => {
              setFileMenu(null);
              openGoogleDriveLink(driveLink);
            }}>{t(driveEditor ? "Edit in browser" : "Open in browser")}</ContextMenuAction>}
            {document && <ContextMenuAction bindings={shortcuts.view} onClick={() => {
              setFileMenu(null);
              openDocument(document, false, { fromPane: side });
            }} icon={<Eye />}>{t("View")}</ContextMenuAction>}
            {editableDocument && !driveEditor && (imageType(editableDocument.name)
              ? canEditImage(editableDocument) : writableTextPlace(editableDocument.place, editableDocument.extension)) &&
              <ContextMenuAction bindings={shortcuts.edit} onClick={() => {
                setFileMenu(null);
                openDocument(editableDocument, true, { fromPane: side });
              }} icon={<Pencil />}>{t("Edit")}</ContextMenuAction>}
            <ContextMenuAction bindings={shortcuts.copy} disabled={!toCollection && item.place.kind === "kswitcher" && (!item.place.path || item.entry.link) ||
                item.place.kind === "googleDrive" && !!target.search}
              onClick={() => {
                setFileMenu(null);
                const items = transferItems(side, entry, useMarks);
                if (toCollection) collectFileItems(side, items);
                else openTransfer("copy", item.place, items, target.search ? null : treeFolder(opposite(side)) ?? target.place, false, side);
              }} icon={<Copy />}>{actionLabel("Copy")}</ContextMenuAction>
            {item.place.kind === "archive" &&
              <ContextMenuAction bindings={shortcuts.extractHere} onClick={() => {
                setFileMenu(null);
                extractHere(side, entry, useMarks);
              }} icon={<Archive />}>{t("Extract beside archive")}</ContextMenuAction>}
            {canRemove && !toCollection && !(item.entry.link && (item.place.kind === "kswitcher" || item.place.kind === "archive")) &&
              <ContextMenuAction bindings={shortcuts.move} onClick={() => {
                setFileMenu(null);
                transfer("move", side, entry, useMarks);
              }} icon={<ArrowLeftRight />}>{actionLabel("Move")}</ContextMenuAction>}
            {canChange && single && !state.search && canRenameItem(item.place, item.entry) &&
              <ContextMenuAction bindings={shortcuts.rename} onClick={() => { setFileMenu(null); perform("rename"); }} icon={<TextCursorInput />}>{t("Rename")}</ContextMenuAction>}
            {canRemove && trash && <ContextMenuAction bindings={shortcuts.recycle} onClick={() => {
              setFileMenu(null);
              deleteSelection(side, "recycle", entry, useMarks);
            }} icon={<Trash2 />}>{actionLabel(trash)}</ContextMenuAction>}
            {canRemove && <ContextMenuAction bindings={trash ? shortcuts.delete : [...shortcuts.recycle, ...shortcuts.delete]} onClick={() => {
              setFileMenu(null);
              deleteSelection(side, "delete", entry, useMarks);
            }} icon={<Trash2 />}>{actionLabel("Delete permanently")}</ContextMenuAction>}
            {item.place.kind === "local" && <ContextMenuAction bindings={shortcuts.copyClipboard} onClick={() => {
              setFileMenu(null);
              void copyClipboard(side, entry, useMarks);
            }} icon={<ClipboardCopy />}>{actionLabel("Copy files to clipboard")}</ContextMenuAction>}
            {single && windowsClient && item.place.kind === "local" && <MenuEntry icon={<span className="file-menu-icon locking-process-icon"><Search /><LockKeyhole /></span>} onClick={() => {
              setFileMenu(null);
              showLockingProcesses(side, item);
            }}>{t("Find locking processes")}</MenuEntry>}
          </>}
          {!entry && !busy && !state.loading && !state.search && canCreateIn(state.place) && state.place.kind !== "local" && <>
            <ContextMenuAction bindings={shortcuts.mkdir} onClick={() => { setFileMenu(null); perform("mkdir"); }}>{t("New folder")}</ContextMenuAction>
            <ContextMenuAction bindings={shortcuts.newFile} onClick={() => { setFileMenu(null); perform("newFile"); }}>{t("New file")}</ContextMenuAction>
          </>}
          {state.place?.kind === "local" && !state.search && <>
            <ContextMenuAction bindings={shortcuts.pasteClipboard} onClick={() => { setFileMenu(null); void pasteClipboard(side); }} icon={<ClipboardPaste />}>{t("Paste files")}</ContextMenuAction>
            {!entry && <ContextMenuAction bindings={shortcuts.mkdir} onClick={() => {
              setFileMenu(null);
              const place = state.place;
              if (place?.kind === "local") setModal({ kind: "mkdir", side, place });
            }}>{t("New folder")}</ContextMenuAction>}
          </>}
          {(canReviewGit || single && (git || paneGit)) && <>
            <div role="separator" className="main-menu-separator" />
            <FileContextSubmenu label="Git" icon={<GitBranch aria-hidden="true" />}>
              {canReviewGit && <ContextMenuAction bindings={shortcuts.gitChanges} onClick={() => openGitChanges(side, entry ?? null)} icon={<FileDiff />}>
                {t("Git Changes")}
              </ContextMenuAction>}
              {(paneGit || git?.hasHistory) && <MenuEntry onClick={() => paneGit ? inspectGitPane("history") : openGitFile("history")} icon={<FileClock />}>{t("Show history")}</MenuEntry>}
              {git?.hasBlame && <MenuEntry onClick={() => openGitFile("blame")} icon={<Search />}>{t("Show blame")}</MenuEntry>}
              {paneGit && <MenuEntry onClick={() => inspectGitPane("compare")} icon={<GitCompareArrows />}>{t("Compare with HEAD")}</MenuEntry>}
              {git?.head && <MenuEntry onClick={() => openGitFile("compare")} icon={<GitCompareArrows />}>{t("Compare with revision…")}</MenuEntry>}
              {(paneGit || git?.hasDiff) && <MenuEntry onClick={showGitFileDiff} icon={<FileDiff />}>{t("Show diff")}</MenuEntry>}
            </FileContextSubmenu>
          </>}
          {single && usesWindowsMenu && <MenuEntry icon={<span className="file-menu-icon windows-context-icon" />} onClick={() => {
            if (item.place.kind !== "local") return;
            setFileMenu(null);
            void api.windowsItemMenu(item.place.path, item.entry.name).catch((error) => setStatus({ text: describeError(error), error: true }));
          }}>{t("Windows context menu…")}</MenuEntry>}
          {comparisonFolders && <ContextMenuAction bindings={shortcuts.compareFolders} onClick={() => {
            setFileMenu(null);
            openFolderComparison(comparisonFolders);
          }} icon={<FolderTree />}>{t("Compare folders")}</ContextMenuAction>}
          <ContextMenuAction bindings={shortcuts.refresh} onClick={() => { setFileMenu(null); refresh(side, true); focus(side); }} icon={<RefreshCw />}>{t("Refresh")}</ContextMenuAction>
        </FileContextMenu>;
      })()}
      {modal?.kind === "smb" && (
        <SmbDialog path={modal.navigation.path} onClose={() => { setModal(null); requestAnimationFrame(() => focus(modal.side)); }}
          onConnect={(place, listing, warning) => {
            modal.navigation.complete(place, listing);
            setModal(null);
            if (warning) setStatus({ text: t("Could not save SMB credentials. {0}", warning), error: true });
            requestAnimationFrame(() => focus(modal.side));
          }} />
      )}
      {modal?.kind === "attributes" && <AttributesDialog item={modal.item} onClose={() => setModal(null)}
        onApplied={() => { refresh("left"); refresh("right"); }} />}
      {modal?.kind === "sortMenu" && <SortMenu sort={panes[modal.side].sort} mode={sortMode(panes[modal.side].sort.column)}
        bindings={shortcuts} available={sorts[modal.side].canSort} onClose={() => closeSortMenu(modal.side)}
        onMode={(mode) => { sort(modal.side, mode); closeSortMenu(modal.side); }}
        onDirection={(asc) => changeSortDirection(modal.side, asc)}
        onToggle={(field) => toggleSortPriority(modal.side, field)}
        onCriteria={(mode) => setModal({ kind: "sortCriteria", side: modal.side, mode })} />}
      {modal?.kind === "sortCriteria" && <SortCriteriaDialog mode={modal.mode}
        criteria={preferences.sortSettings.criteria[modal.mode] ?? defaultSortCriteria(modal.mode)}
        onSave={(criteria) => {
          setPreferences((before) => ({ ...before, sortSettings: {
            ...before.sortSettings, criteria: { ...before.sortSettings.criteria, [modal.mode]: criteria },
          } }));
          setModal({ kind: "sortMenu", side: modal.side });
        }}
        onClose={() => setModal({ kind: "sortMenu", side: modal.side })} />}
      {modal?.kind === "folderShortcuts" && <FolderShortcutsDialog screen={modal.screen} shortcuts={folderShortcuts}
        currentFolder={currentFolderShortcut(modal.side)} bindings={shortcuts}
        onScreen={(screen) => setModal({ ...modal, screen })}
        onSave={(next) => { persistFolderShortcuts(next); setFolderShortcuts(next); }}
        onAssigned={(group) => setStatus({ text: t("Folder shortcut saved in group {0}.", group) })}
        onOpen={(entry) => {
          closeFolderShortcuts(modal.side);
          void openFolderShortcut(modal.side, entry);
        }}
        onClose={() => closeFolderShortcuts(modal.side)} />}
      {fileBookmarksOpen && <FileBookmarksDialog bookmarks={activeBookmarkDraft ?
        replaceLineBookmarks(fileBookmarks, activeBookmarkDraft.path, activeBookmarkDraft.lines) : fileBookmarks} addKey={keyLabel("bookmarkLine")}
        onOpen={openFileBookmark} onRename={(bookmark, name) => updateFileBookmark(bookmark, (item) => ({ ...item, name: name || undefined }))}
        onRemove={(bookmark) => updateFileBookmark(bookmark, () => null)} onClose={() => setFileBookmarksOpen(false)} />}
      {modal?.kind === "connectionEditor" && modal.source === "googleDrive" && <GoogleDriveConnectionDialog
        profile={modal.profile?.kind === "googleDrive" ? modal.profile : undefined}
        onSaved={(id) => {
          const place = latest.current[modal.side].place;
          reloadConnectionLists(modal.side, { kind: "googleDrive", id });
          if (place?.kind === "googleDrive" && place.id === id) void load(modal.side, place, "refresh");
        }}
        onRemove={(profile) => setModal({ kind: "removeConnection", side: modal.side, profile })}
        onClose={() => connectionDialogsClosed(modal.side)} />}
      {modal?.kind === "connectionEditor" && modal.source !== "googleDrive" && <SavedConnectionDialog source={modal.source} profile={modal.profile}
        bindings={shortcuts}
        onSaved={(kind, id) => {
          if (kind === "ftp" || kind === "ssh") invalidateDirectories({ kind, id }, true);
          reloadConnectionLists(modal.side, { kind, id });
        }}
        onClose={() => connectionDialogsClosed(modal.side)} />}
      {(modal?.kind === "collect" || modal?.kind === "collectionTransfer") && <CollectionTransferDialog
        collections={collectionState.items} destination={modal.path}
        moving={modal.kind === "collectionTransfer" && modal.moving}
        count={(modal.kind === "collect" ? modal.references : modal.entries).length}
        allowRoot={modal.kind === "collectionTransfer" && modal.entries.every((item) => item.kind === "folder")}
        onClose={() => { setModal(null); requestAnimationFrame(() => focus(modal.side)); }}
        onConfirm={(path, name) => {
          confirmCollectionTransfer(modal, path, name);
          requestAnimationFrame(() => focus(modal.side));
        }} />}
      {modal?.kind === "removeConnection" && <RemoveConnectionDialog profile={modal.profile}
        onRemoved={() => {
          const { kind, id } = modal.profile;
          if (kind === "ftp" || kind === "ssh") forgetDirectoryProfile({ kind, id });
          if (kind === "googleDrive") {
            const removed = (place: Place | null | undefined) => place?.kind === "googleDrive" && place.id === id;
            for (const side of ["left", "right"] as const) {
              if (removed(latest.current[side].place)) void load(side, { kind: "connections", source: "googleDrive", from: null });
              updatePane(side, (pane) => ({
                ...pane,
                addressTrail: removed(pane.addressTrail) ? undefined : pane.addressTrail,
                history: pane.history.filter((place) => !removed(place)).map((place) =>
                  place.kind === "connections" && (removed(place.from) || removed(place.trail))
                    ? { ...place, from: null, trail: undefined } : place),
                position: pane.history.slice(0, pane.position + 1).filter((place) => !removed(place)).length - 1,
              }));
            }
          }
          reloadConnectionLists(modal.side);
        }} onClose={() => connectionDialogsClosed(modal.side)} />}
      {modal?.kind === "verifyConnection" && <VerifyHostDialog verification={modal.verification}
        onCancel={() => connectionDialogsClosed(modal.side)} onApprove={() => {
          connectionDialogsClosed(modal.side);
          void openSavedConnection(modal.side, modal.profile, { ...modal.options,
            approvals: [...(modal.options.approvals ?? []), modal.verification] });
        }} />}
      {modal?.kind === "remoteScript" && (() => {
        const source = remoteScriptSource(modal.place);
        return source && <RemoteScriptDialog source={source} route={preferences.remoteScriptRoutes[source.key]}
          onClose={() => setModal(null)} onRun={(route) => {
            setModal(null);
            void openRemoteScript(modal.side, modal.place, modal.name, route);
          }} />;
      })()}
      {modal?.kind === "verifyRemoteScript" && <VerifyHostDialog verification={modal.verification}
        onCancel={() => setModal(null)} onApprove={() => {
          setModal(null);
          void openRemoteScript(modal.side, modal.place, modal.name, modal.route, [...modal.approvals, modal.verification]);
        }} />}
      {modal?.kind === "compare" && <CompareDialog left={modal.left} right={modal.right}
        previousShortcut={shortcuts.previousChange} nextShortcut={shortcuts.nextChange} swapShortcut={shortcuts.swap} onClose={() => setModal(null)} />}
      {folderComparison && !isTauri() && <FolderComparisonDialog roots={folderComparison} onClose={() => setFolderComparison(null)}
        onCompareFile={(path) => {
          const files = folderComparisonFiles(folderComparison, path);
          if (files) void openFileComparison(files);
        }} />}
      {modal?.kind === "mkdir" && <NewFolderDialog mounted={modal.place.kind === "local" && !!modal.place.smb} directory={placePath(modal.place)} showHidden={preferences.hidden}
        virtual={modal.place.kind === "collection" ? modal.place.folders.length ? "folder" : "collection" : undefined}
        archive={modal.place.kind === "archive" ? modal.place : undefined}
        kswitcher={modal.place.kind === "kswitcher" ? modal.place : undefined}
        googleDrive={modal.place.kind === "googleDrive" ? modal.place : undefined}
        remote={isFileServer(modal.place) || isWritableServerPlace(modal.place) ? modal.place : undefined}
        historyShortcut={shortcuts.folderNameHistory} onClose={() => setModal(null)}
        onCreated={async (name, itemId) => {
          if (modal.place.kind === "collection") {
            const path = collectionPath(modal.place);
            let updated = collectionsRef.current.items;
            const parts = path.length ? folderParts(name) : [name];
            for (const [index, part] of parts.entries()) {
              const entries = collectionEntries(updated, path);
              const existing = index < parts.length - 1 && entries.find(entry =>
                entry.name.toLowerCase() === part.trim().toLowerCase());
              if (existing && existing.kind !== "folder") throw new Error(t("Could not create {0}. {1}", part, t("An item already exists.")));
              const folder = existing || createCollectionFolder(entries, part);
              if (!existing) updated = editCollectionEntries(updated, path, siblings => [...siblings, folder]);
              path.push(folder.id);
            }
            saveCollections(updated);
            await load(modal.side, collectionListing(updated, path).place);
            requestAnimationFrame(() => focus(modal.side));
            return;
          }
          if (modal.place.kind === "googleDrive") await selectChangedItem(modal.side, modal.place, itemId ?? name);
          else await selectChangedItem(modal.side, modal.place, name);
          refresh(opposite(modal.side));
        }} />}
      {modal?.kind === "createArchive" && <ArchiveDialog directory={modal.directory} names={modal.names}
        showHidden={preferences.hidden} onClose={() => setModal(null)} onCreated={() => { refresh("left"); refresh("right"); }} />}
      {modal?.kind === "archivePassword" && <ArchivePasswordDialog onClose={() => {
        if (modal.prepared) void api.closeArchive(modal.prepared.id).catch(() => {});
        setModal(null);
      }} onOpen={async (password) => {
        if (modal.prepared) await openSshArchive(modal.side, modal.prepared.source, modal.prepared.id, password);
        else await openArchive(modal.side, modal.path, password, modal.segments);
        setModal(null);
      }} />}
      {modal?.kind === "deletion" && <DeletionDialog deletion={modal.deletion} side={modal.sourceSide ?? modal.searchSide ?? active} onClose={() => setModal(null)}
        onItemRemoved={(segments) => {
          if (modal.sourceSide) completeOperationItem(modal.sourceSide, segments.join("/"), true);
          closeDeletedDocuments((file) => localRemovalContains(modal.deletion.directory, segments, file));
        }} onFinished={(result) => {
        if (result?.removedPaths.length) closeDeletedDocuments((file) => result.removedPaths.some((segments) =>
          localRemovalContains(modal.deletion.directory, segments, file)));
        if (!result || result.cancelled || result.counts.failed + result.counts.skipped + result.counts.unprocessed > 0) {
          void closeMissingDeletionTargets(modal.deletion);
        }
        if (modal.sourceSide && result) {
          for (const segments of result.removedPaths) completeOperationItem(modal.sourceSide, segments.join("/"), true);
        }
        if (modal.searchSide && result?.removedPaths.length) {
          const removed = new Set(result.removedPaths.map((segments) => segments.join("/")));
          removeSearchMatches(modal.searchSide, (match) => removed.has(match.relativePath));
        }
        fileLocationsChanged();
        if (result && !result.cancelled && result.counts.failed + result.counts.skipped + result.counts.unprocessed === 0) {
          setStatus({ text: t(modal.deletion.permanent ? "Deleted {0}." : "Moved {0} to Trash.", countText(result.counts.completed, "item")) });
        }
      }} />}
      {modal?.kind === "environmentTransfer" && <Suspense fallback={null}>
        <EnvironmentTransferDialog transfer={modal.transfer} close={() => setModal(null)}
          changed={() => environmentTransferChanged(modal.transfer)} />
      </Suspense>}
      {(modal?.kind === "rename" || modal?.kind === "newFile" || modal?.kind === "recycle" || modal?.kind === "delete") && (
        <FileDialog modal={modal} onClose={() => setModal(null)}
          affectedDocuments={"names" in modal ? documents.filter(({ file }) =>
            modal.names.some((_name, index) => removalContains(modal, index, file))).map(({ id }) => dirtyDocumentIds.has(id)) : []}
          hasNonemptyFolders={(modal.remote?.kind === "ftp" || modal.kswitcher || modal.shared) && modal.kind === "delete" ? async () => {
            for (const name of modal.directories ?? []) {
              const segments = modal.relativePaths?.[modal.names.indexOf(name)] ?? [name];
              const remote = modal.remote;
              const listing = remote?.kind === "ftp" ? await api.listFtp(remote.id, [...remote.segments, ...segments])
                : modal.shared ? await api.listServer(modal.shared.id, [...modal.shared.segments, ...segments])
                : await api.listKSwitcher(modal.kswitcher!.directory, modal.kswitcher!.peer, kswitcherPath(modal.path, segments.join("\\")));
              if (listing.entries.length || listing.omitted) return true;
            }
            return false;
          } : undefined}
          onSubmit={async (operation, recursive, progress, sudoPassword) => {
          if (modal.environment) {
            const { scope, expected } = modal.environment;
            const result = await api.deleteEnvironment(scope, expected);
            if (result !== "saved") throw new Error(result === "conflict" ? "Changed since review" :
              result === "denied" ? "Authorization declined or access denied" : "Could not delete the environment variable.");
            setEnvironmentRevision((revision) => revision + 1);
            setStatus({ text: t("Deleted {0}.", expected.name) });
            setModal(null);
            return;
          }
          if (modal.collection) {
            const { place, side, itemIds } = modal.collection;
            const { items } = collectionsRef.current;
            const path = collectionPath(place);
            const children = collectionEntries(items, path);
            if (operation?.kind === "rename" && !children.some(({ id }) => id === itemIds[0])) {
              throw new Error("The collection entry is unavailable.");
            }
            const updated = editCollectionEntries(items, path, (entries) => operation?.kind === "rename"
              ? entries.map((entry) => {
                if (entry.id !== itemIds[0]) return entry;
                const name = collectionName(children, operation.new_name, entry.id);
                return entry.kind === "reference" ? { ...entry, name, originalName: entry.originalName ?? entry.name } : { ...entry, name };
              })
              : entries.filter(({ id }) => !itemIds.includes(id)));
            saveCollections(updated);
            setModal(null);
            requestAnimationFrame(() => focus(side));
            return;
          }
          const remote = modal.remote;
          const source = "names" in modal ? modal.source : undefined;
          if (source && !source.started) {
            source.started = true;
            rememberOperationMarks(source.side, true);
          }
          const itemRemoved = (key: string, index: number) => {
            if (source) completeOperationItem(source.side, key, true);
            if ("names" in modal) closeDeletedDocuments((file) => removalContains(modal, index, file));
          };
          if (modal.drive) {
            const { place, side, itemIds } = modal.drive;
            if (operation?.kind === "create_file") {
              const item = await api.changeGoogleDrive(place.id, { kind: "createFile", parent: place.folders.at(-1)?.id ?? "root", name: operation.name });
              if (item) await selectChangedItem(side, place, item);
            } else if (operation?.kind === "rename") {
              await api.changeGoogleDrive(place.id, { kind: "rename", item: itemIds[0], name: operation.new_name });
              await selectChangedItem(side, place, itemIds[0]);
            } else if ("names" in modal) {
              let completed = 0;
              try {
                for (const item of itemIds) {
                  await api.changeGoogleDrive(place.id, { kind: modal.kind === "delete" ? "delete" : "trash", item });
                  itemRemoved(item, completed);
                  completed += 1;
                }
              } catch (error) {
                if (completed) setModal({ ...modal, names: modal.names.slice(completed), drive: { ...modal.drive, itemIds: itemIds.slice(completed) } });
                throw error;
              } finally {
                if (completed) fileLocationsChanged();
              }
            }
            refresh(opposite(side));
            setModal(null);
            return;
          }
          if (modal.shared) {
            const shared = modal.shared;
            try {
              if ("names" in modal) {
                let removed = 0;
                try {
                  await batch(modal.names, async (name, index) => {
                    await api.changeServerItem(shared, modal.relativePaths?.[index] ?? [name], {
                      kind: "delete", recursive: recursive && Boolean(modal.directories?.includes(name)),
                    });
                    itemRemoved(name, index);
                    removed += 1;
                  }, progress);
                } catch (failure) {
                  if (removed) setModal({ ...modal, names: modal.names.slice(removed), relativePaths: modal.relativePaths?.slice(removed) });
                  throw failure;
                }
                if (progress?.signal.aborted) setStatus({ text: t("{0} of {1} completed", removed, modal.names.length) });
              } else if (operation?.kind === "create_file") {
                await api.changeServerItem(shared, [operation.name], { kind: "create_text", encoding: operation.encoding ?? "utf8" });
                if (modal.side) await selectChangedItem(modal.side, shared, operation.name);
                openDocument({ place: shared, name: operation.name }, true, { fromPane: modal.side });
              } else if (operation?.kind === "rename") {
                await api.changeServerItem(shared, [operation.name], { kind: "rename", name: operation.new_name });
                if (modal.side) await selectChangedItem(modal.side, shared, operation.new_name);
              }
            } finally {
              fileLocationsChanged();
            }
          } else if (modal.kswitcher) {
            const { peer } = modal.kswitcher;
            try {
              if ("names" in modal) {
                await batch(modal.names, async (name, index) => {
                  const path = kswitcherPath(modal.path, (modal.relativePaths?.[index] ?? [name]).join("\\"));
                  await api.changeKSwitcher(peer, path, modal.kind === "recycle" ? { kind: "recycle" } :
                    { kind: "delete", recursive: recursive && (modal.directories?.includes(name) ?? false) });
                  itemRemoved(name, index);
                }, progress);
              } else if (operation?.kind === "rename") {
                await api.changeKSwitcher(peer, kswitcherPath(modal.path, operation.name), { kind: "rename", name: operation.new_name });
                if (modal.side) await selectChangedItem(modal.side, modal.kswitcher, operation.new_name);
              } else if (operation?.kind === "create_file") {
                if (/[\\/]/.test(operation.name) || operation.name === "." || operation.name === "..") throw new Error(t("Enter a valid destination name."));
                await api.changeKSwitcher(peer, kswitcherPath(modal.path, operation.name), { kind: "create_file", encoding: operation.encoding ?? "utf8" });
                if (modal.side) await selectChangedItem(modal.side, modal.kswitcher, operation.name);
                openDocument({ place: modal.kswitcher, name: operation.name }, true, { fromPane: modal.side });
              }
            } finally {
              fileLocationsChanged();
            }
          } else if ("names" in modal && modal.archive) {
            const archive = modal.archive;
            await api.deleteArchiveEntries(archive.id, modal.names.map((name, index) =>
              [...archive.segments, ...(modal.relativePaths?.[index] ?? [name])]));
            modal.names.forEach(itemRemoved);
            refresh("left");
            refresh("right");
          } else if ("names" in modal && remote) {
            const completed: string[][] = [];
            try {
              await batch(modal.names, async (name, index) => {
                const segments = [...remote.segments, ...(modal.relativePaths?.[index] ?? [name])];
                const directory = modal.kind === "delete" && (remote.kind === "ssh" || recursive) &&
                  (modal.directories?.includes(name) ?? false);
                const recycle = modal.kind === "recycle";
                if (remote.kind === "ssh") {
                  if (!progress?.ssh) throw new Error("The SSH deletion request has closed.");
                  await api.deleteSsh(remote.id, segments, directory, recycle, progress.ssh.id, progress.ssh.output);
                } else await api.deleteFtp(remote.id, segments, directory, recycle);
                itemRemoved(name, index);
                completed.push(segments);
              }, progress);
              if (progress?.signal.aborted) {
                setStatus({ text: t("{0} of {1} completed", completed.length, modal.names.length) });
              } else if (modal.kind === "recycle") {
                setStatus({ text: t("Moved {0} to the remote recycle bin.", countText(completed.length, "item")) });
              }
            } catch (error) {
              setStatus({ text: describeError(error), error: true });
              setModal(null);
              return;
            } finally {
              invalidateDirectories({ kind: remote.kind, id: remote.profileId });
              for (const side of ["left", "right"] as const) {
                const place = latest.current[side].place;
                if (!isFileServer(place) || place.kind !== remote.kind || place.profileId !== remote.profileId) {
                  refresh(side);
                  continue;
                }
                const removed = completed.find((segments) => segments.every((segment, index) => place.segments[index] === segment));
                if (removed) {
                  await load(side, { ...place, segments: removed.slice(0, -1) }, "push");
                  continue;
                }
                const names = new Set(completed.flatMap((segments) =>
                  segments.length === place.segments.length + 1 && place.segments.every((segment, index) => segments[index] === segment)
                    ? [segments[segments.length - 1]] : []));
                if (names.size) updatePane(side, (current) => current.place === place
                  ? applyListing(current, place, { entries: current.entries.filter(({ name }) => !names.has(name)), omitted: current.omitted }, "refresh")
                  : current);
                // Supersede stale work and avoid opening both FTP data channels at once.
                await load(side, place, "refresh");
              }
            }
          } else if ("names" in modal) {
            setModal({ kind: "deletion", searchSide: modal.searchSide, sourceSide: source?.side, deletion: { directory: modal.path, names: modal.names,
              permanent: modal.kind === "delete", relativePaths: modal.relativePaths } });
            return;
          } else if (operation) {
            if (operation.kind === "create_file" && modal.archive) {
              if (modal.side) {
                await selectChangedItem(modal.side, modal.archive, operation.name);
                refresh(opposite(modal.side));
              }
              openDocument({ place: modal.archive, name: operation.name }, true, { fromPane: modal.side });
              setModal(null);
              return;
            }
            if (operation.kind === "rename" && modal.archive) {
              const archive = modal.archive;
              const before = [...archive.segments, operation.name];
              const after = [...archive.segments, operation.new_name];
              for (const side of ["left", "right"] as const) {
                const place = latest.current[side].place;
                if (place?.kind !== "archive" || place.path !== archive.path) continue;
                const childRenamed = before.every((part, index) => part === place.segments[index]);
                const destination = childRenamed ? { ...place, segments: [...after, ...place.segments.slice(before.length)] } : place;
                if (!childRenamed && side === modal.side) await selectChangedItem(side, archive, operation.new_name);
                else {
                  if (trees[side].enabled) setFileRevision((revision) => revision + 1);
                  void load(side, destination, "refresh", side === modal.side ? operation.new_name : undefined);
                }
              }
              setModal(null);
              return;
            }
            if (operation.kind === "create_file" && remote) {
              await api.createRemoteTextFile(remote, operation.name, operation.encoding ?? "utf8", sudoPassword);
              invalidateDirectories({ kind: remote.kind, id: remote.profileId });
              if (modal.side) await selectChangedItem(modal.side, remote, operation.name);
            } else if (operation.kind === "rename" && remote?.kind === "ssh") {
              await api.renameSsh(remote.id, [...remote.segments, operation.name], operation.new_name, sudoPassword);
              invalidateDirectories({ kind: remote.kind, id: remote.profileId });
              if (modal.side) await selectChangedItem(modal.side, remote, operation.new_name);
            } else if (operation.kind === "rename") await renameItem((remote?.kind === "ftp" ? remote : undefined) ?? localPath(modal.path), operation.name, operation.new_name);
            else {
              await api.operate(modal.path, operation);
              if (modal.side && trees[modal.side].enabled) await selectChangedItem(modal.side, localPath(modal.path), operation.name);
            }
            fileLocationsChanged();
            if (modal.kind === "newFile") {
              openDocument({ place: remote ?? { kind: "local", path: modal.path, parent: null }, name: operation.name }, true, { fromPane: modal.side });
            }
          }
          setModal(null);
        }} />
      )}
      {ready && reopenedLocks?.length ? <LockDialog paths={reopenedLocks} onClose={() => setReopenedLocks(undefined)} /> : null}
      {extensionConnections && <Suspense fallback={null}>
        <ExtensionConnections choice={extensionConnections.choice} onClose={() => setExtensionConnections(null)} onOpen={(connection) => {
          const { side, choice } = extensionConnections;
          setExtensionConnections(null);
          void openExtension(side, choice, connection);
        }} />
      </Suspense>}
      {helpRequest && <Suspense fallback={null}>
        <HelpDialog initialTopic={helpRequest.topic} extension={helpRequest.extension} side={helpRequest.side} language={preferences.language}
          copyShortcuts={shortcuts.copy} searchShortcuts={shortcuts.searchHelp} onClose={() => {
          setHelpTopic(null);
          if (helpTopic === "terminalShortcuts") focusTerminalInput();
        }} />
      </Suspense>}
      <McpRequests ready={ready} context={{
        active, panes, preferences, shortcuts: folderShortcuts, remote: routeLocation, refresh,
        canConfirm: !modal && !helpRequest,
        activate: (side) => {
          if (!panesAvailable || paneCovered(side) || processPanels[side] || modal || helpRequest) {
            throw new Error("Show the requested file pane before switching to it through MCP.");
          }
          flushSync(() => setActive(side));
          document.getElementById(side + "-files")?.focus({ preventScroll: true });
        },
        terminal: () => {
          const { id, revision } = mcpTerminalSelection.current;
          const handle = id === undefined ? undefined : mcpTerminals.current.get(id);
          if (!terminal || !handle || terminal.id !== id) return undefined;
          return { handle, revision, session: { sessionId: terminal.id, kind: terminal.kind,
            address: terminal.kind === "ssh" ? terminal.address : undefined } };
        },
        view: openMcpFileView,
        load: async (side, destination) => {
          let opened: Place | null = null;
          await load(side, destination, "push", undefined, undefined, undefined, (place) => { opened = place; });
          return opened;
        },
        selection: (side, names) => {
          updatePane(side, (pane) => ({ ...pane, marked: names, selected: names[0] ?? pane.selected }));
          setActive(side);
        },
        setPreferences: async (next) => { await applyPreferences(next); },
        setShortcuts: (next) => { persistFolderShortcuts(next); setFolderShortcuts(next); },
        createCollection: createMcpCollection,
      }} />
    </div>
    </ElevationContext>
  );
}

function UpToDateDialog({ onClose }: { onClose: () => void }) {
  const [linkError, setLinkError] = useState("");

  function openDonationLink() {
    setLinkError("");
    void api.openWebLink(donationUrl).catch((error: unknown) => setLinkError(describeError(error)));
  }

  return <Dialog title={t("Check for updates")} helpTopic="workspace" onClose={onClose} footer={<>
    <DonationButton onClick={openDonationLink} />
    <Button type="button" data-initial-focus onClick={onClose}>{t("Close")}</Button>
  </>}>
    <div className="dialog-body">
      <p>{t("Dirlume is up to date.")}</p>
      <dl className="about-details"><InstalledVersion /></dl>
      {linkError && <p role="alert" className="dialog-error">{errorText(linkError)}</p>}
    </div>
  </Dialog>;
}

function CommandHistory({ commands, onChoose, onClose }: {
  commands: CommandEntry[];
  onChoose: (command: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const dateLabel = useTimestamps(commands.map(({ date }) => timestampSeconds(date)), "date");
  const groups = commandHistoryGroups(commands, query, dateLabel, t("Unknown date"));
  return (
    <Dialog title={t("Command history")} helpTopic="terminal" onClose={onClose}>
      <div className="dialog-body command-menu">
        <label className="field">{t("Search commands")}
          <HistoryField historyKey="command-history-search" aria-label={t("Search commands")} data-initial-focus type="search"
            value={query} onValueChange={setQuery} />
        </label>
        {groups.length ? groups.map(({ date, commands }, index) => <section className="command-history-group" key={date + index} aria-label={date}>
          <h3>{date}</h3>
          {commands.map((entry) => <Button key={entry.text} tooltip={entry.text} aria-label={entry.text} onClick={() => onChoose(entry.text)}>
            <code>{commandHistoryParts(entry, windowsClient).map(({ start, text, className }) =>
              className ? <span key={start} className={className}>{text}</span> : <Fragment key={start}>{text}</Fragment>)}</code>
          </Button>)}
        </section>) :
          <p>{t("No commands found.")}</p>}
      </div>
    </Dialog>
  );
}

function FileDialog({ modal, affectedDocuments, onClose, onSubmit, hasNonemptyFolders }: {
  modal: ActionModal;
  affectedDocuments: boolean[];
  onClose: () => void;
  onSubmit: (operation: Operation | undefined, recursive: boolean, progress?: RemoteDeletionProgress, sudoPassword?: string) => Promise<void>;
  hasNonemptyFolders?: () => Promise<boolean>;
}) {
  const [name, setName] = useState(modal.kind === "rename" ? modal.name : "");
  const [encoding, setEncoding] = useState<TextEncoding>("utf8");
  const [error, setError] = useState("");
  const [sudoOperation, setSudoOperation] = useState<Extract<Operation, { kind: "rename" | "create_file" }>>();
  const [sshApproval, setSshApproval] = useState<{ id: number; request: TransferSudoRequest }>();
  const [waiting, setWaiting] = useState(false);
  const [lockPaths, setLockPaths] = useState<string[] | null>(null);
  const [recursive, setRecursive] = useState(false);
  const [completed, setCompleted] = useState(0);
  const [cancelingRemote, setCancelingRemote] = useState(false);
  const cancelRemote = useRef<AbortController>(null);
  const archiveChange = useArchiveChange();
  const renameInArchive = modal.kind === "rename" && modal.archive;
  const createInArchive = modal.kind === "newFile" && modal.archive;
  const updatesArchive = renameInArchive || createInArchive;
  const remoteAddress = (modal.remote ?? modal.shared ?? modal.kswitcher)?.address;
  const titles = { newFile: "New file", rename: "Rename", recycle: "Move to Trash", delete: "Delete permanently" };
  const remoteRecycle = modal.kind === "recycle" && !!(modal.remote || modal.kswitcher);
  const canCancelRemote = remoteRecycle || modal.kind === "delete" && Boolean(modal.kswitcher || modal.shared || modal.remote?.kind === "ssh");
  const title = t(modal.environment ? "Delete environment variable" : modal.collection && modal.kind === "delete" ? "Remove from collection" :
    remoteRecycle ? "Move to remote recycle bin" : titles[modal.kind]);
  const removing = "names" in modal;
  const permanent = modal.kind === "delete";
  const permanentSsh = permanent && modal.remote?.kind === "ssh";
  const sshDeleting = permanentSsh && waiting;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (waiting) return;
    setWaiting(true);
    setError("");
    const controller = canCancelRemote ? new AbortController() : null;
    cancelRemote.current = controller;
    setCancelingRemote(false);
    setCompleted(0);
    let ssh: RemoteDeletionProgress["ssh"];
    try {
      if (hasNonemptyFolders && !recursive && await hasNonemptyFolders()) {
        setRecursive(true);
        return;
      }
      if (renameInArchive) {
        await archiveChange.run(renameInArchive.id, { kind: "rename", segments: [...renameInArchive.segments, modal.name], name });
      } else if (createInArchive) {
        await archiveChange.run(createInArchive.id, { kind: "text", parent: createInArchive.segments, name, encoding });
      }
      if (removing && controller && modal.remote?.kind === "ssh") {
        const id = nextTransferId();
        const output = new Channel<TransferEvent>((request) => {
          if (request.kind === "sudo_required" && !controller.signal.aborted) setSshApproval({ id, request });
        });
        await api.beginTransfer(id);
        ssh = { id, output };
        if (controller.signal.aborted) return;
        controller.signal.addEventListener("abort", () => {
          setSshApproval(undefined);
          void api.cancelTransfer(id).catch(() => {});
        }, { once: true });
      }
      await onSubmit(modal.kind === "newFile" ? { kind: "create_file", name, encoding } :
        modal.kind === "rename" ? { kind: "rename", name: modal.name, new_name: name } : undefined, recursive,
        controller ? { signal: controller.signal, completed: setCompleted, ssh } : undefined);
    } catch (error) {
      const reason = describeError(error);
      setError(reason);
      if (modal.remote?.kind === "ssh" && reason === "SSH permission denied.") {
        if (modal.kind === "newFile") setSudoOperation({ kind: "create_file", name, encoding });
        if (modal.kind === "rename") setSudoOperation({ kind: "rename", name: modal.name, new_name: name });
      }
    } finally {
      if (ssh) {
        ssh.output.onmessage = () => {};
        await api.finishTransfer(ssh.id).catch(() => {});
      }
      setSshApproval(undefined);
      setWaiting(false);
      cancelRemote.current = null;
    }
  }

  function close() {
    if (!waiting) onClose();
    else if (updatesArchive) archiveChange.cancel();
    else if (cancelRemote.current) {
      cancelRemote.current.abort();
      setCancelingRemote(true);
    }
  }

  return (
    <>
    <Dialog key={sshDeleting ? "ssh-deleting" : String(recursive)} title={sshDeleting ? t("Deletion progress") : recursive ?
      t(modal.remote?.kind === "ftp" ? "Delete FTP folder contents" : "Delete contents") : title}
      tone={permanent && !sshDeleting ? "warning" : undefined}
      helpTopic={modal.environment ? "environment" : permanentSsh ? "operations" : undefined} onClose={close}>
      <form className="dialog-form" onSubmit={(event) => { void submit(event); }}>
        <div className={sshDeleting ? "dialog-body deletion-body" : "dialog-body"}>
          {sshDeleting ? <div className="deletion-path">
            <Trash2 aria-hidden="true" />
            <span className="deletion-progress-path" dir="auto">{modal.path}</span>
          </div> : removing
            ? <div className={permanent ? "permanent-delete-message" : "trash-confirmation"}>
              {permanent ? <Trash2 aria-hidden="true" /> : <CircleHelp aria-hidden="true" />}
              <div>
                <p>{recursive ? t(modal.kswitcher || modal.shared ? "Permanently delete the selected folders and all their contents?" :
                  "Permanently delete the selected FTP folders and all their contents?") :
                  <Message text={modal.environment ? "Permanently delete the saved definition of {0}?" :
                    modal.collection ? "Remove {0} from Collections?" :
                    permanent ? "Permanently delete {0}?" : remoteRecycle ? "Move {0} to the remote recycle bin?" : "Move {0} to Trash?"}>
                    <strong>{modal.names.length === 1 ? modal.names[0] : countText(modal.names.length, "item")}</strong>
                  </Message>}</p>
                {permanent && !modal.environment && <p className="permanent-delete-note">{t(modal.collection ? "Original files and folders stay in place." :
                  modal.archive ? "These items will be permanently deleted from the archive." : "This action cannot be undone.")}</p>}
                {modal.environment && <dl className="environment-source">
                  <dt>{t("Scope")}</dt><dd>{t(environmentScopeNames[modal.environment.scope])}</dd>
                </dl>}
                {permanent && !modal.collection && !modal.archive && !modal.environment && <p>{t("The selected items will be deleted directly.")}</p>}
                {affectedDocuments.length > 0 && <p>{t(affectedDocuments.length === 1
                  ? "The open document tab will close." : "The affected document tabs will close.")}</p>}
                {affectedDocuments.includes(true) && <p className="permanent-delete-note">
                  {t("Confirming will discard unsaved edits in the affected tabs.")}
                </p>}
                {permanentSsh && Boolean(modal.directories?.length) &&
                  <p className="permanent-delete-note">{t("Selected folders and all their contents will be deleted.")}</p>}
                {modal.showPaths && modal.names.length > 1 &&
                  <ul className="file-action-paths">{modal.names.map((path) => <li key={path}>{path}</li>)}</ul>}
                {remoteRecycle && modal.remote?.environment?.recycleBin?.folder && <p dir="auto">{modal.remote.environment.recycleBin.folder}</p>}
              </div>
            </div>
            : <label className="field">{t("Name")}
              <HistoryField historyKey={modal.kind + "-name"} aria-label={t("Name")} data-initial-focus value={name} type="text" required onValueChange={setName}
                onFocus={(event) => { if (modal.kind === "rename") event.currentTarget.select(); }} />
            </label>}
          {modal.kind === "newFile" && <label className="field new-file-encoding">{t("Encoding")}
            <select aria-label={t("Encoding")} value={encoding} disabled={waiting}
              onChange={(event) => setEncoding(event.target.value as TextEncoding)}>
              {Object.entries(textEncodingLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
            </select>
          </label>}
          {modal.kind === "newFile" && <p dir="auto">{remoteAddress ? remoteAddress + " · " + modal.path : modal.path}</p>}
          {error && <p className="dialog-error" role="alert">{errorText(error)}</p>}
          {updatesArchive && waiting && <progress aria-label={t("Archive update progress")} max={100} value={archiveChange.progress} />}
          {sshDeleting && removing ? <>
            <DeletionMeter label="Overall progress" current={completed} total={modal.names.length} />
            {cancelingRemote && <p role="status">{t("Cancelling deletion…")}</p>}
          </> : canCancelRemote && removing && waiting && <>
            <progress aria-label={t(remoteRecycle ? "Moving to the remote recycle bin" : "Deleting…")} max={modal.names.length} value={completed} />
            <p role="status">{t("{0} of {1} completed", completed, modal.names.length)}</p>
          </>}
          {!modal.remote && !modal.archive && !modal.kswitcher && !modal.shared && !modal.environment && windowsClient && isPermissionError(error) &&
            <ElevationButton directory={modal.path} selected={modal.kind === "rename" ? modal.name : undefined} />}
          {!modal.remote && !modal.archive && !modal.kswitcher && !modal.shared && windowsClient && isLockError(error) && <div className="dialog-actions"><Button type="button" onClick={() => setLockPaths(
            ("names" in modal ? modal.names : [modal.name]).filter(Boolean).map((name) => placePath(childPlace(localPath(modal.path), name))),
          )}>{t("Find locking processes")}</Button></div>}
        </div>
        <footer className="dialog-footer">
          <Button className="secondary" type="button" data-initial-focus={removing ? true : undefined} onClick={close}
            disabled={waiting && (canCancelRemote ? cancelingRemote : !updatesArchive || archiveChange.canceling)}>
            {t(sshDeleting ? "Cancel deletion" : archiveChange.canceling || cancelingRemote ? "Canceling…" : "Cancel")}
          </Button>
          {!sshDeleting && <Button type="submit" className={permanent ? "alert-confirm" : removing ? undefined : "primary"}
            disabled={waiting || (!removing && (!name || name === modal.name && modal.kind === "rename"))}>
            {waiting ? t("Working…") : recursive ? t("Delete contents") : modal.kind === "newFile" ? t("Create") :
              modal.environment ? t("Delete") : title}
          </Button>}
        </footer>
      </form>
    </Dialog>
    {sshApproval && <TransferSudoPrompt key={sshApproval.request.ticket} id={sshApproval.id} request={sshApproval.request}
      operation="delete" onClose={() => setSshApproval((current) => current?.request.ticket === sshApproval.request.ticket ? undefined : current)} />}
    {sudoOperation && modal.remote?.kind === "ssh" && <SudoDialog address={modal.remote.address}
      path={`/${[...modal.remote.segments, sudoOperation.name].join("/")}`} operation={sudoOperation.kind === "rename" ? "rename" : "createFile"}
      onClose={() => setSudoOperation(undefined)} onConfirm={(password) =>
        onSubmit(sudoOperation, false, undefined, password)} />}
    {lockPaths && <LockDialog paths={lockPaths} elevation={{ directory: modal.path, selected: modal.kind === "rename" ? modal.name : undefined }}
      onClose={() => setLockPaths(null)} />}
    </>
  );
}
