import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { api, type GitFileContent, type GitRepository } from "./api";
import { GitActionMenuProvider } from "./GitActions";
import { GitBlameViewer } from "./GitBlameViewer";
import { ChangeDetails, gitError, type InspectCommit } from "./GitCommitDetails";
import { GitPaneInspection, gitDiffTitle } from "./GitPaneInspection";
import { openGitInspection, type GitInspectionTarget } from "./gitInspection";
import { GitRevisionSource } from "./GitRevisionSource";
import { GitRevisionReader } from "./GitWorkingComparison";
import { gitComparisonFile } from "./gitPane";
import { t } from "./i18n";
import type { ComparisonShortcuts } from "./TextTools";

function HistoricalComparison({ target, shortcuts }: {
  target: Extract<GitInspectionTarget, { kind: "compareRevision" }>; shortcuts: ComparisonShortcuts;
}) {
  const [repository, setRepository] = useState<GitRepository>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void api.gitRepository(target.root).then((value) => { if (active) setRepository(value); },
      (error: unknown) => { if (active) setError(gitError(error)); });
    return () => { active = false; };
  }, [target.root]);
  if (error) return <p role="alert" className="git-file-feedback">{error}</p>;
  if (!repository) return <p role="status" className="git-file-feedback">{t("Reading Git repository…")}</p>;
  return <GitRevisionReader repository={repository} initial={target.initial} right={target.right} shortcuts={shortcuts} />;
}

function RevisionText({ target }: { target: Extract<GitInspectionTarget, { kind: "revision" }> }) {
  const { root, path, revision, source } = target;
  const [content, setContent] = useState<GitFileContent>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const request = source ? api.gitPaneRead(source, root, { kind: "revision", revision, path }) :
      api.gitFileRevision(root, revision, path).then(({ content }) => content);
    void request.then((value) => { if (active) setContent(value); }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [root, path, revision, source]);
  return <>
    <header className="git-file-version-heading">
      <strong>{path}</strong><code title={revision}>{revision.slice(0, 12)}</code>
    </header>
    {error ? <p role="alert" className="git-file-feedback">{t("Could not read the file revision. Check that the revision is available locally.")}</p> :
      !content ? <p role="status" className="git-file-feedback">{t("Reading change…")}</p> :
      content.state === "available" ? <GitRevisionSource file={gitComparisonFile(root, path)} text={content.text} /> :
      <p className="git-file-feedback">{t(content.state === "missing" ? "File absent at this revision." :
        content.state === "binary" ? "This revision contains binary data." : "This file revision exceeds the preview limit.")}</p>}
  </>;
}

function Blame({ target, shortcuts, menuShortcut, backShortcut }: {
  target: Extract<GitInspectionTarget, { kind: "blame" }>; shortcuts: ComparisonShortcuts;
  menuShortcut: readonly string[]; backShortcut: readonly string[];
}) {
  const { root, path, revision } = target;
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  function launch(request: Promise<void>) {
    setNotice(undefined);
    void request.catch(() => setNotice({ text: t("Could not open this Git viewer."), error: true }));
  }
  function copy(value: string, message: string) {
    void api.copyText(value).then(() => setNotice({ text: t(message) }),
      () => setNotice({ text: t("Could not copy to the clipboard."), error: true }));
  }
  const inspect: InspectCommit = {
    shortcuts,
    actions: (commit) => [{ label: "Copy commit hash", icon: Copy, run: () => copy(commit.hash, "Commit hash copied.") }],
    openPath: ({ path, tip, mode }) => launch(openGitInspection(mode === "blame" ? { kind: "blame", root, path, revision: tip } :
      { kind: "paneRead", root, path, file: { source: { kind: "local", directory: root }, action: "history", root, path, head: tip } })),
    openDiff: (diff) => launch(api.openGitDiffWindow(gitDiffTitle(diff.path, diff.commit), diff)),
    copy,
  };
  return <GitActionMenuProvider shortcut={menuShortcut} revision={0}>
    {notice && <p className="git-file-feedback" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    <GitBlameViewer root={root} path={path} revision={revision} backShortcut={backShortcut}
      renderDetails={(line) => <ChangeDetails key={line.hash} root={root} highlight={line.path}
        commit={{ hash: line.hash, shortHash: line.hash.slice(0, 12), author: line.author, subject: "", date: "" }} inspect={inspect} />} />
  </GitActionMenuProvider>;
}

export function GitInspectionWindow({ target, shortcuts, menuShortcut, backShortcut }: {
  target: GitInspectionTarget; shortcuts: ComparisonShortcuts;
  menuShortcut: readonly string[]; backShortcut: readonly string[];
}) {
  const text = target.kind === "blame" || target.kind === "revision";
  return <main className="git-inspection-window" data-font-zoom={text ? "viewer" : "compare"} data-help-topic={text ? "viewer" : "gitView"}>
    {target.kind === "blame" ? <Blame target={target} shortcuts={shortcuts} menuShortcut={menuShortcut} backShortcut={backShortcut} /> :
      target.kind === "revision" ? <RevisionText target={target} /> : target.kind === "compareRevision" ?
        <HistoricalComparison target={target} shortcuts={shortcuts} /> : <GitPaneInspection target={target.file} shortcuts={shortcuts} />}
  </main>;
}
