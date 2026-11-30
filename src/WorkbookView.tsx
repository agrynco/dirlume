import { useState } from "react";
import type { Sheet } from "read-excel-file/browser";
import { Button } from "./Button";
import { locale, t } from "./i18n";

const pageRows = 100;
const pageColumns = 32;

export function readWorkbookPreview(bytes: ArrayBuffer, signal: AbortSignal) {
  return new Promise<Sheet[] | null>((resolve) => {
    if (signal.aborted) { resolve(null); return; }
    const worker = new Worker(new URL("./workbook.worker.ts", import.meta.url), { type: "module" });
    const timeout = window.setTimeout(cancel, 10_000);
    function finish(value: Sheet[] | null) {
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      worker.terminate();
      resolve(value);
    }
    function cancel() { finish(null); }
    signal.addEventListener("abort", cancel, { once: true });
    worker.onerror = cancel;
    worker.onmessage = ({ data }: MessageEvent<Sheet[] | null>) => finish(data?.length ? data : null);
    worker.postMessage(bytes, [bytes]);
  });
}

function columnName(index: number) {
  let name = "";
  for (let column = index + 1; column > 0; column = Math.floor((column - 1) / 26)) {
    name = String.fromCharCode(65 + (column - 1) % 26) + name;
  }
  return name;
}

export function WorkbookView({ sheets }: { sheets: Sheet[] }) {
  const [selected, setSelected] = useState(0);
  const [rowOffset, setRowOffset] = useState(0);
  const [columnOffset, setColumnOffset] = useState(0);
  const { sheet, data } = sheets[selected] ?? sheets[0];
  const width = data.reduce((count, row) => Math.max(count, row.length), 0);
  const columns = Array.from({ length: Math.min(pageColumns, width - Math.min(columnOffset, width)) },
    (_, index) => index + columnOffset);
  return <>
    <div className="text-toolbar workbook-toolbar">
      <label>{t("Worksheet")} <select value={selected} onChange={(event) => {
        setSelected(Number(event.target.value));
        setRowOffset(0);
        setColumnOffset(0);
      }}>
        {sheets.map(({ sheet }, index) => <option key={index} value={index}>{sheet}</option>)}
      </select></label>
      {data.length > pageRows && <>
        <Button disabled={rowOffset === 0} onClick={() => setRowOffset(rowOffset - pageRows)}>{t("Previous rows")}</Button>
        <Button disabled={rowOffset + pageRows >= data.length} onClick={() => setRowOffset(rowOffset + pageRows)}>{t("Next rows")}</Button>
      </>}
      {width > pageColumns && <>
        <Button disabled={columnOffset === 0} onClick={() => setColumnOffset(columnOffset - pageColumns)}>{t("Previous columns")}</Button>
        <Button disabled={columnOffset + pageColumns >= width} onClick={() => setColumnOffset(columnOffset + pageColumns)}>{t("Next columns")}</Button>
      </>}
    </div>
    {!data.length ? <p className="text-view" role="status">{t("This worksheet is empty.")}</p> :
      <div className="text-view workbook-view" tabIndex={0} aria-label={sheet}>
        <table>
          <thead><tr><th scope="col">#</th>{columns.map((column) => <th key={column} scope="col">{columnName(column)}</th>)}</tr></thead>
          <tbody>{data.slice(rowOffset, rowOffset + pageRows).map((row, index) => <tr key={rowOffset + index}>
            <th scope="row">{rowOffset + index + 1}</th>
            {columns.map((column) => {
              const value = row[column];
              return <td key={column}>{value instanceof Date ? value.toLocaleString(locale(), { timeZone: "UTC" }) : String(value ?? "")}</td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>}
  </>;
}
