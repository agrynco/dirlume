import { t } from "./i18n";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { cursorDocEnd, cursorDocStart, cursorMatchingBracket, defaultKeymap, history, historyKeymap, isolateHistory, redo,
  redoDepth, selectAll, selectParentSyntax, undo, undoDepth } from "@codemirror/commands";
import { bracketMatching, forceParsing, HighlightStyle, syntaxHighlighting, syntaxTree, unfoldAll } from "@codemirror/language";
import { Annotation, Compartment, EditorState, Prec, StateEffect, StateField, Transaction, type ChangeSet, type Text } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, gutter, GutterMarker, highlightActiveLine, highlightWhitespace, keymap, lineNumbers,
  MatchDecorator, ViewPlugin, type Command, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { NamedFile } from "./api";
import { detectLanguage, languageChoices } from "./syntaxCatalog";
import { sourceFolding } from "./syntaxFolding";
import { syntaxPalette } from "./syntaxPalette";
import { hasIdentifierParser, type IdentifierSpan } from "./identifierRoles";
import { requestIdentifierSpans } from "./sourceHighlight";
import { documentEditors } from "./documentOwner";
import { DocumentTextMenu, type TextMenuOptions, type TextMenuPosition } from "./DocumentTextMenu";
import { lineFingerprint, type LineBookmarkJump, type BookmarkResult } from "./fileBookmarks";
import { bindingMatches, defaultTextTabWidth, eventShortcut, type Bindings } from "./preferences";
import type { EditorFinding, EditorJump, SourceRange } from "./editorAnalysis";

type IndentationShortcuts = Pick<Bindings, "documentInsertTab" | "documentOutdent">;
type StructureCommand = "documentMatchDelimiter" | "documentExpandSelection";

const palette = syntaxHighlighting(syntaxPalette);
const externalEdit = Annotation.define<boolean>();
const changeFindings = StateEffect.define<readonly EditorFinding[]>();
const changeIdentifiers = StateEffect.define<readonly IdentifierSpan[]>();
const identifierDecorations = StateField.define({
  create: () => Decoration.none,
  update(marks, transaction) {
    const effect = transaction.effects.find((item) => item.is(changeIdentifiers));
    if (!effect?.is(changeIdentifiers)) return transaction.docChanged ? Decoration.none : marks;
    return Decoration.set(effect.value.map(({ from, to, style }) =>
      Decoration.mark({ class: `${style} identifier-semantic`, attributes: {
        style: `color: var(--document-${style}, var(--${style}))`,
      } }).range(from, to)));
  },
  provide: (field) => EditorView.decorations.from(field),
});
const diagnosticsLayer = StateField.define({
  create: () => Decoration.none,
  update(decorations, transaction) {
    const effect = transaction.effects.find((item) => item.is(changeFindings));
    if (!effect?.is(changeFindings)) return transaction.docChanged ? Decoration.none : decorations;
    const length = transaction.newDoc.length;
    return Decoration.set(length ? effect.value.map(({ from, to, severity, message }) => {
      const start = Math.max(0, Math.min(from, length - 1));
      const end = Math.min(length, Math.max(to, start + 1));
      return Decoration.mark({ class: "editor-finding", attributes: { "data-severity": severity, "data-tooltip": t(message) } }).range(start, end);
    }) : [], true);
  },
  provide: (field) => EditorView.decorations.from(field),
});
export type SourceStatus = { line: number; column: number; canUndo: boolean; canRedo: boolean };
export type SourceActions = {
  selection: () => string;
  documentText: () => string;
  applyEdit: (changes: ChangeSet) => void;
  selectAll: () => void;
  undo: () => void;
  redo: () => void;
  separateUndoGroup: () => void;
  goToStart: () => void;
  goToEnd: () => void;
  structure: (command: StructureCommand) => void;
  caret: () => number;
  reveal: (offset: number) => void;
  range: () => SourceRange | undefined;
  selectRange: (range: SourceRange) => void;
  find: (query: string) => boolean;
  focus: () => void;
  bookmarkLine: () => { line: number; text: string } | undefined;
};
const managedCommands: Command[] = [selectAll, cursorDocStart, cursorDocEnd];
const structureCommands = { documentMatchDelimiter: cursorMatchingBracket, documentExpandSelection: selectParentSyntax };

