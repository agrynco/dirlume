import { useEffect, useState, type FormEvent } from "react";
import { api, describeError, type ConnectionSource, type SavedConnection } from "./api";
import { Button } from "./Button";
import type { ConnectionDraft } from "./ConnectionProtocol";
import { Dialog } from "./Dialog";
import { FtpProfileDialog } from "./FtpDialog";
import { HistoryField } from "./HistoryField";
import { errorText, t } from "./i18n";
import { Message } from "./Message";
import type { Bindings } from "./preferences";
import { removeSavedConnection, saveServerConnection, saveSmbLocation } from "./savedConnections";
import { SshProfileDialog } from "./SshDialog";

export const connectionCommands = {
  netbox: ["addNetBoxProfile", "editNetBoxProfile"],
  smb: ["addSmbProfile", "editSmbProfile"],
  remote: ["addRemoteProfile", "editRemoteProfile"],
  googleDrive: ["addGoogleDriveProfile", "editGoogleDriveProfile"],
} as const;

export function SavedConnectionDialog({ source, profile, bindings, onSaved, onClose }: {
  source: ConnectionSource;
  profile?: SavedConnection;
  bindings: Bindings;
  onSaved: (kind: SavedConnection["kind"], id: string) => void;
  onClose: () => void;
}) {
  const [selection, setSelection] = useState<{ kind: "ftp" | "ssh"; draft?: ConnectionDraft }>({ kind: "ssh" });
  const [codePage, setCodePage] = useState<number | null>(null);
  const kind = profile?.kind ?? selection.kind;
  useEffect(() => {
    if (source !== "netbox" || kind !== "ftp") return;
    let mounted = true;
    void api.ftpWindowsCodePage().then((page) => { if (mounted) setCodePage(page); }).catch(() => {});
    return () => { mounted = false; };
  }, [source, kind]);

  if (source === "netbox") {
    const changeProtocol = !profile;
    return kind === "ftp" ? (
      <FtpProfileDialog profile={profile?.kind === "ftp" ? profile : null} draft={selection.draft} windowsCodePage={codePage}
        bindings={bindings}
        onClose={onClose} onSave={async (input) => onSaved("ftp", await api.saveFtpProfile(input))}
        onUseSftp={changeProtocol ? (draft) => setSelection({ kind: "ssh", draft: { ...draft, port: draft.portEdited ? draft.port : "22" } }) : undefined} />
    ) : (
      <SshProfileDialog profile={profile?.kind === "ssh" ? profile : null} draft={selection.draft}
        bindings={bindings}
        onClose={onClose} onSave={async (input) => onSaved("ssh", (await api.saveSshProfile(input)).id)}
        onUseFtp={changeProtocol ? (draft) => setSelection({ kind: "ftp", draft: { ...draft, port: draft.portEdited ? draft.port : "21" } }) : undefined} />
    );
  }
  if (source === "googleDrive") return null;
  return <LocationConnectionDialog source={source} profile={profile} onSaved={onSaved} onClose={onClose} />;
}

function LocationConnectionDialog({ source, profile, onSaved, onClose }: {
  source: "smb" | "remote";
  profile?: SavedConnection;
  onSaved: (kind: SavedConnection["kind"], id: string) => void;
  onClose: () => void;
}) {
  const smb = profile?.kind === "smb" ? profile : undefined;
  const remote = profile?.kind === "server" ? profile : undefined;
  const [label, setLabel] = useState(profile?.label ?? "");
  const [value, setValue] = useState(smb?.path ?? "");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    const name = label.trim();
    if (working || !name) return;
    setError("");
    setWorking(true);
    try {
      if (source === "smb") onSaved("smb", saveSmbLocation(name, value, smb));
      else onSaved("server", await saveServerConnection(name, value.trim(), remote));
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setWorking(false);
    }
  }

  const title = source === "smb" ? (profile ? "Edit SMB connection" : "Add SMB connection") :
    profile ? "Edit Dirlume server" : "Add Dirlume server";
  return <Dialog title={t(title)} onClose={() => { if (!working) onClose(); }}>
    <form className="dialog-form" onSubmit={(event) => { void save(event); }} autoComplete="off">
      <div className="dialog-body ftp-fields" inert={working}>
        <label className="field">{t("Connection name")}
          <input data-initial-focus required value={label} onChange={(event) => setLabel(event.target.value)} />
        </label>
        {source === "smb" ? <label className="field">{t("SMB server or share")}
          <HistoryField historyKey="smb-share" required value={value} onValueChange={setValue} />
        </label> : <label className="field">{t("Server invitation")}
          <input type="password" autoComplete="off" spellCheck={false} value={value} required={!remote}
            placeholder={t(remote ? "Keep saved invitation" : "Paste the invitation from the remote machine")}
            onChange={(event) => setValue(event.target.value)} />
        </label>}
        {error && <p className="dialog-error" role="alert">{errorText(error)}</p>}
      </div>
      <footer className="dialog-footer">
        <Button className="secondary" type="button" disabled={working} onClick={onClose}>{t("Cancel")}</Button>
        <Button type="submit" className="primary" disabled={working || !label.trim()}>
          {t(working ? "Saving…" : "Save connection")}</Button>
      </footer>
    </form>
  </Dialog>;
}

export function RemoveConnectionDialog({ profile, onRemoved, onClose }: {
  profile: SavedConnection; onRemoved: () => void; onClose: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      await removeSavedConnection(profile);
      onRemoved();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setWorking(false);
    }
  }
  return <Dialog title={t("Remove connection")} tone="warning" onClose={() => { if (!working) onClose(); }}>
    <div className="dialog-body">
      <p><Message text="Remove the saved connection {0}?"><strong>{profile.label}</strong></Message></p>
      {error && <p className="dialog-error" role="alert">{errorText(error)}</p>}
    </div>
    <footer className="dialog-footer">
      <Button className="secondary" type="button" data-initial-focus disabled={working} onClick={onClose}>{t("Cancel")}</Button>
      <Button type="button" className="alert-confirm" disabled={working} onClick={() => { void remove(); }}>{t("Remove connection")}</Button>
    </footer>
  </Dialog>;
}
