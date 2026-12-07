import { ChangeSet } from "@codemirror/state";

const limit = 8 * 1024 * 1024;
const whitespace = /[ \t\r\n]*/y;
const literal = /[^ \t\r\n{}\[\],:]+/y;
const punctuation = "{}[],:";

export function jsonFormatChanges(source: string): ChangeSet {
  if (source.length > limit) throw new Error("The formatted JSON is too large to display.");
  try {
    // Validate the document without serializing values, which would round numbers
    // and discard duplicate keys.
    JSON.parse(source);
  } catch {
    throw new Error("Invalid JSON. Check the syntax and try again.");
  }

  const edits: { from: number; to: number; insert: string }[] = [];
  let end = 0;
  let previous = "";
  let depth = 0;
  let length = source.length;
  while (end < source.length) {
    whitespace.lastIndex = end;
    whitespace.exec(source);
    const start = whitespace.lastIndex;
    const next = source[start];
    if (next === undefined) break;
    const closing = next === "}" || next === "]";
    const opened = previous === "{" || previous === "[";
    if (closing) depth--;
    const newline = closing ? !opened : opened || previous === ",";
    const width = newline ? depth * 2 + 1 : previous === ":" ? 1 : 0;
    length += width - (start - end);
    if (length > limit) throw new Error("The formatted JSON is too large to display.");
    const insert = newline ? "\n" + " ".repeat(width - 1) : " ".repeat(width);
    if (source.slice(end, start) !== insert) edits.push({ from: end, to: start, insert });

    if (next === "\"") {
      end = start + 1;
      while (source[end] !== "\"") end += source[end] === "\\" ? 2 : 1;
      end++;
    } else if (punctuation.includes(next)) {
      end = start + 1;
    } else {
      literal.lastIndex = start;
      literal.exec(source);
      end = literal.lastIndex;
    }
    if (next === "{" || next === "[") depth++;
    previous = next;
  }
  return ChangeSet.of(edits, source.length);
}
