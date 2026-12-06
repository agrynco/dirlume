import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ClockAlert, Equal, FileDiff, FileQuestionMark, Files, PanelLeft, PanelRight, Ruler } from "lucide-react";
import { describeError, placePath } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { compareFolders, type FolderComparisonRoots, type FolderComparisonRow, type FolderFinding } from "./folderComparison";
import { errorText, t } from "./i18n";
import { formatSize, type Side } from "./panes";
import { useTimestamps } from "./useTimestamps";
import { hasThemedWindowFrame, WindowControls } from "./WindowControls";

const pageSize = 100;
const sides = ["left", "right"] as const;
const sideLabel = { left: "Left", right: "Right" } as const;
const match = "Size and modification time match";
const findings = {
  "Left only": PanelLeft,
  "Right only": PanelRight,
  "File and folder differ": Files,
  "Left is newer": ArrowLeft,
  "Right is newer": ArrowRight,
  "Modification time unavailable": ClockAlert,
  "File size unavailable": FileQuestionMark,
  "Sizes differ": Ruler,
  [match]: Equal,
};

function findingSide(finding: FolderFinding | typeof match): Side | undefined {
  if (finding === "Left only" || finding === "Left is newer") return "left";
  if (finding === "Right only" || finding === "Right is newer") return "right";
}

function Finding({ finding }: { finding: FolderFinding | typeof match }) {
  const Icon = findings[finding];
  const label = t(finding);
  return <span role="img" aria-label={label} tabIndex={0} data-tooltip={label} data-tooltip-on-focus="true" data-side={findingSide(finding)}>
    <Icon aria-hidden="true" />
  </span>;
}

function metadata(item: FolderComparisonRow[Side], date: string | null, time: string | null) {
  if (!item) return "–";
  if (item.directory) return t("Folder");
  return <>{formatSize(item.size)} <small>{date && time ? `${date}, ${time}` : date || time || "–"}</small></>;
}

