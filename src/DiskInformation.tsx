import { lazy, Suspense, useEffect, useState } from "react";
import { Eye, FolderTree, HardDrive, RefreshCw, Search } from "lucide-react";
import { api, connectionSourceNames, describeError, placeAddress, placePath, smbHost, windowsClient, type DiskFolderReadme, type DiskSystemInformation, type GoogleDriveQuota, type Place, type ProcessInfo, type VolumeCapacity, type VolumeInformation } from "./api";
import { Button } from "./Button";
import { errorText, locale, t } from "./i18n";
import { isMarkdownFile } from "./markdown";
import { formatSize, localPath, type Side } from "./panes";
import { canAnalyze, type SpacePlace } from "./spaceScan";

const ReadOnlyMarkdown = lazy(() => import("./MarkdownPreview").then(({ ReadOnlyMarkdown }) => ({ default: ReadOnlyMarkdown })));

export type DiskInformationTarget = Place;
const driveLabels = { removable: "Removable drive", fixed: "Fixed drive", network: "Network share", optical: "Optical drive", memory: "Memory-backed volume" } as const;

type FolderLockCheck = { kind: "idle" | "checking" } | { kind: "failed"; error: string } |
  { kind: "done"; processes: ProcessInfo[]; incomplete: boolean };

function FolderLocks({ folder }: { folder: string }) {
  const [result, setResult] = useState<FolderLockCheck>({ kind: "idle" });
  const checking = result.kind === "checking";
  const checked = result.kind === "done" || result.kind === "failed";

  async function check() {
    setResult({ kind: "checking" });
    try {
      const report = await api.lockingProcesses([folder]);
      setResult({ kind: "done", ...report });
    } catch (failure) {
      setResult({ kind: "failed", error: describeError(failure) });
    }
  }

  return <section className="disk-section" aria-label={t("Folder locks")}>
    <header className="disk-section-heading">
      <div className="disk-identity">
        <h3>{t("Folder locks")}</h3>
        <span className="disk-location" data-tooltip={folder}>{folder}</span>
      </div>
      <Button disabled={checking} onClick={() => void check()}>
        {checked ? <RefreshCw aria-hidden="true" /> : <Search aria-hidden="true" />}
        {t(checking ? "Checking for locks…" : checked ? "Check again" : "Check for locks")}
      </Button>
    </header>
    {checking && <p role="status">{t("Checking this folder and its files…")}</p>}
    {result.kind === "failed" && <p className="space-error" role="alert">{t("Could not check for folder locks.")} {errorText(result.error)}</p>}
    {result.kind === "done" && <>
      {result.incomplete && <p role="status">{t("Only some files could be checked.")}</p>}
      {!result.incomplete && !result.processes.length && <p role="status">{t("Windows found no processes using these files.")}</p>}
      {result.processes.length > 0 && <table className="disk-table disk-lock-table" aria-label={t("Locking processes")}>
        <thead><tr><th scope="col">{t("Process")}</th><th scope="col">PID</th><th scope="col">{t("Executable path")}</th></tr></thead>
        <tbody>{result.processes.map((process) => <tr key={`${process.pid}-${process.started}`}>
          <th scope="row">{process.name}</th><td>{process.pid}</td><td className="disk-location">{process.executable ?? "—"}</td>
        </tr>)}</tbody>
      </table>}
    </>}
  </section>;
}

