import type { IBuffer } from "@xterm/xterm";

export type TerminalDraft = { text: string; caret: number };

const controls = /\p{Cc}/u;

export function terminalWordBoundary(text: string, caret: number, direction: -1 | 1) {
  if (direction < 0) {
    const previous = /\S+\s*$/.exec(text.slice(0, caret));
    return previous?.index ?? 0;
  }
  const next = /^\S*\s*/.exec(text.slice(caret));
  return caret + (next?.[0].length ?? 0);
}

export function terminalDraftCells(buffer: IBuffer, columns: number, start: number, text: string) {
  // Map string offsets to screen cells only after the PTY has echoed the draft.
  const positions = new Map([[0, start]]);
  for (let offset = 0, position = start; offset < text.length;) {
    const row = Math.floor(position / columns);
    const cell = buffer.getLine(row)?.getCell(position % columns);
    if (!cell) return null;
    const visible = cell.getChars() || " ";
    if (!cell.getWidth() || !text.startsWith(visible, offset)) return null;
    offset += visible.length;
    position += cell.getWidth();
    positions.set(offset, position);
  }
  return positions;
}

export function createTerminalSnippetTicket() {
  // KSwitcher expects a UUID-shaped ticket. getRandomValues also works on non-secure origins.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const uuid = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  return "dirlume-terminal-snippet-v1:" + uuid;
}

export function trackTerminalDraft(draft: TerminalDraft, input: string, overwrite = false): TerminalDraft | null {
  const { text, caret } = draft;
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const previous = Array.from(before).at(-1)?.length ?? 0;
  const next = Array.from(after)[0]?.length ?? 0;
  switch (input) {
    case "\x7f":
    case "\b": return { text: before.slice(0, caret - previous) + after, caret: caret - previous };
    case "\x1b[3~": return { text: before + after.slice(next), caret };
    case "\x1b[D":
    case "\x1bOD": return { text, caret: caret - previous };
    case "\x1b[C":
    case "\x1bOC": return { text, caret: caret + next };
    case "\x1b[H":
    case "\x1bOH": return { text, caret: 0 };
    case "\x1b[F":
    case "\x1bOF": return { text, caret: text.length };
    default: {
      const paste = input.startsWith("\x1b[200~") && input.endsWith("\x1b[201~");
      const insert = paste ? input.slice(6, -6) : input;
      if (controls.test(insert) || text.length + insert.length > 8192) return null;
      const tail = overwrite && !paste ? Array.from(after).slice(Array.from(insert).length).join("") : after;
      return { text: before + insert + tail, caret: caret + insert.length };
    }
  }
}

export function replaceTerminalRange(draft: TerminalDraft, index: number, length: number, text: string, applicationCursor: boolean, bracketed: boolean) {
  const end = index + length;
  if (!text && !length || controls.test(text) || index < 0 || length < 0 || end > draft.text.length ||
      draft.text.length - length + text.length > 8192) return null;
  const distance = Array.from(draft.text.slice(Math.min(draft.caret, end), Math.max(draft.caret, end))).length;
  const move = end < draft.caret ? "D" : "C";
  const erase = "\x7f".repeat(Array.from(draft.text.slice(index, end)).length);
  return {
    data: ((applicationCursor ? "\x1bO" : "\x1b[") + move).repeat(distance) + erase +
      (bracketed && text ? "\x1b[200~" + text + "\x1b[201~" : text),
    draft: { text: draft.text.slice(0, index) + text + draft.text.slice(end), caret: index + text.length },
  };
}

export function replaceTerminalSnippet(draft: TerminalDraft, ticket: string, request: string,
  applicationCursor: boolean, bracketed: boolean) {
  if (request.length > 65536) return null;
  let fields: unknown;
  try { fields = JSON.parse(request); }
  catch { return null; }
  if (!Array.isArray(fields) || fields.length !== 4) return null;
  const [actualTicket, prefix, text, cursor] = fields;
  if (actualTicket !== ticket || typeof prefix !== "string" || !prefix || typeof text !== "string" ||
      typeof cursor !== "number" || !Number.isInteger(cursor) || cursor < 0 || cursor > text.length ||
      /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) ||
      /\p{Cs}/u.test(text.slice(cursor))) return null;
  const index = draft.caret - prefix.length;
  if (index < 0 || draft.text.slice(index, draft.caret) !== prefix ||
      /[\p{L}\p{N}_]$/u.test(draft.text.slice(0, index))) return null;
  const replacement = replaceTerminalRange(draft, index, prefix.length, text, applicationCursor, bracketed);
  if (!replacement) return null;
  const left = applicationCursor ? "\x1bOD" : "\x1b[D";
  return {
    data: replacement.data + left.repeat(Array.from(text.slice(cursor)).length),
    draft: { text: replacement.draft.text, caret: index + cursor },
  };
}
