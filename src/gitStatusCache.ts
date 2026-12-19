import type { GitPaths } from "./gitPathStatus";

const ttl = 30_000;
const queue: (() => Promise<void>)[] = [];
let active = 0;

// Each child-status batch probes its worktrees serially in Rust.
export function scheduleGitCheck(job: () => Promise<void>) {
  queue.push(job);
  function drain() {
    if (active >= 4 || !queue.length) return;
    active++;
    void queue.shift()!().finally(() => { active--; drain(); });
  }
  drain();
}

export function worktreeKey(path: string) {
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll("\\", "/").toLowerCase() : path;
}

type Summary = { changed?: boolean; expires: number; pending?: boolean };
type Probe = (parent: string, names: string[]) => Promise<[string, boolean][]>;

export class RepositorySummaries {
  private cache = new Map<string, Summary>();
  private listeners = new Map<() => void, Map<string, string>>();

  subscribe(paths: Map<string, string>, listener: () => void) {
    this.listeners.set(listener, paths);
    return () => { this.listeners.delete(listener); this.trim(); };
  }

  // Keep displayed rows pinned. Evict oldest inactive entries first.
  private trim() {
    if (this.cache.size <= 4096) return;
    const visible = [...this.listeners.values()];
    for (const [key, item] of this.cache) {
      if (!item.pending && !visible.some(paths => paths.has(key))) this.cache.delete(key);
      if (this.cache.size <= 4096) break;
    }
  }

  invalidate(keys: string[]) {
    let dirty = false;
    for (const key of keys) {
      const old = this.cache.get(key);
      if (!old) continue;
      this.cache.set(key, { changed: old.changed, expires: 0 });
      dirty = true;
    }
    if (dirty) for (const notify of this.listeners.keys()) notify();
  }

  read(paths: Map<string, string>) {
    const roots = new Map<string, boolean>();
    for (const [key, name] of paths) {
      const changed = this.cache.get(key)?.changed;
      if (changed !== undefined) roots.set(name, changed);
    }
    return roots;
  }

  check(parent: string, paths: Map<string, string>, probe: Probe) {
    const now = Date.now();
    const missing: { key: string; name: string; record: Summary }[] = [];
    for (const [key, name] of paths) {
      const old = this.cache.get(key);
      if (old?.pending || (old && old.expires > now)) continue;
      const record: Summary = { changed: old?.changed, expires: 0, pending: true };
      this.cache.set(key, record);
      missing.push({ key, name, record });
    }
    for (let i = 0; i < missing.length; i += 12) {
      const batch = missing.slice(i, i + 12);
      scheduleGitCheck(async () => {
        const current = batch.filter(item => this.cache.get(item.key) === item.record);
        if (!current.length) return;
        const result = new Map(await probe(parent, current.map(item => item.name)).catch(() => [] as [string, boolean][]));
        let dirty = false;
        for (const { key, name, record } of current) {
          if (this.cache.get(key) !== record) continue;
          const changed = result.get(name);
          if (record.changed !== changed) dirty = true;
          this.cache.delete(key);
          this.cache.set(key, { changed, expires: Date.now() + ttl });
        }
        this.trim();
        if (dirty) for (const notify of this.listeners.keys()) notify();
      });
    }
  }
}

export const summaries = new RepositorySummaries();

export function invalidateWorktree(root: string) {
  summaries.invalidate([worktreeKey(root)]);
  details.invalidate(root);
}

type DetailRecord = {
  expires: number;
  pending?: boolean;
  result?: GitPaths;
  error?: string;
  listeners: Set<() => void>;
};

export class WorktreeDetails {
  private cache = new Map<string, DetailRecord>();

  invalidate(root: string) {
    const key = worktreeKey(root);
    const record = this.cache.get(key);
    if (!record) return;
    this.cache.set(key, { ...record, expires: 0, pending: false });
    for (const notify of record.listeners) notify();
  }

  watch(root: string, load: () => Promise<GitPaths>, render: (paths?: GitPaths, error?: string) => void) {
    const key = worktreeKey(root);
    const listeners = this.cache.get(key)?.listeners ?? new Set<() => void>();
    let previous: DetailRecord | undefined;
    const check = () => {
      const current = this.cache.get(key);
      if (current && (current.result || current.error) && current !== previous) {
        render(current.result, current.error);
        previous = current;
      }
      if (current && (current.pending || current.expires > Date.now())) return;
      const record: DetailRecord = { ...current, listeners, pending: true, expires: 0 };
      this.cache.delete(key);
      this.cache.set(key, record);
      scheduleGitCheck(async () => {
        if (this.cache.get(key) !== record) return;
        let result, error;
        try { result = await load(); } catch (failure) { error = String(failure); }
        if (this.cache.get(key) !== record) return;
        this.cache.set(key, { result, error, listeners, expires: Date.now() + ttl });
        for (const notify of listeners) notify();
        this.trim();
      });
    };
    listeners.add(check);
    check();
    const timer = setInterval(check, 1000);
    return () => { clearInterval(timer); listeners.delete(check); this.trim(); };
  }

  private trim() {
    if (this.cache.size <= 8) return;
    for (const [key, item] of this.cache) {
      if (!item.listeners.size && !item.pending) this.cache.delete(key);
      if (this.cache.size <= 8) break;
    }
  }
}

export const details = new WorktreeDetails();
