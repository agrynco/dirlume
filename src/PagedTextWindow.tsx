import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cursorCharLeft, cursorCharRight, cursorLineDown, cursorLineUp, cursorPageDown, cursorPageUp,
  selectCharLeft, selectCharRight, selectLineDown, selectLineUp, selectPageDown, selectPageUp } from "@codemirror/commands";
import { EditorView, type Command as EditorCommand } from "@codemirror/view";
import { ArrowDown, Binary, Braces, Brackets, ChevronDown, CodeXml, Copy, FileType, Maximize2, Pilcrow, Search, Settings2, WandSparkles, X } from "lucide-react";
import { api, describeError, documentPath, isPermissionError, textEncodingLabels, writableTextPlace, type NamedFile, type TextPages, type TextPoint } from "./api";
import { Button } from "./Button";
import CodeSurface, { runStructureCommand, separateUndoGroup } from "./CodeSurface";
import { DeletedDocumentNotice } from "./DeletedDocumentNotice";
import { HexViewer } from "./HexViewer";
import { HistoryField, rememberFieldValue } from "./HistoryField";
import { errorText, locale, t } from "./i18n";
import { SudoDialog } from "./SudoDialog";
import { UnsavedTextDialog } from "./UnsavedTextDialog";
import { bindingMatches, eventShortcut, showShortcut, type Bindings } from "./preferences";
import { normalized, preferredLineEnding, restoreLineEndings } from "./textFormat";
import { applyTextChanges, compareTextPoints, containsTextPoint, makeTextBuffer, textOffsetAt, textPointAt, type TextWindowBuffer } from "./textWindow";
import { viewFontStyle } from "./viewFonts";
import { MainMenu, type MenuGroup } from "./MainMenu";
import SyntaxPicker from "./SyntaxPicker";
import { EncodingDialog, ViewerEncodingButton } from "./ViewerEncoding";
import { useDocumentOwner } from "./documentOwner";

const bufferPages = 8;
const overlap = bufferPages / 2;
const documentStart: TextPoint = { page: 0, offset: 0 };
const movement = {
  ArrowUp: [-1, cursorLineUp, selectLineUp], ArrowDown: [1, cursorLineDown, selectLineDown],
  ArrowLeft: [-1, cursorCharLeft, selectCharLeft], ArrowRight: [1, cursorCharRight, selectCharRight],
  PageUp: [-1, cursorPageUp, selectPageUp], PageDown: [1, cursorPageDown, selectPageDown],
} as const;

type DocumentSelection = { anchor: TextPoint; head: TextPoint };
type VisiblePosition = { point: TextPoint; inset: number };
type ViewPosition = DocumentSelection & { top?: VisiblePosition; replay?: EditorCommand; focus?: boolean };

