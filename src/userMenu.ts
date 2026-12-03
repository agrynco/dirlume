import { shellArgument } from "./shell";
import { t } from "./i18n";

export type MenuVisibility = "always" | "selection" | "file" | "folder";
export type MenuPrompt = { name: string; label: string; initial: string };
export type MenuEntry =
  | { kind: "command"; label: string; hotkey: string; visibility: MenuVisibility; mask: string; steps: string[]; prompts: MenuPrompt[] }
  | { kind: "submenu"; label: string; hotkey: string; children: MenuEntry[] }
  | { kind: "separator" };
export type MenuSource = { path: string; personal: boolean; writable: boolean; revision: string | null; approved: boolean;
  entries: MenuEntry[]; error: string | null };
export type MenuSourceVersion = Pick<MenuSource, "path" | "revision"> & { folder: string | null };
export type MenuContext = { folder: string | null; localFolder: string | null; opposite: string | null;
  focused: { path: string; name: string; directory: boolean } | null; marked: string[] };
export type MenuRun = { source: MenuSourceVersion; index: number[]; folder: string | null; opposite: string | null;
  focused: string | null; focusedDirectory: boolean | null;
  marked: string[]; inputs: Record<string, string> };
export type PreparedMenuRun = { label: string; steps: string[]; values: Record<string, string[]> };

export const menuTokens = ["activeFolder", "oppositeFolder", "focusedName", "focusedPath", "focusedStem", "focusedExtension", "markedPaths"];

export function menuValues(context: MenuContext, inputs: Record<string, string> = {}) {
  const values: Record<string, string[]> = Object.create(null);
  if (context.folder) values.activeFolder = [context.folder];
  if (context.opposite) values.oppositeFolder = [context.opposite];
  if (context.focused) {
    const { name, path } = context.focused;
    const dot = name.lastIndexOf(".");
    values.focusedName = [name];
    values.focusedPath = [path];
    values.focusedStem = [dot <= 0 ? name : name.slice(0, dot)];
    values.focusedExtension = [dot <= 0 ? "" : name.slice(dot + 1)];
  }
  if (context.marked.length) values.markedPaths = context.marked;
  for (const [key, value] of Object.entries(inputs)) values[`prompt:${key}`] = [value];
  return values;
}

export function interactiveMenuScript({ steps, values }: PreparedMenuRun, windows: boolean) {
  const prefix = "__dirlume_menu_" + Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) => part.toString(16)).join("_");
  const bindings: { name: string; value: string }[] = [];
  const expanded = steps.map((step) => step.replace(/\{\{([^{}]*)\}\}/gu, (_, token: string) => {
    const key = token.trim();
    const argumentsForToken = Object.hasOwn(values, key) ? values[key] : undefined;
    if (!argumentsForToken?.length) throw new Error(t("No value is available for {0}.", `{{${key}}}`));
    return argumentsForToken.map((value) => {
      if (value.includes("\0")) throw new Error(t("A token contains a null character."));
      const name = `${prefix}_${bindings.length}`;
      bindings.push({ name, value });
      return windows ? `([string]$${name})` : `"\${${name}}"`;
    }).join(" ");
  }));
  const bind = bindings.map(({ name, value }) => `${windows ? "$" : ""}${name}=${shellArgument(value, windows)}`);
  const names = bindings.map(({ name }) => name);
  if (windows) {
    const previous = `${prefix}_error`;
    return [
      `$${previous} = $ErrorActionPreference`, "$ErrorActionPreference = 'Stop'", "try {", ...bind,
      ...expanded.flatMap((step, index) => [
        `Write-Host ${shellArgument(t("Step {0}", index + 1), true)}`,
        "$global:LASTEXITCODE = 0", `. ([ScriptBlock]::Create(${shellArgument(step, true)}))`,
        `if (!$? -or $global:LASTEXITCODE -ne 0) { throw ${shellArgument(t("Step {0} failed.", index + 1), true)} }`,
      ]),
      "} catch { Write-Error -ErrorRecord $_ -ErrorAction Continue } finally {",
      `$ErrorActionPreference = $${previous}`,
      `Remove-Variable -Name ${[...names, previous].join(",")} -ErrorAction SilentlyContinue`, "}",
    ].join("\n");
  }
  // eval runs inside the current shell. The token values are expanded only as variables,
  // after the approved step has been parsed, so they cannot introduce shell syntax.
  const execute = expanded.map((step, index) => [
    `printf '%s\\n' ${shellArgument(t("Step {0}", index + 1), false)}`,
    `if eval ${shellArgument(step, false)}; then`,
  ].join("\n"));
  const errors = expanded.map((_, index) => [
    "else", `printf '%s (exit %s)\\n' ${shellArgument(t("Step {0} failed.", index + 1), false)} "$?" >&2`, "fi",
  ].join("\n")).reverse();
  return [...bind, ...execute, ":", ...errors, ...(names.length ? [`unset ${names.join(" ")}`] : [])].join("\n");
}

