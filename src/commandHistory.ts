import { timestampSeconds } from "./useTimestamps";

export type CommandEntry = { text: string; date: number | null; source?: "local" | "ssh" };

// Match complete quoted values before options and operators, including across lines.
const posixTokens = /\\[\s\S]|(?<comment>(?<!\S)#[^\r\n]*)|(?<string>\$'(?:\\[\s\S]|[^'\\])*(?:'|$)|'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$))|(?<option>(?<!\S)--?[A-Za-z][\w-]*)|(?<operator>\|[|&]?|&&|>>?|<<-?|[;&<>])/g;
const powerShellTokens = /`[\s\S]|(?<comment><#[\s\S]*?(?:#>|$)|(?<!\S)#[^\r\n]*)|(?<string>@(?:"[\s\S]*?(?:\r?\n"@|$)|'[\s\S]*?(?:\r?\n'@|$))|'(?:''|[^'])*(?:'|$)|"(?:`[\s\S]|""|[^"`])*(?:"|$))|(?<option>(?<!\S)--?[A-Za-z][\w-]*)|(?<operator>\|\|?|&&|>>?|[;&])/g;

const bashInputTokens = new RegExp(posixTokens.source + String.raw`|(?<variable>\$(?:\{[^}\r\n]*\}?|[A-Za-z_]\w*|[0-9?#$!@*-]))`, "g");

export function* bashCommandColors(text: string) {
  for (const match of text.matchAll(bashInputTokens)) {
    const { string, option, operator, comment, variable } = match.groups!;
    const color = string ? "green" : option ? "blue" : operator ? "magenta" : comment ? "yellow" : variable ? "cyan" : null;
    if (color) yield { start: match.index, end: match.index + match[0].length, color } as const;
  }
}

export function commandHistoryParts(entry: CommandEntry, windows: boolean) {
  if (!entry.source) return [{ start: 0, text: entry.text }];
  const tokens = entry.source === "local" && windows ? powerShellTokens : posixTokens;
  const parts: { start: number; text: string; className?: string }[] = [];
  let start = 0;
  for (const match of entry.text.matchAll(tokens)) {
    const classes = match.groups!;
    const className = classes.string ? "syntax-string" : classes.option ? "syntax-property" :
      classes.operator ? "syntax-keyword" : classes.comment ? "syntax-comment" : undefined;
    if (!className) continue;
    if (match.index > start) parts.push({ start, text: entry.text.slice(start, match.index) });
    parts.push({ start: match.index, text: match[0], className });
    start = match.index + match[0].length;
  }
  if (start < entry.text.length) parts.push({ start, text: entry.text.slice(start) });
  return parts;
}

export const historyKey = "dirlume.command-history";
export const historyLimit = 1000;

export function readCommandHistory(): CommandEntry[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(historyKey) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((item: unknown): CommandEntry[] => {
      if (typeof item === "string") return item.trim() ? [{ text: item, date: null }] : [];
      if (!item || typeof item !== "object") return [];
      const text = "text" in item ? item.text : "command" in item ? item.command : undefined;
      if (typeof text !== "string" || !text.trim()) return [];
      const storedDate = "date" in item ? item.date : "time" in item ? item.time : null;
      const date = typeof storedDate === "number" && Number.isFinite(new Date(storedDate).getTime()) ? storedDate : null;
      const source = "source" in item && (item.source === "local" || item.source === "ssh") ? item.source : undefined;
      return [{ text, date, source }];
    }).slice(0, historyLimit);
  } catch { return []; }
}

// Web Locks serialize callbacks, but Chromium can grant the next lock before
// the previous renderer's localStorage write has arrived. Keep a revision
// in transactional storage so the next writer can wait for its local mirror.
// Never duplicate command text in a second persistent store.
const revisionKey = historyKey + ".revision";

async function historyRevision(next?: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(revisionKey, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("revision");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("revision", next ? "readwrite" : "readonly");
      const store = tx.objectStore("revision");
      const read = next ? undefined : store.get(0);
      if (next) store.put(next, 0);
      tx.oncomplete = () => resolve(read?.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

async function waitForHistoryRevision() {
  const expected = await historyRevision();
  if (!expected || localStorage.getItem(revisionKey) === expected) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("storage", changed);
      resolve();
    };
    const changed = (event: StorageEvent) => {
      if (event.key === revisionKey && event.newValue === expected) finish();
    };
    // A profile may have cleared localStorage independently of IndexedDB.
    const timer = setTimeout(finish, 500);
    window.addEventListener("storage", changed);
  });
}

