import { useSyncExternalStore } from "react";

export type DiffOptions = {
  layout: "unified" | "side-by-side";
  connectors: boolean;
  whitespace: boolean;
  wrap: boolean;
  collapse: boolean;
};

export const diffLabels = {
  connectors: "Show change connectors", whitespace: "Show whitespace changes",
  wrap: "Wrap long lines", collapse: "Collapse unchanged sections",
} as const;

const prefix = "dirlume.compare-";
const defaults: DiffOptions = { layout: "side-by-side", connectors: true, whitespace: false, wrap: true, collapse: false };
const keys = Object.keys(defaults) as (keyof DiffOptions)[];
const listeners = new Set<() => void>();
let snapshot = defaults;

function read() {
  const next = { ...defaults };
  try {
    for (const key of keys) {
      const value = localStorage.getItem(prefix + key);
      if (key === "layout") next.layout = value === "unified" ? value : defaults.layout;
      else if (value !== null) next[key] = value === "true";
    }
  } catch { return snapshot; }
  if (keys.some(key => next[key] !== snapshot[key])) snapshot = next;
  return snapshot;
}

function changed(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(prefix)) {
    read();
    listeners.forEach(listener => listener());
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", changed);
  };
}

export function useDiffOptions() {
  return useSyncExternalStore(subscribe, () => listeners.size ? snapshot : read());
}

export function saveDiffOptions(patch: Partial<DiffOptions>) {
  for (const key of keys) {
    if (patch[key] === undefined) continue;
    try { localStorage.setItem(prefix + key, String(patch[key])); } catch { /* Keep in this window. */ }
  }
  snapshot = { ...snapshot, ...patch };
  listeners.forEach(listener => listener());
}
