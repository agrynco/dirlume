import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Window as NativeWindow } from "@tauri-apps/api/window";
import { CopyX, Eye, FolderOpen, FolderTree, Maximize2, Minimize2, MoveLeft, MoveRight, PanelBottomClose, PanelLeftClose,
  PanelRightClose, PanelTopClose, Pencil, SquareArrowOutUpRight, SquareX, X } from "lucide-react";
import { documentPath, windowsClient, type NamedFile } from "./api";
import { Button } from "./Button";
import { ContextMenuAction, FileContextMenu } from "./FileContextMenu";
import { t } from "./i18n";
import { bindingMatches, eventShortcut, type Bindings } from "./preferences";
import { SplitDivider } from "./SplitDivider";
import { DocumentOwner, documentEditors } from "./documentOwner";
import { hasThemedWindowFrame, WindowControls, WindowTitleBar } from "./WindowControls";
import { WindowResizeMarker } from "./ResizeGrip";

type Tab = { id: number; file: NamedFile; editing: boolean; diagnosticLog?: true };
const tabTitle = (tab: Tab) => tab.diagnosticLog ? t("Log Viewer") : tab.file.name;
type Group = 0 | 1;
type Edge = "left" | "right" | "top" | "bottom";
type TabStrip = "workspace" | Group;
export type DocumentLayout = {
  locations: Record<number, Group>;
  selected: Partial<Record<Group, number>>;
  edge: Edge;
  size: number;
  maximized: Group | null;
  detached: number[];
  order?: number[];
};
type Drop = { group: Group; edge?: Edge };
type TabInsertion = { strip: TabStrip; tab: number; position: "before" | "after" };
type DropTarget = Drop | TabInsertion;
type Detached = { popup: Window; content: HTMLElement; heading: HTMLElement; frame?: HTMLElement; handle?: NativeWindow; dispose: () => void };
type Drag = { id: number; pointer: number; x: number; y: number; dragging: boolean; canceled?: boolean; sampling?: boolean };
const groups = [0, 1] as const;
const other = (group: Group): Group => group === 0 ? 1 : 0;
const splitLabels = { left: "Split Left", right: "Split Right", top: "Split Above", bottom: "Split Below" } as const;
const splitIcons = { left: PanelLeftClose, right: PanelRightClose, top: PanelTopClose, bottom: PanelBottomClose };

function documentTabLabels(tabs: readonly Tab[]) {
  const labels = tabs.map((tab) => {
    const path = documentPath(tab.file);
    const uri = /^[a-z][a-z\d+.-]*:\/\//i.test(path);
    const windows = windowsClient && tab.file.place.kind === "local" && !uri;
    const parts = path.split(windows ? /[\\/]/ : "/").slice(0, -1).filter(Boolean);
    const folders = uri ? parts.map((part) => {
      try { return decodeURIComponent(part); } catch { return part; }
    }) : parts;
    return { id: tab.id, title: tabTitle(tab), path, folders, separator: windows ? "\\" : "/" };
  });
  const folded = (text: string) => text.normalize("NFC").toLowerCase();
  return new Map(labels.map(({ id, title, path, folders, separator }) => {
    const duplicates = labels.filter((other) => other.path !== path && folded(other.title) === folded(title));
    const suffix = (size: number) => folded(folders.slice(-size).join("/"));
    let length = 1;
    while (length < folders.length && duplicates.some((other) =>
      folded(other.folders.slice(-length).join("/")) === suffix(length))) length++;
    const qualifier = duplicates.length ? folders.slice(-length).join(separator) || separator : undefined;
    return [id, { path, qualifier }] as const;
  }));
}

function getDropTarget(root: HTMLElement, x: number, y: number): Drop | undefined {
  for (const group of groups) {
    const panel = root.querySelector<HTMLElement>(`[data-document-group="${group}"]`);
    if (!panel || panel.hidden) continue;
    const bounds = panel.getBoundingClientRect();
    if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) continue;
    const tabs = panel.querySelector(".document-group-tabs")?.getBoundingClientRect();
    if (tabs && y < tabs.bottom) return { group };
    const left = (x - bounds.left) / bounds.width;
    const top = (y - bounds.top) / bounds.height;
    const edges: [Edge, number][] = [["left", left], ["right", 1 - left], ["top", top], ["bottom", 1 - top]];
    const [edge, distance] = edges.reduce((nearest, candidate) => candidate[1] < nearest[1] ? candidate : nearest);
    return distance < .22 ? { group, edge } : { group };
  }
}

