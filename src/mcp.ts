import { Channel } from "@tauri-apps/api/core";
import {
  api, connectFtpLocation, documentPath, isFileLocation, isFileServer, placePath, readPlaceText, savePlaceText, textEncodingLabels, windowsClient,
  type Entry, type FileLocation, type Listing, type NamedFile, type Place, type RemotePlace, type TextDocument, type TextEncoding, type TransferEvent,
} from "./api";
import { baseThemes, builtInThemes, colorLabels, isHexColor, maxSchemeNameLength, type Color, type Palette } from "./appearance";
import { sameFolderShortcut, shortcutFromPlace, type FolderShortcuts } from "./folderShortcuts";
import { childPlace, filesystemPlace, readPlace, type PaneState, type Side } from "./panes";
import type { Preferences } from "./preferences";
import { findFiles } from "./SearchDialog";
import { itemSource, nextTransferId } from "./TransferDialog";
import { invalidateDirectories, rememberedDirectory } from "./netboxDirectories";
import { searchSettings } from "./settingsSearch";
import { changeVisualSettings, listVisualSettings } from "./visualSettings";
import type { TerminalMcpHandle, TerminalMcpTarget } from "./terminalMcp";

export type McpAction = { id: string; tool: string; arguments: Record<string, unknown>; phase: "prepare" | "commit" | "run"; plan: string | null };
export type McpApproval = { id: string } & (
  { action: "permanent" | "trash" | "terminate" | "move" | "rename"; targets: string[]; destinations: string[] } |
  { action: "terminal"; command: string; terminal: TerminalMcpTarget });
export type McpCollectionReference = Pick<Entry, "name" | "directory"> & { directoryPath: string };
export type McpFileView = "viewer" | "quickView";

type ChangePaths = { source: string; destination: string };
export type McpFileChange = { local: boolean; files: ChangePaths[]; apply: (context: McpContext) => Promise<unknown> };

export interface McpContext {
  active: Side;
  panes: Record<Side, PaneState>;
  preferences: Preferences;
  shortcuts: FolderShortcuts;
  load: (side: Side, place: Place) => Promise<Place | null>;
  view: (side: Side, name: string, mode: McpFileView) => string;
  activate: (side: Side) => void;
  terminal: () => { session: Omit<TerminalMcpTarget, "directory">; handle: TerminalMcpHandle; revision: number } | undefined;
  canConfirm: boolean;
  remote: (side: Side, place: RemotePlace, listing: Listing) => void;
  selection: (side: Side, names: string[]) => void;
  refresh: (side: Side) => void;
  setPreferences: (preferences: Preferences) => Promise<void>;
  setShortcuts: (shortcuts: FolderShortcuts) => void;
  createCollection: (name: string, references: McpCollectionReference[]) => { id: string; name: string; location: string[]; referenceCount: number };
}

const allowedColors = new Set(Object.keys(colorLabels));
export type McpRevisions = Map<string, { file: NamedFile; contents: TextDocument }>;

function colorSchemeName(name: string, preferences: Preferences) {
  const title = name.trim();
  if (!title || title.length > maxSchemeNameLength) throw new Error("Choose a color scheme name.");
  const key = title.toLocaleLowerCase();
  if (Object.values(builtInThemes).some((label) => label.toLocaleLowerCase() === key) ||
      preferences.schemes.some((scheme) => scheme.name.toLocaleLowerCase() === key)) {
    throw new Error("A color scheme with this name already exists.");
  }
  return title;
}

function colorPatch(existing: Palette, patch: unknown, canClear = false): Palette {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Choose color overrides.");
  const colors = { ...existing };
  for (const [name, value] of Object.entries(patch)) {
    const key = name as Color;
    if (!allowedColors.has(name) || !(canClear && value === null) && (typeof value !== "string" || !isHexColor(value))) {
      throw new Error(canClear ? "Use valid color keys and six-digit hex colors, or null to clear an override." :
        "Use valid color keys and six-digit hex colors.");
    }
    if (value === null) delete colors[key];
    else colors[key] = value;
  }
  return colors;
}

