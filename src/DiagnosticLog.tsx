import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { ChevronRight, MoveRight, RotateCcw, Trash2, TriangleAlert, X } from "lucide-react";
import { api, describeError, watchDirectory, type DiagnosticEntry, type DiagnosticPage, type LogCursor, type TextPages } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { errorText, locale, t } from "./i18n";
import { bindingMatches, eventShortcut } from "./preferences";
import { viewFontStyle } from "./viewFonts";

const PagedSource = lazy(() => import("./PagedTextWindow").then(({ PagedTextWindow }) => ({ default: PagedTextWindow })));

type RecordFields = Record<string, unknown>;
type DiagnosticRow = { offset: number; raw: string | null; fields: RecordFields | null; timestamp: number | null };

function object(value: unknown): RecordFields | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordFields : null;
}

function timestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(new Date(value).getTime()) ? value : null;
}

function parseRows(entries: DiagnosticEntry[]): DiagnosticRow[] {
  const rows: DiagnosticRow[] = [];
  for (const { offset, text: raw } of entries) {
    try {
      const fields = raw === null ? null : object(JSON.parse(raw));
      const date = timestamp(fields?.timestampMs);
      if (typeof fields?.operation === "string" && typeof fields.code === "string" && date !== null) {
        rows.push({ offset, raw, fields, timestamp: date });
        continue;
      }
    } catch {
      // A partial record stays available in the log and does not interrupt parsing.
    }
    rows.push({ offset, raw, fields: null, timestamp: null });
  }
  return rows.sort((a, b) => (b.timestamp ?? -Infinity) - (a.timestamp ?? -Infinity) || b.offset - a.offset);
}

function Time({ value, format }: { value: number | null; format: Intl.DateTimeFormat }) {
  if (value === null) return <span className="syntax-comment">{t("Unknown time")}</span>;
  return <time className="syntax-number" dateTime={new Date(value).toISOString()}>{format.format(value)}</time>;
}

function FieldValue({ value }: { value: unknown }) {
  if (typeof value === "number") return <code className="syntax-number">{value}</code>;
  if (typeof value === "string") return <code className="syntax-string">{value}</code>;
  if (typeof value !== "object" || value === null) return <code className="syntax-keyword">{String(value)}</code>;
  try {
    return <pre>{JSON.stringify(value, null, 2)}</pre>;
  } catch {
    return <p>{t("Open Source to inspect this value.")}</p>;
  }
}

function LogEntry({ row, format }: { row: DiagnosticRow; format: Intl.DateTimeFormat }) {
  const [expanded, setExpanded] = useState(false);
  const fields = row.fields;
  const code = fields?.code;
  const osCode = fields?.osCode;

  return <details className="diagnostic-entry" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>
      <ChevronRight className="diagnostic-chevron" aria-hidden="true" />
      {fields ? <>
        <Time value={row.timestamp} format={format} />
        <code className="diagnostic-operation syntax-property">{String(fields.operation)}</code>
        <code className="diagnostic-code syntax-keyword" data-panic={code === "panic" || undefined}>
          {code === "panic" && <TriangleAlert aria-hidden="true" />}{code === "debug" ? t("Debug") : String(code)}
        </code>
        {typeof osCode === "number" && <code className="diagnostic-os syntax-number">{t("OS {0}", osCode)}</code>}
      </> : <>
        <span className="diagnostic-malformed syntax-invalid">{t(row.raw === null ? "Oversized entry" : "Malformed entry")}</span>
        <span className="syntax-comment">{t("Byte offset {0}", row.offset.toLocaleString(locale()))}</span>
      </>}
    </summary>
    {expanded && <div className="diagnostic-details">
      {fields ? <>
        <dl>
          {Object.entries(fields).filter(([key]) => key !== "recentActions").map(([key, value]) => (
            <div key={key}>
              <dt><code className="syntax-property">{key}</code></dt>
              <dd><FieldValue value={value} /></dd>
            </div>
          ))}
        </dl>
        {code !== "debug" && <RecentActions values={fields.recentActions} format={format} />}
      </> : row.raw === null ? <p>{t("Open Source to read this entry.")}</p> : <pre>{row.raw}</pre>}
    </div>}
  </details>;
}

function RecentActions({ values, format }: { values: unknown; format: Intl.DateTimeFormat }) {
  const actions = Array.isArray(values) ? values.map((value, index) => {
    const fields = object(value);
    return { index, fields, timestamp: timestamp(fields?.timestampMs) };
  }).sort((a, b) => (a.timestamp ?? Infinity) - (b.timestamp ?? Infinity) || a.index - b.index) : [];

  return <>
    <h3>{t("Recent actions")}</h3>
    {actions.length ? <ol>
      {actions.map((item) => <li key={item.index}>
        <Time value={item.timestamp} format={format} />{" "}
        <code className="syntax-property">{typeof item.fields?.operation === "string" ? item.fields.operation : t("Unknown operation")}</code>
      </li>)}
    </ol> : <p>{t("No recent actions were recorded.")}</p>}
  </>;
}

