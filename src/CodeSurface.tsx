import { t } from "./i18n";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { cursorDocEnd, cursorDocStart, defaultKeymap, history, historyKeymap, redo, redoDepth, selectAll, undo, undoDepth } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting, unfoldAll } from "@codemirror/language";
import { Annotation, Compartment, EditorState, Prec, Transaction, type ChangeSet } from "@codemirror/state";
import { drawSelection, EditorView, gutter, GutterMarker, highlightActiveLine, highlightWhitespace, keymap, lineNumbers, type Command } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { NamedFile } from "./api";
import { detectLanguage, languageChoices } from "./syntaxCatalog";
import { sourceFolding } from "./syntaxFolding";
import { lineFingerprint, type LineBookmarkJump, type BookmarkResult } from "./fileBookmarks";
import { bindingMatches, defaultTextTabWidth, eventShortcut, type Bindings } from "./preferences";

type IndentationShortcuts = Pick<Bindings, "documentInsertTab" | "documentOutdent">;

const palette = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.comment, tags.docComment], class: "syntax-comment" },
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.modifier], class: "syntax-keyword" },
  { tag: [tags.string, tags.special(tags.string), tags.attributeValue, tags.regexp, tags.escape], class: "syntax-string" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], class: "syntax-number" },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.heading], class: "syntax-type" },
  { tag: [tags.propertyName, tags.attributeName, tags.function(tags.variableName), tags.standard(tags.variableName)], class: "syntax-property" },
  { tag: tags.invalid, class: "syntax-invalid" },
]));
const externalEdit = Annotation.define<boolean>();
export type SourceStatus = { line: number; column: number; canUndo: boolean; canRedo: boolean };
export type SourceActions = {
  selection: () => string;
  selectAll: () => void;
  undo: () => void;
  redo: () => void;
  goToStart: () => void;
  goToEnd: () => void;
  find: (query: string) => boolean;
  focus: () => void;
  bookmarkLine: () => { line: number; text: string } | undefined;
};
const managedCommands: Command[] = [selectAll, cursorDocStart, cursorDocEnd];

function outdentLines(view: EditorView) {
  const { state } = view;
  const { doc, selection, tabSize } = state;
  const removals: { from: number; to: number }[] = [];
  let previousLine = 0;
  for (const range of selection.ranges) {
    const first = doc.lineAt(range.from).number;
    const last = doc.lineAt(range.empty ? range.to : range.to - 1).number;
    for (let number = Math.max(first, previousLine + 1); number <= last; number++) {
      const line = doc.line(number);
      const leading = /^ *\t?/.exec(line.text)?.[0] ?? "";
      const count = Math.min(leading.length, tabSize);
      if (count) removals.push({ from: line.from, to: line.from + count });
    }
    previousLine = Math.max(previousLine, last);
  }
  if (!removals.length) return;
  const changes = state.changes(removals);
  view.dispatch({ changes, selection: selection.map(changes), scrollIntoView: true, userEvent: "delete.dedent" });
}

const lineBookmarkMarker = new class extends GutterMarker {
  elementClass = "cm-line-bookmarked";
}();

function visibleBookmarkLine(view: EditorView) {
  const { doc, selection } = view.state;
  const caret = selection.main.head;
  const viewport = view.scrollDOM.getBoundingClientRect();
  const rect = view.coordsAtPos(caret);
  if (rect && rect.top >= viewport.top && rect.bottom <= viewport.bottom) return doc.lineAt(caret);
  const block = view.lineBlockAtHeight(viewport.top - view.documentTop);
  const first = doc.lineAt(block.from);
  if (block.top + view.documentTop < viewport.top && first.number < doc.lines &&
      view.lineBlockAt(doc.line(first.number + 1).from).bottom + view.documentTop <= viewport.bottom) {
    return doc.line(first.number + 1);
  }
  return first;
}