function literalSearch(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

function searchHighlights(query: string) {
  const matcher = new MatchDecorator({
    regexp: literalSearch(query),
    decoration: Decoration.mark({ class: "source-search-match" }),
    maxLength: query.length,
  });
  return ViewPlugin.fromClass(class {
    decorations;
    constructor(view: EditorView) { this.decorations = matcher.createDeco(view); }
    update(update: ViewUpdate) { this.decorations = matcher.updateDeco(update, this.decorations); }
  }, { decorations: (plugin) => plugin.decorations });
}

export function runStructureCommand(view: EditorView | null, command: StructureCommand) {
  if (!view || !forceParsing(view, view.state.selection.main.to, 30)) return;
  if (structureCommands[command](view)) view.focus();
}

export function separateUndoGroup(view: EditorView | null) {
  view?.dispatch({ annotations: isolateHistory.of("full") });
}

function revealOffset(view: EditorView, offset: number) {
  const anchor = Math.max(0, Math.min(view.state.doc.length, offset));
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
  view.focus();
}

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

const referenceTokens = /^(?:(?:Variable|Property|PrivateProperty|Type)(?:Name|Definition)|variableName(?:\.definition)?|typeName|propertyName)$/;
const usesMetaForReference = /Macintosh/.test(navigator.userAgent);
const referenceModifier = (event: MouseEvent | KeyboardEvent) => (usesMetaForReference ? event.metaKey : event.ctrlKey) &&
  !event.altKey && !event.shiftKey;

function symbolAt(view: EditorView, offset: number, side: -1 | 1 = 1) {
  const token = syntaxTree(view.state).resolveInner(offset, side);
  return referenceTokens.test(token.name) ? token.from : undefined;
}

function symbolAtPoint(view: EditorView, { x, y }: { x: number; y: number }) {
  const offset = view.posAtCoords({ x, y });
  if (offset === null) return undefined;
  for (const position of [offset, offset - 1]) {
    if (position < 0 || position >= view.state.doc.length) continue;
    const rect = view.coordsForChar(position);
    if (rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      return symbolAt(view, position);
    }
  }
}

export default function CodeSurface({ file, editing, viewingDraft = false, locked, active, focusOnActivate = true, fontSize, readingWidth, value, onChange, indentationShortcuts,
  textTabWidth = defaultTextTabWidth, showTextWhitespace = false,
  ref, syntaxOverride = "auto", onSyntaxInfo, onSourceStatus, bookmarkLines, onBookmarkLine, bookmarkJump, onBookmarkResult,
  firstLine = 1, showLineNumbers = true, wrapLines = true, onEditorView, showSearchSelection = false, searchQuery = "", allowFolding = false, pageStart, partialEnd = false,
  codeJump, textMenu, diagnostics }: {
  file: NamedFile;
  editing: boolean;
  viewingDraft?: boolean;
  locked: boolean;
  active: boolean;
  focusOnActivate?: boolean;
  fontSize?: number;
  readingWidth?: number;
  textTabWidth?: number;
  showTextWhitespace?: boolean;
  value: string;
  onChange: (text: string, changes: ChangeSet, previous: Text) => void;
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
  showLineNumbers?: boolean;
  wrapLines?: boolean;
  onEditorView?: (view: EditorView | null) => void;
  showSearchSelection?: boolean;
  searchQuery?: string;
  allowFolding?: boolean;
  pageStart?: number;
  partialEnd?: boolean;
  codeJump?: EditorJump;
  textMenu?: TextMenuOptions;
  diagnostics?: readonly EditorFinding[];
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const latest = useRef({ value, onChange, onSourceStatus, onBookmarkLine, onBookmarkResult, indentationShortcuts, firstLine, onEditorView, textMenu });
  latest.current = { value, onChange, onSourceStatus, onBookmarkLine, onBookmarkResult, indentationShortcuts, firstLine, onEditorView, textMenu };
  const [contextMenu, setContextMenu] = useState<TextMenuPosition>();
  const languageSlot = useMemo(() => new Compartment(), []);
  const editSlot = useMemo(() => new Compartment(), []);
  const labelSlot = useMemo(() => new Compartment(), []);
  const bookmarkSlot = useMemo(() => new Compartment(), []);
  const lineNumberSlot = useMemo(() => new Compartment(), []);
  const wrappingSlot = useMemo(() => new Compartment(), []);
  const searchSelectionSlot = useMemo(() => new Compartment(), []);
  const whitespaceSlot = useMemo(() => new Compartment(), []);
  const jumped = useRef<number | undefined>(undefined);
  const codeJumped = useRef<number | undefined>(undefined);
  const previousPageStart = useRef(pageStart);
  const fileName = file.name;
  const editSurface = editing && !viewingDraft;
  const label = t(editSurface ? "Edit {0}" : "View {0}", fileName);
  const [unavailable, setUnavailable] = useState(false);
  const detected = useMemo(() => detectLanguage(file), [file]);
  const language = syntaxOverride === "auto" ? detected : languageChoices.find(({ name }) => name === syntaxOverride);
  const managed = Boolean(ref);
  const configurableStructure = Boolean(indentationShortcuts);
  useEffect(() => { onSyntaxInfo?.({ detected: detected?.name, unavailable }); }, [detected, unavailable, onSyntaxInfo]);

  useImperativeHandle(ref, () => ({
    selection: () => editor.current?.state.sliceDoc(editor.current.state.selection.main.from, editor.current.state.selection.main.to) ?? "",
    documentText: () => editor.current?.state.doc.toString() ?? "",
    applyEdit: (changes) => {
      const view = editor.current;
      if (!view || view.state.readOnly || changes.empty || changes.length !== view.state.doc.length) return;
      view.dispatch({ changes, annotations: isolateHistory.of("full"), scrollIntoView: true });
    },
    selectAll: () => { if (editor.current) { selectAll(editor.current); editor.current.focus(); } },
    undo: () => { if (editor.current) { undo(editor.current); editor.current.focus(); } },
    separateUndoGroup: () => separateUndoGroup(editor.current),
    redo: () => { if (editor.current) { redo(editor.current); editor.current.focus(); } },
    goToStart: () => { if (editor.current) { cursorDocStart(editor.current); editor.current.focus(); } },
    goToEnd: () => { if (editor.current) { cursorDocEnd(editor.current); editor.current.focus(); } },
    structure: (command) => runStructureCommand(editor.current, command),
    caret: () => editor.current?.state.selection.main.head ?? 0,
    reveal: (offset) => { if (editor.current) revealOffset(editor.current, offset); },
    range: () => editor.current?.state.selection.main,
    selectRange: ({ from, to }) => {
      const view = editor.current;
      if (!view) return;
      view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
      view.focus();
    },
    find: (query) => {
      const view = editor.current;
      if (!view || !query) return false;
      const text = view.state.doc.toString();
      const expression = literalSearch(query);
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
          palette, identifierDecorations, languageSlot.of([]), editSlot.of([]), labelSlot.of([]), bookmarkSlot.of([]),
          lineNumberSlot.of(showLineNumbers ? lineNumbers({ formatNumber: (line) => String(line + latest.current.firstLine - 1) }) : []),
          searchSelectionSlot.of([]),
          whitespaceSlot.of([]), wrappingSlot.of(wrapLines ? EditorView.lineWrapping : []),
          Prec.highest(EditorView.domEventHandlers({
            mousedown(event, view) {
              const menu = latest.current.textMenu;
              if (!menu || !view.contentDOM.contains(event.target as Node)) return false;
              if (event.button === 2) return true;
              if (event.button !== 0 || !menu.navigate || !referenceModifier(event)) return false;
              const offset = symbolAtPoint(view, { x: event.clientX, y: event.clientY });
              if (offset === undefined) return false;
              menu.navigate(offset, "implementation");
              return true;
            },
            contextmenu(event, view) {
              const menu = latest.current.textMenu;
              if (!menu || !view.contentDOM.contains(event.target as Node)) return false;
              const position = { x: event.clientX, y: event.clientY };
              setContextMenu({ ...position, symbol: menu.navigate ? symbolAtPoint(view, position) : undefined });
              return true;
            },
            keydown(event, view) {
              const menu = latest.current.textMenu;
              if (!menu || event.isComposing || !bindingMatches(menu.binding, eventShortcut(event))) return false;
              const head = view.state.selection.main.head;
              const rect = view.coordsAtPos(head) ?? view.contentDOM.getBoundingClientRect();
              const symbol = menu.navigate ? symbolAt(view, head) ?? symbolAt(view, head, -1) : undefined;
              setContextMenu({ x: rect.left, y: rect.bottom, symbol });
              return true;
            },
          })),
          ...(editing ? [history(), highlightActiveLine(), diagnosticsLayer, keymap.of([
            ...defaultKeymap.filter(({ run }) => !run ||
              (!configurableStructure || run !== cursorMatchingBracket && run !== selectParentSyntax) && (!managed || !managedCommands.includes(run))),
            ...(managed ? [] : historyKeymap),
          ]), Prec.highest(EditorView.domEventHandlers({ keydown(event, view) {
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
              latest.current.onChange(update.state.doc.toString(), update.changes, update.startState.doc);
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
    jumped.current = undefined;
    codeJumped.current = undefined;
    editor.current = view;
    documentEditors.set(view.dom, view);
    latest.current.onEditorView?.(view);
    return () => {
      documentEditors.delete(view.dom);
      latest.current.onEditorView?.(null);
      editor.current = null;
      view.destroy();
    };
  }, [editing, fileName, languageSlot, editSlot, labelSlot, bookmarkSlot, lineNumberSlot, wrappingSlot, searchSelectionSlot, whitespaceSlot, managed,
    configurableStructure]);

  useEffect(() => {
    const view = editor.current;
    const owner = view?.contentDOM.ownerDocument.defaultView;
    if (!active || !view || !owner || !textMenu?.navigate) return;
    let point: { x: number; y: number } | undefined;
    let modified = false;
    let frame = 0;
    const update = () => view.contentDOM.classList.toggle("reference-pointer",
      modified && point !== undefined && symbolAtPoint(view, point) !== undefined);
    const move = (event: PointerEvent) => {
      point = { x: event.clientX, y: event.clientY };
      modified = referenceModifier(event);
      owner.cancelAnimationFrame(frame);
      frame = owner.requestAnimationFrame(update);
    };
    const leave = () => { point = undefined; update(); };
    const key = (event: KeyboardEvent) => { modified = referenceModifier(event); update(); };
    view.contentDOM.addEventListener("pointermove", move);
    view.contentDOM.addEventListener("pointerleave", leave);
    owner.addEventListener("keydown", key, true);
    owner.addEventListener("keyup", key, true);
    owner.addEventListener("blur", leave);
    return () => {
      owner.cancelAnimationFrame(frame);
      view.contentDOM.removeEventListener("pointermove", move);
      view.contentDOM.removeEventListener("pointerleave", leave);
      owner.removeEventListener("keydown", key, true);
      owner.removeEventListener("keyup", key, true);
      owner.removeEventListener("blur", leave);
      view.contentDOM.classList.remove("reference-pointer");
    };
  }, [active, editing, fileName, Boolean(textMenu?.navigate)]);

  useEffect(() => { if (!active) setContextMenu(undefined); }, [active]);

  useEffect(() => {
    editor.current?.dispatch({ effects: lineNumberSlot.reconfigure(showLineNumbers
      ? lineNumbers({ formatNumber: (line) => String(line + firstLine - 1) }) : []) });
  }, [firstLine, lineNumberSlot, showLineNumbers]);

  useEffect(() => {
    editor.current?.dispatch({ effects: wrappingSlot.reconfigure(wrapLines ? EditorView.lineWrapping : []) });
  }, [wrapLines, wrappingSlot]);

  useEffect(() => {
    editor.current?.dispatch({ effects: searchSelectionSlot.reconfigure(showSearchSelection ? [
      drawSelection(), ...(searchQuery ? [searchHighlights(searchQuery)] : []),
    ] : []) });
  }, [editing, fileName, managed, configurableStructure, searchSelectionSlot, showSearchSelection, searchQuery]);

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
    const view = editor.current;
    if (!active || !view || !codeJump || codeJumped.current === codeJump.request) return;
    codeJumped.current = codeJump.request;
    revealOffset(view, codeJump.offset);
  }, [active, codeJump, value]);

  useEffect(() => {
    const view = editor.current;
    if (view && editing) view.dispatch({ effects: changeFindings.of(diagnostics ?? []) });
  }, [editing, fileName, diagnostics, managed, configurableStructure]);

  useEffect(() => {
    editor.current?.dispatch({ effects: labelSlot.reconfigure(EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" })) });
  }, [label, labelSlot]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    view.scrollDOM.tabIndex = editSurface ? -1 : 0;
    view.dispatch({ effects: editSlot.reconfigure([
      EditorState.readOnly.of(!editSurface || locked), EditorView.editable.of(editSurface),
    ]) });
  }, [editing, editSurface, fileName, locked, editSlot]);

  useEffect(() => {
    if (active) editor.current?.requestMeasure();
  }, [active, fontSize, readingWidth]);

  useEffect(() => {
    const view = editor.current;
    if (!active || !focusOnActivate || !view) return;
    if (editSurface) view.focus();
    else if (viewingDraft || view.dom.ownerDocument.activeElement === view.dom.closest(".text-window")) view.scrollDOM.focus({ preventScroll: true });
  }, [active, editSurface, viewingDraft, focusOnActivate]);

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
          allowFolding ? sourceFolding(support, partialEnd) : support, variables, editing ? bracketMatching() : [],
        ]) });
      },
      () => { if (!canceled) setUnavailable(true); },
    );
    return () => { canceled = true; };
  }, [editing, fileName, language, languageSlot, managed, allowFolding, partialEnd]);

  useEffect(() => {
    const view = editor.current;
    const name = language?.name;
    if (!view) return;
    view.dispatch({ effects: changeIdentifiers.of([]) });
    if (!name || !hasIdentifierParser(name)) return;
    let canceled = false;
    const timer = setTimeout(() => {
      void requestIdentifierSpans(value, name).then((spans) => {
        if (!canceled && editor.current === view && view.state.doc.toString() === value)
          view.dispatch({ effects: changeIdentifiers.of(spans) });
      }).catch(() => { /* Syntax highlighting remains available without the identifier parser. */ });
    }, editing ? 120 : 0);
    return () => { canceled = true; clearTimeout(timer); };
  }, [editing, fileName, language, managed, value]);

  return <div className="code-surface" ref={container}>
    {active && textMenu && contextMenu && editor.current && <DocumentTextMenu view={editor.current} options={textMenu}
      position={contextMenu} editing={editSurface} onClose={() => setContextMenu(undefined)} />}
  </div>;
}
