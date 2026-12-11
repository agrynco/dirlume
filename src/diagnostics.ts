import { invoke, isTauri, type InvokeArgs } from "@tauri-apps/api/core";
import vocabulary from "./frontendDiagnosticVocabulary.json";

type ErrorCode = "native_error" | "os_error" | "permission_denied" | "not_found" | "timeout"
  | "javascript_error" | "type_error" | "syntax_error" | "range_error" | "unhandled_rejection";

type FrontendOrigin = "window_error" | "unhandled_rejection" | "react";
type FrontendSource = { asset: string; line: number; column: number };
type Summary = keyof typeof vocabulary.messages;
type FrontendReport = { origin: FrontendOrigin; source: FrontendSource | null; frames: FrontendSource[];
  exceptionName?: string; exceptionSummary?: Summary };
export type BackgroundListing = { scope: number; signal?: AbortSignal };
export type TerminalDebugEvent = "layout" | "focus" | "blur" | "resize_requested" | "resize_applied" | "resize_failed" | "pty_resized";
type TerminalSize = { rows: number; columns: number };
type TerminalDebug = TerminalSize & {
  event: TerminalDebugEvent; timestampMs: number; session: number;
  mode: "compact" | "expanded"; visible: boolean;
  cursorRow: number; cursorColumn: number; viewportRow: number; bufferBaseRow: number;
  requested?: TerminalSize;
};

let terminalDebugQueue = Promise.resolve();

export function recordTerminalDebug(terminal: TerminalDebug) {
  if (!isTauri()) return;
  terminalDebugQueue = terminalDebugQueue.then(() => invoke<void>("record_terminal_debug", { terminal })).catch(() => {});
}

