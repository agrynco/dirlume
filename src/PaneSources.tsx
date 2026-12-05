import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, ChevronDown, ChevronLeft, ChevronRight, Cloud, Clock3, Folder, FolderInput, HardDrive, Info, LibraryBig, Monitor, Network, Puzzle, RotateCw, Server, TriangleAlert } from "lucide-react";
import { api, describeError, extensionApi, type ComputerDrive, type ConnectionSource, type DiskSpace, type ExtensionChoice, type LanPeer, type QuickLocation, type SavedConnection } from "./api";
import { Button } from "./Button";
import { helpIsOpen } from "./contextHelp";
import { errorText, locale, t } from "./i18n";
import { formatSize, type Side } from "./panes";
import { bindingMatches, driveSourceCommand, eventShortcut, showShortcut, type Bindings } from "./preferences";
import { readRemoteProfiles } from "./savedConnections";

type RemoteDrive = { host: LanPeer; drive: string };
type LanComputer = { host: LanPeer; drives?: ComputerDrive[]; error?: string; reconnecting?: boolean };
export type PaneSource = QuickLocation | RemoteDrive | { profile: SavedConnection } | { extension: ExtensionChoice } | ConnectionSource |
  "processes" | "recent" | "collections" | "otherPane" | "otherPanePath";
type Submenu = "folders" | "remote" | "extensions";
const minimumRowHeight = 28;
const focusableSource = "button:not(:disabled), [data-source-status]";

type SourceRow = { key: string; content: ReactNode; heading?: boolean; category?: string };
type SourceBlock = { key: string; label?: string; rows: SourceRow[] };
type SourceSection = { label: string; blocks: SourceBlock[]; heading?: boolean };

function SourceCells({ name, icon, free, total, keyLabel, submenu }: {
  name: string;
  icon: ReactNode;
  free?: string;
  total?: string;
  keyLabel?: string;
  submenu?: boolean;
}) {
  return <>
    <span className="source-name">{icon}<span>{name}</span></span>
    <span className="source-size" aria-hidden="true">{free}</span>
    <span className="source-size" aria-hidden="true">{total}</span>
    {keyLabel && <kbd aria-hidden="true">{keyLabel}</kbd>}
    {submenu && <ChevronRight className="source-chevron" aria-hidden="true" />}
  </>;
}

function sourceSizes(space?: { available: number | null; total: number | null }) {
  const free = space?.available == null ? undefined : formatSize(space.available);
  const total = space?.total == null ? undefined : formatSize(space.total);
  const description = [free && t("Free space") + " " + free, total && t("Total space") + " " + total].filter(Boolean).join(", ");
  return { free, total, description: description || undefined };
}

function isRemoteUserFolder(drive: ComputerDrive) {
  // Older hosts shared these four labels before the protocol carried the source type.
  return drive.userFolder ?? ["Home", "Desktop", "Documents", "Downloads"].includes(drive.name);
}

function SourceStatus({ message, warning }: { message: string; warning?: boolean }) {
  return <span className={warning ? "source-status source-warning" : "source-status"}
    data-source-status role="img" tabIndex={0} aria-label={message} data-tooltip={message} data-tooltip-on-focus="true">
    {warning ? <TriangleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}
  </span>;
}

