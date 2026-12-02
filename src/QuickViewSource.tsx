import type { ReactElement } from "react";
import type { NamedFile } from "./api";
import CodeSurface from "./CodeSurface";
import { detectLanguage } from "./syntaxCatalog";

export default function QuickViewSource({ file, text, fallback }: { file: NamedFile; text: string; fallback: ReactElement }) {
  if (!detectLanguage(file)) return fallback;
  return <div className="quick-view-source" data-text-surface="viewer">
    <CodeSurface file={file} value={text} editing={false} locked active={false} showLineNumbers={false} onChange={() => {}} />
  </div>;
}
