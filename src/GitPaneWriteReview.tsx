import { useState } from "react";
import { api, type GitBulkPlan, type GitDiscardPlan, type GitHunkPlan, type GitWorkingChange } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { WorkingFileComparison } from "./GitChanges";
import { gitChangeId, gitChangePath } from "./gitPane";
import { writeError, writeErrors } from "./gitWriteError";
import { t } from "./i18n";

export type GitPaneWriteAction = "stage" | "unstage" | "hunks" | "discard";
export type GitPaneWriteTarget = { root: string; action: GitPaneWriteAction; changes: GitWorkingChange[] };

type Review = { kind: "bulk"; plan: GitBulkPlan; replacements: string[] } |
  { kind: "hunks"; plan: GitHunkPlan } | { kind: "discard"; plan: GitDiscardPlan };

export async function readGitPaneWriteReview({ root, action, changes }: GitPaneWriteTarget): Promise<Review> {
  const index = await api.gitIndexState(root);
  if (index.writeBlocked) throw new Error(writeErrors.operationInProgress);
  if (changes.some(({ path }) => index.submodules.includes(path))) throw new Error(writeErrors.unsupportedChange);
  const { snapshot } = index;
  if (action === "discard") return { kind: "discard", plan: await api.gitDiscardPlan(root, snapshot, changes[0]) };
  if (action === "hunks") {
    const plan = await api.gitHunkPlan(root, snapshot, changes[0]);
    if (!plan) throw new Error("No independently stageable text hunks.");
    return { kind: "hunks", plan };
  }
  const staged = new Set(index.changes.filter(({ group }) => group === "staged").map(({ path }) => path));
  const replacements = action === "stage" ? changes.filter(({ path, previousPath }) =>
    staged.has(path) || previousPath !== null && staged.has(previousPath)).map(gitChangePath) : [];
  return { kind: "bulk", plan: await api.gitBulkPlan(root, snapshot, changes, action), replacements };
}

export function gitPaneWriteError(error: unknown) {
  if (error instanceof Error && !error.cause) return t(error.message);
  return writeError(error);
}

export function GitPaneWriteReview({ root, review, onClose, onFinished }: {
  root: string;
  review: Review;
  onClose: () => void;
  onFinished: (error?: string) => void;
}) {
  const [hunk, setHunk] = useState(0);
  const [busy, setBusy] = useState(false);
  const title = review.kind === "discard" ? "Discard working change" : review.kind === "hunks" ? "Review text hunks" :
    review.plan.action === "stage" ? "Stage selected files" : "Unstage selected files";
  const submit = review.kind === "hunks" ? review.plan.review.change.group === "staged" ? "Unstage this hunk" : "Stage this hunk" : title;
  async function apply() {
    if (busy) return;
    setBusy(true);
    try {
      if (review.kind === "bulk") await api.gitApplyBulk(root, review.plan);
      else if (review.kind === "hunks") await api.gitApplyHunk(root, review.plan.review, hunk);
      else await api.gitDiscardWorktree(root, review.plan.review);
      onFinished();
    } catch (error) {
      onFinished(gitPaneWriteError(error));
    }
  }
  return <Dialog title={t(title)} tone={review.kind === "discard" ? "warning" : undefined}
    wide helpTopic="gitView" onClose={busy ? undefined : onClose}
    footer={<>
      <Button className="secondary" type="button" data-initial-focus disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
      <Button type="button" className={review.kind === "discard" ? "alert-confirm" : "primary"}
        disabled={busy} onClick={() => void apply()}>{t(submit)}</Button>
    </>}>
    <p><code>{root}</code></p>
    {review.kind === "bulk" ? <>
      <ul>{review.plan.changes.map((change) => <li key={gitChangeId(change)}>{gitChangePath(change)}</li>)}</ul>
      {!!review.replacements.length && <>
        <p>{t("Stage the full working versions of these files, including replacements for any staged versions.")}</p>
        <ul>{review.replacements.map((path) => <li key={path}>{path}</li>)}</ul>
      </>}
    </> : <>
      <p>{gitChangePath(review.plan.review.change)}</p>
      {review.kind === "discard" ? <>
        <p>{t("Restore the working file from the index. Staged changes are preserved.")}</p>
        <WorkingFileComparison root={root} diff={review.plan.diff} change={review.plan.review.change} />
      </> : <>
        <label className="field">{t("Hunk")}
          <select value={hunk} disabled={busy} onChange={(event) => setHunk(Number(event.target.value))}>
            {review.plan.hunks.map((patch, index) => <option key={index} value={index}>{patch.split("\n", 1)[0]}</option>)}
          </select>
        </label>
        <pre className="git-patch" tabIndex={0} aria-label={t("Inline diff")}>{review.plan.hunks[hunk]}</pre>
      </>}
    </>}
  </Dialog>;
}
