import { mountedSmbPath, placePath, smbHost, uncParts, type Place } from "./api";

export type RemoteScriptRoute = { profileId: string; sourceRoot: string; terminalRoot: string };

export function remoteScriptSource(place: Place | null) {
  switch (place?.kind) {
    case "ftp": return { key: "ftp:" + place.profileId, path: placePath(place), windowsPaths: false };
    case "server": return { key: "server:" + JSON.stringify([place.groupPeer ?? place.profileId ?? place.origin, place.share]),
      path: placePath(place), windowsPaths: false };
    case "kswitcher": return { key: "kswitcher:" + place.peer, path: place.path, windowsPaths: true };
    case "local": {
      const host = smbHost(place);
      if (!host) return null;
      const segments = place.smb ? mountedSmbPath(place.path, place.smb).split("/").map(decodeURIComponent) : uncParts(place.path).slice(1);
      return { key: "smb:" + JSON.stringify([host.toLowerCase(), segments[0]?.toLowerCase()]),
        path: "/" + segments.join("/"), windowsPaths: !place.smb };
    }
    default: return null;
  }
}

type Source = NonNullable<ReturnType<typeof remoteScriptSource>>;

function pathParts(path: string, windowsPaths = false) {
  const normalized = windowsPaths ? path.replaceAll("\\", "/") : path;
  const windowsDrive = windowsPaths && /^[a-z]:\//i.test(normalized);
  if ((!normalized.startsWith("/") && !windowsDrive) || normalized.includes("\0")) return null;
  const parts = normalized.split("/").filter(Boolean);
  return parts.some((part) => part === "." || part === "..") ? null : parts;
}

export function remoteScriptDirectory(source: Source, route: RemoteScriptRoute) {
  const directory = pathParts(source.path, source.windowsPaths);
  const from = pathParts(route.sourceRoot, source.windowsPaths);
  const to = pathParts(route.terminalRoot);
  if (!directory || !from || !to || from.length > directory.length) return null;
  const equal = (left: string, right: string) => source.windowsPaths ? left.toLowerCase() === right.toLowerCase() : left === right;
  if (from.some((part, index) => !equal(part, directory[index]))) return null;
  return [...to, ...directory.slice(from.length)];
}

export function readRemoteScriptRoutes(value: unknown): Record<string, RemoteScriptRoute> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, route]) =>
    /^(ftp|server|kswitcher|smb):/.test(key) && route && typeof route === "object" &&
    typeof route.profileId === "string" && route.profileId.length > 0 && typeof route.sourceRoot === "string" &&
    typeof route.terminalRoot === "string" && pathParts(route.terminalRoot) !== null));
}
