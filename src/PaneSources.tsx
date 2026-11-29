import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, ChevronDown, ChevronLeft, ChevronRight, Cloud, Clock3, Folder, HardDrive, Info, LibraryBig, Monitor, Network, Server, TriangleAlert } from "lucide-react";
import { api, describeError, windowsClient, type ComputerDrive, type ConnectionSource, type QuickLocation, type SavedConnection } from "./api";
import { Button } from "./Button";
import { helpIsOpen } from "./contextHelp";
import { errorText, t } from "./i18n";
import { formatSize, type Side } from "./panes";
import { bindingMatches, driveSourceCommand, eventShortcut, showShortcut, type Bindings } from "./preferences";
import { readRemoteProfiles } from "./savedConnections";

type LanHost = { kind: "dirlume"; id: string; name: string; credential: string } |
  { kind: "group"; id: string; name: string; online: boolean } |
  { kind: "kswitcher"; id: string; name: string; online?: boolean };
type RemoteDrive = { host: LanHost; drive: string };
type LanComputer = { host: LanHost; drives?: ComputerDrive[]; error?: string };
export type PaneSource = QuickLocation | RemoteDrive | { profile: SavedConnection } | ConnectionSource | "processes" | "recent" | "collections";
type Submenu = "folders" | "remote";
const driveTypes = ["", "", "Removable", "Fixed", "Network", "Optical", "RAM disk"];
const minimumRowHeight = 28;
const focusableSource = "button:not(:disabled), [data-source-status]";

type SourceRow = { key: string; content: ReactNode };
type SourceBlock = { key: string; label?: string; rows: SourceRow[] };
type SourceSection = { label: string; blocks: SourceBlock[] };

function SourceStatus({ message, warning }: { message: string; warning?: boolean }) {
  return <span className={warning ? "source-status source-warning" : "source-status"}
    data-source-status role="img" tabIndex={0} aria-label={message} data-tooltip={message} data-tooltip-on-focus="true">
    {warning ? <TriangleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}
  </span>;
}