function sameFile(a: NamedFile, b: NamedFile) {
  return a.name === b.name && a.place.kind === b.place.kind && placePath(a.place) === placePath(b.place) &&
    (a.place.kind === "local" || "id" in a.place && "id" in b.place && a.place.id === b.place.id);
}

function textFile(place: FileLocation, entry: Entry): NamedFile {
  if (place.kind === "googleDrive" || place.kind === "kswitcher" || place.kind === "smbRoot" || entry.directory || entry.link) throw new Error("Choose a regular text file.");
  return { place, name: entry.name };
}

async function transfer(place: FileLocation, items: Entry[], destination: Place, moving: boolean) {
  if (place.kind === "googleDrive" || place.kind === "smbRoot" || !items.length || (moving && (place.kind !== "local" || destination.kind !== "local")) ||
      (destination.kind !== "local" && (destination.kind !== "ftp" || place.kind !== "local"))) {
    throw new Error("This transfer is unavailable for the selected sources.");
  }
  const id = nextTransferId();
  const events = new Channel<TransferEvent>();
  events.onmessage = (event) => {
    if (event.kind === "conflict") void api.resolveTransfer(id, "skip", false).catch(() => {});
  };
  const results = [];
  await api.beginTransfer(id);
  try {
    for (const item of items) {
      const outcome = await api.transfer(id, {
        source: itemSource(place, item), destination: placePath(destination),
        ftpDestination: destination.kind === "ftp" ? destination.id : undefined,
        moving, policy: "skip", askReadOnly: false, multiple: true,
      }, events);
      results.push({ name: item.name, ...outcome });
    }
  } finally {
    await api.finishTransfer(id);
    events.onmessage = () => {};
  }
  return results;
}

async function entries(place: Place) {
  return (await readPlace(place)).listing.entries;
}

function lookup(items: Entry[], name: string) {
  const entry = items.find((entry) => entry.name === name && name !== "..");
  if (!entry) throw new Error("The named item is not in the selected folder.");
  return entry;
}

function pathFor(place: Extract<FileLocation, { kind: "local" | "ftp" }>, name: string) {
  return place.kind === "local" ? placePath(childPlace(place, name)) : documentPath({ place, name });
}

function unchangedLocation(current: Place | null, expected: FileLocation) {
  if (!current || current.kind !== expected.kind || placePath(current) !== placePath(expected) ||
      expected.kind === "ftp" && (current.kind !== "ftp" || current.id !== expected.id || current.origin !== expected.origin)) {
    throw new Error("A file operation target changed. Submit a new MCP request.");
  }
}

function activeTerminal(context: McpContext) {
  const terminal = context.terminal();
  if (!terminal) throw new Error("There is no active Terminal session.");
  return terminal;
}

export function prepareMcpTerminalCommand({ arguments: args }: McpAction, context: McpContext) {
  if (!context.canConfirm) throw new Error("Close the current dialog to review the MCP request.");
  const { session, handle, revision } = activeTerminal(context);
  const prompt = handle.prompt();
  const command = args.command;
  if (typeof command !== "string" || !command.trim()) throw new Error("Enter a Terminal command.");
  return {
    target: { ...session, directory: prompt.directory },
    apply: async (current: McpContext) => {
      const live = current.terminal();
      if (!current.canConfirm || live?.handle !== handle || live.revision !== revision) {
        throw new Error("The Terminal session or working directory changed. Submit a new MCP request.");
      }
      return handle.run(command, prompt);
    },
  };
}

