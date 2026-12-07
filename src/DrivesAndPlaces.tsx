import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, Folder, HardDrive, X } from "lucide-react";
import { Button } from "./Button";
import { FileContextMenu } from "./FileContextMenu";
import { MenuEntry } from "./Menu";
import { windowsClient, type Place, type QuickLocation } from "./api";
import { folderShortcutKey, shortcutFromPlace, type FolderShortcut, type PlacesBar } from "./folderShortcuts";
import { t } from "./i18n";
import type { Side } from "./panes";

function visiblePlaceCount(bar: HTMLElement) {
  const widths = [...bar.querySelectorAll<HTMLElement>(":scope > [data-places-key]")]
    .map((button) => button.getBoundingClientRect().width);
  const overflow = [...bar.querySelectorAll<HTMLElement>("[data-place-overflow-size]")]
    .map((button) => button.getBoundingClientRect().width);
  const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
  const available = bar.getBoundingClientRect().width;
  let width = 0;
  let fit = 0;
  for (const [index, button] of widths.entries()) {
    width += button + (index ? gap : 0);
    const remaining = widths.length - index - 1;
    if (width > available) break;
    if (!remaining || width + gap + overflow[String(remaining).length - 1] <= available) fit = index + 1;
  }
  return fit;
}

export function DrivesAndPlaces({ side, place, locations, places, dropTarget, onOpenLocation, onOpenShortcut, onRemove, onReorder, onStartReorder }: {
  side: Side;
  place: Place | null;
  locations: QuickLocation[];
  places: PlacesBar;
  dropTarget: boolean;
  onOpenLocation: (location: QuickLocation) => void;
  onOpenShortcut: (shortcut: FolderShortcut) => void;
  onRemove: (shortcut: FolderShortcut | string) => void;
  onReorder: (order: string[]) => void;
  onStartReorder: (key: string, name: string, event: PointerEvent<HTMLButtonElement>) => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const overflowTrigger = useRef<HTMLButtonElement>(null);
  const [fit, setFit] = useState(0);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; focus: HTMLButtonElement; key: string; item: FolderShortcut | string }>();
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

  function openMenu(event: MouseEvent<HTMLButtonElement>, key: string, item: FolderShortcut | string, inOverflow = false) {
    event.preventDefault();
    const anchor = event.currentTarget;
    const bounds = anchor.getBoundingClientRect();
    setOverflowOpen(false);
    setMenu({ x: event.clientX || bounds.left, y: event.clientY || bounds.bottom,
      focus: (inOverflow ? overflowTrigger.current : anchor) ?? anchor, key, item });
  }

  const entries = new Map<string, {
    name: string; path: string; drive?: boolean; selected: boolean; item?: FolderShortcut | string; open: () => void;
  }>();
  for (const location of visible) {
    const key = location.userFolder ? `folder:${location.label}` : `drive:${location.path}`;
    entries.set(key, { name: t(location.label), path: location.path, drive: !location.userFolder,
      selected: !activeShortcut && location === currentLocation, item: location.userFolder ? location.label : undefined,
      open: () => onOpenLocation(location) });
  }
  for (const shortcut of places.shortcuts) {
    const key = folderShortcutKey(shortcut);
    entries.set(key, { name: shortcut.title, path: shortcut.remote ? `${shortcut.remote.name} · ${shortcut.path}` : shortcut.path,
      selected: key === currentKey, item: shortcut, open: () => onOpenShortcut(shortcut) });
  }
  const order = [...new Set([...places.order, ...entries.keys()])].filter((key) => entries.has(key));
  const orderKey = JSON.stringify(order);
  const remaining = order.length - Math.min(fit, order.length);

  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    const update = () => setFit(visiblePlaceCount(element));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const button of element.querySelectorAll(":scope > button")) observer.observe(button);
    return () => observer.disconnect();
  }, [orderKey]);
  useLayoutEffect(() => {
    if (!remaining) setOverflowOpen(false);
  }, [remaining]);

  function finishAction() {
    setMenu(undefined);
    requestAnimationFrame(() => {
      const target = menu?.focus;
      if (target?.isConnected && !target.inert) target.focus({ preventScroll: true });
      else bar.current?.querySelector<HTMLButtonElement>("button:not([inert])")?.focus({ preventScroll: true });
    });
  }

  function move(key: string, offset: number) {
    const index = order.indexOf(key);
    const next = [...order];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onReorder(next);
    finishAction();
  }

  const label = side === "left" ? "Drives and places for left pane" : "Drives and places for right pane";
  const menuIndex = menu ? order.indexOf(menu.key) : -1;

  return <nav ref={bar} className="drive-bar" data-places-drop={side} data-drop-active={dropTarget || undefined}
    data-help-topic="paneSources" aria-label={t(label)}>
    {order.map((key, index) => {
      const { name, path, drive, selected, item, open } = entries.get(key)!;
      const hidden = index >= fit;
      return <Button key={key} type="button" data-tooltip={path} data-places-key={key} data-place-hidden={hidden || undefined}
        inert={hidden} aria-pressed={selected} onClick={open}
        onPointerDown={item !== undefined ? (event) => onStartReorder(key, name, event) : undefined}
        onContextMenu={item !== undefined ? (event) => openMenu(event, key, item) : undefined}>
        {drive ? <HardDrive aria-hidden="true" /> : <Folder aria-hidden="true" />}<span dir="auto">{name}</span>
      </Button>;
    })}
    {order.length > 0 && Array.from({ length: String(order.length).length }, (_, index) =>
      <Button key={index} type="button" className="places-overflow-button" data-place-overflow-size="" data-place-hidden="true"
        inert>+{"0".repeat(index + 1)}</Button>)}
    {remaining > 0 && <Button ref={overflowTrigger} type="button" className="places-overflow-button"
      aria-label={t("More places ({0})", remaining)} aria-haspopup="menu" aria-expanded={overflowOpen}
      onClick={() => setOverflowOpen(!overflowOpen)} onKeyDown={(event) => {
        if (event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        setOverflowOpen(true);
      }}>+{remaining}</Button>}
    {!order.length && <span className="drive-bar-empty">{t("Drop a folder here")}</span>}
    {remaining > 0 && overflowOpen && overflowTrigger.current && <FileContextMenu x={0} y={0} anchor={overflowTrigger.current}
      label="More places" helpTopic="paneSources" onClose={() => setOverflowOpen(false)}
      onReturn={() => overflowTrigger.current?.focus({ preventScroll: true })}>
      {order.slice(fit).map((key) => {
        const { name, path, selected, drive, item, open } = entries.get(key)!;
        return <MenuEntry key={key} role="menuitemradio" checked={selected} tooltip={path}
          icon={drive ? <HardDrive /> : <Folder />} onClick={() => {
            setOverflowOpen(false);
            open();
          }} onContextMenu={item !== undefined ? (event) => openMenu(event, key, item, true) : undefined}>
          {name}
        </MenuEntry>;
      })}
    </FileContextMenu>}
    {menu && <FileContextMenu x={menu.x} y={menu.y} label="Folder button actions" helpTopic="paneSources"
      onClose={() => setMenu(undefined)} onReturn={() => menu.focus.focus({ preventScroll: true })}>
      <MenuEntry icon={<ArrowUp />} disabled={menuIndex <= 0} onClick={() => move(menu.key, -1)}>{t("Move earlier")}</MenuEntry>
      <MenuEntry icon={<ArrowDown />} disabled={menuIndex < 0 || menuIndex >= order.length - 1}
        onClick={() => move(menu.key, 1)}>{t("Move later")}</MenuEntry>
      <MenuEntry icon={<X />} onClick={() => {
        onRemove(menu.item);
        finishAction();
      }}>{t("Remove from bar")}</MenuEntry>
    </FileContextMenu>}
  </nav>;
}

export function placesReorderTarget(side: Side, key: string, x: number, y: number) {
  const bar = document.elementFromPoint(x, y)?.closest<HTMLElement>(`[data-places-drop="${side}"]`);
  if (!bar) return;
  const all = [...bar.querySelectorAll<HTMLButtonElement>(":scope > button[data-places-key]")];
  const items = all.filter((button) => !button.inert);
  const previous = items.findIndex((button) => button.dataset.placesKey === key);
  if (previous < 0) return;
  const others = items.filter((_, index) => index !== previous)
    .map((button) => ({ button, bounds: button.getBoundingClientRect() }));
  const next = others.findIndex(({ bounds }) => x < (bounds.left + bounds.right) / 2);
  const index = next < 0 ? others.length : next;
  if (index === previous) return;
  const order = all.filter((button) => button.dataset.placesKey !== key).map((button) => button.dataset.placesKey!);
  order.splice(index, 0, key);
  const following = others[index];
  const showBefore = following && following.bounds.left < bar.getBoundingClientRect().right;
  const marker = showBefore ? following.button : others[index - 1]?.button;
  if (marker) return { order, marker, edge: showBefore ? "before" : "after" };
}