export function PaneSources({ side, overlay, open, initialRemote, locations, shortcuts, onToggle, onClose, onPick }: {
  side: Side;
  overlay?: boolean;
  open: boolean;
  initialRemote?: boolean;
  locations: readonly QuickLocation[];
  shortcuts: Bindings;
  onToggle: () => void;
  onClose: (restoreFocus: boolean) => void;
  onPick: (source: PaneSource) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const subpopup = useRef<HTMLDivElement>(null);
  const [computers, setComputers] = useState<LanComputer[]>([]);
  const [kswitcherError, setKSwitcherError] = useState("");
  const [saved, setSaved] = useState<ReturnType<typeof readRemoteProfiles>>([]);
  const [fingerprints, setFingerprints] = useState<Record<string, string>>({});
  const [metrics, setMetrics] = useState({ above: 0, below: 0, width: 320, row: minimumRowHeight, height: 0 });
  const [page, setPage] = useState(0);
  const [subpage, setSubpage] = useState(0);
  const [submenu, setSubmenu] = useState<Submenu | null>(null);
  const [focusParent, setFocusParent] = useState<Submenu | null>(null);
  const [narrow, setNarrow] = useState(false);
  const pageFocus = useRef<"first" | "last">("first");
  const dismiss = useEffectEvent(() => onClose(false));
  useLayoutEffect(() => {
    if (!open) return;
    setPage(0);
    setSubpage(0);
    setSubmenu(initialRemote ? "remote" : null);
    setFocusParent(null);
    pageFocus.current = "first";
    function measure() {
      const rect = box.current?.getBoundingClientRect();
      const menu = popup.current;
      if (!rect || !menu) return;
      const row = Math.max(minimumRowHeight, Math.ceil(parseFloat(getComputedStyle(menu).fontSize) * 1.5));
      const view = document.documentElement.clientHeight;
      const next = { above: rect.top - 11, below: view - rect.bottom - 11, width: Math.max(1, Math.min(350, rect.right - 6)), row, height: view };
      setMetrics((current) => current.above === next.above && current.below === next.below && current.width === next.width &&
        current.row === next.row && current.height === next.height ? current : next);
    }
    measure();
    const observer = new ResizeObserver(measure);
    if (box.current) observer.observe(box.current);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [open, overlay, initialRemote]);
  useEffect(() => {
    if (!open || submenu !== "remote") return;
    let current = true;
    const profiles = readRemoteProfiles();
    setSaved(profiles);
    setFingerprints({});
    const credentials = [...new Set(profiles.flatMap((profile) => profile.kind === "server" ? [profile.credential] : []))];
    if (credentials.length) void api.serverProfileFingerprints(credentials).then((values) => {
      if (current && values) setFingerprints(values);
    }).catch(() => {});
    const seen = new Set<string>();
    const hosts = profiles.flatMap((profile): LanHost[] => {
      if (profile.kind !== "server" || profile.lan !== true || seen.has(profile.credential)) return [];
      seen.add(profile.credential);
      return [{ kind: "dirlume", id: profile.id, name: profile.label, credential: profile.credential }];
    });
    setComputers(hosts.map((host) => ({ host })));
    setKSwitcherError("");
    async function load(host: LanHost) {
      let update: Pick<LanComputer, "drives" | "error">;
      try {
        const drives = host.kind === "dirlume" ? await api.listSavedComputerDrives(host.credential) :
          host.kind === "group" ? await api.listLanGroupDrives(host.id) :
            (await api.listKSwitcher("", host.id, "")).drives ?? [];
        update = { drives };
      } catch (error) {
        update = { error: describeError(error) };
      }
      if (current) setComputers((computers) => computers.map((item) => item.host === host ? { host, ...update } : item));
    }
    for (const host of hosts) void load(host);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let groupHosts = new Map<string, Extract<LanHost, { kind: "group" }>>();
    async function loadGroup() {
      try {
        const [group, paired] = await Promise.allSettled([api.lanGroupPeers(), api.lanPairedPeers()]);
        if (group.status === "rejected" && paired.status === "rejected") return;
        const peers = [group, paired].flatMap((result) => result.status === "fulfilled" ? result.value ?? [] : []);
        if (!current) return;
        const next = new Map<string, Extract<LanHost, { kind: "group" }>>();
        const updated: LanHost[] = [];
        for (const peer of peers ?? []) {
          const old = groupHosts.get(peer.id);
          const host = old?.online === peer.online && old.name === peer.name ? old : { ...peer, kind: "group" as const };
          next.set(host.id, host);
          if (host !== old && host.online) updated.push(host);
        }
        groupHosts = next;
        setComputers((computers) => {
          const existing = new Map(computers.filter(({ host }) => host.kind === "group").map((item) => [item.host, item]));
          return [...computers.filter(({ host }) => host.kind !== "group"),
            ...[...next.values()].map((host) => existing.get(host) ?? { host })];
        });
        for (const host of updated) void load(host);
      } catch {
        // Retry discovery while the sources menu is open.
      } finally {
        if (current) timer = setTimeout(() => void loadGroup(), 2_000);
      }
    }
    void loadGroup();
    if (windowsClient) void api.kswitcherPeers("").then(async (peers) => {
      if (!current) return;
      const paired = (peers ?? []).map((peer): LanHost => ({ kind: "kswitcher", ...peer }));
      setComputers((computers) => [...computers, ...paired.map((host) => ({ host }))]);
      for (const host of paired) {
        if (!current) break;
        if (host.kind === "kswitcher" && host.online !== false) await load(host);
      }
    }, (error: unknown) => {
      if (current) setKSwitcherError(describeError(error));
    });
    return () => { current = false; clearTimeout(timer); };
  }, [open, submenu]);
  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (!helpIsOpen() && event.target instanceof Node && !box.current?.contains(event.target)) dismiss();
    }
    window.addEventListener("pointerdown", closeOutside);
    return () => window.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  const sources = [
    { label: t("Processes"), bindings: shortcuts.processSources, Icon: Activity, value: "processes" },
    { label: "NetBox", bindings: shortcuts.netboxSources, Icon: Server, value: "netbox" },
    { label: "SMB", bindings: shortcuts.smbSources, Icon: Server, value: "smb" as const },
    { label: "Google Drive", bindings: shortcuts.googleDriveSources, Icon: Cloud, value: "googleDrive" },
  ] as const;
  const folders = locations.map((location) => {
    const command = driveSourceCommand(location);
    return { label: t(location.label), bindings: command ? shortcuts[command] : [], Icon: command ? HardDrive : Folder, value: location };
  });
  const userFolders = folders.filter(({ value }) => ["Home", "Desktop", "Documents", "Downloads"].includes(value.label));
  const pinned = folders.filter((folder) => !userFolders.includes(folder));
  const recent = { label: t("Recent"), bindings: [], Icon: Clock3, value: "recent" } as const;
  const collections = { label: t("Collections"), bindings: shortcuts.collectionsSources, Icon: LibraryBig, value: "collections" } as const;
  const remoteLabel = t("Remote computers");
  const foldersLabel = t("User folders");
  function sourceRow({ label, bindings, Icon, value }: (typeof sources)[number] | (typeof folders)[number] | typeof recent | typeof collections): SourceRow {
    const path = typeof value === "object" ? value.path : undefined;
    return { key: path ?? label, content: <Button tooltip={path} shortcut={showShortcut(bindings[0])} onClick={() => onPick(value)}>
      <Icon aria-hidden="true" /><span>{label}</span>{bindings.length > 0 && <kbd aria-hidden="true">{showShortcut(bindings[0])}</kbd>}
    </Button> };
  }

  function openSubmenu(kind: Submenu) {
    setSubpage(0);
    setFocusParent(null);
    pageFocus.current = "first";
    setSubmenu(kind);
    if (submenu === kind) subpopup.current?.querySelector<HTMLElement>(focusableSource)?.focus();
  }

  function closeSubmenu() {
    setFocusParent(submenu);
    setSubmenu(null);
  }

  function branch(kind: Submenu, label: string, bindings: readonly string[]) {
    const Icon = kind === "remote" ? Network : Folder;
    return { key: kind, content: <Button data-source-submenu={kind} className="source-submenu-trigger"
      aria-expanded={submenu === kind} shortcut={showShortcut(bindings[0])}
      onClick={() => submenu === kind ? closeSubmenu() : openSubmenu(kind)}>
      <Icon aria-hidden="true" /><span>{label}</span>
      {bindings.length > 0 && <kbd aria-hidden="true">{showShortcut(bindings[0])}</kbd>}
      <ChevronRight aria-hidden="true" />
    </Button> };
  }

  const local = t("This computer");
  const top: SourceSection[] = [
    { label: local, blocks: [{ key: "local", rows: [
      { key: "local-heading", content: <strong className="source-row-heading">{local}</strong> },
      ...(userFolders.length ? [branch("folders", foldersLabel, [])] : []),
      sourceRow(recent), ...pinned.map(sourceRow), sourceRow(collections),
    ] }] },
    { label: t("Sources"), blocks: [{ key: "sources", rows: [
      ...sources.slice(0, 3).map(sourceRow),
      branch("remote", remoteLabel, shortcuts.remoteSources),
      sourceRow(sources[3]),
    ] }] },
  ];

  const remote: SourceSection[] = [];
  const legacyRoutes = new Set<string>();
  const listedPeers = new Set(computers.filter(({ host }) => host.kind === "kswitcher").map(({ host }) => host.id));
  const kswitcherProfiles = new Set<string>();
  const kswitcherStatus = kswitcherError === "Authorize this executable in KSwitcher → Computers → Trusted clients."
    ? t("To browse KSwitcher computers, add Dirlume.exe under KSwitcher → Computers → Trusted clients.")
    : errorText(kswitcherError);
  for (const kind of ["dirlume", "kswitcher"] as const) {
    const hosts = computers.filter(({ host }) => {
      if (host.kind === "group") return kind === "dirlume";
      if (host.kind !== kind) return false;
      if (host.kind !== "dirlume") return true;
      const route = fingerprints[host.credential] ?? host.credential;
      if (legacyRoutes.has(route)) return false;
      legacyRoutes.add(route);
      return true;
    });
    const notice = kind === "kswitcher" ? kswitcherStatus : "";
    const profiles = kind === "kswitcher" ? saved.flatMap((profile): SourceRow[] => {
      if (profile.kind !== "kswitcher" || listedPeers.has(profile.peer) || kswitcherProfiles.has(profile.peer)) return [];
      kswitcherProfiles.add(profile.peer);
      return [{ key: profile.id, content: <Button onClick={() => onPick({ profile })}>
        <Monitor aria-hidden="true" /><span>{profile.label}</span>
      </Button> }];
    }) : [];
    if (!hosts.length && !notice && !profiles.length) continue;
    const label = t(kind === "dirlume" ? "Dirlume LAN" : "KSwitcher LAN");
    const heading = <strong className="source-row-heading"><span>{label}</span>{notice && <SourceStatus message={notice} warning />}</strong>;
    remote.push({ label, blocks: [
      { key: kind, rows: [{ key: "heading", content: heading }] },
      ...hosts.map(({ host, drives, error }): SourceBlock => {
        const offline = "online" in host && host.online === false;
        const status = offline ? t("Offline") : error ? errorText(error) : !drives ? t("Loading drives…") : !drives.length ? t("No drives.") : "";
        return { key: host.kind + host.id, label: host.name, rows: [
          { key: "computer", content: <div className="source-row-heading source-computer-name">
            <Monitor aria-hidden="true" /><span>{host.name}</span>
            {status && <SourceStatus message={status} warning={offline || !!error} />}
          </div> },
          ...(!status ? drives ?? [] : []).map(({ name, type, total, available }) => ({ key: name,
            content: <Button type="button" className="source-computer-drive" onClick={() => onPick({ host, drive: name })}>
              <HardDrive aria-hidden="true" /><span>{name}</span>
              {type != null && driveTypes[type] && <small>{t(driveTypes[type])}</small>}
              {total !== null && total > 0 && available !== null && <small>{t("{0} free of {1}", formatSize(available), formatSize(total))}</small>}
            </Button>,
          })),
        ] };
      }),
      ...(profiles.length ? [{ key: "kswitcher-profiles", rows: profiles }] : []),
    ] });
  }

  const savedRoutes = new Set(legacyRoutes);
  const servers = saved.flatMap((profile): SourceRow[] => {
    if (profile.kind !== "server" || profile.lan) return [];
    const route = fingerprints[profile.credential] ?? profile.credential;
    if (savedRoutes.has(route)) return [];
    savedRoutes.add(route);
    return [{ key: profile.id, content: <Button onClick={() => onPick({ profile })}>
      <Server aria-hidden="true" /><span>{profile.label}</span>
    </Button> }];
  });
  if (servers.length) {
    const label = t("Saved servers");
    remote.push({ label, blocks: [{ key: "saved", rows: [
      { key: "heading", content: <strong className="source-row-heading">{label}</strong> }, ...servers,
    ] }] });
  }
  if (!remote.length) remote.push({ label: t("Sources"), blocks: [{ key: "empty", rows: [{
    key: "empty", content: <span role="status" className="source-row-heading">{t("No remote computers available.")}</span>,
  }] }] });
  const submenuSections = submenu === "folders" ? [{ label: t("Folders"), blocks: [{ key: "folders", rows: userFolders.map(sourceRow) }] }] : remote;

  const topHeight = countRows(top) * metrics.row + 9 * (top.length - 1);
  const opensAbove = topHeight + 10 > metrics.below && metrics.above > metrics.below;
  const rootPage = sourcePage(top, page, opensAbove ? metrics.above : metrics.below, metrics.row);
  const childSections = narrow ? [{ label: t("Back"), blocks: [{ key: "back", rows: [{
    key: "back", content: <Button onClick={closeSubmenu}><ChevronLeft aria-hidden="true" />{t("Back")}</Button>,
  }] }] }, ...submenuSections] : submenuSections;
  const childPage = sourcePage(childSections, subpage, metrics.height - 12, metrics.row);

  useLayoutEffect(() => {
    if (!open || !submenu || !subpopup.current || !popup.current) return;
    const main = popup.current.getBoundingClientRect();
    const trigger = popup.current.querySelector<HTMLElement>('[data-source-submenu="' + submenu + '"]');
    const child = subpopup.current;
    const width = child.getBoundingClientRect().width;
    const fitsRight = main.right + width + 10 <= innerWidth;
    const fitsLeft = main.left >= width + 10;
    const stacked = !fitsRight && !fitsLeft;
    setNarrow(stacked);
    const x = fitsRight ? main.right + 4 : fitsLeft ? main.left - width - 4 : main.left;
    const y = trigger?.getBoundingClientRect().top ?? main.top;
    child.style.left = Math.max(4, Math.min(x, innerWidth - width - 4)) + "px";
    child.style.top = Math.max(4, Math.min(y, innerHeight - child.offsetHeight - 4)) + "px";
  }, [open, submenu, metrics, rootPage.current, childPage.current, childPage.rows, narrow]);

  useLayoutEffect(() => {
    if (!open) return;
    const root = submenu ? subpopup.current : popup.current;
    if (!root) return;
    const desired = focusParent && !submenu && root.querySelector<HTMLElement>('[data-source-submenu="' + focusParent + '"]');
    if (focusParent && !submenu && !desired) {
      const index = top.flatMap(({ blocks }) => blocks.flatMap(({ rows }) => rows)).findIndex(({ key }) => key === focusParent);
      if (index >= 0) setPage(Math.floor(index / rootPage.pageSize));
      return;
    }
    const rows = sourceControls(root);
    (desired || (pageFocus.current === "last" ? rows.at(-1) : rows[0]) || root).focus({ preventScroll: true });
  }, [open, submenu, rootPage.current, rootPage.pageSize, childPage.current, childPage.pageSize, focusParent, narrow]);

  useLayoutEffect(() => {
    const root = subpopup.current;
    if (open && submenu && root && document.activeElement === document.body && !helpIsOpen()) {
      (sourceControls(root)[0] ?? root).focus({ preventScroll: true });
    }
  }, [open, submenu, computers, saved, fingerprints]);

  function onKeys(event: React.KeyboardEvent<HTMLDivElement>, child: boolean) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const shortcut = eventShortcut(event);
    const selected = shortcut && [...pinned, ...sources, collections].find(({ bindings }) => bindingMatches(bindings, shortcut));
    const branch = (document.activeElement as HTMLElement | null)?.dataset.sourceSubmenu;
    const current = child ? childPage : rootPage;
    const change = child ? setSubpage : setPage;
    const step = (direction: number) => {
      pageFocus.current = direction < 0 ? "last" : "first";
      setFocusParent(null);
      change((current.current + direction + current.total) % current.total);
    };
    if (shortcut && bindingMatches(shortcuts.remoteSources, shortcut)) {
      openSubmenu("remote");
    } else if (selected) onPick(selected.value);
    else if (event.key === "Escape" || child && event.key === "ArrowLeft") {
      if (child) closeSubmenu(); else onClose(true);
    } else if (event.key === "ArrowRight" && (branch === "folders" || branch === "remote")) openSubmenu(branch);
    else if (event.key === "PageUp" || event.key === "PageDown") {
      if (current.total > 1) step(event.key === "PageUp" ? -1 : 1);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const rows = sourceControls(event.currentTarget);
      const index = rows.indexOf(document.activeElement as HTMLElement);
      const direction = event.key === "ArrowUp" ? -1 : 1;
      if (index >= 0 && !rows[index + direction] && current.total > 1) step(direction);
      else if (rows.length) {
        const next = index < 0 ? (direction > 0 ? 0 : rows.length - 1) : (index + direction + rows.length) % rows.length;
        rows[next]?.focus({ preventScroll: true });
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const style = { "--source-row-height": metrics.row + "px", minWidth: Math.min(180, metrics.width), maxWidth: metrics.width } as CSSProperties;
  return <div className="location-menu" data-overlay={overlay ? side : undefined} data-help-side={side} data-help-topic="paneSources" ref={box}>
    {!overlay && <Button className="icon-button location-trigger"
      aria-label={t(side === "left" ? "Locations for left pane" : "Locations for right pane")}
      aria-expanded={open} onClick={onToggle}><HardDrive /><ChevronDown /></Button>}
    {open && <div className="pane-source-surface" data-above={opensAbove || undefined}
      role="group" aria-label={t(side === "left" ? "Left pane sources" : "Right pane sources")}>
      <div className="location-popup pane-source-popup" ref={popup} tabIndex={-1}
        style={style} onKeyDown={(event) => onKeys(event, false)}>
        <SourcePage page={rootPage} onPage={(direction) => {
          pageFocus.current = direction < 0 ? "last" : "first";
          setFocusParent(null);
          setPage(rootPage.current + direction);
        }} />
      </div>
      {submenu && <div className="location-popup pane-source-popup pane-source-submenu" ref={subpopup}
        role="group" aria-label={submenu === "remote" ? remoteLabel : foldersLabel} tabIndex={-1} style={style}
        onKeyDown={(event) => onKeys(event, true)}>
        <SourcePage page={childPage} onPage={(direction) => {
          pageFocus.current = direction < 0 ? "last" : "first";
          setSubpage(childPage.current + direction);
        }} />
      </div>}
    </div>}
  </div>;
}

function sourceControls(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(focusableSource)].filter((element) => !element.closest(".source-pages"));
}

function countRows(sections: SourceSection[]) {
  return sections.reduce((count, { blocks }) => count + blocks.reduce((total, { rows }) => total + rows.length, 0), 0);
}

function sourcePage(sections: SourceSection[], page: number, height: number, rowHeight: number) {
  const rows = countRows(sections);
  const visible = Math.max(3, Math.floor((height - 10 - 9 * (sections.length - 1)) / rowHeight));
  const pageSize = rows > visible ? visible - 2 : visible;
  const total = Math.max(1, Math.ceil(rows / pageSize));
  const current = Math.min(page, total - 1);
  return { sections, current, total, pageSize, rows };
}

function SourcePage({ page, onPage }: { page: ReturnType<typeof sourcePage>; onPage: (direction: number) => void }) {
  const { sections, current, total, pageSize } = page;
  const start = current * pageSize;
  let seen = 0;
  let continued = "";
  const visibleSections = sections.map(({ label, blocks }) => {
    const children = blocks.map((block) => {
      const offset = Math.max(0, start - seen);
      const stop = Math.min(block.rows.length, start + pageSize - seen);
      if (current > 0 && seen <= start && seen + block.rows.length > start && (offset > 0 || block.key === "sources")) {
        continued = block.label ?? label;
      }
      seen += block.rows.length;
      if (stop <= offset) return null;
      const rows = block.rows.slice(offset, stop).map(({ key, content }) => <div className="source-picker-row" key={key}>{content}</div>);
      return <div key={block.key} role={block.label ? "group" : undefined} aria-label={block.label}>{rows}</div>;
    });
    return children.some(Boolean) && <div className="location-source-group" key={label} role="group" aria-label={label}>{children}</div>;
  });
  return <>
    {continued && <div className="source-picker-row"><strong className="source-row-heading">{continued}</strong></div>}
    {visibleSections}
    {total > 1 && <div className="source-pages">
      <Button className="icon-button" aria-label={t("Previous page")} disabled={current === 0} onClick={() => onPage(-1)}>
        <ChevronLeft aria-hidden="true" />
      </Button>
      <span aria-live="polite">{t("Page {0} of {1}", current + 1, total)}</span>
      <Button className="icon-button" aria-label={t("Next page")} disabled={current === total - 1} onClick={() => onPage(1)}>
        <ChevronRight aria-hidden="true" />
      </Button>
    </div>}
  </>;
}
