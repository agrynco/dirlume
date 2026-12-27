import { invalidateWorktree } from "./gitStatusCache";
import { Channel, isTauri } from "@tauri-apps/api/core";
import { invokeWithDiagnostics as invoke, reportFrontendError, type BackgroundListing } from "./diagnostics";
import { t } from "./i18n";
import type { ImageTransform, Size } from "./imageCrop";
import type { CollectionEntry } from "./collections";
import type { DiffResult } from "./compare.worker";

export interface Entry extends Partial<PanelMetadata> {
  name: string;
  directory: boolean;
  link: boolean;
  hidden: boolean;
  system?: boolean;
  size: number | null;
  modified: number | null;
  connection?: SavedConnection;
  collection?: CollectionEntry;
  googleDrive?: GoogleDriveItem;
  extension?: ExtensionNode;
  description?: string | null;
  environmentName?: string;
  allocationId?: string;
  tree?: {
    parent: TreePlace;
    segments: readonly string[];
    expanded: boolean;
    loading: boolean;
    error?: string;
    stale?: boolean;
  };
}

export type FileFlag = "readOnly" | "archive" | "hidden" | "system" | "compressed" | "encrypted" | "notIndexed" | "ownerWritable";

export interface AttributeChange {
  flag: FileFlag;
  enabled: boolean;
}

export interface FileAttributes {
  flags: (AttributeChange & { writable: boolean })[];
  created: number | null;
  accessed: number | null;
  modified: number | null;
  owner: string | null;
  mode: string | null;
}

export type SortMetadataField = "created" | "accessed" | "changed" | "allocated" | "streamCount" | "streamSize";

export interface PanelMetadataRequest {
  directory: string;
  name: string;
  owner: boolean;
  links: boolean;
  sortFields?: SortMetadataField[];
}

export interface PanelMetadata extends Partial<Record<SortMetadataField, number | null>> {
  owner: string | null;
  hardLinks: number | null;
}

export interface Listing {
  entries: Entry[];
  omitted: number;
}

export type SpaceChange =
  | { parent: number; name: string; directory: boolean; size: number | null; allocated: number | null; shared: boolean }
  | { closed: number; error: string | null; partial: boolean };

export type SpaceScanEvent =
  | { kind: "start"; strategy: "walk" | "mft" }
  | { kind: "batch"; changes: SpaceChange[] }
  | { kind: "finished" };

export type FtpSearchEvent =
  | { kind: "batch"; segments: string[]; prefix: string; entries: Entry[] }
  | { kind: "done"; omitted: number };

export interface LocalListing extends Listing {
  path: string;
  parent: string | null;
}

export type FolderLinkType = "none" | "junction" | "symbolic";
export interface FolderCreation {
  last: string | null;
  failure: { name: string; error: string } | null;
}

export interface CopyOptions {
  access: "default" | "copy" | "inherit";
  preserveTimestamps: boolean;
  followLinks: boolean;
  mask?: string;
}

type SmbMount = { server: string; root: string; share: string };
type SmbConnection =
  | { kind: "opened"; listing: LocalListing; warning: string | null; mount?: SmbMount }
  | { kind: "shares"; server: string; names: string[]; warning: string | null }
  | { kind: "credentials_required"; error: string | null };

export interface QuickLocation {
  label: string;
  path: string;
  userFolder?: boolean;
}

export interface ComputerDrive {
  name: string;
  type?: number | null;
  userFolder?: boolean;
  total: number | null;
  available: number | null;
}

export interface LanGroupStatus {
  active: boolean;
  remembered: boolean;
  writable: boolean;
  storageError: string | null;
}

export interface LanPeer {
  id: string;
  name: string;
  online: boolean;
}

export interface LanPairStatus {
  available: LanPeer[];
  paired: LanPeer[];
  attempt: { id: string; peer: string; incoming: boolean; number: number | null;
    choices: number[] | null; finishing: boolean } | null;
  notice: { id: string; peer: string; incoming: boolean; error: string | null } | null;
  writable: boolean;
  discovering: boolean;
  discoveryEnabled: boolean;
  storageRestoreRequired: boolean;
  storageError: string | null;
}

export type GoogleDriveItem = {
  id: string; name: string; directory: boolean; size: number | null; modified: number | null;
  webViewLink: string | null; download: boolean;
};
export type GoogleDriveProfile = { kind: "googleDrive"; id: string; label: string; email: string; signInNeeded: boolean };
export type GoogleDrivePlace = { kind: "googleDrive"; id: string; address: string; email?: string; folders: { id: string; name: string }[] };
export type GoogleDriveChange =
  | { kind: "createFolder" | "createFile"; parent: string; name: string }
  | { kind: "rename"; item: string; name: string }
  | { kind: "trash" | "delete"; item: string };
export const googleDriveSignInRequired = "Sign in to this Google Drive account again.";

export type ExtensionNode = {
  reference: string;
  name: string;
  kind: "file" | "folder";
  capabilities: ("read" | "write")[];
  size: number | null;
  modified: number | null;
  mimeType: string | null;
  revision: string | null;
};
export type ExtensionSource = { id: string; name: string; canAddConnection: boolean; help?: string | null };
export type ExtensionViewer = { id: string; name: string; source: string; nodeKind?: "file" | "folder" | null; mimeType?: string | null; help?: string | null };
export type ExtensionRegistration = {
  id: string;
  name: string;
  version: string;
  sources: ExtensionSource[];
  viewers: ExtensionViewer[];
  help: { id: string; title: string; documents: Record<string, string> }[];
};
export type ExtensionChoice = { plugin: string; source: ExtensionSource; viewers: ExtensionViewer[] };
export type ExtensionConnection = { id: string; label: string };
export type ExtensionSetupField = { id: string; label: string; required: boolean; secret: boolean };
export type ExtensionPlace = {
  kind: "extension";
  plugin: string;
  source: string;
  connection: string;
  address: string;
  session: number;
  root: string;
  help?: string | null;
  viewers?: ExtensionViewer[];
  folders: { id: string; name: string }[];
};

export const extensionApi = {
  catalog: () => invoke<{ plugins: ExtensionRegistration[]; problems: { plugin: string; reason: string }[] }>("list_extensions"),
  open: (plugin: string, source: string, profile: string | null) =>
    invoke<{ session: number; root: ExtensionNode }>("open_extension_source", { plugin, source, profile }),
  list: (session: number, folder: string, cursor: string | null, background?: BackgroundListing) =>
    invoke<{ nodes: ExtensionNode[]; cursor: string | null }>("list_extension_folder", { session, folder, cursor }, undefined, background),
  stat: (session: number, reference: string) => invoke<ExtensionNode>("stat_extension_node", { session, reference }),
  retain: (sessions: number[]) => invoke<void>("retain_extension_sessions", { sessions }),
  help: (plugin: string, topic: string, language: string) => invoke<string>("read_extension_help", { plugin, topic, language }),
  setup: (plugin: string, source: string) => invoke<ExtensionSetupField[]>("extension_connection_setup", { plugin, source }),
  addConnection: (plugin: string, source: string, values: Record<string, string>) =>
    invoke<ExtensionConnection>("add_extension_connection", { plugin, source, values }),
  openViewer: (session: number, viewer: string, reference: string) => invoke<void>("open_extension_viewer", { session, viewer, reference }),
};

export type FileLocation =
  | GoogleDrivePlace
  | ExtensionPlace
  | { kind: "local"; path: string; parent: string | null; smb?: SmbMount }
  | { kind: "smbRoot"; path: string }
  | { kind: "server"; id: number; share: string; address: string; origin: string; segments: string[]; writable?: boolean; pairedComputer?: boolean; profileId?: string; groupPeer?: string }
  | { kind: "ftp"; id: number; profileId: string; address: string; origin: string; segments: string[];
      directories?: DirectoryPreferences; environment?: EnvironmentPreferences }
  | { kind: "archive"; id: number; path: string; parent: string; segments: string[]; writable: boolean; canAdd: boolean; address: string;
      remoteArchive?: RemoteArchiveSource }
  | { kind: "ssh"; id: number; profileId: string; address: string; origin: string; segments: string[];
      directories?: DirectoryPreferences; environment?: EnvironmentPreferences }
  | { kind: "kswitcher"; directory: string; peer: string; address: string; path: string; parent: string | null; capabilities?: KSwitcherCapabilities };

export const connectionSourceNames = { netbox: "NetBox", smb: "SMB", remote: "Remote computers", googleDrive: "Google Drive" } as const;
export type ConnectionSource = keyof typeof connectionSourceNames;
export const retiredKSwitcherLan = "KSwitcher LAN file access was retired. Pair this computer through Dirlume LAN.";
async function rejectRetiredKSwitcher(): Promise<never> { throw new Error(retiredKSwitcherLan); }
export type ConnectionLocation = { kind: "connections"; source: ConnectionSource; from: FileLocation | null; trail?: FileLocation };
export type CollectionPlace = { kind: "collection"; folders: { id: string; name: string }[] };
export type EnvironmentPlace = { kind: "environment"; scope: EnvironmentScope | null };
export type PaneFolder = FileLocation | CollectionPlace | EnvironmentPlace;
export type Place = PaneFolder | ConnectionLocation;
export type SavedConnection =
  | GoogleDriveProfile
  | ({ kind: "ftp" } & FtpProfile)
  | ({ kind: "ssh" } & SshProfile)
  | { kind: "smb"; id: string; label: string; path: string }
  | { kind: "server"; id: string; label: string; credential: string }
  | { kind: "kswitcher"; id: string; label: string; peer: string };

export type RemotePlace = Exclude<FileLocation, { kind: "local" | "smbRoot" | "archive" }>;
export type SmbPlace = Extract<Place, { kind: "local" | "smbRoot" }>;
export type FilePlace = Exclude<FileLocation, { kind: "smbRoot" }>;
export function isFileLocation(place: Place | null | undefined): place is FileLocation {
  return !!place && place.kind !== "connections" && place.kind !== "collection" && place.kind !== "environment";
}
export function isFilePlace(place: Place | null | undefined): place is FilePlace {
  return isFileLocation(place) && place.kind !== "smbRoot";
}
export type FtpPlace = Extract<Place, { kind: "ftp" }>;
export type SshPlace = Extract<Place, { kind: "ssh" }>;
export type FileServerPlace = FtpPlace | SshPlace;
export type LanGroupPlace = Extract<Place, { kind: "server" }> & { groupPeer: string };
export type WritableServerPlace = LanGroupPlace | (Extract<Place, { kind: "server" }> & { writable: true });
export type TreePlace = FilePlace;
export type LanChange = { kind: "folder" } | { kind: "create_text"; encoding: TextEncoding } |
  { kind: "delete"; recursive: boolean } | { kind: "rename"; name: string };
