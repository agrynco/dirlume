import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";
import { Button } from "./Button";
import { helpIsOpen } from "./contextHelp";
import type { HelpTopic } from "./helpTopics";
import { t } from "./i18n";
import { showShortcuts } from "./preferences";

export function ContextMenuAction({ bindings = [], children, ...props }: ComponentProps<typeof Button> & {
  bindings?: readonly string[];
}) {
  const hint = showShortcuts(bindings);
  return <Button type="button" role="menuitem" {...props} shortcut={hint} aria-keyshortcuts={bindings.join(" ") || undefined}>
    {children}{hint && <kbd className="context-menu-shortcut" aria-hidden="true">{hint}</kbd>}
  </Button>;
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

export function FileContextMenu({ x, y, label = "File actions", helpTopic = "operations", container = document.body, className, onClose, onReturn, children }: {
  label?: string;
  helpTopic?: HelpTopic;
  container?: HTMLElement;
  className?: string;
  x: number; y: number; onClose: () => void; onReturn: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const menu = ref.current;
    const view = container.ownerDocument.defaultView;
    if (!menu || !view) return;
    const position = () => {
      menu.style.left = `${Math.max(4, Math.min(x, view.innerWidth - menu.offsetWidth - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(y, view.innerHeight - menu.offsetHeight - 4))}px`;
    };
    position();
    (menuItems(menu)[0] ?? menu).focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [container, x, y]);

  useEffect(() => {
    const owner = container.ownerDocument;
    const view = owner.defaultView;
    if (!view) return;
    function dismiss() { close.current(); }
    const outside = (event: PointerEvent) => {
      if (!helpIsOpen(owner) && event.target instanceof view.Node && !ref.current?.contains(event.target)) dismiss();
    };
    view.addEventListener("pointerdown", outside);
    view.addEventListener("blur", dismiss);
    view.addEventListener("resize", dismiss);
    return () => {
      view.removeEventListener("pointerdown", outside);
      view.removeEventListener("blur", dismiss);
      view.removeEventListener("resize", dismiss);
    };
  }, [container]);

  return createPortal(<div ref={ref} className={"file-column-menu" + (className ? " " + className : "")} role="menu" tabIndex={-1} data-help-topic={helpTopic} aria-label={t(label)}
    onContextMenu={(event) => event.preventDefault()}
    onBlur={(event) => { if (!helpIsOpen(event.currentTarget.ownerDocument) && !event.currentTarget.contains(event.relatedTarget)) onClose(); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        onReturn();
        return;
      }
      moveMenuFocus(event);
    }}>{children}</div>, container);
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

  return <div role="none" onPointerLeave={() => {
    if (!submenu.current?.contains(document.activeElement)) setOpen(false);
  }} onBlur={(event) => {
    if (!helpIsOpen() && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <Button ref={trigger} className="file-submenu-trigger" role="menuitem" aria-haspopup="menu" aria-expanded={open}
      onPointerEnter={(event) => { if (event.pointerType === "mouse") setOpen(true); }}
      onClick={openAndFocus} onKeyDown={(event) => {
        if (event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        openAndFocus();
      }}>{icon}{label}<ChevronRight aria-hidden="true" /></Button>
    {open && <div ref={submenu} className="file-column-menu file-menu-submenu" role="menu" aria-label={label} tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          trigger.current?.focus({ preventScroll: true });
          setOpen(false);
        } else moveMenuFocus(event);
      }}>{children}</div>}
  </div>;
}
