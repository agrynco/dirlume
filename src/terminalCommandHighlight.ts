import type { IDecoration, IMarker, Terminal } from "@xterm/xterm";
import { bashCommandColors } from "./commandHistory";

type Cell = { row: number; column: number; width: number; end: number; plain: boolean };
type Command = { marker: IMarker; prefix: string; directoryStart?: number; text?: string; decorations: IDecoration[]; extraMarkers: IMarker[] };

// Apply colors to visible command cells without rewriting PTY output or changing what the shell receives.
export function createTerminalCommandHighlight(term: Terminal) {
  let draft: Command | undefined;
  const submitted = new Set<Command>();
  const cursorRow = () => term.buffer.active.baseY + term.buffer.active.cursorY;

  function clear(command: Command) {
    command.decorations.splice(0).forEach((decoration) => decoration.dispose());
    command.extraMarkers.splice(0).forEach((marker) => marker.dispose());
  }

  function cancel() {
    draft?.marker.dispose();
    draft = undefined;
  }

  function start(directory?: string, cmd = false) {
    if (directory && draft) {
      const previous = draft;
      draft = undefined;
      if (paint(previous) !== undefined) submitted.add(previous);
      else previous.marker.dispose();
    } else cancel();
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") return;
    const row = cursorRow();
    let first = row;
    while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
    let prefix = "";
    for (let index = first; index <= row; index++) {
      const end = index === row ? buffer.cursorX : term.cols;
      prefix += buffer.getLine(index)?.translateToString(index !== row, 0, end) ?? "";
    }
    const marker = term.registerMarker(first - row);
    if (!marker) return;
    // Only a shell prompt marker can establish a path. Never scan output for prompt-like text.
    const lead = cmd ? "" : "PS ";
    const command: Command = { marker, prefix: directory ? lead + directory + ">" : prefix,
      directoryStart: directory ? lead.length : undefined, decorations: [], extraMarkers: [] };
    marker.onDispose(() => {
      clear(command);
      submitted.delete(command);
      if (draft === command) draft = undefined;
    });
    draft = command;
  }

  function readCommandLine(first: number) {
    const buffer = term.buffer.active;
    const result: Cell[] = [];
    const cell = buffer.getNullCell();
    let text = "";
    for (let row = first; text.length <= 8192; row++) {
      const line = buffer.getLine(row);
      if (!line || row > first && !line.isWrapped) break;
      const end = Math.min(term.cols, line.length);
      let lineEnd = text.length;
      let cellEnd = result.length;
      for (let column = 0; column < end; column++) {
        if (!line.getCell(column, cell) || !cell.getWidth()) continue;
        const chars = cell.getChars();
        text += chars || " ";
        result.push({ row, column, width: cell.getWidth(), end: text.length,
          plain: cell.isFgDefault() && !cell.isInverse() && !cell.isInvisible() });
        if (chars) {
          lineEnd = text.length;
          cellEnd = result.length;
        }
      }
      text = text.slice(0, lineEnd);
      result.length = cellEnd;
    }
    return { text, cells: result };
  }

  function paint(command: Command) {
    clear(command);
    if (term.buffer.active.type !== "normal" || command.marker.isDisposed) return;
    const { text, cells: visible } = readCommandLine(command.marker.line);
    if (!text.startsWith(command.prefix)) return;
    const input = text.slice(command.prefix.length);
    if (input.length > 8192 || command.text !== undefined && command.text !== input) return;
    const markers = new Map([[command.marker.line, command.marker]]);
    const theme = term.options.theme;
    let index = 0;
    const spans = command.directoryStart === undefined
      ? Array.from(bashCommandColors(input), span => ({ start: command.prefix.length + span.start,
        end: command.prefix.length + span.end, color: theme?.[span.color] }))
      : [{ start: command.directoryStart, end: command.prefix.length - 1,
        color: getComputedStyle(document.documentElement).getPropertyValue("--terminal-directory").trim() }];
    for (const { start, end, color } of spans) {
      if (!color) continue;
      while (index < visible.length && visible[index].end <= start) index++;
      for (; index < visible.length && visible[index].end <= end; index++) {
        const cell = visible[index];
        if (!cell.plain) continue;
        let marker = markers.get(cell.row);
        if (!marker) {
          marker = term.registerMarker(cell.row - cursorRow());
          if (!marker) continue;
          markers.set(cell.row, marker);
          command.extraMarkers.push(marker);
        }
        let width = cell.width;
        while (visible[index + 1]?.row === cell.row && visible[index + 1].end <= end &&
               visible[index + 1].plain && visible[index + 1].column === cell.column + width) {
          width += visible[++index].width;
        }
        const decoration = term.registerDecoration({ marker, x: cell.column, width, foregroundColor: color });
        if (decoration) command.decorations.push(decoration);
      }
    }
    return input;
  }

  function submit() {
    if (!draft) return;
    const command = draft;
    draft = undefined;
    const text = paint(command);
    if (text && command.decorations.length) {
      command.text = text;
      submitted.add(command);
    } else command.marker.dispose();
  }

  return {
    start: () => start(), directory: (path: string, cmd: boolean) => start(path, cmd), cancel, submit,
    update() { if (draft) paint(draft); },
    refresh() {
      for (const command of submitted) paint(command);
      if (draft) paint(draft);
    },
  };
}
