import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "./Button";
import { api, describeError, retiredKSwitcherLan } from "./api";
import { Dialog } from "./Dialog";
import { DialogIconButton } from "./DialogActions";
import { PathField } from "./PathField";
import { HistoryField } from "./HistoryField";
import { folderGroups, folderShortcutKey, normalizeFolderPath, sameFolderShortcut, type FolderGroup, type FolderShortcut, type FolderShortcuts } from "./folderShortcuts";
import { countText, t } from "./i18n";
import { bindingMatches, eventShortcut, showShortcut, type Bindings } from "./preferences";

type Picker = { kind: "picker"; group: FolderGroup; selection: number };

export type FolderShortcutScreen =
  | { kind: "groups" }
  | Picker
  | { kind: "edit"; group: FolderGroup; entry: FolderShortcut; index?: number; returnTo?: Picker };

interface Props {
  screen: FolderShortcutScreen;
  shortcuts: FolderShortcuts;
  currentFolder?: FolderShortcut;
  bindings: Bindings;
  onScreen: (screen: FolderShortcutScreen) => void;
  onSave: (shortcuts: FolderShortcuts) => void;
  onAssigned: (group: FolderGroup) => void;
  onOpen: (entry: FolderShortcut) => void;
  onClose: () => void;
}

export function FolderShortcutsDialog(props: Props) {
  const { screen, shortcuts, onScreen, onSave, onAssigned, onClose } = props;
  if (screen.kind === "groups") {
    return <Dialog title={t("Folder shortcuts")} onClose={onClose} dismissOnOutside>
      <div className="dialog-body command-menu">
        {shortcuts.every((group) => !group.length) && <p>{t("No folder shortcuts saved.")}</p>}
        {folderGroups.map((group, index) =>
          <Button key={group} type="button" data-initial-focus={index === 0 ? true : undefined}
            onClick={() => onScreen({ kind: "picker", group, selection: 0 })}>
            <span>{t("Group {0}", group)}</span><span>{countText(shortcuts[group].length, "folder")}</span>
          </Button>)}
      </div>
      <footer className="dialog-footer"><Button type="button" onClick={onClose}>{t("Close")}</Button></footer>
    </Dialog>;
  }
  if (screen.kind === "edit") {
    const cancel = () => screen.returnTo ? onScreen(screen.returnTo) : onClose();
    return <FolderShortcutEditor group={screen.group} entry={screen.entry}
      onClose={cancel} onSubmit={(entry) => {
        const group = shortcuts[screen.group];
        if (group.some((existing, index) => index !== screen.index && sameFolderShortcut(existing, entry))) {
          return t("This folder is already assigned to this group.");
        }
        const index = screen.index ?? group.length;
        const updated = group.slice();
        updated[index] = entry;
        try {
          onSave(shortcuts.map((entries, digit) => digit === screen.group ? updated : entries));
        } catch {
          return t("Could not save folder shortcuts.");
        }
        onAssigned(screen.group);
        if (screen.returnTo) onScreen({ ...screen.returnTo, selection: index });
        else onClose();
      }} />;
  }
  return <FolderShortcutPicker {...props} screen={screen} />;
}

