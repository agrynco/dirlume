import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { builtInThemes, schemeFits, type Scheme, type Theme } from "./appearance";
import { t } from "./i18n";

function customSchemeLabel(name: string) {
  return name.trim() || t("Custom scheme");
}

export function SchemeOptions({ schemes, mode }: { schemes: Scheme[]; mode?: "light" | "dark" }) {
  const custom = mode ? schemes.filter(({ base }) => schemeFits(base, mode)) : schemes;
  return <>
    <optgroup label={t("Built in")}>
      {Object.entries(builtInThemes).map(([value, label]) =>
        (!mode || (value !== "system" && schemeFits(value as Scheme["base"], mode))) &&
        <option key={value} value={value}>{t(label)}</option>)}
    </optgroup>
    {custom.length > 0 && <optgroup label={t("Custom")}>
      {custom.map(({ id, name }) => <option key={id} value={`custom:${id}`}>{customSchemeLabel(name)}</option>)}
    </optgroup>}
  </>;
}

export function TitlebarScheme({ schemes, activeScheme, theme, onChange }: {
  schemes: Scheme[];
  activeScheme: string | null;
  theme: Theme;
  onChange: (value: string) => void;
}) {
  const selected = schemes.find(({ id }) => id === activeScheme);
  const name = selected ? customSchemeLabel(selected.name) : t(builtInThemes[theme]);
  const label = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);

  useLayoutEffect(() => {
    const current = label.current;
    if (!current) return;
    const measure = () => setTruncated(current.scrollWidth > current.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(current);
    measure();
    return () => observer.disconnect();
  }, [name]);

  return <div className="topbar-scheme-control">
    <select className="topbar-scheme" aria-label={t("Color scheme")}
      data-tooltip={truncated ? name : undefined} data-tooltip-always={truncated ? "true" : undefined}
      value={selected ? `custom:${selected.id}` : theme} onChange={(event) => onChange(event.currentTarget.value)}>
      <SchemeOptions schemes={schemes} />
    </select>
    <span className="topbar-scheme-label" ref={label} aria-hidden="true">{name}</span>
    <ChevronDown className="topbar-scheme-chevron" aria-hidden="true" />
  </div>;
}
