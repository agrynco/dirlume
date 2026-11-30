import { api, windowsClient, type Entry, type LocalListing, type GitWorkingChange } from "./api";
import { localPath } from "./panes";
import type { Command } from "./preferences";

export const gitChangeFileCommands = ["view", "edit", "copy", "move", "rename", "copyClipboard", "recycle", "delete"] as const satisfies readonly Command[];
export type GitChangeFileCommand = (typeof gitChangeFileCommands)[number];
export type GitChangeFile = { path: string; place: ReturnType<typeof localPath>; entry: Entry };

export async function readGitChangeFiles(root: string, changes: readonly GitWorkingChange[]) {
  const separator = windowsClient ? "\\" : "/";
  const listings = new Map<string, Promise<LocalListing>>();
  const files = await Promise.all([...new Set(changes.map(({ path }) => path))].map(async (path) => {
    const parts = path.split("/");
    const name = parts.pop();
    if (!name || [...parts, name].some((part) =>
      !part || part === "." || part === ".." || part.includes("\0") || windowsClient && /[\\:]/.test(part))) return;
    const directory = parts.length
      ? root.replace(windowsClient ? /[\\/]+$/ : /\/+$/, "") + separator + parts.join(separator) : root;
    let listing = listings.get(directory);
    if (!listing) {
      listing = api.listLocal(directory);
      listings.set(directory, listing);
    }
    try {
      const entry = (await listing)?.entries.find((item) => item.name === name);
      if (entry) return { path, place: localPath(directory), entry };
    } catch {
      // Require an exact working file before running a file operation.
    }
  }));
  return files.every((file): file is GitChangeFile => file !== undefined) ? files : [];
}