export function isLanGroupPlace(place: Place | null | undefined): place is LanGroupPlace {
  return place?.kind === "server" && typeof place.groupPeer === "string";
}
export function isWritableServerPlace(place: Place | null | undefined): place is WritableServerPlace {
  if (isLanGroupPlace(place)) return place.segments.length > 0;
  return place?.kind === "server" && place.writable === true;
}
export type FileServer = Pick<FileServerPlace, "kind" | "id">;
export function isFileServer(place: Place | null | undefined): place is FileServerPlace {
  return place?.kind === "ftp" || place?.kind === "ssh";
}
export function supportsFileTree(place: Place | null | undefined): place is TreePlace {
  return !!place && place.kind !== "connections" && place.kind !== "smbRoot" && place.kind !== "extension" && place.kind !== "environment" &&
    (place.kind !== "kswitcher" || !!place.path) && (!isLanGroupPlace(place) || !!place.segments.length);
}
export type ArchivePlace = Extract<Place, { kind: "archive" }>;
export type RemoteArchiveSource = { folder: SshPlace; name: string };
export type ArchivePreparation = { bytes: number; total: number | null };
type OpenedArchive = { id: number; path: string; parent: string; writable: boolean; canAdd: boolean; listing: Listing };
export type ArchiveChange = { kind: "folder"; parent: string[]; name: string }
  | { kind: "text"; parent: string[]; name: string; encoding: TextEncoding }
  | { kind: "rename"; segments: string[]; name: string };
export type TextPlace = FilePlace;
export type KSwitcherPlace = Extract<Place, { kind: "kswitcher" }>;

export type ArchiveSettings = {
  format: string; appendExtension: boolean; level: number; method: string; solid: boolean; encrypted: boolean;
  encryptHeaders: boolean; volumeBytes: number | null; selfExtracting: boolean; exclude: string;
  openForWriting: boolean; keepWarnings: boolean;
};

export type CreateArchive = Omit<ArchiveSettings, "encrypted"> & {
  directory: string; names: string[]; destination: string; password: string | null;
  deleteSources: boolean; overwrite: boolean;
};

export interface DirectoryPreferences {
  startingFolder: string;
  rememberLast: boolean;
  cacheListings: boolean;
  cacheChanges: boolean;
  persistentCache: boolean;
  resolveLinks: boolean;
}

export interface EnvironmentPreferences {
  lineEnding: "lf" | "crlf";
  listingTime: "asReported" | "fixedOffset" | "localZone";
  serverOffsetMinutes: number;
  daylightSaving: "atTimestamp" | "currentOffset";
  preserveDownloadTimestamps: boolean;
  recycleBin?: RemoteRecyclePreferences;
}

export interface RemoteRecyclePreferences {
  folder: string;
  keepDeleted: boolean;
  keepOverwritten: boolean;
}

export interface FtpProfile {
  id: string;
  label: string;
  host: string;
  port: number;
  username: string;
  codePage: number | null;
  encryption?: FtpEncryption;
  ftpOptions?: FtpOptions;
  directories?: DirectoryPreferences;
  environment?: EnvironmentPreferences;
  connectionOptions?: ConnectionPreferences;
  proxy?: ProxySettings;
}

export type ProxyMode = "none" | "socks5" | "httpConnect";
export interface ProxySettings {
  mode: ProxyMode;
  host: string;
  port: number;
  username: string;
  skipLoopback: boolean;
  resolveLocally: boolean;
  hasPassword?: boolean;
}
export type ProxyInput = Omit<ProxySettings, "hasPassword"> & { password?: string };
type FtpProfileInput = Omit<FtpProfile, "id" | "proxy"> & { id?: string; password?: string; proxy?: ProxyInput };

export type FtpEncryption = "plain" | "explicitTls" | "implicitTls";
export interface FtpOptions {
  mlsd: "auto" | "on" | "off";
  activeMode: boolean;
  emptyPassword: boolean;
  postLoginCommands: string[];
  rawIacCommands: boolean;
  rawIacPwd: boolean;
}

export type ConnectionTiming = { mode: "default" | "disabled" } | { mode: "custom"; seconds: number };
export interface ConnectionPreferences {
  timeout: ConnectionTiming;
  keepalive: ConnectionTiming;
  addressFamily: "auto" | "ipv4" | "ipv6";
  optimizeBuffer: boolean;
}

async function netBoxRequest<T>(signal: AbortSignal | undefined, run: (request?: string) => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  if (!signal || !isTauri()) return run();
  const request = await invoke<string>("begin_netbox_request");
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    void invoke<void>("finish_netbox_request", { id: request }).catch(() => {});
  };
  signal.addEventListener("abort", finish, { once: true });
  try {
    signal.throwIfAborted();
    return await run(request);
  } finally {
    signal.removeEventListener("abort", finish);
    finish();
  }
}

export interface SshHostSettings {
  host: string;
  port: number;
  username: string;
  auth: { kind: "password" } | { kind: "privateKey"; path: string };
}

export interface SshJumpHost extends SshHostSettings {
  id: string;
  hasSecret: boolean;
}

export interface SshProfile extends SshHostSettings {
  id: string;
  label: string;
  hasSecret: boolean;
  jumpHosts?: SshJumpHost[];
  directories?: DirectoryPreferences;
  environment?: EnvironmentPreferences;
  connectionOptions?: ConnectionPreferences;
  proxy?: ProxySettings;
  compatibility?: SshCompatibility;
}

export interface SshCompatibility {
  sftpCommand: string;
  signedTimestamps: boolean;
  shell: "automatic" | "bash" | "zsh" | "sh";
}

export interface SshHostVerification {
  host: string;
  port: number;
  fingerprint: string;
}

type SshVerificationRequired = { kind: "verifyHost"; verification: SshHostVerification };
type ConnectedFileServer = Connection & {
  segments: string[]; directories?: DirectoryPreferences; environment?: EnvironmentPreferences; unavailableFolders?: string[];
};
type SshConnection = ({ kind: "connected" } & ConnectedFileServer) | SshVerificationRequired;
export type SshHostInput = SshHostSettings & { secret?: string; clearSecret?: boolean };
type SshProfileInput = SshHostInput & {
  id?: string; label: string; jumpHosts?: (SshHostInput & { id?: string })[]; directories?: DirectoryPreferences; environment?: EnvironmentPreferences;
  connectionOptions?: ConnectionPreferences;
  proxy?: ProxyInput;
  compatibility?: SshCompatibility;
};

export interface NamedFile {
  place: TextPlace;
  name: string;
  driveItem?: string;
  extension?: ExtensionNode;
}

export interface KSwitcherPeer {
  id: string;
  name: string;
  online?: boolean;
}

export interface KSwitcherCapabilities {
  write: boolean;
  delete: boolean;
  revisionRead: boolean;
  onHostTransfer: boolean;
  localEndpoint: boolean;
  conflictPrompt?: boolean;
}

type KSwitcherChange = { kind: "create_file"; encoding: TextEncoding } | { kind: "create_folder" | "recycle" } |
  { kind: "rename"; name: string } | { kind: "delete"; recursive: boolean };

export function kswitcherPath(directory: string, name: string) {
  return directory.replace(/[\\/]+$/, "") + "\\" + name;
}

export const textEncodingLabels = {
  utf8: "UTF-8",
  utf8_bom: "UTF-8 with BOM",
  utf16_le: "UTF-16 LE",
  utf16_be: "UTF-16 BE",
} as const;
export type TextEncoding = keyof typeof textEncodingLabels;

export interface DiskSpace {
  available: number;
  total: number;
}

export type VolumeCapacity = DiskSpace & { used?: number | null };

export interface GoogleDriveQuota {
  limit: number | null;
  usage: number | null;
  usageInDrive: number | null;
  usageInDriveTrash: number | null;
}

export interface GoogleDriveSpacePage {
  items: { id: string; name: string; directory: boolean; quotaBytes: number | null }[];
  nextPageToken: string | null;
  partial: boolean;
}

export interface VolumeInformation {
  path: string;
  share: boolean;
  label: string | null;
  filesystem: string | null;
  driveType: "removable" | "fixed" | "network" | "optical" | "memory" | null;
  identifier: string | null;
  capacity: VolumeCapacity | null;
}

export interface DiskSystemInformation {
  computer: string | null;
  user: string | null;
  elevated: boolean;
  memoryTotal: number | null;
  memoryAvailable: number | null;
  memoryInstalled: number | null;
  commitUsed: number | null;
  commitLimit: number | null;
}

export type DiskFolderReadme = { kind: "missing" } | { kind: "unreadable"; name: string } |
  { kind: "preview"; name: string; text: string; truncated: boolean };

export interface GitBranch {
  reference: string;
  name: string;
  tip: string;
  remote: boolean;
}

export interface GitRepository {
  root: string;
  name: string;
  headRef: string | null;
  head: string | null;
  branches: GitBranch[];
  tags?: { reference: string; name: string }[];
}

