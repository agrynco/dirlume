import { countText, errorText, locale, t } from "./i18n";
import { Message } from "./Message";
import { Button } from "./Button";
import { ComparisonFilePath } from "./ComparisonFilePath";
import { createPortal } from "react-dom";
import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Text, type ChangeSet } from "@codemirror/state";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Binary, Bookmark, Braces, Brackets, CircleAlert, CodeXml, Copy, Eye,
  ArrowLeftToLine, ArrowRightToLine, FileType, ListEnd, ListStart, ListTree, Maximize2, Pencil, Pilcrow, Redo2, Save, ScanText, Search, Settings2,
  Undo2, WandSparkles, X, type LucideIcon } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import { api, describeError, documentPath, isPermissionError, openPlaceTextPages, readPlaceBytes, readPlacePreviewBytes, readPlaceText, savePlaceText, textEncodingLabels, watchDirectory, writableTextPlace, type BytePage, type NamedFile, type TextDocument, type TextPages } from "./api";
import { BinaryPreview, looksBinary } from "./BinaryPreview";
import { Dialog } from "./Dialog";
import { DeletedDocumentNotice } from "./DeletedDocumentNotice";
import { DialogDisclosure, DialogIconButton } from "./DialogActions";
import { LogViewer } from "./DiagnosticLog";
import { SudoDialog } from "./SudoDialog";
import { UnsavedTextDialog } from "./UnsavedTextDialog";
import { HexViewer } from "./HexViewer";
import { HistoryField, rememberFieldValue } from "./HistoryField";
import { isMarkdownFile, type MarkdownPosition } from "./markdown";
import type { TaskMarker } from "./MarkdownPreview";
import { useMarkdownSearch } from "./MarkdownSearch";
import { useDocumentOwner } from "./documentOwner";
import { MainMenu, type MenuAction, type MenuGroup } from "./MainMenu";
import { ContextMenuAction, FileContextMenu } from "./FileContextMenu";
import type { SourceActions, SourceStatus } from "./CodeSurface";
import { bookmarkPath, bookmarksForFile, lineFingerprint, trackLineBookmarks, type BookmarkJump, type BookmarkResult,
  type FileBookmark, type LineFileBookmark, type MarkdownAnchor } from "./fileBookmarks";
import { captureMarkdownAnchor, locateMarkdownAnchor, markdownSelection } from "./markdownBookmarks";
import { bindingMatches, eventShortcut, showShortcut, type Bindings, type Command } from "./preferences";
import { isLightTheme, type BaseTheme, type Palette } from "./appearance";
import { viewFontStyle, type ViewFontSizes } from "./viewFonts";
import { normalized, preferredLineEnding, restoreLineEndings } from "./textFormat";
import { jsonFormatChanges } from "./jsonFormat";
import type { CompareRequest, DiffResult } from "./compare.worker";
import { DiffHorizontalScroll, DiffRows } from "./DiffRows";
import { SplitDivider } from "./SplitDivider";
import { PathField } from "./PathField";
import { EncodingDialog, ViewerEncodingButton } from "./ViewerEncoding";
import { hasThemedWindowFrame, WindowControls } from "./WindowControls";
import type { Sheet } from "read-excel-file/browser";
import { editorLanguage, runCodeAnalysis, type CodeNavigation, type EditorFinding, type EditorJump } from "./editorAnalysis";
import type { EditorTarget } from "./editorProject";
import { EditorSymbols } from "./EditorSymbols";
import { EditorProblems } from "./EditorProblems";
import { diagnosticsLanguage, getEditorFindings } from "./editorDiagnostics";

const CodeSurface = lazy(() => import("./CodeSurface"));
const SyntaxPicker = lazy(() => import("./SyntaxPicker"));
const MarkdownPreview = lazy(() => import("./MarkdownPreview").then(({ MarkdownPreview }) => ({ default: MarkdownPreview })));
const PagedTextWindow = lazy(() => import("./PagedTextWindow").then(({ PagedTextWindow }) => ({ default: PagedTextWindow })));
const WorkbookView = lazy(() => import("./WorkbookView").then(({ WorkbookView }) => ({ default: WorkbookView })));

function sameDiskContents(previous: TextDocument | null, next: TextDocument) {
  return previous?.text === next.text && previous.encoding === next.encoding && previous.revision === next.revision;
}

const wholeTextLimit = 8 * 1024 * 1024;
const usableViewerText = (text: string) => !/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/u.test(text);

type TextWindowProps = Omit<Parameters<typeof WholeTextWindow>[0],
  "openPaged" | "encodingSelection" | "onEncodingChange" | "initialBinary">;

export function TextWindow({ diagnosticLog, onMoveLogToMain, ...props }: TextWindowProps & {
  diagnosticLog?: boolean;
  onMoveLogToMain?: () => void;
}) {
  if (diagnosticLog) return <LogViewer file={props.file} active={props.active} shortcuts={props.shortcuts}
    fontSize={props.fontSizes.viewer} textTabWidth={props.textTabWidth} showTextWhitespace={props.showTextWhitespace}
    showViewerToolbar={props.showViewerToolbar}
    onToggleTextWhitespace={props.onToggleTextWhitespace} onOptions={() => props.onOptions("viewer")}
    onCopyPath={props.onCopyPath} onClose={props.onClose} onMoveToMain={onMoveLogToMain} />;
  return <StandardTextWindow {...props} />;
}

function StandardTextWindow(props: TextWindowProps) {
  const { file, editing, viewingDraft, active, fontSizes, onClose } = props;
  const fileKey = JSON.stringify([documentPath(file), file.driveItem, editing]);
  const [encoding, setEncoding] = useState({ fileKey, name: "" });
  const selectedEncoding = encoding.fileKey === fileKey ? encoding.name : "";
  const onEncodingChange = (name: string) => setEncoding({ fileKey, name });
  const key = selectedEncoding || (!editing && /\.xlsx$/i.test(file.name)) ? null : fileKey;
  const [opened, setOpened] = useState<{ key: string; pages: TextPages | null; binary?: BytePage }>();
  const request = useRef<AbortController | null>(null);

  function releasePages(id: number) {
    void api.closeTextPages(id).catch(() => undefined);
  }

  useEffect(() => {
    if (key === null) { setOpened(undefined); return; }
    const current = new AbortController();
    request.current = current;
    const open = async () => {
      // Probe binary files before a paged text reader can start a remote snapshot.
      const firstPage = editing ? undefined : await readPlaceBytes(file, 0).catch(() => undefined);
      if (current.signal.aborted) return;
      if (firstPage && firstPage.length > wholeTextLimit && looksBinary(firstPage)) {
        setOpened({ key, pages: null, binary: firstPage });
        return;
      }
      const pages = await openPlaceTextPages(file, editing);
      if (!current.signal.aborted && pages && !editing) {
        const sample = await api.readTextWindow(pages.id, 0, 1).catch(() => []);
        const firstText = sample?.[0];
        // A binary file can begin with a printable header.
        if (!firstText || !usableViewerText(firstText.text)) {
          releasePages(pages.id);
          if (!current.signal.aborted) setOpened({ key, pages: null, binary: firstPage });
          return;
        }
      }
      if (current.signal.aborted) { if (pages) releasePages(pages.id); }
      else setOpened({ key, pages });
    };
    void open().catch(() => { if (!current.signal.aborted) setOpened({ key, pages: null }); });
    return () => current.abort();
  }, [key, file, editing]);
  const openedId = opened?.pages?.id;
  useEffect(() => () => { if (openedId !== undefined) releasePages(openedId); }, [openedId]);

  async function openPaged(password?: string) {
    const current = request.current;
    if (!key || !current || current.signal.aborted) return false;
    const pages = await openPlaceTextPages(file, editing, password);
    if (!pages) return false;
    if (current.signal.aborted) releasePages(pages.id);
    else setOpened({ key, pages });
    return true;
  }

  if (key !== null && opened?.key !== key) {
    return <section hidden={!active} className="text-window" aria-label={file.name}>
      <div className="dialog-body">
        <span role="status">{t("Loading…")}</span>
        <Button type="button" data-close-document onClick={onClose}>{t("Close document")}</Button>
      </div>
    </section>;
  }
  if (key !== null && opened?.pages) return <Suspense>
    <PagedTextWindow key={opened.pages.id} initial={opened.pages} {...props} fontSize={fontSizes[editing && !viewingDraft ? "editor" : "viewer"]}
      onEncodingChange={onEncodingChange} />
  </Suspense>;
  return <WholeTextWindow {...props} openPaged={openPaged} encodingSelection={selectedEncoding} onEncodingChange={onEncodingChange}
    initialBinary={key !== null && opened?.key === key ? opened.binary : undefined} />;
}

