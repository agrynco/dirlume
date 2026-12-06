import type { IBuffer } from "@xterm/xterm";
import { shellArgument } from "./shell";

export type TerminalMcpPrompt = { directory: string; revision: number };
export type TerminalMcpTarget = {
  sessionId: number;
  kind: "local" | "ssh";
  directory: string;
  address?: string;
};
export type TerminalMcpCompletion = {
  output: string;
  truncated: boolean;
  status: "success" | "error" | "running" | "closed";
  exitCode: number | null;
};
export type TerminalMcpHandle = {
  read: () => { text: string; truncated: boolean; directory: string | null };
  prompt: () => TerminalMcpPrompt;
  run: (command: string, expected: TerminalMcpPrompt) => Promise<TerminalMcpCompletion>;
};

const textLimit = 256 * 1024;
type Cell = { line: number; column: number };

export function terminalBufferText(buffer: IBuffer, start: Cell, end: Cell) {
  const lines: string[] = [];
  let length = 0;
  let truncated = start.line < 0;
  for (let index = Math.min(end.line, buffer.length - 1); index >= Math.max(0, start.line); index--) {
    const line = buffer.getLine(index);
    if (!line) continue;
    const text = line.translateToString(true, index === start.line ? start.column : 0, index === end.line ? end.column : undefined);
    const next = index < end.line ? buffer.getLine(index + 1) : undefined;
    const suffix = next && !next.isWrapped ? "\n" : "";
    length += text.length + suffix.length;
    if (length > textLimit) { truncated = true; break; }
    lines.push(text + suffix);
  }
  return { text: lines.reverse().join(""), truncated };
}

export function terminalMcpCommand(encoded: string, directory: string, token: string, id: string, windows: boolean) {
  const target = shellArgument(directory, windows);
  if (windows) {
    return ". Invoke-DirlumeMcpCommand '" + id + "' " + target + " '" + encoded + "'";
  }
  const marker = (event: string) => "printf '\\033]2;" + token + ":" + event + ":" + id + "\\007'";
  return "if [ \"$PWD\" != " + target + " ]; then " + marker("mcp-changed") + "; else " + marker("mcp-start") +
    "; __dirlume_command=$(printf '%s' '" + encoded + "' | base64 -d; printf .); eval \"\${__dirlume_command%.}\"" +
    "; printf '\\033]2;" + token + ":mcp-exit:" + id + ":%s\\007' \"$?\"; fi";
}
