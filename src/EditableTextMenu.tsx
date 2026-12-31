import { isTauri } from "@tauri-apps/api/core";
import { ClipboardPaste, Copy, Scissors, TextSelect } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api";
import { ContextMenuAction, FileContextMenu } from "./FileContextMenu";
import { t } from "./i18n";
import { reportFrontendError } from "./diagnostics";

type Field = HTMLInputElement | HTMLTextAreaElement;
type Action = "cut" | "copy" | "paste" | "all";
type Selection = { field: Field; value: string; start: number; end: number };

function textField(target: EventTarget | null): Field | null {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || target.disabled ||
      target.closest(".xterm-helper-textarea, .cm-content") || target.selectionStart === null) return null;
  return target;
}

function capture(field: Field): Selection {
  return { field, value: field.value, start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0 };
}

function allowed(selection: Selection, action: Action) {
  const { field, start, end } = selection;
  const password = field instanceof HTMLInputElement && field.type === "password";
  if (action === "all") return Boolean(field.value);
  if (action === "paste") return !field.readOnly;
  return !password && start !== end && (action === "copy" || !field.readOnly);
}

function restore({ field, start, end }: Selection) {
  if (!field.isConnected) return;
  field.focus({ preventScroll: true });
  field.setSelectionRange(start, end);
}

async function perform(selection: Selection, action: Action) {
  if (!allowed(selection, action)) return;
  const { field, value, start, end } = selection;
  restore(selection);
  if (action === "all") { field.select(); return; }
  try {
    let inserted = "";
    if (action === "paste") {
      inserted = isTauri() ? await api.clipboardText() : await navigator.clipboard.readText();
      if (!inserted) return;
    } else {
      const text = value.slice(start, end);
      if (isTauri()) await api.copyText(text);
      else await navigator.clipboard.writeText(text);
    }
    if (action === "copy" || !field.isConnected || field.readOnly || field.value !== value ||
        document.activeElement !== field || field.selectionStart !== start || field.selectionEnd !== end) return;
    if (field instanceof HTMLInputElement) inserted = inserted.replace(/[\r\n]/g, "");
    if (field.maxLength >= 0) inserted = inserted.slice(0, Math.max(0, field.maxLength - value.length + end - start));
    // Native editing preserves undo history and dispatches the input event for controlled React fields.
    document.execCommand(action === "cut" ? "delete" : "insertText", false, inserted);
  } catch (error) {
    reportFrontendError("text_field_clipboard", error);
  }
}

// Install before application shortcuts so an editing gesture never becomes a file command.
window.addEventListener("keydown", (event) => {
  const field = textField(event.target);
  if (!field || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      event.ctrlKey === event.metaKey) return;
  const actions: Record<string, Action> = { c: "copy", x: "cut", v: "paste", a: "all" };
  const action = actions[event.key.toLowerCase()] ?? actions[event.code.replace(/^Key/, "").toLowerCase()];
  if (!action) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  void perform(capture(field), action);
}, true);

export function EditableTextMenu() {
  const [menu, setMenu] = useState<(Selection & { x: number; y: number }) | null>(null);
  useEffect(() => {
    function open(event: MouseEvent) {
      const field = textField(event.target);
      if (!field) return;
      event.preventDefault();
      event.stopPropagation();
      if (document.activeElement !== field) field.focus({ preventScroll: true });
      const bounds = field.getBoundingClientRect();
      setMenu({ ...capture(field), x: event.clientX || bounds.left, y: event.clientY || bounds.bottom });
    }
    let lastPointer: Field | null = null;
    function pointer(event: PointerEvent) {
      lastPointer = event.button === 2 ? textField(event.target) : null;
      if (lastPointer) open(event);
    }
    function context(event: MouseEvent) {
      if (!textField(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.button !== 2 || lastPointer !== event.target) open(event);
      lastPointer = null;
    }
    window.addEventListener("pointerdown", pointer, true);
    window.addEventListener("contextmenu", context, true);
    return () => {
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("contextmenu", context, true);
    };
  }, []);
  if (!menu || !menu.field.isConnected) return null;
  const close = () => setMenu(null);
  const actions = [
    { action: "cut", label: "Cut", key: "X", Icon: Scissors },
    { action: "copy", label: "Copy", key: "C", Icon: Copy },
    { action: "paste", label: "Paste", key: "V", Icon: ClipboardPaste },
    { action: "all", label: "Select All", key: "A", Icon: TextSelect },
  ] as const;
  const modifier = /Mac/.test(navigator.platform) ? "Meta" : "Ctrl";
  return <FileContextMenu x={menu.x} y={menu.y} label="Text actions" helpTopic="paneAddress"
    container={menu.field.closest<HTMLElement>(".address, dialog") ?? document.body}
    onClose={close} onReturn={() => restore(menu)}>
    {actions.map(({ action, label, key, Icon }) => <ContextMenuAction key={action} icon={<Icon />}
      disabled={!allowed(menu, action)} bindings={[`${modifier}+${key}`]} onClick={() => {
        close();
        void perform(menu, action);
      }}>{t(label)}</ContextMenuAction>)}
  </FileContextMenu>;
}