export type GitBranchAction = "create" | "track" | "switch" | "rename" | "delete";
export interface GitBranchRequest {
  action: GitBranchAction;
  expectedHeadRef: string | null;
  expectedHead: string | null;
  reference: string | null;
  tip: string | null;
  name: string | null;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitHistory {
  commits: GitCommit[];
  nextOffset: number | null;
}

export interface GitGraphCommit extends GitCommit {
  parents: string[];
  side: "base" | "target" | "shared" | null;
}

export interface GitGraphPage {
  base: string;
  target: string | null;
  commits: GitGraphCommit[];
  nextOffset: number | null;
}

export interface GitDetails {
  message: string;
  merge: boolean;
  firstParent: string | null;
  changes: { status: string; path: string; previousPath: string | null }[];
}

export interface GitFileCommit extends GitCommit {
  parent: string | null;
  merge: boolean;
  change: GitDetails["changes"][number];
}

export type GitFileContent = { state: "available"; text: string } | { state: "missing" | "binary" | "oversized" };
export interface GitFileContext {
  root: string;
  path: string;
  head: string | null;
  hasHistory: boolean;
  hasBlame: boolean;
  hasDiff: boolean;
}
export type GitFileLaunch = { path: string; action: "history" | "blame" | "compare"; head: string } | { path: string; action: "diff" };
export type GitPaneSource = { kind: "local"; directory: string } | { kind: "ssh"; id: number; segments: string[] };
export interface GitPaneStatus {
  tracked?: string[];
  root: string;
  prefix: string;
  head: string | null;
  headRef: string | null;
  metadata: string | null;
  changes: GitWorkingChange[];
}
export type GitPaneRequest = { kind: "diff"; path: string; head: string | null; group?: GitChangeGroup } |
  { kind: "compare"; path: string; revision: string; previousPath?: string } |
  { kind: "revision"; path: string; revision: string } | { kind: "history"; path: string; tip: string; offset: number };
export type GitTextVersions = { left: GitFileContent; right: GitFileContent };
export type GitPaneFileDiff = { change: GitWorkingChange; versions: GitTextVersions | null; comparison?: DiffResult };
export type GitFileHistoryPage = { commits: GitFileCommit[]; nextOffset: number | null };
type GitPaneReadResults = { diff: GitPaneFileDiff[]; compare: GitTextVersions; history: GitFileHistoryPage; revision: GitFileContent };
export interface GitBlameLine {
  number: number;
  original: number;
  hash: string;
  author: string;
  time: number;
  path: string;
  text: string;
}
export interface GitFileBlame {
  revision: string;
  path: string;
  content: { state: "available"; lines: GitBlameLine[] } | { state: "empty" | "missing" | "binary" | "oversized" };
}

export interface GitFileRevision {
  revision: string;
  path: string;
  content: GitFileContent;
}

export interface GitComparison {
  base: string;
  target: string;
  baseOnly: GitHistory;
  targetOnly: GitHistory;
  changes: GitDetails["changes"];
}

export type GitRevisionDiff = Pick<GitWorkingDiff, "patch" | "fallback">;

export interface GitMergeReview {
  headRef: string;
  head: string;
  sourceRef: string;
  sourceTip: string;
}
export interface GitMergePlan {
  review: GitMergeReview;
  fastForward: boolean;
  upToDate: boolean;
  changes: GitDetails["changes"];
}
export type GitOperation = "merge" | "cherryPick" | "revert" | "rebase";
export interface GitMergeSession { operation: GitOperation; head: string; sources: string[] }
interface GitMergeVersion { mode: string; oid: string }
export interface GitMergeConflict {
  path: string;
  base: GitMergeVersion | null;
  ours: GitMergeVersion | null;
  theirs: GitMergeVersion | null;
}
export interface GitMergeState { session: GitMergeSession; conflicts: GitMergeConflict[] }
interface GitConflictText { text: string | null; fallback: "binary" | "oversized" | "unsupported" | null }
export interface GitConflictPreview {
  base: GitConflictText | null;
  ours: GitConflictText | null;
  theirs: GitConflictText | null;
  workingPath: string | null;
}
export type GitMergeResolution = "ours" | "theirs" | "working";
export type GitMergeMode = "fastForward" | "mergeCommit";

export type GitHistoryAction = "cherryPick" | "revert" | "softReset" | "mixedReset" | "hardReset";
export interface GitHistoryReview {
  action: GitHistoryAction;
  head: string;
  headRef: string | null;
  target: string;
  parent: number | null;
  index: GitIndexSnapshot;
  trackedChanges: number[] | null;
}
export interface GitHistoryPlan {
  review: GitHistoryReview;
  subject: string | null;
  parents: string[];
  paths: GitDetails["changes"];
  localChanges: GitWorkingChange[];
}
export interface GitRebaseReview {
  head: string;
  headRef: string;
  base: string;
  baseRef: string | null;
  index: GitIndexSnapshot;
}
export interface GitRebasePlan { review: GitRebaseReview; commits: GitCommit[]; merges: string[] }
export type GitRebaseAction = "pick" | "reword" | "squash" | "drop";
export interface GitRebaseStep { hash: string; action: GitRebaseAction; message: string | null }
export interface GitReflogEntry { hash: string; selector: string; action: string; subject: string }
export interface GitReflog { entries: GitReflogEntry[]; nextOffset: number | null }
export interface GitPushReview {
  head: string;
  headRef: string;
  remote: string;
  destination: string;
  expected: string;
  url: string;
  urlDigest: number[];
}
export interface GitWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  primary: boolean;
}
export interface GitWorktreeCreate {
  destination: string;
  revision: string;
  expectedCommit: string;
  branch: string | null;
  detach: boolean;
}
export interface GitSubmodule { path: string; status: string; head: string }
export interface GitLfsState { installed: boolean; version: string | null; status: string | null; remotes: string[] }
export type GitLfsAction = "fetch" | "pull" | "push";
export interface GitBisectState { start: string; head: string; log: string; concluded: boolean }
export type GitBisectAction = "good" | "bad" | "skip" | "reset";
export type GitSetupAction = "clone" | "init" | "open";
export interface GitRemote { name: string; fetchUrls: string[]; pushUrls: string[]; stamp: number[] }
export type GitRemoteAction = "add" | "rename" | "setFetchUrl" | "setPushUrl" | "clearPushUrl" | "remove";
export interface GitUpstream {
  headRef: string | null;
  head: string | null;
  reference: string | null;
  remote: string | null;
  remoteRef: string | null;
  tip: string | null;
}
export interface GitRemoteRefReview {
  remote: GitRemote;
  pushUrl: string;
  source: string | null;
  object: string | null;
  destination: string;
  deleteTip: string | null;
}

export type GitChangeGroup = "staged" | "unstaged" | "untracked";
export type GitWorkingChange = GitDetails["changes"][number] & { group: GitChangeGroup };
export interface GitIndexSnapshot {
  headRef: string | null;
  head: string | null;
  gitDir: string;
  index: string;
}
export interface GitWorkingIndex {
  snapshot: GitIndexSnapshot;
  writeBlocked: boolean;
  submodules: string[];
  changes: GitWorkingChange[];
}
export type GitIndexAction = "stage" | "unstage";
export interface GitBulkPlan {
  expected: GitIndexSnapshot;
  changes: GitWorkingChange[];
  action: GitIndexAction;
  stamps: unknown[];
}
export interface GitHunkReview { expected: GitIndexSnapshot; change: GitWorkingChange; stamp: number[] }
export interface GitHunkPlan { review: GitHunkReview; hunks: string[] }
export interface GitDiscardReview { expected: GitIndexSnapshot; change: GitWorkingChange; stamps: unknown[] }
export interface GitDiscardPlan { review: GitDiscardReview; diff: GitWorkingDiff }
export interface GitStashEntry { hash: string; position: number; subject: string }
export interface GitStashChange { base: string | null; target: string; change: GitDetails["changes"][number] }
export interface GitStashPreview { combined: GitStashChange[]; staged: GitStashChange[]; working: GitStashChange[] }
export type GitStashAction = "apply" | "pop" | "drop";
export interface GitStashResult { changes: GitWorkingChange[]; error: string | null }
export interface GitWorkingDiff {
  workingPath: string | null;
  workingText: boolean;
  patch: string | null;
  fallback: "binary" | "conflict" | "oversized" | "unsupported" | null;
  unborn: boolean;
  versions?: { left: GitFileContent; right: GitFileContent } | null;
}

export type EnvironmentScope = "user" | "system" | "process";
export const environmentScopeNames = { user: "User variables", system: "System variables", process: "Dirlume process environment" } as const;
export type EnvironmentKind = "literal" | "expandable";
export interface EnvironmentRow {
  name: string;
  source: string;
  overriddenBy: string | null;
}
export interface EnvironmentValue extends EnvironmentRow {
  value: string;
  kind: EnvironmentKind;
}
export interface EnvironmentInfo {
  target: string;
  activation: string;
  startupFile: string | null;
  integrationEnabled: boolean;
  expandable: boolean;
}
export interface EnvironmentEdit {
  name: string;
  value: string;
  kind: EnvironmentKind;
  expected: EnvironmentValue | null;
  replacePath: boolean;
}
export type EnvironmentOutcome = "saved" | "conflict" | "invalid" | "denied" | "failed";
export interface EnvironmentSave {
  outcomes: { name: string; result: EnvironmentOutcome }[];
  integration: EnvironmentOutcome | null;
}

import type { MenuRun, MenuEntry, MenuSource, MenuSourceVersion, PreparedMenuRun } from "./userMenu";

export type TerminalOutput = { event: "data"; data: string } | { event: "finished"; code: number } | { event: "closed" | "disconnected" };
export type TerminalInvocation = { command: string; directory: string; menu?: boolean };
export type TerminalDraftInput = { type: "draft"; text: string; replace?: boolean };
export type TerminalCommand = TerminalInvocation | TerminalDraftInput | null;
export type TerminalSession = { id: number; path: string; refreshEnvironment: boolean } &
  ({ kind: "local"; shell?: "powershell" | "cmd"; userMenu?: MenuRun } | { kind: "ssh"; connection: number; address: string; segments: string[] });
type CommandCompletionRange = { index: number; length: number; matches: { label: string; text: string; directory: boolean }[] };
export type CommandCompletion = CommandCompletionRange & { exclusive?: boolean; workingDirectory?: CommandCompletionRange };
export type ShellCompletionEnvironment = Record<string, string | null>;
export interface SizeResult {
  name: string;
  bytes: number;
  incomplete: boolean;
  unavailable?: boolean;
}

export type Operation =
  | { kind: "open" | "create_folder" | "recycle" | "delete"; name: string }
  | { kind: "create_file"; name: string; encoding?: TextEncoding }
  | { kind: "rename"; name: string; new_name: string };

export type Deletion = { directory: string; names: string[]; permanent: boolean; relativePaths?: string[][] };
export type DeletionCounts = { completed: number; skipped: number; failed: number; unprocessed: number };
export type DeletionSelection = { files: number; folders: number; bytes: number; incomplete: boolean; availableBefore: number | null };
export type DeletionProgress = { path: string; currentTotal: number; currentProcessed: number; counts: DeletionCounts };
export type DeletionEvent =
  | { phase: "preparing"; path: string; selection: DeletionSelection }
  | { phase: "removing"; progress: DeletionProgress; selection: DeletionSelection }
  | { phase: "removed"; segments: string[] }
  | { phase: "locked"; token: number; path: string };
export type DeletionResult = { selection: DeletionSelection; counts: DeletionCounts; cancelled: boolean; removedPaths: string[][];
  availableAfter: number | null; failures: { path: string; message: string }[] };
export type DeletionDecision = "retry" | "skip" | "skipRemaining";

export type TransferSource =
  | { kind: "extension"; session: number; reference: string }
  | { kind: "google_drive"; profile: string; item: string; name: string; parent: string; folder: boolean }
  | { kind: "local"; directory: string; name: string }
  | { kind: "server"; connection: number; segments: string[]; folder: boolean; modified?: number; writable_server?: true }
  | { kind: "ftp"; connection: number; segments: string[] }
  | { kind: "archive"; archive: number; segments: string[] }
  | { kind: "ssh"; connection: number; segments: string[] }
  | { kind: "kswitcher"; directory: string; peer: string; path: string; name: string; folder: boolean; modified?: number };

export type ConflictPolicy = "ask" | "skip" | "overwrite" | "rename" | "newer";
export type TransferEntryDetails = { size: number; modified: number | null; directory: boolean };
export type TransferConflict = {
  path: string; directory: boolean; readOnly: boolean; confirmReadOnly: boolean; replaceable: boolean; allowRemember: boolean;
  incoming: TransferEntryDetails | null; existing: TransferEntryDetails;
};
export type TransferOutcome = { kind: "completed" | "skipped" }
  | { kind: "symbolic_links_skipped"; count: number; completed: boolean; sourceLink: boolean }
  | { kind: "source_retained"; destination: string; source: string; error: string };
export type TransferProgress = { file: string; path?: string; bytes: number; total: number | null };
export type TransferSudoRequest = { kind: "sudo_required"; ticket: string; address: string; path: string };
export type SshTransferLeg = "download" | "upload" | "direct" | "server";
export type TransferEvent = ({ kind: "progress" } & TransferProgress) |
  { kind: "conflict"; conflict: TransferConflict } |
  { kind: "ssh_route"; leg: SshTransferLeg } |
  TransferSudoRequest;

