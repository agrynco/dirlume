import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MenuEntry, MenuSurface } from "./Menu";
import { helpIsOpen } from "./contextHelp";
import type { HelpTopic } from "./helpTopics";
import { t } from "./i18n";
import { showShortcuts } from "./preferences";

export function ContextMenuAction({ bindings = [], ...props }: ComponentProps<typeof MenuEntry> & {
  bindings?: readonly string[];
}) {
  const hint = showShortcuts(bindings);
  return <MenuEntry {...props} shortcut={hint} aria-keyshortcuts={bindings.join(" ") || undefined} />;
}

function menuItems(menu: HTMLDivElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>("button:enabled")]
    .filter((button) => button.closest('[role="menu"]') === menu);
}

function moveMenuFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const items = menuItems(event.currentTarget);
  const index = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
    (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
  items[next]?.focus();
}

export function FileContextMenu({ x, y, anchor, label = "File actions", helpTopic = "operations", container = document.body, className, onClose, onReturn, children }: {
  label?: string;
  helpTopic?: HelpTopic;
  container?: HTMLElement;
  className?: string;
  x: number; y: number; anchor?: HTMLElement; onClose: () => void; onReturn: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const menu = ref.current;
    const view = container.ownerDocument.defaultView;
    if (!menu || !view) return;
    const position = () => {
      const bounds = anchor?.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(bounds?.left ?? x, view.innerWidth - menu.offsetWidth - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(bounds?.bottom ?? y, view.innerHeight - menu.offsetHeight - 4))}px`;
    };
    position();
    (menuItems(menu)[0] ?? menu).focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    if (anchor) observer.observe(anchor);
    return () => observer.disconnect();
  }, [anchor, container, x, y]);

  useEffect(() => {
    const owner = container.ownerDocument;
    const view = owner.defaultView;
    if (!view) return;
    function dismiss() { close.current(); }
    const outside = (event: PointerEvent) => {
      if (!helpIsOpen(owner) && event.target instanceof view.Node && !ref.current?.contains(event.target) && !anchor?.contains(event.target)) dismiss();
    };
    view.addEventListener("pointerdown", outside);
    view.addEventListener("blur", dismiss);
    view.addEventListener("resize", dismiss);
    return () => {
      view.removeEventListener("pointerdown", outside);
      view.removeEventListener("blur", dismiss);
      view.removeEventListener("resize", dismiss);
    };
  }, [anchor, container]);

  return createPortal(<MenuSurface ref={ref} className={"file-column-menu" + (className ? " " + className : "")} tabIndex={-1} data-help-topic={helpTopic} aria-label={t(label)}
    onContextMenu={(event) => event.preventDefault()}
    onBlur={(event) => {
      if (!helpIsOpen(event.currentTarget.ownerDocument) && !event.currentTarget.contains(event.relatedTarget) && !anchor?.contains(event.relatedTarget)) onClose();
    }}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        onReturn();
        return;
      }
      moveMenuFocus(event);
    }}>{children}</MenuSurface>, container);
}

export function FileContextSubmenu({ label, icon, children }: { label: string; icon?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const submenu = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);

  useLayoutEffect(() => {
    const menu = submenu.current;
    const button = trigger.current;
    const view = menu?.ownerDocument.defaultView;
    if (!open || !menu || !button || !view) return;
    const position = () => {
      const bounds = button.getBoundingClientRect();
      const available = view.innerWidth - menu.offsetWidth - 4;
      const x = bounds.right <= available ? bounds.right - 1 : bounds.left - menu.offsetWidth + 1;
      menu.style.left = `${Math.max(4, Math.min(x, available))}px`;
      menu.style.top = `${Math.max(4, Math.min(bounds.top, view.innerHeight - menu.offsetHeight - 4))}px`;
    };
    position();
    if (focusOnOpen.current) (menuItems(menu)[0] ?? menu).focus({ preventScroll: true });
    focusOnOpen.current = false;
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    observer.observe(button);
    return () => observer.disconnect();
  }, [open]);

  function openAndFocus() {
    const menu = submenu.current;
    if (menu) (menuItems(menu)[0] ?? menu).focus({ preventScroll: true });
    else {
      focusOnOpen.current = true;
      setOpen(true);
    }
  }

  return <div role="none" data-menu-branch onPointerLeave={() => {
    if (!submenu.current?.contains(document.activeElement)) setOpen(false);
  }} onBlur={(event) => {
    if (!helpIsOpen() && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <MenuEntry ref={trigger} icon={icon} submenu aria-haspopup="menu" aria-expanded={open}
      onPointerEnter={(event) => { if (event.pointerType === "mouse") setOpen(true); }}
      onClick={openAndFocus} onKeyDown={(event) => {
        if (event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        openAndFocus();
      }}>{label}</MenuEntry>
    {open && <MenuSurface ref={submenu} className="file-column-menu file-menu-submenu" aria-label={label} tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          trigger.current?.focus({ preventScroll: true });
          setOpen(false);
        } else moveMenuFocus(event);
      }}>{children}</MenuSurface>}
  </div>;
}
