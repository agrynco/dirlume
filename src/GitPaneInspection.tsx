import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type GitChangeGroup, type GitDetails, type GitFileContent, type GitFileHistoryPage, type GitPaneFileDiff, type GitPaneSource, type GitTextVersions } from "./api";
import { Button } from "./Button";
import { ComparisonFilePath } from "./ComparisonFilePath";
import { Dialog } from "./Dialog";
import { DialogDisclosure } from "./DialogActions";
import { GitFileVersions } from "./GitFileVersions";
import { gitChangeLabel, gitComparisonFile, gitComparisonPath, type GitPaneAction } from "./gitPane";
import { t } from "./i18n";
import { ReadOnlyFileComparison, type ComparisonShortcuts } from "./TextTools";
import type { DiffResult } from "./compare.worker";

export interface GitPaneTarget {
  action: GitPaneAction;
  source: GitPaneSource;
  remoteOrigin?: string;
  root: string;
  path: string;
  previousPath?: string;
  head: string | null;
  group?: GitChangeGroup;
}

export type GitPaneDiffTarget = GitPaneTarget & { action: "diff" };

export type GitCommitDiffTarget = GitDetails["changes"][number] & {
  kind: "commit";
  root: string;
  commit: string;
  firstParent: string | null;
  merge: boolean;
};

export type GitDiffTarget = GitPaneDiffTarget | GitCommitDiffTarget;

export function gitDiffTitle(path: string, commit?: string) {
  const label = `${t("Show diff")} · ${path.split("/").at(-1) ?? path}`;
  return commit ? `${label} · ${commit.slice(0, 12)}` : label;
}

export function GitCommitDiff({ target, shortcuts, onClose }: {
  target: GitCommitDiffTarget; shortcuts: ComparisonShortcuts; onClose?: () => void;
}) {
  const versions = <GitFileVersions root={target.root} shortcuts={shortcuts}
    left={{ revision: target.firstParent, path: target.previousPath ?? target.path,
      label: t(target.merge ? "First parent" : "Parent revision"), absent: target.status === "A" }}
    right={{ revision: target.commit, path: target.path, label: t("Selected revision"), absent: target.status === "D" }} />;
  if (onClose) return <Dialog title={gitDiffTitle(target.path, target.commit)} wide helpTopic="gitView" fontZoom="compare" onClose={onClose}
    footer={<Button onClick={onClose}>{t("Close")}</Button>}>
    <div className="dialog-body">{versions}</div>
  </Dialog>;
  return <main className="git-diff-window" aria-label={t("Show diff")} data-font-zoom="compare" data-help-topic="gitView">
    {versions}
  </main>;
}

const titles: Record<GitPaneAction, string> = { compare: "Compare with HEAD", diff: "Show diff", history: "File history" };

function ContentHeading({ label, path, content }: { label: string; path: string; content: GitFileContent }) {
  return <div className="git-file-version-heading"><strong>{t(label)}</strong><ComparisonFilePath key={path} path={path} />
    {content.state !== "available" && <small>{t(content.state === "missing" ? "File absent at this revision." :
      content.state === "binary" ? "This revision contains binary data." : "This file revision exceeds the preview limit.")}</small>}
  </div>;
}

function Comparison({ versions, root, remoteOrigin, leftLabel, rightLabel, leftPath, rightPath, shortcuts, toolbarExtra, gitDiff }: {
  versions: GitTextVersions; root: string; leftLabel: string; rightLabel: string; leftPath: string; rightPath: string;
  remoteOrigin?: string; shortcuts: ComparisonShortcuts; toolbarExtra?: ReactNode; gitDiff?: { initial?: DiffResult };
}) {
  const leftFile = useMemo(() => gitComparisonFile(root, leftPath), [root, leftPath]);
  const rightFile = useMemo(() => gitComparisonFile(root, rightPath), [root, rightPath]);
  const left = <ContentHeading label={leftLabel} path={gitComparisonPath(root, leftPath, remoteOrigin)} content={versions.left} />;
  const right = <ContentHeading label={rightLabel} path={gitComparisonPath(root, rightPath, remoteOrigin)} content={versions.right} />;
  const isText = (item: GitFileContent) => item.state === "available" || item.state === "missing";
  if (!isText(versions.left) || !isText(versions.right)) return <>
    {toolbarExtra && <div className="comparison-toolbar">{toolbarExtra}</div>}
    <div className="git-file-version-headings">{left}{right}</div>
  </>;
  return <ReadOnlyFileComparison {...shortcuts} toolbarExtra={toolbarExtra} gitDiff={gitDiff}
    markIdentical={versions.left.state === "available" && versions.right.state === "available"}
    left={{ text: versions.left.state === "available" ? versions.left.text : "", heading: left, file: leftFile }}
    right={{ text: versions.right.state === "available" ? versions.right.text : "", heading: right, file: rightFile }} />;
}