export type FileHistoryDirection = "undo" | "redo";
export interface FileHistory {
  entries: {
    id: number;
    moving: boolean;
    source: string;
    destination: string;
    time: number;
    outcome: string;
    reason: string | null;
    rows: { source: string; destination: string; outcome: string; error: string | null }[];
  }[];
  undo: number | null;
  redo: number | null;
  pending: FileHistoryDirection | null;
  changed: boolean;
}

interface Connection {
  id: number;
  address: string;
  origin: string;
  listing: Listing;
}

export interface TextDocument {
  text: string;
  encoding: TextEncoding;
  revision?: string;
}

export interface TextPages {
  id: number;
  encoding: TextEncoding;
  length: number;
  pageCount: number;
}

export interface TextPage {
  text: string;
  firstLine: number;
}

export type LogCursor = { before: number; skipPartial: boolean };
export type DiagnosticEntry = { offset: number; text: string | null };
export type DiagnosticPage = { entries: DiagnosticEntry[]; older: LogCursor | null };

export type TextPoint = { page: number; offset: number };
export type TextMatch = { from: TextPoint; to: TextPoint };

export interface BytePage {
  length: number;
  data: number[];
}
export const fileBytePageSize = 1024;

export interface ProcessId {
  pid: number;
  started: number;
}

export interface ProcessInfo extends ProcessId {
  name: string;
  cpu: number;
  memory: number;
  executable: string | null;
  canTerminate: boolean;
  accessDenied?: boolean;
}

export type McpConnection = { endpoint: string; token: string };

export type ReleaseHighlights = { version: string; highlights: string[] };
type ReleaseNotesHistory = ReleaseHighlights & { previousHighlights?: ReleaseHighlights[] };
export type InstalledRelease = ReleaseNotesHistory & { showOnStartup: boolean };
export type AppUpdate = ReleaseNotesHistory & ({ kind: "install" } | { kind: "debian"; url: string });
export type UpdateProgress = { downloaded: number; total: number | null };

export type AdministratorWorkspace = {
  side: "left" | "right";
  directory: string;
  selected?: string | null;
  otherFolder?: string | null;
  otherAnalyzer?: string | null;
  lockingPaths?: readonly string[];
  split: number;
  preferences: object;
};