export async function prepareMcpFileChange({ tool, arguments: args }: McpAction, context: McpContext): Promise<McpFileChange> {
  const side = args.side === "right" ? "right" : "left";
  const source = context.panes[side].place;
  if (tool === "rename_item") {
    if (source?.kind !== "local" && source?.kind !== "ftp") throw new Error("This source does not support rename.");
    const name = String(args.name);
    const newName = String(args.newName);
    if (!newName || newName === "." || newName === ".." || /[\/\0]/.test(newName) ||
        (windowsClient && source.kind === "local" && newName.includes("\\"))) throw new Error("Enter a valid file or folder name.");
    const available = await entries(source);
    const entry = lookup(available, name);
    if (source.kind === "ftp" && newName !== name && available.some((item) => item.name === newName)) {
      throw new Error("A file or folder with that name already exists.");
    }
    return {
      local: source.kind === "local",
      files: [{ source: pathFor(source, name), destination: pathFor(source, newName) }],
      apply: async (current) => {
        unchangedLocation(current.panes[side].place, source);
        if (source.kind === "local") await api.operate(source.path, { kind: "rename", name, new_name: newName });
        else {
          const available = await entries(source);
          const live = available.find((item) => item.name === name);
          if (!live || live.directory !== entry.directory || live.link !== entry.link ||
              live.modified !== entry.modified || live.size !== entry.size ||
              newName !== name && available.some((item) => item.name === newName)) {
            throw new Error("A file operation target changed. Submit a new MCP request.");
          }
          await api.renameFtp(source.id, [...source.segments, name], newName);
          invalidateDirectories({ kind: source.kind, id: source.profileId });
        }
        current.refresh("left");
        current.refresh("right");
        return { ok: true };
      },
    };
  }
  const destinationSide = args.destination === "right" ? "right" : "left";
  const destination = context.panes[destinationSide].place;
  if (source?.kind !== "local" || destination?.kind !== "local") {
    throw new Error("This transfer is unavailable for the selected sources.");
  }
  const available = await entries(source);
  const items = [...new Set(args.names as string[])].map((name) => lookup(available, name));
  if (!items.length) throw new Error("Choose file or folder paths.");
  return {
    local: true,
    files: items.map(({ name }) => ({ source: pathFor(source, name), destination: pathFor(destination, name) })),
    apply: async (current) => {
      unchangedLocation(current.panes[side].place, source);
      unchangedLocation(current.panes[destinationSide].place, destination);
      try { return await transfer(source, items, destination, true); }
      finally {
        current.refresh("left");
        current.refresh("right");
      }
    },
  };
}