function FolderShortcutEditor({ group, entry, onSubmit, onClose }: {
  group: FolderGroup;
  entry: FolderShortcut;
  onSubmit: (entry: FolderShortcut) => string | void;
  onClose: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(entry.title);
  const [path, setPath] = useState(entry.path);
  const [error, setError] = useState("");
  const host = entry.remote?.name ?? entry.peer?.name;
  const pathLabel = host ? t("Path on {0}", host) : t("Path");

  function save(event: FormEvent) {
    event.preventDefault();
    const normalized = entry.location ? entry.path : normalizeFolderPath(path, !!entry.peer, !!entry.remote);
    if (!normalized) {
      setError(t("Enter an absolute folder path on the original computer."));
      return;
    }
    setError(onSubmit({ ...entry, path: normalized, title: title.trim() }) ?? "");
  }

  return <Dialog title={t("Folder shortcuts")} onClose={onClose}>
    <form className="dialog-form" onSubmit={save}>
      <div className="dialog-body folder-shortcut-editor">
        <strong>{t("Group {0}", group)}</strong>
        <label className="field">{t("Title (optional)")}
          <HistoryField historyKey="folder-shortcut-title" aria-label={t("Title (optional)")} type="text" data-initial-focus
            maxLength={255} value={title} onValueChange={setTitle} />
        </label>
        <label className="field" htmlFor={id}>{pathLabel}</label>
        {entry.location ? <input id={id} value={path} readOnly /> : entry.remote ? <HistoryField id={id} historyKey={"folder-shortcut-path." + entry.remote.id}
          spellCheck={false} value={path} onValueChange={setPath} required /> :
          <PathField id={id} historyKey="folder-shortcut-path" label={pathLabel}
            value={path} onChange={setPath} browse="folder" required />}
        {error && <p className="dialog-error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-footer">
        <Button className="secondary" type="button" onClick={onClose}>{t("Cancel")}</Button>
        <Button type="submit" className="primary">{t("Save")}</Button>
      </footer>
    </form>
  </Dialog>;
}

function FolderShortcutPicker({ screen, shortcuts, currentFolder, bindings, onScreen, onSave, onOpen, onClose }: Props & { screen: Picker }) {
  const { group } = screen;
  const entries = shortcuts[group];
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const term = query.toLocaleLowerCase();
  const rows = entries.map((entry, index) => {
    const host = entry.remote?.name ?? entry.peer?.name;
    return { entry, index, path: host ? `${host} · ${entry.path}` : entry.path };
  }).filter(({ entry, path }) => entry.title.toLocaleLowerCase().includes(term) || path.toLocaleLowerCase().includes(term));
  const position = Math.max(0, rows.findIndex(({ index }) => index === screen.selection));
  const selected = rows[position];
  const searching = query.length > 0;
  const select = (index: number) => { setError(""); onScreen({ ...screen, selection: index }); };

  function open(entry: FolderShortcut) {
    if (entry.peer) setError(t(retiredKSwitcherLan));
    else onOpen(entry);
  }

  useLayoutEffect(() => {
    if (selected) document.getElementById(`${id}-${selected.index}`)?.scrollIntoView({ block: "nearest" });
  }, [id, query, selected?.index]);

  useLayoutEffect(() => {
    if (searching) search.current?.focus({ preventScroll: true });
  }, [searching]);

  function clearSearch() {
    setQuery("");
    list.current?.focus({ preventScroll: true });
  }

  async function pasteSearch(listbox: HTMLDivElement) {
    const stillFocused = () => list.current === listbox && listbox.ownerDocument.activeElement === listbox;
    try {
      const text = (await api.clipboardText()).replace(/[\r\n]/g, "");
      if (!text.trim() || !stillFocused()) return;
      setError("");
      setQuery(text);
      search.current?.focus({ preventScroll: true });
    } catch (error) {
      if (stillFocused()) setError(t(describeError(error)));
    }
  }

  function save(updated: FolderShortcut[], next: number) {
    try {
      onSave(shortcuts.map((entries, digit) => digit === group ? updated : entries));
      setError("");
      if (!updated.length) onClose();
      else {
        select(next);
        list.current?.focus({ preventScroll: true });
      }
    } catch {
      setError(t("Could not save folder shortcuts."));
    }
  }

  function move(offset: number) {
    const neighbor = rows[position + offset];
    if (!selected || !neighbor) return;
    const updated = entries.slice();
    updated[selected.index] = neighbor.entry;
    updated[neighbor.index] = selected.entry;
    save(updated, neighbor.index);
  }

  const actions = [
    { command: "pickerAddFolder", label: "Add", icon: Plus, disabled: !currentFolder, run: () => {
      if (currentFolder) onScreen({ kind: "edit", group, entry: currentFolder, returnTo: screen });
    } },
    { command: "pickerEditFolder", label: "Edit", icon: Pencil, disabled: !selected || !!selected.entry.peer, run: () => {
      if (selected) onScreen({ kind: "edit", group, entry: selected.entry, index: selected.index, returnTo: screen });
    } },
    { command: "pickerRemoveFolder", label: "Remove", icon: Trash2, disabled: !selected, run: () => {
      if (!selected) return;
      const updated = entries.filter((_, index) => index !== selected.index);
      const next = rows[position + 1]?.index ?? rows[position - 1]?.index ?? selected.index;
      save(updated, Math.min(next > selected.index ? next - 1 : next, updated.length - 1));
    } },
    { command: "pickerFolderUp", label: "Move up", icon: ArrowUp, disabled: !rows[position - 1], run: () => move(-1) },
    { command: "pickerFolderDown", label: "Move down", icon: ArrowDown, disabled: !rows[position + 1], run: () => move(1) },
  ] as const;

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const fromSearch = event.target === search.current;
    const listbox = list.current;
    const fromList = listbox !== null && event.target === listbox;
    if (searching && event.key === "Escape") {
      event.preventDefault();
      clearSearch();
      return;
    }
    const shortcut = eventShortcut(event);
    const action = !fromSearch && actions.find(({ command }) => bindingMatches(bindings[command], shortcut));
    if (fromList && bindingMatches(bindings.pickerPasteSearch, shortcut)) {
      event.preventDefault();
      if (entries.length && !event.repeat) void pasteSearch(listbox);
    } else if (action) {
      event.preventDefault();
      if (!action.disabled && !event.repeat) action.run();
    } else if (!fromList && !fromSearch) return;
    else if (shortcut === "Enter") {
      event.preventDefault();
      if (selected) open(selected.entry);
    } else if (shortcut === "ArrowUp" || shortcut === "ArrowDown" || fromList && (shortcut === "Home" || shortcut === "End")) {
      event.preventDefault();
      const next = shortcut === "Home" ? 0 : shortcut === "End" ? rows.length - 1 :
        Math.max(0, Math.min(rows.length - 1, position + (shortcut === "ArrowDown" ? 1 : -1)));
      if (rows[next]) select(rows[next].index);
    } else if (fromList && entries.length && !event.ctrlKey && !event.metaKey && !event.altKey && /^[\p{L}\p{N}]$/u.test(event.key)) {
      event.preventDefault();
      setQuery(query + event.key);
      search.current?.focus({ preventScroll: true });
    }
  }

  return <Dialog title={t("Folder shortcuts")} onClose={onClose} dismissOnOutside resizeKey="folder-shortcut-group">
    <div className="dialog-body folder-shortcut-picker" onKeyDown={navigate}>
      <div className="folder-shortcut-picker-heading">
        <strong>{t("Group {0}", group)}</strong>
        {searching && <div className="folder-shortcut-search">
          <Search size={15} aria-hidden="true" />
          <input ref={search} type="search" value={query} placeholder={t("Search shortcuts")} aria-label={t("Search shortcuts")}
            aria-controls={id} spellCheck={false} autoComplete="off" onChange={(event) => {
              if (event.target.value) { setError(""); setQuery(event.target.value); }
              else clearSearch();
            }} />
        </div>}
      </div>
      <div ref={list} className="folder-shortcut-list" role="listbox" tabIndex={0} data-initial-focus
        id={id} aria-label={t("Folder shortcuts in group {0}", group)} aria-activedescendant={selected ? `${id}-${selected.index}` : undefined}>
        {searching && !rows.length && <p role="status" className="folder-shortcut-search-empty">{t("No matching shortcuts.")}</p>}
        {rows.map(({ entry, index, path }, visibleIndex) => {
          const key = folderShortcutKey(entry);
          return <div key={key} id={`${id}-${index}`} role="option"
            className="folder-shortcut-row" aria-selected={index === selected?.index} data-tooltip={path}
            data-alternate-row={visibleIndex % 2 ? true : undefined}
            onClick={() => { select(index); list.current?.focus({ preventScroll: true }); }}
            onDoubleClick={() => open(entry)}>
            <span>{entry.title || path}</span>
            {entry.title && <small>{path}</small>}
            {entry.peer && <small>{t("KSwitcher LAN (retired)")}</small>}
          </div>;
        })}
      </div>
      <div className="dialog-action-strip dialog-actions-end">
        {[actions.slice(0, 3), actions.slice(3)].map((group, index) => <div className="dialog-action-group" key={index}>
          {group.map(({ label, command, icon: Icon, disabled, run }) => <DialogIconButton key={command}
            label={t(label)} disabled={disabled} shortcut={showShortcut(bindings[command][0])} onClick={run}><Icon /></DialogIconButton>)}
        </div>)}
      </div>
      {error && <p role="alert" className="dialog-error">{error}</p>}
    </div>
  </Dialog>;
}
