import { Fragment, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { BookOpen, Bug, CodeXml, Coffee, Package, Search, X, type LucideIcon } from "lucide-react";
import { Button } from "./Button";
import { MenuEntry, MenuSurface } from "./Menu";
import { helpIsOpen } from "./contextHelp";
import { Dialog } from "./Dialog";
import { api, describeError } from "./api";
import { errorText, t } from "./i18n";
import appIcon from "../src-tauri/icons/128x128.png";

export const donationUrl = "https://send.monobank.ua/jar/6ZninEa3R4";
const repositoryUrl = "https://github.com/agrynco/dirlume";
const licenseUrl = `${repositoryUrl}/blob/main/LICENSE`;
const creatorUrl = "https://hrynco.com/";
const aboutLinks = [
  { label: "Source code", href: repositoryUrl, Icon: CodeXml },
  { label: "Report an issue", href: `${repositoryUrl}/issues/new`, Icon: Bug },
  { label: "Releases", href: `${repositoryUrl}/releases`, Icon: Package },
];

export interface MenuAction {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  id?: string;
  checked?: boolean;
  checkbox?: boolean;
  translated?: boolean;
  Icon?: LucideIcon;
  section?: string;
  run: () => void;
}

type MenuItem = MenuAction | (Omit<MenuAction, "run"> & { items: MenuAction[] });
export type MenuGroup = { label: string; items: MenuItem[]; search?: { shortcut: string; actions?: MenuAction[] } };
export type MainMenuHandle = { open: () => void; search: () => void };

export function MainMenu({ groups, shortcut, ref, label = "Main menu", hiddenByDefault = false }: {
  groups: MenuGroup[];
  shortcut?: string;
  ref?: Ref<MainMenuHandle>;
  label?: string;
  hiddenByDefault?: boolean;
}) {
  const bar = useRef<HTMLElement>(null);
  const priorFocus = useRef<HTMLElement | null>(null);
  const [active, setActive] = useState(0);
  const [temporarilyVisible, setTemporarilyVisible] = useState(false);
  const visible = !hiddenByDefault || temporarilyVisible;
  const [expanded, setExpanded] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const [submenu, setSubmenu] = useState<{ item: number; cursor: number } | null>(null);
  const [query, setQuery] = useState("");
  const openGroup = expanded === null ? undefined : groups[expanded];
  const filterWords = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const visibleActions = openGroup?.search && filterWords.length
    ? (openGroup.search.actions ?? openGroup.items).filter(({ label, translated }) =>
        filterWords.every((word) => (translated ? label : t(label)).toLocaleLowerCase().includes(word)))
    : openGroup?.items ?? [];

  function close(restore: boolean) {
    setExpanded(null);
    setSubmenu(null);
    setTemporarilyVisible(false);
    if (restore) {
      if (priorFocus.current?.isConnected) priorFocus.current.focus({ preventScroll: true });
      else if (bar.current?.contains(document.activeElement) && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
  }

  function open(index: number, item = 0) {
    setActive(index);
    setExpanded(index);
    setCursor(groups[index].search ? -1 : item);
    setSubmenu(null);
    setQuery("");
  }

  useImperativeHandle(ref, () => ({
    open: () => {
      const focused = document.activeElement;
      if (expanded !== null || bar.current?.contains(focused)) {
        close(true);
      } else {
        priorFocus.current = focused instanceof HTMLElement ? focused : null;
        if (hiddenByDefault) setTemporarilyVisible(true);
        else bar.current?.querySelector<HTMLElement>(`[data-menu-group="${active}"]`)?.focus();
      }
    },
    search: () => {
      const index = groups.findIndex(({ search }) => search !== undefined);
      if (index < 0) return;
      if (expanded === index) { close(true); return; }
      const focused = document.activeElement;
      if (!bar.current?.contains(focused)) priorFocus.current = focused instanceof HTMLElement ? focused : null;
      if (hiddenByDefault) setTemporarilyVisible(true);
      open(index);
    },
  }), [active, expanded, groups, hiddenByDefault]);

  useLayoutEffect(() => {
    if (hiddenByDefault && visible) bar.current?.querySelector<HTMLElement>('[data-menu-group][tabindex="0"]')?.focus();
  }, [hiddenByDefault, visible]);

  useLayoutEffect(() => {
    if (expanded !== null) {
      const selector = submenu ? `[data-submenu-item="${submenu.cursor}"]` : cursor < 0
        ? ".main-menu-search input" : `[data-menu-item="${cursor}"]`;
      bar.current?.querySelector<HTMLElement>(selector)?.focus();
    }
  }, [expanded, cursor, submenu]);

  const cascading = submenu !== null && !!openGroup?.search?.actions;
  useLayoutEffect(() => {
    const menu = bar.current?.querySelector<HTMLElement>(".main-menu-dropdown");
    const view = menu?.ownerDocument.defaultView;
    if (!menu || !view) return;
    const place = () => {
      if (!cascading) menu.style.insetInlineStart = "0px";
      const bounds = menu.getBoundingClientRect();
      menu.style.maxHeight = `${Math.max(0, view.innerHeight - bounds.top - 8)}px`;
      if (!cascading) menu.style.insetInlineStart = `${Math.min(0, view.innerWidth - bounds.right - 8)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    view.addEventListener("resize", place);
    return () => { observer.disconnect(); view.removeEventListener("resize", place); };
  }, [expanded, cascading]);

  const submenuItem = submenu ? visibleActions[submenu.item] : undefined;
  const submenuIndex = submenu?.item;
  useLayoutEffect(() => {
    if (submenuIndex === undefined) return;
    const trigger = bar.current?.querySelector<HTMLElement>(`[data-menu-item="${submenuIndex}"]`);
    const popup = bar.current?.querySelector<HTMLElement>(".main-menu-submenu");
    const dropdown = trigger?.closest<HTMLElement>(".main-menu-dropdown");
    const group = popup?.parentElement;
    const view = popup?.ownerDocument.defaultView;
    if (!trigger || !popup || !dropdown || !group || !view) return;
    const place = () => {
      const parent = dropdown.getBoundingClientRect();
      const container = group.getBoundingClientRect();
      const height = popup.scrollHeight + popup.offsetHeight - popup.clientHeight;
      const top = Math.max(8, Math.min(trigger.getBoundingClientRect().top, view.innerHeight - height - 8));
      const width = popup.getBoundingClientRect().width;
      const edge = view.innerWidth - 8;
      const left = Math.max(8, Math.min(container.left, edge - parent.width));
      const right = edge - left - parent.width;
      const openRight = right >= width || (left - 8 < width && right >= left - 8);
      const alongside = openRight ? Math.min(left, edge - parent.width - width) : Math.max(left, 8 + width);
      const parentLeft = cascading ? alongside : parent.left;
      if (cascading) dropdown.style.insetInlineStart = `${parentLeft - container.left}px`;
      const side = openRight ? parentLeft + parent.width : parentLeft - width;
      popup.style.left = `${Math.max(8, Math.min(side, edge - width)) - container.left}px`;
      popup.style.top = `${top - container.top}px`;
      popup.style.maxHeight = `${Math.max(0, view.innerHeight - top - 8)}px`;
    };
    place();
    view.addEventListener("resize", place);
    dropdown.addEventListener("scroll", place);
    return () => {
      view.removeEventListener("resize", place);
      dropdown.removeEventListener("scroll", place);
    };
  }, [expanded, submenuIndex, cascading]);

  useEffect(() => {
    if (!visible || (!hiddenByDefault && expanded === null)) return;
    function outside(event: PointerEvent) {
      const group = event.target instanceof Element ? event.target.closest(".main-menu-group") : null;
      // The menubar stretches across the header. Only its controls and dropdowns are menu content.
      if (!helpIsOpen() && (!group || !bar.current?.contains(group))) close(false);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [expanded, hiddenByDefault, visible]);

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    const { key } = event;
    const inDropdown = (event.target as HTMLElement).closest('[role="menu"]') !== null;
    const moveCursor = (position: number, count: number) => key === "Home" ? 0 : key === "End" ? count - 1 :
      (position + count + (key === "ArrowUp" ? -1 : 1)) % count;
    const vertical = key === "ArrowUp" || key === "ArrowDown" || key === "Home" || key === "End";
    if (openGroup?.search && (event.target as HTMLElement).closest(".main-menu-search")) {
      if (event.nativeEvent.isComposing) return;
      if (key === "Escape") close(true);
      else if (key === "Enter") {
        const result = visibleActions.find((action): action is MenuAction => !action.disabled && "run" in action);
        if (result) { close(true); result.run(); }
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        if (visibleActions.length) setCursor(key === "ArrowUp" ? visibleActions.length - 1 : 0);
      } else return;
    } else if (key === "Escape" && hiddenByDefault && !openGroup?.search) {
      close(true);
    } else if (submenu && submenuItem && "items" in submenuItem) {
      if (key === "Escape" || key === "ArrowLeft") setSubmenu(null);
      else if (vertical) setSubmenu({ ...submenu, cursor: moveCursor(submenu.cursor, submenuItem.items.length) });
      else if (key === "Enter" || key === " ") { event.stopPropagation(); return; }
      else if (key !== "ArrowRight") return;
    } else if (key === "Escape") {
      close(true);
    } else if (key === "ArrowLeft" || key === "ArrowRight") {
      const selected = inDropdown ? visibleActions[cursor] : undefined;
      if (key === "ArrowRight" && selected && "items" in selected && !selected.disabled && selected.items.length) {
        setSubmenu({ item: cursor, cursor: 0 });
      } else {
        const index = (active + groups.length + (key === "ArrowRight" ? 1 : -1)) % groups.length;
        if (expanded !== null) open(index);
        else bar.current?.querySelector<HTMLElement>(`[data-menu-group="${index}"]`)?.focus();
      }
    } else if (vertical) {
      const count = inDropdown ? visibleActions.length : groups[active].items.length;
      const last = key === "ArrowUp" || key === "End";
      if (inDropdown && count) setCursor(moveCursor(cursor, count));
      else open(active, last ? count - 1 : 0);
    } else if (inDropdown && openGroup?.search && key.length === 1 && key !== " " && !(event.ctrlKey || event.metaKey || event.altKey)) {
      setQuery(query + key);
      setCursor(-1);
    } else if (inDropdown && (key === "Enter" || key === " ")) {
      event.stopPropagation();
      return;
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <nav ref={bar} className="main-menu" role="menubar" aria-label={t(label)} hidden={!visible}
      onFocusCapture={(event) => {
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !event.currentTarget.contains(from)) priorFocus.current = from;
      }}
      onBlur={(event) => { if (!helpIsOpen() && !event.currentTarget.contains(event.relatedTarget)) close(false); }}
      onKeyDown={keyDown}>
      <div className="main-menu-strip" role="none">{groups.map(({ label, search }, index) => {
        const shown = expanded === index;
        const actions = shown && visibleActions.map((action, item) => {
          const { label, shortcut, disabled, separatorBefore, checked, checkbox, id, Icon, translated } = action;
          const nested = "items" in action;
          return <Fragment key={id ?? label}>
            {action.section && action.section !== visibleActions[item - 1]?.section &&
              <div className="main-menu-section" role="presentation">{t(action.section)}</div>}
            {separatorBefore && <div className="main-menu-separator" role="separator" />}
            <MenuEntry role={checked === undefined ? "menuitem" : checkbox ? "menuitemcheckbox" : "menuitemradio"}
              checked={checked} icon={Icon && <Icon />} submenu={nested} tabIndex={-1} data-menu-item={item}
              aria-disabled={disabled || undefined} shortcut={shortcut} aria-haspopup={nested ? "menu" : undefined}
              aria-expanded={nested ? submenu?.item === item : undefined}
              onFocus={() => { setCursor(item); if (submenu && submenu.item !== item) setSubmenu(null); }}
              onClick={() => {
                if (disabled) return;
                if ("items" in action) {
                  if (action.items.length) setSubmenu(submenu?.item === item ? null : { item, cursor: 0 });
                } else {
                  close(true);
                  action.run();
                }
              }}>
              {translated ? label : t(label)}
            </MenuEntry>
          </Fragment>;
        });
        return <div key={label} className="main-menu-group" role="none">
          <Button type="button" role="menuitem" data-menu-group={index} tabIndex={active === index ? 0 : -1}
            shortcut={search?.shortcut ?? shortcut} aria-haspopup="menu" aria-expanded={shown} onFocus={() => setActive(index)}
            onClick={() => { if (shown) close(true); else open(index); }}>{t(label)}</Button>
          {shown && <MenuSurface className="main-menu-dropdown" data-searchable={!!search || undefined} role={search ? "presentation" : "menu"}
            data-cascading={cascading || undefined} data-tauri-drag-region="false" aria-label={search ? undefined : t(label)}>
            {search ? <>
              <label className="main-menu-search">
                <span className="menu-entry-icon" aria-hidden="true"><Search /></span>
                <input type="search" aria-label={t("Find a command")} placeholder={`${t("Find a command")}…`} value={query}
                  onChange={(event) => { setQuery(event.target.value); setCursor(-1); setSubmenu(null); }} />
                {search.shortcut && <kbd className="menu-entry-shortcut" aria-hidden="true">{search.shortcut}</kbd>}
              </label>
              {!visibleActions.length && <div className="main-menu-empty" role="status">{t("No matching commands.")}</div>}
              <MenuSurface className="main-menu-results" aria-label={t(label)}>{actions}</MenuSurface>
            </> : actions}
          </MenuSurface>}
          {shown && submenuItem && "items" in submenuItem && (
            <MenuSurface className="main-menu-dropdown main-menu-submenu" aria-label={t(submenuItem.label)}
              data-cascading={cascading || undefined} data-tauri-drag-region="false">
              {submenuItem.items.map(({ Icon, checked, checkbox, disabled, id, label, run, shortcut, translated }, item) => (
                <MenuEntry key={id ?? label} tabIndex={-1} data-submenu-item={item}
                  role={checked === undefined ? "menuitem" : checkbox ? "menuitemcheckbox" : "menuitemradio"}
                  icon={Icon && <Icon />} checked={checked} aria-disabled={disabled || undefined} shortcut={shortcut}
                  onFocus={() => setSubmenu((current) => current && current.cursor !== item ? { ...current, cursor: item } : current)}
                  onClick={() => {
                    if (disabled) return;
                    close(true);
                    run();
                  }}>{translated ? label : t(label)}</MenuEntry>
              ))}
            </MenuSurface>
          )}
        </div>;
      })}</div>
    </nav>
  );
}

export function DonationButton({ onClick }: { onClick: () => void }) {
  return <Button type="button" className="donation-button dialog-donation" onClick={onClick}>
    <Coffee aria-hidden="true" /><span>{t("Donate via monobank")}</span>
  </Button>;
}

export function InstalledVersion() {
  const [version, setVersion] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let open = true;
    void api.buildVersion().then(
      (value) => { if (open) setVersion(value); },
      (failure: unknown) => { if (open) setError(describeError(failure)); },
    );
    return () => { open = false; };
  }, []);
  return <>
    <dt>{t("Version")}</dt>
    <dd>{version ? <code>{version}</code> :
      error ? <p role="alert" className="dialog-error">{errorText(error)}</p> : <p role="status">{t("Reading version…")}</p>}</dd>
  </>;
}

export function AboutDialog({ onClose, onOpenGuide }: { onClose: () => void; onOpenGuide: () => void }) {
  const [linkError, setLinkError] = useState("");

  function openLink(href: string) {
    setLinkError("");
    void api.openWebLink(href).catch((failure: unknown) => setLinkError(describeError(failure)));
  }

  function aboutLink(href: string, label: string) {
    return <a href={href} onAuxClick={(event) => event.preventDefault()} onClick={(event) => {
      event.preventDefault();
      openLink(href);
    }}>{label}</a>;
  }

  return <Dialog title={t("About")} onClose={onClose} footer={<>
    <DonationButton onClick={() => openLink(donationUrl)} />
    <Button data-initial-focus type="button" onClick={onClose}><X aria-hidden="true" />{t("Close")}</Button>
  </>}>
    <div className="dialog-body about-body">
      <div className="about-identity">
        <img src={appIcon} width={52} height={52} alt="" />
        <div>
          <strong>Dirlume</strong>
          <p>{t("Two-pane desktop file manager")}</p>
        </div>
      </div>
      <dl className="about-details">
        <InstalledVersion />
        <dt>{t("Created by")}</dt>
        <dd>{aboutLink(creatorUrl, "Anatolii Hrynchuk")}</dd>
        <dt>{t("License")}</dt>
        <dd>{aboutLink(licenseUrl, "MIT")}</dd>
      </dl>
      <p className="about-stack">{t("Built with Rust, Tauri, React, and TypeScript.")}</p>
      <div className="about-actions">
        <Button type="button" onClick={onOpenGuide}><BookOpen aria-hidden="true" /><span>{t("User guide")}</span></Button>
        {aboutLinks.map(({ label, href, Icon }) => (
          <Button key={href} type="button" onClick={() => openLink(href)}>
            <Icon aria-hidden="true" /><span>{t(label)}</span>
          </Button>
        ))}
      </div>
      {linkError && <p role="alert" className="dialog-error">{errorText(linkError)}</p>}
    </div>
  </Dialog>;
}
