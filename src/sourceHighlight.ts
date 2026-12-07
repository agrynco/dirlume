import { highlightTree, type Highlighter } from "@lezer/highlight";
import type { Tree } from "@lezer/common";
import { hasIdentifierParser, type IdentifierSpan } from "./identifierRoles";
import { syntaxPalette } from "./syntaxPalette";

type StyledSpan = { from: number; to: number; style: string };
let worker: Worker | undefined;
let nextId = 0;
const requests = new Map<number, (spans: IdentifierSpan[]) => void>();

export function requestIdentifierSpans(source: string, language: string): Promise<IdentifierSpan[]> {
  if (!source || source.length > 2 * 1024 * 1024 || !hasIdentifierParser(language)) return Promise.resolve([]);
  if (!worker) {
    worker = new Worker(new URL("./identifierSyntax.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<{ id: number; spans: IdentifierSpan[] }>) => {
      requests.get(data.id)?.(data.spans);
      requests.delete(data.id);
    };
    worker.onerror = () => {
      worker?.terminate();
      worker = undefined;
      for (const finish of requests.values()) finish([]);
      requests.clear();
    };
  }
  const id = ++nextId;
  const result = new Promise<IdentifierSpan[]>((finish) => requests.set(id, finish));
  worker.postMessage({ id, source, language });
  return result;
}

export function sourceHighlight(tree: Tree, roles: readonly IdentifierSpan[], palette: Highlighter | readonly Highlighter[] = syntaxPalette): StyledSpan[] {
  const base: StyledSpan[] = [];
  highlightTree(tree, palette, (from, to, style) => base.push({ from, to, style }));
  if (!roles.length) return base;
  const result: StyledSpan[] = [];
  let index = 0;
  let offset = 0;
  for (const role of roles) {
    while (base[index] && base[index].to <= role.from) {
      const span = base[index++];
      if (offset < span.to) result.push({ ...span, from: Math.max(offset, span.from) });
    }
    const span = base[index];
    if (span && Math.max(offset, span.from) < role.from) {
      result.push({ ...span, from: Math.max(offset, span.from), to: role.from });
    }
    const syntax = span && span.from <= role.from && span.to >= role.to
      ? span.style.split(" ").filter((style) => !style.startsWith("identifier-")).join(" ") : "";
    result.push({ ...role, style: syntax ? `${syntax} ${role.style}` : role.style });
    offset = role.to;
  }
  for (; index < base.length; index++) {
    const span = base[index];
    if (offset < span.to) result.push({ ...span, from: Math.max(offset, span.from) });
  }
  return result;
}