function ComputerDetails({ value }: { value: DiskSystemInformation }) {
  const { memoryTotal, memoryAvailable, memoryInstalled, commitUsed, commitLimit } = value;
  const commitAvailable = commitLimit != null && commitUsed != null ? Math.max(0, commitLimit - commitUsed) : null;
  const memoryRows = [
    { label: "Physical memory", total: memoryTotal, available: memoryAvailable, installed: memoryInstalled },
    ...(commitLimit != null || commitUsed != null ? [{ label: "Committed memory", total: commitLimit, available: commitAvailable, installed: null }] : []),
  ];
  return <div className="disk-system">
    <dl className="disk-facts">
      <div><dt>{t("Computer name")}</dt><dd>{value.computer ?? t("Unavailable")}</dd></div>
      <div><dt>{t("Current user")}</dt><dd>{value.user ?? t("Unavailable")}</dd></div>
      <div><dt>{t("Effective access")}</dt><dd>{t(value.elevated ? "Administrator access" : "Standard access")}</dd></div>
    </dl>
    <table className="disk-table disk-memory-table" aria-label={t("Memory")}>
      <thead><tr><th scope="col">{t("Memory")}</th><th scope="col">{t("Total")}</th>
        <th scope="col">{t("Available")}</th><th scope="col">{t("Installed")}</th></tr></thead>
      <tbody>{memoryRows.map(({ label, total, available, installed }) => <tr key={label}>
        <th scope="row">{t(label)}</th>
        {[total, available, installed].map((amount, index) => <td key={index}>{amount == null ? "—" : formatSize(amount)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function CapacityDetails({ capacity, remote = false }: { capacity: VolumeCapacity | null | undefined; remote?: boolean }) {
  const available = capacity && capacity.total > 0 ? Math.min(1, capacity.available / capacity.total) : null;
  const free = available === null ? "" : new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 }).format(available);
  return <div className="disk-summary">
    <dl className="disk-figures">
      <div><dt>{t(remote && capacity?.used == null ? "Reported limit" : "Total capacity")}</dt><dd>{capacity ? formatSize(capacity.total) : t("Unavailable")}</dd></div>
      {capacity?.used != null && <div><dt>{t("Used space")}</dt><dd>{formatSize(capacity.used)}</dd></div>}
      <div><dt>{t("Available to you")}</dt><dd>{capacity ? formatSize(capacity.available) : t("Unavailable")}{free && <small>{free}</small>}</dd></div>
    </dl>
    {available !== null && <meter min={0} max={1} value={available} aria-label={t("Available to you")} />}
  </div>;
}

function RemoteCapacity({ target, onScan }: {
  target: Exclude<DiskInformationTarget, { kind: "local" | "googleDrive" }>;
  onScan: (root: SpacePlace) => void;
}) {
  const kind = target.kind;
  const path = placePath(target);
  const connection = kind === "ssh" || kind === "server" ? target.id : null;
  const [capacity, setCapacity] = useState<VolumeCapacity | null>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (connection === null) return;
    let current = true;
    const segments = path.split("/").filter(Boolean);
    const read = kind === "ssh" ? api.sshVolumeSpace : api.serverVolumeSpace;
    void read(connection, segments).then((space) => { if (current) setCapacity(space); }, (failure: unknown) => {
      if (current) setError(describeError(failure));
    });
    return () => { current = false; };
  }, [connection, kind, path]);
  const name = kind === "ssh" ? t("SFTP") : kind === "ftp" ? "FTP" :
    kind === "server" ? t(target.pairedComputer ? "Dirlume LAN" : "Dirlume Server") :
    kind === "collection" ? t("Collections") : kind === "archive" ? t("Archive") :
    kind === "smbRoot" ? "SMB" : kind === "extension" ? target.address :
    kind === "connections" ? t(connectionSourceNames[target.source]) : "KSwitcher";
  const location = kind === "server" || kind === "ssh" || kind === "ftp" ? target.address + " · " + path : path;
  const noVolume = kind === "collection" || kind === "archive" || kind === "smbRoot" || kind === "connections";
  return <div className="disk-content disk-local-content">
    <section className="disk-section" aria-label={t("Volume details")}>
      <header className="disk-section-heading">
        <div className="disk-identity"><h3>{name}</h3>
          {location !== name && <span className="disk-location" data-tooltip={location}>{location}</span>}
        </div>
        {canAnalyze(target) && <Button className="primary" onClick={() => onScan(target)}>
          <FolderTree aria-hidden="true" />{t("Scan folder")}
        </Button>}
      </header>
      {error ? <p className="space-error" role="alert">{t("Could not read disk information.")} {errorText(error)}</p> :
        connection !== null && capacity === undefined ? <p role="status">{t("Reading disk information…")}</p> :
        capacity ? <CapacityDetails capacity={capacity} remote /> :
        <p role="status">{t(noVolume ? "This location does not represent a single filesystem." : "This source does not report filesystem capacity.")}</p>}
    </section>
  </div>;
}

export function DiskInformation({ side, target, active, light, markdownSize, mermaidScale, onClose, onFocus, onScan, onViewReadme }: {
  side: Side;
  target: DiskInformationTarget;
  active: boolean;
  light: boolean;
  markdownSize?: number;
  mermaidScale?: number;
  onClose: () => void;
  onFocus: () => void;
  onScan: (root: SpacePlace) => void;
  onViewReadme: (name: string) => void;
}) {
  const [information, setInformation] = useState<VolumeInformation | null>(null);
  const [quota, setQuota] = useState<GoogleDriveQuota | null>(null);
  const [error, setError] = useState("");
  const [computer, setComputer] = useState<DiskSystemInformation | false | null>(null);
  const [readme, setReadme] = useState<DiskFolderReadme | false | null>(null);
  const folder = target.kind === "local" ? target.path : null;
  const localFolder = target.kind === "local" && !target.smb && !smbHost(target) ? folder : null;
  const smbUri = target.kind === "local" && target.smb ? placeAddress(target) : undefined;
  const googleId = target.kind === "googleDrive" ? target.id : null;
  useEffect(() => {
    let current = true;
    const result = googleId !== null ? api.googleDriveQuota(googleId).then((next) => { if (current) setQuota(next); }) :
      folder === null ? Promise.resolve() : api.volumeInformation(folder, smbUri).then((next) => { if (current) setInformation(next); });
    void result.catch((failure: unknown) => {
      if (current) setError(describeError(failure));
    });
    return () => { current = false; };
  }, [folder, googleId, smbUri]);
  useEffect(() => {
    if (!folder) return;
    let current = true;
    void api.diskFolderReadme(folder).then((next) => { if (current) setReadme(next ?? false); },
      () => { if (current) setReadme(false); });
    return () => { current = false; };
  }, [folder]);
  const showSystem = localFolder !== null;
  useEffect(() => {
    if (!showSystem) return;
    let current = true;
    void api.diskSystemInformation().then((next) => { if (current) setComputer(next ?? false); },
      () => { if (current) setComputer(false); });
    return () => { current = false; };
  }, [showSystem]);

  const driveFree = quota?.limit != null && quota.usage != null ? Math.max(0, quota.limit - quota.usage) : null;
  const quotaRows = [
    ["Reported limit", quota?.limit],
    ["Total used across Google services", quota?.usage],
    ["Used in Google Drive", quota?.usageInDrive],
    ["Used in Drive Trash", quota?.usageInDriveTrash],
    ...(driveFree === null ? [] : [["Available Google storage", driveFree] as const]),
  ] as const;

  return <section id={`${side}-disk-information`} tabIndex={-1} aria-label={t("Disk information")}
    className={`pane disk-information disk-information-${side}${active ? " active" : ""}`} data-pane-side={side} data-help-topic="diskInformation"
    onFocusCapture={onFocus} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>
    <header className="pane-heading">
      <span className="pane-title"><HardDrive aria-hidden="true" />{t("Disk information")}</span>
      <Button onClick={onClose}>{t("Close")}</Button>
    </header>
    {target.kind === "googleDrive" ? <div className="disk-content">
      <div className="disk-identity">
        <strong>{t("Google storage")}</strong>
        <span>{target.email ?? target.address}</span>
      </div>
      {!quota && !error ? <p role="status">{t("Reading Google storage…")}</p> : <dl className="disk-capacity">
        {quotaRows.map(([label, size]) => <div key={label}><dt>{t(label)}</dt><dd>{size == null ? t("Unavailable") : formatSize(size)}</dd></div>)}
      </dl>}
      {error && <p className="space-error" role="alert">{t("Could not read Google storage.")} {errorText(error)}</p>}
      {driveFree !== null && quota?.limit != null && quota.limit > 0 &&
        <meter min={0} max={quota.limit} value={driveFree} aria-label={t("Available Google storage")} />}
      <p>{t("Google Workspace may report the storage limit and total usage for the whole organization.")}</p>
      <div className="disk-scan-action">
        <Button className="primary" onClick={() => onScan({ ...target, folders: [] })}>
          <FolderTree aria-hidden="true" />{t("Scan My Drive")}
        </Button>
      </div>
    </div> : target.kind !== "local" ? <RemoteCapacity target={target} onScan={onScan} /> : <div className="disk-content disk-local-content">
      <section className="disk-section" aria-label={t("Volume details")}>
        {information ? <>
          <header className="disk-section-heading">
            <h3 className="disk-root disk-location">{target.smb ? placeAddress(target) : information.path}</h3>
            <Button className="primary" onClick={() => onScan(target.smb ? target : localPath(information.path))}>
              <FolderTree aria-hidden="true" />{t(information.share ? "Scan share" : "Scan volume")}
            </Button>
          </header>
          {(target.smb || information.share) && !information.capacity
            ? <p role="status">{t("This source does not report filesystem capacity.")}</p>
            : <CapacityDetails capacity={information.capacity} remote={information.share} />}
          <dl className="disk-figures disk-metadata">
            {information.label && <div><dt>{t("Volume label")}</dt><dd>{information.label}</dd></div>}
            {information.filesystem && <div><dt>{t("File system")}</dt><dd>{information.filesystem}</dd></div>}
            {information.driveType && <div><dt>{t("Drive type")}</dt><dd>{t(driveLabels[information.driveType])}</dd></div>}
            {information.identifier && <div><dt>{t("Volume identifier")}</dt><dd>{information.identifier}</dd></div>}
          </dl>
        </> : error ? <p className="space-error" role="alert">{t("Could not read disk information.")} {errorText(error)}</p> :
          <p role="status">{t("Reading disk information…")}</p>}
      </section>
      {windowsClient && folder !== null && <FolderLocks key={folder} folder={folder} />}
      {showSystem && !information?.share && <section className="disk-section" aria-label={t("This computer")}>
        <h3>{t("This computer")}</h3>
        {computer ? <ComputerDetails value={computer} /> :
          <p role="status">{t(computer === null ? "Reading system information…" : "System information is unavailable.")}</p>}
      </section>}
      {folder !== null && <section className={`disk-section${readme && readme.kind === "preview" ? " disk-readme-section" : ""}`} aria-label={t("Folder README")}>
        <h3>{t("Folder README")}</h3>
        <span className="disk-readme-path" data-tooltip={folder}>{folder}</span>
        {readme && readme.kind === "preview" ? <>
          <header className="disk-readme-actions"><strong>{readme.name}</strong>
            <Button onClick={() => onViewReadme(readme.name)}><Eye aria-hidden="true" />{t("Open README in Viewer")}</Button>
          </header>
          {readme.text && isMarkdownFile(readme.name) ?
            <Suspense fallback={<div className="disk-readme-preview" role="status">{t("Loading preview…")}</div>}>
              <ReadOnlyMarkdown source={readme.text} light={light} fontSize={markdownSize} mermaidScale={mermaidScale}
                label={t("README preview")} />
            </Suspense> :
            <pre className="disk-readme-preview disk-readme-text" tabIndex={0} aria-label={t("README preview")}>{readme.text || t("This file is empty.")}</pre>}
          {readme.truncated && <p>{t("Only the beginning of this README is shown.")}</p>}
        </> : <p role="status">{readme === null ? t("Reading folder README…") : readme && readme.kind === "missing"
          ? t("No README.md or README.txt in this folder.") : t("Could not read the folder README.")}</p>}
      </section>}
    </div>}
  </section>;
}