export function GitPaneInspection({ target, shortcuts, onClose }: {
  target: GitPaneTarget; shortcuts: ComparisonShortcuts; onClose?: () => void;
}) {
  const { source, root, remoteOrigin, path, previousPath, action, head, group } = target;
  const standalone = !onClose;
  const [diffs, setDiffs] = useState<GitPaneFileDiff[]>();
  const [diffGroup, setDiffGroup] = useState<string | undefined>(target.group);
  const [versions, setVersions] = useState<GitTextVersions>();
  const [history, setHistory] = useState<GitFileHistoryPage>();
  const [selected, setSelected] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState(false);
  const readContent = useCallback((revision: string, path: string) => api.gitPaneRead(source, root, { kind: "revision", revision, path }), [source, root]);
  useEffect(() => {
    let current = true;
    setPending(true);
    setError(false);
    const operation = action === "diff" ? api.gitPaneRead(source, root, { kind: "diff", path, head, group }).then((value) => { if (current) setDiffs(value); }) :
      !head ? Promise.resolve() : action === "compare" ? api.gitPaneRead(source, root, { kind: "compare", path, previousPath, revision: head })
        .then((value) => { if (current) setVersions(value); }) :
        api.gitPaneRead(source, root, { kind: "history", path: previousPath ?? path, tip: head, offset }).then((value) => {
          if (!current) return;
          setHistory((previous) => ({ ...value, commits: offset && previous ? [...previous.commits, ...value.commits] : value.commits }));
          setSelected((previous) => previous ?? value.commits[0]?.hash);
        });
    void operation.catch(() => { if (current) setError(true); }).finally(() => { if (current) setPending(false); });
    return () => { current = false; };
  }, [source, root, path, previousPath, action, head, group, offset]);
  const diff = diffs?.find(({ change }) => change.group === diffGroup) ?? diffs?.[0];
  const comparison = history?.commits.find(({ hash }) => hash === selected);
  const diffSelector = diff && (diffs && diffs.length > 1 ? <select aria-label={t("Change to compare")}
    value={diff.change.group} onChange={(event) => setDiffGroup(event.target.value)}>
    {diffs.map(({ change }) => <option key={change.group} value={change.group}>{gitChangeLabel(change)}</option>)}
  </select> : <span className="git-diff-status">{gitChangeLabel(diff.change)}</span>);
  const previous = diff?.change.previousPath ?? previousPath;
  const toolbar = standalone ? <>
    {diffSelector}
    <DialogDisclosure className="git-diff-paths" label={t("Details")}>
      <dl>
        <dt>{t("File path")}</dt><dd tabIndex={0}>{path}</dd>
        {previous && previous !== path && <><dt>{t("Previous path")}</dt><dd tabIndex={0}>{previous}</dd></>}
        <dt>{t("Repository folder")}</dt><dd tabIndex={0}>{root}</dd>
      </dl>
    </DialogDisclosure>
  </> : undefined;
  const diffComparison = diff?.versions && <div className="git-working-comparison-result">
    <Comparison key={standalone ? undefined : diff.change.group} versions={diff.versions} root={root} remoteOrigin={remoteOrigin} shortcuts={shortcuts} toolbarExtra={toolbar}
      gitDiff={{ initial: diff.comparison }}
      leftPath={diff.change.previousPath ?? diff.change.path} rightPath={diff.change.path}
      leftLabel={diff.change.group === "staged" && head ? "HEAD" : diff.change.group === "unstaged" ? "Index" : "Empty tree"}
      rightLabel={diff.change.group === "staged" ? "Index" : "Working file"} />
  </div>;
  const diffStatus = <>
    {pending && <p role="status">{t("Reading change…")}</p>}
    {error && <p role="alert">{t("Could not read this change.")}</p>}
    {diffs?.length === 0 && <p>{t("No changes for this file.")}</p>}
  </>;
  const unavailable = diff && !diff.versions && <p>{t("A text diff is unavailable for this conflict.")}</p>;
  if (standalone && action === "diff") return <main className="git-diff-window" aria-label={t("Show diff")}
    data-font-zoom="compare" data-help-topic="gitView">
    {!diffComparison && <div className="comparison-toolbar">{toolbar}</div>}
    {diffStatus}
    {diffComparison || unavailable}
  </main>;
  const content = <div className="dialog-body git-pane-inspection">
      <p className="git-file-history-target"><strong>{path}</strong><small>{root}</small></p>
      {!head && action !== "diff" ? <p role="status">{t("This repository has no commits yet.")}</p> : <>
        {diffStatus}
        {diff && <>
          {diffs && diffs.length > 1 ? <label className="field">{t("Change to compare")}{diffSelector}</label> : <p>{diffSelector}</p>}
          {diffComparison || unavailable}
        </>}
        {versions && <div className="git-working-comparison-result">
          <Comparison versions={versions} root={root} remoteOrigin={remoteOrigin} shortcuts={shortcuts} leftPath={previousPath ?? path} rightPath={path}
            leftLabel="HEAD" rightLabel="Working file" />
        </div>}
        {history && (history.commits.length ? <>
          <label className="field">{t("Selected revision")}
            <select value={selected ?? ""} onChange={(event) => setSelected(event.target.value)}>
              {history.commits.map(({ hash, shortHash, subject }) => <option key={hash} value={hash}>{shortHash} · {subject || t("No subject")}</option>)}
            </select>
          </label>
          {history.nextOffset !== null && <Button disabled={pending} onClick={() => setOffset(history.nextOffset!)}>{t("Load more")}</Button>}
          {comparison && <div className="git-working-comparison-result"><GitFileVersions root={root} remoteOrigin={remoteOrigin} shortcuts={shortcuts} readContent={readContent} source={source}
            left={{ revision: comparison.parent, path: comparison.change.previousPath ?? comparison.change.path,
              label: t(comparison.merge ? "First parent" : "Parent revision"), absent: comparison.change.status === "A" }}
            right={{ revision: comparison.hash, path: comparison.change.path, label: t("Selected revision"), absent: comparison.change.status === "D" }} showRevision /></div>}
        </> : <p>{t("No file history at this revision.")}</p>)}
      </>}
    </div>;
  return onClose ? <Dialog title={t(titles[action])} wide resizeKey="git-pane-inspection" helpTopic="gitView" fontZoom="compare" onClose={onClose}
    footer={<Button onClick={onClose}>{t("Close")}</Button>}>{content}</Dialog> : content;
}
