import { useState } from "react";
import { describeError, extensionApi, type ExtensionChoice, type ExtensionConnection, type ExtensionSetupField } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { errorText, t } from "./i18n";

function connectionKey(choice: ExtensionChoice) {
  return "dirlume.extension-connections:" + JSON.stringify([choice.plugin, choice.source.id]);
}

function savedConnections(choice: ExtensionChoice): ExtensionConnection[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(connectionKey(choice)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((item): item is ExtensionConnection =>
      typeof item?.id === "string" && typeof item.label === "string") : [];
  } catch { return []; }
}

export default function ExtensionConnections({ choice, onClose, onOpen }: {
  choice: ExtensionChoice;
  onClose: () => void;
  onOpen: (connection: ExtensionConnection) => void;
}) {
  const [connections, setConnections] = useState(() => savedConnections(choice));
  const [fields, setFields] = useState<ExtensionSetupField[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function startSetup() {
    setPending(true);
    setError("");
    try { setFields(await extensionApi.setup(choice.plugin, choice.source.id)); }
    catch (failure) { setError(describeError(failure)); }
    finally { setPending(false); }
  }

  async function save(values: Record<string, string>) {
    setPending(true);
    setError("");
    try {
      const saved = await extensionApi.addConnection(choice.plugin, choice.source.id, values);
      const next = [...connections.filter(({ id }) => id !== saved.id), saved];
      localStorage.setItem(connectionKey(choice), JSON.stringify(next));
      setConnections(next);
      setFields(null);
      onOpen(saved);
    } catch (failure) { setError(describeError(failure)); }
    finally { setPending(false); }
  }

  return <Dialog title={choice.source.name} helpTopic="extensions" onClose={() => { if (!pending) onClose(); }}>
    <form className="dialog-form" data-extension-plugin={choice.plugin} data-extension-help={choice.source.help} onSubmit={(event) => {
      event.preventDefault();
      if (fields && !pending) void save(Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>);
    }}>
      <div className="dialog-body" aria-busy={pending}>
        {fields ? fields.map((field, index) => <label className="field" key={field.id}>
          {field.label}<input name={field.id} required={field.required} maxLength={1024} disabled={pending}
            autoComplete="off" data-initial-focus={index === 0 || undefined} type={field.secret ? "password" : "text"} />
        </label>) : connections.map((connection, index) => <Button key={connection.id} type="button" disabled={pending}
          data-initial-focus={index === 0 || undefined} onClick={() => onOpen(connection)}>{connection.label}</Button>)}
        {error && <p className="dialog-error" role="alert">{errorText(error)}</p>}
      </div>
      <footer className="dialog-footer">
        <Button type="button" disabled={pending} onClick={fields ? () => { setFields(null); setError(""); } : onClose}>
          {t(fields ? "Back" : "Close")}
        </Button>
        {fields ? <Button type="submit" className="primary" disabled={pending}>{t("Save connection")}</Button> :
          <Button type="button" className="primary" disabled={pending} data-initial-focus={!connections.length || undefined}
            onClick={() => void startSetup()}>{t("Add connection…")}</Button>}
      </footer>
    </form>
  </Dialog>;
}
