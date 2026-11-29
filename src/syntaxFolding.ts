import { foldGutter, foldNodeProp, LanguageSupport, LRLanguage, syntaxTree, type Language } from "@codemirror/language";
import { t } from "./i18n";

const foldingLanguages = new Set(["javascript", "typescript", "jsx", "tsx", "html", "sql"]);

function foldMarker(open: boolean) {
  const marker = document.createElement("span");
  const label = t(open ? "Collapse code block" : "Expand code block");
  marker.className = "source-fold-marker";
  marker.textContent = open ? "▾" : "▸";
  marker.dataset.tooltip = label;
  return marker;
}

export function sourceFolding(support: LanguageSupport, partialEnd: boolean) {
  const language: Language = support.language;
  if (!(language instanceof LRLanguage) || !foldingLanguages.has(language.name)) return support;
  const guarded = language.configure({ props: [foldNodeProp.add((type) => {
    const fold = type.prop(foldNodeProp);
    if (!fold) return undefined;
    return (node, state) => {
      const end = node.lastChild;
      if (end?.type.isError || node.name === "Element" && end?.name !== "CloseTag") return null;
      if (node.name === "Statement" && end?.name !== ";") {
        const parsedEnd = syntaxTree(state).length;
        if (node.to >= parsedEnd && (partialEnd || parsedEnd < state.doc.length)) return null;
      }
      return fold(node, state);
    };
  })] });
  return [new LanguageSupport(guarded, support.support), foldGutter({ markerDOM: foldMarker })];
}
