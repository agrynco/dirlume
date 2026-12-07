import { isTauri } from "@tauri-apps/api/core";
import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { ClipboardPaste, Copy, FileSearch, GitBranch, Scissors, Search } from "lucide-react";
import { api } from "./api";
import type { CodeNavigation } from "./editorAnalysis";
import { ContextMenuAction, FileContextMenu } from "./FileContextMenu";
import { t } from "./i18n";

export type TextMenuOptions = {
  binding: readonly string[];
  copyBinding: readonly string[];
  reportError: (message: string) => void;
  navigate?: (offset: number, navigation: CodeNavigation) => void;
};

export type TextMenuPosition = { x: number; y: number; symbol?: number };

export function DocumentTextMenu({ view, position, editing, options, onClose }: {
  view: EditorView;
  position: TextMenuPosition;
  editing: boolean;
  options: TextMenuOptions;
  onClose: () => void;
}) {
  const { doc, selection, readOnly } = view.state;
  const nativeSelection = view.dom.ownerDocument.getSelection();
  const text = !selection.main.empty ? doc.sliceString(selection.main.from, selection.main.to) :
    nativeSelection?.anchorNode && nativeSelection.focusNode && view.contentDOM.contains(nativeSelection.anchorNode) &&
    view.contentDOM.contains(nativeSelection.focusNode) ? nativeSelection.toString() : "";
  const focus = () => (editing ? view.contentDOM : view.scrollDOM).focus({ preventScroll: true });
  async function clipboard(action: "copy" | "cut" | "paste") {
    onClose();
    focus();
    try {
      const native = isTauri();
      let inserted = "";
      if (action === "paste") {
        inserted = native ? await api.clipboardText() : await navigator.clipboard.readText();
        if (!inserted) return;
      } else {
        if (!text) return;
        if (native) await api.copyText(text);
        else await navigator.clipboard.writeText(text);
      }
      if (action !== "copy" && view.dom.isConnected && view.state.doc === doc &&
          view.state.selection.eq(selection) && !view.state.readOnly) {
        view.dispatch(view.state.update(view.state.replaceSelection(inserted), {
          annotations: isolateHistory.of("full"), scrollIntoView: true,
        }));
      }
    } catch {
      options.reportError(t(action === "paste" ? "Could not read text from the clipboard." : "Could not copy to the clipboard."));
    }
  }
  const commands = [
    { label: "Go to definition", command: "definition", Icon: FileSearch },
    { label: "Go to implementation", command: "implementation", Icon: GitBranch },
    { label: "Find usages", command: "usages", Icon: Search },
  ] as const;
  return <FileContextMenu x={position.x} y={position.y} label="Text actions" helpTopic={editing ? "editor" : "viewer"}
    container={view.dom.ownerDocument.body} onClose={onClose} onReturn={focus}>
    <ContextMenuAction bindings={options.copyBinding} disabled={!text} icon={<Copy />}
      onClick={() => void clipboard("copy")}>{t("Copy")}</ContextMenuAction>
    {editing && <>
      <ContextMenuAction disabled={selection.main.empty || readOnly} icon={<Scissors />}
        onClick={() => void clipboard("cut")}>{t("Cut")}</ContextMenuAction>
      <ContextMenuAction disabled={readOnly} icon={<ClipboardPaste />}
        onClick={() => void clipboard("paste")}>{t("Paste")}</ContextMenuAction>
    </>}
    {options.navigate && position.symbol !== undefined && <>
      <div className="main-menu-separator" role="separator" />
      {commands.map(({ label, command, Icon }) => <ContextMenuAction key={command} icon={<Icon />} onClick={() => {
        onClose();
        focus();
        if (position.symbol !== undefined) options.navigate?.(position.symbol, command);
      }}>{t(label)}</ContextMenuAction>)}
    </>}
  </FileContextMenu>;
}
