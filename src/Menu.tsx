import { Check, ChevronRight } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Button } from "./Button";

export function MenuSurface({ className, ...props }: ComponentPropsWithRef<"div">) {
  return <div role="menu" {...props} className={className ? `menu-surface ${className}` : "menu-surface"} />;
}

export function MenuEntry({ children, className, icon, checked, submenu, shortcut, ...props }:
  ComponentPropsWithRef<typeof Button> & { icon?: ReactNode; checked?: boolean; submenu?: boolean }) {
  return <Button type="button" role="menuitem" aria-checked={checked} shortcut={shortcut} {...props}
    className={className ? `menu-entry ${className}` : "menu-entry"}>
    {icon && <span className="menu-entry-icon" aria-hidden="true">{icon}</span>}
    <span className="menu-entry-label">{children}</span>
    {shortcut && <kbd className="menu-entry-shortcut" aria-hidden="true">{shortcut}</kbd>}
    {checked && <Check className="menu-entry-indicator menu-entry-check" aria-hidden="true" />}
    {submenu && <ChevronRight className="menu-entry-indicator menu-entry-arrow" aria-hidden="true" />}
  </Button>;
}
