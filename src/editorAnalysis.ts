export type CodeSymbol = { name: string; offset: number; children: CodeSymbol[] };
export type SourceLocation = { path: string; offset: number; label?: string };
export type EditorJump = { request: number; offset: number };
export type CodeSource = { path: string; text: string };
export type SourceRange = { from: number; to: number };
export type CodeNavigation = "definition" | "implementation" | "usages";
export type EditorFinding = SourceRange & { severity: "error" | "warning" | "information"; message: string };
export type CodeRequest = {
  source: CodeSource;
  sources: CodeSource[];
  root: string;
  ignoreCase: boolean;
  offset?: number;
  navigation?: CodeNavigation;
  selection?: SourceRange;
  diagnostics?: boolean;
};
export type CodeResponse = { symbols: CodeSymbol[]; targets: SourceLocation[]; selection?: SourceRange; findings?: EditorFinding[] };

export function editorLanguage(name: string) {
  if (/\.cs$/i.test(name)) return "csharp";
  if (/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(name)) return "javascript";
  return null;
}

const idleWorkers = new Map<string, { worker: Worker; expiry: ReturnType<typeof setTimeout> }>();

export function runCodeAnalysis(request: CodeRequest, signal: AbortSignal) {
  return new Promise<CodeResponse>((resolve, reject) => {
    signal.throwIfAborted();
    const language = request.diagnostics && /\.html?$/i.test(request.source.path) ? "html" : editorLanguage(request.source.path) ?? "javascript";
    const idle = idleWorkers.get(language);
    if (idle) {
      clearTimeout(idle.expiry);
      idleWorkers.delete(language);
    }
    const worker = idle?.worker ?? (language === "csharp"
      ? new Worker(new URL("./editorCsharp.worker.ts", import.meta.url), { type: "module" })
      : language === "html" ? new Worker(new URL("./editorHtml.worker.ts", import.meta.url), { type: "module" })
      : new Worker(new URL("./editorJavaScript.worker.ts", import.meta.url), { type: "module" }));
    const finish = (reuse: boolean) => {
      worker.onmessage = worker.onerror = null;
      signal.removeEventListener("abort", abort);
      if (!reuse || idleWorkers.has(language)) worker.terminate();
      else idleWorkers.set(language, { worker, expiry: setTimeout(() => {
        worker.terminate();
        idleWorkers.delete(language);
      }, 30_000) });
    };
    const abort = () => { finish(false); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<CodeResponse | { error: string }>) => {
      finish(!("error" in data));
      if ("error" in data) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = (event) => { finish(false); reject(new Error(event.message)); };
    worker.postMessage(request);
  });
}