export function PagedTextWindow({ initial, file, active, editing, viewingDraft = false, shortcuts, fontSize,
  textTabWidth, showTextWhitespace, onToggleTextWhitespace, showViewerToolbar,
  onOptions, onCopyPath, onSwitchMode, onDirtyChange, onSaved, onClose, onCloseCanceled, onEncodingChange,
  missingFromDisk, onSavedCopy, logSource = false, logControls }: {
  initial: TextPages;
  file: NamedFile;
  missingFromDisk?: boolean;
  onSavedCopy?: (path: string) => void;
  active: boolean;
  editing: boolean;
  viewingDraft?: boolean;
  shortcuts: Bindings;
  fontSize?: number;
  textTabWidth: number;
  showTextWhitespace: boolean;
  showViewerToolbar: boolean;
  onToggleTextWhitespace: () => void;
  onOptions: () => void;
  onCopyPath: (path: string) => void;
  onSwitchMode: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onClose: () => void;
  onCloseCanceled?: () => void;
  onEncodingChange: (encoding: string) => void;
  logSource?: boolean;
  logControls?: HTMLElement | null;
}) {
  const [info, setInfo] = useState(initial);
  const [buffer, setBuffer] = useState<TextWindowBuffer>();
  const [dirtyPages, setDirtyPages] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const owner = useDocumentOwner();
  const [confirm, setConfirm] = useState(false);
  const [hex, setHex] = useState(false);
  const [encodingOpen, setEncodingOpen] = useState(false);
  const [hexControls, setHexControls] = useState<HTMLDivElement | null>(null);
  const [sudo, setSudo] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [syntax, setSyntax] = useState("auto");
  const [wrapLogLines, setWrapLogLines] = useState(false);
  const [syntaxOpen, setSyntaxOpen] = useState(false);
  const [syntaxInfo, setSyntaxInfo] = useState<{ detected: string | undefined; unavailable: boolean }>();
  const [query, setQuery] = useState("");
  const [missing, setMissing] = useState(false);
  const section = useRef<HTMLElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const editor = useRef<EditorView | null>(null);
  const viewport = useRef<ViewPosition | null>(null);
  const extendedAnchor = useRef<TextPoint | null>(null);
  const scrollBefore = useRef(0);
  const processing = useRef(false);
  const path = documentPath(file);
  const dirtyPage = buffer?.parts.some(({ raw, text }) => normalized(raw) !== text) ?? false;
  const dirty = dirtyPages || dirtyPage;
  const writable = !logSource && writableTextPlace(file.place, file.extension);
  const editSurface = editing && !viewingDraft;
  const hasViewerModes = !editing && !logSource;
  const fontView = hex ? "hex" : editSurface ? "editor" : "viewer";
  const last = info.pageCount - 1;

  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => { reportDirty.current(dirty); }, [dirty]);
  useLayoutEffect(() => {
    if (active && !logSource) section.current?.focus({ preventScroll: true });
  }, [active, logSource]);

  useEffect(() => { if (active && searchOpen) searchField.current?.focus(); }, [active, searchOpen]);

  useEffect(() => {
    const view = editor.current;
    const position = viewport.current;
    if (!view || !position || !buffer) return;
    viewport.current = null;
    const anchor = textOffsetAt(buffer, position.anchor);
    const head = textOffsetAt(buffer, position.head);
    const top = position.top;
    extendedAnchor.current = compareTextPoints(position.anchor, position.head) && !containsTextPoint(buffer, position.anchor)
      ? position.anchor : null;
    const reveal = top ? textOffsetAt(buffer, top.point) : head;
    view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(reveal, { y: top ? "start" : "nearest", yMargin: 0 }) });
    if (top?.inset) {
      view.requestMeasure({ read: () => view.scrollDOM.scrollTop, write: (offset) => {
        view.scrollDOM.scrollTop = offset + top.inset;
      } });
    }
    position.replay?.(view);
    if (position.focus) (editSurface ? view.contentDOM : view.scrollDOM).focus({ preventScroll: true });
  }, [buffer, editSurface]);

  useEffect(() => {
    let stopped = false;
    void api.readTextWindow(initial.id, 0, bufferPages).then((opened) => {
      if (stopped) return;
      setBuffer(makeTextBuffer(0, opened));
    }).catch((failure: unknown) => {
      if (!stopped) setError(describeError(failure));
    }).finally(() => {
      if (!stopped) setBusy(false);
    });
    return () => { stopped = true; };
  }, [initial.id]);

  async function rememberCurrentEdit() {
    if (!editing || !buffer || !dirtyPage) return;
    for (const [index, { raw, text }] of buffer.parts.entries()) {
      if (normalized(raw) === text) continue;
      const updated = restoreLineEndings(raw, text, preferredLineEnding(file));
      setDirtyPages(await api.editTextPage(info.id, buffer.start + index, updated));
    }
  }

  async function showWindow(start: number, position: ViewPosition, document = info) {
    const pages = await api.readTextWindow(document.id, start, bufferPages);
    viewport.current = position;
    setBuffer(makeTextBuffer(start, pages));
  }

  function windowStart(page: number, document = info) {
    return Math.max(0, Math.min(page - overlap, document.pageCount - bufferPages));
  }

  function selection(): DocumentSelection {
    const current = editor.current?.state.selection.main;
    if (!current || !buffer) return { anchor: documentStart, head: documentStart };
    return { anchor: extendedAnchor.current ?? textPointAt(buffer, current.anchor), head: textPointAt(buffer, current.head) };
  }

  function visiblePosition(view: EditorView, current: TextWindowBuffer): VisiblePosition {
    const relative = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
    const line = view.lineBlockAtHeight(relative);
    return { point: textPointAt(current, line.from), inset: Math.max(0, relative - line.top) };
  }

  async function perform(operation: () => Promise<void>, reportInDialog = false) {
    if (busy || processing.current) return false;
    processing.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
      return true;
    } catch (failure) {
      if (reportInDialog) throw failure;
      setError(describeError(failure));
      return false;
    } finally {
      processing.current = false;
      setBusy(false);
    }
  }

  function goTo(destination: TextPoint, extend: boolean) {
    const anchor = extend ? selection().anchor : destination;
    void perform(async () => {
      await rememberCurrentEdit();
      await showWindow(windowStart(destination.page), { anchor, head: destination, focus: true });
    });
  }

  function shiftWindow(direction: number, replay?: EditorCommand) {
    const view = editor.current;
    if (!buffer || !view || !active || busy || processing.current || hex || viewport.current) return false;
    const start = Math.max(0, Math.min(buffer.start + direction * overlap, info.pageCount - bufferPages));
    if (start === buffer.start) return false;
    const caret = selection();
    const top = replay ? undefined : visiblePosition(view, buffer);
    const focus = view.hasFocus || view.dom.ownerDocument.activeElement === view.scrollDOM;
    if (top && !compareTextPoints(caret.anchor, caret.head) &&
        (caret.head.page < start || caret.head.page >= start + bufferPages)) {
      caret.anchor = top.point;
      caret.head = top.point;
    }
    void perform(async () => {
      await rememberCurrentEdit();
      await showWindow(start, { ...caret, top, replay, focus });
    });
    return true;
  }

  function checkScroll(direction: number) {
    const scroll = editor.current?.scrollDOM;
    if (!scroll || direction === 0 || viewport.current || searchOpen && scroll.ownerDocument.activeElement === searchField.current) return;
    const gap = direction < 0 ? scroll.scrollTop : scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
    if (gap <= scroll.clientHeight && scroll.clientHeight > 0) shiftWindow(direction);
  }

  function replaceExtended(text: string) {
    if (!editSurface || !writable || !buffer || busy || processing.current || !extendedAnchor.current) return false;
    const range = selection();
    const [from, to] = compareTextPoints(range.anchor, range.head) <= 0 ? [range.anchor, range.head] : [range.head, range.anchor];
    if (!compareTextPoints(from, to)) return false;
    const caret = { ...from, offset: from.offset + text.length };
    void perform(async () => {
      await rememberCurrentEdit();
      const raw = buffer.parts[0].raw;
      setDirtyPages(await api.replaceTextRange(info.id, from, to, restoreLineEndings(raw, text, preferredLineEnding(file))));
      await showWindow(windowStart(caret.page), { anchor: caret, head: caret, focus: true });
    });
    return true;
  }

  function nextMatch() {
    if (!query) return;
    const from = selection().head;
    void perform(async () => {
      await rememberCurrentEdit();
      const match = await api.findTextInPages(info.id, query, from) ??
        (compareTextPoints(from, documentStart) ? await api.findTextInPages(info.id, query, documentStart) : null);
      setMissing(!match);
      if (match) await showWindow(windowStart(match.from.page), { anchor: match.from, head: match.to });
    });
  }

  function closeSearch() {
    setSearchOpen(false);
    const view = editor.current;
    if (view) (editSurface ? view.contentDOM : view.scrollDOM).focus({ preventScroll: true });
  }

  async function save(sudoPassword?: string, closeAfterSaving = false) {
    if (!(closeAfterSaving ? editing : editSurface) || !writable || !dirty || missingFromDisk || busy || processing.current) return;
    const saved = await perform(async () => {
      const { head } = selection();
      await rememberCurrentEdit();
      const saved = await api.saveTextPages(info.id, sudoPassword);
      separateUndoGroup(editor.current);
      setInfo(saved);
      setDirtyPages(false);
      onSaved();
      if (!closeAfterSaving) {
        const caret = { ...head, page: Math.min(head.page, saved.pageCount - 1) };
        await showWindow(windowStart(caret.page, saved), { anchor: caret, head: caret, focus: true }, saved);
      }
    }, sudoPassword !== undefined);
    if (closeAfterSaving) {
      if (saved) onClose();
      else keepDraft();
    }
  }

  function close() {
    if (busy) return;
    if (dirty) setConfirm(true);
    else onClose();
  }

  function switchMode() {
    if (busy || !writable) return;
    setHex(false);
    setSearchOpen(false);
    onSwitchMode();
  }

  function openSearch() {
    setSearchOpen(true);
    searchField.current?.focus();
  }

  function keepDraft() {
    setConfirm(false);
    onCloseCanceled?.();
  }

  const toggleHex = () => setHex((value) => !value);
  const openEncoding = () => setEncodingOpen(true);
  const searchShortcut = showShortcut(shortcuts.documentSearch[0]);
  const hexShortcut = showShortcut(shortcuts.viewAsHex[0]);
  const hasJsonSyntax = !hex && !logSource && (syntax === "JSON" || syntaxInfo?.detected === "JSON");
  const showJsonPagingError = () => setError("JSON formatting requires the whole document. This file is open in pages.");
  const groups: MenuGroup[] = [...(hasJsonSyntax ? [{ label: "Edit", items: [
    { label: "Format JSON", Icon: Braces, shortcut: showShortcut(shortcuts.documentFormatJson[0]), run: showJsonPagingError },
  ] }] : []), { label: "Navigate", items: [
    ...(!hex ? [{ label: "Search", Icon: Search, shortcut: searchShortcut, run: openSearch }] : []),
    ...(editSurface ? [
      { label: "Go to matching delimiter", Icon: Brackets, shortcut: showShortcut(shortcuts.documentMatchDelimiter[0]),
        run: () => runStructureCommand(editor.current, "documentMatchDelimiter") },
      { label: "Expand selection", Icon: Maximize2, shortcut: showShortcut(shortcuts.documentExpandSelection[0]),
        run: () => runStructureCommand(editor.current, "documentExpandSelection") },
    ] : []),
    ...(hasViewerModes ? [
      { label: "Hex", Icon: Binary, shortcut: hexShortcut, run: toggleHex },
      { label: "Encoding", Icon: FileType, run: openEncoding },
    ] : []),
  ] }, ...(!hex ? [{ label: "Display", items: [
    { label: "Show whitespace", Icon: Pilcrow, shortcut: showShortcut(shortcuts.documentWhitespace[0]),
      checked: showTextWhitespace, checkbox: true, run: onToggleTextWhitespace },
    ...(logSource ? [{ label: "Wrap lines", checked: wrapLogLines, checkbox: true, run: () => setWrapLogLines((value) => !value) }] : []),
  ] }, { label: "Syntax", items: [
    { label: "Automatic", Icon: WandSparkles, run: () => setSyntax("auto") },
    { label: "Plain text", Icon: FileType, run: () => setSyntax("plain") },
    { label: "Choose syntax…", Icon: CodeXml, run: () => setSyntaxOpen(true) },
  ] }] : [])];

  const syntaxLabel = syntax === "auto" ? (logSource ? "JSON Lines" : t("Automatic ({0})", syntaxInfo?.detected ?? t("Plain text"))) :
    t(syntax === "plain" ? "Plain text" : syntax);
  const documentMenu = <div className="document-menu">
    <MainMenu label="Document menu" groups={groups} />
    <Button type="button" onClick={() => onOptions()}>
      <Settings2 aria-hidden="true" /><span className="viewer-compact-label">{t("Options")}</span>
    </Button>
  </div>;
  const searchControls = (!hex && (logSource || searchOpen)) && <form className={logSource ? "log-source-search" : "markdown-search document-search-toolbar"}
    onSubmit={(event) => {
      event.preventDefault();
      if (editSurface && !busy) rememberFieldValue("editor-search", query);
      nextMatch();
    }}>
    {logSource && <Search aria-hidden="true" />}
    {editSurface ? <HistoryField ref={searchField} historyKey="editor-search" historyLabel={t("Recent searches")}
      manualHistory type="search" aria-label={t("Search text")} value={query} maxLength={1024}
      onValueChange={(value) => { setQuery(value); setMissing(false); }} /> :
      <input ref={searchField} type="search" aria-label={t("Search text")} placeholder={logSource ? t("Search") : undefined}
        value={query} maxLength={1024} onFocus={logSource ? () => setSearchOpen(true) : undefined}
        onChange={(event) => { setQuery(event.target.value); setMissing(false); }} />}
    {(!logSource || query) && <Button type="submit" className="icon-button" aria-label={t("Find next")} tooltip={t("Find next")} disabled={busy || !query}>
      <ArrowDown aria-hidden="true" />
    </Button>}
    {missing && <span role="status">{t("No match")}</span>}
    {!logSource && <Button type="button" className="icon-button" aria-label={t("Close search")} onClick={closeSearch}>
      <X aria-hidden="true" />
    </Button>}
  </form>;

  const toolbar = <div className="text-toolbar document-search-toolbar">
    <Button type="button" shortcut={showShortcut(shortcuts.switchDocumentMode[0])} onClick={switchMode} disabled={busy || !writable}>
      {t(editSurface ? "Open in Viewer" : "Open in Editor")}
    </Button>
    {editSurface && <Button type="button" shortcut={showShortcut(shortcuts.saveText[0])} onClick={() => void save()}
      disabled={busy || !writable || !dirty || missingFromDisk}>{t("Save")}</Button>}
    {!hex && <Button type="button" aria-label={t("Syntax")} onClick={() => setSyntaxOpen(true)}>
      {syntaxLabel}
    </Button>}
    {showViewerToolbar && !editSurface && (!hex || hasViewerModes) && <div className="viewer-actions" role="group" aria-label={t("Viewer toolbar")}>
      {!hex && <Button type="button" className="icon-button" aria-label={t("Search")} shortcut={searchShortcut}
        aria-expanded={searchOpen} onClick={openSearch}>
        <Search aria-hidden="true" />
      </Button>}
      {hasViewerModes && <Button type="button" className="icon-button" aria-label={t("Hex")} shortcut={hexShortcut}
        aria-pressed={hex} onClick={toggleHex}>
        <Binary aria-hidden="true" />
      </Button>}
    </div>}
  </div>;

  return <section ref={section} hidden={!active} style={viewFontStyle(fontSize)}
    className={logSource ? "text-window log-source" : "text-window"} aria-label={logSource ? t("Source") : file.name} tabIndex={-1}
    data-editing={editSurface} data-text-surface={fontView} data-font-zoom={fontView} data-help-topic={editSurface ? "editor" : "viewer"}
    onScrollCapture={(event) => {
      const scroll = editor.current?.scrollDOM;
      if (!scroll || event.target !== scroll) return;
      const direction = Math.sign(scroll.scrollTop - scrollBefore.current);
      scrollBefore.current = scroll.scrollTop;
      checkScroll(direction);
    }}
    onWheelCapture={(event) => {
      if (!editor.current?.dom.contains(event.target as Node)) return;
      const direction = Math.sign(event.deltaY);
      requestAnimationFrame(() => checkScroll(direction));
    }}
    onPointerDownCapture={(event) => {
      if (event.button === 0 && editor.current?.contentDOM.contains(event.target as Node)) extendedAnchor.current = null;
    }}
    onPasteCapture={(event) => {
      if (editor.current?.dom.contains(event.target as Node) && replaceExtended(event.clipboardData.getData("text/plain"))) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}
    onKeyDownCapture={(event) => {
      if (confirm || sudo || syntaxOpen || encodingOpen || event.nativeEvent.isComposing) return;
      if ((event.target as Element).closest?.("[role=menu], [role=menubar]")) return;
      const shortcut = eventShortcut(event);
      if (!shortcut) return;
      const base = shortcut.replace(/\bShift\+/, "");
      const handler = bindingMatches(shortcuts.saveText, shortcut) ? () => void save() :
        bindingMatches(shortcuts.cancelText, shortcut) || bindingMatches(shortcuts.closeText, shortcut) ? searchOpen ? closeSearch : close :
        bindingMatches(shortcuts.switchDocumentMode, shortcut) ? () => { if (!event.repeat) switchMode(); } :
        hasViewerModes && bindingMatches(shortcuts.viewAsHex, shortcut) ? () => { if (!event.repeat) toggleHex(); } :
        !hex && bindingMatches(shortcuts.documentSearch, shortcut) ? openSearch :
        !hex && bindingMatches(shortcuts.documentWhitespace, shortcut) ? () => { if (!event.repeat) onToggleTextWhitespace(); } :
        hasJsonSyntax && bindingMatches(shortcuts.documentFormatJson, shortcut) ? showJsonPagingError :
        editSurface && event.target !== searchField.current && bindingMatches(shortcuts.documentMatchDelimiter, shortcut) ?
          () => runStructureCommand(editor.current, "documentMatchDelimiter") :
        editSurface && event.target !== searchField.current && bindingMatches(shortcuts.documentExpandSelection, shortcut) ?
          () => runStructureCommand(editor.current, "documentExpandSelection") :
        !hex && event.target !== searchField.current && (bindingMatches(shortcuts.documentStart, shortcut) || bindingMatches(shortcuts.documentStart, base)) ?
          () => goTo(documentStart, event.shiftKey) :
        !hex && event.target !== searchField.current && (bindingMatches(shortcuts.documentEnd, shortcut) || bindingMatches(shortcuts.documentEnd, base)) ?
          () => goTo({ page: last, offset: Number.POSITIVE_INFINITY }, event.shiftKey) : undefined;
      if (handler) {
        event.preventDefault();
        event.stopPropagation();
        handler();
        return;
      }
      const view = editor.current;
      if (!view?.dom.contains(event.target as Node) || event.ctrlKey || event.metaKey || event.altKey) return;
      const inserted = event.key === "Backspace" || event.key === "Delete" ? "" : event.key === "Enter" ? "\n" :
        event.key.length === 1 ? event.key : undefined;
      if (inserted !== undefined && replaceExtended(inserted)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!event.shiftKey) extendedAnchor.current = null;
      const motion = movement[event.key as keyof typeof movement];
      if (!motion || !editSurface) return;
      const [direction, move, extend] = motion;
      const { doc, selection: cursor } = view.state;
      const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
      const position = horizontal ? cursor.main.head : doc.lineAt(cursor.main.head).number;
      const boundary = direction < 0 ? Number(!horizontal) : horizontal ? doc.length : doc.lines;
      if (position === boundary && shiftWindow(direction, event.shiftKey ? extend : move)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}>
    {logSource && active && logControls && createPortal(<>
      {documentMenu}
      <div className="log-source-options">
        <Button type="button" className="log-syntax-control" aria-label={t("Syntax")} onClick={() => setSyntaxOpen(true)}>
          {syntaxLabel}<ChevronDown aria-hidden="true" />
        </Button>
        {searchControls}
      </div>
    </>, logControls)}
    {!logSource && <header className="document-heading viewer-controls">
      {documentMenu}
      {toolbar}
      {!editing && <div className="viewer-hex-slot" ref={setHexControls} />}
      <div className="document-path">
        <h2 data-tooltip={path}>{path}</h2>
        <Button type="button" className="icon-button" aria-label={t("Copy file path")} onClick={() => onCopyPath(path)}>
          <Copy aria-hidden="true" />
        </Button>
      </div>
      <div className="document-status">
        {!hex && <>
          {hasViewerModes ? <ViewerEncodingButton value={textEncodingLabels[info.encoding]} onClick={openEncoding} /> :
            <span>{textEncodingLabels[info.encoding]}</span>}
          <span>{t("{0} bytes", info.length.toLocaleString(locale()))}</span>
        </>}
        {(busy || dirty) && <span className="document-modified" role="status">{t(busy ? "Working…" : "Modified")}</span>}
      </div>
      <Button type="button" className="icon-button" data-close-document aria-label={t("Close document")} onClick={close} disabled={busy}>
        <X aria-hidden="true" />
      </Button>
    </header>}
    {encodingOpen && hasViewerModes && <EncodingDialog onClose={() => setEncodingOpen(false)} onChange={(value) => {
      setHex(false);
      onEncodingChange(value);
    }} />}
    {!logSource && searchControls}
    {missingFromDisk && editing && <DeletedDocumentNotice file={file} busy={busy} onSave={async (path) => {
      await rememberCurrentEdit();
      await api.saveTextPagesCopy(info.id, path);
      onSavedCopy?.(path);
    }} />}
    {error && <div className="pane-error"><span role="alert">{errorText(error)}</span>
      {file.place.kind === "ssh" && editSurface && dirty && isPermissionError(error) &&
        <Button type="button" onClick={() => setSudo(true)}>{t("Save with sudo…")}</Button>}
    </div>}
    {hex ? <HexViewer file={file} revision={0} controlsTarget={hexControls} /> :
      buffer && <div className="source-surface">
        <CodeSurface file={file} editing={editing} viewingDraft={viewingDraft} locked={busy || editing && !writable} active={active} firstLine={buffer.firstLine}
          textMenu={{ binding: shortcuts.documentTextContextMenu, copyBinding: shortcuts.documentCopy, reportError: setError }}
          wrapLines={!logSource || wrapLogLines} allowFolding={!logSource} pageStart={buffer.start} partialEnd={buffer.start + buffer.parts.length < info.pageCount}
          syntaxOverride={syntax} onSyntaxInfo={setSyntaxInfo}
          showSearchSelection={searchOpen} searchQuery={query}
          fontSize={fontSize} value={buffer.parts.map(({ text }) => text).join("")} onChange={(_, changes) =>
            setBuffer((current) => current && applyTextChanges(current, changes))} indentationShortcuts={shortcuts}
          onEditorView={(view) => { editor.current = view; }}
          textTabWidth={textTabWidth} showTextWhitespace={showTextWhitespace} />
      </div>}
    {logSource && <footer className="log-source-status">
      <span>{textEncodingLabels[info.encoding]}</span><span>{syntaxLabel}</span>
    </footer>}
    {syntaxOpen && <SyntaxPicker syntax={syntax} editing={editSurface}
      onSelect={(choice) => { setSyntax(choice); setSyntaxOpen(false); }}
      onClose={() => setSyntaxOpen(false)} />}
    {confirm && createPortal(<UnsavedTextDialog name={file.name} saving={busy} canSave={editing && dirty && writable && !missingFromDisk}
      onKeepEditing={keepDraft} onDiscard={onClose} onSave={() => void save(undefined, true)} />, owner.body)}
    {sudo && file.place.kind === "ssh" && <SudoDialog operation="save" address={file.place.address} path={path}
      onClose={() => setSudo(false)} onConfirm={save} />}
  </section>;
}