export function appendCommandHistory(entry: CommandEntry, update: (items: CommandEntry[]) => void,
  fallback: () => void) {
  // WebViews sharing the profile must read the latest list inside the same lock as the write.
  const append = () => {
    const items = [entry, ...readCommandHistory()].slice(0, historyLimit);
    try { localStorage.setItem(historyKey, JSON.stringify(items)); }
    catch { fallback(); return false; }
    update(items);
    return true;
  };
  if (navigator.locks) void navigator.locks.request(historyKey, async () => {
    try { await waitForHistoryRevision(); }
    catch { append(); return; }
    if (!append()) return;
    try {
      const revision = crypto.randomUUID();
      localStorage.setItem(revisionKey, revision);
      await historyRevision(revision);
    } catch { /* The history write already succeeded. */ }
  }).catch(fallback);
  else append();
}

// Topic matching follows the KSwitcher Files command history.
function keywords(command: string) {
  const [first = "", ...args] = command.trim().split(/\s+/);
  const tool = first.split(/[\\/]/).at(-1)?.replace(/\.exe$/, "");
  switch (tool) {
    case "ipconfig":
      if (args.includes("/flushdns")) return "network dns flush clear cache мережа очистити кеш сеть очистить кэш";
      if (args.includes("/release") || args.includes("/renew")) return "network DHCP address lease";
      return "network connectivity address мережа з’єднання адреса сеть подключение адрес";
    case "clear-dnsclientcache": return "network dns flush clear cache";
    case "resolvectl": return args.includes("flush-caches") ? "network dns flush clear cache" : "network dns";
    case "dhclient": return "network DHCP address lease";
    case "cd": case "chdir": case "set-location": case "pushd": case "popd":
      return "change working directory folder navigation";
    case "ls": case "dir": case "get-childitem": return "list files folders directory";
    case "nslookup": case "resolve-dnsname":
      return "network dns lookup query мережа запит сеть запрос";
    case "ping": case "tracert": case "traceroute": case "test-netconnection":
    case "netstat": case "curl": case "invoke-webrequest":
      return "network connectivity address мережа з’єднання адреса сеть подключение адрес";
    case "cls": case "clear": case "clear-host":
      return "terminal clear screen очистити екран консоль очистить экран";
    case "git":
      if (["checkout", "switch", "branch"].includes(args[0])) return "repository branch version control";
      return ["pull", "fetch", "update"].includes(args[0])
        ? "git version control repository update sync fetch pull оновити репозиторій синхронізація обновить репозиторий синхронизация"
        : "git version control repository репозиторій контроль версій репозиторий контроль версий";
    default: return "";
  }
}

export function commandHistoryGroups(history: CommandEntry[], query: string,
  dateLabel: (time: number | null) => string | null, unknownDate: string) {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const groups = [new Map<string, CommandEntry[]>(), new Map<string, CommandEntry[]>()];
  const seen = new Set<string>();
  for (const entry of history) {
    const { text, date } = entry;
    if (seen.has(text)) continue;
    seen.add(text);
    const day = date === null ? null : new Date(date);
    const label = dateLabel(timestampSeconds(date)) ?? unknownDate;
    const dateKey = day ? [day.getFullYear(), day.getMonth() + 1, day.getDate()]
      .map((number) => String(number).padStart(2, "0")).join("-") : "";
    const command = text.toLocaleLowerCase();
    const visible = `${command} ${label.toLocaleLowerCase()} ${dateKey}`;
    const containsAll = (value: string) => words.every((word) => value.includes(word));
    const rank = containsAll(visible) ? 0 : containsAll(visible + " " + keywords(command)) ? 1 : -1;
    if (rank === -1) continue;
    const group = groups[rank];
    const entries = group.get(label) ?? [];
    entries.push(entry);
    group.set(label, entries);
  }
  return groups.flatMap((group) => [...group].map(([date, commands]) => ({ date, commands })));
}