export const api = {
  googleDriveProfiles: () => invoke<Omit<GoogleDriveProfile, "kind">[]>("google_drive_profiles"),
  signInGoogleDrive: (id: string, profileId?: string) => invoke<string>("sign_in_google_drive", { id, profileId }),
  cancelGoogleDriveSignIn: (id: string) => invoke<void>("cancel_google_drive_sign_in", { id }),
  renameGoogleDrive: (id: string, label: string) => invoke<void>("rename_google_drive", { id, label }),
  removeGoogleDrive: (id: string) => invoke<void>("remove_google_drive", { id }),
  listGoogleDrive: (id: string, folder: string, background?: BackgroundListing) =>
    invoke<GoogleDriveItem[]>("list_google_drive", { id, folder }, undefined, background),
  googleDriveQuota: (id: string) => invoke<GoogleDriveQuota>("google_drive_quota", { id }),
  googleDriveSpacePage: (id: string, folder: string, pageToken: string | null, validateFolder: boolean) =>
    invoke<GoogleDriveSpacePage>("google_drive_space_page", { id, folder, pageToken, validateFolder }),
  changeGoogleDrive: (id: string, change: GoogleDriveChange) => invoke<string | null>("change_google_drive", { id, change }),
  mcpCliReady: () => invoke<void>("mcp_cli_ready"),
  startMcp: () => invoke<McpConnection>("start_mcp"),
  stopMcp: () => invoke<void>("stop_mcp"),
  mcpConnection: () => invoke<McpConnection | null>("mcp_connection"),
  mcpDecision: (id: string, approved: boolean) => invoke<void>("mcp_decision", { id, approved }),
  mcpResult: (id: string, output: { result?: unknown; error?: string }) => invoke<void>("mcp_result", { id, output }),
  buildVersion: () => invoke<string>("build_version"),
  readSettingsArchive: (title: string) => invoke<string | null>("read_settings_archive", { title }),
  writeSettingsArchive: (title: string, contents: string) => invoke<boolean>("write_settings_archive", { title, contents }),
  readWindowsSettings: () => invoke<{ preferences: object | null; settingsError: string | null; updateError: string | null } | null>("read_windows_settings"),
  saveWindowsPreferences: (preferences: object, onlyIfMissing = false) =>
    invoke<boolean>("save_windows_preferences", { preferences, onlyIfMissing }),
  errorLog: () => invoke<string | null>("error_log"),
  clearErrorLog: () => invoke<void>("clear_error_log"),
  checkForUpdate: (trigger: "automatic" | "manual") => invoke<AppUpdate | null>("check_for_update", { trigger }),
  installedRelease: () => invoke<InstalledRelease>("installed_release"),
  acknowledgeRelease: () => invoke<void>("acknowledge_release"),
  openToolWindow: (title: string, size?: { width: number; height: number }, comparison?: { left: NamedFile; right: NamedFile; key: string },
    initialPage?: import("./featureOptions").FeaturePage) =>
    invoke<void>("open_tool_window", { title, size, comparison, initialPage }),
  openFolderComparisonWindow: (folderComparison: import("./folderComparison").FolderComparisonWindow) =>
    invoke<void>("open_tool_window", { title: t("Compare folders"), folderComparison }),
  openGitDiffWindow: (title: string, gitDiff: import("./GitPaneInspection").GitDiffTarget) =>
    invoke<void>("open_tool_window", { title, gitDiff }),
  openGitInspectionWindow: (title: string, gitDiff: import("./gitInspection").GitInspectionTarget) =>
    invoke<void>("open_tool_window", { title, gitDiff }),
  setAppearancePicker: (picking: boolean) => invoke<void>("set_appearance_picker", { picking }),
  pickScreenColor: () => invoke<string | null>("pick_screen_color"),
  installUpdate: (version: string, onProgress: Channel<UpdateProgress>) =>
    invoke<void>("install_update", { version, onProgress }),
  locations: () => invoke<QuickLocation[]>("locations"),
  userFolders: () => invoke<QuickLocation[]>("user_folders"),
  spaceMount: (path: string) => invoke<{ path: string; share: boolean }>("space_mount", { path }),
  volumeInformation: (path: string, smbUri?: string) => invoke<VolumeInformation>("volume_information", { path, smbUri }),
  sshVolumeSpace: (id: number, segments: string[]) => invoke<VolumeCapacity | null>("ssh_volume_space", { id, segments }),
  serverVolumeSpace: (id: number, segments: string[]) => invoke<VolumeCapacity | null>("server_volume_space", { id, segments }),
  diskSystemInformation: () => invoke<DiskSystemInformation>("disk_system_information"),
  diskFolderReadme: (path: string) => invoke<DiskFolderReadme>("disk_folder_readme", { path }),
  scanLocalSpace: (root: string, id: string, output: Channel<SpaceScanEvent>) =>
    invoke<void>("scan_local_space", { root, id, output }),
  cancelSpaceScan: (id: string) => invoke<void>("cancel_space_scan", { id }),
  gitRepository: (path: string) => invoke<GitRepository>("git_repository", { path }),
  gitHistory: (root: string, tip: string, offset: number) => invoke<GitHistory>("git_history", { root, tip, offset }),
  gitCommitGraph: (root: string, request: { base: string; target: string | null; search: string; offset: number }) =>
    invoke<GitGraphPage>("git_commit_graph", { root, request }),
  gitGraphUpstream: (root: string, reference: string) =>
    invoke<{ reference: string; tip: string } | null>("git_graph_upstream", { root, reference }),
  gitFileHistory: (root: string, tip: string, path: string, offset: number) =>
    invoke<{ commits: GitFileCommit[]; nextOffset: number | null }>("git_file_history", { root, tip, path, offset }),
  gitFileRevision: (root: string, revision: string, path: string) =>
    invoke<GitFileRevision>("git_file_revision", { root, revision, path }),
  gitFileBlame: (root: string, tip: string, path: string) =>
    invoke<GitFileBlame>("git_file_blame", { root, tip, path }),
  gitFileContext: (directory: string, name: string) => invoke<GitFileContext>("git_file_context", { directory, name }),
  gitPaneLocation: (path: string) => invoke<[string, string]>("git_pane_location", { path }),
  gitPaneStatus: (source: GitPaneSource) => invoke<GitPaneStatus>("git_pane_status", { source }),
  gitChildStatus: (parent: string, names: string[]) => invoke<[string, boolean][]>("git_child_status", { parent, names }),
  gitPaneRead: <Request extends GitPaneRequest>(source: GitPaneSource, root: string, request: Request) =>
    invoke<GitPaneReadResults[Request["kind"]]>("git_pane_read", { source, root, request }),
  gitCompareText: (left: string, right: string, whitespace: boolean) =>
    invoke<DiffResult>("git_compare_text", { left, right, whitespace }),
  gitWorkingFileContent: (root: string, path: string) => invoke<GitFileContent>("git_working_file_content", { root, path }),
  gitDetails: (root: string, hash: string) => invoke<GitDetails>("git_details", { root, hash }),
  gitUpdateBranch: (root: string, request: GitBranchRequest) =>
    invoke<GitRepository>("git_update_branch", { root, request }).finally(() => invalidateWorktree(root)),
  gitCompareRevisions: (root: string, base: string, target: string) =>
    invoke<GitComparison>("git_compare_revisions", { root, base, target }),
  gitRevisionHistory: (root: string, included: string, excluded: string, offset: number) =>
    invoke<GitHistory>("git_revision_history", { root, included, excluded, offset }),
  gitRevisionDiff: (root: string, base: string | null, target: string, path: string, previousPath: string | null, reverse = false) =>
    invoke<GitRevisionDiff>("git_revision_diff", { root, base, target, path, previousPath, reverse }),
  gitMergeState: (root: string) => invoke<GitMergeState | null>("git_merge_state", { root }),
  gitMergePlan: (root: string, source: string) => invoke<GitMergePlan>("git_merge_plan", { root, source }),
  gitStartMerge: (root: string, review: GitMergeReview, mode: GitMergeMode) =>
    invoke<void>("git_start_merge", { root, review, mode }).finally(() => invalidateWorktree(root)),
  gitInspectMerge: (root: string, session: GitMergeSession, conflict: GitMergeConflict) =>
    invoke<GitConflictPreview>("git_inspect_merge", { root, session, conflict }),
  gitResolveMerge: (root: string, session: GitMergeSession, conflict: GitMergeConflict, resolution: GitMergeResolution) =>
    invoke<void>("git_resolve_merge", { root, session, conflict, resolution }).finally(() => invalidateWorktree(root)),
  gitFinishMerge: (root: string, session: GitMergeSession, abort: boolean) =>
    invoke<void>("git_finish_merge", { root, session, abort }).finally(() => invalidateWorktree(root)),
  gitHistoryPlan: (root: string, action: GitHistoryAction, target: string, parent: number | null) =>
    invoke<GitHistoryPlan>("git_history_plan", { root, action, target, parent }),
  gitEditHistory: (root: string, review: GitHistoryReview) =>
    invoke<void>("git_edit_history", { root, review }).finally(() => invalidateWorktree(root)),
  gitRebasePlan: (root: string, target: string) => invoke<GitRebasePlan>("git_rebase_plan", { root, target }),
  gitStartRebase: (root: string, review: GitRebaseReview, steps: GitRebaseStep[]) =>
    invoke<void>("git_start_rebase", { root, review, steps }).finally(() => invalidateWorktree(root)),
  gitReflog: (root: string, offset: number) => invoke<GitReflog>("git_reflog", { root, offset }),
  gitRecoverCommit: (root: string, target: string, name: string) =>
    invoke<void>("git_recover_commit", { root, target, name }).finally(() => invalidateWorktree(root)),
  gitPushRemotes: (root: string) => invoke<string[]>("git_push_remotes", { root }),
  gitPushLeasePlan: (root: string, remote: string, branch: string) =>
    invoke<GitPushReview>("git_push_lease_plan", { root, remote, branch }),
  gitPushWithLease: (root: string, review: GitPushReview) =>
    invoke<void>("git_push_with_lease", { root, review }),
  gitIndexState: (root: string) => invoke<GitWorkingIndex>("git_index_state", { root }),
  gitUpdateIndex: (root: string, expected: GitIndexSnapshot, change: GitWorkingChange, action: GitIndexAction, replace: boolean) =>
    invoke<void>("git_update_index", { root, expected, change, action, replace }).finally(() => invalidateWorktree(root)),
  gitCommitChanges: (root: string, expected: GitIndexSnapshot, message: string) =>
    invoke<string>("git_commit_changes", { root, expected, message }).finally(() => invalidateWorktree(root)),
  gitAmendChanges: (root: string, expected: GitIndexSnapshot, message: string) =>
    invoke<string>("git_amend_changes", { root, expected, message }).finally(() => invalidateWorktree(root)),
  gitBulkPlan: (root: string, expected: GitIndexSnapshot, changes: GitWorkingChange[], action: GitIndexAction) =>
    invoke<GitBulkPlan>("git_bulk_plan", { root, expected, changes, action }),
  gitApplyBulk: (root: string, plan: GitBulkPlan) => invoke<void>("git_apply_bulk", { root, plan }).finally(() => invalidateWorktree(root)),
  gitHunkPlan: (root: string, expected: GitIndexSnapshot, change: GitWorkingChange) =>
    invoke<GitHunkPlan | null>("git_hunk_plan", { root, expected, change }),
  gitApplyHunk: (root: string, review: GitHunkReview, index: number) =>
    invoke<void>("git_apply_hunk", { root, review, index }).finally(() => invalidateWorktree(root)),
  gitDiscardPlan: (root: string, expected: GitIndexSnapshot, change: GitWorkingChange) =>
    invoke<GitDiscardPlan>("git_discard_plan", { root, expected, change }),
  gitDiscardWorktree: (root: string, review: GitDiscardReview) =>
    invoke<void>("git_discard_worktree", { root, review }).finally(() => invalidateWorktree(root)),
  gitStashes: (root: string) => invoke<GitStashEntry[]>("git_stashes", { root }),
  gitStashPreview: (root: string, entry: GitStashEntry) =>
    invoke<GitStashPreview>("git_stash_preview", { root, entry }),
  gitCreateStash: (root: string, expected: GitIndexSnapshot, message: string, untracked: boolean) =>
    invoke<void>("git_create_stash", { root, expected, message, untracked }).finally(() => invalidateWorktree(root)),
  gitUpdateStash: (root: string, expected: GitIndexSnapshot, entry: GitStashEntry, action: GitStashAction, restoreIndex: boolean) =>
    invoke<GitStashResult>("git_update_stash", { root, expected, entry, action, restoreIndex }).finally(() => invalidateWorktree(root)),
  gitWorktrees: (root: string) => invoke<GitWorktree[]>("git_worktrees", { root }),
  gitCreateWorktree: (root: string, review: GitWorktreeCreate) => invoke<void>("git_create_worktree", { root, review }).finally(() => invalidateWorktree(review.destination)),
  gitRemoveWorktree: (root: string, review: GitWorktree) => invoke<void>("git_remove_worktree", { root, review }).finally(() => invalidateWorktree(review.path)),
  gitSubmodules: (root: string) => invoke<GitSubmodule[]>("git_submodules", { root }),
  gitUpdateSubmodule: (root: string, review: GitSubmodule) => invoke<void>("git_update_submodule", { root, review }).finally(() => invalidateWorktree(root)),
  gitLfsState: (root: string) => invoke<GitLfsState>("git_lfs_state", { root }),
  gitLfsTransfer: (root: string, remote: string, action: GitLfsAction) =>
    invoke<void>("git_lfs_transfer", { root, remote, action }).finally(() => invalidateWorktree(root)),
  gitBisectState: (root: string) => invoke<GitBisectState | null>("git_bisect_state", { root }),
  gitStartBisect: (root: string, expectedRef: string | null, expectedHead: string, good: string, bad: string) =>
    invoke<void>("git_start_bisect", { root, expectedRef, expectedHead, good, bad }).finally(() => invalidateWorktree(root)),
  gitUpdateBisect: (root: string, review: GitBisectState, action: GitBisectAction) =>
    invoke<void>("git_update_bisect", { root, review, action }).finally(() => invalidateWorktree(root)),
  gitRepositorySetup: (action: GitSetupAction, path: string, url: string | null) =>
    invoke<string>("git_repository_setup", { action, path, url }).finally(() => action !== "open" && invalidateWorktree(path)),
  gitRemotes: (root: string) => invoke<GitRemote[]>("git_remotes", { root }),
  gitConfigureRemote: (root: string, action: GitRemoteAction, remote: GitRemote | null, value: string, url: string | null) =>
    invoke<void>("git_configure_remote", { root, action, remote, value, url }),
  gitFetchRemote: (root: string, remote: GitRemote, prune: boolean) =>
    invoke<string>("git_fetch_remote", { root, remote, prune }),
  gitUpstream: (root: string) => invoke<GitUpstream>("git_upstream", { root }),
  gitSetUpstream: (root: string, expected: GitUpstream, reference: string | null) =>
    invoke<void>("git_set_upstream", { root, expected, reference }),
  gitRemoteRefReview: (root: string, remote: GitRemote, source: string | null, destination: string) =>
    invoke<GitRemoteRefReview>("git_remote_ref_review", { root, remote, source, destination }),
  gitTransferRemoteRef: (root: string, review: GitRemoteRefReview) =>
    invoke<string>("git_transfer_remote_ref", { root, review }).finally(() => invalidateWorktree(root)),
  gitWorkingDiff: (root: string, change: GitWorkingChange, compare = false) => invoke<GitWorkingDiff>("git_working_diff", { root, change, compare }),
  environmentScope: (scope: EnvironmentScope) => invoke<{ rows: EnvironmentRow[]; info: EnvironmentInfo }>("environment_scope", { scope }),
  environmentValue: (scope: EnvironmentScope, name: string) => invoke<EnvironmentValue | null>("environment_value", { scope, name }),
  saveEnvironment: (scope: EnvironmentScope, edits: EnvironmentEdit[], integrate = false) =>
    invoke<EnvironmentSave>("save_environment", { scope, edits, integrate }),
  deleteEnvironment: (scope: EnvironmentScope, expected: EnvironmentValue) =>
    invoke<EnvironmentOutcome>("delete_environment", { scope, expected }),
  renameEnvironment: (scope: EnvironmentScope, expected: EnvironmentValue, name: string) =>
    invoke<EnvironmentOutcome>("rename_environment", { scope, expected, name }),
  deleteEnvironmentDefinitions: (scope: EnvironmentScope, expected: EnvironmentValue[]) =>
    invoke<EnvironmentSave>("delete_environment_definitions", { scope, expected }),
  exportEnvironmentFile: (id: number, directory: string, variable: string, text: string, output: Channel<TransferEvent>) =>
    invoke<boolean>("export_environment_file", { id, directory, variable, text, output }),
  readEnvironmentExport: (directory: string, name: string) =>
    invoke<string>("read_environment_export", { directory, name }),
  removeEnvironmentExport: (directory: string, name: string, expected: string) =>
    invoke<void>("remove_environment_export", { directory, name, expected }),
  requestedLocation: () => invoke<string | null>("requested_location"),
  takeShellLocation: () => invoke<{ directory: string; selected: string | null } | null>("take_shell_location"),
  listProcesses: () => invoke<ProcessInfo[]>("list_processes"),
  processIcons: (ids: ProcessId[]) => invoke<(string | null)[]>("process_icons", { ids }),
  streamSortSupported: (directory: string) => invoke<boolean>("stream_sort_supported", { directory }),
  panelMetadata: (items: PanelMetadataRequest[]) => invoke<PanelMetadata[]>("panel_metadata", { items }),
  fileIcons: (items: { directory: string; name: string }[]) => invoke<(string | null)[]>("file_icons", { items }),
  terminateProcesses: (ids: ProcessId[]) => invoke<string[]>("terminate_processes", { ids }),
  lockingProcesses: (paths: readonly string[], progress?: (update: { checked: number; processes: ProcessInfo[] }) => void) =>
    invoke<{ processes: ProcessInfo[]; incomplete: boolean }>("locking_processes", {
      paths, output: new Channel(progress),
    }),
  windowsItemMenu: (directory: string, name?: string) => invoke<boolean>("windows_item_menu", { directory, name }),
  openElevated: (workspace: AdministratorWorkspace) => invoke<boolean>("open_elevated", { workspace }),
  windowsStartup: () => invoke<{ administrator: boolean; handoff: boolean; workspace: AdministratorWorkspace | null; workspaceUnavailable: boolean } | null>("windows_startup"),
  copyFileReferences: (items: { directory: string; name: string }[]) => invoke<void>("copy_file_references", { items }),
  clipboardFiles: () => invoke<{ directory: string; entry: Entry }[]>("clipboard_files"),
  copyText: (text: string) => invoke<void>("copy_path", { path: text }),
  clipboardText: () => invoke<string>("clipboard_text"),
  droppedFiles: (paths: string[]) => invoke<{ directory: string; entry: Entry }[]>("dropped_files", { paths }),
  windowsDragFiles: (items: { directory: string; name: string }[]) => invoke<boolean>("windows_drag_files", { items }),
  listLocal: (path: string, background?: BackgroundListing) => invoke<LocalListing>("list_directory", { path }, undefined, background),
  searchLocalFileText: (directory: string, name: string, text: string, signal: AbortSignal) =>
    netBoxRequest(signal, (request) => invoke<boolean>("search_local_file_text", { directory, name, text, request })),
  analyzeEditorText: (analyzer: "sh" | "bash" | "roslyn", source: string, signal: AbortSignal) =>
    netBoxRequest(signal, (request) => invoke<unknown>("analyze_editor_text", { analyzer, source, request })),
  formatTimestamps: (timestamps: number[], style: "date" | "time" | "date_time") =>
    invoke<(string | null)[]>("format_timestamps", { timestamps, style }),
  createFolders: (directory: string, request: { name: string; multiple: boolean; mounted?: boolean; linkType: FolderLinkType; target: string }) =>
    invoke<FolderCreation>("create_folders", { directory, request }),
  createRemoteFolder: (place: FileServerPlace, name: string, sudoPassword?: string, pathDepth?: number) =>
    invoke<void>(place.kind === "ftp" ? "create_ftp_folder" : "create_ssh_folder",
      { id: place.id, segments: [...place.segments, name], sudoPassword, pathDepth }),
  createRemoteTextFile: (place: FileServerPlace, name: string, encoding: TextEncoding, sudoPassword?: string) =>
    invoke<void>(place.kind === "ftp" ? "create_ftp_text_file" : "create_ssh_text_file",
      { id: place.id, segments: [...place.segments, name], encoding, sudoPassword }),
  archiveCapabilities: () => invoke<{ formats: string[]; sfx: boolean }>("archive_capabilities"),
  createArchive: (id: number, request: CreateArchive, output: Channel<number>) =>
    invoke<{ paths: string[]; warning: string }>("create_archive", { id, request, output }),
  cancelArchive: (id: number) => invoke<void>("cancel_archive", { id }),
  closeArchive: (id: number) => invoke<void>("close_archive", { id }),
  openArchive: (path: string, password?: string) =>
    invoke<OpenedArchive>("open_archive", { path, password: password ?? null }),
  prepareSshArchive: (source: RemoteArchiveSource, output: Channel<ArchivePreparation>, signal: AbortSignal) =>
    netBoxRequest(signal, (request) => invoke<number>("prepare_ssh_archive",
      { id: source.folder.id, segments: [...source.folder.segments, source.name], request, output })),
  openPreparedArchive: (id: number, password?: string) =>
    invoke<OpenedArchive>("open_prepared_archive", { id, password: password ?? null }),
  listArchive: (id: number, segments: string[]) => invoke<Listing>("list_archive", { id, segments }),
  readArchiveText: (id: number, segments: string[]) => invoke<TextDocument>("read_archive_text", { id, segments }),
  readArchiveBytes: (id: number, segments: string[], offset: number) => invoke<BytePage>("read_archive_bytes", { id, segments, offset }),
  saveArchiveText: (id: number, segments: string[], revision: string, text: string, encoding: TextEncoding) =>
    invoke<TextDocument>("save_archive_text", { id, segments, revision, text, encoding }),
  deleteArchiveEntries: (id: number, paths: string[][]) => invoke<void>("delete_archive_entries", { id, paths }),
  changeArchive: (id: number, archive: number, change: ArchiveChange, output: Channel<number>) =>
    invoke<void>("change_archive", { id, archive, change, output }),
  copyIntoArchive: (id: number, archive: ArchivePlace, sources: { directory: string; name: string }[],
    policy: ConflictPolicy, output: Channel<TransferEvent>) =>
    invoke<boolean[]>("copy_into_archive", { id, archive: archive.id, segments: archive.segments, sources, policy, output }),
  diskSpace: (path: string) => invoke<DiskSpace>("disk_space", { path }),
  connectSmb: (path: string, credentials: { username: string; password: string } | null, remember: boolean, background?: BackgroundListing) =>
    invoke<SmbConnection>("connect_smb", { path, credentials, remember }, undefined, background),
  fileAttributes: (directory: string, name: string) =>
    invoke<FileAttributes>("file_attributes", { directory, name }),
  executableShellScript: (directory: string, name: string) => invoke<boolean>("executable_shell_script", { directory, name }),
  updateFileAttributes: (directory: string, name: string, changes: AttributeChange[]) =>
    invoke<FileAttributes>("update_file_attributes", { directory, name, changes }),
  operate: (directory: string, operation: Operation | { kind: "open_directory" }) =>
    invoke<void>("operate", { directory, operation }, operation.kind),
  prepareCollectionFolders: (directory: string, paths: string[][]) =>
    invoke<void>("prepare_collection_folders", { directory, paths }),
  connectSavedServer: (credential: string, segments?: string[]) =>
    invoke<Connection & { share: string; writable?: boolean }>("connect_saved_server", { credential, segments }),
  connect: (invitation: string) => invoke<Connection & { share: string; writable?: boolean }>("connect_server", { invitation }),
  listConnectedComputerDrives: (id: number) => invoke<ComputerDrive[]>("list_connected_computer_drives", { id }),
  lanGroupStatus: () => invoke<LanGroupStatus>("lan_group_status"),
  setLanGroupWritable: (writable: boolean) => invoke<void>("set_lan_group_writable", { writable }),
  startLanGroup: (code?: string) => invoke<LanGroupStatus>("start_lan_group", { code }),
  copyLanGroupCode: () => invoke<void>("copy_lan_group_code"),
  leaveLanGroup: () => invoke<LanGroupStatus>("leave_lan_group"),
  lanGroupPeers: () => invoke<LanPeer[]>("list_lan_group_peers"),
  serverProfileFingerprints: (credentials: string[]) => invoke<Record<string, string>>("server_profile_fingerprints", { credentials }),
  lanPairingStatus: () => invoke<LanPairStatus>("lan_pairing_status"),
  startLanPairingDiscovery: () => invoke<void>("start_lan_pairing_discovery"),
  retryLanPairingStorage: () => invoke<void>("retry_lan_pairing_storage"),
  lanPairedPeers: () => invoke<LanPeer[]>("list_lan_paired_peers"),
  beginLanPairing: (peer: string) => invoke<void>("begin_lan_pairing", { peer }),
  answerLanPairing: (id: string, number: number) => invoke<void>("answer_lan_pairing", { id, number }),
  cancelLanPairing: (id: string) => invoke<void>("cancel_lan_pairing", { id }),
  forgetLanPairing: (peer: string) => invoke<void>("forget_lan_pairing", { peer }),
  setLanPairingWritable: (writable: boolean) => invoke<void>("set_lan_pairing_writable", { writable }),
  listLanGroupDrives: (peer: string, reconnect = false) => invoke<ComputerDrive[]>("list_lan_group_drives", { peer, reconnect }),
  connectLanGroupPeer: (peer: string, segments: string[]) =>
    invoke<Connection & { share: string }>("connect_lan_group_peer", { peer, segments }),
  changeServerItem: (place: WritableServerPlace, relative: string[], change: LanChange) =>
    invoke<void>("change_lan_item", { id: place.id, segments: [...place.segments, ...relative], change }),
  saveServerText: (place: WritableServerPlace, name: string, revision: string, text: string) =>
    invoke<string>("save_lan_text", { id: place.id, segments: [...place.segments, name], revision, text }),
  saveServerInvitation: (invitation: string) => invoke<string>("save_server_invitation", { invitation }),
  removeServerInvitation: (credential: string) => invoke<void>("remove_server_invitation", { credential }),
  disconnect: (id: number) => invoke<void>("disconnect_server", { id }),
  ftpProfiles: () => invoke<FtpProfile[]>("ftp_profiles"),
  ftpWindowsCodePage: () => invoke<number | null>("ftp_windows_code_page"),
  saveFtpProfile: (input: FtpProfileInput) =>
    invoke<string>("save_ftp_profile", { input }),
  testFtpConnection: (input: FtpProfileInput, signal?: AbortSignal) =>
    netBoxRequest(signal, (request) => invoke<void>("test_ftp_connection", { input, request })),
  removeFtpProfile: (id: string) => invoke<void>("remove_ftp_profile", { id }),
  connectFtp: (id: string, segments?: string[], remembered?: string[], signal?: AbortSignal) =>
    netBoxRequest(signal, (request) => invoke<ConnectedFileServer>("connect_ftp", { id, segments, remembered, request })),
  disconnectFtp: (id: number) => invoke<void>("disconnect_ftp", { id }),
  listFtp: (id: number, segments: string[], signal?: AbortSignal, background?: BackgroundListing) =>
    netBoxRequest(signal, (request) => invoke<Listing>("list_ftp", { id, segments, request }, undefined, background)),
  searchFtp: (id: number, request: { connection: number; segments: string[]; mask: string; showHidden: boolean },
    output: Channel<FtpSearchEvent>) => invoke<void>("search_ftp", { id, request, output }),
  cancelFtpSearch: (id: number) => invoke<void>("cancel_ftp_search", { id }),
  sshProfiles: () => invoke<SshProfile[]>("ssh_profiles"),
  saveSshProfile: (input: SshProfileInput) =>
    invoke<SshProfile>("save_ssh_profile", { input }),
  testSshConnection: (input: SshProfileInput, approvals: readonly SshHostVerification[], signal?: AbortSignal) =>
    netBoxRequest(signal, (request) => invoke<{ kind: "success" } | SshVerificationRequired>("test_ssh_connection", {
      input, approval: approvals[0], approvals, request,
    })),
  removeSshProfile: (id: string) => invoke<void>("remove_ssh_profile", { id }),
  connectSsh: (id: string, approvals?: readonly SshHostVerification[], segments?: string[], remembered?: string[], signal?: AbortSignal) =>
    netBoxRequest(signal, (request) =>
      invoke<SshConnection>("connect_ssh", { id, approval: approvals?.[0], approvals, segments, remembered, request })),
  disconnectSsh: (id: number) => invoke<void>("disconnect_ssh", { id }),
  listSsh: (id: number, segments: string[], sudoPassword?: string, reuseSudo?: boolean, signal?: AbortSignal, background?: BackgroundListing) =>
    netBoxRequest(signal, (request) =>
      invoke<Listing & { elevated: boolean; segments?: string[] }>("list_ssh", { id, segments, sudoPassword, reuseSudo, request }, undefined, background)),
  deleteSsh: (id: number, segments: string[], recursive: boolean, recycle: boolean, job: number, output: Channel<TransferEvent>) =>
    invoke<void>("delete_ssh", { id, request: { segments, recursive, recycle }, job, output }),
  renameFtp: (id: number, segments: string[], name: string) => invoke<void>("rename_ftp", { id, segments, name }),
  renameSsh: (id: number, segments: string[], name: string, sudoPassword?: string) =>
    invoke<void>("rename_ssh", { id, segments, name, sudoPassword }),
  deleteFtp: (id: number, segments: string[], recursive: boolean, recycle = false) =>
    invoke<void>("delete_ftp", { id, segments, recursive, recycle }),
  readFtpText: (id: number, segments: string[]) => invoke<TextDocument>("read_ftp_text", { id, segments }),
  readFtpBytes: (id: number, segments: string[], offset: number) =>
    invoke<BytePage>("read_ftp_bytes", { id, segments, offset }),
  saveFtpText: (id: number, segments: string[], revision: string, text: string) =>
    invoke<TextDocument>("save_ftp_text", { id, segments, revision, text }),
  readSshText: (id: number, segments: string[], sudoPassword?: string) => invoke<TextDocument>("read_ssh_text", { id, segments, sudoPassword }),
  readSshBytes: (id: number, segments: string[], offset: number, sudoPassword?: string) =>
    invoke<BytePage>("read_ssh_bytes", { id, segments, offset, sudoPassword }),
  saveSshText: (id: number, segments: string[], revision: string, text: string, sudoPassword?: string) =>
    invoke<TextDocument>("save_ssh_text", { id, segments, revision, text, sudoPassword }),
  listServer: (id: number, segments: string[], background?: BackgroundListing) =>
    invoke<Listing>("list_server", { id, segments }, undefined, background),
  readText: (directory: string, name: string, surface?: TextReadSurface) =>
    invoke<TextDocument>("read_text", { directory, name, surface }),
  openLocalTextPages: (directory: string, name: string, editing: boolean) =>
    invoke<TextPages | null>("open_local_text_pages", { directory, name, editing }),
  openArchiveTextPages: (id: number, segments: string[], editing: boolean) =>
    invoke<TextPages | null>("open_archive_text_pages", { id, segments, editing }),
  openFtpTextPages: (id: number, segments: string[], editing: boolean) =>
    invoke<TextPages | null>("open_ftp_text_pages", { id, segments, editing }),
  openSshTextPages: (id: number, segments: string[], editing: boolean, sudoPassword?: string) =>
    invoke<TextPages | null>("open_ssh_text_pages", { id, segments, editing, sudoPassword }),
  openServerTextPages: (id: number, segments: string[]) =>
    invoke<TextPages | null>("open_server_text_pages", { id, segments }),
  readTextWindow: (id: number, start: number, count: number) => invoke<TextPage[]>("read_text_window", { id, start, count }),
  openDiagnosticText: (archive: number | null) => invoke<TextPages>("open_diagnostic_text", { archive }),
  diagnosticArchives: () => invoke<number[]>("diagnostic_archives"),
  readDiagnosticEntries: (id: number, cursor: LogCursor | null) => invoke<DiagnosticPage>("read_diagnostic_entries", { id, cursor }),
  findTextInPages: (id: number, query: string, from: TextPoint) => invoke<TextMatch | null>("find_text_in_pages", { id, query, from }),
  editTextPage: (id: number, index: number, text: string) => invoke<boolean>("edit_text_page", { id, index, text }),
  replaceTextRange: (id: number, from: TextPoint, to: TextPoint, text: string) => invoke<boolean>("replace_text_range", { id, from, to, text }),
  saveTextPages: (id: number, sudoPassword?: string) => invoke<TextPages>("save_text_pages", { id, sudoPassword }),
  saveTextPagesCopy: (id: number, path: string) => invoke<void>("save_text_pages_copy", { id, path }),
  closeTextPages: (id: number) => invoke<void>("close_text_pages", { id }),
  resolveTextLink: (directory: string, destination: string) =>
    invoke<{ directory: string; name: string }>("resolve_text_link", { directory, destination }),
  openWebLink: (href: string) => invoke<void>("open_web_link", { href }),
  readServerText: (id: number, segments: string[]) =>
    invoke<TextDocument>("read_server_text", { id, segments }),
  readBytes: (directory: string, name: string, offset: number) =>
    invoke<BytePage>("read_bytes", { directory, name, offset }),
  readServerBytes: (id: number, segments: string[], offset: number) =>
    invoke<BytePage>("read_server_bytes", { id, segments, offset }),
  saveText: (directory: string, name: string, original: string, text: string) =>
    invoke<void>("save_text", { directory, name, original, text }),
  saveTextAs: (path: string, encoding: TextEncoding, text: string) =>
    invoke<void>("save_text_as", { path, encoding, text }),
  localDocumentPresent: (directory: string, name: string) => invoke<boolean>("local_document_present", { directory, name }),
  openImageEdit: (directory: string, name: string) =>
    invoke<Size & { id: string; canReplace: boolean }>("open_image_edit", { directory, name }),
  readImageEdit: (id: string) => invoke<ArrayBuffer>("read_image_edit", { id }),
  saveImageEdit: (id: string, target: string | null, edit: ImageTransform) =>
    invoke<void>("save_image_edit", { id, target, edit }),
  closeImageEdit: (id: string) => invoke<void>("close_image_edit", { id }),
  listKSwitcher: (_directory: string, _peer: string, _path: string): Promise<Listing & { parent: string | null; drives?: ComputerDrive[] | null }> =>
    rejectRetiredKSwitcher(),
  kswitcherCapabilities: (_peer: string): Promise<KSwitcherCapabilities> => rejectRetiredKSwitcher(),
  changeKSwitcher: (_peer: string, _path: string, _change: KSwitcherChange) => rejectRetiredKSwitcher(),
  installedFonts: (monospaced = false) => invoke<string[]>("installed_fonts", { monospaced }),
  computerName: () => invoke<string | null>("computer_name"),
  userMenuSources: (folder: string | null) => invoke<MenuSource[]>("user_menu_sources", { folder }),
  prepareUserMenuCommand: (request: MenuRun, remote: number | null) => invoke<PreparedMenuRun>("prepare_user_menu_command", { request, remote }),
  approveUserMenu: (source: MenuSourceVersion) => invoke<void>("approve_user_menu", { source }),
  saveUserMenu: (source: MenuSourceVersion, entries: MenuEntry[]) => invoke<MenuSource>("save_user_menu", { source, entries }),
  openTerminal: (session: TerminalSession, promptToken: string, rows: number, cols: number, output: Channel<TerminalOutput>) =>
    invoke<boolean>("open_terminal", { request: { id: session.id, directory: session.path, promptToken, rows, cols,
      refreshEnvironment: session.refreshEnvironment,
      shell: session.kind === "local" ? session.shell : undefined,
      userMenu: session.kind === "local" ? session.userMenu : undefined,
      ssh: session.kind === "ssh" ? { connection: session.connection, segments: session.segments } : undefined,
    }, output }),
  completeCommand: (sessionKey: string, line: string, caret: number, directory: string, refreshEnvironment: boolean, shellEnvironment?: ShellCompletionEnvironment, cmdSession?: number) =>
    invoke<CommandCompletion>("complete_command", { request: { sessionKey, line, caret, directory, refreshEnvironment, shellEnvironment }, cmdSession }),
  completeSshTerminal: (id: number, sessionKey: string, line: string, caret: number, directory: string, searchPath: string, shellEnvironment?: ShellCompletionEnvironment) =>
    invoke<CommandCompletion>("complete_ssh_terminal", { id, request: { sessionKey, line, caret, directory, searchPath, shellEnvironment } }),
  completeSshCommand: (id: number, segments: string[], line: string, caret: number) =>
    invoke<CommandCompletion>("complete_ssh_command", { id, segments, line, caret }),
  writeTerminal: (id: number, data: string) => invoke<void>("write_terminal", { id, data }),
  readSshTerminal: (id: number) => invoke<TerminalOutput>("read_ssh_terminal", { id }),
  followTerminalDirectory: (id: number, directory: string) => invoke<void>("follow_terminal_directory", { id, directory }),
  resizeTerminal: (id: number, rows: number, cols: number) => invoke<void>("resize_terminal", { id, rows, cols }),
  closeTerminal: (id: number) => invoke<void>("close_terminal", { id }),
  measureFolders: (id: number, source: { kind: "local"; directory: string } |
    { kind: "ftp"; connection: number; segments: string[] } |
    { kind: "google_drive"; profile: string; folders: Record<string, string> }, names: string[], output: Channel<SizeResult>) =>
    invoke<void>("measure_folders", { id, source, names, output }),
  cancelMeasurement: (id: number) => invoke<void>("cancel_measurement", { id }),
  beginTransfer: (id: number, history?: { moving: boolean; source: string; destination: string; multipleDestinations: boolean },
    archiveSelections?: { archive: number; segments: string[] }[]) =>
    invoke<void>("begin_transfer", { id, history, archiveSelections }),
  fileOperationHistory: () => invoke<FileHistory>("file_operation_history"),
  reverseFileOperation: (direction: FileHistoryDirection, expected: number) =>
    invoke<FileHistory>("reverse_file_operation", { direction, expected }),
  deleteSelection: (id: number, selection: Deletion, onProgress: Channel<DeletionEvent>) =>
    invoke<DeletionResult>("delete_selection", { id, ...selection, onProgress }),
  cancelDeletion: (id: number) => invoke<void>("cancel_deletion", { id }),
  resolveDeletion: (id: number, token: number, decision: DeletionDecision) =>
    invoke<void>("resolve_deletion", { id, token, decision }),
  cancelTransfer: (id: number) => invoke<void>("cancel_transfer", { id }),
  finishTransfer: (id: number) => invoke<void>("finish_transfer", { id }),
  resolveTransfer: (id: number, decision: "overwrite" | "overwrite_all" | "skip", remember: boolean) =>
    invoke<void>("resolve_transfer", { id, decision, remember }),
  authorizeTransferSudo: (id: number, ticket: string, password: string) =>
    invoke<void>("authorize_transfer_sudo", { id, ticket, password }),
  declineTransferSudo: (id: number, ticket: string) =>
    invoke<void>("decline_transfer_sudo", { id, ticket }),
  transfer: (id: number, request: {
    source: TransferSource; destination: string; ftpDestination?: number; sshDestination?: number; serverDestination?: number;
    directSshCopy?: boolean;
    archiveDestination?: Pick<ArchivePlace, "id" | "segments">;
    googleDriveDestination?: { profile: string; parent: string };
    kswitcherDestination?: string; kswitcherBroker?: boolean; multiple: boolean; moving: boolean; exactDestination?: boolean;
    policy: ConflictPolicy; askReadOnly: boolean; retry?: boolean; copyOptions?: CopyOptions; skipSymbolicLinks?: boolean;
  }, output: Channel<TransferEvent>) => {
    const { source, destination, multiple, policy, askReadOnly, copyOptions } = request;
    if (source.kind !== "extension") return invoke<TransferOutcome>("transfer_item", { id, request, output });
    if (request.moving || request.ftpDestination || request.sshDestination || request.serverDestination ||
        request.archiveDestination || request.googleDriveDestination || request.kswitcherDestination || request.kswitcherBroker) {
      return Promise.reject(new Error(t("Choose a local folder to copy files from this extension.")));
    }
    return invoke<TransferOutcome>("copy_extension_file", { id, request: {
      session: source.session, reference: source.reference, destination, multiple, policy, askReadOnly,
      copyOptions: copyOptions ?? { access: "default", preserveTimestamps: true, followLinks: false },
    }, output });
  },
};

