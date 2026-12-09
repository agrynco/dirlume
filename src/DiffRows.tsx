import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { DiffBlock, DiffLine } from "./compare.worker";

function DiffText({ line }: { line: DiffLine | null }) {
  if (!line?.text) return " ";
  return line.fragments ? line.fragments.map(({ text, changed, syntax }, index) =>
    changed ? <mark key={index}>{syntax ? <span className={syntax}>{text}</span> : text}</mark> :
      syntax ? <span className={syntax} key={index}>{text}</span> : text) : line.text;
}

function DiffLineText({ line }: { line: DiffLine | null }) {
  return <span className="diff-text"><span className="diff-line-content"><DiffText line={line} /></span></span>;
}

export function DiffHorizontalScroll({ output, scroll, label, revision, layout }: {
  output: RefObject<HTMLDivElement | null>;
  scroll: RefObject<HTMLDivElement | null>;
  label: string;
  revision: readonly unknown[];
  layout: string;
}) {
  useLayoutEffect(() => {
    const rows = output.current;
    const scrollbar = scroll.current;
    const track = scrollbar?.firstElementChild as HTMLElement | null;
    if (!rows || !scrollbar || !track) return;
    const lines = [...rows.querySelectorAll<HTMLElement>(".diff-line-content")];
    const first = lines[0]?.parentElement;
    const last = lines[1]?.parentElement;
    const measure = () => {
      const padding = first ? getComputedStyle(first) : undefined;
      const inset = padding ? parseFloat(padding.paddingLeft) + parseFloat(padding.paddingRight) : 0;
      let overflow = 0;
      for (const line of lines) {
        const width = line.getBoundingClientRect().width;
        overflow = Math.max(overflow, width + inset - (line.parentElement?.clientWidth ?? 0));
      }
      track.style.inlineSize = `calc(100% + ${Math.ceil(overflow)}px)`;
      scrollbar.hidden = overflow <= 1;
      rows.style.setProperty("--diff-scroll-x", scrollbar.scrollLeft + "px");
    };
    const observer = new ResizeObserver(measure);
    observer.observe(rows);
    if (first) observer.observe(first);
    if (last) observer.observe(last);
    measure();
    return () => observer.disconnect();
  }, [output, scroll, revision, layout]);
  return <div className="comparison-horizontal" ref={scroll} tabIndex={0} role="region" dir="ltr" aria-label={label}
    onScroll={(event) => output.current?.style.setProperty("--diff-scroll-x", event.currentTarget.scrollLeft + "px")}>
    <div aria-hidden="true" />
  </div>;
}

type ChangeBounds = { bottom: number; start: number; end: number; codeStart: number; codeEnd: number };

function textBounds(content: Element, range: Range) {
  range.selectNodeContents(content);
  const text = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  for (let node = text.nextNode(); node; node = text.nextNode()) {
    const firstCharacter = node.textContent?.search(/\S/) ?? -1;
    if (firstCharacter < 0) continue;
    range.setStart(node, firstCharacter);
    break;
  }
  return range.getBoundingClientRect();
}

function changeBounds(cells: HTMLElement[], region: DOMRect, scroll: number, range: Range): ChangeBounds | null {
  const first = cells[0];
  const last = cells.at(-1);
  if (!first?.parentElement || !last) return null;
  const pane = first.parentElement.getBoundingClientRect();
  const code = first.getBoundingClientRect();
  let start = Infinity;
  let end = -Infinity;
  for (const cell of cells) {
    const bounds = textBounds(cell.firstElementChild ?? cell, range);
    start = Math.min(start, bounds.left);
    end = Math.max(end, bounds.right);
  }
  return {
    bottom: last.getBoundingClientRect().bottom - region.top,
    start: start - pane.left + scroll - 3,
    end: end - pane.left + scroll + 3,
    codeStart: code.left - pane.left + 1,
    codeEnd: pane.right - code.right + 1,
  };
}

