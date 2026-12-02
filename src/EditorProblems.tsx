import { X } from "lucide-react";
import { Button } from "./Button";
import { t } from "./i18n";
import type { EditorFinding } from "./editorAnalysis";

const severityLabels = { error: "Error", warning: "Warning", information: "Information" } as const;

export function EditorProblems({ text, findings, state, onSelect, onClose }: {
  text: string;
  findings: readonly EditorFinding[];
  state: string;
  onSelect: (offset: number) => void;
  onClose: () => void;
}) {
  let line = 1, start = 0, next = text.indexOf("\n");
  const rows = [...findings].sort((left, right) => left.from - right.from).map((finding) => {
    while (next !== -1 && next < finding.from) { start = next + 1; next = text.indexOf("\n", start); line++; }
    return { finding, line, column: finding.from - start + 1 };
  });
  return <section className="editor-problems" aria-label={t("Problems")}>
    <header><h3 tabIndex={-1}>{t("Problems")}</h3>
      <Button type="button" className="icon-button" aria-label={t("Close problems")} onClick={onClose}><X aria-hidden="true" /></Button>
    </header>
    {rows.length ? <ul>{rows.map(({ finding, line, column }, index) => <li key={index}>
      <Button type="button" data-severity={finding.severity} onClick={() => onSelect(finding.from)}>
        <span className="problem-severity">{t(severityLabels[finding.severity])}</span>
        <span>{t(finding.message)}</span><span>{t("Ln {0}, Col {1}", line, column)}</span>
      </Button>
    </li>)}</ul> : <p role="status">{t(state || "No problems found.")}</p>}
  </section>;
}
