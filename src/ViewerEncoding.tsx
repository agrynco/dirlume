import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Check } from "lucide-react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { t } from "./i18n";

const suggestions = ["UTF-8", "UTF-16LE", "UTF-16BE", "UTF-32LE", "UTF-32BE", "ASCII",
  ...Array.from({ length: 9 }, (_, index) => `Windows-${1250 + index}`),
  ...[437, 720, 737, 775, 850, 852, 855, 856, 857, 858, 860, 861, 862, 863, 864, 865, 866, 869, 874, 922, 1046, 1124, 1125, 1129, 1133].map((page) => `CP${page}`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16].map((page) => `ISO-8859-${page}`),
  "KOI8-R", "KOI8-U", "MacRoman", "MacCyrillic", "Shift_JIS", "EUC-JP", "ISO-2022-JP", "GB2312", "GBK", "GB18030", "Big5", "EUC-KR",
];

export function ViewerEncoding({ value = "", onChange }: { value?: string; onChange: (encoding: string) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {t("Encoding")}{value && ` · ${value}`}
    </Button>
    {open && <EncodingDialog value={value} onChange={onChange} onClose={() => setOpen(false)} />}
  </>;
}

function EncodingDialog({ value, onChange, onClose }: { value: string; onChange: (encoding: string) => void; onClose: () => void }) {
  const id = useId();
  const [selection, setSelection] = useState(value);
  const [filter, setFilter] = useState("");
  const [highlight, setHighlight] = useState<number | null>(null);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const validation = useRef(0);
  const automatic = t("Automatic");
  const catalog = value && !suggestions.some((name) => name.toLowerCase() === value.toLowerCase())
    ? ["", value, ...suggestions] : ["", ...suggestions];
  const query = filter.trim().toLowerCase();
  const choices = catalog.filter((name) => (name || automatic).toLowerCase().includes(query));
  const selectedIndex = choices.findIndex((name) => name.toLowerCase() === selection.trim().toLowerCase());
  const current = highlight ?? selectedIndex;

  useLayoutEffect(() => {
    list.current?.querySelectorAll<HTMLElement>("[role=option]")[current]?.scrollIntoView({ block: "nearest" });
  }, [current, filter]);

  function change(next: string, query: string) {
    validation.current++;
    setSelection(next);
    setFilter(query);
    setHighlight(null);
    setInvalid(false);
  }

  function choose(next: string) {
    change(next, "");
    input.current?.focus({ preventScroll: true });
  }

  function close() {
    validation.current++;
    onClose();
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = selection.trim();
    const request = ++validation.current;
    const valid = !next || (await import("./decodeViewerText")).encodingExists(next);
    if (request !== validation.current) return;
    if (!valid) {
      setInvalid(true);
      input.current?.focus({ preventScroll: true });
      return;
    }
    close();
    onChange(next);
  }

  return <Dialog title={t("Encoding")} onClose={close} helpTopic="viewer" footer={<>
    <Button type="button" onClick={close}>{t("Cancel")}</Button>
    <Button type="submit" form={id} className="primary">{t("Apply")}</Button>
  </>}>
    <form id={id} className="dialog-body encoding-picker" onSubmit={apply}>
      <label className="field">{t("Text encoding")}
        <input ref={input} role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={`${id}-choices`}
          aria-activedescendant={current >= 0 ? `${id}-${current}` : undefined}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined}
          value={selection} placeholder={t("Search or enter an encoding")} maxLength={64} autoComplete="off" data-initial-focus
          onChange={(event) => change(event.target.value, event.target.value)} onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key === "Enter" && highlight !== null && choices[highlight] !== undefined) {
              event.preventDefault();
              choose(choices[highlight]);
            } else if (choices.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
              event.preventDefault();
              const next = current < 0 ? (event.key === "ArrowUp" ? choices.length - 1 : 0)
                : current + (event.key === "ArrowUp" ? -1 : 1);
              setHighlight(Math.min(choices.length - 1, Math.max(0, next)));
            }
          }} />
      </label>
      <div className="encoding-options" ref={list} id={`${id}-choices`} role="listbox" aria-label={t("Encoding")}>
        {choices.map((name, index) => <Button type="button" role="option" key={name} id={`${id}-${index}`}
          tabIndex={-1} aria-selected={index === selectedIndex} data-highlighted={index === current || undefined}
          onClick={() => choose(name)}>
          <span>{name || automatic}</span>{index === selectedIndex && <Check aria-hidden="true" />}
        </Button>)}
        {!choices.length && <p role="status">{t("No matching encodings")}</p>}
      </div>
      {invalid && <p id={`${id}-error`} className="dialog-error" role="alert">{t("Unknown text encoding.")}</p>}
    </form>
  </Dialog>;
}
