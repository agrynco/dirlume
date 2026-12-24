import { errorText, t } from "./i18n";
import { Button } from "./Button";
import { MenuEntry } from "./Menu";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { Channel } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type IBufferRange, type IMarker, type ITerminalOptions, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { X } from "lucide-react";
import { ContextMenuAction, FileContextMenu } from "./FileContextMenu";
import { api, describeError, windowsClient, type ShellCompletionEnvironment, type TerminalCommand,
  type TerminalDraftInput, type TerminalInvocation, type TerminalOutput, type TerminalSession } from "./api";
import type { Scheme, Theme } from "./appearance";
import { changeShellDirectory } from "./shell";
import { bindingMatches, eventShortcut } from "./preferences";
import { CommandSuggestions, commandSuggestions, moveSuggestion, type CommandSuggestion } from "./CommandSuggestions";
import { createTerminalSnippetTicket, replaceTerminalRange, replaceTerminalSnippet, terminalDraftCells,
  terminalWordBoundary, trackTerminalDraft, type TerminalDraft } from "./terminalDraft";
import { createTerminalCommandHighlight } from "./terminalCommandHighlight";
import { recordTerminalDebug, type TerminalDebugEvent } from "./diagnostics";
import { terminalBufferText, terminalMcpCommand, type TerminalMcpCompletion, type TerminalMcpHandle, type TerminalMcpPrompt } from "./terminalMcp";
import { showTooltipAtPointer } from "./tooltips";
import "@xterm/xterm/css/xterm.css";

// Focus and device reports are forwarded to the PTY without changing input state.
const terminalReport = /^\x1b(?:\[(?:[IO]|\??[\d;]+[Rcnt])|\][\s\S]*(?:\x07|\x1b\\))$/;
const macClient = /Macintosh/.test(navigator.userAgent);
const windowsStartupTimeout = 15_000;
const sshDirectoryKey = "\x1b[999~";
const directoryTimeout = 8_000;
const insertModeKey = "\x1b[2~";
const terminalAnnouncementLimit = 4096;
const terminalSelectionKeys = [
  { command: "selectTerminalCharacterLeft", key: "Shift+ArrowLeft", direction: -1, word: false, wire: "\x1b[15;8~" },
  { command: "selectTerminalCharacterRight", key: "Shift+ArrowRight", direction: 1, word: false, wire: "\x1b[17;8~" },
  { command: "selectTerminalWordLeft", key: "Ctrl+Shift+ArrowLeft", direction: -1, word: true, wire: "\x1b[18;8~" },
  { command: "selectTerminalWordRight", key: "Ctrl+Shift+ArrowRight", direction: 1, word: true, wire: "\x1b[19;8~" },
] as const;
type TerminalSelectionShortcuts = Record<(typeof terminalSelectionKeys)[number]["command"], readonly string[]>;
const terminalCharacters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function limitTerminalAnnouncements(terminal: Terminal) {
  const region = terminal.element?.querySelector(".xterm-accessibility .live-region");
  if (!region) return;

  // xterm limits announcements by line feeds. Full-screen redraws can use only cursor movement.
  const observer = new MutationObserver(() => {
    const text = region.textContent ?? "";
    if (text.length <= terminalAnnouncementLimit) return;
    region.textContent = text.slice(-terminalAnnouncementLimit).replace(/^[\uDC00-\uDFFF]/u, "");
  });
  observer.observe(region, { childList: true, characterData: true, subtree: true });
  return observer;
}