export function menuPreview(template: string, values: Record<string, string[]>, command = false) {
  const missing: string[] = [];
  const text = template.replace(/\{\{([^{}]*)\}\}/g, (token, name: string) => {
    const valuesForToken = values[name.trim()];
    if (!valuesForToken) {
      missing.push(token);
      return token;
    }
    return valuesForToken.map((value) => command ? JSON.stringify(value) : value).join(" ");
  });
  if (template.replace(/\{\{[^{}]*\}\}/g, "").includes("{{")) missing.push("{{");
  return { text, missing };
}

export function menuVisible(entry: MenuEntry, context: MenuContext, windows: boolean) {
  if (entry.kind !== "command" || entry.visibility === "always") return true;
  if (entry.visibility === "selection") return context.marked.length > 0;
  const focused = context.focused;
  if (!focused || focused.directory !== (entry.visibility === "folder")) return false;
  if (!entry.mask) return true;
  const mask = Array.from(windows ? entry.mask.toLowerCase() : entry.mask);
  const name = Array.from(windows ? focused.name.toLowerCase() : focused.name);
  let position = 0, token = 0, star = -1, suffix = 0;
  while (position < name.length) {
    if (mask[token] === "*") { star = token++; suffix = position; }
    else if (mask[token] === "?" || mask[token] === name[position]) { token++; position++; }
    else if (star >= 0) { token = star + 1; position = ++suffix; }
    else return false;
  }
  return mask.slice(token).every((part) => part === "*");
}

export function menuLevel(entries: MenuEntry[], path: number[]): MenuEntry[] {
  for (const index of path) {
    const entry = entries[index];
    if (entry?.kind !== "submenu") return [];
    entries = entry.children;
  }
  return entries;
}

export function changeMenuLevel(entries: MenuEntry[], path: number[], change: (level: MenuEntry[]) => MenuEntry[]): MenuEntry[] {
  if (!path.length) return change(entries);
  const [first, ...rest] = path;
  return entries.map((entry, index) => index === first && entry.kind === "submenu"
    ? { ...entry, children: changeMenuLevel(entry.children, rest, change) } : entry);
}

export function menuInsertionError(entry: Exclude<MenuEntry, { kind: "separator" }>, destination: MenuEntry[], depth: number) {
  function fits(item: MenuEntry, depth: number): boolean {
    return item.kind !== "submenu" || (depth < 16 && item.children.every((child) => fits(child, depth + 1)));
  }

  if (destination.length >= 200 || !fits(entry, depth)) return "Too many nested User Menu entries.";
  if (entry.hotkey && destination.some((item) => item.kind !== "separator" && item.hotkey.toUpperCase() === entry.hotkey.toUpperCase())) {
    return "This menu level already uses the item's shortcut.";
  }
}
