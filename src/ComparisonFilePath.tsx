import { isTauri } from "@tauri-apps/api/core";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { api } from "./api";
import { DialogIconButton } from "./DialogActions";
import { t } from "./i18n";

export function ComparisonFilePath({ path, dirty }: { path: string; dirty?: boolean }) {
  const [feedback, setFeedback] = useState<"copied" | "error">();
  const filenameStart = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;

  async function copy() {
    try {
      if (isTauri()) await api.copyText(path);
      else await navigator.clipboard.writeText(path);
      setFeedback("copied");
    } catch {
      setFeedback("error");
    }
  }

  return <div className="comparison-file-path">
    <span className="comparison-path-label" tabIndex={0} data-tooltip={path} data-tooltip-on-focus="true">
      <span className="comparison-path-directory">{path.slice(0, filenameStart)}</span>
      <strong>{path.slice(filenameStart)}{dirty ? " *" : ""}</strong>
    </span>
    <DialogIconButton label={t("Copy file path")} data-tooltip-on-focus="true"
      tooltip={feedback === "copied" ? t("Path copied to the clipboard.") : undefined}
      onBlur={() => setFeedback(undefined)} onClick={() => void copy()}>
      {feedback === "copied" ? <Check /> : <Copy />}
    </DialogIconButton>
    <span className="comparison-path-feedback" role="status">{feedback === "copied" && t("Path copied to the clipboard.")}</span>
    {feedback === "error" && <small className="comparison-path-error" role="alert">{t("Could not copy to the clipboard.")}</small>}
  </div>;
}