function WholeTextWindow({ file, editing, viewingDraft = false, active, theme, shortcuts, fontSizes, viewerContentWidth, viewerMarkdownContentWidth,
  showViewerToolbar, mermaidScale, colors,
  textTabWidth, showTextWhitespace, onToggleTextWhitespace,
  onOptions, onCopyPath, onSwitchMode, position, canGoBack, canGoForward, onNavigate, onOpenDocument, onDirtyChange, onSaved, onClose, onCloseCanceled,
  fileBookmarks, draftLineBookmarks, bookmarkJump, onBookmark, onUpdateLineBookmarks, onResetLineBookmarks,
  onFileBookmarks, openPaged, encodingSelection, onEncodingChange, initialBinary,
  editorNavigation, missingFromDisk, onSavedCopy }: {
  file: NamedFile;
  missingFromDisk?: boolean;
  onSavedCopy?: (path: string) => void;
  editing: boolean;
  active: boolean;
  theme: BaseTheme;
  shortcuts: Bindings;
  fontSizes: ViewFontSizes;
  textTabWidth: number;
  showTextWhitespace: boolean;
  onToggleTextWhitespace: () => void;
  viewerContentWidth?: number;
  viewerMarkdownContentWidth?: number | "full";
  showViewerToolbar: boolean;
  mermaidScale?: number;
  colors?: Palette;
  onOptions: (section?: "editor" | "viewer") => void;
  onCopyPath: (path: string) => void;
  viewingDraft?: boolean;
  onSwitchMode: (options?: { reopenAsViewer?: boolean }) => void;
  position?: MarkdownPosition;
  canGoBack: boolean;
  canGoForward: boolean;
  onNavigate: (direction: "back" | "forward", scrollTop: number) => void;
  onOpenDocument: (file: NamedFile, newTab: boolean, position: MarkdownPosition | undefined, scrollTop: number) => void;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onClose: () => void;
  onCloseCanceled: () => void;
  fileBookmarks: readonly FileBookmark[];
  draftLineBookmarks?: readonly LineFileBookmark[];
  bookmarkJump?: BookmarkJump;
  onBookmark: (bookmark: FileBookmark) => void;
  onUpdateLineBookmarks: (path: string, change: (bookmarks: readonly LineFileBookmark[]) => LineFileBookmark[]) => void;
  onResetLineBookmarks: () => void;
  onFileBookmarks: () => void;
  openPaged: (password?: string) => Promise<boolean>;
  encodingSelection: string;
  onEncodingChange: (encoding: string) => void;
  initialBinary?: BytePage;
  editorNavigation?: {
    jump?: EditorJump;
    canBack: boolean;
    symbolsOpen: boolean;
    setSymbolsOpen: (open: boolean) => void;
    problemsOpen: boolean;
    setProblemsOpen: (open: boolean) => void;
    shellCheck: boolean;
    roslynChecks: boolean;
    follow: (target: EditorTarget, origin: number) => void;
    back: () => void;
  };
}) {
  const owner = useDocumentOwner();
  const [document, setDocument] = useState<TextDocument | null>(null);
  const [text, setText] = useState("");
  const [encodingOpen, setEncodingOpen] = useState(false);
  const [previewSelected, setPreview] = useState(!editing && (!bookmarkJump || "anchor" in bookmarkJump) && isMarkdownFile(file.name));
  const isMarkdown = isMarkdownFile(file.name);
  const preview = previewSelected || (isMarkdown && viewingDraft);
  const editSurface = editing && !viewingDraft;
  const [htmlFormatting, setHtmlFormatting] = useState(true);
  const [hex, setHex] = useState(false);
  const [hexControls, setHexControls] = useState<HTMLDivElement | null>(null);
  const [binary, setBinary] = useState(initialBinary);
  const firstBinary = useRef(initialBinary);
  const [alternateText, setAlternateText] = useState<{ encoding: string; bytes: number }>();
  const [workbook, setWorkbook] = useState<Sheet[]>();
  const [syntax, setSyntax] = useState("auto");
  const [syntaxInfo, setSyntaxInfo] = useState<{ detected: string | undefined; unavailable: boolean }>();
  const [jsonPreview, setJsonPreview] = useState<string>();
  const [formatError, setFormatError] = useState("");
  const [choosingSyntax, setChoosingSyntax] = useState(false);
  const syntaxButton = useRef<HTMLButtonElement>(null);
  const syntaxOpener = useRef<HTMLElement | null>(null);
  const [sourceStatus, setSourceStatus] = useState<SourceStatus>({ line: 1, column: 1, canUndo: false, canRedo: false });
  const [targetSearch, setTargetSearch] = useState("");
  const [targetPicker, setTargetPicker] = useState<{ targets: EditorTarget[]; origin: number; navigation: CodeNavigation }>();
  const [diagnostics, setDiagnostics] = useState<{ key: string; text: string; findings?: EditorFinding[]; error?: string }>();
  const pendingTarget = useRef<AbortController | null>(null);
  const pendingSelection = useRef<AbortController | null>(null);
  const [bookmarkResult, setBookmarkResult] = useState<BookmarkResult>();
  const [missingAnchor, setMissingAnchor] = useState<number>();
  const [hasBookmarkSelection, setHasBookmarkSelection] = useState(false);
  const menuSelection = useRef<Range | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<{
    x: number; y: number; range: Range; text: string; anchor: MarkdownAnchor; path: string;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [missingText, setMissingText] = useState(false);
  const [readError, setReadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [sudoAction, setSudoAction] = useState<"read" | "save" | null>(null);
  const [deniedWrite, setDeniedWrite] = useState<string | null>(null);
  const diskBusy = useRef(false);
  const diskOperation = useRef(0);
  const lastDiskContents = useRef<TextDocument | null>(null);
  const [externalChange, setExternalChange] = useState(false);
  const [reloadingDisk, setReloadingDisk] = useState(false);
  const [reloadError, setReloadError] = useState("");
  const [sourceRevision, setSourceRevision] = useState(0);
  const [hexRevision, setHexRevision] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const dirty = Boolean(document && normalized(document.text) !== text);
  const markdownSource = document && !dirty ? document.text : text;
  const writable = !alternateText && writableTextPlace(file.place, file.extension);
  const path = documentPath(file);
  const filenameStart = path.endsWith(file.name) ? path.length - file.name.length : path.lastIndexOf("/") + 1;
  const section = useRef<HTMLElement>(null);
  const sourceActions = useRef<SourceActions>(null);
  const markdownScroll = useRef<HTMLDivElement>(null);
  const [markdownContent, setMarkdownContent] = useState<HTMLDivElement | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const markdownVisible = Boolean(document && preview && !hex);
  const markdownViewer = markdownVisible && !editSurface;
  const markdownReader = isMarkdown && !editing;
  const contentWidth = markdownViewer ? viewerMarkdownContentWidth ?? viewerContentWidth : viewerContentWidth;
  const sourceVisible = Boolean(document && !preview && !hex);
  const canFormatJson = sourceVisible && (syntax === "JSON" || syntaxInfo?.detected === "JSON");
  const canAnalyzeCode = editSurface && sourceVisible && syntax !== "plain" && editorLanguage(file.name) !== null;
  const canCheckCode = editSurface && sourceVisible && syntax !== "plain" && diagnosticsLanguage(file.name) !== null;
  const symbolsOpen = !!editorNavigation?.symbolsOpen;
  const problemsOpen = !!editorNavigation?.problemsOpen;
  const shellCheck = editorNavigation?.shellCheck ?? false;
  const roslynChecks = editorNavigation?.roslynChecks ?? false;
  const diagnosticsKey = JSON.stringify([path, shellCheck, roslynChecks]);
  const currentDiagnostics = diagnostics?.key === diagnosticsKey && diagnostics.text === text ? diagnostics : undefined;
  const localBookmarkPath = !hex && jsonPreview === undefined && (!editing || file.place.kind === "local") ? bookmarkPath(file) : null;
  const fileLineBookmarks = useMemo(() => localBookmarkPath ? draftLineBookmarks ?? bookmarksForFile(fileBookmarks, localBookmarkPath) : undefined,
    [localBookmarkPath, draftLineBookmarks, fileBookmarks]);
  const bookmarkLines = useMemo(() => fileLineBookmarks && new Set(fileLineBookmarks.map(({ line }) => line)), [fileLineBookmarks]);
  const search = useMarkdownSearch(markdownContent, markdownScroll, searchOpen ? searchQuery.trim() : "",
    active && markdownViewer, markdownSource, htmlFormatting);
  const byteSize = useMemo(() => {
    if (!document) return undefined;
    const { encoding, text } = document;
    return encoding.startsWith("utf16") ? text.length * 2 + 2 :
      new TextEncoder().encode(text).length + (encoding === "utf8_bom" ? 3 : 0);
  }, [document]);
  const fileSize = binary?.length ?? alternateText?.bytes ?? byteSize;
  const currentEncoding = document && (alternateText?.encoding ?? textEncodingLabels[document.encoding]);
  const fontView = hex ? "hex" : preview && !binary ? "markdown" : editSurface ? "editor" : "viewer";
  const fontSize = fontSizes[fontView];
  const light = isLightTheme(theme);

  useEffect(() => {
    if (active) { setTargetSearch(""); setTargetPicker(undefined); }
    return () => {
      pendingTarget.current?.abort();
      pendingSelection.current?.abort();
    };
  }, [active, file, text]);

  useEffect(() => {
    if (!active || !canCheckCode) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      if (new TextEncoder().encode(text).length > 512 * 1024) {
        setDiagnostics({ key: diagnosticsKey, text, error: "This file is too large for live analysis." });
        return;
      }
      void getEditorFindings(file.name, text, { shell: shellCheck, roslyn: roslynChecks }, request.signal)
        .then((findings) => { if (!request.signal.aborted) setDiagnostics({ key: diagnosticsKey, text, findings }); })
        .catch((failure) => {
          if (!request.signal.aborted) {
            const message = failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "";
            setDiagnostics({ key: diagnosticsKey, text, error: message || "Could not check this file." });
          }
        });
    }, 350);
    return () => { clearTimeout(timer); request.abort(); };
  }, [active, canCheckCode, diagnosticsKey, file.name, roslynChecks, shellCheck, text]);

  function closeSymbols() {
    editorNavigation?.setSymbolsOpen(false);
    sourceActions.current?.focus();
  }

  function toggleSymbols() {
    if (symbolsOpen) closeSymbols();
    else {
      editorNavigation?.setSymbolsOpen(true);
      requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(".editor-symbols h3")?.focus());
    }
  }

  function toggleProblems() {
    editorNavigation?.setProblemsOpen(!problemsOpen);
    if (problemsOpen) sourceActions.current?.focus();
    else requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(".editor-problems h3")?.focus());
  }

  function followReference(offset: number, navigation: CodeNavigation = "implementation") {
    const surface = sourceActions.current;
    if (!surface || !editorNavigation) return;
    pendingTarget.current?.abort();
    const request = new AbortController();
    pendingTarget.current = request;
    const origin = surface.caret();
    setTargetPicker(undefined);
    setTargetSearch(navigation === "usages" ? "Finding usages…" : "Finding source…");
    const source = surface.documentText();
    void import("./editorProject").then(({ editorProjectTargets }) => editorProjectTargets(file, source, offset, request.signal, navigation))
      .then((targets) => {
        if (request.signal.aborted) return;
        setTargetSearch(targets.length ? "" : navigation === "usages" ? "No usages found." : "No source target found.");
        if (navigation !== "usages" && targets.length === 1) editorNavigation.follow(targets[0], origin);
        else if (targets.length) setTargetPicker({ targets, origin, navigation });
      })
      .catch(() => { if (!request.signal.aborted) setTargetSearch("Could not find the source target."); });
  }

  function expandSelection() {
    if (!canAnalyzeCode || editorLanguage(file.name) !== "csharp") {
      sourceActions.current?.structure("documentExpandSelection");
      return;
    }
    const range = sourceActions.current?.range();
    if (!range) return;
    pendingSelection.current?.abort();
    const request = new AbortController();
    pendingSelection.current = request;
    void runCodeAnalysis({ source: { path: "/" + file.name, text }, root: "/", sources: [], ignoreCase: false,
      selection: { from: range.from, to: range.to } }, request.signal).then(({ selection }) => {
      const current = sourceActions.current?.range();
      if (selection && current?.from === range.from && current.to === range.to && !request.signal.aborted) sourceActions.current?.selectRange(selection);
    }).catch(() => {});
  }

  useLayoutEffect(() => {
    if (active) section.current?.focus({ preventScroll: true });
  }, [active]);

  useLayoutEffect(() => {
    if (active && viewingDraft && markdownContent) markdownScroll.current?.focus({ preventScroll: true });
  }, [active, viewingDraft, markdownContent]);

  useEffect(() => {
    if (position && isMarkdown) {
      setPreview(true);
      setHex(false);
    }
  }, [position, isMarkdown]);

  useEffect(() => {
    if (!bookmarkJump) return;
    setJsonPreview(undefined);
    setPreview("anchor" in bookmarkJump);
    setHex(false);
  }, [bookmarkJump]);

  useEffect(() => {
    if (!active || !markdownViewer || !localBookmarkPath || !markdownContent) {
      menuSelection.current = null;
      setSelectionMenu(null);
      setHasBookmarkSelection(false);
      return;
    }
    const update = () => setHasBookmarkSelection(Boolean(markdownSelection(markdownContent) ||
      (owner.getSelection()?.isCollapsed && menuSelection.current)));
    owner.addEventListener("selectionchange", update);
    update();
    return () => owner.removeEventListener("selectionchange", update);
  }, [active, markdownViewer, localBookmarkPath, markdownContent, owner]);

  useLayoutEffect(() => {
    const viewport = markdownScroll.current;
    if (!active || !markdownViewer || !markdownContent || !viewport || !bookmarkJump || !("anchor" in bookmarkJump)) return;
    const range = locateMarkdownAnchor(markdownContent, bookmarkJump.anchor);
    setMissingAnchor(range ? undefined : bookmarkJump.request);
    if (!range) return;
    const bounds = range.getClientRects()[0];
    if (bounds) viewport.scrollTop += bounds.top - viewport.getBoundingClientRect().top - viewport.clientHeight / 3;
    const view = owner.defaultView as (Window & typeof globalThis) | null;
    if (view && typeof view.Highlight === "function" && view.CSS.highlights) {
      view.CSS.highlights.set("markdown-bookmark", new view.Highlight(range));
      return () => { view.CSS.highlights.delete("markdown-bookmark"); };
    }
    const selection = owner.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return () => { if (selection?.rangeCount && selection.getRangeAt(0) === range) selection.removeRange(range); };
  }, [active, markdownViewer, markdownContent, markdownSource, htmlFormatting, bookmarkJump, owner]);

  useLayoutEffect(() => {
    if (active && (markdownViewer || sourceVisible) && searchOpen) searchField.current?.focus();
  }, [active, markdownViewer, sourceVisible, searchOpen]);

  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => { reportDirty.current(dirty); }, [dirty]);

  function replaceDocument(value: TextDocument) {
    lastDiskContents.current = value;
    setExternalChange(false);
    setDocument(value);
    setText(normalized(value.text));
    setJsonPreview(undefined);
    setFormatError("");
    setReadError("");
    setError("");
  }

  const observeDisk = useEffectEvent((value: TextDocument) => {
    setReadError("");
    if (sameDiskContents(lastDiskContents.current, value)) return;
    if (!editing || !document) replaceDocument(value);
    else {
      lastDiskContents.current = value;
      setExternalChange(!sameDiskContents(document, value));
    }
  });

  useEffect(() => {
    let stopped = false;
    const request = new AbortController();
    let reading = false;
    let timer: number | undefined;
    let fallback: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), 150);
    };
    async function refresh() {
      if (stopped) return;
      if (reading || diskBusy.current) { schedule(); return; }
      const operation = diskOperation.current;
      reading = true;
      const current = () => !stopped && operation === diskOperation.current;
      const clearPreview = () => {
        lastDiskContents.current = null;
        setDocument(null);
        setAlternateText(undefined);
        setWorkbook(undefined);
        setBinary(undefined);
      };
      async function showBytes(originalError = "", page?: BytePage) {
        let failure = originalError;
        if (!page) {
          try {
            page = await readPlaceBytes(file, 0);
          } catch (error) {
            failure ||= describeError(error);
          }
        }
        if (!current()) return;
        clearPreview();
        setBinary(page);
        setReadError(page ? "" : failure);
      }
      let textFailure = "";
      try {
        if (firstBinary.current && !encodingSelection) {
          const page = firstBinary.current;
          firstBinary.current = undefined;
          await showBytes("", page);
          return;
        }
        const spreadsheet = !editing && !encodingSelection && /\.xlsx$/i.test(file.name);
        if (!spreadsheet && !encodingSelection) {
          try {
            const value = await readPlaceText(file, undefined, editing ? "editor" : "viewer");
            if (editing || usableViewerText(value.text)) {
              if (current()) {
                setAlternateText(undefined);
                setWorkbook(undefined);
                setBinary(undefined);
                observeDisk(value);
              }
              return;
            }
          } catch (error) {
            textFailure = describeError(error);
            if (editing || (file.place.kind === "ssh" && isPermissionError(textFailure))) throw error;
          }
        }
        if (!current()) return;
        if (!spreadsheet && !encodingSelection && textFailure === "Text files can be at most 8 MiB.") {
          const page = await readPlaceBytes(file, 0).catch(() => undefined);
          if (page && looksBinary(page)) { await showBytes("", page); return; }
        }
        const bytes = await readPlacePreviewBytes(file);
        if (!(bytes instanceof ArrayBuffer)) throw new Error(textFailure || t("Could not read this file."));
        const length = bytes.byteLength;
        if (!current()) return;
        if (spreadsheet) {
          const sheets = await (await import("./WorkbookView")).readWorkbookPreview(bytes, request.signal);
          if (!current()) return;
          if (!sheets) { await showBytes(); return; }
          clearPreview();
          setWorkbook(sheets);
          setReadError("");
        } else {
          const value = (await import("./decodeViewerText")).decodeViewerText(bytes, encodingSelection);
          if (!current()) return;
          if (!value) { await showBytes(); return; }
          clearPreview();
          replaceDocument({ text: value.text, encoding: "utf8" });
          setAlternateText({ encoding: value.encoding, bytes: length });
          setReadError("");
        }
      } catch (error) {
        const reason = describeError(error);
        if (current() && !editing && !(file.place.kind === "ssh" && isPermissionError(reason))) {
          await showBytes(textFailure || reason);
        } else if (current()) {
          if (!editing) clearPreview();
          setReadError(reason);
        }
      } finally {
        reading = false;
        if (!stopped && operation !== diskOperation.current) schedule();
        else if (!stopped && !editing && file.place.kind === "local") setHexRevision((revision) => revision + 1);
      }
    }
    const watch = file.place.kind === "local" ? watchDirectory(file.place.path, schedule, file.name) : undefined;
    if (watch) {
      void watch.ready.then(refresh, () => {
        if (stopped) return;
        fallback = window.setInterval(schedule, 2000);
        void refresh();
      });
    } else void refresh();
    return () => {
      stopped = true;
      request.abort();
      window.clearTimeout(timer);
      window.clearInterval(fallback);
      watch?.stop();
    };
  }, [file, editing, encodingSelection]);


  function keepEditing() {
    if (diskBusy.current) return;
    setExternalChange(false);
    setReloadError("");
  }

  async function reloadFromDisk() {
    if (diskBusy.current) return;
    diskBusy.current = true;
    diskOperation.current++;
    setReloadingDisk(true);
    setReloadError("");
    try {
      replaceDocument(await readPlaceText(file, undefined, editing ? "editor" : "viewer"));
      onResetLineBookmarks();
      setSourceRevision((revision) => revision + 1);
      setSourceStatus({ line: 1, column: 1, canUndo: false, canRedo: false });
    } catch (error) {
      setReloadError(describeError(error));
    } finally {
      diskBusy.current = false;
      setReloadingDisk(false);
    }
  }

  async function write(updated: string, sudoPassword?: string, closeAfterSaving = false) {
    if (!document || diskBusy.current || !writable) return;
    diskBusy.current = true;
    diskOperation.current++;
    setSaving(true);
    setError("");
    if (sudoPassword === undefined) setDeniedWrite(null);
    try {
      const saved = await savePlaceText(file, document, updated, sudoPassword);
      sourceActions.current?.separateUndoGroup();
      replaceDocument(saved);
      setDeniedWrite(null);
      onSaved();
      // A small document can cross the paging threshold after an edit.
      if (closeAfterSaving) onClose();
      else if (updated.length >= 2 * 1024 * 1024) await openPaged(sudoPassword).catch(() => false);
    } catch (error) {
      const message = describeError(error);
      setError(message);
      if (sudoPassword !== undefined) throw error;
      if (file.place.kind === "ssh" && isPermissionError(message)) setDeniedWrite(updated);
      if (closeAfterSaving) keepDraft();
    } finally {
      diskBusy.current = false;
      setSaving(false);
    }
  }

  async function save(sudoPassword?: string, closeAfterSaving = false) {
    if (!document || !dirty || missingFromDisk) return;
    await write(restoreLineEndings(document.text, text, preferredLineEnding(file)), sudoPassword, closeAfterSaving);
  }

  function toggleTask({ start, end }: TaskMarker, checked: boolean) {
    if (diskBusy.current || !writable || viewingDraft) return;
    const updated = markdownSource.slice(0, start) + (checked ? "x" : " ") + markdownSource.slice(end);
    if (editing && dirty) setText(updated);
    else void write(updated);
  }

  function close() {
    if (saving) return;
    if (dirty) setConfirm(true);
    else onClose();
  }

  function keepDraft() {
    setConfirm(false);
    onCloseCanceled();
  }

  function find() {
    setSearchOpen(true);
    searchField.current?.focus();
    searchField.current?.select();
  }

  function closeSearch() {
    setSearchOpen(false);
    if (sourceVisible) sourceActions.current?.focus();
    else markdownScroll.current?.focus({ preventScroll: true });
  }

  function copyText(content: string) {
    const copy = isTauri() ? api.copyText(content) : navigator.clipboard.writeText(content);
    void copy.catch((failure: unknown) => setError(describeError(failure)));
  }

  function copySelection() {
    const selection = owner.getSelection();
    const selectionText = sourceVisible ? sourceActions.current?.selection() : "";
    const content = selectionText ||
      (selection?.anchorNode && section.current?.contains(selection.anchorNode) ? selection.toString() : "");
    if (content) copyText(content);
  }

  function openSelectionMenu(event: MouseEvent<HTMLElement>) {
    if (!markdownViewer || !markdownContent || !localBookmarkPath || file.place.kind !== "local" ||
      !markdownContent.contains(event.target as Node)) return;
    const range = markdownSelection(markdownContent);
    if (!range || !Array.from(range.getClientRects()).some(({ left, right, top, bottom }) =>
      event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom)) return;
    const anchor = captureMarkdownAnchor(markdownContent, range);
    const text = owner.getSelection()?.toString();
    if (!anchor || !text) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectionMenu({ x: event.clientX, y: event.clientY, range: range.cloneRange(), text, anchor, path: localBookmarkPath });
  }

  function returnToSelection(range: Range) {
    markdownScroll.current?.focus({ preventScroll: true });
    if (markdownContent?.contains(range.startContainer) && markdownContent.contains(range.endContainer)) {
      const selection = owner.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }

  function saveMarkdownBookmark(anchor: MarkdownAnchor) {
    if (localBookmarkPath) onBookmark({ path: localBookmarkPath, anchor });
    setHasBookmarkSelection(Boolean(markdownSelection(markdownContent)));
  }

  function switchTextMode() {
    setSearchOpen(false);
    setHex(false);
    setPreview(false);
    setJsonPreview(undefined);
    setFormatError("");
    onSwitchMode(editing && !document ? { reopenAsViewer: true } : undefined);
  }

  function selectAllText() {
    if (sourceVisible) {
      sourceActions.current?.selectAll();
    } else {
      const contents = markdownContent ?? section.current?.querySelector(".hex-view, .binary-preview");
      if (contents) owner.getSelection()?.selectAllChildren(contents);
    }
  }

  function changeText(value: string, changes: ChangeSet, previous: Text) {
    setText(value);
    setFormatError("");
    if (draftLineBookmarks && document && value === normalized(document.text)) onResetLineBookmarks();
    else if (localBookmarkPath && fileLineBookmarks?.length) {
      onUpdateLineBookmarks(localBookmarkPath, (bookmarks) => trackLineBookmarks(bookmarks, previous, changes));
    }
  }

  function formatJson() {
    const surface = sourceActions.current;
    if (!surface) return;
    setFormatError("");
    if (!editSurface && jsonPreview !== undefined) {
      setJsonPreview(undefined);
      return;
    }
    if (editSurface && (saving || !writable)) return;
    const source = surface.documentText();
    try {
      const changes = jsonFormatChanges(source);
      if (editSurface) {
        surface.applyEdit(changes);
        surface.focus();
      } else {
        setJsonPreview(changes.apply(Text.of(source.split("\n"))).toString());
      }
    } catch (failure) {
      setFormatError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  function bookmarkLine(line: number, value: string) {
    if (!localBookmarkPath) return;
    const bookmark = { path: localBookmarkPath, line, fingerprint: lineFingerprint(value) };
    if (editing && (dirty || draftLineBookmarks)) {
      onUpdateLineBookmarks(localBookmarkPath, (bookmarks) => bookmarks.some((item) => item.line === line)
        ? [...bookmarks] : [...bookmarks, bookmark]);
    } else onBookmark(bookmark);
  }

  type Action = MenuAction & { command?: Command };
  const key = (command: Command) => showShortcut(shortcuts[command][0]);
  const action = (label: string, Icon: LucideIcon, command: Command, run: () => void, disabled = false): Action =>
    ({ label, Icon, command, run, disabled, shortcut: key(command) });
  const saveAction = action("Save", Save, "saveText", () => void save(), !dirty || !writable || saving || missingFromDisk);
  const closeAction = action("Close", X, "closeText", close, saving);
  closeAction.shortcut ||= key("cancelText");
  const navigate = (direction: "back" | "forward") => onNavigate(direction, markdownScroll.current?.scrollTop ?? 0);
  const back = action("Back", ArrowLeft, "documentBack", () => navigate("back"), viewingDraft || !canGoBack);
  const forward = action("Forward", ArrowRight, "documentForward", () => navigate("forward"), viewingDraft || !canGoForward);
  const searchAction = action("Search", Search, "documentSearch", find);
  const formatAction = canFormatJson ? action(jsonPreview === undefined || editSurface ? "Format JSON" : "Show original JSON",
    Braces, "documentFormatJson", formatJson, editSurface && (saving || !writable)) : undefined;
  const hexAction = action("Hex", Binary, "viewAsHex", () => setHex((active) => !active));
  const openEncoding = () => setEncodingOpen(true);
  const bookmarkAction = action("Bookmark line", Bookmark, "bookmarkLine", () => {
    const line = sourceActions.current?.bookmarkLine();
    if (line) bookmarkLine(line.line, line.text);
  });
  const bookmarkSelection = action("Bookmark selection", Bookmark, "bookmarkLine", () => {
    if (!markdownContent || !localBookmarkPath) return;
    const range = markdownSelection(markdownContent) ?? (owner.getSelection()?.isCollapsed ? menuSelection.current : null);
    menuSelection.current = null;
    if (!range) return;
    const anchor = captureMarkdownAnchor(markdownContent, range);
    if (anchor) saveMarkdownBookmark(anchor);
  }, !hasBookmarkSelection);
  const bookmarksAction = action("File bookmarks", Bookmark, "fileBookmarks", onFileBookmarks);
  const switchMode = action(editSurface ? "Open in Viewer" : "Open in Editor", editSurface ? Eye : Pencil, "switchDocumentMode", switchTextMode,
    saving || sudoAction !== null || (!document && (!editing || !readError)) || (!editing && !writable));
  const fileActions: Action[] = [...(editSurface ? [saveAction] : []), switchMode,
    closeAction];
  const selectionActions = [
    ...(editSurface && sourceVisible ? [
      action("Undo", Undo2, "documentUndo", () => sourceActions.current?.undo(), saving || !sourceStatus.canUndo),
      action("Redo", Redo2, "documentRedo", () => sourceActions.current?.redo(), saving || !sourceStatus.canRedo),
    ] : []),
    action("Copy", Copy, "documentCopy", copySelection),
    action("Select all", ScanText, "documentSelectAll", selectAllText),
  ];
  const navigationActions = [...(markdownViewer ? [back, forward, searchAction] : sourceVisible ? [
    searchAction,
    action("Go to start", ListStart, "documentStart", () => sourceActions.current?.goToStart()),
    action("Go to end", ListEnd, "documentEnd", () => sourceActions.current?.goToEnd()),
    ...(editing ? [
      action("Go to matching delimiter", Brackets, "documentMatchDelimiter", () => sourceActions.current?.structure("documentMatchDelimiter")),
      action("Expand selection", Maximize2, "documentExpandSelection", expandSelection),
      action("Symbols", ListTree, "documentSymbols", toggleSymbols, !canAnalyzeCode),
      action("Go to implementation", CodeXml, "documentFollowReference", () => followReference(sourceActions.current?.caret() ?? 0), !canAnalyzeCode),
      action("Navigate back", ArrowLeft, "documentCodeBack", () => editorNavigation?.back(), !editorNavigation?.canBack),
    ] : []),
  ] : []), ...(localBookmarkPath && document ? [
    ...(markdownViewer ? [bookmarkSelection] : sourceVisible ? [bookmarkAction] : []),
  ] : []), ...(!editSurface || isMarkdown || localBookmarkPath ? [bookmarksAction] : [])];
  const displayActions: Action[] = sourceVisible ? [
    { ...action("Show whitespace", Pilcrow, "documentWhitespace", onToggleTextWhitespace), checked: showTextWhitespace, checkbox: true },
    ...(canCheckCode ? [{ ...action("Problems", CircleAlert, "documentProblems", toggleProblems), checked: problemsOpen, checkbox: true }] : []),
  ] : [];
  const menuGroups: MenuGroup[] = [
    { label: "File", items: fileActions },
    { label: "Edit", items: [...selectionActions, ...(formatAction ? [{ ...formatAction, separatorBefore: true }] : [])] },
    ...(navigationActions.length || !editSurface ? [
      { label: "Navigate", items: [...navigationActions, ...(!editing ? [hexAction,
        { label: "Encoding", Icon: FileType, run: openEncoding },
      ] : [])] },
    ] : []),
    ...(displayActions.length ? [{ label: "Display", items: displayActions }] : []),
    ...(sourceVisible ? [{ label: "Syntax", items: [
      { label: "Automatic", Icon: WandSparkles, run: () => setSyntax("auto") },
      { label: "Plain text", Icon: FileType, run: () => setSyntax("plain") },
      { label: "Choose syntax…", Icon: CodeXml, run: () => openSyntax(section.current?.querySelector<HTMLElement>(
        '[data-menu-group="' + menuGroups.findIndex(({ label }) => label === "Syntax") + '"]') ?? null) },
    ] }] : []),
  ];
  function openSyntax(opener: HTMLElement | null) {
    syntaxOpener.current = opener;
    setChoosingSyntax(true);
  }
  function closeSyntax() {
    setChoosingSyntax(false);
    requestAnimationFrame(() => {
      const opener = syntaxOpener.current;
      (opener?.isConnected ? opener : syntaxButton.current)?.focus();
    });
  }

  const navigationTools = <>
    {markdownViewer && <>
      <Button type="button" aria-label={t(back.label)} shortcut={back.shortcut} disabled={back.disabled} onClick={back.run}>
        <ArrowLeft aria-hidden="true" />
      </Button>
      <Button type="button" aria-label={t(forward.label)} shortcut={forward.shortcut} disabled={forward.disabled} onClick={forward.run}>
        <ArrowRight aria-hidden="true" />
      </Button>
    </>}
    {canAnalyzeCode && <Button type="button" shortcut={showShortcut(shortcuts.documentSymbols[0])} aria-expanded={symbolsOpen}
      onClick={toggleSymbols}><ListTree aria-hidden="true" />{t("Symbols")}</Button>}
    {canCheckCode && <Button type="button" shortcut={showShortcut(shortcuts.documentProblems[0])} aria-expanded={problemsOpen}
      onClick={toggleProblems}><CircleAlert aria-hidden="true" />{t("Problems")}</Button>}
  </>;
  const viewingMode = viewingDraft ? <Button shortcut={switchMode.shortcut} disabled={switchMode.disabled} onClick={switchMode.run}>{t(switchMode.label)}</Button> :
    isMarkdown && document && !hex && (markdownReader ? <div className="markdown-view-switch" role="group" aria-label={t("Markdown view")}>
      <Button type="button" className="icon-button" aria-label={t("Preview")} aria-pressed={preview} onClick={() => setPreview(true)}>
        <Eye aria-hidden="true" />
      </Button>
      <Button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>{t("Source")}</Button>
    </div> : <Button onClick={() => setPreview(!preview)}>{preview ? t("Source") : t("Preview")}</Button>);
  const documentTools = <>
    {isMarkdown && document && preview && !hex && (
      <Button type="button" className="icon-button" aria-label={t("HTML formatting")} aria-pressed={htmlFormatting}
        onClick={() => setHtmlFormatting((enabled) => !enabled)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m6 7-4 5 4 5m12-10 4 5-4 5M10 9h4m-4 6h4" />
        </svg>
      </Button>
    )}
    {editSurface && localBookmarkPath && <Button type="button" shortcut={bookmarksAction.shortcut} onClick={bookmarksAction.run}>
      <Bookmark aria-hidden="true" /><span className="viewer-compact-label">{t(bookmarksAction.label)}</span>
    </Button>}
  </>;
  const toolbar = <div className="text-toolbar document-search-toolbar">
    {markdownReader ? <>
      {markdownViewer && <div className="markdown-tool-group markdown-navigation">{navigationTools}</div>}
      {viewingMode}
      <div className="markdown-tool-group">{documentTools}</div>
    </> : <>{navigationTools}{viewingMode}{documentTools}</>}
    {showViewerToolbar && !editSurface && <div className="viewer-actions" role="group" aria-label={t("Viewer toolbar")}>
      {(markdownViewer || sourceVisible) && <Button type="button" className="icon-button" aria-label={t(searchAction.label)}
        shortcut={searchAction.shortcut} aria-expanded={searchOpen} onClick={searchAction.run}>
        <Search aria-hidden="true" />
      </Button>}
      {!editing && <Button type="button" className="icon-button" aria-label={t(hexAction.label)} shortcut={hexAction.shortcut}
        aria-pressed={hex} onClick={hexAction.run}>
        <Binary aria-hidden="true" />
      </Button>}
      <Button type="button" className="icon-button" aria-label={t(bookmarksAction.label)}
        shortcut={bookmarksAction.shortcut} onClick={bookmarksAction.run}>
        <Bookmark aria-hidden="true" />
      </Button>
    </div>}
  </div>;

  const documentIdentity = <>
    <div className="document-path">
      <h2 data-tooltip={path} tabIndex={markdownReader ? 0 : undefined} data-tooltip-on-focus={markdownReader ? "true" : undefined}>
        {!markdownReader && <span className="document-directory">{path.slice(0, filenameStart)}</span>}
        <span className="document-filename">{markdownReader ? file.name : path.slice(filenameStart)}</span>
      </h2>
      <Button type="button" className="icon-button" aria-label={t("Copy file path")} onClick={() => onCopyPath(path)}>
        <Copy aria-hidden="true" />
      </Button>
    </div>
    <div className="document-status">
      {!hex && <span>{t(editSurface ? "Edit" : "View")}</span>}
      {currentEncoding && !hex && (editing ? <span className="document-encoding">{currentEncoding}</span> :
        <ViewerEncodingButton value={currentEncoding} onClick={openEncoding} />)}
      {sourceVisible && <div className="syntax-toolbar">
        <Button ref={syntaxButton} aria-label={t("Syntax")} aria-haspopup="dialog" onClick={(event) => openSyntax(event.currentTarget)}>
          {syntax === "auto" ? t("Automatic ({0})", syntaxInfo?.detected ?? t("Plain text")) :
            syntax === "plain" ? t("Plain text") : syntax}
        </Button>
        {syntaxInfo?.unavailable && <span role="status">{t("Syntax unavailable.")}</span>}
      </div>}
      {!hex && fileSize !== undefined && <span>{t("{0} bytes", fileSize.toLocaleString(locale()))}</span>}
      {sourceVisible && <span>{t("Ln {0}, Col {1}", sourceStatus.line, sourceStatus.column)}</span>}
      {(saving || dirty) && <span className="document-modified">{t(saving ? "Saving…" : "Modified")}</span>}
    </div>
    <Button className="icon-button" type="button" data-close-document aria-label={t("Close document")} shortcut={closeAction.shortcut}
      onClick={close} disabled={saving}><X /></Button>
  </>;

  return (
    <section ref={section} style={{ ...viewFontStyle(fontSize),
      "--viewer-content-width": typeof contentWidth === "number" ? `${contentWidth}px` : undefined,
    } as CSSProperties}
      hidden={!active} className="text-window" data-text-surface={fontView} data-font-zoom={fontView}
      data-help-topic={editSurface ? "editor" : "viewer"} data-editing={editSurface}
      data-limited-width={typeof contentWidth === "number" || undefined}
      aria-label={file.name} tabIndex={-1} onContextMenu={openSelectionMenu} onPointerDownCapture={(event) => {
      const target = event.target as Element;
      if (!markdownViewer || target.closest?.("[role=menu]")) return;
      menuSelection.current = target.closest?.(".document-menu") ? markdownSelection(markdownContent)?.cloneRange() ?? null : null;
    }} onKeyDownCapture={(event) => {
      if (confirm) return;
      const shortcut = eventShortcut(event);
      if (!shortcut) return;
      const target = event.target as Element;
      if (target.closest?.("[role=menu], [role=menubar], dialog[open]")) return;
      const cancel = bindingMatches(shortcuts.cancelText, shortcut);
      if (cancel && target.hasAttribute?.("data-history-open")) return;
      const action = [
        ...fileActions, ...navigationActions, ...(!editing ? [hexAction] : []),
        ...displayActions,
        ...(formatAction ? [formatAction] : []),
        ...(!target.closest?.("input, select, textarea") ? selectionActions : []),
      ].find(({ command }) => command && bindingMatches(shortcuts[command], shortcut));
      if (!cancel && !action) return;
      event.preventDefault();
      event.stopPropagation();
      if (cancel && symbolsOpen && target.closest(".editor-symbols")) closeSymbols();
      else if (cancel && problemsOpen && target.closest(".editor-problems")) toggleProblems();
      else if (cancel) (searchOpen && (markdownViewer || sourceVisible) ? closeSearch : close)();
      else if (action && !action.disabled && !(event.repeat && (action === switchMode || action === formatAction || action.command === "documentWhitespace"))) action.run();
    }}>
      {selectionMenu && active && markdownViewer && selectionMenu.path === localBookmarkPath &&
        <FileContextMenu x={selectionMenu.x} y={selectionMenu.y} label="Markdown selection" helpTopic="viewer"
          container={owner.body} onClose={() => setSelectionMenu(null)} onReturn={() => returnToSelection(selectionMenu.range)}>
          <ContextMenuAction bindings={shortcuts.documentCopy} onClick={() => {
            copyText(selectionMenu.text);
            setSelectionMenu(null);
            returnToSelection(selectionMenu.range);
          }} icon={<Copy />}>{t("Copy")}</ContextMenuAction>
          <ContextMenuAction bindings={shortcuts.bookmarkLine} onClick={() => {
            setSelectionMenu(null);
            returnToSelection(selectionMenu.range);
            saveMarkdownBookmark(selectionMenu.anchor);
          }} icon={<Bookmark />}>{t("Bookmark selection")}</ContextMenuAction>
        </FileContextMenu>}
      <header className={`document-heading viewer-controls${markdownReader ? " markdown-viewer-header" : ""}`}>
        <div className="document-menu">
          <MainMenu key={sourceVisible ? "source" : markdownViewer ? "markdown" : "other"}
            groups={menuGroups} label="Document menu" />
          <Button type="button" aria-label={t(editSurface ? "Editor options" : "Viewer options")}
            onClick={() => onOptions(editSurface ? "editor" : "viewer")}>
            <Settings2 aria-hidden="true" /><span className="viewer-compact-label">{t("Options")}</span>
          </Button>
        </div>
        {toolbar}
        {!editing && <div className="viewer-hex-slot" ref={setHexControls} />}
        {markdownReader ? <div className="markdown-document-identity">{documentIdentity}</div> : documentIdentity}
      </header>
      {encodingOpen && !editing && <EncodingDialog value={encodingSelection} onClose={() => setEncodingOpen(false)} onChange={(value) => {
        setHex(false);
        onEncodingChange(value);
      }} />}
      {markdownViewer && searchOpen && <form className="markdown-search document-search-toolbar" onSubmit={(event) => { event.preventDefault(); search.move(1); }}>
        <input ref={searchField} type="search" aria-label={t("Search rendered Markdown")} placeholder={t("Search rendered Markdown")}
          value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.shiftKey) { event.preventDefault(); search.move(-1); }
          }} />
        <span role="status">{searchQuery.trim() && (search.count ? t("{0} of {1}", search.current, search.count) : t("No match"))}</span>
        <Button type="button" className="icon-button" aria-label={t("Previous match")} disabled={!search.count}
          onClick={() => search.move(-1)}><ArrowUp aria-hidden="true" /></Button>
        <Button type="submit" className="icon-button" aria-label={t("Next match")} disabled={!search.count}><ArrowDown aria-hidden="true" /></Button>
        <Button type="button" className="icon-button" aria-label={t("Close search")} onClick={closeSearch}><X aria-hidden="true" /></Button>
      </form>}
      {sourceVisible && searchOpen && <form className="markdown-search document-search-toolbar" onSubmit={(event) => {
        event.preventDefault();
        if (editSurface) rememberFieldValue("editor-search", searchQuery);
        if (searchQuery) setMissingText(!sourceActions.current?.find(searchQuery));
      }}>
        {editSurface ? <HistoryField ref={searchField} historyKey="editor-search" historyLabel={t("Recent searches")}
          manualHistory type="search" aria-label={t("Search text")} value={searchQuery} maxLength={1024}
          onValueChange={(value) => { setSearchQuery(value); setMissingText(false); }} /> :
          <input ref={searchField} type="search" aria-label={t("Search text")} value={searchQuery} maxLength={1024}
            onChange={(event) => { setSearchQuery(event.target.value); setMissingText(false); }} />}
        {missingText && <span role="status">{t("No match")}</span>}
        <Button type="submit" className="icon-button" aria-label={t("Find next")} tooltip={t("Find next")} disabled={!searchQuery}>
          <ArrowDown aria-hidden="true" />
        </Button>
        <Button type="button" className="icon-button" aria-label={t("Close search")} onClick={closeSearch}><X aria-hidden="true" /></Button>
      </form>}
      {missingFromDisk && editing && document && <DeletedDocumentNotice file={file} busy={saving}
        onSave={async (destination) => {
          await api.saveTextAs(destination, document.encoding, restoreLineEndings(document.text, text, preferredLineEnding(file)));
          onSavedCopy?.(destination);
        }} />}
      {(error || (readError && !hex && !missingFromDisk)) && <div className="pane-error">
        <span role="alert">{errorText(error || readError)}</span>
        {file.place.kind === "ssh" && !saving && !viewingDraft && (deniedWrite !== null && (!editing || dirty)
          ? <Button type="button" onClick={() => setSudoAction("save")}>{t("Save with sudo…")}</Button>
          : !error && isPermissionError(readError) &&
            <Button type="button" onClick={() => setSudoAction("read")}>{t("Open with sudo…")}</Button>)}
      </div>}
      {sourceVisible && formatError && <div className="pane-error" role="alert">{t(formatError)}</div>}
      {sourceVisible && bookmarkResult && bookmarkResult.request === bookmarkJump?.request &&
        (bookmarkResult.changed || bookmarkResult.requested !== bookmarkResult.shown) &&
        <p role="status" className="bookmark-position-status">{bookmarkResult.changed ?
          t("Line {0} has changed since it was bookmarked.", bookmarkResult.requested) :
          t("Bookmark line {0} is past the end of the file. Showing line {1}.", bookmarkResult.requested, bookmarkResult.shown)}</p>}
      {markdownViewer && missingAnchor !== undefined && missingAnchor === bookmarkJump?.request &&
        <p role="status" className="bookmark-position-status">{t("Could not locate the bookmarked passage.")}</p>}
      {canAnalyzeCode && targetSearch && <p role="status" className="bookmark-position-status">{t(targetSearch)}</p>}
      {hex ? <HexViewer file={file} revision={hexRevision} controlsTarget={hexControls} /> :
        binary ? binary.length ? <BinaryPreview file={file} initial={binary} /> :
          <p className="text-view" role="status">{t("This file is empty.")}</p> :
        workbook ? <Suspense fallback={<div className="dialog-body">{t("Loading…")}</div>}><WorkbookView sheets={workbook} /></Suspense> :
          !document && !readError && <div className="dialog-body">{t("Loading…")}</div>}
      {document && <>
        {preview && !hex && (
          <Suspense fallback={<p className="text-view" role="status">{t("Loading text tools…")}</p>}>
          <MarkdownPreview file={file} source={markdownSource} active={active} position={position} light={light} colors={colors}
            scroll={markdownScroll} onContent={setMarkdownContent} fontSize={fontSizes.markdown} mermaidScale={mermaidScale}
            writable={writable && !viewingDraft} saving={saving} htmlFormatting={htmlFormatting} onToggleTask={toggleTask}
            onOpenDocument={(target, newTab, next) => onOpenDocument(target, newTab, next, markdownScroll.current?.scrollTop ?? 0)} onError={setError} />
          </Suspense>
        )}
        <div className="source-surface" hidden={!sourceVisible}>
          <Suspense fallback={<p className="text-view" role="status">{t("Loading text tools…")}</p>}>
            <CodeSurface key={sourceRevision} file={file} editing={editing} viewingDraft={viewingDraft} locked={saving || !writable} active={active && sourceVisible} allowFolding
              fontSize={fontSize} readingWidth={viewerContentWidth} value={jsonPreview ?? text} onChange={changeText}
              indentationShortcuts={shortcuts}
              textTabWidth={textTabWidth} showTextWhitespace={showTextWhitespace}
              showSearchSelection={sourceVisible && searchOpen} searchQuery={searchQuery}
              bookmarkLines={bookmarkLines} bookmarkJump={bookmarkJump && "line" in bookmarkJump ? bookmarkJump : undefined} onBookmarkResult={setBookmarkResult}
              onBookmarkLine={localBookmarkPath ? bookmarkLine : undefined}
              codeJump={editing ? editorNavigation?.jump : undefined}
              textMenu={{ binding: shortcuts.documentTextContextMenu, copyBinding: shortcuts.documentCopy, reportError: setError,
                navigate: canAnalyzeCode ? followReference : undefined }}
              diagnostics={canCheckCode ? currentDiagnostics?.findings : undefined}
              ref={sourceActions} onSourceStatus={setSourceStatus} syntaxOverride={syntax} onSyntaxInfo={setSyntaxInfo} />
          </Suspense>
          {active && canAnalyzeCode && symbolsOpen && <EditorSymbols file={file.name} text={text}
            onClose={closeSymbols} onSelect={(offset) => sourceActions.current?.reveal(offset)} />}
        </div>
        {active && canCheckCode && problemsOpen && <EditorProblems text={text} findings={currentDiagnostics?.findings ?? []}
          state={currentDiagnostics ? currentDiagnostics.error ?? "" : "Checking this file…"}
          onSelect={(offset) => sourceActions.current?.reveal(offset)} onClose={toggleProblems} />}
      </>}
      {editSurface && <footer className="document-shortcuts" aria-label={t("Document shortcuts")}>
        {fileActions.map((hint) => hint.shortcut && <Button type="button" key={hint.label} disabled={hint.disabled}
          shortcut={hint.shortcut} tooltip={t(hint.label)} onClick={hint.run}><kbd>{hint.shortcut}</kbd> {t(hint.label)}</Button>)}
      </footer>}
      {choosingSyntax && sourceVisible && <Suspense>
        <SyntaxPicker syntax={syntax} editing={editing} onSelect={(choice) => { setSyntax(choice); closeSyntax(); }} onClose={closeSyntax} />
      </Suspense>}
      {targetPicker && active && editorNavigation && <Dialog title={t(targetPicker.navigation === "usages" ? "Find usages" :
        targetPicker.navigation === "definition" ? "Choose definition" : "Choose implementation")} wide={targetPicker.navigation === "usages"}
        helpTopic="editor" onClose={() => {
        setTargetPicker(undefined);
        sourceActions.current?.focus();
      }}>
        <ul className="dialog-body editor-targets">{targetPicker.targets.map((target) =>
          <li key={documentPath(target.file) + ":" + target.offset}><Button type="button" onClick={() => {
            setTargetPicker(undefined);
            editorNavigation.follow(target, targetPicker.origin);
          }}>{targetPicker.navigation === "usages" ? <>
            <strong>{t("{0}, line {1}", target.file.name, target.line)}</strong>
            <span>{documentPath(target.file)}</span>
            <code>{target.preview}</code>
          </> : <><strong>{target.label ?? target.file.name}</strong><span>{documentPath(target.file)}</span></>}</Button></li>)}</ul>
      </Dialog>}
      {sudoAction && file.place.kind === "ssh" && <SudoDialog operation={sudoAction} address={file.place.address}
        path={path} onClose={() => setSudoAction(null)}
        onConfirm={async (password) => {
          if (sudoAction === "read") {
            if (!await openPaged(password)) replaceDocument(await readPlaceText(file, password, editing ? "editor" : "viewer"));
          } else if (editing) await save(password);
          else if (deniedWrite !== null) await write(deniedWrite, password);
        }} />}
      {confirm && createPortal(<UnsavedTextDialog name={file.name} saving={saving} canSave={dirty && writable && !missingFromDisk}
        onKeepEditing={keepDraft} onDiscard={onClose} onSave={() => void save(undefined, true)} />, owner.body)}
      {active && externalChange && !missingFromDisk && !confirm && !saving && <Dialog title={t("File changed on disk")} tone="warning" onClose={keepEditing}
        footer={<>
          <Button type="button" data-initial-focus disabled={reloadingDisk} onClick={keepEditing}>{t("Keep editing")}</Button>
          <Button type="button" className="alert-confirm" disabled={reloadingDisk} onClick={() => void reloadFromDisk()}>{t("Reload from disk")}</Button>
        </>}>
        <div className="dialog-body">
          <p><Message text="{0} was changed outside Dirlume."><strong>{file.name}</strong></Message></p>
          <p>{t(dirty ? "Reloading will discard your unsaved edits." : "Reload to open the version currently on disk.")}</p>
          {reloadError && <p className="dialog-error" role="alert">{errorText(reloadError)}</p>}
        </div>
      </Dialog>}
    </section>
  );
}

