import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "./Button";
import { runCodeAnalysis, type CodeSymbol } from "./editorAnalysis";
import { t } from "./i18n";

function SymbolList({ symbols, onSelect }: { symbols: CodeSymbol[]; onSelect: (offset: number) => void }) {
  return <ul>{symbols.map(({ name, offset, children }) => <li key={offset}>
    <Button type="button" onClick={() => onSelect(offset)}>{name}</Button>
    {children.length > 0 && <SymbolList symbols={children} onSelect={onSelect} />}
  </li>)}</ul>;
}

export function EditorSymbols({ file, text, onClose, onSelect }: {
  file: string; text: string; onClose: () => void; onSelect: (offset: number) => void;
}) {
  const [response, setResponse] = useState<{ text: string; symbols: CodeSymbol[] | null }>();
  useEffect(() => {
    const request = new AbortController();
    const delay = setTimeout(() => {
      void runCodeAnalysis({ source: { path: "/" + file, text }, sources: [], root: "/", ignoreCase: false }, request.signal)
        .then(({ symbols }) => { if (!request.signal.aborted) setResponse({ text, symbols }); })
        .catch(() => { if (!request.signal.aborted) setResponse({ text, symbols: null }); });
    }, 200);
    return () => { clearTimeout(delay); request.abort(); };
  }, [file, text]);
  const current = response?.text === text ? response : undefined;
  return <aside className="editor-symbols" aria-label={t("Symbols")}>
    <header><h3 tabIndex={-1}>{t("Symbols")}</h3>
      <Button type="button" className="icon-button" aria-label={t("Close symbols")} onClick={onClose}><X aria-hidden="true" /></Button>
    </header>
    {current?.symbols?.length ? <SymbolList symbols={current.symbols} onSelect={onSelect} /> :
      <p role="status">{t(!current ? "Reading symbols…" : current.symbols === null ? "Could not read symbols." : "No symbols in this file.")}</p>}
  </aside>;
}
