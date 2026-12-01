import type { PointerEvent } from "react";
import type { HelpTopic } from "./helpTopics";

export function clampSplit(value: number, min = 20, max = 80) {
  return Math.max(min, Math.min(max, value));
}

export function SplitDivider({ label, className, value, onResize, min = 20, max = 80, onReset,
  controls, helpTopic = "workspace" }: {
  label: string;
  className: string;
  value: number;
  onResize: (value: number) => void;
  min?: number;
  max?: number;
  onReset?: () => void;
  controls?: string;
  helpTopic?: HelpTopic;
}) {
  function drag(event: PointerEvent<HTMLDivElement>) {
    const grip = event.currentTarget;
    if (!grip.hasPointerCapture(event.pointerId)) return;
    const bounds = grip.parentElement?.getBoundingClientRect();
    const gutter = grip.getBoundingClientRect().width;
    if (bounds && bounds.width > gutter) onResize(clampSplit((event.clientX - bounds.left - gutter / 2) / (bounds.width - gutter) * 100, min, max));
  }

  return <div className={className} role="separator" data-help-topic={helpTopic} aria-label={label} aria-orientation="vertical"
    aria-controls={controls} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(value)} tabIndex={0}
    onDoubleClick={onReset ?? (() => onResize(clampSplit(50, min, max)))}
    onPointerDown={(event) => {
      if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={drag} onKeyDown={(event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      onResize(clampSplit(value + (event.key === "ArrowLeft" ? -1 : 1), min, max));
    }} />;
}
