import { useId, useState } from "react";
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
  const [selection, setSelection] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const catalog = useId();
  return <>
    <Button type="button" aria-haspopup="dialog" onClick={() => { setSelection(value); setInvalid(false); setOpen(true); }}>
      {t("Encoding")}{value && ` · ${value}`}
    </Button>
    {open && <Dialog title={t("Encoding")} onClose={() => setOpen(false)}>
      <form onSubmit={async (event) => {
        event.preventDefault();
        const next = selection.trim();
        if (next && !((await import("./decodeViewerText")).encodingExists(next))) { setInvalid(true); return; }
        setOpen(false);
        onChange(next);
      }}>
        <div className="dialog-body">
          <label>{t("Text encoding")}
            <input value={selection} onChange={(event) => { setSelection(event.target.value); setInvalid(false); }}
              list={catalog} placeholder={t("Automatic")} maxLength={64} data-initial-focus />
          </label>
          <datalist id={catalog}>{suggestions.map((name) => <option key={name} value={name} />)}</datalist>
          {invalid && <p className="dialog-error" role="alert">{t("Unknown text encoding.")}</p>}
        </div>
        <footer className="dialog-footer">
          <Button type="button" onClick={() => setSelection("")}>{t("Automatic")}</Button>
          <Button type="submit" className="primary">{t("Apply")}</Button>
        </footer>
      </form>
    </Dialog>}
  </>;
}
