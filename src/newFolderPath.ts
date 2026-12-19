import { api, describeError, kswitcherPath, type ArchivePlace, type FileServerPlace, type GoogleDrivePlace,
  type KSwitcherPlace, type WritableServerPlace } from "./api";
import { t } from "./i18n";

export function folderParts(input: string, windows = false) {
  const parts = input.split(windows ? /[\\/]+/ : /\/+/).filter(Boolean);
  if (!parts.length || parts.some(part => !part.trim() || part === "." || part === ".." || /[\\\0]/.test(part))) {
    throw new Error(t("Enter a valid folder name."));
  }
  return parts;
}

type Source = ArchivePlace | FileServerPlace | GoogleDrivePlace | KSwitcherPlace | WritableServerPlace;

export async function createSourcePath(source: Source, input: string,
  addArchive?: (parent: string[], name: string) => Promise<void>, password?: string) {
  const windows = source.kind === "kswitcher" || (source.kind === "server" && !!source.pairedComputer && /^[A-Za-z]:/.test(source.segments[0] ?? ""));
  const absolute = input.startsWith("/");
  if ((windows && input.startsWith("\\")) || (absolute && source.kind !== "ssh" && source.kind !== "ftp" && source.kind !== "archive")) {
    throw new Error(t("Enter a valid folder name."));
  }
  const parts = folderParts(input, windows);
  const base = "segments" in source ? source.segments : [];
  const parent = absolute ? [] : [...base];
  const visible = absolute && base.every((part, index) => parts[index] === part) ? parts[base.length] : parts[0];
  if (source.kind === "ssh") {
    const segments = [...parent, ...parts];
    await api.createRemoteFolder({ ...source, segments: segments.slice(0, -1) }, segments.at(-1)!, password, parts.length);
    return { name: visible ?? parts[0] };
  }

  let driveId: string = source.kind === "googleDrive" ? source.folders.at(-1)?.id ?? "root" : "";
  let itemId: string | undefined;
  let path = source.kind === "kswitcher" ? source.path : "";
  let fresh = false;
  for (const [index, name] of parts.entries()) {
    const reuse: boolean = !fresh && index < parts.length - 1;
    try {
      if (source.kind === "googleDrive") {
        const matches: { id: string; directory: boolean }[] = reuse ? (await api.listGoogleDrive(source.id, driveId)).filter(item => item.name === name) : [];
        if (matches.length > 1) throw new Error(t("Multiple items match this folder name."));
        if (matches.length && !matches[0].directory) throw new Error(t("An item already exists."));
        fresh = !matches.length;
        const id: string | null = matches[0]?.id ?? await api.changeGoogleDrive(source.id, { kind: "createFolder", parent: driveId, name });
        if (!id && index < parts.length - 1) throw new Error(t("Enter a valid folder name."));
        if (!index) itemId = id ?? undefined;
        driveId = id ?? "";
        continue;
      }
      const listing = !reuse ? null : source.kind === "ftp" ? await api.listFtp(source.id, parent)
        : source.kind === "server" ? await api.listServer(source.id, parent)
        : source.kind === "archive" ? await api.listArchive(source.id, parent)
        : await api.listKSwitcher(source.directory, source.peer, path);
      const found = listing?.entries.find(entry => entry.name === name ||
        (windows && entry.name.toLowerCase() === name.toLowerCase()));
      if (found && !found.directory) throw new Error(t("An item already exists."));
      fresh = !found;
      if (source.kind === "kswitcher") path = kswitcherPath(path, name);
      if (fresh) {
        if (source.kind === "archive") await addArchive!([...parent], name);
        else if (source.kind === "server") await api.changeServerItem(source, [...parent.slice(base.length), name], { kind: "folder" });
        else if (source.kind === "ftp") await api.createRemoteFolder({ ...source, segments: parent }, name);
        else await api.changeKSwitcher(source.peer, path, { kind: "create_folder" });
      }
      parent.push(name);
    } catch (error) {
      if (parts.length === 1) throw error;
      throw new Error(t("Could not create {0}. {1}", parts.slice(0, index + 1).join("/"), describeError(error)));
    }
  }
  return { name: visible ?? parts[0], itemId };
}