export function PaneSources({ side, overlay, open, initialRemote, locations, userFolders, otherPaneLocation, otherPanePath, shortcuts, onToggle, onClose, onPick }: {
  side: Side;
  overlay?: boolean;
  open: boolean;
  initialRemote?: boolean;
  locations: readonly QuickLocation[];
  userFolders?: readonly QuickLocation[];
  otherPaneLocation?: string;
  otherPanePath?: string;
  shortcuts: Bindings;
  onToggle: () => void;
  onClose: (restoreFocus: boolean) => void;
  onPick: (source: PaneSource) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const subpopup = useRef<HTMLDivElement>(null);
  const [computers, setComputers] = useState<LanComputer[]>([]);
  const reconnectComputer = useRef<(host: LanPeer) => void>(undefined);
  const [saved, setSaved] = useState<ReturnType<typeof readRemoteProfiles>>([]);
  const [fingerprints, setFingerprints] = useState<Record<string, string>>({});
  const [capacities, setCapacities] = useState<Map<string, DiskSpace>>(new Map());
  const [metrics, setMetrics] = useState({ above: 0, below: 0, row: minimumRowHeight, height: 0, shift: 0 });
  const [page, setPage] = useState(0);
  const [subpage, setSubpage] = useState(0);
  const [submenu, setSubmenu] = useState<Submenu | null>(null);
  const [focusParent, setFocusParent] = useState<Submenu | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [extensions, setExtensions] = useState<Awaited<ReturnType<typeof extensionApi.catalog>> | null>(null);
  const [extensionError, setExtensionError] = useState("");
  const pageFocus = useRef<"first" | "last">("first");
  const dismiss = useEffectEvent(() => onClose(false));
  useEffect(() => {
    if (!open || submenu !== "extensions") return;
    let current = true;
    void extensionApi.catalog().then((catalog) => {
      if (current) { setExtensions(catalog); setExtensionError(""); }
    }, (error: unknown) => {
      if (current) setExtensionError(describeError(error));
    });
    return () => { current = false; };
  }, [open, submenu]);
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
      const { clientHeight: height, clientWidth: width } = document.documentElement;
      const shift = Math.max(menu.offsetWidth + 4, Math.min(rect.right, width - 4)) - rect.right;
      const next = { above: rect.top - 11, below: height - rect.bottom - 11, row, height, shift };
      setMetrics((current) => current.above === next.above && current.below === next.below &&
        current.row === next.row && current.height === next.height && current.shift === next.shift ? current : next);
    }
    measure();
    const observer = new ResizeObserver(measure);
    if (box.current) observer.observe(box.current);
    if (popup.current) observer.observe(popup.current);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [open, overlay, initialRemote]);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setCapacities(new Map());
    for (const path of new Set([...locations.filter((location) => !location.userFolder), ...(userFolders ?? [])].map(({ path }) => path))) {
      void api.diskSpace(path).then((capacity) => {
        if (current && capacity) setCapacities((old) => new Map(old).set(path, capacity));
      }).catch(() => {
        // Sources remain available when capacity cannot be read.
      });
    }
    return () => { current = false; };
  }, [open, locations, userFolders]);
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
    setComputers([]);
    const requests = new Map<string, { reconnect: boolean }>();
    async function load(host: LanPeer, reconnect = false) {
      const request = { reconnect };
      if (requests.get(host.id)?.reconnect) return;
      requests.set(host.id, request);
      if (reconnect) setComputers((items) => items.map((item) => item.host.id === host.id ? { ...item, reconnecting: true } : item));
      let update: Pick<LanComputer, "drives" | "error">;
      try {
        const drives = await api.listLanGroupDrives(host.id, reconnect);
        update = { drives };
      } catch (error) {
        update = { error: describeError(error) };
      }
      if (!current || requests.get(host.id) !== request) return;
      requests.delete(host.id);
      setComputers((items) => items.map((item) => {
        if (item.host.id !== host.id || !reconnect && item.host !== host) return item;
        return { host: reconnect && update.drives ? { ...item.host, online: true } : item.host, ...update };
      }));
    }
    reconnectComputer.current = (host) => { void load(host, true); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let knownPeers = new Map<string, LanPeer>();
    async function loadGroup() {
      try {
        const [group, paired] = await Promise.allSettled([api.lanGroupPeers(), api.lanPairedPeers()]);
        if (group.status === "rejected" && paired.status === "rejected") return;
        const peers = [group, paired].flatMap((result) => result.status === "fulfilled" ? result.value ?? [] : []);
        if (!current) return;
        const next = new Map<string, LanPeer>();
        const updated: LanPeer[] = [];
        for (const peer of peers) {
          const old = knownPeers.get(peer.id);
          const host = old?.online === peer.online && old.name === peer.name ? old : peer;
          next.set(host.id, host);
          if (host !== old && host.online) updated.push(host);
        }
        knownPeers = next;
        setComputers((computers) => {
          const existing = new Map(computers.map((item) => [item.host.id, item]));
          return [...next.values()].map((host) => {
            const item = existing.get(host.id);
            // Keep a manual attempt intact when the peer first appears online again.
            return item && (item.host === host || item.reconnecting || item.host.online === host.online) ? { ...item, host } : { host };
          });
        });
        for (const host of updated) void load(host);
      } catch {
        // Retry discovery while the sources menu is open.
      } finally {
        if (current) timer = setTimeout(() => void loadGroup(), 2_000);
      }
    }
    void loadGroup();
    return () => { current = false; reconnectComputer.current = undefined; clearTimeout(timer); };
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
  function locationRow(location: QuickLocation) {
    const command = driveSourceCommand(location);
    return { label: t(location.label), bindings: command ? shortcuts[command] : [], Icon: location.userFolder ? Folder : HardDrive, value: location };
  }
  const pinned = locations.filter((location) => !location.userFolder).map(locationRow);
  const recent = { label: t("Recent"), bindings: [], Icon: Clock3, value: "recent" } as const;
  const collections = { label: t("Collections"), bindings: shortcuts.collectionsSources, Icon: LibraryBig, value: "collections" } as const;
  const remoteLabel = t("Remote computers");
  const foldersLabel = t("User folders");
  function sourceRow({ label, bindings, Icon, value }: (typeof sources)[number] | ReturnType<typeof locationRow> | typeof recent | typeof collections): SourceRow {
    const path = typeof value === "object" ? value.path : undefined;
    const sizes = sourceSizes(path ? capacities.get(path) : undefined);
    const keyLabel = showShortcut(bindings[0]);
    return { key: path ?? label, content: <Button className="source-action" aria-label={label} aria-description={sizes.description}
      tooltip={path} shortcut={keyLabel} onClick={() => onPick(value)}>
      <SourceCells name={label} icon={<Icon aria-hidden="true" />} free={sizes.free} total={sizes.total} keyLabel={keyLabel} />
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
    const Icon = kind === "remote" ? Network : kind === "extensions" ? Puzzle : Folder;
    const keyLabel = showShortcut(bindings[0]);
    return { key: kind, content: <Button data-source-submenu={kind} className="source-action"
      aria-expanded={submenu === kind} shortcut={keyLabel}
      onClick={() => submenu === kind ? closeSubmenu() : openSubmenu(kind)}>
      <SourceCells name={label} icon={<Icon aria-hidden="true" />} keyLabel={keyLabel} submenu />
    </Button> };
  }

  const [processes, netbox, smb, drive] = sources;
  const otherPaneLabel = t("Other pane location");
  function otherPaneRow(source: "otherPane" | "otherPanePath", label: string, target: string): SourceRow {
    const Icon = source === "otherPanePath" ? FolderInput : Folder;
    return { key: source, content:
      <Button className="source-action" aria-description={target} tooltip={target} onClick={() => onPick(source)}>
        <SourceCells name={label} icon={<Icon aria-hidden="true" />} />
      </Button>,
    };
  }
  const otherPaneRows = [
    ...(otherPaneLocation ? [otherPaneRow("otherPane", otherPaneLabel, otherPaneLocation)] : []),
    ...(otherPanePath ? [otherPaneRow("otherPanePath", t("Other pane path on this connection"), otherPanePath)] : []),
  ];
  const top: SourceSection[] = [
    ...(pinned.length ? [{ label: t("Local drives"), heading: true, blocks: [{ key: "drives", rows: pinned.map(sourceRow) }] }] : []),
    ...(otherPaneRows.length ? [{ label: otherPaneLabel, blocks: [{ key: "otherPane", rows: otherPaneRows }] }] : []),
    { label: t("Local places"), heading: true, blocks: [{ key: "places", rows: [
      ...(userFolders?.length ? [branch("folders", foldersLabel, [])] : []), sourceRow(recent), sourceRow(collections),
    ] }] },
    { label: t("Connections"), heading: true, blocks: [{ key: "connections", rows: [
      sourceRow(netbox), sourceRow(smb), branch("remote", remoteLabel, shortcuts.remoteSources), sourceRow(drive),
    ] }] },
    { label: t("Tools"), heading: true, blocks: [{ key: "tools", rows: [
      sourceRow(processes), branch("extensions", t("Extensions"), []),
    ] }] },
  ];

  const remote: SourceSection[] = [];
  if (computers.length) {
    const label = t("Dirlume LAN");
    remote.push({ label, blocks: [
      { key: "dirlume", rows: [{ key: "heading", content: <strong className="source-row-heading">{label}</strong> }] },
      ...computers.map(({ host, drives, error, reconnecting }): SourceBlock => {
        const offline = !host.online;
        const status = reconnecting ? t("Reconnecting…") : error ? errorText(error) : offline ? t("Offline") :
          !drives ? t("Loading drives…") : !drives.length ? t("No drives.") : "";
        const reconnectLabel = t("Reconnect to {0}", host.name);
        const entries = status ? [] : drives ?? [];
        function computerRows(userFolder: boolean): SourceRow[] {
          const items = entries.filter((drive) => isRemoteUserFolder(drive) === userFolder);
          if (!items.length) return [];
          const category = t(userFolder ? "User folders" : "Remote drives");
          const Icon = userFolder ? Folder : HardDrive;
          return [{ key: userFolder ? "heading-user-folders" : "heading-remote-drives", heading: true,
            content: <strong className="source-row-heading source-subheading">{category}</strong> },
            ...items.map((drive) => {
              const sizes = sourceSizes(userFolder ? undefined : drive);
              return { key: drive.name, category, content: <Button type="button" className="source-action source-computer-drive"
                data-user-folder={userFolder || undefined} aria-label={drive.name} aria-description={sizes.description}
                onClick={() => onPick({ host, drive: drive.name })}>
                <SourceCells name={drive.name} icon={<Icon aria-hidden="true" />} free={sizes.free} total={sizes.total} />
              </Button> };
            })];
        }
        return { key: host.id, label: host.name, rows: [
          { key: "computer", content: <div className="source-row-heading source-computer-name">
            <Monitor aria-hidden="true" /><span>{host.name}</span>
            {status && <SourceStatus message={status} warning={!reconnecting && (offline || !!error)} />}
            <Button type="button" className="icon-button source-reconnect" aria-label={reconnectLabel}
              aria-description={status || undefined} aria-disabled={reconnecting || undefined} tooltip={reconnecting ? status : reconnectLabel}
              onClick={() => reconnectComputer.current?.(host)}>
              <RotateCw aria-hidden="true" />
            </Button>
          </div> },
          ...computerRows(false), ...computerRows(true),
        ] };
      }),
    ] });
  }

  const savedRoutes = new Set<string>();
  const servers = saved.flatMap((profile): SourceRow[] => {
    if (profile.kind !== "server") return [];
    const route = fingerprints[profile.credential] ?? profile.credential;
    if (savedRoutes.has(route)) return [];
    savedRoutes.add(route);
    return [{ key: profile.id, content: <Button className="source-action" onClick={() => onPick({ profile })}>
      <SourceCells name={profile.label} icon={<Server aria-hidden="true" />} />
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
  const extensionSections: SourceSection[] = (extensions?.plugins ?? []).filter(({ sources }) => sources.length).map((plugin) => ({
    label: plugin.name,
    blocks: [{ key: plugin.id, rows: [
      { key: "heading", content: <strong className="source-row-heading">{plugin.name}</strong> },
      ...plugin.sources.map((source) => ({ key: source.id, content: <Button className="source-action" data-extension-plugin={plugin.id}
        data-extension-help={source.help} onClick={() =>
        onPick({ extension: { plugin: plugin.id, source, viewers: plugin.viewers.filter((item) => item.source === source.id) } })}>
        <SourceCells name={source.name} icon={<Puzzle aria-hidden="true" />} />
      </Button> })),
    ] }],
  }));
  const problems = extensions?.problems ?? [];
  if (extensionError || problems.length || !extensionSections.length) extensionSections.push({ label: t("Extensions"), blocks: [{ key: "status", rows: [
    ...(extensionError || !extensionSections.length && !problems.length ? [{ key: "status", content: <span role="status" className="source-row-heading">
      {extensionError ? errorText(extensionError) : extensions ? t("No extensions installed.") : t("Loading…")}
    </span> }] : []),
    ...problems.map(({ plugin, reason }) => ({ key: plugin, content: <div className="source-row-heading source-computer-name">
      <span>{plugin}</span><SourceStatus message={errorText(reason)} warning />
    </div> })),
  ] }] });
  const submenuSections = submenu === "folders" ? [{ label: t("Folders"), blocks: [{ key: "folders", rows: (userFolders ?? []).map(locationRow).map(sourceRow) }] }]
    : submenu === "extensions" ? extensionSections : remote;

  const topHeight = sourceHeight(top, metrics.row);
  const opensAbove = topHeight + 10 > metrics.below && metrics.above > metrics.below;
  const rootPage = sourcePage(top, page, opensAbove ? metrics.above : metrics.below, metrics.row);
  const childSections = narrow ? [{ label: t("Back"), blocks: [{ key: "back", rows: [{
    key: "back", content: <Button className="source-action" onClick={closeSubmenu}>
      <SourceCells name={t("Back")} icon={<ChevronLeft aria-hidden="true" />} />
    </Button>,
  }] }] }, ...submenuSections] : submenuSections;
  const childPage = sourcePage(childSections, subpage, metrics.height - 12, metrics.row);

  useLayoutEffect(() => {
    const parent = popup.current;
    const child = subpopup.current;
    if (!open || !submenu || !parent || !child) return;
    function position(parent: HTMLDivElement, child: HTMLDivElement) {
      const main = parent.getBoundingClientRect();
      const trigger = parent.querySelector<HTMLElement>('[data-source-submenu="' + submenu + '"]');
      const width = child.getBoundingClientRect().width;
      const { clientWidth, clientHeight } = document.documentElement;
      const fitsRight = main.right + width + 8 <= clientWidth;
      const fitsLeft = main.left >= width + 8;
      setNarrow(!fitsRight && !fitsLeft);
      const x = fitsRight ? main.right + 4 : fitsLeft ? main.left - width - 4 : main.left;
      const y = trigger?.getBoundingClientRect().top ?? main.top;
      child.style.left = Math.max(4, Math.min(x, clientWidth - width - 4)) + "px";
      child.style.top = Math.max(4, Math.min(y, clientHeight - child.offsetHeight - 4)) + "px";
    }
    position(parent, child);
    const observer = new ResizeObserver(() => position(parent, child));
    observer.observe(parent);
    observer.observe(child);
    return () => observer.disconnect();
  }, [open, submenu, metrics, rootPage.current, rootPage.pageSize, childPage.current, childPage.pageSize, narrow]);

  useLayoutEffect(() => {
    if (!open) return;
    const root = submenu ? subpopup.current : popup.current;
    if (!root) return;
    const desired = focusParent && !submenu && root.querySelector<HTMLElement>('[data-source-submenu="' + focusParent + '"]');
    if (focusParent && !submenu && !desired) {
      const index = top.flatMap(({ blocks }) => blocks.flatMap(({ rows }) => rows)).findIndex(({ key }) => key === focusParent);
      if (index >= 0) {
        const nextPage = rootPage.starts.findIndex((start) => start > index);
        setPage((nextPage < 0 ? rootPage.total : nextPage) - 1);
        return;
      }
    }
    const rows = sourceControls(root);
    (desired || (pageFocus.current === "last" ? rows.at(-1) : rows[0]) || root).focus({ preventScroll: true });
  }, [open, submenu, rootPage.current, rootPage.pageSize, rootPage.starts[rootPage.current],
    childPage.current, childPage.pageSize, focusParent, narrow, pinned.length]);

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
    } else if (event.key === "ArrowRight" && (branch === "folders" || branch === "remote" || branch === "extensions")) openSubmenu(branch);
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

  const style = { "--source-row-height": metrics.row + "px" } as CSSProperties;
  return <div className="location-menu" data-overlay={overlay ? side : undefined} data-help-side={side} data-help-topic="paneSources" ref={box}>
    {!overlay && <Button className="icon-button location-trigger"
      aria-label={t(side === "left" ? "Locations for left pane" : "Locations for right pane")}
      aria-expanded={open} onClick={onToggle}><HardDrive /><ChevronDown /></Button>}
    {open && <div className="pane-source-surface" data-above={opensAbove || undefined} data-stacked={submenu && narrow ? true : undefined}
      style={{ insetInlineEnd: -metrics.shift }}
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
        role="group" aria-label={submenu === "remote" ? remoteLabel : submenu === "folders" ? foldersLabel : t("Extensions")} tabIndex={-1} style={style}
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

function sourceHeight(sections: SourceSection[], rowHeight: number) {
  const headings = sections.filter(({ heading }) => heading).length;
  return (countRows(sections) + headings + 1) * rowHeight + 9 * Math.max(0, sections.length - 1);
}

function sourcePage(sections: SourceSection[], page: number, height: number, rowHeight: number) {
  const rows = countRows(sections);
  const starts = [0];
  if (sections.some(({ heading }) => heading)) {
    if (sourceHeight(sections, rowHeight) > height - 10) {
      // Reserve the column header and pager, then count each section's actual heading.
      const available = Math.max(2 * rowHeight, height - 10 - 2 * rowHeight);
      let used = 0;
      let index = 0;
      for (const section of sections) {
        const length = countRows([section]);
        for (let row = 0; row < length; row++, index++) {
          let cost = rowHeight + (row === 0 ? (section.heading ? rowHeight : 0) + (used ? 9 : 0) : 0);
          if (used && used + cost > available) {
            starts.push(index);
            used = 0;
            cost = (section.heading || row > 0 ? 2 : 1) * rowHeight;
          }
          used += cost;
        }
      }
    }
  } else {
    const visible = Math.max(3, Math.floor((height - 10 - 9 * (sections.length - 1)) / rowHeight) - 1);
    const pageSize = rows > visible ? visible - 2 : visible;
    const items = sections.flatMap(({ blocks }) => blocks.flatMap(({ rows }) => rows));
    for (let index = pageSize; index < rows; index += pageSize) {
      if (pageSize > 1 && items[index - 1].heading) index--;
      starts.push(index);
    }
  }
  const total = starts.length;
  const current = Math.min(page, total - 1);
  return { sections, current, total, starts, pageSize: (starts[current + 1] ?? rows) - starts[current] };
}

function SourcePage({ page, onPage }: { page: ReturnType<typeof sourcePage>; onPage: (direction: number) => void }) {
  const { sections, current, total, pageSize, starts } = page;
  const start = starts[current];
  let seen = 0;
  let continued = "";
  const visibleSections = sections.map(({ label, blocks, heading }) => {
    const children = blocks.map((block) => {
      const offset = Math.max(0, start - seen);
      const stop = Math.min(block.rows.length, start + pageSize - seen);
      if (!heading && current > 0 && seen <= start && seen + block.rows.length > start && offset > 0) {
        const category = block.rows[offset].category;
        continued = (block.label ?? label) + (category ? " · " + category : "");
      }
      seen += block.rows.length;
      if (stop <= offset) return null;
      const rows = block.rows.slice(offset, stop).map(({ key, content }) => <div className="source-picker-row" key={key}>{content}</div>);
      return <div key={block.key} role={block.label ? "group" : undefined} aria-label={block.label}>{rows}</div>;
    });
    return children.some(Boolean) && <div className="location-source-group" key={label} role="group" aria-label={label}>
      {heading && <div className="source-picker-row"><strong className="source-row-heading">{label}</strong></div>}
      {children}
    </div>;
  });
  return <>
    <div className="source-columns">
      <span>{t("Name")}</span><span>{locale() === "en-US" ? "Free" : t("Free capacity column")}</span>
      <span>{t("Total")}</span><span>{t("Key")}</span>
    </div>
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
