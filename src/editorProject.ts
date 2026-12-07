import { Text } from "@codemirror/state";
import { api, documentPath, readPlaceText, smbHost, windowsClient, type NamedFile } from "./api";
import { editorLanguage, runCodeAnalysis, type CodeNavigation } from "./editorAnalysis";
import { normalized } from "./textFormat";

const skipFolders = new Set([".git", ".hg", ".svn", "node_modules", "bin", "obj", "dist", "build", "coverage"]);
const maxFiles = 500;
const maxFileBytes = 512 * 1024;
const byteBudget = 16 * 1024 * 1024;
const normalizedPath = (path: string) => path.replaceAll("\\", "/");
const folderPath = (path: string, name: string) => normalizedPath(path).replace(/\/$/, "") + "/" + name;

export async function editorProjectTargets(file: NamedFile, text: string, offset: number, signal: AbortSignal, navigation: CodeNavigation = "implementation") {
  const language = editorLanguage(file.name);
  const place = file.place.kind === "local" && !smbHost(file.place) && !file.place.smb ? file.place : null;
  const source = { path: place ? normalizedPath(documentPath(file)) : "/" + file.name, text };
  const mapped = new Map([[source.path, file]]);
  const contents = new Map([[source.path, text]]);
  const sources: { path: string; text: string }[] = [];
  let root = source.path.slice(0, source.path.lastIndexOf("/")) || "/";
  if (place && language) {
    const marker = language === "csharp" ? /\.(?:csproj|slnx?)$/i : /^(?:[jt]sconfig\.json|package\.json)$/i;
    let next: string | null = place.path;
    let project: Awaited<ReturnType<typeof api.listLocal>> | null = null;
    for (let depth = 0; next && depth < 15; depth++) {
      signal.throwIfAborted();
      const listing: Awaited<ReturnType<typeof api.listLocal>> | null = await api.listLocal(next).catch(() => null);
      if (!listing) break;
      if (listing.entries.some(({ name, directory }) => !directory && marker.test(name))) { project = listing; break; }
      if (listing.entries.some(({ name }) => name === ".git")) { project = listing; break; }
      next = listing.parent;
    }
    if (project) {
      root = normalizedPath(project.path);
      const folders = [project.path];
      let remaining = byteBudget;
      for (let index = 0; index < folders.length && index < maxFiles && mapped.size < maxFiles && remaining > 0; index++) {
        signal.throwIfAborted();
        const directory = folders[index];
        const listing = index === 0 ? project : await api.listLocal(directory).catch(() => null);
        if (!listing) continue;
        const candidates: { path: string; file: NamedFile; size: number }[] = [];
        for (const entry of listing.entries) {
          if (entry.link) continue;
          const path = folderPath(directory, entry.name);
          if (entry.directory) {
            if (!entry.name.startsWith(".") && !skipFolders.has(entry.name.toLowerCase())) folders.push(path);
          } else if (path !== source.path && editorLanguage(entry.name) === language && entry.size !== null && entry.size <= maxFileBytes) {
            candidates.push({ path, file: { place: { kind: "local", path: directory, parent: listing.parent }, name: entry.name }, size: entry.size });
          }
        }
        for (let start = 0; start < candidates.length && mapped.size < maxFiles && remaining > 0; start += 8) {
          signal.throwIfAborted();
          const slice = candidates.slice(start, start + Math.min(8, maxFiles - mapped.size));
          const loaded = await Promise.all(slice.map(({ file }) => readPlaceText(file, undefined, "editor").catch(() => null)));
          for (const [position, result] of loaded.entries()) {
            if (!result) continue;
            const candidate = slice[position];
            remaining -= Math.max(candidate.size, result.text.length * 2);
            if (remaining < 0) break;
            const text = normalized(result.text);
            sources.push({ path: candidate.path, text });
            mapped.set(candidate.path, candidate.file);
            contents.set(candidate.path, text);
          }
        }
      }
    }
  }
  const { targets } = await runCodeAnalysis({ source, sources, root, ignoreCase: Boolean(place) && windowsClient, offset, navigation }, signal);
  const documents = new Map<string, Text>();
  return targets.flatMap(({ path, offset, label }) => {
    const target = mapped.get(path);
    if (!target) return [];
    let document = documents.get(path);
    if (!document) {
      document = Text.of((contents.get(path) ?? "").split("\n"));
      documents.set(path, document);
    }
    const line = document.lineAt(Math.min(offset, document.length));
    return [{ file: target, offset, label, line: line.number, preview: line.text.trim() }];
  });
}

export type EditorTarget = Awaited<ReturnType<typeof editorProjectTargets>>[number];