function ChangeConnector({ block, wrap }: { block: DiffBlock; wrap: boolean }) {
  const overlay = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<{
    ends: [number, number]; bounds: [ChangeBounds | null, ChangeBounds | null];
  }>();

  useLayoutEffect(() => {
    const group = overlay.current?.parentElement;
    if (!group) return;
    const left = [...group.querySelectorAll<HTMLElement>(".diff-half.removed .diff-text")];
    const right = [...group.querySelectorAll<HTMLElement>(".diff-half.added .diff-text")];
    const range = document.createRange();
    const measure = () => {
      const region = group.getBoundingClientRect();
      if (region.height <= 0) return;
      const scroll = wrap ? 0 : parseFloat(getComputedStyle(group).getPropertyValue("--diff-scroll-x")) || 0;
      const before = changeBounds(left, region, scroll, range);
      const after = changeBounds(right, region, scroll, range);
      const last = block.rows.at(-1);
      setGeometry({ ends: [last?.left ? 100 : 100 * (before?.bottom ?? 0) / region.height,
        last?.right ? 100 : 100 * (after?.bottom ?? 0) / region.height], bounds: [before, after] });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    for (const cell of new Set([left[0], left.at(-1), right[0], right.at(-1)])) if (cell) observer.observe(cell);
    return () => observer.disconnect();
  }, [block, wrap]);

  const [a, b] = geometry?.ends ?? [0, 0];
  return <div className="diff-connector" ref={overlay} aria-hidden="true">
    <svg viewBox="0 0 24 100" preserveAspectRatio="none">
      <path data-ends={`${a},${b}`} className={a === 0 ? "added" : b === 0 ? "removed" : "changed"}
        d={`M0 0 H24 V${b} C14 ${b} 10 ${a} 0 ${a} Z`} />
    </svg>
    {geometry?.bounds.map((bounds, index) => {
      if (!bounds) return null;
      const side = index === 0 ? "left" : "right";
      return <div key={side} className="diff-change-side" data-outline-side={side} style={{
        "--diff-outline-bottom": `${bounds.bottom}px`, "--diff-text-start": `${bounds.start}px`,
        "--diff-text-end": `${bounds.end}px`, "--diff-code-start": `${bounds.codeStart}px`, "--diff-code-end": `${bounds.codeEnd}px`,
      } as CSSProperties}>
        <div className="diff-change-outline" />
        <div className="diff-change-leader" />
      </div>;
    })}
  </div>;
}

export function DiffRows({ block, current, split, connectors, wrap }: {
  block: DiffBlock;
  current: number;
  split: boolean;
  connectors: boolean;
  wrap: boolean;
}) {
  const changed = block.group !== null;
  const unified = (left: DiffLine | null, right: DiffLine | null, kind: string) =>
    <div key={`${left?.number ?? ""}:${right?.number ?? ""}`} className={`diff-row diff-unified ${kind}`}>
      <span className="diff-number">{left?.number}</span>
      <span className="diff-number">{right?.number}</span>
      <span className="diff-sign" aria-hidden="true">{kind === "added" ? "+" : kind === "removed" ? "−" : ""}</span>
      <DiffLineText line={right ?? left} />
    </div>;
  const half = (line: DiffLine | null, side: "left" | "right") =>
    <div className={`diff-half ${changed && line ? side === "left" ? "removed" : "added" : ""}`} data-diff-side={side}>
      <span className="diff-number">{line?.number}</span>
      <DiffLineText line={line} />
    </div>;
  return <div className={`diff-block${changed && block.group === current ? " current" : ""}`}
    data-change={block.group ?? undefined}>
    {split ? block.rows.map(({ left, right }) =>
      <div key={`${left?.number ?? ""}:${right?.number ?? ""}`} className="diff-row diff-split">
        {half(left, "left")}{half(right, "right")}
      </div>
    ) : changed ? <>
      {block.rows.flatMap(({ left }) => left ? unified(left, null, "removed") : [])}
      {block.rows.flatMap(({ right }) => right ? unified(null, right, "added") : [])}
    </> : block.rows.map(({ left, right }) => unified(left, right, "same"))}
    {split && changed && connectors && <ChangeConnector block={block} wrap={wrap} />}
  </div>;
}