export function placePath(place: Place) {
  if (place.kind === "environment") return place.scope ? `${t("Environment variables")}/${t(environmentScopeNames[place.scope])}` : t("Environment variables");
  if (place.kind === "collection") return [t("Collections"), ...place.folders.map(({ name }) => name)].join("/");
  if (place.kind === "googleDrive") return [t("My Drive"), ...place.folders.map(({ name }) => name)].join("/");
  if (place.kind === "extension") return [place.address, ...place.folders.map(({ name }) => name)].join("/");
  if (place.kind === "server" || isFileServer(place)) return "/" + place.segments.join("/");
  if (place.kind === "archive") return place.path + "!/" + place.segments.join("/");
  return place.kind === "connections" ? connectionSourceNames[place.source] : place.path;
}

export function placeAddress(place: Place) {
  return place.kind === "local" && place.smb ? mountedSmbPath(place.path, place.smb) : placePath(place);
}

export function documentPath({ place, name }: NamedFile) {
  if (place.kind === "server" || isFileServer(place)) {
    return remoteFileAddress(place.origin, [...place.segments, name]);
  }
  if (place.kind === "kswitcher") return "kswitcher://" + encodeURIComponent(place.peer) + "/" +
    kswitcherPath(place.path, name).split(/[/\\]/).map(encodeURIComponent).join("/");
  if (place.kind === "local") {
    if (place.smb) return mountedSmbPath(place.path, place.smb) + "/" + encodeURIComponent(name);
    const [host, ...segments] = uncParts(place.path);
    if (host && segments.length) return "smb://" + host + "/" + [...segments, name].map(encodeURIComponent).join("/");
  }
  const folder = placePath(place);
  const separator = place.kind === "local" && windowsClient ? "\\" : "/";
  return folder.replace(/[\\/]$/, "") + separator + name;
}

