import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, ChevronDown, ChevronLeft, ChevronRight, Cloud, Clock3, Folder, HardDrive, Info, LibraryBig, Server, TriangleAlert } from "lucide-react";
import { api, describeError, windowsClient, type ComputerDrive, type ConnectionSource, type QuickLocation } from "./api";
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
export type PaneSource = QuickLocation | RemoteDrive | ConnectionSource | "processes" | "recent" | "collections";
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

export function PaneSources({ side, overlay, open, locations, shortcuts, onToggle, onClose, onPick }: {
  side: Side;
  overlay?: boolean;
  open: boolean;
  locations: readonly QuickLocation[];
  shortcuts: Bindings;
  onToggle: () => void;
  onClose: (restoreFocus: boolean) => void;
  onPick: (source: PaneSource) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [computers, setComputers] = useState<LanComputer[]>([]);
  const [kswitcherError, setKSwitcherError] = useState("");
  const [metrics, setMetrics] = useState({ above: 0, below: 0, width: 320, row: minimumRowHeight });
  const [page, setPage] = useState(0);
  const pageFocus = useRef<"first" | "last">("first");
  const dismiss = useEffectEvent(() => onClose(false));
  useLayoutEffect(() => {
    if (!open) return;
    setPage(0);
    pageFocus.current = "first";
    function measure() {
      const rect = box.current?.getBoundingClientRect();
      const menu = popup.current;
      if (!rect || !menu) return;
      const row = Math.max(minimumRowHeight, Math.ceil(parseFloat(getComputedStyle(menu).fontSize) * 1.5));
      const view = document.documentElement.clientHeight;
      const next = { above: rect.top - 11, below: view - rect.bottom - 11, width: Math.max(1, Math.min(350, rect.right - 6)), row };
      setMetrics((current) => current.above === next.above && current.below === next.below && current.width === next.width &&
        current.row === next.row ? current : next);
    }
    measure();
    const observer = new ResizeObserver(measure);
    if (box.current) observer.observe(box.current);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [open, overlay]);
  useEffect(() => {
    if (!open) return;
    let current = true;
    const hosts = readRemoteProfiles().flatMap((profile): LanHost[] => profile.kind === "server" && profile.lan === true ?
      [{ kind: "dirlume", id: profile.id, name: profile.label, credential: profile.credential }] : []);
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
  }, [open]);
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
    { label: t("Remote machine"), bindings: shortcuts.remoteSources, Icon: Server, value: "remote" },
    { label: "Google Drive", bindings: shortcuts.googleDriveSources, Icon: Cloud, value: "googleDrive" },
  ] as const;
  const folders = locations.map((location) => {
    const command = driveSourceCommand(location);
    return { label: t(location.label), bindings: command ? shortcuts[command] : [], Icon: Folder, value: location };
  });
  const recent = { label: t("Recent"), bindings: [], Icon: Clock3, value: "recent" } as const;
  const downloads = locations.findIndex(({ label }) => label === "Downloads");
  const firstDrive = folders.findIndex(({ value }) => driveSourceCommand(value));
  const recentIndex = downloads >= 0 ? downloads + 1 : firstDrive >= 0 ? firstDrive : folders.length;
  const collections = { label: t("Collections"), bindings: shortcuts.collectionsSources, Icon: LibraryBig, value: "collections" } as const;
  const folderSources = [...folders.slice(0, recentIndex), recent, ...folders.slice(recentIndex), collections];
  const kswitcherStatus = kswitcherError === "Authorize this executable in KSwitcher → Computers → Trusted clients."
    ? t("To browse KSwitcher computers, add Dirlume.exe under KSwitcher → Computers → Trusted clients.")
    : errorText(kswitcherError);
  function sourceRow({ label, bindings, Icon, value }: (typeof sources)[number] | (typeof folderSources)[number]): SourceRow {
    const path = typeof value === "object" ? value.path : undefined;
    return { key: path ?? label, content: <Button tooltip={path} shortcut={showShortcut(bindings[0])} onClick={() => onPick(value)}>
      <Icon aria-hidden="true" /><span>{label}</span>{bindings.length > 0 && <kbd aria-hidden="true">{showShortcut(bindings[0])}</kbd>}
    </Button> };
  }

  const local = t("This computer");
  const sections: SourceSection[] = [
    { label: local, blocks: [{ key: "local", rows: [
      { key: "local-heading", content: <strong className="source-row-heading">{local}</strong> },
      ...folderSources.map(sourceRow),
    ] }] },
    { label: t("Sources"), blocks: [{ key: "sources", rows: sources.map(sourceRow) }] },
  ];
  for (const kind of ["dirlume", "kswitcher"] as const) {
    const hosts = computers.filter(({ host }) => host.kind === kind || kind === "dirlume" && host.kind === "group");
    const notice = kind === "kswitcher" ? kswitcherStatus : "";
    if (!hosts.length && !notice) continue;
    const label = t(kind === "dirlume" ? "Dirlume LAN" : "KSwitcher LAN");
    const heading = <strong className="source-row-heading"><span>{label}</span>{notice && <SourceStatus message={notice} warning />}</strong>;
    sections.push({ label, blocks: [
      { key: kind, rows: [{ key: "heading", content: heading }] },
      ...hosts.map(({ host, drives, error }): SourceBlock => {
        const offline = "online" in host && host.online === false;
        const status = offline ? t("Offline") : error ? errorText(error) : !drives ? t("Loading drives…") : !drives.length ? t("No drives.") : "";
        return { key: host.kind + host.id, label: host.name, rows: [
          { key: "computer", content: <div className="source-row-heading source-computer-name">
            <span>{host.name}</span>{status && <SourceStatus message={status} warning={offline || !!error} />}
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
    ] });
  }
  const rowCount = sections.reduce((count, section) => count + section.blocks.reduce((count, block) => count + block.rows.length, 0), 0);
  const opensAbove = rowCount * metrics.row + 10 > metrics.below && metrics.above > metrics.below;
  const visibleRows = Math.max(3, Math.floor(((opensAbove ? metrics.above : metrics.below) - 10) / metrics.row));
  const pageSize = rowCount > visibleRows ? visibleRows - 2 : visibleRows;
  const totalPages = Math.max(1, Math.ceil(rowCount / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const start = currentPage * pageSize;
  let seen = 0;
  let continued = "";

  useLayoutEffect(() => {
    if (!open) return;
    const sources = [...(popup.current?.querySelectorAll<HTMLElement>(focusableSource) ?? [])]
      .filter((element) => !element.closest(".source-pages"));
    ((pageFocus.current === "last" ? sources.at(-1) : sources[0]) ?? popup.current)?.focus({ preventScroll: true });
  }, [open, currentPage, pageSize]);

  function changePage(direction: number) {
    pageFocus.current = direction < 0 ? "last" : "first";
    setPage((currentPage + direction + totalPages) % totalPages);
  }

  const visibleSections = sections.map(({ label, blocks }) => {
    const children = blocks.map((block) => {
      const offset = Math.max(0, start - seen);
      const stop = Math.min(block.rows.length, start + pageSize - seen);
      if (currentPage > 0 && seen <= start && seen + block.rows.length > start && (offset > 0 || block.key === "sources")) {
        continued = block.label ?? label;
      }
      seen += block.rows.length;
      if (stop <= offset) return null;
      const rows = block.rows.slice(offset, stop).map(({ key, content }) => <div className="source-picker-row" key={key}>{content}</div>);
      return <div key={block.key} role={block.label ? "group" : undefined} aria-label={block.label}>{rows}</div>;
    });
    return children.some(Boolean) && <div className="location-source-group" key={label} role="group" aria-label={label}>{children}</div>;
  });

  return <div className="location-menu" data-overlay={overlay ? side : undefined} data-help-side={side} data-help-topic="paneSources" ref={box}>
    {!overlay && <Button className="icon-button location-trigger"
      aria-label={t(side === "left" ? "Locations for left pane" : "Locations for right pane")}
      aria-expanded={open} onClick={onToggle}><HardDrive /><ChevronDown /></Button>}
    {open && <div className="location-popup pane-source-popup" ref={popup} role="group" tabIndex={-1} data-above={opensAbove || undefined}
      style={{ "--source-row-height": metrics.row + "px", minWidth: Math.min(180, metrics.width), maxWidth: metrics.width } as CSSProperties}
      aria-label={t(side === "left" ? "Left pane sources" : "Right pane sources")} onKeyDown={(event) => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      const shortcut = eventShortcut(event);
      const item = shortcut && [...folderSources, ...sources].find(({ bindings }) => bindingMatches(bindings, shortcut));
      if (item) {
        event.preventDefault();
        event.stopPropagation();
        onPick(item.value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      } else if ((event.key === "PageUp" || event.key === "PageDown") && totalPages > 1) {
        event.preventDefault();
        event.stopPropagation();
        changePage(event.key === "PageUp" ? -1 : 1);
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>(focusableSource)]
          .filter((element) => !element.closest(".source-pages"));
        const current = buttons.indexOf(document.activeElement as HTMLElement);
        const direction = event.key === "ArrowUp" ? -1 : 1;
        if (current >= 0 && !buttons[current + direction] && totalPages > 1) changePage(direction);
        else {
          const next = current < 0 ? (direction > 0 ? 0 : buttons.length - 1) : (current + direction + buttons.length) % buttons.length;
          buttons[next]?.focus({ preventScroll: true });
        }
      }
    }}>
      {continued && <div className="source-picker-row"><strong className="source-row-heading">{continued}</strong></div>}
      {visibleSections}
      {totalPages > 1 && <div className="source-pages">
        <Button className="icon-button" aria-label={t("Previous page")} disabled={currentPage === 0} onClick={() => changePage(-1)}>
          <ChevronLeft aria-hidden="true" />
        </Button>
        <span aria-live="polite">{t("Page {0} of {1}", currentPage + 1, totalPages)}</span>
        <Button className="icon-button" aria-label={t("Next page")} disabled={currentPage === totalPages - 1} onClick={() => changePage(1)}>
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>}
    </div>}
  </div>;
}