export function FolderComparisonDialog({ roots, standalone = false, onClose, onCompareFile }: {
  roots: FolderComparisonRoots;
  standalone?: boolean;
  onClose: () => void;
  onCompareFile: (path: string) => Promise<void> | void;
}) {
  const [recursive, setRecursive] = useState(true);
  const [showMatches, setShowMatches] = useState(false);
  const [page, setPage] = useState(0);
  const [progress, setProgress] = useState<{ side: Side; count: number }>();
  const [stopping, setStopping] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof compareFolders>>>();
  const [openError, setOpenError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => () => {
    controller.current?.abort();
    controller.current = null;
  }, []);

  async function start() {
    if (controller.current) return;
    const scan = new AbortController();
    controller.current = scan;
    setResult(undefined);
    setOpenError("");
    setPage(0);
    const found = await compareFolders(roots, recursive, scan.signal, (side, count) => setProgress({ side, count }));
    if (controller.current !== scan) return;
    controller.current = null;
    setProgress(undefined);
    setStopping(false);
    setResult(found);
  }

  const rows = useMemo(() => result?.rows.filter((row) => showMatches || !row.matches) ?? [], [result, showMatches]);
  const visibleRows = rows.slice(page * pageSize, (page + 1) * pageSize);
  const timestamps = visibleRows.flatMap(({ left, right }) => [left?.modified, right?.modified]);
  const date = useTimestamps(timestamps, "date");
  const time = useTimestamps(timestamps, "time");
  const incomplete = result && (result.cancelled || result.problems.length > 0);
  const themed = standalone && hasThemedWindowFrame();
  function showPage(next: number) {
    setPage(next);
    if (scroll.current) scroll.current.scrollTop = 0;
  }

  async function compareFile(path: string) {
    setOpenError("");
    try { await onCompareFile(path); }
    catch (error) { setOpenError(describeError(error)); }
  }

  const scanAction = progress ? <Button disabled={stopping} onClick={() => {
    setStopping(true);
    controller.current?.abort();
  }}>{t("Cancel scan")}</Button> : <Button data-initial-focus className="primary" onClick={() => void start()}>{t("Compare")}</Button>;

  return <Dialog title={t("Compare folders")} helpTopic="compare" wide modeless={!standalone} standalone={standalone}
    resizeKey={standalone ? undefined : "folder-comparison"} onClose={onClose}
    windowControls={themed ? <WindowControls onClose={onClose} /> : undefined} windowResizeEdges={themed}
    footer={<>
      <div className="folder-comparison-status" role="status">
        {progress && t(stopping ? "Cancelling scan…" : "Scanning {0}. Folders scanned: {1}", t(sideLabel[progress.side]), progress.count)}
        {result && t(incomplete ? "Comparison incomplete. Folders scanned: {0}" : "Comparison complete. Folders scanned: {0}", result.count)}
      </div>
      <Button onClick={onClose}>{t("Close")}</Button>
      {!standalone && scanAction}
    </>}>
    <div className="dialog-body folder-comparison">
      <dl className="folder-comparison-roots">
        {sides.map((side) => {
          const place = roots[side];
          return <div key={side}>
            <dt>{t(sideLabel[side])}{place.kind !== "local" && <> · {place.address}</>}</dt>
            <dd title={place.kind !== "local" ? place.origin + placePath(place) : undefined}>{placePath(place)}</dd>
          </div>;
        })}
      </dl>
      <div className="folder-comparison-options">
        <label className="field-checkbox"><input type="checkbox" checked={recursive} disabled={!!progress}
          onChange={(event) => { setRecursive(event.target.checked); setResult(undefined); }} />{t("Include subfolders")}</label>
        {result && <label className="field-checkbox"><input type="checkbox" checked={showMatches}
          onChange={(event) => { setShowMatches(event.target.checked); showPage(0); }} />{t("Show matching files")}</label>}
        {standalone && <div className="folder-comparison-scan-action">{scanAction}</div>}
      </div>
      {!!openError && <p role="alert">{openError}</p>}
      <div className="folder-comparison-results" ref={scroll}>
        {!!result?.problems.length && <ul className="folder-comparison-problems" aria-label={t("Folders with incomplete listings")}>
          {result.problems.map(({ side, path, error }) => <li key={`${side}/${path}`}>
            <strong>{t(sideLabel[side])} · {path || placePath(roots[side])}</strong> {error ? errorText(error) : t("The listing omitted entries.")}
          </li>)}
        </ul>}
        {result && !rows.length && <p>{t(incomplete ? "No comparable results yet." : showMatches ? "No entries to compare." : "No differences found.")}</p>}
        {!!rows.length && <>
          <table className="folder-comparison-table" aria-label={t("Folder comparison results")}>
            <thead><tr><th scope="col">{t("Relative path")}</th><th scope="col">{t("Left")}</th>
              <th scope="col">{t("Right")}</th><th scope="col">{t("Result")}</th></tr></thead>
            <tbody>{visibleRows.map((row) => <tr key={row.path}>
              <th scope="row">{row.path}</th>{sides.map((side) => {
                const item = row[side];
                return <td key={side} data-finding-side={row.findings.some((finding) => findingSide(finding) === side) ? side : undefined}>
                  {metadata(item, date(item?.modified), time(item?.modified))}
                </td>;
              })}
              <td><div className="folder-comparison-findings">
                {(row.matches ? [match] as const : row.findings).map((finding) => <Finding key={finding} finding={finding} />)}
                {row.left && row.right && !row.left.directory && !row.right.directory && !row.left.link && !row.right.link &&
                  <Button onClick={() => void compareFile(row.path)}><FileDiff aria-hidden="true" />{t("Compare file")}</Button>}
              </div></td>
            </tr>)}</tbody>
          </table>
        </>}
      </div>
      {rows.length > pageSize && <div className="folder-comparison-pages">
        <Button disabled={page === 0} onClick={() => showPage(page - 1)}>{t("Previous")}</Button>
        <span role="status">{t("{0}–{1} of {2}", page * pageSize + 1, Math.min((page + 1) * pageSize, rows.length), rows.length)}</span>
        <Button disabled={(page + 1) * pageSize >= rows.length} onClick={() => showPage(page + 1)}>{t("Next")}</Button>
      </div>}
    </div>
  </Dialog>;
}