function insertionAt(element: HTMLElement, strip: TabStrip, x: number, y: number, moving: number): TabInsertion | undefined {
  const bounds = element.getBoundingClientRect();
  if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return;
  let last: number | undefined;
  for (const tab of element.querySelectorAll<HTMLElement>("[data-document-order-id]")) {
    const id = Number(tab.dataset.documentOrderId);
    if (id === moving) continue;
    const rect = tab.getBoundingClientRect();
    if (rect.right <= bounds.left || rect.left >= bounds.right) continue;
    if (x < (rect.left + rect.right) / 2) return { strip, tab: id, position: "before" };
    last = id;
  }
  if (last !== undefined) return { strip, tab: last, position: "after" };
}

function mirrorAppearance(target: Document) {
  const source = document.documentElement;
  const copy = () => {
    for (const attribute of ["style", "data-theme", "data-look", "lang", "dir"]) {
      const value = source.getAttribute(attribute);
      if (value === null) target.documentElement.removeAttribute(attribute);
      else target.documentElement.setAttribute(attribute, value);
    }
  };
  const base = target.createElement("base");
  base.href = document.baseURI;
  target.head.append(base);
  for (const sheet of document.styleSheets) {
    try {
      const style = target.createElement("style");
      style.textContent = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
      target.head.append(style);
    } catch {
      // A stylesheet can be fetched from its origin even if its rules are hidden.
      if (sheet.href) {
        const link = target.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        target.head.append(link);
      }
    }
  }
  copy();
  const observer = new MutationObserver(copy);
  observer.observe(source, { attributes: true });
  return () => observer.disconnect();
}