export function remoteFileAddress(origin: string, segments: readonly string[]) {
  return origin + "/" + segments.map(encodeURIComponent).join("/");
}

export function smbLocation(result: Exclude<SmbConnection, { kind: "credentials_required" }>): { place: SmbPlace; listing: Listing } {
  if (result.kind === "opened") {
    const { path, parent } = result.listing;
    return { place: { kind: "local", path, parent, smb: result.mount }, listing: result.listing };
  }
  const entries = result.names.map((name) => ({ name, directory: true, link: false, hidden: false, size: null, modified: null }));
  return { place: { kind: "smbRoot", path: result.server }, listing: { entries, omitted: 0 } };
}

export function mountedSmbPath(path: string, mount: SmbMount) {
  const segments = path.slice(mount.root.length).split("/").filter(Boolean).map(encodeURIComponent);
  return [mount.share, ...segments].join("/");
}

export async function connectFtpLocation(profileId: string, segments?: string[], remembered?: string[], signal?: AbortSignal) {
  const { listing, unavailableFolders, ...location } = await api.connectFtp(profileId, segments, remembered, signal);
  const place: FtpPlace = { kind: "ftp", profileId, ...location };
  return { place, listing, unavailableFolders };
}

type TextReadSurface = "viewer" | "editor" | "compare" | "sort_metadata" | "mcp";