type CompareLayout = "unified" | "side-by-side";
const compareLayoutKey = "dirlume.compare-layout";
const compareConnectorsKey = "dirlume.compare-connectors";
const compareCollapseKey = "dirlume.compare-collapse";
const compareWrapKey = "dirlume.compare-wrap";
const compareSides = ["left", "right"] as const;
type CompareSide = typeof compareSides[number];

function compareOption(key: string, fallback: string) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

function saveCompareOption(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Keep the setting for this dialog. */ }
}

export type ComparisonShortcuts = {
  previousShortcut: readonly string[];
  nextShortcut: readonly string[];
  swapShortcut: readonly string[];
};
type CompareDialogProps = ComparisonShortcuts & {
  left: NamedFile;
  right: NamedFile;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  standalone?: boolean;
};
type ReadOnlyComparisonProps = ComparisonShortcuts & {
  left: { text: string; heading: ReactNode; file?: NamedFile };
  right: { text: string; heading: ReactNode; file?: NamedFile };
  markIdentical?: boolean;
  toolbarExtra?: ReactNode;
  gitDiff?: { initial?: DiffResult };
};

export function CompareDialog({ left, right, ...props }: CompareDialogProps) {
  return <FileComparison {...props} files={{ left, right }} />;
}

export function ReadOnlyFileComparison({ previousShortcut, nextShortcut, swapShortcut, ...text }: ReadOnlyComparisonProps) {
  return <FileComparison previousShortcut={previousShortcut} nextShortcut={nextShortcut} swapShortcut={swapShortcut} readOnly={text} />;
}