function DiagnosticLog({ entries, empty, list }: {
  entries: DiagnosticEntry[];
  empty: boolean;
  list: React.RefObject<HTMLDivElement | null>;
}) {
  const rows = useMemo(() => parseRows(entries), [entries]);
  const language = locale();
  const format = useMemo(() => new Intl.DateTimeFormat(language, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3, hourCycle: "h23",
  }), [language]);

  return <div ref={list} className="text-view diagnostic-log" role="region" aria-label={t("Diagnostic entries")}>
    {rows.length ? rows.map((row) => <LogEntry key={row.offset} row={row} format={format} />)
      : <p>{t(empty ? "No errors have been logged yet." : "No entries in this part of the log.")}</p>}
  </div>;
}

type SourceProps = Omit<ComponentProps<typeof PagedSource>,
  "initial" | "editing" | "logSource" | "logControls" | "onSwitchMode" | "onDirtyChange" | "onSaved" | "onEncodingChange">;

export function LogViewer({ active, file, shortcuts, fontSize, onClose, onMoveToMain, ...sourceProps }: SourceProps & {
  onMoveToMain?: () => void;
}) {
  const viewId = useId();
  const [view, setView] = useState<"entries" | "source">("entries");
  const [sourceControls, setSourceControls] = useState<HTMLDivElement | null>(null);
  const [sourceOpened, setSourceOpened] = useState(false);
  const [revision, setRevision] = useState(0);
  const [info, setInfo] = useState<TextPages>();
  const [page, setPage] = useState<DiagnosticPage>();
  const [cursor, setCursor] = useState<LogCursor | null>(null);
  const [archive, setArchive] = useState<number | null>(null);
  const [archives, setArchives] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [clear, setClear] = useState<{ clearing?: boolean; error?: string } | null>(null);
  const section = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const viewedFile = useMemo(() => archive === null ? file : { ...file, name: `diagnostics.${archive}.jsonl` }, [file, archive]);

  useLayoutEffect(() => {
    if (active) section.current?.focus({ preventScroll: true });
  }, [active]);

  function reload() {
    setCursor(null);
    setRevision((prior) => prior + 1);
  }

  function selectView(next: typeof view) {
    if (next === "source") {
      if (info) setError("");
      setSourceOpened(true);
    }
    setView(next);
  }

  useEffect(() => {
    let cancelled = false;
    let id: number | undefined;
    const closeSession = (id: number) => { void api.closeTextPages(id).catch(() => {}); };
    setInfo(undefined);
    setPage(undefined);
    setError("");
    void api.diagnosticArchives().then((slots) => { if (!cancelled) setArchives(slots ?? []); }).catch(() => {});
    void api.openDiagnosticText(archive).then((opened) => {
      if (cancelled) { closeSession(opened.id); return; }
      id = opened.id;
      setInfo(opened);
    }).catch((failure: unknown) => { if (!cancelled) setError(describeError(failure)); });
    return () => { cancelled = true; if (id !== undefined) closeSession(id); };
  }, [file, revision, archive]);

  useEffect(() => {
    if (!info || view !== "entries") return;
    let cancelled = false;
    setPage(undefined);
    setError("");
    void api.readDiagnosticEntries(info.id, cursor).then((value) => {
      if (!cancelled) { setPage(value); if (list.current) list.current.scrollTop = 0; }
    }).catch((failure: unknown) => { if (!cancelled) setError(describeError(failure)); });
    return () => { cancelled = true; };
  }, [info, cursor, view]);

  useEffect(() => {
    if (!active || cursor || archive !== null || view !== "entries" || file.place.kind !== "local") return;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const watch = watchDirectory(file.place.path, () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => setRevision((prior) => prior + 1), 250);
    }, file.name);
    void watch.ready.catch(() => {});
    return () => { clearTimeout(debounce); watch.stop(); };
  }, [file, active, cursor, view, archive]);

  async function clearLog() {
    setClear({ clearing: true });
    try {
      await api.clearErrorLog();
      setClear(null);
      setView("entries");
      setSourceOpened(false);
      reload();
    } catch (failure) {
      setClear({ error: describeError(failure) });
    }
  }

  return <section ref={section} hidden={!active} className="text-window log-viewer" aria-label={file.name}
    style={viewFontStyle(fontSize)} tabIndex={-1} data-editing={false} data-font-zoom="viewer" data-help-topic="help"
    onKeyDown={(event) => {
      if (clear || event.defaultPrevented) return;
      const key = eventShortcut(event);
      if (view === "source" && key && bindingMatches(shortcuts.documentSearch, key)) {
        const field = sourceControls?.querySelector<HTMLInputElement>('input[type="search"]');
        if (field) { event.preventDefault(); event.stopPropagation(); field.focus(); }
        return;
      }
      if (key && (bindingMatches(shortcuts.cancelText, key) || bindingMatches(shortcuts.closeText, key))) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }}>
    <header className="document-heading log-heading">
      <div className="log-file-controls">
        {!onMoveToMain && <h2>{t("Log Viewer")}</h2>}
        <select aria-label={t("Error log file")} value={archive ?? ""} onChange={(event) => {
          setCursor(null);
          setArchive(event.target.value ? Number(event.target.value) : null);
        }}>
          <option value="">{t("Active error log")}</option>
          {archives.map((slot) => <option key={slot} value={slot}>{t("Error log archive {0}", slot)}</option>)}
        </select>
        {onMoveToMain && <Button className="log-move-back" onClick={onMoveToMain}>
          <MoveRight aria-hidden="true" />{t("Move to Main Window")}
        </Button>}
      </div>
      <div className="log-file-actions">
        <Button onClick={reload}><RotateCcw aria-hidden="true" />{t("Refresh")}</Button>
        <Button className="log-clear" disabled={archive !== null} onClick={() => setClear({})}>
          <Trash2 aria-hidden="true" />{t("Clear error log")}
        </Button>
        <Button className="icon-button log-close" data-close-document aria-label={t("Close document")} onClick={onClose}>
          <X aria-hidden="true" />
        </Button>
      </div>
    </header>
    <div className="log-view-toolbar document-search-toolbar">
      <div className="log-view-tabs" role="tablist" aria-label={t("Error log view")} onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? "entries" : event.key === "End" ? "source" : view === "entries" ? "source" : "entries";
        selectView(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`[data-log-view="${next}"]`)?.focus();
      }}>
        {(["entries", "source"] as const).map((item) => <Button key={item} role="tab" aria-selected={view === item}
          id={`${viewId}-${item}`} aria-controls={`${viewId}-${item}-panel`} data-log-view={item} tabIndex={view === item ? 0 : -1}
          onClick={() => selectView(item)}>{t(item === "entries" ? "Entries" : "Source")}</Button>)}
      </div>
      <div className="log-source-tools" ref={setSourceControls} hidden={view !== "source"} />
    </div>
    {error && <p className="dialog-error" role="alert">{errorText(error)}</p>}
    {!error && (!info || view === "entries" && !page) && <p className="dialog-body" role="status">{t("Loading…")}</p>}
    <div className="log-view-panel" role="tabpanel" id={`${viewId}-entries-panel`} aria-labelledby={`${viewId}-entries`} hidden={view !== "entries"}>
      {view === "entries" && info && page && <DiagnosticLog entries={page.entries} empty={info.length === 0} list={list} />}
      {view === "entries" && (cursor || page?.older) && <footer className="log-page-controls">
        <Button disabled={!cursor} onClick={reload}>{t("Newest entries")}</Button>
        <Button aria-disabled={!page?.older} onClick={() => { if (page?.older) setCursor(page.older); }}>{t("Older entries")}</Button>
      </footer>}
    </div>
    <div className="log-view-panel" role="tabpanel" id={`${viewId}-source-panel`} aria-labelledby={`${viewId}-source`} hidden={view !== "source"}>
      {sourceOpened && info && <Suspense fallback={<p role="status">{t("Loading…")}</p>}>
        <PagedSource key={info.id} {...sourceProps} initial={info} file={viewedFile} active={active && view === "source"}
          editing={false} shortcuts={shortcuts} fontSize={fontSize} onClose={onClose} logSource logControls={sourceControls}
          onSwitchMode={() => {}} onDirtyChange={() => {}} onSaved={() => {}} onEncodingChange={() => {}} />
      </Suspense>}
    </div>
    {active && clear && <Dialog title={t("Clear error log")} tone="warning" onClose={() => { if (!clear.clearing) setClear(null); }}>
      <div className="dialog-body">
        <p>{t("Permanently clear all entries in the error log?")}</p>
        {clear.error && <p role="alert" className="dialog-error">{errorText(clear.error)}</p>}
      </div>
      <footer className="dialog-footer">
        <Button className="secondary" data-initial-focus disabled={clear.clearing} onClick={() => setClear(null)}>{t("Cancel")}</Button>
        <Button className="alert-confirm" disabled={clear.clearing} onClick={() => void clearLog()}>{t("Clear error log")}</Button>
      </footer>
    </Dialog>}
  </section>;
}
