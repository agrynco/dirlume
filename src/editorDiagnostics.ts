import { api } from "./api";
import { editorLanguage, runCodeAnalysis, type EditorFinding } from "./editorAnalysis";
import { t } from "./i18n";

export function diagnosticsLanguage(name: string) {
  if (/\.html?$/i.test(name)) return "html";
  if (/\.(?:cmd|bat)$/i.test(name)) return "batch";
  if (/\.(?:sh|bash)$/i.test(name)) return "shell";
  return editorLanguage(name);
}

function batchFindings(source: string) {
  const lines = source.split("\n");
  const labels = new Set(lines.flatMap((line) => {
    const label = /^\s*:([\w.-]+)/u.exec(line)?.[1];
    return label ? [label.toLowerCase()] : [];
  }));
  const findings: EditorFinding[] = [];
  let offset = 0;
  for (const line of lines) {
    const match = /^\s*@?goto[ \t]+:?([\w.-]+)[ \t]*$/iu.exec(line);
    const label = match?.[1]?.toLowerCase();
    if (match && label && label !== "eof" && !labels.has(label)) {
      const from = offset + line.lastIndexOf(match[1]);
      findings.push({ from, to: from + label.length, severity: "error", message: t("Unknown batch label {0}.", match[1]) });
      if (findings.length === 500) break;
    }
    offset += line.length + 1;
  }
  return findings;
}

function optionalFindings(result: unknown, source: string, roslyn: boolean): EditorFinding[] {
  const starts = [0];
  for (const match of source.matchAll(/\n/g)) starts.push(match.index + 1);
  function offset(line: unknown, column: unknown) {
    if (typeof line !== "number" || typeof column !== "number" || !Number.isInteger(line) || starts[line - 1] === undefined) return 0;
    const start = starts[line - 1];
    const end = (starts[line] ?? source.length + 1) - 1;
    return start + Array.from(source.slice(start, end)).slice(0, Math.max(0, column - 1)).join("").length;
  }
  const list = roslyn ? result : (result as { comments?: unknown } | null)?.comments;
  if (!Array.isArray(list)) throw new Error("The editor analyzer returned an unreadable result.");
  return list.slice(0, 500).flatMap((item) => {
    if (!item || typeof item.message !== "string") return [];
    const kind = roslyn ? item.severity : item.level;
    const severity = kind === "error" || kind === "warning" ? kind : "information";
    const start = roslyn && Number.isInteger(item.start) ? item.start : offset(item.line, item.column);
    const end = roslyn && Number.isInteger(item.length) ? start + item.length : offset(item.endLine, item.endColumn);
    const from = Math.min(source.length, Math.max(0, start));
    const to = Math.min(source.length, Math.max(from, end));
    return [{ from, to, severity, message: roslyn || typeof item.code !== "number" ? item.message : "SC" + item.code + ": " + item.message }];
  });
}

export async function getEditorFindings(file: string, source: string, analyzers: { shell: boolean; roslyn: boolean }, signal: AbortSignal) {
  const language = diagnosticsLanguage(file);
  if (language === "batch") return batchFindings(source);
  if (language === "html" || language === "javascript") {
    const { findings } = await runCodeAnalysis({ source: { path: "/" + file, text: source }, sources: [], root: "/",
      ignoreCase: false, diagnostics: true }, signal);
    return findings ?? [];
  }
  if (language === "shell" || language === "csharp") {
    const roslyn = language === "csharp";
    if (!analyzers[roslyn ? "roslyn" : "shell"]) throw new Error(roslyn ? "Enable Roslyn diagnostics in Editor options." : "Enable ShellCheck in Editor options.");
    const result = await api.analyzeEditorText(roslyn ? "roslyn" : /\.bash$/i.test(file) ? "bash" : "sh", source, signal);
    return optionalFindings(result, source, roslyn);
  }
  return [];
}