function FileComparison({ files, readOnly, previousShortcut, nextShortcut, swapShortcut, onClose, onDirtyChange, standalone = false }:
  ComparisonShortcuts & {
    files?: Pick<CompareDialogProps, "left" | "right">;
    readOnly?: Omit<ReadOnlyComparisonProps, keyof ComparisonShortcuts>;
    onClose?: () => void;
    onDirtyChange?: (dirty: boolean) => void;
    standalone?: boolean;
  }) {
  const [editableDocuments, setDocuments] = useState<Record<CompareSide, string> | null>(null);
  const leftText = readOnly?.left.text;
  const rightText = readOnly?.right.text;
  const inputText = useMemo(() => leftText === undefined || rightText === undefined ? null :
    { left: normalized(leftText), right: normalized(rightText) }, [leftText, rightText]);
  const documents = readOnly ? inputText : editableDocuments;
  const left = files?.left;
  const right = files?.right;
  const leftSyntaxFile = left ?? readOnly?.left.file;
  const rightSyntaxFile = right ?? readOnly?.right.file;
  const usesNativeDiff = readOnly?.gitDiff !== undefined;
  const gitComparison = !!readOnly;
  const pageWorker = useRef<Worker | null>(null);
  const initialGitDiff = readOnly?.gitDiff?.initial;
  const [originals, setOriginals] = useState<Record<CompareSide, TextDocument> | null>(null);
  const [error, setError] = useState("");
  const [whitespace, setWhitespace] = useState(false);
  const [layout, setLayout] = useState<CompareLayout>(() => compareOption(compareLayoutKey, "side-by-side") === "unified"
    ? "unified" : "side-by-side");
  const [swapped, setSwapped] = useState(false);
  const [connectors, setConnectors] = useState(() => compareOption(compareConnectorsKey, "true") === "true");
  const [collapse, setCollapse] = useState(() => compareOption(compareCollapseKey, "false") === "true");
  const [wrap, setWrap] = useState(() => compareOption(compareWrapKey, "true") === "true");
  const [expanded, setExpanded] = useState<number[]>([]);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [destinations, setDestinations] = useState<Record<CompareSide, string | null>>({ left: null, right: null });
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const [ratio, setRatio] = useState(50);
  const [current, setCurrent] = useState(0);
  const [comparison, setComparison] = useState<{ documents: { left: string; right: string }; whitespace: boolean; result: DiffResult } | null>(null);
  const initialContent = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const horizontalScroll = useRef<HTMLDivElement>(null);
  const result = comparison?.documents === documents && comparison.whitespace === whitespace ? comparison.result : null;
  const computed = result && "blocks" in result ? result : null;
  const groups = computed?.groups ?? 0;
  const order = swapped ? ["right", "left"] as const : compareSides;
  const [leftFile, rightFile] = order;
  const dirty = order.filter((side) => originals && documents && normalized(originals[side].text) !== documents[side]);
  const displayedBlocks = useMemo(() => swapped ? computed?.blocks.map((block) => ({
    ...block, rows: block.rows.map(({ left, right }) => ({ left: right, right: left })),
  })) : computed?.blocks, [computed, swapped]);
  const scrollRevision = useMemo(() => [displayedBlocks, collapse, expanded], [displayedBlocks, collapse, expanded]);
  useLayoutEffect(() => {
    const content = initialContent.current;
    if (computed && content && content.ownerDocument.activeElement === content) output.current?.focus({ preventScroll: true });
  }, [computed]);
  const hasChanges = dirty.length > 0;
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => { reportDirty.current?.(hasChanges); }, [hasChanges]);

  useEffect(() => {
    if (!left || !right) return;
    let cancelled = false;
    setError("");
    setDocuments(null);
    setOriginals(null);
    setCurrent(0);
    const read = (file: NamedFile, side: CompareSide) => readPlaceText(file, undefined, "compare").catch((error: unknown) => {
      throw new Error(t(side === "left" ? "Could not read the left file. {0}" : "Could not read the right file. {0}", describeError(error)));
    });
    Promise.all([read(left, "left"), read(right, "right")])
      .then(([leftDocument, rightDocument]) => {
        if (cancelled) return;
        setOriginals({ left: leftDocument, right: rightDocument });
        setDocuments({ left: normalized(leftDocument.text), right: normalized(rightDocument.text) });
        setDestinations({
          left: writableTextPlace(left.place, left.extension) ? null : "",
          right: writableTextPlace(right.place, right.extension) ? null : "",
        });
      },
        (error: unknown) => { if (!cancelled) setError(describeError(error)); });
    return () => { cancelled = true; };
  }, [left, right]);

  function requestClose() {
    if (writing.current) return;
    if (dirty.length) { setSaveError(""); setConfirm(true); }
    else onClose?.();
  }

  const closeRequest = useRef(requestClose);
  closeRequest.current = requestClose;
  useEffect(() => {
    if (!standalone) return;
    const listener = getCurrentWindow().onCloseRequested((event) => {
      event.preventDefault();
      closeRequest.current();
    });
    return () => { void listener.then((unlisten) => unlisten()).catch(() => {}); };
  }, [standalone]);

  async function saveAndClose() {
    if (!files || !documents || !originals || writing.current) return;
    writing.current = true;
    setSaving(true);
    setSaveError("");
    try {
      for (const side of dirty) {
        const original = originals[side];
        const text = restoreLineEndings(original.text, documents[side], preferredLineEnding(files[side]));
        const destination = destinations[side];
        let saved: TextDocument;
        if (destination === null) saved = await savePlaceText(files[side], original, text);
        else {
          await api.saveTextAs(destination.trim(), original.encoding, text);
          saved = { ...original, text };
        }
        setOriginals((previous) => previous && { ...previous, [side]: saved });
      }
      onClose?.();
    } catch (failure) {
      setSaveError(describeError(failure));
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  const activeGroup = computed?.blocks.find(({ group }) => group === (current || 1));
  function merge(source: CompareSide, destination: CompareSide) {
    if (!documents || !activeGroup?.ranges) return;
    const sourceRange = activeGroup.ranges[source];
    const destinationRange = activeGroup.ranges[destination];
    const sourceLines = documents[source].match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const destinationLines = documents[destination].match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const contents = sourceLines.slice(sourceRange.start, sourceRange.start + sourceRange.length);
    destinationLines.splice(destinationRange.start, destinationRange.length, ...contents);
    setDocuments({ ...documents, [destination]: destinationLines.join("") });
    setCurrent(0);
  }

  useEffect(() => {
    const input = documents;
    if (!input) return;
    let worker: Worker | undefined;
    let cancelled = false;
    const finish = (result: DiffResult) => setComparison({ documents: input, whitespace, result });
    const failed = () => finish({ error: "Could not compare the files." });
    async function prepare(input: Record<CompareSide, string>) {
      const paged = gitComparison && [input.left, input.right].some((s) => s.length > 256 * 1024 || s.split("\n", 4001).length > 4000);
      const comparison = usesNativeDiff && !paged
        ? (!whitespace && initialGitDiff) || await api.gitCompareText(input.left, input.right, whitespace)
        : undefined;
      if (cancelled) return;
      worker = new Worker(new URL("./compare.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<DiffResult>) => {
        finish(event.data);
        if ("blocks" in event.data && event.data.page !== undefined) {
          setCurrent(event.data.target ?? 0);
          setExpanded([]);
        } else worker?.terminate();
      };
      worker.onerror = () => {
        failed();
        worker?.terminate();
      };
      if (paged) pageWorker.current = worker;
      const request: CompareRequest = { ...input, whitespace, files: { left: leftSyntaxFile, right: rightSyntaxFile }, comparison, paged };
      worker.postMessage(request);
    }
    void prepare(input).catch(() => { if (!cancelled) failed(); });
    return () => {
      cancelled = true;
      if (!worker) return;
      pageWorker.current = null;
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
  }, [documents, whitespace, leftSyntaxFile, rightSyntaxFile, usesNativeDiff, initialGitDiff, gitComparison]);

  function jump(offset: number) {
    if (!groups) return;
    const group = current === 0 ? offset > 0 ? 1 : groups : (current - 1 + offset + groups) % groups + 1;
    pageWorker.current?.postMessage({ group });
    if (group === current) output.current?.querySelector(`[data-change="${group}"]`)?.scrollIntoView({ block: "start", inline: "nearest" });
    setCurrent(group);
  }

  useLayoutEffect(() => {
    if (current) output.current?.querySelector(`[data-change="${current}"]`)?.scrollIntoView({ block: "start", inline: "nearest" });
    else if (computed?.page !== undefined) output.current?.scrollTo(0, 0);
  }, [current, layout, computed]);

  useLayoutEffect(() => {
    const view = output.current;
    const heading = view?.firstElementChild;
    if (!view || !heading) return;
    const update = () => view.style.setProperty("--comparison-header-block-size", `${heading.getBoundingClientRect().height}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [computed, editing]);

  const split = layout === "side-by-side";
  const columns = { "--comparison-columns": `minmax(0, ${ratio}fr) var(--comparison-gutter) minmax(0, ${100 - ratio}fr)` } as CSSProperties;
  const failure = error || (result && "error" in result ? result.error : "");
  function handleSwap(event: KeyboardEvent<HTMLElement>) {
    if (!split || saving || confirm || event.nativeEvent.isComposing || !bindingMatches(swapShortcut, eventShortcut(event))) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const focused = document.activeElement;
    setSwapped((current) => !current);
    if (focused instanceof HTMLElement && focused.closest(".comparison-editors")) {
      requestAnimationFrame(() => { if (focused.isConnected) focused.focus({ preventScroll: true }); });
    }
  }

  function handleNavigation(event: KeyboardEvent<HTMLElement>) {
    const shortcut = eventShortcut(event);
    const previous = bindingMatches(previousShortcut, shortcut);
    if (previous || bindingMatches(nextShortcut, shortcut)) {
      event.preventDefault();
      jump(previous ? -1 : 1);
    }
  }
  const toolbar = <div className="comparison-toolbar">
        <div className="dialog-action-group">
          <DialogIconButton label={t("Previous")} disabled={!groups} shortcut={showShortcut(previousShortcut[0])}
            onClick={() => jump(-1)}><ArrowUp /></DialogIconButton>
          <DialogIconButton label={t("Next")} disabled={!groups} shortcut={showShortcut(nextShortcut[0])}
            onClick={() => jump(1)}><ArrowDown /></DialogIconButton>
          <span>{current ? t("{0} / {1}", current, groups) : countText(groups, "change")}</span>
        </div>
        {computed?.page !== undefined && computed.pages && computed.pages > 1 && <div className="dialog-action-group">
          <DialogIconButton label={t("Previous page")} disabled={!computed.page}
            onClick={() => pageWorker.current?.postMessage({ page: computed.page! - 1 })}><ArrowLeft /></DialogIconButton>
          <span>{t("Page {0} of {1}", computed.page + 1, computed.pages)}</span>
          <DialogIconButton label={t("Next page")} disabled={computed.page + 1 >= computed.pages}
            onClick={() => pageWorker.current?.postMessage({ page: computed.page! + 1 })}><ArrowRight /></DialogIconButton>
        </div>}
        {files && <div className="dialog-action-group">
          <DialogIconButton label={t("Apply to left")} disabled={!activeGroup?.ranges} data-tooltip-on-focus="true"
            onClick={() => merge(rightFile, leftFile)}><ArrowLeftToLine /></DialogIconButton>
          <DialogIconButton label={t("Apply to right")} disabled={!activeGroup?.ranges} data-tooltip-on-focus="true"
            onClick={() => merge(leftFile, rightFile)}><ArrowRightToLine /></DialogIconButton>
        </div>}
        <DialogDisclosure className="comparison-options" label={t("Options")} icon={files ? <Settings2 /> : undefined}>
          <label className="comparison-layout">{t("Layout")}
            <select aria-label={t("Layout")} value={layout} onChange={(event) => {
              const next = event.target.value as CompareLayout;
              setLayout(next);
              saveCompareOption(compareLayoutKey, next);
            }}>
              <option value="unified">{t("Unified")}</option>
              <option value="side-by-side">{t("Side-by-side")}</option>
            </select>
          </label>
          {files && <label className="field-checkbox"><input type="checkbox" checked={editing} disabled={!documents}
            onChange={(event) => setEditing(event.target.checked)} /><span>{t("Edit files")}</span></label>}
          {split && <label className="field-checkbox"><input type="checkbox" checked={connectors} onChange={(event) => {
            setConnectors(event.target.checked);
            saveCompareOption(compareConnectorsKey, String(event.target.checked));
          }} /><span>{t("Show change connectors")}</span></label>}
          <label className="field-checkbox"><input type="checkbox" checked={whitespace} onChange={(event) => {
            setWhitespace(event.target.checked); setCurrent(0);
          }} /><span>{t("Show whitespace changes")}</span></label>
          <label className="field-checkbox"><input type="checkbox" checked={wrap} onChange={(event) => {
            setWrap(event.target.checked);
            saveCompareOption(compareWrapKey, String(event.target.checked));
          }} /><span>{t("Wrap long lines")}</span></label>
          <label className="field-checkbox"><input type="checkbox" checked={collapse} onChange={(event) => {
            setCollapse(event.target.checked); setExpanded([]); saveCompareOption(compareCollapseKey, String(event.target.checked));
          }} /><span>{t("Collapse unchanged sections")}</span></label>
        </DialogDisclosure>
        {readOnly?.toolbarExtra}
      </div>;
  const comparisonContent = <>
      {failure && <p className="dialog-error" role="alert">{errorText(failure)}</p>}
      {!documents && !failure && <div className="dialog-body">{t("Loading…")}</div>}
      {documents && !result && !failure && <div className="dialog-body" role="status">{t("Comparing…")}</div>}
      {documents && files && <div className="comparison-editors" hidden={!editing}>
        {order.map((side) => <section key={side} className="comparison-editor text-window" data-editing="true"
          aria-label={t(side === leftFile ? "Left file" : "Right file")}>
          <div className="comparison-editor-name"><ComparisonFilePath path={documentPath(files[side])} dirty={dirty.includes(side)} /></div>
          <Suspense fallback={<div className="dialog-body">{t("Loading editor…")}</div>}>
            <CodeSurface file={files[side]} editing locked={saving} active={editing} focusOnActivate={false}
              value={documents[side]} onChange={(text) => {
                setDocuments((previous) => previous && { ...previous, [side]: text });
                setCurrent(0);
              }} />
          </Suspense>
        </section>)}
      </div>}
      {computed && !editing && <>
        <div className="comparison" data-layout={layout} data-wrap={wrap} style={columns} ref={output} tabIndex={0}
          aria-label={t("File differences")} onWheel={(event) => {
            if (!wrap && !event.ctrlKey && !event.metaKey && horizontalScroll.current) {
              horizontalScroll.current.scrollLeft += event.deltaX || (event.shiftKey ? event.deltaY : 0);
            }
          }}>
          <div className={`comparison-head${split ? " comparison-head-split" : ""}`}>
            {readOnly ? readOnly[leftFile].heading : files && <ComparisonFilePath key={leftFile} path={documentPath(files[leftFile])} />}
            {split ? <SplitDivider label={t("Comparison divider")} className="comparison-divider" value={ratio} onResize={setRatio} />
              : <span aria-hidden="true">→</span>}
            {readOnly ? readOnly[rightFile].heading : files && <ComparisonFilePath key={rightFile} path={documentPath(files[rightFile])} />}
          </div>
          {readOnly?.markIdentical && !groups && inputText?.left === inputText?.right &&
            <p className="dialog-body" role="status">{t("The file contents are identical.")}</p>}
          {displayedBlocks?.map((block, index) => collapse && block.group === null && block.rows.length > 6 && !expanded.includes(index)
            ? <Button key={index} type="button" className="diff-unchanged" onClick={() => setExpanded((items) => [...items, index])}>
              {t("Show {0} unchanged lines", block.rows.length)}
            </Button>
            : <DiffRows key={`${index}:${swapped}`} block={block} current={current} split={split} connectors={connectors} wrap={wrap} />)}
        </div>
        {!wrap && <DiffHorizontalScroll output={output} scroll={horizontalScroll} label={t("Scroll comparison horizontally")}
          revision={scrollRevision} layout={layout} />}
      </>}
  </>;
  const content = <>{toolbar}{files ? <div className="comparison-content" ref={initialContent} data-initial-focus tabIndex={-1}
    role="region" aria-label={t("Comparison content")}>{comparisonContent}</div> : comparisonContent}</>;
  if (readOnly) return <div className="file-comparison-embedded" data-font-zoom="compare" data-help-topic="compare"
    onKeyDown={handleNavigation} onKeyDownCapture={handleSwap}>
    {content}
  </div>;
  const themed = standalone && hasThemedWindowFrame();
  return <>
    <Dialog title={t("Compare files")} helpTopic="compare" fontZoom="compare" wide standalone={standalone} onClose={requestClose}
      windowControls={themed ? <WindowControls onClose={requestClose} closeDisabled={saving} /> : undefined}
      windowResizeEdges={themed}
      onKeyDownCapture={handleSwap} onKeyDown={handleNavigation}>
      {content}
    </Dialog>
    {files && confirm && <Dialog title={t("Unsaved changes")} tone="warning" onClose={() => { if (!saving) setConfirm(false); }}>
      <div className="dialog-body transfer-body">
        {dirty.map((side) => <fieldset className="comparison-save" key={side} disabled={saving}>
          <legend>{t(side === leftFile ? "Left file" : "Right file")} · {files[side].name}</legend>
          <label className="field">{t("Save changes")}
            <select value={destinations[side] === null ? "original" : "copy"}
              onChange={(event) => setDestinations({ ...destinations, [side]: event.target.value === "original" ? null : "" })}>
              <option value="original" disabled={!writableTextPlace(files[side].place, files[side].extension)}>{t("Overwrite original")}</option>
              <option value="copy">{t("Save as")}</option>
            </select>
          </label>
          {destinations[side] !== null && <PathField id={`compare-save-${side}`} label={t("Save as")} value={destinations[side]}
            onChange={(path) => setDestinations({ ...destinations, [side]: path })}
            browse="save" browsePath={files[side].name} includeFiles />}
        </fieldset>)}
        {saveError && <p role="alert" className="dialog-error">{errorText(saveError)}</p>}
      </div>
      <footer className="dialog-footer">
        <Button type="button" data-initial-focus disabled={saving} onClick={() => setConfirm(false)}>{t("Keep editing")}</Button>
        <Button type="button" className="alert-confirm" disabled={saving} onClick={onClose}>{t("Discard changes")}</Button>
        <Button type="button" className="primary" disabled={saving || dirty.some((side) => destinations[side]?.trim() === "")}
          onClick={() => { void saveAndClose(); }}>{t(saving ? "Saving…" : "Save and close")}</Button>
      </footer>
    </Dialog>}
  </>;
}