export default function CodeSurface({ file, editing, locked, active, fontSize, readingWidth, value, onChange, indentationShortcuts,
  textTabWidth = defaultTextTabWidth, showTextWhitespace = false,
  ref, syntaxOverride = "auto", onSyntaxInfo, onSourceStatus, bookmarkLines, onBookmarkLine, bookmarkJump, onBookmarkResult,
  firstLine = 1, onEditorView, showSearchSelection = false, allowFolding = false, pageStart, partialEnd = false }: {
  file: NamedFile;
  editing: boolean;
  locked: boolean;
  active: boolean;
  fontSize?: number;
  readingWidth?: number;
  textTabWidth?: number;
  showTextWhitespace?: boolean;
  value: string;
  onChange: (text: string, changes: ChangeSet) => void;
  indentationShortcuts?: IndentationShortcuts;
  ref?: Ref<SourceActions>;
  syntaxOverride?: string;
  onSyntaxInfo?: (info: { detected: string | undefined; unavailable: boolean }) => void;
  onSourceStatus?: (status: SourceStatus) => void;
  bookmarkLines?: ReadonlySet<number>;
  onBookmarkLine?: (line: number, text: string) => void;
  bookmarkJump?: LineBookmarkJump;
  onBookmarkResult?: (result: BookmarkResult) => void;
  firstLine?: number;
  onEditorView?: (view: EditorView | null) => void;
  showSearchSelection?: boolean;
  allowFolding?: boolean;
  pageStart?: number;
  partialEnd?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const latest = useRef({ value, onChange, onSourceStatus, onBookmarkLine, onBookmarkResult, indentationShortcuts, firstLine, onEditorView });
  latest.current = { value, onChange, onSourceStatus, onBookmarkLine, onBookmarkResult, indentationShortcuts, firstLine, onEditorView };
  const languageSlot = useMemo(() => new Compartment(), []);
  const editSlot = useMemo(() => new Compartment(), []);
  const labelSlot = useMemo(() => new Compartment(), []);
  const bookmarkSlot = useMemo(() => new Compartment(), []);
  const lineNumberSlot = useMemo(() => new Compartment(), []);
  const searchSelectionSlot = useMemo(() => new Compartment(), []);
  const whitespaceSlot = useMemo(() => new Compartment(), []);
  const jumped = useRef<number | undefined>(undefined);
  const previousPageStart = useRef(pageStart);
  const fileName = file.name;
  const label = t(editing ? "Edit {0}" : "View {0}", fileName);
  const [unavailable, setUnavailable] = useState(false);
  const detected = useMemo(() => detectLanguage(file), [file]);
  const language = syntaxOverride === "auto" ? detected : languageChoices.find(({ name }) => name === syntaxOverride);
  const managed = Boolean(ref);
  useEffect(() => { onSyntaxInfo?.({ detected: detected?.name, unavailable }); }, [detected, unavailable, onSyntaxInfo]);

  useImperativeHandle(ref, () => ({
    selection: () => editor.current?.state.sliceDoc(editor.current.state.selection.main.from, editor.current.state.selection.main.to) ?? "",
    selectAll: () => { if (editor.current) { selectAll(editor.current); editor.current.focus(); } },
    undo: () => { if (editor.current) { undo(editor.current); editor.current.focus(); } },
    redo: () => { if (editor.current) { redo(editor.current); editor.current.focus(); } },
    goToStart: () => { if (editor.current) { cursorDocStart(editor.current); editor.current.focus(); } },
    goToEnd: () => { if (editor.current) { cursorDocEnd(editor.current); editor.current.focus(); } },
    find: (query) => {
      const view = editor.current;
      if (!view || !query) return false;
      const text = view.state.doc.toString();
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const expression = new RegExp(escaped, "igu");
      expression.lastIndex = view.state.selection.main.to;
      const match = expression.exec(text) ?? expression.exec(text);
      if (!match) return false;
      const head = match.index + match[0].length;
      view.dispatch({ selection: { anchor: match.index, head }, effects: EditorView.scrollIntoView(head, { y: "center" }) });
      return true;
    },
    focus: () => {
      const view = editor.current;
      if (view) (view.state.readOnly && !view.contentDOM.isContentEditable ? view.scrollDOM : view.contentDOM).focus({ preventScroll: true });
    },
    bookmarkLine: () => {
      if (!editor.current) return undefined;
      const { number: line, text } = visibleBookmarkLine(editor.current);
      return { line, text };
    },
  }), []);

  useEffect(() => {
    const parent = container.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          palette, languageSlot.of([]), editSlot.of([]), labelSlot.of([]), bookmarkSlot.of([]),
          lineNumberSlot.of(lineNumbers({ formatNumber: (line) => String(line + latest.current.firstLine - 1) })),
          searchSelectionSlot.of([]),
          whitespaceSlot.of([]), EditorView.lineWrapping,
          ...(editing ? [history(), highlightActiveLine(), keymap.of(managed ? defaultKeymap.filter(({ run }) => !run || !managedCommands.includes(run)) :
            [...defaultKeymap, ...historyKeymap]), Prec.highest(EditorView.domEventHandlers({ keydown(event, view) {
              const bindings = latest.current.indentationShortcuts;
              if (!bindings || view.state.readOnly || event.isComposing) return false;
              const shortcut = eventShortcut(event);
              if (bindingMatches(bindings.documentInsertTab, shortcut)) {
                view.dispatch(view.state.update(view.state.replaceSelection("\t"), { scrollIntoView: true, userEvent: "input.type" }));
              } else if (bindingMatches(bindings.documentOutdent, shortcut)) outdentLines(view);
              else return false;
              event.stopPropagation();
              return true;
            } }))] : []),
          EditorView.updateListener.of((update) => {
            if (editing && update.docChanged && update.transactions.some((transaction) =>
              transaction.docChanged && !transaction.annotation(externalEdit))) {
              latest.current.onChange(update.state.doc.toString(), update.changes);
            }
            if (update.selectionSet || update.docChanged) {
              const { doc, selection } = update.state;
              const line = doc.lineAt(selection.main.head);
              latest.current.onSourceStatus?.({
                line: line.number, column: selection.main.head - line.from + 1,
                canUndo: undoDepth(update.state) > 0, canRedo: redoDepth(update.state) > 0,
              });
            }
          }),
        ],
      }),
    });
    if (!editing) view.scrollDOM.tabIndex = 0;
    jumped.current = undefined;
    editor.current = view;
    latest.current.onEditorView?.(view);
    return () => { latest.current.onEditorView?.(null); editor.current = null; view.destroy(); };
  }, [editing, fileName, languageSlot, editSlot, labelSlot, bookmarkSlot, lineNumberSlot, searchSelectionSlot, whitespaceSlot, managed]);

  useEffect(() => {
    editor.current?.dispatch({ effects: lineNumberSlot.reconfigure(lineNumbers({ formatNumber: (line) => String(line + firstLine - 1) })) });
  }, [firstLine, lineNumberSlot]);

  useEffect(() => {
    editor.current?.dispatch({ effects: searchSelectionSlot.reconfigure(showSearchSelection ? drawSelection() : []) });
  }, [editing, fileName, managed, searchSelectionSlot, showSearchSelection]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    view.dispatch({ effects: [
      whitespaceSlot.reconfigure([EditorState.tabSize.of(textTabWidth), ...(showTextWhitespace ? [highlightWhitespace()] : [])]),
      view.scrollSnapshot(),
    ] });
  }, [editing, fileName, managed, whitespaceSlot, textTabWidth, showTextWhitespace]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    if (pageStart !== previousPageStart.current) {
      previousPageStart.current = pageStart;
      unfoldAll(view);
    }
    const current = view.state.doc.toString();
    if (current === value) return;

    let from = 0;
    let oldEnd = current.length;
    let newEnd = value.length;
    while (from < oldEnd && from < newEnd && current[from] === value[from]) from++;
    while (oldEnd > from && newEnd > from && current[oldEnd - 1] === value[newEnd - 1]) {
      oldEnd--;
      newEnd--;
    }
    view.dispatch({
      changes: { from, to: oldEnd, insert: value.slice(from, newEnd) },
      annotations: [externalEdit.of(true), Transaction.addToHistory.of(false)],
    });
  }, [value, pageStart]);

  useEffect(() => {
    editor.current?.dispatch({ effects: bookmarkSlot.reconfigure(bookmarkLines ? gutter({
      class: "cm-file-bookmarks", renderEmptyElements: true,
      lineMarker: (view, line) => bookmarkLines.has(view.state.doc.lineAt(line.from).number) ? lineBookmarkMarker : null,
      domEventHandlers: { mousedown: (view, line, event) => {
        if (!(event instanceof MouseEvent) || event.button !== 0) return false;
        const { number, text } = view.state.doc.lineAt(line.from);
        latest.current.onBookmarkLine?.(number, text);
        return true;
      } },
    }) : []) });
  }, [bookmarkLines, bookmarkSlot]);

  useEffect(() => {
    const view = editor.current;
    if (!active || !view || !bookmarkJump || jumped.current === bookmarkJump.request) return;
    const doc = view.state.doc;
    const line = doc.line(Math.min(doc.lines, bookmarkJump.line));
    jumped.current = bookmarkJump.request;
    view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    view.scrollDOM.focus({ preventScroll: true });
    latest.current.onBookmarkResult?.({ request: bookmarkJump.request, requested: bookmarkJump.line, shown: line.number,
      changed: line.number === bookmarkJump.line && lineFingerprint(line.text) !== bookmarkJump.fingerprint });
  }, [active, bookmarkJump, value]);

  useEffect(() => {
    editor.current?.dispatch({ effects: labelSlot.reconfigure(EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" })) });
  }, [label, labelSlot]);

  useEffect(() => {
    const readOnly = !editing || locked;
    editor.current?.dispatch({ effects: editSlot.reconfigure([
      EditorState.readOnly.of(readOnly), EditorView.editable.of(editing),
    ]) });
  }, [editing, locked, editSlot]);

  useEffect(() => {
    if (active) editor.current?.requestMeasure();
  }, [active, fontSize, readingWidth]);

  useEffect(() => {
    const view = editor.current;
    if (!active || !view) return;
    if (editing) view.focus();
    else if (document.activeElement === view.dom.closest(".text-window")) view.scrollDOM.focus({ preventScroll: true });
  }, [active, editing]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    let canceled = false;
    setUnavailable(false);
    view.dispatch({ effects: languageSlot.reconfigure([]) });
    void language?.load().then(
      (support) => {
        if (canceled) return;
        const variables = language.name === "Shell" ? syntaxHighlighting(HighlightStyle.define([
          { tag: tags.variableName, class: "syntax-property" },
        ], { scope: support.language })) : [];
        view.dispatch({ effects: languageSlot.reconfigure([
          allowFolding ? sourceFolding(support, partialEnd) : support, variables,
        ]) });
      },
      () => { if (!canceled) setUnavailable(true); },
    );
    return () => { canceled = true; };
  }, [editing, fileName, language, languageSlot, managed, allowFolding, partialEnd]);

  return <div className="code-surface" ref={container} />;
}
