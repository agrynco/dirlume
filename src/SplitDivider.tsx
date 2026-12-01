import type { PointerEvent } from "react";
import type { HelpTopic } from "./helpTopics";

export function clampSplit(value: number, min = 20, max = 80) {
  return Math.max(min, Math.min(max, value));
}

export function SplitDivider({ label, className, value, onResize, min = 20, max = 80, onReset,
  controls, helpTopic = "workspace", orientation = "vertical" }: {
  label: string;
  className: string;
  value: number;
  onResize: (value: number) => void;
  min?: number;
  max?: number;
  onReset?: () => void;
  controls?: string;
  helpTopic?: HelpTopic;
  orientation?: "vertical" | "horizontal";
}) {
  const across = orientation === "vertical";
  function drag(event: PointerEvent<HTMLDivElement>) {
    const grip = event.currentTarget;
    if (!grip.hasPointerCapture(event.pointerId)) return;
    const bounds = grip.parentElement?.getBoundingClientRect();
    if (!bounds) return;
    const rect = grip.getBoundingClientRect();
    const gutter = across ? rect.width : rect.height;
    const extent = across ? bounds.width : bounds.height;
    const point = across ? event.clientX - bounds.left : event.clientY - bounds.top;
    if (extent > gutter) onResize(clampSplit((point - gutter / 2) / (extent - gutter) * 100, min, max));
  }

  return <div className={className} role="separator" data-help-topic={helpTopic} aria-label={label} aria-orientation={orientation}
    aria-controls={controls} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(value)} tabIndex={0}
    onDoubleClick={onReset ?? (() => onResize(clampSplit(50, min, max)))}
    onPointerDown={(event) => {
      if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={drag} onKeyDown={(event) => {
      const previous = across ? "ArrowLeft" : "ArrowUp";
      const next = across ? "ArrowRight" : "ArrowDown";
      if (event.key !== previous && event.key !== next) return;
      event.preventDefault();
      event.stopPropagation();
      onResize(clampSplit(value + (event.key === previous ? -1 : 1), min, max));
    }} />;
}
