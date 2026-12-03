import type { NamedFile } from "./api";
import CodeSurface from "./CodeSurface";

export default function QuickViewSource({ file, text }: { file: NamedFile; text: string }) {
  return <div className="quick-view-source" data-text-surface="viewer">
    <CodeSurface file={file} value={text} editing={false} locked active={false} showLineNumbers={false} onChange={() => {}} />
  </div>;
}
