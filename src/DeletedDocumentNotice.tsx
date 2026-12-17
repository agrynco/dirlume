import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { describeError, windowsClient, type NamedFile } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { useDocumentOwner } from "./documentOwner";
import { errorText, t } from "./i18n";
import { PathField } from "./PathField";

export function DeletedDocumentNotice({ file, busy, onSave }: {
  file: NamedFile;
  busy: boolean;
  onSave: (path: string) => Promise<void>;
}) {
  const owner = useDocumentOwner();
  const id = useId();
  const [destination, setDestination] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function openCopy() {
    if (file.place.kind !== "local") return;
    const separator = windowsClient ? "\\" : "/";
    const directory = file.place.path.endsWith(separator) ? file.place.path : file.place.path + separator;
    const suffix = file.name.lastIndexOf(".");
    const end = suffix > 0 ? suffix : file.name.length;
    setDestination(directory + file.name.slice(0, end) + "-recovered" + file.name.slice(end));
    setError("");
  }

  return <>
    <div className="pane-error">
      <span role="status">{t("This file was deleted. Save a copy to keep your edits.")}</span>
      <Button type="button" disabled={busy} onClick={openCopy}>{t("Save a copy")}</Button>
    </div>
    {destination !== undefined && createPortal(<Dialog title={t("Save a copy")} onClose={() => {
      if (!saving) setDestination(undefined);
    }}>
      <form className="dialog-form" onSubmit={(event) => {
        event.preventDefault();
        if (saving || !destination.trim()) return;
        setSaving(true);
        setError("");
        void onSave(destination.trim()).then(() => setDestination(undefined), (failure: unknown) => {
          setError(describeError(failure));
        }).finally(() => setSaving(false));
      }}>
        <div className="dialog-body">
          <PathField id={id} label={t("Save as")} value={destination} onChange={setDestination}
            browse="save" initialFocus selectOnFocus readOnly={saving} />
          {error && <p role="alert" className="dialog-error">{errorText(error)}</p>}
        </div>
        <footer className="dialog-footer">
          <Button className="secondary" type="button" disabled={saving} onClick={() => setDestination(undefined)}>{t("Cancel")}</Button>
          <Button className="primary" type="submit" disabled={saving || !destination.trim()}>
            {t(saving ? "Saving…" : "Save a copy")}
          </Button>
        </footer>
      </form>
    </Dialog>, owner.body)}
  </>;
}
