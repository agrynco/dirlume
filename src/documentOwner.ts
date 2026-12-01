import { createContext, useContext } from "react";
import type { EditorView } from "@codemirror/view";

export const DocumentOwner = createContext<Document | null>(null);
export const documentEditors = new WeakMap<HTMLElement, EditorView>();

export function useDocumentOwner() {
  return useContext(DocumentOwner) ?? document;
}
