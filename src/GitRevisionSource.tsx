import { lazy, Suspense } from "react";
import type { NamedFile } from "./api";
import { t } from "./i18n";
import { normalized } from "./textFormat";

const CodeSurface = lazy(() => import("./CodeSurface"));

export function GitRevisionSource({ file, text }: { file: NamedFile; text: string }) {
  return <div className="git-revision-text" role="region" aria-label={t("File revision text")} data-text-surface="viewer">
    <Suspense fallback={<p role="status" className="git-file-feedback">{t("Reading change…")}</p>}>
      <CodeSurface file={file} value={normalized(text)} editing={false} locked active={false} onChange={() => {}} />
    </Suspense>
  </div>;
}
