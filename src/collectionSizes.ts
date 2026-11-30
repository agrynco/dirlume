import { useEffect, useMemo, useState } from "react";
import type { Entry, FilePlace, TextPlace } from "./api";
import { collectionContents, collectionOriginalFolderKey, collectionOriginalFolderReader,
  type CollectionEntry, type CollectionReference } from "./collections";
import { childPlace, type PaneBackgroundSize } from "./panes";
import { scanSpace } from "./spaceScan";

type Size = Omit<PaneBackgroundSize, "name">;
export type CollectionSizeResource = Extract<TextPlace, { kind: "archive" | "ftp" | "server" | "ssh" }>;
type CloseResource = (place: CollectionSizeResource) => void;
type OriginalReader = ReturnType<typeof collectionOriginalFolderReader>;
type Job = { reference: CollectionReference; complete: (size: Size) => void };
type Run = { entries: readonly Entry[]; folders: boolean; done: boolean; sizes: Map<CollectionEntry, Size> };
const missing: Size = { bytes: 0, incomplete: true, unavailable: true };
const pending: Size = { bytes: 0, incomplete: true, pending: true };

async function measureOriginal(reference: CollectionReference, read: OriginalReader, signal: AbortSignal): Promise<Size> {
  const { place, entry } = await read(reference);
  if (signal.aborted) return missing;
  if (!entry.directory) return entry.size === null ? missing : { bytes: entry.size, incomplete: false };
  if (entry.link) return missing;
  let folder: FilePlace;
  if (place.kind === "googleDrive") {
    if (!entry.googleDrive) return missing;
    const { id, name } = entry.googleDrive;
    folder = { ...place, folders: [...place.folders, { id, name }] };
  } else {
    const child = childPlace(place, entry.name);
    if (child.kind === "smbRoot") return missing;
    folder = child;
  }
  let size = missing;
  await scanSpace(folder, signal, (result) => {
    if (result.phase === "scanning") return;
    const { logical: bytes, missingLogical, pending, partial, error } = result.root;
    const unavailable = missingLogical > 0 || !!error || result.phase === "error";
    size = { bytes, incomplete: partial || pending > 0 || unavailable || result.phase === "partial",
      unavailable: unavailable && bytes === 0 };
  });
  return size;
}

async function measureCollections(items: readonly CollectionEntry[], signal: AbortSignal, close: CloseResource,
  report: (item: CollectionEntry, size: Size) => void) {
  const groups = new Map<string, Job[]>();
  function add(reference: CollectionReference, complete: Job["complete"]) {
    const key = collectionOriginalFolderKey(reference);
    const job = { reference, complete };
    const group = groups.get(key);
    if (group) group.push(job);
    else groups.set(key, [job]);
  }
  for (const item of items) {
    if (item.kind === "reference") {
      add(item, (size) => report(item, size));
      continue;
    }
    const { references } = collectionContents(item.children);
    if (!references.length) {
      report(item, { bytes: 0, incomplete: false });
      continue;
    }
    let remaining = references.length;
    let bytes = 0;
    let incomplete = false;
    for (const { reference } of references) add(reference, (size) => {
      bytes += size.bytes;
      incomplete ||= size.incomplete;
      if (--remaining === 0) report(item, { bytes, incomplete, unavailable: incomplete && bytes === 0 });
    });
  }
  const queue = groups.values();
  async function worker() {
    for (const jobs of queue) {
      if (signal.aborted) return;
      const resources: CollectionSizeResource[] = [];
      const read = collectionOriginalFolderReader(jobs[0].reference, (place) => {
        if (place.kind === "archive" || place.kind === "ftp" || place.kind === "server" || place.kind === "ssh") resources.push(place);
      });
      try {
        for (const job of jobs) {
          if (signal.aborted) break;
          const size = await measureOriginal(job.reference, read, signal).catch(() => missing);
          if (!signal.aborted) job.complete(size);
        }
      } finally {
        resources.forEach(close);
      }
    }
  }
  // Bound both origin connections and concurrent folder scans. Each origin is listed once.
  await Promise.all(Array.from({ length: Math.min(3, groups.size) }, worker));
}

export function useCollectionSizes(entries: readonly Entry[] | undefined, folders: boolean, close: CloseResource) {
  const [run, setRun] = useState<Run>();
  useEffect(() => {
    if (!entries?.length) {
      setRun(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    // Read visible files before starting recursive measurements.
    const files = entries.flatMap(({ collection, directory }) => collection && !directory ? [collection] : []);
    const directories = folders ? entries.flatMap(({ collection, directory }) => collection && directory ? [collection] : []) : [];
    const items = [...files, ...directories];
    setRun((prior) => ({
      entries, folders, done: false,
      sizes: new Map(items.flatMap((item) => {
        const size = prior?.sizes.get(item);
        return size ? [[item, size]] : [];
      })),
    }));
    const updates = new Map<CollectionEntry, Size>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function flush(done: boolean) {
      clearTimeout(timer);
      timer = undefined;
      if (signal.aborted) return;
      const measured = Array.from(updates);
      updates.clear();
      setRun((current) => current && current.entries === entries && current.folders === folders ? {
        ...current, done, sizes: new Map([...current.sizes, ...measured]),
      } : current);
    }
    void measureCollections(items, signal, close, (item, size) => {
      updates.set(item, size);
      timer ??= setTimeout(() => flush(false), 50);
    }).finally(() => flush(true));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [entries, folders, close]);

  const sizes = useMemo(() => entries && new Map(entries.flatMap(({ name, collection, directory }) => {
    if (!collection || directory && !folders) return [];
    return [[name, { name, ...(run?.sizes.get(collection) ?? pending) }]];
  })), [entries, folders, run]);
  const scanning = !!(folders && entries?.some(({ directory }) => directory) &&
    (run?.entries !== entries || !run || run.folders !== folders || !run.done));
  return { sizes, scanning };
}
