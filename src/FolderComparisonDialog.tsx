import { useEffect, useMemo, useRef, useState } from "react";
import { placePath } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { compareFolders, type FolderComparisonRoots, type FolderComparisonRow } from "./folderComparison";
import { errorText, t } from "./i18n";
import { formatSize, type Side } from "./panes";
import { useTimestamps } from "./useTimestamps";

const pageSize = 100;
const sides = ["left", "right"] as const;
const sideLabel = { left: "Left", right: "Right" } as const;

function metadata(item: FolderComparisonRow[Side], date: string | null, time: string | null) {
  if (!item) return "–";
  if (item.directory) return t("Folder");
  return <>{formatSize(item.size)} <small>{date && time ? `${date}, ${time}` : date || time || "–"}</small></>;
}

export function FolderComparisonDialog({ roots, onClose }: { roots: FolderComparisonRoots; onClose: () => void }) {
  const [recursive, setRecursive] = useState(true);
  const [showMatches, setShowMatches] = useState(false);
  const [page, setPage] = useState(0);
  const [progress, setProgress] = useState<{ side: Side; count: number }>();
  const [stopping, setStopping] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof compareFolders>>>();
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
  function showPage(next: number) {
    setPage(next);
    if (scroll.current) scroll.current.scrollTop = 0;
  }

  return <Dialog title={t("Compare folders")} helpTopic="compare" wide modeless resizeKey="folder-comparison" onClose={onClose}
    footer={<>
      <Button onClick={onClose}>{t("Close")}</Button>
      {progress ? <Button disabled={stopping} onClick={() => {
        setStopping(true);
        controller.current?.abort();
      }}>{t("Cancel scan")}</Button> : <Button data-initial-focus className="primary" onClick={() => void start()}>{t("Compare")}</Button>}
    </>}>
    <div className="dialog-body folder-comparison" ref={scroll}>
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
      </div>
      <div role="status">
        {progress && <p>{t(stopping ? "Cancelling scan…" : "Scanning {0}. Folders scanned: {1}", t(sideLabel[progress.side]), progress.count)}</p>}
        {result && <p>{t(incomplete ? "Comparison incomplete. Folders scanned: {0}" : "Comparison complete. Folders scanned: {0}", result.count)}</p>}
      </div>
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
              return <td key={side}>{metadata(item, date(item?.modified), time(item?.modified))}</td>;
            })}
            <td>{row.matches ? t("Size and modification time match") : row.findings.map((finding) => <div key={finding}>{t(finding)}</div>)}</td>
          </tr>)}</tbody>
        </table>
        {rows.length > pageSize && <div className="folder-comparison-pages">
          <Button disabled={page === 0} onClick={() => showPage(page - 1)}>{t("Previous")}</Button>
          <span role="status">{t("{0}–{1} of {2}", page * pageSize + 1, Math.min((page + 1) * pageSize, rows.length), rows.length)}</span>
          <Button disabled={(page + 1) * pageSize >= rows.length} onClick={() => showPage(page + 1)}>{t("Next")}</Button>
        </div>}
      </>}
    </div>
  </Dialog>;
}
