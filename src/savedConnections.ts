import { api, uncParts, windowsClient, type ConnectionSource, type Entry, type SavedConnection } from "./api";
import { t } from "./i18n";

type SmbProfile = Extract<SavedConnection, { kind: "smb" }>;
type RemoteProfile = Extract<SavedConnection, { kind: "server" | "kswitcher" }>;
type ServerProfile = Extract<SavedConnection, { kind: "server" }>;
type LegacyDesktopPairing = ServerProfile & { lan: true };
const smbKey = "dirlume.smb-locations";
const remoteKey = "dirlume.remote-connections";

function connectionId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, "0")).join("");
}

function readItems(key: string): unknown[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(items) ? items : [];
  } catch { return []; }
}

export function readSmbLocations(): SmbProfile[] {
  return readItems(smbKey).flatMap((value) => {
    if (typeof value === "string") return [{ kind: "smb" as const, id: "legacy:" + value, label: value, path: value }];
    const item = value as Partial<SmbProfile> | null;
    return item?.kind === "smb" && typeof item.id === "string" && typeof item.label === "string" && typeof item.path === "string"
      ? [item as SmbProfile] : [];
  });
}

export function readRemoteProfiles(): RemoteProfile[] {
  return readItems(remoteKey).filter((value): value is RemoteProfile => {
    const item = value as Partial<RemoteProfile> | null;
    return typeof item?.id === "string" && typeof item.label === "string" &&
      (item.kind === "server" ? typeof item.credential === "string" && !isLegacyDesktopPairing(item) :
        item.kind === "kswitcher" && typeof item.peer === "string");
  });
}

function isLegacyDesktopPairing(value: unknown): value is LegacyDesktopPairing {
  const profile = value as Partial<LegacyDesktopPairing> | null;
  return profile?.kind === "server" && profile.lan === true && typeof profile.credential === "string";
}

function writeRemoteProfiles(profiles: RemoteProfile[]) {
  const pending = readItems(remoteKey).filter(isLegacyDesktopPairing);
  localStorage.setItem(remoteKey, JSON.stringify([...profiles, ...pending]));
}

export async function retireLegacyDesktopPairings() {
  const credentials = new Set(readItems(remoteKey).filter(isLegacyDesktopPairing).map(({ credential }) => credential));
  if (!credentials.size) return;
  const active = new Set(readRemoteProfiles().flatMap((profile) => profile.kind === "server" ? [profile.credential] : []));
  const removed = new Set<string>();
  await Promise.all([...credentials].map(async (credential) => {
    try {
      if (!active.has(credential)) await api.removeServerInvitation(credential);
      removed.add(credential);
    } catch { /* Keep a failed deletion hidden and retry the next time Dirlume starts. */ }
  }));
  if (removed.size) {
    const profiles = readItems(remoteKey).filter((profile) => !isLegacyDesktopPairing(profile) || !removed.has(profile.credential));
    localStorage.setItem(remoteKey, JSON.stringify(profiles));
  }
}

export function saveSmbLocation(label: string, path: string, existing?: SmbProfile) {
  const address = windowsClient ? windowsSmbAddress(path) : unixSmbAddress(path);
  if (!address) {
    throw new Error(t("Enter a valid SMB server or share."));
  }
  const profile: SmbProfile = { kind: "smb", id: existing?.id ?? connectionId(), label, path: address };
  localStorage.setItem(smbKey, JSON.stringify([...readSmbLocations().filter(({ id }) => id !== profile.id), profile]));
  return profile.id;
}

function windowsSmbAddress(path: string) {
  const input = path.trim().replace(/^smb:\/\//i, "").replaceAll("/", "\\");
  const parts = uncParts(input.startsWith("\\\\") ? input : "\\\\" + input);
  if (parts.length && parts.every((part) => part !== "." && part !== ".." && !/[:*?"<>|\x00-\x1f]/.test(part))) {
    return "\\\\" + parts.join("\\");
  }
}

function unixSmbAddress(path: string) {
  const input = path.trim().replaceAll("\\", "/");
  const isUrl = /^smb:\/\//i.test(input);
  const [host, ...parts] = input.replace(/^(?:smb:)?\/\//i, "").split("/");
  if (!host || /[@?#%\s]/.test(host)) return;
  try {
    const address = new URL(`smb://${host}/`);
    const segments = parts.filter(Boolean).map((part) => isUrl ? decodeURIComponent(part) : part);
    if (segments.some((part) => part === "." || part === ".." || /[\\/\x00-\x1f\x7f]/.test(part))) return;
    return address.href + segments.map(encodeURIComponent).join("/");
  } catch { return undefined; }
}

export async function saveServerConnection(label: string, value: string, existing?: ServerProfile) {
  const id = existing?.id ?? connectionId();
  const previous = existing?.credential;
  const replacement = value ? await api.saveServerInvitation(value) : undefined;
  try {
    const credential = replacement ?? previous;
    if (!credential) throw new Error(t("Enter a valid Dirlume server invitation."));
    const profile: ServerProfile = { kind: "server", id, label, credential };
    writeRemoteProfiles([...readRemoteProfiles().filter((item) => item.id !== id), profile]);
  } catch (error) {
    if (replacement) void api.removeServerInvitation(replacement).catch(() => {});
    throw error;
  }
  if (previous && replacement) void api.removeServerInvitation(previous).catch(() => {});
  return id;
}

export async function removeSavedConnection(profile: SavedConnection) {
  if (profile.kind === "googleDrive") await api.removeGoogleDrive(profile.id);
  else if (profile.kind === "ftp") await api.removeFtpProfile(profile.id);
  else if (profile.kind === "ssh") await api.removeSshProfile(profile.id);
  else if (profile.kind === "smb") {
    localStorage.setItem(smbKey, JSON.stringify(readSmbLocations().filter(({ id }) => id !== profile.id)));
  } else {
    writeRemoteProfiles(readRemoteProfiles().filter(({ id }) => id !== profile.id));
    if (profile.kind === "server") void api.removeServerInvitation(profile.credential).catch(() => {});
  }
}

export async function connectionEntries(source: ConnectionSource): Promise<Entry[]> {
  let profiles: SavedConnection[];
  switch (source) {
    case "googleDrive":
      profiles = (await api.googleDriveProfiles()).map((profile) => ({ ...profile, kind: "googleDrive" }));
      break;
    case "netbox": {
      const [ftp, ssh] = await Promise.all([api.ftpProfiles(), api.sshProfiles()]);
      profiles = [...ftp.map((item) => ({ ...item, kind: "ftp" as const })), ...ssh.map((item) => ({ ...item, kind: "ssh" as const }))];
      break;
    }
    case "smb":
      profiles = readSmbLocations();
      break;
    case "remote":
      profiles = readRemoteProfiles().filter((profile) => profile.kind === "server");
      break;
  }
  // Pane selection and row identity use names. Preserve both rows when saved labels collide.
  const taken = new Set([".."]);
  return profiles.map((connection) => {
    const { label } = connection;
    if (connection.kind === "googleDrive") {
      return { name: connection.id, directory: true, hidden: false, link: false, size: null, modified: null, connection };
    }
    let name = label;
    for (let number = 2; taken.has(name); number++) name = `${label} (${number})`;
    taken.add(name);
    return { name, directory: true, hidden: false, link: false, size: null, modified: null, connection };
  });
}
