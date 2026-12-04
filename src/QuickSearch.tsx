import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { countText, t } from "./i18n";
import { helpIsOpen } from "./contextHelp";
import type { Side } from "./panes";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export function useQuickSearch(side: Side, enabled = true, paneId = `${side}-pane`) {
  const [query, setQuery] = useState<string | null>(null);
  const returnFocus = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const pane = document.getElementById(paneId);
    const open = (event: Event) => {
      const { seed, focus } = (event as CustomEvent<{ seed: string; focus?: () => void }>).detail;
      returnFocus.current = focus;
      setQuery(seed);
    };
    pane?.addEventListener("dirlume-quick-search", open);
    return () => pane?.removeEventListener("dirlume-quick-search", open);
  }, [enabled, paneId]);
  return [query, setQuery, returnFocus.current] as const;
}

type Match = { id: string; name: string };
type NameRange = { start: number; end: number };

export function quickSearchFold(text: string) {
  return text.normalize("NFC").toLocaleLowerCase();
}

export function quickSearchRanges(text: string, needle: string): NameRange[] {
  if (!needle) return [];
  const folded = quickSearchFold(text);
  let match = folded.indexOf(needle);
  if (match < 0) return [];
  const positions: NameRange[] = [];
  if (folded.length !== text.length) {
    // A composed accent or a case conversion can change the offsets in the matching text.
    const source = typeof Intl.Segmenter === "function" ? new Intl.Segmenter().segment(text) :
      Array.from(text.matchAll(/\P{M}\p{M}*|\p{M}+/gu), ([segment]) => segment);
    let index = 0;
    for (const part of source) {
      const segment = typeof part === "string" ? part : part.segment;
      const bounds = { start: index, end: index + segment.length };
      for (let i = quickSearchFold(segment).length; i > 0; i--) positions.push(bounds);
      index = bounds.end;
    }
  }
  const ranges: NameRange[] = [];
  while (match >= 0) {
    const end = match + needle.length;
    const range = { start: positions[match]?.start ?? match, end: positions[end - 1]?.end ?? end };
    const previous = ranges.at(-1);
    if (previous && previous.end > range.start) previous.end = Math.max(previous.end, range.end);
    else ranges.push(range);
    match = folded.indexOf(needle, end);
  }
  return ranges;
}

export function markedQuickSearchName(text: string, ranges: readonly NameRange[], start = 0, end = text.length): ReactNode {
  if (!ranges.length) return text.slice(start, end);
  const content: ReactNode[] = [];
  let cursor = start;
  for (const range of ranges) {
    const from = Math.max(start, range.start);
    const to = Math.min(end, range.end);
    if (from >= to) continue;
    content.push(text.slice(cursor, from), <mark key={from} className="quick-search-match">{text.slice(from, to)}</mark>);
    cursor = to;
  }
  content.push(text.slice(cursor, end));
  return content;
}

export function QuickSearch({ side, query, items, current, onChange, onMatch, onAccept, onClose, focusList, returnFocus = focusList, fileNames = false }: {
  side: Side;
  query: string;
  items: Match[];
  current: string | null | undefined;
  onChange: (value: string) => void;
  onMatch: (id: string) => void;
  onAccept: (id: string) => void;
  onClose: () => void;
  focusList: () => void;
  returnFocus?: () => void;
  fileNames?: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  const lastQuery = useRef<string>(null);
  const [resultsOpen, setResultsOpen] = useState(false);
  const id = `${side}-quick-search`;
  const needle = quickSearchFold(query);
  const matches = useMemo(() => {
    if (!needle) return [];
    const prefixes: Match[] = [];
    const substrings: Match[] = [];
    for (const item of items) {
      const name = quickSearchFold(item.name);
      if (name.startsWith(needle)) prefixes.push(item);
      else if (fileNames && name.includes(needle)) substrings.push(item);
    }
    return prefixes.concat(substrings);
  }, [fileNames, items, needle]);
  const currentIndex = matches.findIndex(({ id }) => id === current);
  const showResults = fileNames && matches.length > 0;
  const status = query ? (matches.length ? countText(matches.length, "match") : t("No match")) : "";

  useLayoutEffect(() => {
    const input = field.current;
    input?.focus();
    if (input) input.setSelectionRange(input.value.length, input.value.length);
  }, []);

  useEffect(() => {
    const changed = lastQuery.current !== query;
    lastQuery.current = query;
    if (matches[0] && (currentIndex < 0 || (fileNames && changed && currentIndex !== 0))) onMatch(matches[0].id);
  }, [currentIndex, fileNames, matches, onMatch, query]);

  function closeAndFocus(focus = returnFocus) {
    onClose();
    focus();
  }

  return <div className="quick-search" onBlur={(event) => {
    if (!resultsOpen && !event.currentTarget.contains(event.relatedTarget) && !helpIsOpen()) onClose();
  }}>
    <label htmlFor={id}>{t("Quick search")}</label>
    <input id={id} ref={field} type="text" value={query} spellCheck={false} autoComplete="off"
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" || event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          const match = matches[Math.max(0, currentIndex)];
          if (event.key === "Enter" && !match) return;
          closeAndFocus(event.key === "Enter" ? focusList : returnFocus);
          if (event.key === "Enter") onAccept(match.id);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          if (!matches.length) return;
          const offset = event.key === "ArrowDown" ? 1 : -1;
          const next = (Math.max(0, currentIndex) + offset + matches.length) % matches.length;
          onMatch(matches[next].id);
        }
      }} />
    <span role="status" className={showResults ? "quick-search-announcement" : undefined}>{status}</span>
    {showResults && <Button type="button" aria-haspopup="dialog" onPointerDown={(event) => {
      if (event.button === 0) event.preventDefault();
    }} onClick={() => setResultsOpen(true)} onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
    }}>{status}</Button>}
    {resultsOpen && showResults && <Dialog title={t("Quick search results")} onClose={() => setResultsOpen(false)} helpTopic="search"
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const row = (event.target as HTMLElement).closest("tbody tr");
        if (!row) return;
        event.preventDefault();
        const adjacent = event.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
        adjacent?.querySelector("button")?.focus();
      }}>
      <table className="quick-search-results">
        <thead><tr><th scope="col">{t("Name")}</th></tr></thead>
        <tbody>
          {matches.map((match) => <tr key={match.id}>
            <td><Button type="button" dir="auto" aria-label={match.name} data-initial-focus={match.id === current || undefined} onClick={() => {
              onMatch(match.id);
              onClose();
              requestAnimationFrame(returnFocus);
            }}>{markedQuickSearchName(match.name, quickSearchRanges(match.name, needle))}</Button></td>
          </tr>)}
        </tbody>
      </table>
    </Dialog>}
  </div>;
}
