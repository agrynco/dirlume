import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Check, CircleAlert, Copy, Minus, Pencil, Plus, ScanEye, Terminal, Trash2 } from "lucide-react";
import { Channel } from "@tauri-apps/api/core";
import {
  api, windowsClient, type EnvironmentEdit, type EnvironmentInfo, type EnvironmentKind, type EnvironmentOutcome,
  environmentScopeNames, type Entry, type EnvironmentPlace, type EnvironmentScope, type EnvironmentValue, type TransferConflict, type TransferEvent,
} from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { ContextMenuAction, FileContextMenu } from "./FileContextMenu";
import { defaultFileSort, defaultSortSettings } from "./fileSort";
import { errorText, t } from "./i18n";
import { emptyPane, paneCursorIndex, selectableRange, visibleEntries, type PaneState, type Side } from "./panes";
import type { PaneProps } from "./Pane";
import { bindingMatches, eventShortcut, quickSearchSeed, type Bindings, type Command } from "./preferences";
import { nextTransferId, TransferConflictDialog, type TransferDecision } from "./TransferDialog";
import { encodeEnvironmentExport, environmentTransferLabel, loadEnvironmentTransfer, sameEnvironmentValue, writableEnvironmentScope,
  type EnvironmentTransfer, type EnvironmentTransferSource, type EnvironmentTransferTarget, type EnvironmentTransferValue } from "./environmentTransfer";

export type EnvironmentMode = "root" | EnvironmentScope;
const scopes = environmentScopeNames;
const scopeModes = Object.keys(scopes) as EnvironmentScope[];
const outcomes: Readonly<Record<EnvironmentOutcome, string>> = {
  saved: "Saved", conflict: "Changed since review", invalid: "Invalid name or value",
  denied: "Authorization declined or access denied", failed: "Could not save",
};
const pathName = (name: string) => windowsClient ? name.toUpperCase() === "PATH" : name === "PATH";
const scopeName = (mode: EnvironmentMode) => t(mode === "root" ? "Environment variables" : scopes[mode]);

type ScopeListing = Awaited<ReturnType<typeof api.environmentScope>>;
export type EnvironmentSelection = { scope: EnvironmentScope; name: string };
export type EnvironmentPaneBindings = Pick<PaneProps, "pane" | "entries" | "onRow" | "onOpen" | "onHistory" | "onParent" |
  "onPathAncestor" | "onRefresh" | "onQuickMatch" | "onRightClickMark" | "onSort" | "onFilter" | "onContext" | "onDismissError" |
  "onCancelFolderOperation" | "extraTools">;
const emptyMetadata = new Map();
const emptyDescriptions = new Map();

function environmentEntry(name: string, label: string, directory: boolean): Entry {
  return { name, environmentName: label, directory, hidden: false, link: false, size: null, modified: null };
}

function environmentPlace(mode: EnvironmentMode): EnvironmentPlace {
  return { kind: "environment", scope: mode === "root" ? null : mode };
}
type DialogState = { kind: "inspect" | "edit"; name: string } | { kind: "new" | "integrate" }
  | { kind: "rename"; name: string };

function Source({ scope, info, value }: { scope: EnvironmentScope; info: EnvironmentInfo; value?: EnvironmentValue | null }) {
  return <dl className="environment-source">
    <dt>{t("Scope")}</dt><dd>{scopeName(scope)}</dd>
    <dt>{t("Definition source")}</dt><dd>{value?.source ?? info.target}</dd>
    {value?.overriddenBy && <><dt>{t("Overridden by")}</dt><dd>{value.overriddenBy}</dd></>}
    <dt>{t("Applies to")}</dt><dd>{t(info.activation)}</dd>
  </dl>;
}