async function openDetached(tab: Tab): Promise<Detached> {
  const url = "about:blank#dirlume-document-" + tab.id;
  const popup = window.open(url, "_blank", "popup,width=980,height=700");
  if (!popup) throw new Error("Document window did not open");
  const themed = hasThemedWindowFrame();
  for (let attempt = 0; attempt < 80; attempt++) {
    if (popup.closed) break;
    try {
      const target = popup.document;
      if (popup.location.href === url && target.body) {
        const handle = themed ? await NativeWindow.getByLabel(`document-${tab.id}`) : null;
        if (themed && !handle) throw new Error("Document window is initializing");
        const dispose = mirrorAppearance(target);
        target.title = tabTitle(tab) + " · Dirlume";
        const shell = target.createElement("main");
        shell.className = "detached-document";
        if (tab.diagnosticLog) shell.dataset.singleLog = "";
        const heading = target.createElement("nav");
        heading.className = "document-group-tabs document-bar";
        const content = target.createElement("div");
        content.className = "document-group-body";
        const frame = handle ? target.createElement("div") : undefined;
        if (frame) {
          shell.dataset.windowFrame = "";
          shell.append(frame);
        }
        shell.append(heading, content);
        target.body.replaceChildren(shell);
        return { popup, content, heading, frame, handle: handle ?? undefined, dispose };
      }
    } catch {
      // The native window can still be initializing.
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  if (isTauri()) await invoke("dismiss_document_window", { id: tab.id });
  else popup.close();
  throw new Error("Document window is unavailable");
}

function closeDetached(id: number, window: Detached) {
  window.dispose();
  if (isTauri()) void invoke("dismiss_document_window", { id }).catch(() => {});
  else window.popup.close();
}

export function DocumentTabSurface({ slot, owner, visible, foreground, id, captureRef, activate, children }: {
  slot: () => HTMLElement | null; owner?: Document; visible: boolean; foreground: boolean; id: number;
  captureRef: Map<number, () => void>; activate: () => void; children: ReactNode;
}) {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "document-tab-surface";
    element.dataset.documentId = String(id);
    return element;
  });
  const [mounted, setMounted] = useState(false);
  function capture() {
    const scroll = [...host.querySelectorAll<HTMLElement>("*")]
      .filter((node) => node.scrollTop || node.scrollLeft)
      .map((node) => ({ node, top: node.scrollTop, left: node.scrollLeft }));
    const editors = [...host.querySelectorAll<HTMLElement>(".cm-editor")].flatMap((element) => {
      const editor = documentEditors.get(element);
      return editor ? [{ editor, scroll: editor.scrollSnapshot() }] : [];
    });
    const active = host.ownerDocument.activeElement;
    return { scroll, editors, focus: host.contains(active) ? active as HTMLElement : undefined };
  }
  const saved = useRef<ReturnType<typeof capture> | undefined>(undefined);
  useLayoutEffect(() => {
    captureRef.set(id, () => {
      if (!host.hidden && host.getClientRects().length) saved.current = capture();
    });
    return () => { captureRef.delete(id); };
  }, [host, id, captureRef]);
  useLayoutEffect(() => {
    const destination = slot();
    const moving = destination && host.parentNode !== destination;
    const changedOwner = moving && destination.ownerDocument !== host.ownerDocument;
    const reveal = visible && host.hidden;
    if ((moving || !visible) && !saved.current && !host.hidden && host.getClientRects().length) saved.current = capture();
    host.hidden = !visible;
    if (moving) {
      destination.append(host);
      for (const element of host.querySelectorAll<HTMLElement>(".cm-editor")) documentEditors.get(element)?.setRoot(host.ownerDocument);
    }
    // Child layout effects can focus and measure their DOM only after the host is connected.
    if (!mounted && host.isConnected) setMounted(true);
    if (visible && saved.current) {
      const { scroll, editors, focus } = saved.current;
      saved.current = undefined;
      for (const { editor, scroll } of editors) if (editor.dom.isConnected) editor.dispatch({ effects: scroll });
      for (const { node, top, left } of scroll) { node.scrollTop = top; node.scrollLeft = left; }
      if (moving) {
        focus?.focus({ preventScroll: true });
        if (changedOwner && !focus) editors.find(({ editor }) => !editor.state.readOnly)?.editor.focus();
      }
    }
    if (reveal && foreground && !moving) host.querySelector<HTMLElement>(".text-window:not([hidden])")?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => () => host.remove(), [host]);
  if (!mounted) return null;
  return createPortal(<DocumentOwner.Provider value={owner ?? null}>
    <div className="document-tab-body"
      onFocusCapture={(event) => { if (host.contains(event.target)) activate(); }}
      onPointerDownCapture={(event) => { if (host.contains(event.target as Node)) activate(); }}>{children}</div>
  </DocumentOwner.Provider>, host);
}

export function useDocumentTabs(tabs: readonly Tab[], active: number | null, updateActive: (id: number | null) => void,
  shortcuts: Bindings, fail: () => void, dirty: ReadonlySet<number>, saved?: DocumentLayout) {
  const workspace = useRef<HTMLDivElement>(null);
  const tabScroll = useRef<HTMLDivElement>(null);
  const captureRef = useRef(new Map<number, () => void>()).current;
  const [locations, setLocations] = useState<Record<number, Group>>(() => Object.fromEntries(tabs.map(({ id }) =>
    [id, saved?.locations?.[id] === 1 ? 1 : 0])));
  const [selected, setSelected] = useState<Partial<Record<Group, number>>>(saved?.selected ?? {});
  const [edge, setEdge] = useState<Edge>(() => saved && Object.hasOwn(splitLabels, saved.edge) ? saved.edge : "right");
  const [size, setSize] = useState(() => saved && Number.isFinite(saved.size) ? Math.max(15, Math.min(85, saved.size)) : 50);
  const [maximized, setMaximized] = useState<Group | null>(saved?.maximized === 0 || saved?.maximized === 1 ? saved.maximized : null);
  const [detached, setDetached] = useState<Record<number, Detached>>({});
  const [order, setOrder] = useState<number[]>(() => Array.isArray(saved?.order) ? saved.order : []);
  const opening = useRef(new Set<number>());
  const liveTabs = useRef(tabs);
  liveTabs.current = tabs;
  const pendingClose = useRef(new Map<number, Detached>());
  const [preview, setPreview] = useState<DropTarget>();
  const drag = useRef<Drag | null>(null);
  const [menu, setMenu] = useState<{ tab: Tab; strip?: TabStrip; anchor: HTMLButtonElement; x: number; y: number }>();
  const [closing, setClosing] = useState<{ ids: readonly number[]; keepActive: boolean } | null>(null);
  const closeRequested = useRef<number | null>(null);
  const reorderedTabFocus = useRef<HTMLButtonElement | null>(null);
  const groupOf = (id: number): Group => locations[id] ?? 0;
  const ordered = useMemo(() => {
    const positions = new Map(order.map((id, index) => [id, index]));
    return [...tabs].sort((a, b) => (positions.get(a.id) ?? order.length) - (positions.get(b.id) ?? order.length));
  }, [order, tabs]);
  const local = ordered.filter(({ id }) => !detached[id]);
  const members = (group: Group) => local.filter(({ id }) => groupOf(id) === group);
  const split = groups.every((group) => members(group).length > 0);
  const workspaceTabs = split && active !== null ? ordered.filter(({ id }) => detached[id]) : ordered;
  const tabLabels = useMemo(() => documentTabLabels(tabs), [tabs]);
  const horizontal = edge === "left" || edge === "right";
  const reversed = edge === "left" || edge === "top";
  const captureLayout = () => { for (const capture of captureRef.values()) capture(); };

  useLayoutEffect(() => {
    const strip = tabScroll.current;
    if (!strip) return;
    const reveal = () => {
      const current = strip.querySelector<HTMLElement>("[data-active='true']");
      if (!current) return;
      const bounds = strip.getBoundingClientRect();
      const tab = current.getBoundingClientRect();
      if (tab.left < bounds.left) strip.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right) strip.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [active, split, tabs.length, order]);

  function select(id: number) {
    const child = detached[id];
    if (child) { child.popup.focus(); return; }
    if (active !== id) captureLayout();
    const group = groupOf(id);
    if (maximized !== null && group !== maximized) setMaximized(null);
    if (active !== id) updateActive(id);
    if (selected[group] !== id) setSelected((current) => ({ ...current, [group]: id }));
  }

  function register(id: number) {
    captureLayout();
    const group = active === null ? members(0).length || !members(1).length ? 0 : 1 : groupOf(active);
    setLocations((current) => ({ ...current, [id]: group }));
    setSelected((current) => ({ ...current, [group]: id }));
    updateActive(id);
  }

  function visible(group: Group) {
    if (!split && members(group).length === 0) return false;
    return !split || maximized === null || group === maximized;
  }

  function selectedTab(group: Group) {
    const list = members(group);
    return list.find(({ id }) => id === active)?.id ?? list.find(({ id }) => id === selected[group])?.id ?? list[0]?.id;
  }

  function mount(id: number) {
    return detached[id]?.content ?? workspace.current?.querySelector<HTMLElement>(`[data-document-slot="${groupOf(id)}"]`) ?? null;
  }

  function canSplit(id: number, group: Group) {
    const opposite = members(other(group));
    return members(group).some((tab) => tab.id !== id) && opposite.every((tab) => tab.id === id);
  }

  function move(id: number, target: Drop) {
    captureLayout();
    const child = detached[id];
    if (child) {
      pendingClose.current.set(id, child);
      setDetached((current) => Object.fromEntries(Object.entries(current).filter(([key]) => Number(key) !== id)));
    }
    const direction = target.edge && canSplit(id, target.group) ? target.edge : undefined;
    const group = direction ? other(target.group) : target.group;
    if (direction) {
      setEdge(group === 1 ? direction : ({ left: "right", right: "left", top: "bottom", bottom: "top" } as const)[direction]);
      setSize(50);
    }
    setMaximized(null);
    setLocations((current) => ({ ...current, [id]: group }));
    setSelected((current) => ({ ...current, [group]: id }));
    updateActive(id);
    if (child) window.focus();
  }

  function reattach(id: number) {
    move(id, { group: active === null ? 0 : groupOf(active) });
  }

  function reorder(id: number, { tab, position }: TabInsertion) {
    const next = ordered.map((item) => item.id).filter((item) => item !== id);
    const index = next.indexOf(tab);
    if (index < 0) return;
    next.splice(index + (position === "after" ? 1 : 0), 0, id);
    if (next.some((item, index) => item !== ordered[index].id)) setOrder(next);
  }

  useLayoutEffect(() => {
    if (!menu && reorderedTabFocus.current) {
      const tab = reorderedTabFocus.current;
      reorderedTabFocus.current = null;
      tab.focus({ preventScroll: true });
    }
    // Run after the tab surfaces have been adopted by their main-window slot.
    for (const [id, child] of pendingClose.current) {
      if (child.content.childElementCount === 0) {
        pendingClose.current.delete(id);
        closeDetached(id, child);
      }
    }
  });

  function remove(id: number) {
    captureLayout();
    const child = detached[id];
    if (child) {
      pendingClose.current.set(id, child);
      setDetached((current) => Object.fromEntries(Object.entries(current).filter(([key]) => Number(key) !== id)));
    }
    if (members(groupOf(id)).length === 1) setMaximized(null);
    return split ? (members(groupOf(id)).find((tab) => tab.id !== id) ?? members(other(groupOf(id)))[0])?.id : undefined;
  }

  function closeTabs(ids: readonly number[], keepActive = false) {
    if (ids.length && !closing) setClosing({ ids, keepActive });
  }

  function cancelClose(id: number) {
    if (closeRequested.current !== id) return;
    closeRequested.current = null;
    setClosing(null);
  }

  useLayoutEffect(() => {
    if (!closing) return;
    const id = closing.ids.find((id) => tabs.some((tab) => tab.id === id));
    if (id === undefined) {
      closeRequested.current = null;
      setClosing(null);
      if (closing.keepActive && document.activeElement === document.body) {
        const activeTab = tabScroll.current?.querySelector<HTMLButtonElement>('.document-strip-tab[data-active] > button[aria-pressed="true"]');
        const filesTab = tabScroll.current?.parentElement?.querySelector<HTMLButtonElement>(".document-files-tab");
        (activeTab ?? filesTab)?.focus({ preventScroll: true });
      }
      return;
    }
    if (closeRequested.current === id) return;
    if (!closing.keepActive && dirty.has(id) && !detached[id] && active !== id) {
      select(id);
      return;
    }
    const target = mount(id)?.querySelector(`[data-document-id="${id}"]`);
    const button = target?.querySelector<HTMLButtonElement>(".text-window:not([hidden]) [data-close-document]") ??
      target?.querySelector<HTMLButtonElement>("[data-close-document]");
    if (!button || button.disabled) {
      closeRequested.current = null;
      setClosing(null);
      return;
    }
    if (closing.keepActive && dirty.has(id)) detached[id]?.popup.focus();
    closeRequested.current = id;
    button.click();
  });

  function closeTab(id: number) {
    closeTabs([id]);
  }

  const requestClose = useEffectEvent(closeTab);

  useEffect(() => {
    if (!isTauri()) return;
    const registered = listen<number>("dirlume:close-document", ({ payload }) => requestClose(payload));
    return () => { void registered.then((dispose) => dispose(), () => {}); };
  }, []);

  async function detach(tab: Tab, focus = true) {
    if (detached[tab.id] || opening.current.has(tab.id)) return;
    opening.current.add(tab.id);
    try {
      const child = await openDetached(tab);
      if (!liveTabs.current.some(({ id }) => id === tab.id)) { closeDetached(tab.id, child); return; }
      captureLayout();
      setDetached((current) => ({ ...current, [tab.id]: child }));
      if (active === tab.id) updateActive((members(groupOf(tab.id)).find(({ id }) => id !== tab.id) ??
        members(other(groupOf(tab.id)))[0])?.id ?? null);
      if (members(groupOf(tab.id)).length === 1) setMaximized(null);
      if (focus) child.popup.focus();
    } catch { fail(); }
    finally { opening.current.delete(tab.id); }
  }

  const restoreDetached = useEffectEvent(() => {
    for (const id of Array.isArray(saved?.detached) ? saved.detached : []) {
      const tab = liveTabs.current.find((item) => item.id === id);
      if (tab) void detach(tab, false);
    }
  });
  useEffect(() => { restoreDetached(); }, []);

  function toggleMaximize(group: Group) {
    if (!split) return;
    captureLayout();
    setMaximized((current) => current === group ? null : group);
  }

  function mainPoint(event: PointerEvent<HTMLButtonElement>, child: Detached | undefined) {
    if (!child) return { x: event.clientX, y: event.clientY };
    return {
      x: event.screenX - window.screenX - (window.outerWidth - window.innerWidth) / 2,
      y: event.screenY - window.screenY - (window.outerHeight - window.innerHeight) + (window.outerWidth - window.innerWidth) / 2,
    };
  }

  function dropTarget({ x, y }: { x: number; y: number }, id: number, strip?: TabStrip): DropTarget | undefined {
    if (strip !== undefined) {
      const element = strip === "workspace" ? tabScroll.current
        : workspace.current?.querySelector<HTMLElement>(`[data-document-group="${strip}"] .document-group-tabs`);
      if (element) {
        const insertion = insertionAt(element, strip, x, y, id);
        if (insertion) return insertion;
      }
    }
    const target = workspace.current && getDropTarget(workspace.current, x, y);
    if (target) return target.edge && !canSplit(id, target.group) ? { group: target.group } : target;
    const bar = document.querySelector(".document-bar-row")?.getBoundingClientRect();
    if (bar && x >= bar.left && x < bar.right && y >= bar.top && y < bar.bottom) return { group: members(0).length ? 0 : 1 } as const;
    return undefined;
  }

  function previewDrop(event: PointerEvent<HTMLButtonElement>, current: Drag, child?: Detached, strip?: TabStrip) {
    if (!child || !isTauri()) { setPreview(dropTarget(mainPoint(event, child), current.id, strip)); return; }
    if (current.sampling) return;
    current.sampling = true;
    void invoke<[number, number]>("document_drop_position").then(([x, y]) => {
      if (drag.current === current && current.dragging && !current.canceled) setPreview(dropTarget({ x, y }, current.id));
    }, () => {}).finally(() => { current.sampling = false; });
  }

  function insertionMark(id: number, strip: TabStrip) {
    return preview && "strip" in preview && preview.strip === strip && preview.tab === id ? preview.position : undefined;
  }

  function tabButton(tab: Tab, compact = false, strip?: TabStrip) {
    const { id, file, editing } = tab;
    const child = detached[id];
    const sourceWindow = strip === undefined ? child : undefined;
    const title = tabTitle(tab);
    const { path, qualifier } = tabLabels.get(id)!;
    const label = tab.diagnosticLog ? title : t(editing ? "Edit {0}" : "View {0}", file.name);
    const openMenu = (anchor: HTMLButtonElement, x: number, y: number) => setMenu({ tab, strip, anchor, x, y });
    return <Button key={id} type="button" aria-label={qualifier ? `${label} (${qualifier})` : label}
      aria-pressed={compact ? child ? true : selectedTab(groupOf(id)) === id : active === id}
      data-document-order-id={typeof strip === "number" ? id : undefined}
      data-document-insert={typeof strip === "number" ? insertionMark(id, strip) : undefined}
      tooltip={path} data-tooltip-on-focus="true" onClick={() => {
        if (drag.current?.dragging) return;
        select(id);
      }} onDoubleClick={() => !child && toggleMaximize(groupOf(id))}
      onContextMenu={(event) => {
        if (child && strip !== undefined) return;
        event.preventDefault();
        openMenu(event.currentTarget, event.clientX, event.clientY);
      }} onKeyDown={(event) => {
        if (event.key === "Escape" && drag.current?.dragging) {
          drag.current.canceled = true;
          event.preventDefault();
          event.stopPropagation();
          setPreview(undefined);
          return;
        }
        if ((!child || strip === undefined) && (bindingMatches(shortcuts.documentTabMenu, eventShortcut(event)) || event.key === "ContextMenu")) {
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          openMenu(event.currentTarget, bounds.left, bounds.bottom);
        }
      }} onPointerDown={(event) => {
        if (event.button !== 0) return;
        drag.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={(event) => {
        const current = drag.current;
        if (!current || current.canceled || current.id !== id || current.pointer !== event.pointerId) return;
        if (!current.dragging && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 7) return;
        current.dragging = true;
        previewDrop(event, current, sourceWindow, strip);
      }} onPointerUp={(event) => {
        const current = drag.current;
        if (!current || current.id !== id || current.pointer !== event.pointerId) return;
        setPreview(undefined);
        if (current.dragging) {
          event.preventDefault();
          setTimeout(() => { if (drag.current === current) drag.current = null; }, 0);
          if (current.canceled) return;
          if (sourceWindow && isTauri()) {
            void invoke<[number, number]>("document_drop_position").then(([x, y]) => {
              const target = dropTarget({ x, y }, id);
              if (target && "group" in target) move(id, target);
              setPreview(undefined);
            }, fail);
          } else {
            const target = dropTarget(mainPoint(event, sourceWindow), id, strip);
            if (target && "strip" in target) reorder(id, target);
            else if (target) move(id, target);
            else if (!child && (event.clientX < 0 || event.clientX >= innerWidth || event.clientY < 0 || event.clientY >= innerHeight)) void detach(tab);
          }
        } else drag.current = null;
      }} onPointerCancel={() => {
        drag.current = null;
        setPreview(undefined);
      }}>
      {editing ? <Pencil /> : <Eye />}<span>{title}</span>
      {qualifier && <span className="document-tab-folder">{qualifier}</span>}
    </Button>;
  }

  const bar = (resize: ReactNode, showFiles: () => void) => <div className="document-bar-row" data-populated={tabs.length > 0 || undefined}>
    <nav className="document-bar document-workspace-tabs" aria-label={t("Open documents")} aria-hidden={!tabs.length}>
      {!!tabs.length && <>
        <Button type="button" className="document-files-tab" aria-pressed={active === null}
          onClick={() => { captureLayout(); showFiles(); }}><FolderTree /> {t("Files")}</Button>
        <div className="document-tab-scroll" ref={tabScroll}>
          {workspaceTabs.map((tab) =>
            <span className="document-strip-tab" data-active={active === tab.id || undefined} key={tab.id}
              data-document-order-id={tab.id} data-document-insert={insertionMark(tab.id, "workspace")}>
              <span className="document-tab-contour" aria-hidden="true">
                {(["start", "end"] as const).map((side) => <svg key={side} data-side={side} viewBox="0 0 14 32" preserveAspectRatio="none">
                  <path className="document-tab-contour-fill" d="M0 0 C7 0 5 31.5 14 31.5 V0 Z" />
                  <path className="document-tab-contour-stroke" d="M0 0.5 C7 0.5 5 31.5 14 31.5" vectorEffect="non-scaling-stroke" />
                </svg>)}
              </span>
              {tabButton(tab, false, "workspace")}
              <Button type="button" className="icon-button document-tab-close"
                aria-label={t("Close tab {0}", tabTitle(tab))} onClick={() => closeTabs([tab.id], true)}><X /></Button>
            </span>)}
        </div>
      </>}
    </nav>
    {resize}
  </div>;

  function render(children: ReactNode, showFile: (file: NamedFile) => (() => void) | undefined) {
    const splitView = split && maximized === null;
    const docking = preview && "group" in preview ? preview : undefined;
    const menuStrip = menu?.strip;
    const menuTabs = menuStrip === "workspace" ? workspaceTabs : menuStrip === undefined ? [] : members(menuStrip);
    const menuIndex = menuTabs.findIndex(({ id }) => id === menu?.tab.id);
    const menuChild = menu && detached[menu.tab.id];
    const windowTabs = menuChild && menu ? [menu.tab] : local;
    const reveal = menu ? showFile(menu.tab.file) : undefined;
    return <>
      <div className="document-workspace" ref={workspace} hidden={active === null}
        data-document-split={splitView ? horizontal ? "horizontal" : "vertical" : undefined}
        style={{ "--document-split": size + "%" } as CSSProperties}>
        {groups.map((group) => <section key={group} data-document-group={group}
          className="document-group" hidden={!visible(group)} data-document-preview={docking?.group === group ? docking.edge ?? "center" : undefined}
          style={{ gridArea: splitView ? (reversed ? group === 1 : group === 0) ? "first" : "second" : "single" }}>
          {split && <nav className="document-bar document-group-tabs" aria-label={t("Document group {0}", group + 1)}>
            {members(group).map((tab) => tabButton(tab, true, group))}
            <Button className="document-maximize-group" aria-label={t(maximized === group ? "Restore Group" : "Maximize Group")}
              onClick={() => toggleMaximize(group)}>{maximized === group ? <Minimize2 /> : <Maximize2 />}</Button>
          </nav>}
          <div className="document-group-body" data-document-slot={group} />
        </section>)}
        {splitView && <SplitDivider className="document-divider" label={t("Document group divider")} value={size} onResize={setSize}
          orientation={horizontal ? "vertical" : "horizontal"} />}
      </div>
      {children}
      {tabs.map((tab) => {
        const child = detached[tab.id];
        return child && <Fragment key={tab.id}>
          {child.frame && child.handle && createPortal(<>
            <WindowTitleBar title={tabTitle(tab)} handle={child.handle}><WindowControls handle={child.handle} /></WindowTitleBar>
            <WindowResizeMarker handle={child.handle} edges />
          </>, child.frame)}
          {!tab.diagnosticLog && createPortal(<>
            {tabButton(tab, true)}
            <Button onClick={() => reattach(tab.id)}>
              <MoveRight />{t("Move to Main Window")}
            </Button>
          </>, child.heading)}
        </Fragment>;
      })}
      {menu && <FileContextMenu x={menu.x} y={menu.y} label="Document tab actions" helpTopic="viewer" className="file-item-menu"
        container={menu.anchor.ownerDocument.body}
        onClose={() => setMenu(undefined)} onReturn={() => menu.anchor.focus()}>
        {!menuChild && menuStrip !== undefined && menuTabs.length > 1 && (["before", "after"] as const).map((position) => {
          const neighbor = menuTabs[menuIndex + (position === "before" ? -1 : 1)];
          const Icon = position === "before" ? MoveLeft : MoveRight;
          return <ContextMenuAction key={position} disabled={!neighbor} onClick={() => {
            reorderedTabFocus.current = menu.anchor;
            reorder(menu.tab.id, { strip: menuStrip, tab: neighbor.id, position });
            setMenu(undefined);
          }} icon={<Icon />}>{t(position === "before" ? "Move Tab Left" : "Move Tab Right")}</ContextMenuAction>;
        })}
        {!menuChild && (Object.keys(splitLabels) as Edge[]).map((edge) => {
          const Icon = splitIcons[edge];
          return <ContextMenuAction key={edge} disabled={!canSplit(menu.tab.id, groupOf(menu.tab.id))}
            onClick={() => { move(menu.tab.id, { group: groupOf(menu.tab.id), edge }); setMenu(undefined); }} icon={<Icon />}>
            {t(splitLabels[edge])}
          </ContextMenuAction>;
        })}
        {!menuChild && split && <ContextMenuAction onClick={() => { move(menu.tab.id, { group: other(groupOf(menu.tab.id)) }); setMenu(undefined); }} icon={<MoveRight />}>
          {t("Move to Other Group")}
        </ContextMenuAction>}
        {!menuChild && split && <ContextMenuAction icon={maximized === groupOf(menu.tab.id) ? <Minimize2 /> : <Maximize2 />}
          onClick={() => { toggleMaximize(groupOf(menu.tab.id)); setMenu(undefined); }}>
          {t(maximized === groupOf(menu.tab.id) ? "Restore Group" : "Maximize Group")}
        </ContextMenuAction>}
        {menuChild ? <ContextMenuAction onClick={() => { setMenu(undefined); move(menu.tab.id, { group: active === null ? 0 : groupOf(active) }); }} icon={<MoveRight />}>
          {t("Move to Main Window")}
        </ContextMenuAction> : <ContextMenuAction onClick={() => { setMenu(undefined); void detach(menu.tab); }} icon={<SquareArrowOutUpRight />}>
          {t("Move to New Window")}
        </ContextMenuAction>}
        <div role="separator" className="main-menu-separator" />
        {reveal && <ContextMenuAction onClick={() => { captureLayout(); setMenu(undefined); reveal(); }} icon={<FolderOpen />}>
          {t("Show in Files")}
        </ContextMenuAction>}
        <ContextMenuAction onClick={() => { setMenu(undefined); closeTab(menu.tab.id); }} icon={<X />}>{t("Close")}</ContextMenuAction>
        <ContextMenuAction onClick={() => { setMenu(undefined); closeTabs(windowTabs.map(({ id }) => id)); }} icon={<CopyX />}>
          {t("Close All")}
        </ContextMenuAction>
        <ContextMenuAction disabled={windowTabs.length <= 1} onClick={() => {
          setMenu(undefined);
          closeTabs(windowTabs.filter(({ id }) => id !== menu.tab.id).map(({ id }) => id));
        }} icon={<SquareX />}>{t("Close Others")}</ContextMenuAction>
      </FileContextMenu>}
    </>;
  }

  const layout = useMemo<DocumentLayout>(() => ({ locations, selected, edge, size, maximized, order: ordered.map(({ id }) => id),
    detached: Object.keys(detached).map(Number) }), [locations, selected, edge, size, maximized, ordered, detached]);
  return { register, select, remove, mount, render, bar, detached, reattach, captureRef, layout, cancelClose,
    local, isVisible: (id: number) => !!detached[id] || active !== null && visible(groupOf(id)) && selectedTab(groupOf(id)) === id };
}