export function openPlaceTextPages({ place, name }: NamedFile, editing: boolean, sudoPassword?: string) {
  if (place.kind === "local") return api.openLocalTextPages(place.path, name, editing);
  if (place.kind === "kswitcher" || place.kind === "googleDrive" || place.kind === "extension") return Promise.resolve(null);
  const segments = [...place.segments, name];
  if (place.kind === "archive") return api.openArchiveTextPages(place.id, segments, editing);
  if (place.kind === "ftp") return api.openFtpTextPages(place.id, segments, editing);
  if (place.kind === "ssh") return api.openSshTextPages(place.id, segments, editing, sudoPassword);
  return api.openServerTextPages(place.id, segments);
}

export function readPlaceText(file: NamedFile, sudoPassword?: string, surface?: TextReadSurface) {
  const { place, name } = file;
  if (place.kind === "local") return api.readText(place.path, name, surface);
  if (place.kind === "googleDrive") return invoke<TextDocument>("read_google_drive_text", { id: place.id, item: file.driveItem });
  if (place.kind === "extension") return invoke<TextDocument>("read_extension_text", { session: place.session, reference: file.extension?.reference });
  if (place.kind === "kswitcher") return rejectRetiredKSwitcher();
  const segments = [...place.segments, name];
  if (place.kind === "archive") return api.readArchiveText(place.id, segments);
  if (place.kind === "ssh") return api.readSshText(place.id, segments, sudoPassword);
  return place.kind === "ftp" ? api.readFtpText(place.id, segments) : api.readServerText(place.id, segments);
}

export function readPlacePreviewText(file: NamedFile, sudoPassword?: string) {
  const { place, name } = file;
  return place.kind === "local" ? invoke<TextDocument | { page: BytePage }>("read_text", {
    directory: place.path, name, surface: "quick_view",
  }) : readPlaceText(file, sudoPassword);
}

export function readPlacePreviewBytes({ place, name, driveItem, extension }: NamedFile, sudoPassword?: string) {
  if (place.kind === "googleDrive") return invoke<ArrayBuffer>("read_google_drive_image", { id: place.id, item: driveItem });
  if (place.kind === "extension") return invoke<ArrayBuffer>("read_extension_preview_bytes", { session: place.session, reference: extension?.reference });
  if (place.kind === "kswitcher") return rejectRetiredKSwitcher();
  const source = place.kind === "local" ? { kind: place.kind, directory: place.path, name }
    : { kind: place.kind, id: place.id, segments: [...place.segments, name] };
  return invoke<ArrayBuffer>("read_preview_image", { source, sudoPassword });
}

export const readPlacePreviewImage = readPlacePreviewBytes;

export async function savePlaceText({ place, name, driveItem, extension }: NamedFile, document: TextDocument, text: string, sudoPassword?: string): Promise<TextDocument> {
  if (place.kind === "extension") {
    const revision = await invoke<string | null>("write_extension_text", {
      session: place.session, reference: extension?.reference, revision: document.revision, encoding: document.encoding, text,
    });
    return { ...document, text, revision: revision ?? undefined };
  }
  if (place.kind === "googleDrive") {
    if (!document.revision) throw new Error("Reopen the Google Drive file before saving again.");
    return invoke<TextDocument>("save_google_drive_text", { id: place.id, item: driveItem, revision: document.revision, encoding: document.encoding, text });
  }
  if (place.kind === "kswitcher") return rejectRetiredKSwitcher();
  if (place.kind === "archive") {
    if (!place.writable || !document.revision) throw new Error("The archive is read-only.");
    return api.saveArchiveText(place.id, [...place.segments, name], document.revision, text, document.encoding);
  }
  if (place.kind === "ftp") {
    if (!document.revision) throw new Error("Reopen the FTP file before saving again.");
    return api.saveFtpText(place.id, [...place.segments, name], document.revision, text);
  }
  if (place.kind === "ssh") {
    if (!document.revision) throw new Error("Reopen the SSH file before saving again.");
    return api.saveSshText(place.id, [...place.segments, name], document.revision, text, sudoPassword);
  }
  if (place.kind === "server") {
    if (!isWritableServerPlace(place)) throw new Error("This source is read-only.");
    if (!document.revision) throw new Error("Reopen the shared file before saving again.");
    const revision = await api.saveServerText(place, name, document.revision, text);
    return { ...document, text, revision };
  }
  await api.saveText(place.path, name, document.text, text);
  return { ...document, text };
}

export function readPlaceBytes({ place, name, driveItem, extension }: NamedFile, offset: number, sudoPassword?: string) {
  if (place.kind === "googleDrive") return invoke<BytePage>("read_google_drive_bytes", { id: place.id, item: driveItem, offset });
  if (place.kind === "extension") return invoke<BytePage>("read_extension_byte_page", { session: place.session, reference: extension?.reference, offset });
  if (place.kind === "local") return api.readBytes(place.path, name, offset);
  if (place.kind === "kswitcher") return rejectRetiredKSwitcher();
  const segments = [...place.segments, name];
  if (place.kind === "archive") return api.readArchiveBytes(place.id, segments, offset);
  if (place.kind === "ssh") return api.readSshBytes(place.id, segments, offset, sudoPassword);
  return place.kind === "ftp" ? api.readFtpBytes(place.id, segments, offset) : api.readServerBytes(place.id, segments, offset);
}

export function writableTextPlace(place: TextPlace, node?: ExtensionNode) {
  if (place.kind === "extension") return node?.capabilities.includes("write") ?? false;
  if (place.kind === "kswitcher") return false;
  return place.kind === "server" ? isWritableServerPlace(place) : place.kind !== "archive" || place.writable;
}

let nextDirectoryWatch = 0;

export function watchDirectory(path: string, onChange: () => void, name?: string, recursive = false) {
  const id = ++nextDirectoryWatch;
  const changes = new Channel<null>();
  changes.onmessage = onChange;
  const ready = invoke<void>("watch_directory", { id, path, name: name ?? null, recursive, changes });
  return {
    ready,
    stop: () => {
      changes.onmessage = () => {};
      void ready.then(() => invoke<void>("unwatch_directory", { id })).catch(() => {});
    },
  };
}

export function isPermissionError(error: string) {
  return /\bos error (?:5|13)\b|access (?:is )?denied|permission denied/i.test(error);
}

export function isLockError(error: string) {
  return /\bos error (?:32|33)\b|sharing violation|being used by another process/i.test(error);
}

export function folderLabel(place: Place) {
  if (place.kind === "environment") return t(place.scope ? environmentScopeNames[place.scope] : "Environment variables");
  if (place.kind === "collection") return place.folders.at(-1)?.name ?? t("Collections");
  if (place.kind === "googleDrive") return place.folders.at(-1)?.name ?? t("My Drive");
  if (place.kind === "extension") return place.folders.at(-1)?.name ?? place.address;
  if (place.kind === "connections") return connectionSourceNames[place.source];
  if (place.kind === "server" || isFileServer(place)) return place.segments.at(-1) ?? place.address;
  if (place.kind === "archive" && place.segments.length) return place.segments.at(-1)!;
  if (place.kind === "archive" && place.remoteArchive) return place.remoteArchive.name;
  if (place.kind === "kswitcher" && !place.path) return place.address;
  if (place.kind === "smbRoot" && /^smb:\/\//i.test(place.path)) return smbHost(place) ?? place.path;
  if (place.kind === "local" && place.smb?.root === place.path) {
    return decodeURIComponent(place.smb.share.slice(place.smb.share.lastIndexOf("/") + 1));
  }
  return place.path.split(windowsClient ? /[\\/]/ : "/").filter(Boolean).at(-1) ?? place.path;
}

export const windowsClient = /Windows/i.test(navigator.userAgent);

export function uncParts(path: string) {
  if (!windowsClient) return [];
  const normalized = path.replaceAll("/", "\\").replace(/^\\\\\?\\UNC\\/i, "\\\\");
  if (!normalized.startsWith("\\\\")) return [];
  const parts = normalized.slice(2).split("\\");
  if (!parts[0] || /^[.?]$|[@:\s]/.test(parts[0])) return [];
  return parts.filter(Boolean);
}

export function smbHost(place: Place | null) {
  const url = place?.kind === "local" ? place.smb?.server :
    place?.kind === "smbRoot" && /^smb:\/\//i.test(place.path) ? place.path : undefined;
  if (url) {
    try { return new URL(url).host; } catch { return undefined; }
  }
  return place?.kind === "local" || place?.kind === "smbRoot" ? uncParts(place.path)[0] : undefined;
}

export function describeError(error: unknown) {
  reportFrontendError("desktop_action", error);
  return error instanceof Error ? error.message : String(error);
}
