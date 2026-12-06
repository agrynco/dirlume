import { useRef, useState, type MouseEvent } from "react";
import { Folder, HardDrive, X } from "lucide-react";
import { Button } from "./Button";
import { FileContextMenu } from "./FileContextMenu";
import { MenuEntry } from "./Menu";
import { windowsClient, type Place, type QuickLocation } from "./api";
import { folderShortcutKey, shortcutFromPlace, type FolderShortcut, type PlacesBar } from "./folderShortcuts";
import { t } from "./i18n";
import type { Side } from "./panes";

export function DrivesAndPlaces({ side, place, locations, places, dropTarget, onOpenLocation, onOpenShortcut, onRemove }: {
  side: Side;
  place: Place | null;
  locations: QuickLocation[];
  places: PlacesBar;
  dropTarget: boolean;
  onOpenLocation: (location: QuickLocation) => void;
  onOpenShortcut: (shortcut: FolderShortcut) => void;
  onRemove: (shortcut: FolderShortcut | string) => void;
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

  return <nav ref={bar} className="drive-bar" data-places-drop={side} data-drop-active={dropTarget || undefined}
    data-help-topic="paneSources" aria-label={t(side === "left" ? "Drives and places for left pane" : "Drives and places for right pane")}>
    {visible.map((location) => <Button key={location.path} type="button" data-tooltip={location.path}
      aria-pressed={!activeShortcut && location === currentLocation} onClick={() => onOpenLocation(location)}
      onContextMenu={location.userFolder ? (event) => openMenu(event, location.label) : undefined}>
      {/^[a-z]:$/i.test(location.label) ? <HardDrive aria-hidden="true" /> : <Folder aria-hidden="true" />}{t(location.label)}
    </Button>)}
    {places.shortcuts.map((shortcut) => {
      const key = folderShortcutKey(shortcut);
      return <Button key={key} type="button" data-tooltip={shortcut.remote ? `${shortcut.remote.name} · ${shortcut.path}` : shortcut.path}
        aria-pressed={key === currentKey} onClick={() => onOpenShortcut(shortcut)} onContextMenu={(event) => openMenu(event, shortcut)}>
        <Folder aria-hidden="true" /><span dir="auto">{shortcut.title}</span>
      </Button>;
    })}
    {!visible.length && !places.shortcuts.length && <span className="drive-bar-empty">{t("Drop a folder here")}</span>}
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
