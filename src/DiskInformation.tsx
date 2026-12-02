import { useEffect, useState } from "react";
import { Eye, FolderTree, HardDrive } from "lucide-react";
import { api, describeError, type DiskFolderReadme, type DiskSystemInformation, type GoogleDrivePlace, type GoogleDriveQuota, type VolumeInformation } from "./api";
import { Button } from "./Button";
import { errorText, locale, t } from "./i18n";
import { formatSize, localPath, type Side } from "./panes";
import type { SpacePlace } from "./spaceScan";

export type DiskInformationTarget = GoogleDrivePlace | { kind: "local"; path: string };
const driveLabels = { removable: "Removable drive", fixed: "Fixed drive", network: "Network share", optical: "Optical drive", memory: "Memory-backed volume" } as const;

export function DiskInformation({ side, target, active, onClose, onFocus, onScan, onViewReadme }: {
  side: Side;
  target: DiskInformationTarget;
  active: boolean;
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
  const googleId = target.kind === "googleDrive" ? target.id : null;
  useEffect(() => {
    let current = true;
    const result = googleId !== null ? api.googleDriveQuota(googleId).then((next) => { if (current) setQuota(next); }) :
      folder === null ? Promise.resolve() : api.volumeInformation(folder).then((next) => { if (current) setInformation(next); });
    void result.catch((failure: unknown) => {
      if (current) setError(describeError(failure));
    });
    return () => { current = false; };
  }, [folder, googleId]);
  useEffect(() => {
    if (!folder) return;
    let current = true;
    void api.diskFolderReadme(folder).then((next) => { if (current) setReadme(next ?? false); },
      () => { if (current) setReadme(false); });
    return () => { current = false; };
  }, [folder]);
  const showSystem = folder !== null;
  useEffect(() => {
    if (!showSystem) return;
    let current = true;
    void api.diskSystemInformation().then((next) => { if (current) setComputer(next ?? false); },
      () => { if (current) setComputer(false); });
    return () => { current = false; };
  }, [showSystem]);

  const capacity = information?.capacity;
  const available = capacity && capacity.total > 0 ? Math.min(1, capacity.available / capacity.total) : null;
  const free = available === null ? "" : new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 }).format(available);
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
    </div> : <div className="disk-content">
      <section className="disk-section" aria-label={t("Volume details")}>
        {information ? <>
          <div className="disk-identity">
            <strong>{information.label || information.path}</strong>
            {information.label && <span>{information.path}</span>}
            {information.filesystem && <small>{information.filesystem}</small>}
          </div>
          <dl className="disk-capacity">
            {information.driveType && <div><dt>{t("Drive type")}</dt><dd>{t(driveLabels[information.driveType])}</dd></div>}
            {information.identifier && <div><dt>{t("Volume identifier")}</dt><dd>{information.identifier}</dd></div>}
            <div><dt>{t("Total capacity")}</dt><dd>{capacity ? formatSize(capacity.total) : t("Unavailable")}</dd></div>
            <div><dt>{t("Available to you")}</dt><dd>{capacity ? formatSize(capacity.available) : t("Unavailable")}{free && <small>{free}</small>}</dd></div>
          </dl>
          {available !== null && <meter min={0} max={1} value={available} aria-label={t("Available to you")} />}
          <div className="disk-scan-action">
            <Button className="primary" onClick={() => onScan(localPath(information.path))}>
              <FolderTree aria-hidden="true" />{t(information.share ? "Scan share" : "Scan volume")}
            </Button>
          </div>
        </> : error ? <p className="space-error" role="alert">{t("Could not read disk information.")} {errorText(error)}</p> :
          <p role="status">{t("Reading disk information…")}</p>}
      </section>
      <section className="disk-section" aria-label={t("This computer")}>
        <h3>{t("This computer")}</h3>
        {computer ? <dl className="disk-capacity">
          <div><dt>{t("Computer name")}</dt><dd>{computer.computer ?? t("Unavailable")}</dd></div>
          <div><dt>{t("Current user")}</dt><dd>{computer.user ?? t("Unavailable")}</dd></div>
          <div><dt>{t("Effective access")}</dt><dd>{t(computer.elevated ? "Administrator access" : "Standard access")}</dd></div>
          {([
            ["Total physical memory", computer.memoryTotal],
            ["Available physical memory", computer.memoryAvailable],
            ["Installed physical memory", computer.memoryInstalled],
            ["Committed memory", computer.commitUsed],
            ["Commit limit", computer.commitLimit],
          ] as const).filter(([label, value]) => value != null || label === "Total physical memory" || label === "Available physical memory")
            .map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd>{value == null ? t("Unavailable") : formatSize(value)}</dd></div>)}
        </dl> : <p role="status">{t(computer === null ? "Reading system information…" : "System information is unavailable.")}</p>}
      </section>
      <section className="disk-section" aria-label={t("Folder README")}>
        <h3>{t("Folder README")}</h3>
        <span className="disk-readme-path" data-tooltip={folder ?? undefined}>{folder}</span>
        {readme && readme.kind === "preview" ? <>
          <header className="disk-readme-actions"><strong>{readme.name}</strong>
            <Button onClick={() => onViewReadme(readme.name)}><Eye aria-hidden="true" />{t("Open README in Viewer")}</Button>
          </header>
          <pre className="disk-readme-preview" tabIndex={0} aria-label={t("README preview")}>{readme.text || t("This file is empty.")}</pre>
          {readme.truncated && <p>{t("Only the beginning of this README is shown.")}</p>}
        </> : <p role="status">{readme === null ? t("Reading folder README…") : readme && readme.kind === "missing"
          ? t("No README.md or README.txt in this folder.") : t("Could not read the folder README.")}</p>}
      </section>
    </div>}
  </section>;
}
