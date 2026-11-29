import type { ChangeSet } from "@codemirror/state";
import type { TextPage, TextPoint } from "./api";
import { normalized } from "./textFormat";

export type TextWindowBuffer = { start: number; firstLine: number; parts: { raw: string; text: string }[] };

export function makeTextBuffer(start: number, pages: readonly TextPage[]): TextWindowBuffer {
  return { start, firstLine: pages[0].firstLine, parts: pages.map(({ text }) => ({ raw: text, text: normalized(text) })) };
}

export function textPointAt(buffer: TextWindowBuffer, position: number): TextPoint {
  for (const [index, part] of buffer.parts.entries()) {
    if (position <= part.text.length || index === buffer.parts.length - 1) {
      return { page: buffer.start + index, offset: Math.min(position, part.text.length) };
    }
    position -= part.text.length;
  }
  return { page: buffer.start, offset: 0 };
}

export function textOffsetAt(buffer: TextWindowBuffer, point: TextPoint) {
  let offset = 0;
  for (const [index, part] of buffer.parts.entries()) {
    const page = buffer.start + index;
    if (page >= point.page) return offset + (page === point.page ? Math.min(part.text.length, point.offset) : 0);
    offset += part.text.length;
  }
  return offset;
}

export function containsTextPoint(buffer: TextWindowBuffer, { page }: TextPoint) {
  return page >= buffer.start && page < buffer.start + buffer.parts.length;
}

export function compareTextPoints(left: TextPoint, right: TextPoint) {
  return left.page - right.page || left.offset - right.offset;
}

export function applyTextChanges(buffer: TextWindowBuffer, changes: ChangeSet): TextWindowBuffer {
  const edits: { from: TextPoint; to: TextPoint; insert: string }[] = [];
  changes.iterChanges((from, to, _a, _b, insert) => {
    edits.push({ from: textPointAt(buffer, from), to: textPointAt(buffer, to), insert: insert.toString() });
  });
  const parts = buffer.parts.slice();
  for (const { from, to, insert } of edits.reverse()) {
    const first = from.page - buffer.start;
    const last = to.page - buffer.start;
    const head = parts[first].text.slice(0, from.offset);
    const tail = parts[last].text.slice(to.offset);
    parts[first] = { ...parts[first], text: head + insert + (first === last ? tail : "") };
    if (first !== last) {
      for (let index = first + 1; index < last; index++) parts[index] = { ...parts[index], text: "" };
      parts[last] = { ...parts[last], text: tail };
    }
  }
  return { ...buffer, parts };
}