export async function executeMcp({ tool, arguments: args }: McpAction, context: McpContext, revisions: McpRevisions) {
  const side = args.side === "right" ? "right" : "left";
  const pane = context.panes[side];
  const name = typeof args.name === "string" ? args.name : "";
  const names = Array.isArray(args.names) ? args.names as string[] : [];
  const string = (key: string) => {
    const value = args[key];
    if (typeof value !== "string") throw new Error("A text argument is required.");
    return value;
  };
  const requirePlace = () => {
    if (!pane.place || pane.place.kind === "connections") throw new Error("Open a source in the selected pane.");
    if (!isFileLocation(pane.place)) throw new Error("Open a filesystem source in the selected pane.");
    return pane.place;
  };
  const directoryChanged = () => {
    context.refresh("left");
    context.refresh("right");
    return { ok: true };
  };
  switch (tool) {
    case "workspace":
      return { active: context.active, panes: Object.fromEntries(Object.entries(context.panes).map(([side, state]) =>
        [side, { source: state.place?.kind ?? null, path: state.place ? placePath(state.place) : null,
          selected: state.selected, marked: state.marked }])) };
    case "switch_pane":
      context.activate(side);
      return { active: side };
    case "read_terminal": {
      const terminal = activeTerminal(context);
      return { ...terminal.session, ...terminal.handle.read() };
    }
    case "create_collection":
      return context.createCollection(string("name"), args.references as McpCollectionReference[]);
    case "navigate_pane": {
      const current = pane.place;
      const path = string("path");
      const place = !current || current.kind === "local" || current.kind === "smbRoot" || current.kind === "connections" ? filesystemPlace(path) :
        (current.kind === "server" || isFileServer(current) || current.kind === "archive") && path.startsWith("/")
          ? { ...current, segments: path.split("/").filter(Boolean) } : null;
      if (!place) throw new Error("This source cannot open the specified path.");
      const opened = await context.load(side, place);
      if (!opened) throw new Error("The pane could not open the path.");
      return { path: placePath(opened) };
    }
    case "open_viewer":
    case "open_quick_view":
      return { path: context.view(side, name, tool === "open_viewer" ? "viewer" : "quickView") };
    case "select_items": {
      const visible = await entries(requirePlace());
      names.forEach((name) => lookup(visible, name));
      context.selection(side, [...new Set(names)]);
      return { selected: names };
    }
    case "list_directory": {
      const place = requirePlace();
      return { path: placePath(place), ...(await readPlace(place)).listing };
    }
    case "search_files": {
      const root = requirePlace();
      const mask = string("mask");
      if (!mask.trim() || mask.length > 512) throw new Error("Enter a file mask up to 512 characters.");
      const cancel = new AbortController();
      const limit = Math.max(1, Math.min(1000, Number(args.limit ?? 100)));
      const matches: { path: string; entry: Entry }[] = [];
      const timer = window.setTimeout(() => cancel.abort(), 20_000);
      try {
        const omitted = await findFiles({ root, mask, showHidden: context.preferences.hidden }, cancel.signal, (batch) => {
          for (const match of batch.slice(0, limit - matches.length)) matches.push({ path: match.relativePath, entry: match.entry });
          if (matches.length >= limit) cancel.abort();
        });
        return { matches, incomplete: omitted > 0 || cancel.signal.aborted };
      } finally { window.clearTimeout(timer); }
    }
    case "item_properties": {
      const place = requirePlace();
      const entry = lookup(await entries(place), name);
      return { entry, attributes: place.kind === "local" ? await api.fileAttributes(place.path, name) : null };
    }
    case "read_text": {
      const place = requirePlace();
      const file = textFile(place, lookup(await entries(place), name));
      const contents = await readPlaceText(file, undefined, "mcp");
      if (revisions.size >= 8) revisions.delete(revisions.keys().next().value!);
      const revision = crypto.randomUUID();
      revisions.set(revision, { file, contents });
      return { text: contents.text, encoding: contents.encoding, revision };
    }
    case "save_text": {
      const revision = string("revision");
      const previous = revisions.get(revision);
      const place = requirePlace();
      const file = textFile(place, lookup(await entries(place), name));
      if (!previous || !sameFile(file, previous.file)) throw new Error("Read the current file before saving it.");
      await savePlaceText(file, previous.contents, string("text"));
      if (isFileServer(file.place)) invalidateDirectories({ kind: file.place.kind, id: file.place.profileId });
      revisions.delete(revision);
      return directoryChanged();
    }
    case "create_entry": {
      const place = requirePlace();
      if (place.kind !== "local") throw new Error("Open a local folder to create an item.");
      const encoding = args.encoding ?? "utf8";
      if (typeof encoding !== "string" || !Object.hasOwn(textEncodingLabels, encoding)) throw new Error("Choose a supported text encoding.");
      await api.operate(place.path, args.kind === "folder" ? { kind: "create_folder", name } :
        { kind: "create_file", name, encoding: encoding as TextEncoding });
      return directoryChanged();
    }
    case "transfer_items": {
      if (args.operation !== "copy") throw new Error("Approve the file operation in Dirlume.");
      const source = requirePlace();
      const destination = context.panes[args.destination === "right" ? "right" : "left"].place;
      if (!destination) throw new Error("Open the destination pane.");
      if (!isFileLocation(destination) && destination.kind !== "connections") throw new Error("Open a filesystem source in the destination pane.");
      const available = await entries(source);
      try { return await transfer(source, [...new Set(names)].map((name) => lookup(available, name)), destination, false); }
      finally {
        if (isFileServer(destination)) invalidateDirectories({ kind: destination.kind, id: destination.profileId });
        directoryChanged();
      }
    }
    case "list_ftp_profiles":
      return (await api.ftpProfiles()).map(({ id, label }) => ({ id, label }));
    case "connect_ftp_profile": {
      const id = string("profileId");
      const profile = (await api.ftpProfiles()).find((item) => item.id === id);
      const remembered = profile && rememberedDirectory({ ...profile, kind: "ftp" });
      const { place, listing, unavailableFolders } = await connectFtpLocation(id, undefined, remembered);
      context.remote(side, place, listing);
      return { path: placePath(place), ...(unavailableFolders?.length ? { unavailableFolders } : {}) };
    }
    case "connect_dirlume_server": {
      const { listing, ...location } = await api.connect(string("invitation"));
      const place: RemotePlace = { kind: "server", segments: [], ...location };
      context.remote(side, place, listing);
      return { path: placePath(place) };
    }
    case "list_folder_shortcuts": return context.shortcuts;
    case "bookmark_folder": {
      const group = Number(args.group);
      const bookmark = shortcutFromPlace(pane.place);
      if (!bookmark || !Number.isInteger(group) || group < 0 || group > 9) throw new Error("Choose a local or paired folder and a group from 0 to 9.");
      const existing = context.shortcuts[group];
      if (!existing.some((item) => sameFolderShortcut(item, bookmark))) {
        context.setShortcuts(context.shortcuts.map((items, index) => index === group ? [...items, bookmark] : items));
      }
      return bookmark;
    }
    case "search_settings": return { matches: searchSettings(string("query")) };
    case "list_visual_settings": return { settings: listVisualSettings(context.preferences, args.prefix === undefined ? "" : string("prefix")) };
    case "set_visual_settings": {
      const updated = changeVisualSettings(context.preferences, args.changes);
      await context.setPreferences(updated);
      return { updated: Object.keys(args.changes as object) };
    }
    case "list_appearance_schemes": return { builtIn: builtInThemes, custom: context.preferences.schemes };
    case "create_color_scheme": {
      const base = baseThemes.find((theme) => theme === args.base);
      if (!base || !name.trim() || name.trim().length > maxSchemeNameLength) throw new Error("Choose a scheme name and a base theme.");
      const title = colorSchemeName(name, context.preferences);
      const scheme = { id: crypto.randomUUID(), name: title, base, colors: colorPatch({}, args.colors), fonts: {} };
      await context.setPreferences({ ...context.preferences, schemes: [...context.preferences.schemes, scheme] });
      return scheme;
    }
    case "tune_color_scheme": {
      const schemeId = string("schemeId");
      const source = context.preferences.schemes.find(({ id }) => id === schemeId);
      const base = source?.base ?? (schemeId === "system"
        ? matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
        : baseThemes.find((theme) => theme === schemeId));
      if (!base) throw new Error("Choose a scheme ID returned by list_appearance_schemes.");
      const copying = Object.hasOwn(args, "name");
      if (!source && !copying) throw new Error("Choose a new name to save a tuned copy of a built-in scheme.");
      const title = copying ? colorSchemeName(string("name"), context.preferences) : source!.name;
      const colors = colorPatch(source?.colors ?? {}, args.colors, true);
      const scheme = { fonts: {}, ...source, id: copying ? crypto.randomUUID() : schemeId, name: title, base, colors };
      const schemes = copying ? [...context.preferences.schemes, scheme] :
        context.preferences.schemes.map((item) => item.id === schemeId ? scheme : item);
      await context.setPreferences({ ...context.preferences, schemes });
      return scheme;
    }
    case "list_processes": return api.listProcesses();
    case "find_locking_processes":
      if (!windowsClient) throw new Error("Locking process inspection is available on Windows.");
      return api.lockingProcesses(args.paths as string[]);
    default: throw new Error("Unknown Dirlume tool.");
  }
}