const reported = new WeakSet<object>();
const frameLimit = 4;
const summaries: [RegExp, Summary][] = [
  [/^(?:Cannot read (?:properties|property) of undefined\b|undefined is not an object\b)/, "undefinedProperty"],
  [/^(?:Cannot read (?:properties|property) of null\b|null is not an object\b)/, "nullProperty"],
  [/ is not a function\b/, "notCallable"],
  [/^(?:Cannot access .+ before initialization\b|Cannot access uninitialized variable\b)/, "uninitializedBinding"],
  [/^(?:Assignment to constant variable\b|Attempted to assign to readonly property\b|Cannot assign to read only property\b)/, "readOnlyAssignment"],
  [/^Invalid array length\.?$/, "invalidArrayLength"],
  [/^Maximum call stack size exceeded\.?$/, "stackOverflow"],
  [/^(?:JSON Parse error:|Unexpected end of JSON input\b)| is not valid JSON\b/, "invalidJson"],
  [/^(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource)\.?$/, "fetchFailed"],
  [/^Script error\.?$/, "scriptUnavailable"],
  [/^Minified React error #\d+\b/, "reactFailure"],
];

export class KSwitcherUnavailableError extends Error {}
export class SshConnectionLostError extends Error {}

const kswitcherAvailabilityMessages = new Map([
  ["Start KSwitcher with support for trusted LAN clients.", "Start KSwitcher with support for trusted LAN clients."],
  ["The paired computer is offline or file browsing is unavailable.",
    "The paired computer is offline or file browsing is unavailable. Check KSwitcher on the other computer and refresh."],
]);

function send(operation: string, code: ErrorCode, osCode?: number, detail?: string, frontend?: FrontendReport,
  background?: { scope: number; fingerprint: number }) {
  if (!isTauri()) return;
  void invoke("report_diagnostic", { operation, code, osCode, detail, frontend, background }).catch(() => {});
}

function failureFingerprint(message: string) {
  let hash = 2166136261;
  for (let i = 0; i < message.length; i++) hash = Math.imul(hash ^ message.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function bundledSource(location: unknown, line: number, column: number): FrontendSource | null {
  if (typeof location !== "string" || location.length > 512 || !Number.isInteger(line) || !Number.isInteger(column) ||
      line < 1 || line > 1_000_000 || column < 1 || column > 10_000_000) return null;
  try {
    const url = new URL(location);
    if (url.protocol !== window.location.protocol || url.host !== window.location.host ||
        url.username || url.password || url.search || url.hash) return null;
    const match = /^\/assets\/([\w-]{1,100}-[\w-]{8}\.js)$/.exec(url.pathname);
    return match ? { asset: match[1], line, column } : null;
  } catch {
    return null;
  }
}

function stackFrames(error: Error | undefined): FrontendSource[] {
  const frames: FrontendSource[] = [];
  try {
    const stack = error?.stack;
    if (typeof stack !== "string") return frames;
    // V8 and WebKit both end stack frames with a URL, line, and column.
    for (const frame of stack.slice(0, 12_288).split("\n", 32)) {
      const location = /(?:^|[(@\s])((?:https?|tauri):\/\/[^\s()]+):(\d+):(\d+)\)?\s*$/.exec(frame);
      if (!location) continue;
      const source = bundledSource(location[1], Number(location[2]), Number(location[3]));
      if (source && !frames.some((frame) => frame.asset === source.asset && frame.line === source.line && frame.column === source.column)) {
        frames.push(source);
        if (frames.length === frameLimit) break;
      }
    }
  } catch {
    // Error subclasses may supply a custom stack getter.
  }
  return frames;
}

function ownValue(error: object, key: string): unknown {
  try { return Object.getOwnPropertyDescriptor(error, key)?.value; } catch { return undefined; }
}

function exceptionDetails(error: Error | undefined, value: unknown, origin: FrontendOrigin, eventMessage?: string) {
  const prefix = /^(?:Uncaught(?: \(in promise\))? )?(\w+Error|Error):\s*/;
  const match = eventMessage && prefix.exec(eventMessage.slice(0, 1024));
  let name: string | undefined;
  if (error) {
    try {
      const candidate = error.name;
      if (vocabulary.names.includes(candidate)) name = candidate;
    } catch { /* Custom Error subclass. */ }
    name ??= "Error";
  } else if (match && vocabulary.names.includes(match[1])) name = match[1];
  const message = error ? ownValue(error, "message") : eventMessage;
  const safeText = typeof message === "string" ? message.slice(0, 1024).replace(prefix, "") : "";
  let summary = summaries.find(([pattern]) => pattern.test(safeText))?.[1];
  if (!summary && !error && origin === "unhandled_rejection") {
    summary = value == null ? "rejectedEmpty" : typeof value === "string" ? "rejectedString"
      : typeof value === "object" ? "rejectedObject" : "rejectedValue";
  }
  return { exceptionName: name, exceptionSummary: summary ?? (safeText ? "messageOmitted" as const : undefined) };
}

export function reportFrontendError(operation: string, error: unknown, fallback: ErrorCode = "javascript_error",
  origin?: FrontendOrigin, source?: FrontendSource | null, eventMessage?: string) {
  let exception: Error | undefined;
  let code = fallback;
  try {
    exception = error instanceof Error || error instanceof DOMException ? error : undefined;
    code = error instanceof TypeError ? "type_error"
      : error instanceof SyntaxError ? "syntax_error"
      : error instanceof RangeError ? "range_error" : fallback;
  } catch {
    // A rejected proxy can throw even when inspecting its prototype.
  }
  if (typeof error === "object" && error !== null) {
    if (reported.has(error)) return;
    reported.add(error);
    const cause = exception && ownValue(exception, "cause");
    if (typeof cause === "object" && cause !== null) {
      if (cause !== error && reported.has(cause)) return;
      reported.add(cause);
    }
  }
  const frames = origin ? stackFrames(exception) : [];
  send(operation, code, undefined, undefined, origin ? {
    origin, source: source ?? frames[0] ?? null, frames, ...exceptionDetails(exception, error, origin, eventMessage),
  } : undefined);
}

export function reportReactError(error: unknown) {
  reportFrontendError("react_render", error, "javascript_error", "react");
}

export async function invokeWithDiagnostics<T>(command: string, args?: InvokeArgs, detail?: string, background?: BackgroundListing): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (failure) {
    const reportedMessage = typeof failure === "object" && failure !== null &&
      ((command === "read_text" && "readCause" in failure) || (command === "check_for_update" && "updateCause" in failure) ||
        (command.includes("_extension_") || command === "extension_connection_setup") && "code" in failure) &&
      "message" in failure && typeof failure.message === "string" ? failure.message : undefined;
    const connectionLost = command === "list_ssh" && typeof failure === "object" && failure !== null &&
      "sshCause" in failure && failure.sshCause === "connection_lost" && "message" in failure && typeof failure.message === "string"
      ? failure.message : undefined;
    const error = connectionLost !== undefined ? new SshConnectionLostError(connectionLost) :
      failure instanceof Error ? failure : new Error(reportedMessage ?? String(failure), { cause: failure });
    // The resident service uses one response for an offline peer and unavailable file browsing.
    const unavailable = command === "list_kswitcher" ? kswitcherAvailabilityMessages.get(error.message) : undefined;
    if (unavailable) {
      const availability = new KSwitcherUnavailableError(unavailable);
      reported.add(availability);
      throw availability;
    }
    reported.add(error);
    // Structured native diagnostics and panic reports are written before the rejection reaches JavaScript.
    if ((reportedMessage === undefined || background) && error.message !== "An internal operation panicked." && !background?.signal?.aborted) {
      const osCode = /\(os error (\d{1,5})\)$/.exec(error.message)?.[1];
      const deniedKSwitcher = command === "list_kswitcher" &&
        error.message === "Authorize this executable in KSwitcher → Computers → Trusted clients.";
      const code = osCode ? "os_error"
        : deniedKSwitcher || /permission denied|access (?:is )?denied/i.test(error.message) ? "permission_denied"
        : /not found|no such file/i.test(error.message) ? "not_found"
        : /timed? ?out|deadline exceeded/i.test(error.message) ? "timeout" : "native_error";
      send(command, code, osCode ? Number(osCode) : undefined, detail, undefined,
        background ? { scope: background.scope, fingerprint: failureFingerprint(error.message) } : undefined);
    }
    throw error;
  }
}

export function installDiagnosticListeners() {
  window.addEventListener("error", (event) => reportFrontendError("javascript", event.error, "javascript_error", "window_error",
    bundledSource(event.filename, event.lineno, event.colno), event.message));
  window.addEventListener("unhandledrejection", (event) =>
    reportFrontendError("javascript", event.reason, "unhandled_rejection", "unhandled_rejection"));
}
