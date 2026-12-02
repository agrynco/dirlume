import { parser } from "@lezer/html";
import type { CodeRequest, CodeResponse, EditorFinding } from "./editorAnalysis";

self.onmessage = ({ data }: MessageEvent<CodeRequest>) => {
  try {
    const findings: EditorFinding[] = [];
    parser.parse(data.source.text).iterate({
      enter(node) {
        if (findings.length >= 500) return false;
        if (node.type.isError) findings.push({ from: node.from, to: node.to, severity: "error", message: "Malformed HTML." });
      },
    });
    const result: CodeResponse = { symbols: [], targets: [], findings };
    self.postMessage(result);
  } catch (error) { self.postMessage({ error: String(error) }); }
};
