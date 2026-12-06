import { useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Folder, HardDrive, X } from "lucide-react";
import { Button } from "./Button";
import { FileContextMenu } from "./FileContextMenu";
import { MenuEntry } from "./Menu";
import { windowsClient, type Place, type QuickLocation } from "./api";
import { folderShortcutKey, shortcutFromPlace, type FolderShortcut, type PlacesBar } from "./folderShortcuts";
import { t } from "./i18n";
import type { Side } from "./panes";

export function DrivesAndPlaces({ side, place, locations, places, dropTarget, onOpenLocation, onOpenShortcut, onRemove, onStartReorder }: {
  side: Side;
  place: Place | null;
  locations: QuickLocation[];
  places: PlacesBar;
  dropTarget: boolean;
  onOpenLocation: (location: QuickLocation) => void;
  onOpenShortcut: (shortcut: FolderShortcut) => void;
  onRemove: (shortcut: FolderShortcut | string) => void;
  onStartReorder: (key: string, name: string, event: PointerEvent<HTMLButtonElement>) => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; anchor: HTMLButtonElement; item: FolderShortcut | string }>();
  const visible = locations.filter((location) => !location.userFolder || !places.hidden.includes(location.label));
  const comparablePath = (value: string) => windowsClient ? value.replace(/[\\/]+$/, "").toLocaleLowerCase() : value.replace(/\/+$/, "");
  const folder = place?.kind === "local" ? comparablePath(place.path) : undefined;
  const currentLocation = folder === undefined ? undefined : visible.reduce<QuickLocation | undefined>((best, location) => {
    const base = comparablePath(location.path);
    const separator = windowsClient ? /[\\/]/ : /\//;
    const inside = folder === base || (folder.startsWith(base) &&
      (base === "" || base.endsWith(":") || separator.test(folder.charAt(base.length))));
    return inside && (!best || base.length > comparablePath(best.path).length) ? location : best;
  }, undefined);
  const current = shortcutFromPlace(place);
  const currentKey = current && folderShortcutKey(current);
  const activeShortcut = places.shortcuts.some((shortcut) => folderShortcutKey(shortcut) === currentKey);

  function openMenu(event: MouseEvent<HTMLButtonElement>, item: FolderShortcut | string) {
    event.preventDefault();
    const anchor = event.currentTarget;
    const bounds = anchor.getBoundingClientRect();
    setMenu({ x: event.clientX || bounds.left, y: event.clientY || bounds.bottom, anchor, item });
  }

  const buttons = new Map<string, ReactNode>();
  for (const location of visible) {
    const key = location.userFolder ? `folder:${location.label}` : `drive:${location.path}`;
    const name = t(location.label);
    buttons.set(key, <Button key={key} type="button" data-tooltip={location.path} data-places-key={key}
      aria-pressed={!activeShortcut && location === currentLocation} onClick={() => onOpenLocation(location)}
      onPointerDown={location.userFolder ? (event) => onStartReorder(key, name, event) : undefined}
      onContextMenu={location.userFolder ? (event) => openMenu(event, location.label) : undefined}>
      {/^[a-z]:$/i.test(location.label) ? <HardDrive aria-hidden="true" /> : <Folder aria-hidden="true" />}{name}
    </Button>);
  }
  for (const shortcut of places.shortcuts) {
    const key = folderShortcutKey(shortcut);
    buttons.set(key, <Button key={key} type="button" data-places-key={key}
      data-tooltip={shortcut.remote ? `${shortcut.remote.name} · ${shortcut.path}` : shortcut.path}
      aria-pressed={key === currentKey} onClick={() => onOpenShortcut(shortcut)}
      onPointerDown={(event) => onStartReorder(key, shortcut.title, event)} onContextMenu={(event) => openMenu(event, shortcut)}>
      <Folder aria-hidden="true" /><span dir="auto">{shortcut.title}</span>
    </Button>);
  }

  return <nav ref={bar} className="drive-bar" data-places-drop={side} data-drop-active={dropTarget || undefined}
    data-help-topic="paneSources" aria-label={t(side === "left" ? "Drives and places for left pane" : "Drives and places for right pane")}>
    {[...new Set([...places.order, ...buttons.keys()])].map((key) => buttons.get(key))}
    {!buttons.size && <span className="drive-bar-empty">{t("Drop a folder here")}</span>}
    {menu && <FileContextMenu x={menu.x} y={menu.y} label="Folder button actions" helpTopic="paneSources"
      onClose={() => setMenu(undefined)} onReturn={() => menu.anchor.focus()}>
      <MenuEntry icon={<X />} onClick={() => {
        setMenu(undefined);
        onRemove(menu.item);
        requestAnimationFrame(() => bar.current?.querySelector("button")?.focus());
      }}>{t("Remove from bar")}</MenuEntry>
    </FileContextMenu>}
  </nav>;
}

export function placesReorderTarget(side: Side, key: string, x: number, y: number) {
  const bar = document.elementFromPoint(x, y)?.closest<HTMLElement>(`[data-places-drop="${side}"]`);
  if (!bar) return;
  const items = [...bar.querySelectorAll<HTMLButtonElement>(":scope > button[data-places-key]")];
  const previous = items.findIndex((button) => button.dataset.placesKey === key);
  if (previous < 0) return;
  const others = items.filter((_, index) => index !== previous)
    .map((button) => ({ button, bounds: button.getBoundingClientRect() }));
  const next = others.findIndex(({ bounds }) => x < (bounds.left + bounds.right) / 2);
  const index = next < 0 ? others.length : next;
  if (index === previous) return;
  const order = others.map(({ button }) => button.dataset.placesKey!);
  order.splice(index, 0, key);
  const following = others[index];
  const showBefore = following && following.bounds.left < bar.getBoundingClientRect().right;
  const marker = showBefore ? following.button : others[index - 1]?.button;
  if (marker) return { order, marker, edge: showBefore ? "before" : "after" };
}