function isWebLink(text: string) {
  if (!/^https?:\/\/[^/\\?#\s]/i.test(text) || /[\p{Cc}\s\\]|%(?![\da-f]{2})/iu.test(text)) return false;
  try { return Boolean(new URL(text).hostname); } catch { return false; }
}

const lightAnsi: ITheme = {
  red: "#a12033", green: "#245d26", yellow: "#765000", blue: "#164ea5", magenta: "#783179", cyan: "#005e67",
  brightRed: "#ae304b", brightGreen: "#306b35", brightYellow: "#815500", brightBlue: "#245bb5",
  brightMagenta: "#88428b", brightCyan: "#006b74",
};
const darkAnsi: ITheme = {
  red: "#ee808a", green: "#91cf94", yellow: "#dfb758", blue: "#81b0f1", magenta: "#dba0e6", cyan: "#72d0d5",
  brightRed: "#ffa2a8", brightGreen: "#a9ebb1", brightYellow: "#f8d477", brightBlue: "#a5caff",
  brightMagenta: "#efbff4", brightCyan: "#9ee9ed",
};

function isLightBackground(hex: string) {
  // Choose the ANSI palette against the resolved background, including custom schemes.
  const luminance = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * luminance[0] + 0.7152 * luminance[1] + 0.0722 * luminance[2] > 0.179;
}

function terminalAppearance(compact: boolean): ITerminalOptions {
  const root = getComputedStyle(document.documentElement);
  const value = (name: string) => root.getPropertyValue(name).trim();
  const surface = compact ? "command" : "terminal";
  const background = value(`--${surface}-bg`);
  return {
    fontFamily: value(`--${surface}-font`),
    fontSize: Number.parseFloat(value(`--font-zoom-${surface}`) || value(`--${surface}-size`)),
    minimumContrastRatio: 4.5,
    theme: {
      ...(isLightBackground(background) ? lightAnsi : darkAnsi),
      background, foreground: value(`--${surface}-ink`),
      cursor: value(compact ? "--command-caret" : "--terminal-cursor"), cursorAccent: background,
      selectionBackground: value(`--${surface}-selection`),
      selectionInactiveBackground: value(`--${surface}-selection`),
      selectionForeground: compact ? value("--command-selection-ink") : undefined,
    },
  };
}

export default function TerminalPanel({ session, directory, directoryRequest, visible, compact, theme, scheme, fontSize, pendingCommands, watchEnvironment,
  history, commandHistory, copyShortcut, pasteShortcut, selectionShortcuts, pasteOnRightClick, onClipboardError, onTerminalError, onDisconnected,
  onCommandsQueued, rowHeight, onCommandSubmitted, onDirectoryChange, focusRequested, focusHint, onFileOpens,
  returnShortcut, onReturnToPane, onPromptKey, onDraftSubmitted, onRestart, onRunFinished, onClose, mcpTerminals, debugMode }: {
  session: TerminalSession;
  directory: string | null;
  directoryRequest?: number;
  visible: boolean;
  compact?: boolean;
  debugMode: boolean;
  focusHint?: React.ReactNode;
  theme: Theme;
  scheme: Scheme | null;
  fontSize?: number;
  pendingCommands: TerminalCommand[];
  watchEnvironment: boolean;
  history: readonly string[];
  commandHistory: readonly string[];
  copyShortcut: readonly string[];
  pasteShortcut: readonly string[];
  selectionShortcuts: TerminalSelectionShortcuts;
  pasteOnRightClick: boolean;
  onClipboardError: (error: unknown) => void;
  onTerminalError: (message: string) => void;
  onDisconnected?: () => void;
  onCommandsQueued: (count: number) => void;
  onCommandSubmitted: (command: string) => void;
  onDirectoryChange: (directory: string) => void;
  rowHeight: { current: number };
  focusRequested: { current: number | null };
  onFileOpens: () => void;
  returnShortcut: readonly string[];
  onReturnToPane?: () => void;
  onPromptKey?: (event: KeyboardEvent, focus: () => void) => boolean;
  onDraftSubmitted?: () => void;
  onRestart?: () => void;
  onRunFinished?: () => void;
  onClose: () => void;
  mcpTerminals: Map<number, TerminalMcpHandle>;
}) {
  const remoteTerminal = session.kind === "ssh";
  const menuRun = session.kind === "local" && !!session.userMenu;
  const cmd = windowsClient && session.kind === "local" && session.shell === "cmd" && !menuRun;
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<{ term: Terminal; fit: () => void; paste: () => void; copy: (text: string) => void;
    openLink: (href: string) => void; refreshHighlight: () => void; reportLayout: () => void } | null>(null);
  const debug = useRef(debugMode);
  debug.current = debugMode;
  const [shellDirectory, setShellDirectory] = useState(session.path);
  const [environmentChanged, setEnvironmentChanged] = useState(false);
  const [commandsWaiting, setCommandsWaiting] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const stopRun = useRef<(() => void) | null>(null);
  const runFinished = useRef(onRunFinished);
  runFinished.current = onRunFinished;
  const draftActions = useRef({ returnShortcut, selectionShortcuts, onReturnToPane, onPromptKey, onDraftSubmitted });
  draftActions.current = { returnShortcut, selectionShortcuts, onReturnToPane, onPromptKey, onDraftSubmitted };
  const [menu, setMenu] = useState<{ x: number; y: number; selection: string; href: string | null } | null>(null);
  const suggestionId = useId();
  const [popup, setPopup] = useState<{ options: CommandSuggestion[]; selected: number; style: CSSProperties } | null>(null);
  const chooseSuggestion = useRef<(option: CommandSuggestion) => void>(() => {});
  const suspendSuggestions = useRef<() => void>(() => {});
  const sharedHistory = useRef(commandHistory);
  sharedHistory.current = commandHistory;
  const localHistory = useRef(history);
  localHistory.current = history;
  const enqueue = useRef<((command: TerminalCommand) => void) | null>(null);
  const moveTo = useRef<((path: string | null) => void) | null>(null);
  const acknowledge = useRef(onCommandsQueued);
  acknowledge.current = onCommandsQueued;
  const record = useRef(onCommandSubmitted);
  record.current = onCommandSubmitted;
  const reportDirectory = useRef(onDirectoryChange);
  reportDirectory.current = onDirectoryChange;
  const reportError = useRef(onTerminalError);
  reportError.current = onTerminalError;
  const reportDisconnected = useRef(onDisconnected);
  reportDisconnected.current = onDisconnected;
  const clipboard = useRef({ copyShortcut, pasteShortcut, pasteOnRightClick, onClipboardError, visible });
  clipboard.current = { copyShortcut, pasteShortcut, pasteOnRightClick, onClipboardError, visible };

  useEffect(() => {
    if (!windowsClient || !watchEnvironment) return;
    let open = true;
    const listener = listen("terminal-environment-changed", () => {
      if (open) setEnvironmentChanged(true);
    });
    return () => {
      open = false;
      void listener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [watchEnvironment]);

  useEffect(() => {
    const surface = container.current;
    if (!surface) return;
    const terminalSurface = surface;
    let linkMouseDown: { x: number; y: number; dragged: boolean } | null = null;
    let hoveredLink: { href: string; range: IBufferRange } | null = null;
    let dismissLinkTooltip: (() => void) | undefined;
    const term = new Terminal({
      ...terminalAppearance(surface.parentElement?.hasAttribute("data-compact") ?? false),
      // ConPTY redraws the viewport on expansion. Pulling scrollback into it displaces the input row.
      windowsPty: windowsClient && session.kind === "local" ? { backend: "conpty" } : {},
      cursorStyle: "underline", cursorBlink: true, screenReaderMode: true, rightClickSelectsWord: false,
      allowProposedApi: session.kind === "ssh" || windowsClient,
      linkHandler: { activate: activateLink, hover: hoverLink, leave: hideLinkTooltip },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon(activateLink, { hover: hoverLink, leave: hideLinkTooltip }));
    term.open(surface);
    const announcementObserver = session.kind === "ssh" ? limitTerminalAnnouncements(term) : undefined;
    const bashHighlight = session.kind === "ssh" ? createTerminalCommandHighlight(term) : undefined;
    const promptHighlight = windowsClient && session.kind === "local" ? createTerminalCommandHighlight(term) : undefined;
    const highlight = bashHighlight ?? promptHighlight;

    function trackLinkDrag(event: MouseEvent) {
      if (linkMouseDown && Math.hypot(linkMouseDown.x - event.clientX, linkMouseDown.y - event.clientY) > 4) {
        linkMouseDown.dragged = true;
      }
    }

    function activateLink(event: MouseEvent, href: string) {
      if (!strip.hidden || event.button !== 0 || !linkMouseDown || !clipboard.current.visible) return;
      trackLinkDrag(event);
      const { dragged } = linkMouseDown;
      linkMouseDown = null;
      if (!dragged && !term.hasSelection()) openLink(href);
    }

    function openLink(href: string) {
      if (stopped || !clipboard.current.visible || !isWebLink(href)) return;
      void api.openWebLink(href).catch((error: unknown) => {
        if (!stopped) reportError.current(t("Could not open the terminal link. {0}", errorText(describeError(error))));
      });
    }

    function hoverLink(event: MouseEvent, href: string, range: IBufferRange) {
      hideLinkTooltip();
      hoveredLink = isWebLink(href) ? { href, range } : null;
      if (hoveredLink && !event.buttons && strip.hidden) dismissLinkTooltip = showTooltipAtPointer(terminalSurface, href, event);
    }

    function hideLinkTooltip() {
      dismissLinkTooltip?.();
      dismissLinkTooltip = undefined;
    }
    function linkAt(event: MouseEvent) {
      const screen = terminalSurface.querySelector(".xterm-screen")?.getBoundingClientRect();
      if (!strip.hidden || !hoveredLink || !screen?.width || !screen.height || event.clientX < screen.left || event.clientX >= screen.right ||
          event.clientY < screen.top || event.clientY >= screen.bottom) return null;
      // xterm reports one-based buffer ranges and may not repeat hover on the same cell after the menu closes.
      const column = Math.floor((event.clientX - screen.left) * term.cols / screen.width) + 1;
      const line = Math.floor((event.clientY - screen.top) * term.rows / screen.height) + term.buffer.active.viewportY + 1;
      const { start, end } = hoveredLink.range;
      return (line > start.y || (line === start.y && column >= start.x)) &&
        (line < end.y || (line === end.y && column <= end.x)) ? hoveredLink.href : null;
    }
    function reportDebug(event: TerminalDebugEvent, requested?: { rows: number; columns: number }) {
      if (!debug.current) return;
      const panel = terminalSurface.parentElement;
      const buffer = term.buffer.active;
      recordTerminalDebug({
        event, timestampMs: Date.now(), session: session.id,
        mode: panel?.hasAttribute("data-compact") ? "compact" : "expanded", visible: !panel?.hidden,
        rows: term.rows, columns: term.cols, cursorRow: buffer.cursorY, cursorColumn: buffer.cursorX,
        viewportRow: buffer.viewportY, bufferBaseRow: buffer.baseY, requested,
      });
    }
    // PSReadLine remembers the absolute prompt row until submission. Shrinking ConPTY
    // to one row makes its next edit appear below the prompt after expansion.
    const powershell = windowsClient && session.kind === "local" && !cmd;
    let expandedRows = 1;
    function positionCompactRow() {
      if (!powershell || !term.element) return;
      const compact = terminalSurface.parentElement?.hasAttribute("data-compact");
      term.element.style.top = compact ? `${-term.buffer.active.cursorY * rowHeight.current}px` : "";
    }
    const cursorMoved = term.onCursorMove(positionCompactRow);
    // Leave input, selection and the real wrapped rows in xterm. Only mirror
    // known single-line prompt edits while their rendered width overflows.
    const strip = document.createElement("div");
    strip.className = "terminal-draft-strip";
    strip.setAttribute("aria-hidden", "true");
    strip.hidden = true;
    const line = document.createElement("span");
    const caret = document.createElement("i");
    strip.append(line);
    surface.append(strip);
    let stripPrompt = "";
    let frame = 0;
    function scheduleStrip() {
      if (!frame) frame = requestAnimationFrame(renderStrip);
    }
    function renderStrip() {
      frame = 0;
      const buffer = term.buffer.active;
      const current = snippetDraft();
      if (current && !current.text) {
        stripPrompt = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(false, 0, buffer.cursorX) ?? "";
      }
      if (current?.text && terminalSurface.parentElement?.hasAttribute("data-compact") &&
          !term.hasSelection() && !/\p{Cc}/u.test(current.text)) {
        line.replaceChildren(stripPrompt + current.text.slice(0, current.caret), caret, current.text.slice(current.caret));
        strip.hidden = false;
        const width = strip.clientWidth;
        const overflow = line.offsetWidth - width;
        if (width && overflow > 0) {
          const shift = Math.min(overflow, Math.max(0, caret.offsetLeft - Math.floor(width / 2)));
          line.style.transform = "translateX(-" + shift + "px)";
          terminalSurface.dataset.tooltipAlways = "true";
          terminalSurface.dataset.tooltip = current.text;
          return;
        }
      }
      strip.hidden = true;
      line.replaceChildren();
      delete terminalSurface.dataset.tooltip;
      delete terminalSurface.dataset.tooltipAlways;
    }
    const fit = () => {
      scheduleStrip();
      if (!surface.clientWidth || !surface.clientHeight) return;
      const dimensions = fitAddon.proposeDimensions();
      if (!dimensions) return;
      const compact = surface.parentElement?.hasAttribute("data-compact");
      if (!compact) expandedRows = dimensions.rows;
      const rows = compact && !powershell ? 1 : expandedRows;
      const requested = debug.current && (rows !== term.rows || dimensions.cols !== term.cols) ?
        { rows, columns: dimensions.cols } : undefined;
      if (requested) reportDebug("resize_requested", requested);
      term.resize(dimensions.cols, rows);
      if (requested) reportDebug("resize_applied", requested);
      const height = surface.querySelector(".xterm-screen")?.getBoundingClientRect().height;
      if (height && term.rows) {
        rowHeight.current = height / term.rows;
        surface.style.setProperty("--terminal-row-height", `${rowHeight.current}px`);
        positionCompactRow();
      }
    };
    instance.current = { term, fit, paste, copy, openLink, refreshHighlight: () => highlight?.refresh(),
      reportLayout: () => reportDebug("layout") };
    fit();
    const output = new Channel<TerminalOutput>();
    let stopped = false;
    let closed = false;
    let opened = false;
    let reachedPrompt = false;
    let atPrompt = false;
    let menuInFlight = false;
    let tracksPrompt = true;
    let draft = false;
    let currentDirectory: string | null = session.path;
    let directoryRevision = 0;
    let nextDirectory: string | null = null;
    let followingPane = false;
    let queued = Promise.resolve();
    let resizing = Promise.resolve();
    const remote = session.kind === "ssh";
    const windows = !remote && windowsClient;
    let startupTimer = 0;
    let closing: Promise<void> | undefined;
    let installedPrompt = false;
    let recall: { entries: readonly string[]; index: number; original: TerminalDraft } | null = null;
    let editable: TerminalDraft | null = null;
    let sshSearchPath: string | null = null;
    let shellEnvironment: ShellCompletionEnvironment | undefined;
    let environmentMarker = "";
    let editorSupported = false;
    let insertModeSupported = false;
    let promptSelectionSupported = false;
    let powershellSelectionKeys = false;
    let cmdInputStart: { marker: IMarker; column: number } | null = null;
    let cmdSelectionAnchor: number | null = null;
    let promptRangeCleared = false;
    let selectionRequest: { receive: (value: string) => void; timer: number } | null = null;
    let overwrite = false;
    const sessionHistory: string[] = [];
    let revision = 0;
    let options: CommandSuggestion[] = [];
    let selected = -1;
    const promptToken = `Dirlume-${crypto.getRandomValues(new Uint32Array(4)).join("-")}`;
    const promptPrefix = promptToken + ":";
    const decoder = new TextDecoder();
    const internalPrefix = cmd ? "" : windows ? "$null = '" + promptToken + "'; " : ": '" + promptToken + "'; ";
    let lastCommand = 0;
    let quietDirectorySupported = false;
    let quietDirectory: { path: string; phase: "request" | "payload" | "prompt"; deferredInput: string[]; timer: number } | null = null;
    const submitted = new Map<string, { original: string; pending: number }>();
    const applicationQueue: TerminalInvocation[] = [];
    const draftQueue: (TerminalDraftInput | string)[] = [];
    let mcpCommand: { id: string; start?: IMarker; column: number; timer: number;
      resolve: (result: TerminalMcpCompletion) => void; reject: (error: Error) => void } | null = null;
    // Keep the accessibility receiver beside the xterm input so a request
    // can only target the terminal that owns focus.
    const snippetInput = windowsClient && !menuRun && term.textarea?.parentElement
      ? document.createElement("input") : null;
    let snippetTicket = "";
    let snippetInputHasTerminalFocus = false;
    let returnSnippetFocusTimer = 0;
    if (snippetInput) {
      snippetInput.className = "dirlume-terminal-snippet-input";
      snippetInput.tabIndex = -1;
      snippetInput.hidden = true;
      snippetInput.setAttribute("aria-label", t("Insert KSwitcher snippet"));
      term.textarea?.parentElement?.append(snippetInput);
      snippetInput.addEventListener("input", insertSnippet);
      snippetInput.addEventListener("focus", () => {
        // WebView2 focuses the receiver before applying an accessibility edit.
        returnSnippetFocusTimer = window.setTimeout(restoreSnippetFocus, 100);
      });
    }

    function snippetDraft() {
      const buffer = term.buffer.active;
      return atPrompt && !closed && !stopped && clipboard.current.visible &&
        buffer.type === "normal" && buffer.viewportY === buffer.baseY
        ? editable : null;
    }

    function syncSnippetInput() {
      scheduleStrip();
      if (!snippetInput) return;
      if (!snippetDraft()) snippetTicket = "";
      else if (!snippetTicket) snippetTicket = createTerminalSnippetTicket();
      snippetInput.hidden = !snippetTicket;
      snippetInput.value = snippetTicket;
    }

    function insertSnippet() {
      if (!snippetInput) return;
      const focus = document.activeElement;
      const input = document.hasFocus() &&
        (focus === term.textarea || snippetInputHasTerminalFocus && focus === snippetInput) && snippetDraft();
      const replacement = input && snippetTicket && replaceTerminalSnippet(input, snippetTicket, snippetInput.value,
        term.modes.applicationCursorKeysMode, term.modes.bracketedPasteMode);
      if (replacement) {
        editable = replacement.draft;
        snippetTicket = "";
        hideSuggestions();
        sendInsert(replacement.data);
      }
      restoreSnippetFocus();
    }

    function restoreSnippetFocus() {
      window.clearTimeout(returnSnippetFocusTimer);
      const restore = snippetInputHasTerminalFocus && document.hasFocus() && !closed && !stopped &&
        clipboard.current.visible && document.activeElement === snippetInput;
      snippetInputHasTerminalFocus = false;
      if (restore) term.focus();
      syncSnippetInput();
    }

    function hideSuggestions() {
      revision++;
      options = [];
      selected = -1;
      setPopup(null);
      term.textarea?.removeAttribute("aria-controls");
      term.textarea?.removeAttribute("aria-activedescendant");
    }

    function renderSuggestions() {
      const screen = surface?.querySelector(".xterm-screen")?.getBoundingClientRect();
      if (!screen?.width || !options.length) return;
      const cursor = term.buffer.active;
      const row = cursor.baseY + cursor.cursorY - cursor.viewportY;
      if (row < 0 || row >= term.rows) return hideSuggestions();
      const cellHeight = screen.height / term.rows;
      const cellWidth = screen.width / term.cols;
      const y = screen.top + row * cellHeight;
      const gap = 4;
      const windowWidth = document.documentElement.clientWidth;
      const x = Math.max(gap, screen.left + Math.min(cursor.cursorX * cellWidth, screen.width - cellWidth));
      const horizontal = {
        left: x, right: "auto", maxWidth: Math.max(0, windowWidth - 2 * gap),
        // The percentage uses the list's own width, including labels and padding.
        transform: `translateX(min(0px, calc(${windowWidth - x - gap}px - 100%)))`,
      };
      const down = screen.bottom - y - cellHeight - gap;
      const above = y - screen.top - gap;
      const fontSize = Number(term.options.fontSize) || 14;
      const wantedHeight = Math.min(6, options.length) * (Math.ceil(fontSize * 1.35) + 6) + 8;
      // A short terminal can place the list above its viewport without covering the active line.
      const minimumHeight = Math.ceil(fontSize * 1.35) + 14;
      const roomAbove = Math.max(down, above) < minimumHeight ? y - gap : above;
      const below = down >= wantedHeight || down >= roomAbove;
      const vertical = below
        ? { top: y + cellHeight + gap, bottom: "auto", maxHeight: Math.min(down, wantedHeight) }
        : { top: "auto", bottom: innerHeight - y + gap, maxHeight: Math.min(roomAbove, wantedHeight) };
      term.textarea?.setAttribute("aria-controls", suggestionId);
      if (selected >= 0) term.textarea?.setAttribute("aria-activedescendant", `${suggestionId}-${selected}`);
      else term.textarea?.removeAttribute("aria-activedescendant");
      setPopup({ options, selected, style: { ...horizontal, ...vertical } });
    }

    async function completeDraft() {
      const current = editable;
      const directory = currentDirectory;
      if (!current?.text.trim() || !directory || !clipboard.current.visible || !term.textarea?.matches(":focus")) return;
      const requested = revision;
      const history = remote ? sessionHistory : localHistory.current;
      const prefix = windows ? current.text.toLowerCase() : current.text;
      const recent = current.caret === current.text.length ? [...new Set(history.filter((line) =>
        (windows ? line.toLowerCase() : line).startsWith(prefix)))].slice(0, 5) : [];
      options = commandSuggestions(current.text, recent);
      renderSuggestions();
      const completion = remote
        ? sshSearchPath === null ? Promise.resolve(null) : api.completeSshTerminal(session.id, promptToken, current.text, current.caret, directory, sshSearchPath, shellEnvironment)
        : api.completeCommand(promptToken, current.text, current.caret, directory, session.refreshEnvironment, shellEnvironment, cmd ? session.id : undefined);
      const batch = await completion.catch(() => null);
      if (requested !== revision || !clipboard.current.visible || closed || stopped || !batch) return;
      const previous = options[selected];
      options = commandSuggestions(current.text, recent, batch);
      selected = previous ? options.findIndex((option) => option.history === previous.history &&
        option.text === previous.text && option.index === previous.index && option.length === previous.length) : -1;
      renderSuggestions();
    }

    chooseSuggestion.current = (option) => {
      if (!editable || !options.includes(option)) return;
      const replacement = replaceTerminalRange(editable, option.index, option.length, option.text,
        term.modes.applicationCursorKeysMode, term.modes.bracketedPasteMode);
      if (replacement) {
        editable = replacement.draft;
        const trailingQuote = option.directory &&
          (cmd && option.text.startsWith('"') && option.text.endsWith('"') ||
           windows && option.text.startsWith("'") && option.text.endsWith("'") || remote && option.text.endsWith("/'"));
        const arrow = term.modes.applicationCursorKeysMode ? "\x1bOD" : "\x1b[D";
        if (trailingQuote) editable = { ...editable, caret: editable.caret - 1 };
        sendInsert(replacement.data + (trailingQuote ? arrow : ""));
      }
      hideSuggestions();
      term.focus();
      if (replacement && (windows || remote) && option.directory) void completeDraft();
    };
    suspendSuggestions.current = hideSuggestions;
    const focusTerminal = () => reportDebug("focus");
    function blurTerminal(event: FocusEvent) {
      reportDebug("blur");
      snippetInputHasTerminalFocus = snippetInput !== null && event.relatedTarget === snippetInput;
      if (event.relatedTarget && !snippetInputHasTerminalFocus) {
        snippetTicket = "";
        syncSnippetInput();
      }
      hideSuggestions();
    }
    term.textarea?.addEventListener("focus", focusTerminal);
    term.textarea?.addEventListener("blur", blurTerminal);

    function runQueuedCommand() {
      if (closed || stopped || !opened || (tracksPrompt && (!atPrompt || draft))) return false;
      const entry = applicationQueue.shift();
      if (!entry) return false;
      setCommandsWaiting(applicationQueue.length > 0);
      const { command, directory, menu } = entry;
      // This command already tries to enter the requested directory and show any failure.
      if (nextDirectory === directory) nextDirectory = null;
      const prefix = tracksPrompt ? internalPrefix : "";
      const location = changeShellDirectory(directory, windows);
      const guard = windows ? `try { ${location} } catch { Write-Error -ErrorRecord $_ -ErrorAction Continue; return }; ` : `${location} && `;
      // Local User Menu definitions retain their PowerShell syntax in a CMD session.
      const text = cmd
        ? menu ? '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -EncodedCommand ' + encodePowerShell(guard + command) : command
        : prefix + guard + (tracksPrompt || menu ? shellCommand(command) : command);
      menuInFlight = !!menu;
      if (!menu) {
        const prior = submitted.get(text);
        if (submitted.size >= 1000 && !prior) {
          const oldest = submitted.keys().next().value;
          if (oldest !== undefined) submitted.delete(oldest);
        }
        submitted.set(text, { original: command, pending: (prior?.pending ?? 0) + 1 });
      }
      term.scrollToBottom();
      send(text + "\r", true, (error) => endSession(t("This terminal session has closed."), error, true));
      return true;
    }

    function commandFailed(error: unknown) {
      reportError.current(t("Could not submit the command. {0}", errorText(describeError(error))));
    }

    function applyDrafts() {
      if (!draftQueue.length || !opened || closed || stopped || tracksPrompt && !atPrompt) return;
      if (!applicationQueue.length) setCommandsWaiting(false);
      for (const item of draftQueue.splice(0)) {
        if (typeof item === "string") {
          receiveInput(item);
          continue;
        }
        const { text, replace } = item;
        const value = shellCommand(text);
        if (replace && editable?.text) {
          const replacement = replaceTerminalRange(editable, 0, editable.text.length, value,
            term.modes.applicationCursorKeysMode, term.modes.bracketedPasteMode);
          if (replacement) { editable = replacement.draft; sendInsert(replacement.data); }
        } else {
          term.paste(value);
        }
      }
    }

    function closeSession() {
      closing ??= opening.then(() => api.closeTerminal(session.id)).catch(() => {});
    }

    function endSession(reason: string, error: unknown, writeFailed = false, disconnected = false) {
      if (closed || stopped) return;
      closed = true;
      if (mcpCommand?.start) finishMcpCommand("closed");
      else rejectMcpCommand(new Error(reason));
      bashHighlight?.cancel();
      clearTimeout(startupTimer);
      if (quietDirectory) clearTimeout(quietDirectory.timer);
      setSessionError(remote ? null : reason);
      editable = null;
      finishSelection("");
      hideSuggestions();
      closeSession();
      if (writeFailed || applicationQueue.length || draftQueue.some((entry) => typeof entry === "string" && entry.endsWith("\r"))) commandFailed(error);
      applicationQueue.length = 0;
      draftQueue.length = 0;
      setCommandsWaiting(false);
      if (remote && (writeFailed || disconnected)) reportDisconnected.current?.();
    }

    function shellCommand(command: string) {
      if (cmd) return command;
      const dnsFlush = windows && command.match(/^[ \t]*(ipconfig(?:\.exe)?)[ \t]+(\/flushdns)[ \t]*$/i);
      if (dnsFlush) return "Invoke-DirlumeDnsFlush '" + dnsFlush[1] + "' '" + dnsFlush[2] + "'";
      if (!/\p{Cc}/u.test(command)) return command;
      const encoded = encode(command);
      if (windows) return ". ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encoded + "'))))";
      return "__dirlume_command=$(printf '%s' '" + encoded + "' | base64 -d; printf .); eval \"${__dirlume_command%.}\"";
    }

    function encode(value: string) {
      return btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(""));
    }

    function encodePowerShell(value: string) {
      let bytes = "";
      for (let index = 0; index < value.length; index++) {
        const unit = value.charCodeAt(index);
        bytes += String.fromCharCode(unit & 255, unit >> 8);
      }
      return btoa(bytes);
    }

    function decode(value: string) {
      return decoder.decode(Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0)));
    }

    function activeCursor() {
      const buffer = term.buffer.active;
      return { line: buffer.baseY + buffer.cursorY, column: buffer.cursorX };
    }

    function readMcpTerminal() {
      const active = term.buffer.active;
      const last = (length: number) => ({ line: length - 1, column: term.cols });
      const start = { line: 0, column: 0 };
      const text = terminalBufferText(active, start, last(active.length));
      if (active.type === "normal") return { ...text, directory: currentDirectory };
      const normal = term.buffer.normal;
      const scrollback = terminalBufferText(normal, start, last(normal.length));
      return { text: scrollback.text + "\n" + text.text, truncated: scrollback.truncated || text.truncated, directory: currentDirectory };
    }

    function mcpPrompt(): TerminalMcpPrompt {
      if (cmd) throw new Error("Terminal command approval is unavailable in Command Prompt.");
      if (!opened || closed || stopped || !clipboard.current.visible || !tracksPrompt || !currentDirectory) {
        throw new Error("There is no active Terminal session with a known working directory.");
      }
      if (!atPrompt || draft || quietDirectory || nextDirectory !== null || applicationQueue.length || draftQueue.length || mcpCommand) {
        throw new Error("Wait for an empty Terminal prompt before requesting a command.");
      }
      return { directory: currentDirectory, revision: directoryRevision };
    }

    function takeMcpCommand() {
      const command = mcpCommand;
      mcpCommand = null;
      if (command) clearTimeout(command.timer);
      return command;
    }

    function rejectMcpCommand(error: Error) {
      const command = takeMcpCommand();
      command?.start?.dispose();
      command?.reject(error);
    }

    function finishMcpCommand(status: TerminalMcpCompletion["status"], exitCode: number | null = null) {
      const command = takeMcpCommand();
      if (!command) return;
      const capture = command.start && term.buffer.active.type === "normal"
        ? terminalBufferText(term.buffer.normal, { line: command.start.line, column: command.column }, activeCursor())
        : { text: "", truncated: Boolean(command.start) };
      command.start?.dispose();
      command.resolve({ status, exitCode, output: capture.text, truncated: capture.truncated });
    }

    function runMcpCommand(command: string, expected: TerminalMcpPrompt) {
      const live = mcpPrompt();
      if (expected.revision !== live.revision || expected.directory !== live.directory) {
        throw new Error("The Terminal session or working directory changed. Submit a new MCP request.");
      }
      const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
      const text = internalPrefix + terminalMcpCommand(encode(command), live.directory, promptToken, id, windows);
      if (/\p{Cc}/u.test(live.directory) || new TextEncoder().encode(text).length > 3900) {
        throw new Error("The command and working directory are too long or contain unsupported characters.");
      }
      return new Promise<TerminalMcpCompletion>((resolve, reject) => {
        const timer = window.setTimeout(() => finishMcpCommand("running"), 50_000);
        mcpCommand = { id, column: 0, timer, resolve, reject };
        menuInFlight = true;
        term.scrollToBottom();
        send(text + "\r", true, (error) => endSession(t("This terminal session has closed."), error, true));
      });
    }

    const mcpHandle = { read: readMcpTerminal, prompt: mcpPrompt, run: runMcpCommand };
    if (!menuRun) mcpTerminals.set(session.id, mcpHandle);

    function reportCommand(text: string) {
      if (!text.startsWith(internalPrefix)) {
        if (text.trim()) {
          if (remote) {
            sessionHistory.unshift(text);
            if (sessionHistory.length > 1000) sessionHistory.pop();
          }
          record.current(text);
        }
        return;
      }
      const entry = submitted.get(text);
      if (entry && entry.pending > 0) entry.pending--;
      else if (entry) record.current(entry.original);
    }
    function recordMarker(encoded: string, sequence?: string) {
      if (!encoded) return;
      if (sequence !== undefined) {
        const count = Number(sequence);
        if (!Number.isSafeInteger(count) || count <= lastCommand) return;
        lastCommand = count;
      }
      reportCommand(decode(encoded));
    }

    function recoverPowerShellDirectory(error: string) {
      if (!quietDirectory || closed || stopped) return;
      const { deferredInput, timer } = quietDirectory;
      clearTimeout(timer);
      quietDirectory = null;
      followingPane = false;
      atPrompt = true;
      editable = editorSupported ? { text: "", caret: 0 } : null;
      reportError.current(error);
      for (const input of deferredInput) receiveInput(input);
      if (!runQueuedCommand()) synchronize();
    }

    function synchronize() {
      if (!opened || !atPrompt || draft || closed || stopped) return;
      if (nextDirectory === null) return;
      const next = nextDirectory;
      nextDirectory = null;
      if (currentDirectory !== next) {
        followingPane = true;
        if (!quietDirectorySupported) {
          send(internalPrefix + changeShellDirectory(next, windows) + "\r");
          return;
        }
        atPrompt = false;
        editable = null;
        hideSuggestions();
        const timer = window.setTimeout(() => {
          if (!quietDirectory) return;
          if (windows) {
            recoverPowerShellDirectory(t("Could not synchronize the PowerShell directory."));
            return;
          }
          quietDirectorySupported = false;
          quietDirectory.phase = "prompt";
          // The shell-side read also has a deadline. Cancel any pending input and request a fresh prompt.
          writeTerminal("\x03\r");
          reportError.current(t("Could not synchronize the SSH terminal directory."));
        }, directoryTimeout);
        quietDirectory = { path: next, phase: windows ? "prompt" : "request", deferredInput: [], timer };
        if (windows) {
          const request = quietDirectory;
          queued = queued.then(async () => {
            if (quietDirectory === request && !closed && !stopped) await api.followTerminalDirectory(session.id, next);
          }).catch((error: unknown) => {
            if (quietDirectory === request) recoverPowerShellDirectory(errorText(describeError(error)));
          });
        } else writeTerminal(sshDirectoryKey);
      }
    }
    function prompt(title: string) {
      if (!title.startsWith(promptPrefix)) return false;
      if (closed || stopped) return true;
      if (remote && title === promptPrefix + "bash-input") {
        bashHighlight?.start();
        return true;
      }
      if (remote && title === promptPrefix + "bash-submit") {
        bashHighlight?.submit();
        return true;
      }
      if (remote && title === promptPrefix + "init") {
        if (!installedPrompt) {
          installedPrompt = true;
          send(internalPrefix + 'eval "$DIRLUME_SHELL_INIT"; unset DIRLUME_SHELL_INIT\r');
        }
        return true;
      }
      if (remote && title === promptPrefix + "quiet-directory") {
        quietDirectorySupported = true;
        return true;
      }
      if (remote && title === promptPrefix + "directory-input") {
        if (quietDirectory?.phase === "request") {
          quietDirectory.phase = "payload";
          writeTerminal(encode(quietDirectory.path) + ":");
        }
        return true;
      }
      if (remote && title === promptPrefix + "directory-done") {
        if (quietDirectory?.phase === "payload") {
          quietDirectory.phase = "prompt";
          // An empty line refreshes the shell prompt without adding a history entry.
          writeTerminal("\r");
        }
        return true;
      }
      const separator = title.indexOf(":", promptPrefix.length);
      if (separator < 0) return false;
      const kind = title.slice(promptPrefix.length, separator);
      const path = title.slice(separator + 1);
      if (kind.startsWith("mcp-")) {
        const [id, code] = path.split(":");
        const command = mcpCommand;
        if (!command || command.id !== id) return true;
        if (kind === "mcp-start" && !command.start) {
          command.start = term.registerMarker(0);
          command.column = activeCursor().column;
        } else if (kind === "mcp-changed") {
          rejectMcpCommand(new Error("The Terminal session or working directory changed. Submit a new MCP request."));
        } else if (kind === "mcp-exit" && /^\d+$/.test(code ?? "")) {
          finishMcpCommand(code === "0" ? "success" : "error", Number(code));
        }
        return true;
      }
      if (quietDirectory && quietDirectory.phase !== "prompt") return true;
      const previousDirectory = currentDirectory;
      const previousSearchPath = sshSearchPath;
      const previousEnvironmentMarker = environmentMarker;
      let directoryDeferred = false;
      try {
        if (kind === "selection" && windows) {
          const [sequence, encoded, edge] = path.split(":");
          if (encoded !== undefined && /^\d+$/.test(sequence)) finishSelection(decode(encoded), edge);
          return true;
        }
        if (kind === "command") {
          const fields = path.split(":");
          if (fields.length === 2) recordMarker(fields[1], fields[0]);
          else recordMarker(path);
          return true;
        }
        const [directory, sequence, encoded, editor, searchPath, unixEnvironment, modeKey, selection, quiet, directoryResult, mcpId, mcpStatus] = path.split(":");
        if (encoded) recordMarker(encoded, sequence);
        // Wait for the directory handler's result before releasing buffered input.
        if (windows && quietDirectory && !directoryResult) return true;
        currentDirectory = directory ? decode(directory) : null;
        if (currentDirectory !== previousDirectory) directoryRevision++;
        editorSupported = cmd ? editor === "cmd" : windows ? editor === "powershell" : editor === "bash" || editor === "zsh";
        insertModeSupported = editorSupported && modeKey === "overwrite";
        powershellSelectionKeys = windows && editorSupported && selection === "selection-keys";
        promptSelectionSupported = powershellSelectionKeys || windows && editorSupported && selection === "selection";
        if (windows) {
          quietDirectorySupported = quiet === "directory";
          directoryDeferred = directoryResult === "deferred";
          if (directoryResult && directoryResult !== "success" && !directoryDeferred) reportError.current(decode(directoryResult));
          if (mcpCommand && mcpId === mcpCommand.id) {
            if (mcpStatus === "changed") {
              rejectMcpCommand(new Error("The Terminal session or working directory changed. Submit a new MCP request."));
            } else if (mcpStatus === "success" || mcpStatus === "error") finishMcpCommand(mcpStatus);
          }
        }
        if (!insertModeSupported) overwrite = false;
        sshSearchPath = remote && searchPath !== undefined ? decode(searchPath) : null;
        environmentMarker = (windows ? searchPath : unixEnvironment) || "";
        shellEnvironment = !environmentMarker || environmentMarker.length > 65_536 ? undefined : windows
          ? JSON.parse(decode(environmentMarker)) as ShellCompletionEnvironment
          : Object.fromEntries(decode(environmentMarker).split("\0").filter(Boolean).map((field) => {
            const separator = field.indexOf("=");
            return separator < 0 ? [field, null] : [field.slice(0, separator), field.slice(separator + 1)];
          }));
      } catch { return true; }
      if (opened) clearTimeout(startupTimer);
      setShellDirectory(currentDirectory ?? "");
      if (currentDirectory) promptHighlight?.directory(currentDirectory, cmd);
      // ConPTY can deliver the prompt redraw for a canceled edit after the next keystroke.
      if (atPrompt && editable?.text && editorSupported && currentDirectory === previousDirectory && sshSearchPath === previousSearchPath && environmentMarker === previousEnvironmentMarker) {
        return true;
      }
      const deferredInput = quietDirectory?.deferredInput;
      if (directoryDeferred && quietDirectory) nextDirectory ??= quietDirectory.path;
      if (quietDirectory) clearTimeout(quietDirectory.timer);
      quietDirectory = null;
      reachedPrompt = true;
      atPrompt = true;
      if (menuInFlight) {
        menuInFlight = false;
        runFinished.current?.();
      }
      recall = null;
      draft = directoryDeferred;
      hideSuggestions();
      editable = editorSupported && !directoryDeferred ? { text: "", caret: 0 } : null;
      snippetTicket = "";
      syncSnippetInput();
      if (!cmd && !followingPane && nextDirectory === null && currentDirectory && currentDirectory !== previousDirectory) {
        reportDirectory.current(currentDirectory);
      }
      followingPane = false;
      for (const data of deferredInput ?? []) receiveInput(data);
      applyDrafts();
      if (!runQueuedCommand()) synchronize();
      return true;
    }
    const titles = [0, 2].map((code) => term.parser.registerOscHandler(code, prompt));
    if (cmd) titles.push(term.parser.registerOscHandler(133, (value) => {
      if (value === "B;" + promptToken) {
        cmdInputStart?.marker.dispose();
        cmdInputStart = { marker: term.registerMarker(), column: activeCursor().column };
        return true;
      }
      return value.startsWith("A;" + promptPrefix) &&
        prompt(promptPrefix + "1:" + encode(value.slice(promptPrefix.length + 2)) + ":::cmd");
    }));
    moveTo.current = (path) => {
      if (cmd) return;
      if (path !== null && path !== currentDirectory) directoryRevision++;
      // Reasserting the current directory while a command runs must not
      // schedule a change back to it after the next prompt.
      nextDirectory = path === currentDirectory && !followingPane ? null : path;
      synchronize();
    };
    const decodeOutput = (data: string) => Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0));
    function receiveOutput(message: TerminalOutput) {
      if (stopped || closed) return;
      if (message.event === "finished") {
        const result = message.code === 0 ? t("Completed") : t("Command exited with code {0}.", message.code);
        endSession(result, new Error(result));
        setSessionError(null);
        setRunStatus(result);
        term.writeln("\r\n" + result);
        runFinished.current?.();
      } else if (message.event !== "data") {
        const reason = t("This terminal session has closed.");
        endSession(reason, new Error(reason), false, message.event === "disconnected");
        if (!windows) term.writeln("\r\n" + reason);
        if (menuRun) { setRunStatus(reason); runFinished.current?.(); }
      } else {
        term.write(decodeOutput(message.data));
      }
    }
    let finishOutputWrite: (() => void) | undefined;
    async function readSshOutput() {
      try {
        while (!stopped && !closed) {
          const message = await api.readSshTerminal(session.id);
          if (stopped || closed) return;
          if (message.event !== "data") {
            receiveOutput(message);
            return;
          }
          // Request the next packet only after xterm parses this one.
          await new Promise<void>((resolve) => {
            finishOutputWrite = resolve;
            term.write(decodeOutput(message.data), resolve);
          });
          finishOutputWrite = undefined;
        }
      } catch {
        receiveOutput({ event: "disconnected" });
      }
    }
    if (!remote) output.onmessage = receiveOutput;
    const opening = api.openTerminal(session, promptToken, term.rows, term.cols, output);
    if (menuRun) stopRun.current = () => {
      if (closed || stopped) return;
      const result = t("Canceled");
      endSession(result, new Error(result));
      setSessionError(null);
      setRunStatus(result);
      term.writeln("\r\n" + result);
      void closing?.then(() => runFinished.current?.());
    };
    if (windows && !menuRun) {
      startupTimer = window.setTimeout(() => {
        const reason = t(cmd ? "Command Prompt did not reach its prompt in time." : "PowerShell did not reach its prompt in time.");
        endSession(reason, new Error(reason));
      }, windowsStartupTimeout);
    }
    void opening.then((tracked) => {
      if (closed || stopped) return;
      if (remote) void readSshOutput();
      opened = true;
      tracksPrompt = tracked;
      if (!tracked || atPrompt) clearTimeout(startupTimer);
      applyDrafts();
      if (!tracked) {
        while (runQueuedCommand()) { /* Unsupported shells have no prompt marker. */ }
      } else if (!runQueuedCommand()) synchronize();
    }, (error: unknown) => {
      if (!stopped && !closed) {
        const reason = menuRun ? describeError(error) : t(cmd ? "Command Prompt could not start." : "PowerShell could not start.");
        endSession(reason, error);
        if (menuRun) { setRunStatus(errorText(reason)); runFinished.current?.(); }
        term.writeln(describeError(error));
      }
    });
    function sendInsert(data: string) {
      send(overwrite ? insertModeKey + data + insertModeKey : data, false);
    }
    function send(data: string, observe = true, onFailure?: (error: unknown) => void) {
      if (closed || stopped) return;
      if (!terminalReport.test(data)) {
        recall = null;
        // Plain Home/End collapse the range. A PSReadLine query can still
        // report the old range before ConPTY finishes the cursor redraw.
        promptRangeCleared = atPrompt && promptSelectionSupported && /^\x1b(?:\[|O)[HF]$/.test(data);
        clearPromptSelection();
      }
      if (data === "\x03" || internalPrefix && data.startsWith(internalPrefix)) bashHighlight?.cancel();
      if (cmd && atPrompt && observe && data === "\r" && editable?.text.trim()) {
        reportCommand(editable.text);
      }
      // Readline can redraw its current prompt after canceling an edit without running the prompt hook.
      const canceledDraft = data === "\x03" && atPrompt && editable !== null;
      if (canceledDraft) {
        draft = false;
        editable = { text: "", caret: 0 };
        hideSuggestions();
      } else if (data.endsWith("\r") || data.endsWith("\n") || data === "\x03") {
        atPrompt = false;
        draft = false;
        editable = null;
        hideSuggestions();
      } else if (observe && atPrompt && insertModeSupported && data === insertModeKey) {
        overwrite = !overwrite;
        hideSuggestions();
      } else if (!terminalReport.test(data)) {
        draft = true;
        if (observe && atPrompt && editable) {
          hideSuggestions();
          if (cmd && (data === "\x1b[1;5D" || data === "\x1b[1;5C")) {
            editable = { ...editable, caret: terminalWordBoundary(editable.text, editable.caret, data.endsWith("D") ? -1 : 1) };
          } else editable = trackTerminalDraft(editable, data, overwrite);
          if (editable?.text.trim()) void completeDraft();
        }
      }
      syncSnippetInput();
      writeTerminal(data, onFailure);
      if (canceledDraft && !runQueuedCommand()) synchronize();
    }
    function writeTerminal(data: string, onFailure?: (error: unknown) => void) {
      queued = queued.then(async () => {
        await opening;
        if (stopped) return;
        if (closed) return;
        await api.writeTerminal(session.id, data);
      }).catch((error: unknown) => {
        if (stopped || closed) return;
        if (onFailure) onFailure(error);
        else endSession(t("This terminal session has closed."), error, true);
      });
    }
    function recallCommand(direction: 1 | -1) {
      if (remote || !atPrompt || !editable || menuRun || term.buffer.active.type !== "normal" || term.hasSelection()) return false;
      const browsing = recall ?? { entries: sharedHistory.current, index: -1, original: editable };
      const index = browsing.index + direction;
      if (index < -1 || index >= browsing.entries.length) return true;
      const text = index < 0 ? browsing.original.text : cmd
        ? browsing.entries[index].replace(/\p{Cc}+/gu, " ") : shellCommand(browsing.entries[index]);
      const replacement = replaceTerminalRange(editable, 0, editable.text.length, text,
        term.modes.applicationCursorKeysMode, term.modes.bracketedPasteMode);
      if (!replacement) return true;
      hideSuggestions();
      editable = index < 0 ? browsing.original : replacement.draft;
      const left = term.modes.applicationCursorKeysMode ? "\x1bOD" : "\x1b[D";
      sendInsert(replacement.data + left.repeat(Array.from(text.slice(editable.caret)).length));
      draft = !!text;
      recall = index < 0 ? null : { ...browsing, index };
      return true;
    }
    function receiveInput(data: string) {
      if (!terminalReport.test(data) && tracksPrompt && !atPrompt && (!reachedPrompt || draftQueue.length)) {
        draftQueue.push(data);
        if (data.endsWith("\r")) setCommandsWaiting(true);
        return;
      }
      if (data.endsWith("\r")) draftActions.current.onDraftSubmitted?.();
      if (quietDirectory) quietDirectory.deferredInput.push(data);
      else if (data === "\x1b[A" || data === "\x1bOA" || data === "\x1b[B" || data === "\x1bOB") {
        if (!recallCommand(data.endsWith("A") ? 1 : -1)) send(data);
      } else send(data);
    }
    enqueue.current = (entry) => {
      if (!entry) {
        receiveInput("\r");
        return;
      }
      if (closed) {
        commandFailed(new Error(t("This terminal session has closed.")));
        return;
      }
      if ("type" in entry) {
        draftQueue.push(entry);
        applyDrafts();
        return;
      }
      applicationQueue.push(entry);
      if (!runQueuedCommand()) setCommandsWaiting(true);
    };
    const data = term.onData(receiveInput);
    function insertDraft(event: Event) {
      const { detail } = event as CustomEvent<TerminalDraftInput>;
      if (closed || stopped) return;
      event.preventDefault();
      draftQueue.push(detail);
      applyDrafts();
      term.focus();
    }
    surface.addEventListener("dirlume-terminal-draft", insertDraft);
    let pasting = Promise.resolve();
    function paste() {
      pasting = pasting.then(async () => {
        if (stopped || closed || !clipboard.current.visible) return;
        const text = await api.clipboardText();
        if (!stopped && !closed && clipboard.current.visible && text) term.paste(text);
      }).catch((error: unknown) => { if (!stopped) clipboard.current.onClipboardError(error); });
    }
    function copy(text: string) {
      if (!stopped && clipboard.current.visible && text) {
        void api.copyText(text).catch((error: unknown) => {
          if (!stopped) clipboard.current.onClipboardError(error);
        });
      }
    }
    // PSReadLine ends its selection after the query handler returns. Mirror the
    // exact range in xterm, including spaces that getSelection() would trim.
    let pendingRange: { text: string; edge: string } | null = null;
    let mirrored: { text: string; start: number; end: number } | null = null;
    function mirrorSelection(text: string, edge: string) {
      if (!text || !atPrompt || (edge !== "start" && edge !== "end")) return;
      const { line, column } = activeCursor();
      const cursor = line * term.cols + column;
      let start = cursor;
      const buffer = term.buffer.active;
      if (edge === "end") {
        for (let remaining = text.length; remaining > 0;) {
          if (--start < 0) return;
          const cell = buffer.getLine(Math.floor(start / term.cols))?.getCell(start % term.cols);
          if (!cell) return;
          if (cell.getWidth()) remaining -= cell.getChars().length || 1;
        }
      }
      const end = terminalDraftCells(buffer, term.cols, start, text)?.get(text.length);
      if (end === undefined || (edge === "end" && end !== cursor)) return;
      pendingRange = null;
      mirrored = { text, start, end };
      term.select(start % term.cols, Math.floor(start / term.cols), end - start);
    }
    function finishSelection(value: string, edge = "") {
      const request = selectionRequest;
      if (!request) return;
      clearTimeout(request.timer);
      selectionRequest = null;
      // ConPTY can emit the title before the cursor update in the same frame.
      if (!promptRangeCleared && value && edge) pendingRange = { text: value, edge };
      request.receive(value);
    }
    function readSelection(receive: (value: string) => void) {
      const range = term.getSelectionPosition();
      if (mirrored && range && range.start.y * term.cols + range.start.x === mirrored.start &&
          range.end.y * term.cols + range.end.x === mirrored.end) {
        receive(mirrored.text);
        return;
      }
      const selection = cmdSelectionAnchor !== null && editable
        ? (term.hasSelection()
          ? editable.text.slice(Math.min(cmdSelectionAnchor, editable.caret), Math.max(cmdSelectionAnchor, editable.caret)) : "")
        : term.getSelection();
      if (selection || promptRangeCleared || !atPrompt || !draft || !promptSelectionSupported || closed || stopped) {
        receive(selection);
        return;
      }
      if (selectionRequest) return;
      selectionRequest = { receive, timer: window.setTimeout(() => {
        promptSelectionSupported = false;
        finishSelection("");
      }, 500) };
      // Query the prompt editor without passing a document or changing the shell draft.
      writeTerminal("\x1b[24;8~");
    }
    function clearPromptSelection() {
      pendingRange = null;
      if (cmdSelectionAnchor === null && !mirrored) return;
      mirrored = null;
      cmdSelectionAnchor = null;
      term.clearSelection();
    }
    function drawCmdSelection() {
      if (cmdSelectionAnchor === null || !editable || !cmdInputStart) return;
      const { text, caret } = editable;
      const buffer = term.buffer.active;
      const { line, column } = activeCursor();
      const cursor = line * term.cols + column;
      const cellsAt = (start: number) => {
        if (start < 0 || start > cursor) return null;
        const cells = terminalDraftCells(buffer, term.cols, start, text);
        return cells && cursor <= (cells.get(text.length) ?? -1) ? cells : null;
      };
      let cells = cellsAt(cmdInputStart.marker.line * term.cols + cmdInputStart.column);
      if (!cells && currentDirectory) {
        // ConPTY can redraw the live prompt above its original marker after a resize.
        const promptText = currentDirectory + "> ";
        const earliest = Math.max(0, line - Math.ceil(text.length * 2 / term.cols));
        for (let row = line; !cells && row >= earliest; row--) {
          const rendered = buffer.getLine(row);
          if (rendered?.translateToString(false, 0, cmdInputStart.column) === promptText) {
            cells = cellsAt(row * term.cols + cmdInputStart.column);
          }
        }
      }
      const from = cells?.get(Math.min(cmdSelectionAnchor, caret));
      const to = cells?.get(Math.max(cmdSelectionAnchor, caret));
      if (from === undefined || to === undefined || from === to) term.clearSelection();
      else term.select(from % term.cols, Math.floor(from / term.cols), to - from);
    }
    function extendPromptSelection(shortcut: string) {
      if (!atPrompt || closed || stopped || !clipboard.current.visible || term.buffer.active.type !== "normal" ||
          !(cmd || powershellSelectionKeys)) return false;
      const binding = terminalSelectionKeys.find(({ command }) => bindingMatches(draftActions.current.selectionShortcuts[command], shortcut));
      if (!binding) return terminalSelectionKeys.some(({ key }) => key === shortcut);
      hideSuggestions();
      if (!cmd) {
        promptRangeCleared = false;
        clearPromptSelection();
        if (draft) editable = null;
        syncSnippetInput();
        writeTerminal(binding.wire);
        return true;
      }
      if (!editable?.text) return true;
      const { text, caret } = editable;
      const graphemes = terminalCharacters.segment(text);
      const character = graphemes.containing(caret + (binding.direction < 0 ? -1 : 0));
      const next = binding.word ? terminalWordBoundary(text, caret, binding.direction) : character
        ? character.index + (binding.direction > 0 ? character.segment.length : 0) : caret;
      if (next === caret) return true;
      cmdSelectionAnchor ??= caret;
      editable = { text, caret: next };
      const arrow = next < caret ? "D" : "C";
      const prefix = term.modes.applicationCursorKeysMode ? "\x1bO" : "\x1b[";
      writeTerminal((prefix + arrow).repeat(Array.from(text.slice(Math.min(caret, next), Math.max(caret, next))).length));
      syncSnippetInput();
      drawCmdSelection();
      return true;
    }
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || event.isComposing) return true;
      const command = eventShortcut(event);
      if (command && !event.getModifierState("AltGraph") && extendPromptSelection(command)) {
        event.preventDefault();
        event.stopPropagation();
        return false;
      }
      if (atPrompt && !closed && !stopped && clipboard.current.visible && term.buffer.active.type === "normal" &&
          draftActions.current.onPromptKey?.(event, () => { if (!closed && !stopped && clipboard.current.visible) term.focus(); })) {
        event.preventDefault();
        event.stopPropagation();
        return false;
      }
      if (options.length && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          selected = moveSuggestion(event.key, selected, options.length);
          renderSuggestions();
        } else if (event.key === "Tab" || (event.key === "Enter" && selected >= 0)) {
          chooseSuggestion.current(options[Math.max(0, selected)]);
        } else if (event.key === "Escape") hideSuggestions();
        else return true;
        event.preventDefault();
        return false;
      }
      const escape = event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const returnRequested = bindingMatches(draftActions.current.returnShortcut, command);
      if (escape && atPrompt && editorSupported && draft && !editable) {
        send(windows ? "\x1b" : "\x05\x15", false);
        editable = { text: "", caret: 0 };
        draft = false;
        event.preventDefault();
        return false;
      }
      if (atPrompt && editable && draftActions.current.onReturnToPane && (escape && editable.text || returnRequested)) {
        if (escape && editable.text) {
          const cleared = replaceTerminalRange(editable, 0, editable.text.length, "", term.modes.applicationCursorKeysMode, false);
          if (cleared) {
            editable = cleared.draft;
            send(cleared.data, false);
            draft = false;
          }
        } else {
          draftActions.current.onReturnToPane();
        }
        event.preventDefault();
        return false;
      }
      if (bindingMatches(clipboard.current.copyShortcut, command)) {
        event.preventDefault();
        if (!event.repeat) readSelection(copy);
        return false;
      }
      if (command === "Meta+C") {
        event.preventDefault();
        return false;
      }
      if (!bindingMatches(clipboard.current.pasteShortcut, command)) {
        if (command === "Ctrl+V") event.preventDefault();
        return true;
      }
      event.preventDefault();
      if (!event.repeat) paste();
      return false;
    });
    let handledSecondaryDown = false;
    function secondaryClick(event: MouseEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (clipboard.current.pasteOnRightClick) {
        term.focus();
        paste();
      } else {
        const openedMenu = { x: event.clientX, y: event.clientY, selection: "", href: linkAt(event) };
        setMenu(openedMenu);
        readSelection((selection) => {
          if (selection) setMenu((current) => current === openedMenu ? { ...current, selection } : current);
        });
      }
    }
    function preserveSelection(event: MouseEvent) {
      handledSecondaryDown = event.button === 2 || (macClient && event.button === 0 && event.ctrlKey);
      if (event.button === 0 && !handledSecondaryDown) clearPromptSelection();
      linkMouseDown = event.button === 0 && !handledSecondaryDown ? { x: event.clientX, y: event.clientY, dragged: false } : null;
      // Handle the gesture before xterm changes the selection, including in WebViews that suppress contextmenu.
      if (handledSecondaryDown) secondaryClick(event);
    }
    function openContextMenu(event: MouseEvent) {
      if (handledSecondaryDown) {
        handledSecondaryDown = false;
        event.preventDefault();
        event.stopPropagation();
      } else if (event.button === 2 || (macClient && event.ctrlKey)) secondaryClick(event);
    }
    surface.addEventListener("mousedown", preserveSelection, true);
    surface.addEventListener("mousemove", trackLinkDrag, true);
    surface.addEventListener("contextmenu", openContextMenu, true);
    const keys = term.onKey(({ domEvent }) => {
      // xterm can leave a WebView function-key default enabled in screen reader mode.
      if (/^F\d+$/.test(domEvent.key)) domEvent.preventDefault();
    });
    const resized = term.onResize(({ rows, cols }) => {
      hoveredLink = null;
      highlight?.refresh();
      resizing = resizing.then(async () => {
        await opening;
        if (closed || stopped) return;
        const requested = { rows, columns: cols };
        try {
          await api.resizeTerminal(session.id, rows, cols);
          if (!closed && !stopped) reportDebug("pty_resized", requested);
        } catch {
          if (!closed && !stopped) reportDebug("resize_failed", requested);
        }
      }).catch(() => {});
    });
    const scrolled = term.onScroll(() => {
      syncSnippetInput();
      hideLinkTooltip();
      if (term.buffer.active.viewportY !== term.buffer.active.baseY) hideSuggestions();
      else renderSuggestions();
    });
    const draftSelection = term.onSelectionChange(scheduleStrip);
    const outputChanged = term.onWriteParsed(() => {
      scheduleStrip();
      hoveredLink = null;
      highlight?.update();
      if (pendingRange) mirrorSelection(pendingRange.text, pendingRange.edge);
      drawCmdSelection();
      if (options.length) renderSuggestions();
    });
    const bufferChanged = term.buffer.onBufferChange(() => highlight?.refresh());
    const resize = new ResizeObserver(() => {
      fit();
      renderSuggestions();
    });
    resize.observe(surface);
    return () => {
      stopped = true;
      cmdInputStart?.marker.dispose();
      if (mcpTerminals.get(session.id) === mcpHandle) mcpTerminals.delete(session.id);
      if (mcpCommand?.start) finishMcpCommand("closed");
      else rejectMcpCommand(new Error("This terminal session has closed."));
      finishOutputWrite?.();
      finishSelection("");
      clearTimeout(startupTimer);
      if (quietDirectory) clearTimeout(quietDirectory.timer);
      clearTimeout(returnSnippetFocusTimer);
      hideLinkTooltip();
      hideSuggestions();
      suspendSuggestions.current = () => {};
      chooseSuggestion.current = () => {};
      instance.current = null;
      enqueue.current = null;
      moveTo.current = null;
      data.dispose();
      keys.dispose();
      cursorMoved.dispose();
      draftSelection.dispose();
      cancelAnimationFrame(frame);
      strip.remove();
      delete terminalSurface.dataset.tooltip;
      delete terminalSurface.dataset.tooltipAlways;
      resized.dispose();
      scrolled.dispose();
      outputChanged.dispose();
      bufferChanged.dispose();
      term.textarea?.removeEventListener("focus", focusTerminal);
      term.textarea?.removeEventListener("blur", blurTerminal);
      surface.removeEventListener("dirlume-terminal-draft", insertDraft);
      surface.removeEventListener("mousedown", preserveSelection, true);
      surface.removeEventListener("mousemove", trackLinkDrag, true);
      surface.removeEventListener("contextmenu", openContextMenu, true);
      titles.forEach((title) => title.dispose());
      resize.disconnect();
      output.onmessage = () => {};
      announcementObserver?.disconnect();
      term.dispose();
      closeSession();
    };
  }, [session, rowHeight, suggestionId, mcpTerminals]);

  useEffect(() => { instance.current?.reportLayout(); }, [debugMode, visible, compact, session.id]);

  useEffect(() => {
    if (!visible) { suspendSuggestions.current(); setMenu(null); return; }
    if (!instance.current) return;
    instance.current.fit();
    if (focusRequested.current === session.id) {
      focusRequested.current = null;
      if (!document.querySelector("dialog[open]")) instance.current.term.focus();
    }
  }, [visible, compact, session.id, focusRequested]);

  useEffect(() => { moveTo.current?.(directory); }, [directory, directoryRequest]);

  useEffect(() => {
    if (!enqueue.current || !pendingCommands.length) return;
    pendingCommands.forEach(enqueue.current);
    acknowledge.current(pendingCommands.length);
  }, [pendingCommands]);

  useEffect(() => {
    const match = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => {
      if (!instance.current) return;
      const { term, fit, refreshHighlight } = instance.current;
      const appearance = terminalAppearance(!!compact);
      term.options = appearance;
      fit();
      refreshHighlight();
    };
    const frame = requestAnimationFrame(update);
    const onChange = () => requestAnimationFrame(update);
    match.addEventListener("change", onChange);
    return () => { cancelAnimationFrame(frame); match.removeEventListener("change", onChange); };
  }, [compact, theme, scheme, fontSize]);

  useEffect(() => {
    if (popup && popup.selected >= 0) document.getElementById(`${suggestionId}-${popup.selected}`)?.scrollIntoView({ block: "nearest" });
  }, [popup, suggestionId]);

  function menuAction(action: "copy" | "paste" | "selectAll" | "openLink" | "copyLink") {
    const active = instance.current;
    if (!visible || !active || !menu) return;
    setMenu(null);
    active.term.focus();
    if (action === "copy") active.copy(menu.selection);
    else if (action === "paste") active.paste();
    else if (action === "selectAll") active.term.selectAll();
    else if (menu.href && action === "openLink") active.openLink(menu.href);
    else if (menu.href) active.copy(menu.href);
  }

  return (
    <section className="terminal-card" data-compact={compact || undefined} data-font-zoom={compact ? "command" : "terminal"} data-help-topic="terminal" aria-label={t("Terminal")} hidden={!visible}>
      <header onClick={(event) => { if (!(event.target as Element).closest("button")) instance.current?.term.focus(); }}>
        <h2>{t(remoteTerminal ? "SSH terminal" : menuRun ? "User Menu command" : cmd ? "Command Prompt (CMD)" : "Terminal")}</h2>
        <span className="terminal-location" data-tooltip={shellDirectory}>{remoteTerminal ? session.address + " · " : ""}{shellDirectory}</span>
        {focusHint}
        {menuRun && (runStatus ? <span role="status" className="terminal-location">{runStatus}</span> :
          <Button type="button" onClick={() => stopRun.current?.()}>{t("Stop")}</Button>)}
        <Button type="button" data-file-opens onClick={onFileOpens}>{t("File opens")}</Button>
        <Button type="button" className="icon-button" aria-label={t("Close terminal")} onClick={() => { if (menuRun) stopRun.current?.(); onClose(); }}><X /></Button>
      </header>
      {watchEnvironment && environmentChanged && !sessionError && <p className="terminal-environment-notice" role="status">
        {t("Windows environment changed. Reopen the terminal to apply the updated variables.")}
      </p>}
      {commandsWaiting && <p className="terminal-environment-notice" role="status">
        {t("Command queued. It will run when the terminal is ready.")}
      </p>}
      {sessionError && <div className="terminal-environment-notice terminal-recovery">
        <span role="status">{sessionError}</span>
        {onRestart && <Button type="button" onClick={onRestart}>{t("Restart terminal")}</Button>}
      </div>}
      <div className="terminal-surface" data-terminal-session={session.id} ref={container} />
      {visible && popup && <CommandSuggestions id={suggestionId} {...popup} choose={(option) => chooseSuggestion.current(option)} />}
      {visible && menu && <FileContextMenu label="Terminal actions" x={menu.x} y={menu.y}
        onClose={() => setMenu(null)} onReturn={() => instance.current?.term.focus()}>
        <ContextMenuAction bindings={copyShortcut} disabled={!menu.selection} onClick={() => menuAction("copy")}>{t("Copy")}</ContextMenuAction>
        <ContextMenuAction bindings={pasteShortcut} onClick={() => menuAction("paste")}>{t("Paste")}</ContextMenuAction>
        <MenuEntry onClick={() => menuAction("selectAll")}>{t("Select All")}</MenuEntry>
        {menu.href && <>
          <MenuEntry onClick={() => menuAction("openLink")}>{t("Open Link")}</MenuEntry>
          <MenuEntry onClick={() => menuAction("copyLink")}>{t("Copy Link Address")}</MenuEntry>
        </>}
      </FileContextMenu>}
    </section>
  );
}
