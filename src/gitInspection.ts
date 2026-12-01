import { api, type GitPaneSource } from "./api";
import type { GitFileSide } from "./GitFileVersions";
import type { GitPaneTarget } from "./GitPaneInspection";
import { t } from "./i18n";

type GitLocation = { root: string; path: string };

export type GitInspectionTarget = GitLocation & (
  | { kind: "blame"; revision: string }
  | { kind: "compareRevision"; initial: string | null; right: GitFileSide }
  | { kind: "revision"; revision: string; source?: GitPaneSource }
  | { kind: "paneRead"; file: GitPaneTarget & { action: "history" | "compare" } }
);

export function gitInspectionTitle(target: GitInspectionTarget): string {
  const file = target.path.split("/").at(-1) ?? target.path;
  switch (target.kind) {
    case "blame": return `${t("Git blame · Text Viewer")} · ${file}`;
    case "compareRevision": return `${t("Compare with revision…")} · ${file}`;
    case "revision": return `${t("Show revision")} · ${file} · ${target.revision.slice(0, 12)}`;
    case "paneRead": return `${t(target.file.action === "history" ? "File history" : "Compare with HEAD")} · ${file}`;
  }
}

export function openGitInspection(target: GitInspectionTarget) {
  return api.openGitInspectionWindow(gitInspectionTitle(target), target);
}
