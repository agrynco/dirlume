import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Copy, FileClock, GitCompareArrows, History as HistoryIcon, Search } from "lucide-react";
import { api, type GitCommit, type GitDetails } from "./api";
import { Dialog } from "./Dialog";
import { GitActionButtons, useGitMenu, type GitAction } from "./GitActions";
import { GitChangedPaths } from "./GitChangedPaths";
import type { GitCommitDiffTarget } from "./GitPaneInspection";
import { GitRevisionChange } from "./GitRevisionComparison";
import { t } from "./i18n";
import type { ComparisonShortcuts } from "./TextTools";

export function gitError(error: unknown) {
  switch (error instanceof Error ? error.message : error) {
    case "missingGit": return t("Git is unavailable. Install Git and open Git View again.");
    case "notRepository": return t("This folder is outside a Git working tree.");
    case "missingObject": return t("A required Git object is missing from this local repository.");
    default: return t("Could not read the Git repository.");
  }
}
export type HistoricalPath = { path: string; tip: string; mode: "history" | "blame" };
export type InspectCommit = {
  shortcuts: ComparisonShortcuts;
  actions: (commit: GitCommit, showDetails?: () => void) => GitAction[];
  openPath: (target: HistoricalPath) => void;
  openDiff: (target: GitCommitDiffTarget) => void;
  copy: (value: string, message: string) => void;
};

export function ChangeDetails({ root, commit, onTarget, inspect, highlight }: {
  root: string; commit: GitCommit; onTarget?: (hash: string) => void; inspect: InspectCommit; highlight?: string;
}) {
  const menu = useGitMenu();
  const [details, setDetails] = useState<GitDetails | null>(null);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [diff, setDiff] = useState<GitDetails["changes"][number]>();
  function openDiff(change: GitDetails["changes"][number]) {
    if (details) inspect.openDiff({ ...change, kind: "commit", root, commit: commit.hash,
      firstParent: details.firstParent, merge: details.merge });
  }
  const detailActions: GitAction[] = [
    { label: "Copy commit hash", icon: Copy, run: () => {
      void api.copyText(commit.hash).then(() => setCopyStatus(t("Commit hash copied.")),
        () => setCopyStatus(t("Could not copy the commit hash.")));
    } },
    ...(onTarget ? [{ label: "Use in history actions", icon: HistoryIcon, run: () => onTarget(commit.hash) }] : []),
  ];
  useEffect(() => {
    let canceled = false;
    void api.gitDetails(root, commit.hash).then((result) => { if (!canceled) setDetails(result); },
      (error: unknown) => { if (!canceled) setError(gitError(error)); });
    return () => { canceled = true; };
  }, [root, commit.hash]);
  return <section className="git-details" aria-label={t("Commit details")}>
    <header {...menu(inspect.actions(commit), commit.shortHash)}>
      <code title={commit.hash}>{commit.shortHash}</code>
      <GitActionButtons actions={detailActions} />
    </header>
    {copyStatus && <p role="status">{copyStatus}</p>}
    {error ? <p role="alert">{error}</p> : details ? <>
      <pre>{details.message || commit.subject}</pre>
      <h3>{t(details.merge ? "Changed paths relative to the first parent" : "Changed paths")}</h3>
      {details.changes.length ? <GitChangedPaths changes={details.changes} highlight={highlight}
        onOpen={openDiff}
        actions={(change) => {
          const { status, path, previousPath } = change;
          const historicalTip = status === "D" ? details.firstParent : commit.hash;
          const historicalPath = status === "D" ? previousPath ?? path : path;
          return [
            { label: "Show change", icon: GitCompareArrows, run: () => isTauri() ? openDiff(change) : setDiff(change) },
            { label: "File history", icon: FileClock, run: () => inspect.openPath({ path, tip: commit.hash, mode: "history" }) },
            { label: "Show blame", icon: Search, disabled: !historicalTip,
              run: () => { if (historicalTip) inspect.openPath({ path: historicalPath, tip: historicalTip, mode: "blame" }); } },
            { label: "Copy path", icon: Copy, run: () => inspect.copy(path, "Path copied to the clipboard.") },
          ];
        }} /> : <p>{t("No changed paths.")}</p>}
      {diff && <Dialog title={t("Change preview")} helpTopic="gitView" wide onClose={() => setDiff(undefined)}>
        <div className="dialog-body">
          <p>{diff.previousPath ? diff.previousPath + " → " + diff.path : diff.path}</p>
          <GitRevisionChange root={root} base={details.firstParent ?? null} target={commit.hash} change={diff} shortcuts={inspect.shortcuts} />
        </div>
      </Dialog>}
    </> : <p role="status">{t("Loading commit details…")}</p>}
  </section>;
}
