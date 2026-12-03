import type { ChangeSet, Text } from "@codemirror/state";
import { documentPath, smbHost, windowsClient, type NamedFile } from "./api";
import { localPath } from "./panes";
import { validExtensionLocation } from "./workspace";

const storageKey = "dirlume.file-bookmarks.v1";
const extensionPrefix = "extension:";
export const maxBookmarkNameLength = 100;

export type MarkdownAnchor = { quote: string; before: string; after: string; offset: number };
type LineReference = { line: number; fingerprint: string };
export type LineFileBookmark = { path: string; name?: string } & LineReference;
export type FileBookmark = LineFileBookmark | { path: string; name?: string; anchor: MarkdownAnchor };
export type LineBookmarkJump = LineReference & { request: number };
export type BookmarkJump = LineBookmarkJump | { anchor: MarkdownAnchor; request: number };
export type BookmarkResult = { request: number; requested: number; shown: number; changed: boolean };

export function bookmarkPath(file: NamedFile) {
  if (file.place.kind === "extension" && file.extension) {
    const { kind, plugin, source, connection, address, folders, help } = file.place;
    return extensionPrefix + JSON.stringify({ place: { kind, plugin, source, connection, address, folders, help },
      name: file.name, reference: file.extension.reference });
  }
  return file.place.kind === "local" && !smbHost(file.place) ? documentPath(file) : null;
}

export function bookmarkKey(path: string, line?: number) {
  if (path.startsWith(extensionPrefix)) {
    const file = bookmarkFile(path);
    if (file?.place.kind === "extension") {
      const { plugin, source, connection } = file.place;
      return JSON.stringify([extensionPrefix, plugin, source, connection, file.extension?.reference, line]);
    }
  }
  const normalized = windowsClient ? path.replaceAll("/", "\\").toLowerCase() : path;
  return JSON.stringify([normalized, line]);
}

export function fileBookmarkKey(bookmark: FileBookmark) {
  if ("line" in bookmark) return bookmarkKey(bookmark.path, bookmark.line);
  const { quote, before, after, offset } = bookmark.anchor;
  return JSON.stringify([bookmarkKey(bookmark.path), quote, before, after, offset]);
}

export function bookmarkFile(path: string): NamedFile | null {
  if (path.startsWith(extensionPrefix)) {
    try {
      const { place, name, reference } = JSON.parse(path.slice(extensionPrefix.length));
      if (!validExtensionLocation(place) || typeof name !== "string" || !name || name.length > 512 ||
          typeof reference !== "string" || !reference || reference.length > 4096) return null;
      return { place: { ...place, session: 0, root: "" }, name,
        extension: { reference, name, kind: "file", capabilities: ["read"], size: null, modified: null, mimeType: null, revision: null } };
    } catch { return null; }
  }
  const end = windowsClient ? Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) : path.lastIndexOf("/");
  if (end < 0 || end === path.length - 1 || !(windowsClient ? /^[a-z]:[\\/]/i.test(path) : path.startsWith("/"))) return null;
  const directory = path.slice(0, end === 0 || windowsClient && end === 2 ? end + 1 : end);
  return { place: localPath(directory), name: path.slice(end + 1) };
}

export function bookmarkDisplayPath(path: string) {
  const file = path.startsWith(extensionPrefix) ? bookmarkFile(path) : null;
  return file ? documentPath(file) : path;
}

export function lineFingerprint(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return `${text.length}:${hash >>> 0}`;
}

export function bookmarksForFile(bookmarks: readonly FileBookmark[], path: string) {
  const key = bookmarkKey(path);
  return bookmarks.filter((item): item is LineFileBookmark => "line" in item && bookmarkKey(item.path) === key);
}

export function replaceLineBookmarks(bookmarks: readonly FileBookmark[], path: string, lines: readonly LineFileBookmark[]) {
  const key = bookmarkKey(path);
  return [...bookmarks.filter((item) => !("line" in item) || bookmarkKey(item.path) !== key), ...lines];
}

export function trackLineBookmarks(bookmarks: readonly LineFileBookmark[], previous: Text, changes: ChangeSet) {
  const next = changes.apply(previous);
  const ranges: { from: number; to: number; nextFrom: number; nextTo: number }[] = [];
  changes.iterChangedRanges((from, to, nextFrom, nextTo) => ranges.push({ from, to, nextFrom, nextTo }));
  const updated = new Map<number, LineFileBookmark>();
  for (const bookmark of bookmarks) {
    if (bookmark.line > previous.lines) { updated.set(bookmark.line, bookmark); continue; }
    const line = previous.line(bookmark.line);
    const removed = ranges.some(({ from, to }) => from <= line.from && to >= line.to &&
      (from < line.from || to > line.to || line.length > 0 && !next.length));
    const mapped = next.lineAt(changes.mapPos(line.from, 1));
    let destination = mapped;
    if (removed) {
      // Moving a line can be represented as a deletion and insertion in one editor transaction.
      const matches = [];
      for (const { nextFrom, nextTo } of ranges) {
        if (nextFrom === nextTo) continue;
        for (let number = next.lineAt(nextFrom).number; number <= next.lineAt(nextTo).number; number++) {
          const candidate = next.line(number);
          if (nextFrom <= candidate.from && candidate.to <= nextTo && candidate.text === line.text) matches.push(candidate);
        }
      }
      if (matches.length !== 1) continue;
      destination = matches[0];
    }
    if (!updated.has(destination.number)) updated.set(destination.number,
      { ...bookmark, line: destination.number, fingerprint: lineFingerprint(destination.text) });
  }
  return [...updated.values()];
}

export function readFileBookmarks(): FileBookmark[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(stored)) return [];
    const unique = new Map<string, FileBookmark>();
    for (const item of stored) {
      if (typeof item?.path !== "string" || !bookmarkFile(item.path)) continue;
      const name = typeof item.name === "string" ? item.name.trim().slice(0, maxBookmarkNameLength) || undefined : undefined;
      const anchor = item.anchor;
      let bookmark: FileBookmark;
      if (anchor && typeof anchor.quote === "string" && anchor.quote.trim() &&
          typeof anchor.before === "string" && typeof anchor.after === "string" &&
          Number.isSafeInteger(anchor.offset) && anchor.offset >= 0) {
        const { quote, before, after, offset } = anchor;
        bookmark = { path: item.path, name, anchor: { quote, before, after, offset } };
      } else if (Number.isSafeInteger(item.line) && item.line > 0 &&
          typeof item.fingerprint === "string" && /^\d+:\d+$/.test(item.fingerprint)) {
        bookmark = { path: item.path, name, line: item.line, fingerprint: item.fingerprint };
      } else continue;
      unique.set(fileBookmarkKey(bookmark), bookmark);
    }
    return [...unique.values()];
  } catch { return []; }
}

export function saveFileBookmarks(bookmarks: readonly FileBookmark[]) {
  localStorage.setItem(storageKey, JSON.stringify(bookmarks));
}