function ValueDialog({ scope, info, kind, name, close, changed }: {
  scope: EnvironmentScope;
  info: EnvironmentInfo;
  kind: "inspect" | "edit" | "new";
  name: string;
  close: () => void;
  changed: () => void;
}) {
  const form = useId();
  const [draftName, setName] = useState(name);
  const [draft, setDraft] = useState("");
  const [valueKind, setKind] = useState<EnvironmentKind>("literal");
  const [expected, setExpected] = useState<EnvironmentValue | null>(null);
  const [loaded, setLoaded] = useState(kind === "new");
  const [review, setReview] = useState<EnvironmentValue | null>(null);
  const [replacePath, setReplacePath] = useState(false);
  const [confirmReplacement, setConfirmReplacement] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameField = useRef<HTMLInputElement>(null);
  const valueField = useRef<HTMLTextAreaElement>(null);
  const editable = kind !== "inspect";
  const pathReplacement = !!expected && pathName(draftName);
  const canSave = editable && loaded && !busy && !!draftName && !review &&
    (!pathReplacement || replacePath) && (kind !== "new" || !expected || confirmReplacement);

  useLayoutEffect(() => {
    if (kind === "edit" && loaded && document.activeElement === nameField.current) {
      valueField.current?.focus();
    }
  }, [kind, loaded]);

  useEffect(() => {
    if (kind === "new") return;
    let ignored = false;
    void api.environmentValue(scope, name).then((value) => {
      if (ignored) return;
      if (!value) {
        setError(t("The variable is no longer available."));
        return;
      }
      setExpected(value);
      setDraft(value.value);
      setKind(value.kind);
      setLoaded(true);
    }, () => { if (!ignored) setError(t("Could not read the environment variable.")); });
    return () => { ignored = true; };
  }, [scope, kind, name]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setError("");
    setBusy(true);
    try {
      const result = await api.saveEnvironment(scope, [{ name: draftName, value: draft, kind: valueKind, expected, replacePath }]);
      const outcome = result.outcomes[0]?.result ?? "failed";
      if (outcome === "saved") {
        changed();
        close();
        return;
      }
      setError(t(outcomes[outcome]));
      if (outcome === "conflict") {
        const latest = await api.environmentValue(scope, draftName);
        setReview(latest);
        setReplacePath(false);
        if (!latest) setExpected(null);
      }
    } catch {
      setError(t("Could not save the environment variable."));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={t(kind === "inspect" ? "Inspect environment variable" : kind === "edit" ? "Edit environment variable" : "New environment variable")}
    onClose={busy ? undefined : close} resizeKey={editable ? "environment-value" : undefined} helpTopic="environment" footer={<>
      <Button className={editable ? "secondary" : undefined} onClick={close} disabled={busy}>{t(editable ? "Cancel" : "Close")}</Button>
      {editable && <Button className={kind === "new" ? "primary environment-primary" : "primary"}
        type="submit" form={form} disabled={!canSave}>{t("Save")}</Button>}
    </>}>
    <form id={form} className="dialog-body environment-form" onSubmit={(event) => void submit(event)}>
      <div className="environment-field-row">
        <label className="field">{t("Variable name")}<input ref={nameField} value={draftName} readOnly={kind !== "new" || busy}
          data-initial-focus={editable || undefined}
          onChange={(event) => {
            setName(event.target.value);
            setReview(null);
            setExpected(null);
            setConfirmReplacement(false);
            setReplacePath(false);
          }} /></label>
        {info.expandable && loaded && <label className="field">{t("Value type")}<select value={valueKind} disabled={!editable || busy}
          onChange={(event) => setKind(event.target.value as EnvironmentKind)}>
          <option value="literal">{t("String")}</option><option value="expandable">{t("Expandable string")}</option>
        </select></label>}
      </div>
      {loaded && <label className="field environment-value">{t("Value")}<textarea ref={valueField} spellCheck={false} value={draft} readOnly={!editable || busy}
        onChange={(event) => setDraft(event.target.value)} /></label>}
      <Source scope={scope} info={info} value={expected} />
      {review && <div className="environment-review">
        <label className="field">{t("Current saved value")}<textarea readOnly value={review.value} /></label>
        <Button type="button" onClick={() => {
          setExpected(review); setReview(null); setConfirmReplacement(true); setError("");
        }}>{t("Use current definition for review")}</Button>
      </div>}
      {pathReplacement && editable && <label className="field-checkbox environment-check"><input type="checkbox" checked={replacePath}
        onChange={(event) => setReplacePath(event.target.checked)} /><span>{t("Replace the entire destination PATH definition.")}</span></label>}
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {!loaded && !error && <p role="status">{t("Loading environment variable…")}</p>}
    </form>
  </Dialog>;
}

function RenameDialog({ scope, name, source, close, renamed }: {
  scope: EnvironmentScope;
  name: string;
  source: string;
  close: () => void;
  renamed: (name: string) => void;
}) {
  const form = useId();
  const [nextName, setName] = useState(name);
  const [expected, setExpected] = useState<EnvironmentValue | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canRename = !!expected && !!nextName && nextName !== name && !busy;

  useEffect(() => {
    let ignored = false;
    void api.environmentValue(scope, name).then((value) => {
      if (ignored) return;
      if (value?.source === source) setExpected(value);
      else setError(t("The variable is no longer available."));
    }, () => { if (!ignored) setError(t("Could not read the environment variable.")); });
    return () => { ignored = true; };
  }, [scope, name, source]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canRename || !expected) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.renameEnvironment(scope, expected, nextName);
      if (result === "saved") renamed(nextName);
      else setError(t(result === "conflict" ? "The saved definition changed or the new name is already in use." :
        result === "failed" ? "Could not rename the environment variable." : outcomes[result]));
    } catch {
      setError(t("Could not rename the environment variable."));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={t("Rename environment variable")} helpTopic="environment" onClose={busy ? undefined : close} footer={<>
    <Button className="secondary" type="button" disabled={busy} onClick={close}>{t("Cancel")}</Button>
    <Button type="submit" className="primary environment-primary" form={form} disabled={!canRename}>{t("Rename")}</Button>
  </>}>
    <form id={form} className="dialog-body" onSubmit={(event) => void submit(event)}>
      <label className="field">{t("Variable name")}
        <input value={nextName} onChange={(event) => { setName(event.target.value); setError(""); }}
          onFocus={(event) => event.currentTarget.select()} data-initial-focus readOnly={busy} />
      </label>
      <dl className="environment-source"><dt>{t("Scope")}</dt><dd>{scopeName(scope)}</dd></dl>
      {error && <p role="alert" className="dialog-error">{error}</p>}
    </form>
  </Dialog>;
}

type CopyRow = {
  source: EnvironmentValue;
  destination: EnvironmentValue | null;
  choice: "copy" | "replace" | "skip" | "pending";
  replacePath: boolean;
};

function CopyDialog({ source, to, moving, close, changed }: {
  source: EnvironmentTransferSource;
  to: EnvironmentScope;
  moving: boolean;
  close: () => void;
  changed: () => void;
}) {
  const [rows, setRows] = useState<CopyRow[] | null>(null);
  const [destination, setDestination] = useState<EnvironmentInfo | null>(null);
  const [exportText, setExportText] = useState<string | null>(null);
  const [reviewSource, setReviewSource] = useState(source);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Map<string, string> | null>(null);
  const [movedNames, setMovedNames] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const copyButton = useRef<HTMLButtonElement>(null);
  const [reload, setReload] = useState(0);
  const action = moving ? "Move" : source.kind === "file" ? "Import" : source.kind === "clipboard" ? "Paste" : "Copy";
  const title = moving ? "Move environment variables" : source.kind === "file" ? "Import environment variables" :
    source.kind === "clipboard" ? "Paste environment variables" : "Copy environment variables";
  const working = t(action === "Copy" ? "Copying…" : "Working…");
  const successful = (outcome: string) => ["Copied", "Imported", "Moved"].includes(outcome);
  const ready = !!rows && !!destination && !busy &&
    rows.some((row) => row.choice === "copy" || row.choice === "replace") &&
    rows.every((row) => row.choice !== "pending" && (row.choice !== "replace" || !pathName(row.source.name) || row.replacePath));
  useLayoutEffect(() => {
    if (action === "Copy" && ready && !result) copyButton.current?.focus({ preventScroll: true });
  }, [action, ready, result]);

  useEffect(() => {
    let ignored = false;
    void Promise.all([api.environmentScope(to), loadEnvironmentTransfer(reviewSource)]).then(async ([listing, loaded]) => {
      const review = await Promise.all(loaded.values.map(async (source): Promise<CopyRow> => {
        const destination = await api.environmentValue(to, source.name);
        return { source, destination, choice: destination ? "pending" : "copy", replacePath: false };
      }));
      if (ignored) return;
      setRows(review);
      setDestination(listing.info);
      setExportText(loaded.text);
    }).catch((error: unknown) => {
      if (!ignored) setError(reviewSource.kind === "scope" ? t("Could not read the variables for review.") : errorText(String(error instanceof Error ? error.message : error)));
    });
    return () => { ignored = true; };
  }, [reviewSource, to, reload]);

  function update(name: string, patch: Partial<CopyRow>) {
    setRows((rows) => rows?.map((row) => row.source.name === name ? { ...row, ...patch } : row) ?? null);
  }

  async function copy() {
    if (inFlight.current || !ready || !rows || !destination) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const edits: EnvironmentEdit[] = [];
      const messages = new Map<string, string>();
      for (const row of rows) {
        if (row.choice === "skip") {
          messages.set(row.source.name, "Skipped");
        } else if (source.kind === "scope" &&
            !sameEnvironmentValue(await api.environmentValue(source.scope, row.source.name), row.source)) {
          messages.set(row.source.name, "Changed since review");
        } else {
          edits.push({ name: row.source.name, value: row.source.value, kind: destination.expandable ? row.source.kind : "literal",
            expected: row.destination, replacePath: row.replacePath });
        }
      }
      const saved = edits.length ? await api.saveEnvironment(to, edits) : { outcomes: [], integration: null };
      const savedNames = new Set(saved.outcomes.filter(({ result }) => result === "saved").map(({ name }) => name));
      const success = source.kind === "scope" ? "Copied" : "Imported";
      for (const { name, result } of saved.outcomes) messages.set(name, result === "saved" ? success : outcomes[result]);
      const removed: string[] = [];
      if (moving && savedNames.size) {
        try {
          if (source.kind === "scope") {
            const definitions = rows.filter(({ source }) => savedNames.has(source.name)).map(({ source }) => source);
            const deleted = await api.deleteEnvironmentDefinitions(source.scope, definitions);
            for (const { name, result } of deleted.outcomes) {
              if (result === "saved") {
                removed.push(name);
                messages.set(name, "Moved");
              } else messages.set(name, "Copied. Source kept.");
            }
            if (removed.length !== definitions.length) setError(t(deleted.outcomes.some(({ result }) => result === "denied") ?
              "Authorization declined or access denied" : "Some source definitions could not be removed."));
          } else if (source.kind === "file" && exportText !== null && savedNames.size === rows.length) {
            await api.removeEnvironmentExport(source.directory, source.name, exportText);
            for (const name of savedNames) messages.set(name, "Moved");
          }
        } catch (error) {
          if (source.kind === "scope") {
            for (const name of savedNames) messages.set(name, "Copied. Source kept.");
            setError(t("Some source definitions could not be removed."));
          } else {
            setError(errorText(String(error instanceof Error ? error.message : error)));
          }
        }
      }
      if (moving && source.kind === "file" && savedNames.size !== rows.length) setError(t("The source export file was kept."));
      if (savedNames.size) changed();
      if (action === "Copy" && savedNames.size === rows.length) {
        close();
        return;
      }
      setMovedNames(removed);
      setResult(messages);
    } catch {
      setError(t("Could not transfer the selected environment variables."));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <Dialog title={t(title)} onClose={busy ? undefined : close} helpTopic="environment" wide={!!rows && rows.length > 1} footer={<>
    {result && rows?.some(({ source }) => !successful(result.get(source.name) ?? "")) && <Button onClick={() => {
      if (reviewSource.kind === "scope" && movedNames.length) {
        const names = reviewSource.names.filter((name) => !movedNames.includes(name));
        setReviewSource({ ...reviewSource, names });
      }
      setRows(null); setError(""); setResult(null); setReload((value) => value + 1);
    }}>{t("Review current definitions")}</Button>}
    <Button className={result ? "primary environment-primary" : "secondary"} onClick={close} disabled={busy}>
      {t(result ? "Close" : "Cancel")}
    </Button>
    {!result && <Button ref={action === "Copy" ? copyButton : undefined} type="button"
      className={action === "Copy" ? "primary environment-primary environment-transfer-submit" : "primary environment-primary"}
      disabled={!ready} onClick={() => void copy()} onKeyDown={(event) => {
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}>{t(action)}</Button>}
  </>}>
    <div className="dialog-body environment-transfer">
      <p className="environment-transfer-direction">{t("{0} → {1}", environmentTransferLabel(source), scopeName(to))}</p>
      {destination && <Source scope={to} info={destination} />}
      {destination && !destination.expandable && rows?.some(({ source }) => source.kind === "expandable") &&
        <p>{t("Expandable values are saved as literal strings in this scope.")}</p>}
      {busy && <div className="environment-transfer-progress" role="status">
        <span>{working}</span><progress aria-label={working} />
      </div>}
      {result && <p className="environment-transfer-result" role="status">{t("Transfer results")}</p>}
      {rows && <ul className="environment-copy">
        {rows.map((row) => {
          const outcome = result ? result.get(row.source.name) ?? "Could not save" : null;
          const OutcomeIcon = outcome === "Skipped" ? Minus : outcome && successful(outcome) ? Check : CircleAlert;
          return <li key={row.source.name}>
            <div className="environment-transfer-row">
              <strong>{row.source.name}</strong>
              {!result && row.destination && <select aria-label={t("Action for {0}", row.source.name)} value={row.choice}
                disabled={busy} onChange={(event) => update(row.source.name, { choice: event.target.value as CopyRow["choice"] })}>
                <option value="pending">{t("Choose an action")}</option>
                <option value="replace">{t("Replace")}</option><option value="skip">{t("Skip")}</option>
              </select>}
              {!result && !row.destination && <label className="field-checkbox environment-check">
                <input type="checkbox" checked={row.choice === "copy"} disabled={busy}
                  onChange={(event) => update(row.source.name, { choice: event.target.checked ? "copy" : "skip" })} /><span>{t(action)}</span>
              </label>}
              {outcome && <span className="environment-transfer-outcome" data-failed={OutcomeIcon === CircleAlert}>
                <OutcomeIcon aria-hidden="true" size={14} />{t(outcome)}
              </span>}
            </div>
            <details><summary>{t("Inspect values")}</summary>
              <label>{t("Source value")}<textarea readOnly value={row.source.value} /></label>
              {row.destination && <label>{t("Destination value")}<textarea readOnly value={row.destination.value} /></label>}
            </details>
            {!result && row.choice === "replace" && pathName(row.source.name) && <label className="field-checkbox environment-check">
              <input type="checkbox" checked={row.replacePath} disabled={busy} onChange={(event) =>
                update(row.source.name, { replacePath: event.target.checked })} /><span>{t("Replace the entire destination PATH definition.")}</span>
            </label>}
          </li>;
        })}
      </ul>}
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {!rows && !error && <p role="status">{t("Loading environment variables…")}</p>}
    </div>
  </Dialog>;
}

function ExportDialog({ source, directory, moving, close, changed }: {
  source: Extract<EnvironmentTransferSource, { kind: "scope" }>;
  directory: string;
  moving: boolean;
  close: () => void;
  changed: () => void;
}) {
  const form = useId();
  const action = useRef<HTMLButtonElement>(null);
  const running = useRef<number | null>(null);
  const cancelled = useRef(false);
  const [rows, setRows] = useState<EnvironmentTransferValue[]>();
  const [results, setResults] = useState<Map<string, { label: string; detail?: string }>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [conflict, setConflict] = useState<TransferConflict | null>(null);
  const [answering, setAnswering] = useState<TransferConflict | null>(null);
  const [remember, setRemember] = useState(false);
  const ready = !!rows?.length && !busy && !results;
  const working = t(canceling ? "Canceling…" : "Working…");

  useLayoutEffect(() => {
    if (ready) action.current?.focus({ preventScroll: true });
  }, [ready]);

  useEffect(() => () => {
    if (running.current === null) return;
    cancelled.current = true;
    void api.finishTransfer(running.current).catch(() => {});
  }, []);

  useEffect(() => {
    let ignored = false;
    void loadEnvironmentTransfer(source).then(({ values }) => {
      if (!ignored) setRows(values);
    }, () => { if (!ignored) setError(t("Could not read the variables for review.")); });
    return () => { ignored = true; };
  }, [source]);

  function cancel() {
    const id = running.current;
    if (id === null) {
      close();
      return;
    }
    cancelled.current = true;
    setCanceling(true);
    setConflict(null);
    void api.cancelTransfer(id).catch((failure: unknown) => {
      setError(errorText(String(failure instanceof Error ? failure.message : failure)));
      void api.finishTransfer(id).catch(() => {});
    });
  }

  async function resolve(answer: TransferDecision) {
    const id = running.current;
    if (id === null || !conflict || answering === conflict) return;
    setAnswering(conflict);
    try {
      await api.resolveTransfer(id, answer, remember);
      setConflict((current) => current === conflict ? null : current);
    } catch (failure) {
      setError(errorText(String(failure instanceof Error ? failure.message : failure)));
      cancel();
    } finally {
      setAnswering((current) => current === conflict ? null : current);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!rows || !ready || running.current !== null) return;
    const id = nextTransferId();
    running.current = id;
    cancelled.current = false;
    setBusy(true);
    setError("");
    const messages = new Map<string, { label: string; detail?: string }>();
    const written: EnvironmentTransferValue[] = [];
    try {
      await api.beginTransfer(id);
      const events = new Channel<TransferEvent>((event) => {
        if (running.current !== id || cancelled.current || event.kind !== "conflict") return;
        setRemember(false);
        setConflict(event.conflict);
      });
      for (const row of rows) {
        if (cancelled.current) break;
        try {
          const current = await api.environmentValue(source.scope, row.name);
          if (cancelled.current) break;
          if (!sameEnvironmentValue(current, row)) {
            messages.set(row.name, { label: "Changed since review" });
            continue;
          }
          const saved = await api.exportEnvironmentFile(id, directory, row.name, encodeEnvironmentExport([row]), events);
          if (saved) written.push(row);
          messages.set(row.name, { label: saved ? "Exported" : "Skipped" });
        } catch (failure) {
          if (cancelled.current) break;
          messages.set(row.name, {
            label: "Failed", detail: errorText(String(failure instanceof Error ? failure.message : failure)),
          });
        }
      }
      if (moving && written.length) {
        for (const { name } of written) messages.set(name, { label: "Exported. Source kept." });
        try {
          const { outcomes: deleted } = await api.deleteEnvironmentDefinitions(source.scope, written);
          for (const { name, result } of deleted) {
            messages.set(name, result === "saved" ? { label: "Moved" } : { label: "Exported. Source kept.", detail: t(outcomes[result]) });
          }
        } catch {
          setError(t("Some source definitions could not be removed."));
        }
      }
    } catch (failure) {
      setError(errorText(String(failure instanceof Error ? failure.message : failure)));
    } finally {
      running.current = null;
      await api.finishTransfer(id).catch(() => {});
      setConflict(null);
      if (written.length) changed();
      if (messages.size || cancelled.current) {
        for (const { name } of rows) if (!messages.has(name)) messages.set(name, { label: "Canceled" });
        setResults(messages);
      }
      setCanceling(false);
      setBusy(false);
    }
  }

  return <>
    <Dialog title={t(moving ? "Move environment variables to files" : "Export environment variables")} helpTopic="environment"
      wide={!!rows && rows.length > 1} onClose={canceling ? undefined : cancel} footer={<>
        <Button onClick={cancel} disabled={canceling} className={results ? "primary environment-primary" : "secondary"}>
          {t(results ? "Close" : "Cancel")}
        </Button>
        {!results && <Button ref={action} className="primary environment-primary environment-transfer-submit"
          type="submit" form={form} disabled={!ready}>{t(moving ? "Move" : "Export")}</Button>}
      </>}>
      <form id={form} className="dialog-body environment-transfer" onSubmit={(event) => void submit(event)}>
        <dl className="environment-source">
          <dt>{t("Destination")}</dt><dd dir="auto">{directory}</dd>
        </dl>
        {busy && <div className="environment-transfer-progress" role="status">
          <span>{working}</span><progress aria-label={working} />
        </div>}
        {results && <p className="environment-transfer-result" role="status">{t("Transfer results")}</p>}
        {rows && <ul className="environment-copy">{rows.map(({ name }) => {
          const result = results?.get(name);
          return <li key={name}>
            <div className="environment-transfer-row">
              <strong dir="auto">{name}.json</strong>
              {result && <span className="environment-transfer-outcome" data-failed={!!result.detail || result.label === "Changed since review"}>
                {t(result.label)}
              </span>}
            </div>
            {result?.detail && <p className="dialog-error">{result.detail}</p>}
          </li>;
        })}</ul>}
        {error && <p role="alert" className="dialog-error">{error}</p>}
        {!rows && !error && <p role="status">{t("Loading environment variables…")}</p>}
      </form>
    </Dialog>
    {conflict && <TransferConflictDialog key={conflict.path} conflict={conflict} answering={answering === conflict}
      remember={remember} onRemember={setRemember} onResolve={resolve} onCancel={cancel} />}
  </>;
}

export function EnvironmentTransferDialog({ transfer, close, changed }: {
  transfer: EnvironmentTransfer; close: () => void; changed: () => void;
}) {
  const { source, target, moving } = transfer;
  if (target.kind === "scope") return <CopyDialog source={source} to={target.scope} moving={moving} close={close} changed={changed} />;
  return source.kind === "scope" ? <ExportDialog source={source} directory={target.directory} moving={moving} close={close} changed={changed} /> : null;
}

function IntegrationDialog({ scope, info, close, changed }: {
  scope: EnvironmentScope;
  info: EnvironmentInfo;
  close: () => void;
  changed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function enable() {
    setBusy(true);
    setError("");
    try {
      const { integration } = await api.saveEnvironment(scope, [], true);
      if (integration === "saved") { changed(); close(); }
      else setError(t(outcomes[integration ?? "failed"]));
    } catch {
      setError(t("Could not enable login shell integration."));
    } finally {
      setBusy(false);
    }
  }
  return <Dialog title={t("Enable login shell integration")} onClose={busy ? undefined : close} helpTopic="terminal" footer={<>
    <Button className="secondary" onClick={close} disabled={busy}>{t("Cancel")}</Button>
    <Button onClick={() => void enable()} disabled={busy}>{t("Enable")}</Button>
  </>}>
    <Source scope={scope} info={info} />
    <p>{t("Dirlume will add a startup hook to this file.")}</p>
    <p><code>{info.startupFile}</code></p>
    {error && <p role="alert">{error}</p>}
  </Dialog>;
}

export default function EnvironmentPane({ side, mode, oppositeTarget, shortcuts, revision, onMode, onClose, onChanged,
  onSelection, onDelete, onTransfer, onStatus, renderPane }: {
  side: Side;
  mode: EnvironmentMode;
  oppositeTarget: EnvironmentTransferTarget | null;
  shortcuts: Bindings;
  revision: number;
  onMode: (mode: EnvironmentMode) => void;
  onClose: () => void;
  onChanged: () => void;
  onSelection: (selection: EnvironmentSelection | null) => void;
  onDelete: (scope: "user" | "system", name: string, target: string) => void;
  onTransfer: (transfer: EnvironmentTransfer) => void;
  onStatus: (text: string, error?: boolean) => void;
  renderPane: (bindings: EnvironmentPaneBindings) => ReactNode;
}) {
  const scope = mode === "root" ? null : mode;
  const [snapshot, setSnapshot] = useState<{ scope: EnvironmentScope; listing: ScopeListing } | null>(null);
  const listing = snapshot?.scope === scope ? snapshot?.listing : undefined;
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>("scope:user");
  const [marked, setMarked] = useState<string[]>([]);
  const [sort, setSort] = useState(defaultFileSort);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<EnvironmentMode[]>(() => mode === "root" ? ["root"] : ["root", mode]);
  const [position, setPosition] = useState(mode === "root" ? 0 : 1);
  const [menu, setMenu] = useState<{ x: number; y: number; entry?: Entry } | null>(null);
  const list = () => document.getElementById(side + "-environment");
  const refreshScope = () => setRefresh((value) => value + 1);
  const pane: PaneState = {
    ...emptyPane, place: environmentPlace(mode), selected, marked, sort, filter, error, position,
    history: history.map(environmentPlace),
    loading: !!scope && !listing && !error,
    entries: scope ? (listing?.rows ?? []).map((row) => ({
      ...environmentEntry("variable:" + row.name, row.name, false),
      owner: row.overriddenBy ? row.source + " · " + t("Overridden by") + " " + row.overriddenBy : row.source,
    })) : scopeModes.map((scope) => environmentEntry("scope:" + scope, scopeName(scope), true)),
  };
  const entries = visibleEntries(pane, true, defaultSortSettings, (mode) => mode === "name" || mode === "owner",
    emptyMetadata, emptyDescriptions, false);
  const index = paneCursorIndex(pane, entries);
  const cursor = entries[index];
  const chosen = scope && cursor?.name !== ".." ? cursor?.environmentName : undefined;
  const writable = scope === "user" || scope === "system";
  const target = oppositeTarget?.kind === "scope" && oppositeTarget.scope === scope ? null : oppositeTarget;

  const publishSelection = useEffectEvent(onSelection);
  useEffect(() => {
    publishSelection(scope && chosen ? { scope, name: chosen } : null);
    return () => publishSelection(null);
  }, [scope, chosen, side]);
  useLayoutEffect(() => {
    document.getElementById(side + "-environment")?.focus({ preventScroll: true });
  }, [mode, side]);
  useEffect(() => {
    if (!scope) return;
    let ignored = false;
    setError("");
    void api.environmentScope(scope).then((listing) => {
      if (ignored) return;
      setSnapshot({ scope, listing });
      setMarked((current) => current.filter((key) => listing.rows.some((row) => "variable:" + row.name === key)));
      setSelected((current) => current === ".." || listing.rows.some((row) => "variable:" + row.name === current)
        ? current : listing.rows[0] ? "variable:" + listing.rows[0].name : "..");
    }, () => {
      if (!ignored) {
        setSnapshot(null);
        setError(t("Could not read the selected environment scope."));
      }
    });
    return () => { ignored = true; };
  }, [scope, refresh, revision]);

  function navigate(next: EnvironmentMode, offset?: number) {
    if (next === mode) return;
    setSnapshot(null);
    setFilter("");
    setSelected(next === "root" ? "scope:" + scope : null);
    setMarked([]);
    setError("");
    if (offset === undefined) {
      setHistory([...history.slice(0, position + 1), next]);
      setPosition(position + 1);
    } else setPosition(position + offset);
    onMode(next);
  }

  function moveHistory(offset: number) {
    const next = history[position + offset];
    if (next) navigate(next, offset);
  }

  function parent() {
    if (scope) navigate("root");
    else onClose();
  }

  function inspect(kind: "inspect" | "edit", name = chosen) {
    if (name && listing && (kind !== "edit" || writable)) setDialog({ kind, name });
  }

  function selectedNames(name = chosen) {
    if (!listing) return [];
    return marked.length
      ? listing.rows.filter((row) => marked.includes("variable:" + row.name)).map(({ name }) => name)
      : name ? [name] : [];
  }

  function transfer(moving: boolean, name = chosen) {
    if (!target || !writableEnvironmentScope(scope)) return;
    const names = selectedNames(name);
    if (!names.length || moving && !names.every(canChangeDefinition)) return;
    onTransfer({ source: { kind: "scope", scope, names }, target, moving });
  }

  async function copyClipboard(name = chosen) {
    if (!writableEnvironmentScope(scope)) return;
    const names = selectedNames(name);
    if (!names.length) return;
    try {
      const { values } = await loadEnvironmentTransfer({ kind: "scope", scope, names });
      await api.copyText(encodeEnvironmentExport(values));
      onStatus(t("Environment variables copied to the clipboard."));
    } catch {
      onStatus(t("Could not copy the selected environment variables."), true);
    }
  }

  function pasteClipboard() {
    if (listing && writableEnvironmentScope(scope)) {
      onTransfer({ source: { kind: "clipboard" }, target: { kind: "scope", scope }, moving: false });
    }
  }

  function canChangeDefinition(name: string | undefined) {
    return writable && !!name && !!listing && listing.rows.some((row) => row.name === name && row.source === listing.info.target);
  }

  function requestDelete(name = chosen) {
    if ((scope === "user" || scope === "system") && name && listing && canChangeDefinition(name)) {
      onDelete(scope, name, listing.info.target);
    }
  }

  function rename(name = chosen) {
    if (name && canChangeDefinition(name)) setDialog({ kind: "rename", name });
  }

  function open(entry: Entry) {
    if (entry.name === "..") parent();
    else if (scope) inspect("inspect", entry.environmentName);
    else {
      const next = scopeModes.find((scope) => entry.name === "scope:" + scope);
      if (next) navigate(next);
    }
  }

  function updateMarks(names: readonly string[], mark: boolean) {
    if (!writable) return;
    setMarked((before) => {
      const variables = names.filter((name) => name.startsWith("variable:"));
      return mark ? [...new Set([...before, ...variables])] : before.filter((name) => !variables.includes(name));
    });
  }

  function select(entry: Entry, range: boolean, toggle: boolean) {
    if (range && writable) updateMarks(selectableRange(entries, index, entries.indexOf(entry)), true);
    else if (toggle) updateMarks([entry.name], !marked.includes(entry.name));
    setSelected(entry.name);
  }

  function runCommand(command: Command) {
    switch (command) {
      case "refresh": refreshScope(); break;
      case "cancelMeasure": if (pane.loading) parent(); break;
      case "parent": parent(); break;
      case "back": moveHistory(-1); break;
      case "forward": moveHistory(1); break;
      case "open": if (cursor) open(cursor); break;
      case "view": inspect("inspect"); break;
      case "edit": inspect("edit"); break;
      case "newFile": if (listing && writable) setDialog({ kind: "new" }); break;
      case "copy": transfer(false); break;
      case "move": if (target) transfer(true); else rename(); break;
      case "copyClipboard": void copyClipboard(); break;
      case "pasteClipboard": pasteClipboard(); break;
      case "recycle":
      case "recycleAlternate":
      case "delete": requestDelete(); break;
      case "mark":
        if (cursor) updateMarks([cursor.name], !marked.includes(cursor.name));
        break;
      case "clearMarks": setMarked([]); break;
      default: return false;
    }
    return true;
  }

  const environmentCommand = useEffectEvent(runCommand);
  useEffect(() => {
    const element = document.getElementById(side + "-environment-pane");
    const run = (event: Event) => environmentCommand((event as CustomEvent<Command>).detail);
    element?.addEventListener("dirlume-environment-command", run);
    return () => element?.removeEventListener("dirlume-environment-command", run);
  }, [side]);

  function keyDown(event: KeyboardEvent) {
    const target = event.target;
    if (event.defaultPrevented || event.nativeEvent.isComposing || dialog || menu || !(target instanceof HTMLElement) ||
        target !== list()) return;
    const key = eventShortcut(event);
    const commands = ["refresh", "cancelMeasure", "parent", "back", "forward", "open", "view", "edit", "newFile", "copy", "move", "copyClipboard", "pasteClipboard",
      "recycle", "recycleAlternate", "delete", "mark", "clearMarks"] as const;
    const command = commands.find((command) => bindingMatches(shortcuts[command], key));
    const matches = (command: Command) => bindingMatches(shortcuts[command], key);
    const next = matches("upRow") ? index - 1 : matches("downRow") ? index + 1 :
      matches("firstRow") || matches("leftRow") ? 0 : matches("lastRow") || matches("rightRow") ? entries.length - 1 : null;
    if (command) {
      if (!event.repeat || command === "mark") runCommand(command);
    } else if (next !== null && entries.length) {
      select(entries[Math.min(entries.length - 1, Math.max(0, next))], false, false);
    } else {
      const seed = quickSearchSeed(event.nativeEvent, shortcuts.quickSearch, true);
      if (seed === null) return;
      document.getElementById(side + "-environment-pane")?.dispatchEvent(new CustomEvent("dirlume-quick-search", { detail: { seed } }));
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function closeDialog() {
    setDialog(null);
  }

  function afterMenu(action: () => void) {
    return () => {
      setMenu(null);
      list()?.focus({ preventScroll: true });
      action();
    };
  }

  const menuVariable = scope ? menu?.entry?.environmentName : undefined;
  const selection = selectedNames();
  const menuSelection = menuVariable ? selectedNames(menuVariable) : [];
  return <div className="environment-container" onKeyDown={keyDown}>
    {renderPane({
      pane, entries, onRow: select, onOpen: open, onParent: parent, onHistory: moveHistory,
      onPathAncestor: (place) => { if (place.kind === "environment") navigate(place.scope ?? "root"); },
      onRefresh: refreshScope, onQuickMatch: setSelected, onRightClickMark: updateMarks,
      onSort: (column) => setSort((current) => ({ ...current, column, asc: current.column !== column || !current.asc })),
      onFilter: setFilter, onDismissError: () => { setError(""); refreshScope(); }, onCancelFolderOperation: parent,
      onContext: (x, y, entry) => { if (entry) setSelected(entry.name); setMenu({ x, y, entry }); },
      extraTools: scope && <>
          <Button className="icon-button" aria-label={t("Inspect")} shortcut={shortcuts.view.join(" / ")}
            disabled={!chosen} onClick={() => inspect("inspect")}><ScanEye /></Button>
          {writable && <>
            <Button className="icon-button" aria-label={t("Edit")} shortcut={shortcuts.edit.join(" / ")}
              disabled={!chosen} onClick={() => inspect("edit")}><Pencil /></Button>
            <Button className="icon-button" aria-label={t("New variable")} shortcut={shortcuts.newFile.join(" / ")}
              disabled={!listing} onClick={() => setDialog({ kind: "new" })}><Plus /></Button>
            <Button className="icon-button" aria-label={t("Copy")} shortcut={shortcuts.copy.join(" / ")}
              disabled={!target || !selection.length} onClick={() => transfer(false)}><Copy /></Button>
            {target && <Button className="icon-button" aria-label={t("Move")} shortcut={shortcuts.move.join(" / ")}
              disabled={!selection.length || !selection.every(canChangeDefinition)} onClick={() => transfer(true)}><ArrowRight /></Button>}
          </>}
          {listing?.info.startupFile && !listing.info.integrationEnabled &&
            <Button className="icon-button" aria-label={t("Enable login shell integration")}
              onClick={() => setDialog({ kind: "integrate" })}><Terminal /></Button>}
      </>,
    })}
    {menu && <FileContextMenu x={menu.x} y={menu.y} label="Environment variables" helpTopic="environment"
      onClose={() => setMenu(null)} onReturn={() => list()?.focus({ preventScroll: true })}>
      {menu.entry && <ContextMenuAction bindings={shortcuts.open} onClick={afterMenu(() => open(menu.entry!))}>
        {t(scope ? "Inspect" : "Open")}</ContextMenuAction>}
      {writable && <>
        {menuVariable && <>
          <ContextMenuAction bindings={shortcuts.edit} onClick={afterMenu(() => inspect("edit", menuVariable))}>{t("Edit")}</ContextMenuAction>
          <ContextMenuAction bindings={shortcuts.copy} disabled={!target} onClick={afterMenu(() => transfer(false, menuVariable))}>{t("Copy")}</ContextMenuAction>
          {target && <ContextMenuAction icon={<ArrowRight />} bindings={shortcuts.move} disabled={!menuSelection.every(canChangeDefinition)}
            onClick={afterMenu(() => transfer(true, menuVariable))}>{t("Move")}</ContextMenuAction>}
          <ContextMenuAction bindings={shortcuts.copyClipboard} onClick={afterMenu(() => { void copyClipboard(menuVariable); })}>
            {t("Copy variables to clipboard")}</ContextMenuAction>
          {canChangeDefinition(menuVariable) && <>
            <ContextMenuAction icon={<Pencil />} bindings={target ? [] : shortcuts.move} onClick={afterMenu(() => rename(menuVariable))}>
              {t("Rename")}</ContextMenuAction>
            <ContextMenuAction icon={<Trash2 />} bindings={[...shortcuts.recycle, ...shortcuts.delete, ...shortcuts.recycleAlternate]}
              onClick={afterMenu(() => requestDelete(menuVariable))}>{t("Delete")}</ContextMenuAction>
          </>}
        </>}
        <ContextMenuAction bindings={shortcuts.pasteClipboard} disabled={!listing} onClick={afterMenu(pasteClipboard)}>
          {t("Paste environment variables")}</ContextMenuAction>
        <ContextMenuAction bindings={shortcuts.newFile} disabled={!listing} onClick={afterMenu(() => setDialog({ kind: "new" }))}>{t("New variable")}</ContextMenuAction>
      </>}
      <ContextMenuAction bindings={shortcuts.refresh} onClick={afterMenu(refreshScope)}>{t("Refresh")}</ContextMenuAction>
      <ContextMenuAction bindings={shortcuts.parent} onClick={afterMenu(parent)}>{t("Parent folder")}</ContextMenuAction>
    </FileContextMenu>}
    {dialog && scope && listing && (dialog.kind === "integrate" ? <IntegrationDialog scope={scope} info={listing.info} close={closeDialog} changed={onChanged} /> :
      dialog.kind === "rename" ? <RenameDialog scope={scope} name={dialog.name} source={listing.info.target} close={closeDialog}
        renamed={(name) => { setSelected("variable:" + name); onChanged(); closeDialog(); }} /> :
        <ValueDialog scope={scope} info={listing.info} kind={dialog.kind} name={"name" in dialog ? dialog.name : ""}
          close={closeDialog} changed={onChanged} />)}
  </div>;
}
