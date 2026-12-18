import { useEffect, useId, useState } from "react";
import { api, describeError, type SshProfile } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { errorText, t } from "./i18n";
import { remoteScriptDirectory, type remoteScriptSource, type RemoteScriptRoute } from "./remoteScripts";

export function RemoteScriptDialog({ source, route, onRun, onClose }: {
  source: NonNullable<ReturnType<typeof remoteScriptSource>>;
  route?: RemoteScriptRoute;
  onRun: (route: RemoteScriptRoute) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [profiles, setProfiles] = useState<SshProfile[]>();
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<RemoteScriptRoute>(() => route && remoteScriptDirectory(source, route)
    ? route : { profileId: route?.profileId ?? "", sourceRoot: source.path, terminalRoot: "" });
  useEffect(() => {
    let active = true;
    void api.sshProfiles().then((saved) => { if (active) setProfiles(saved); }, (failure: unknown) => {
      if (active) setError(errorText(describeError(failure)));
    });
    return () => { active = false; };
  }, []);
  const mapped = remoteScriptDirectory(source, draft);
  const valid = profiles?.some(({ id }) => id === draft.profileId) && mapped !== null;
  return <Dialog title={t("Configure remote terminal")} onClose={onClose} helpTopic="files" contextHelp>
    <form className="dialog-form" onSubmit={(event) => {
      event.preventDefault();
      if (valid) onRun(draft);
    }}>
      <div className="dialog-body">
        <p>{t("Choose an SSH profile for the computer that hosts these files. Enter the SSH path to the same folder shown under File path root.")}</p>
        {error && <p role="alert">{error}</p>}
        {profiles?.length === 0 && <p>{t("Save an SSH profile in NetBox, then open this script again.")}</p>}
        <div className="field">
          <label htmlFor={id + "-profile"}>{t("SSH profile")}</label>
          <select id={id + "-profile"} data-initial-focus value={draft.profileId}
            onChange={(event) => setDraft({ ...draft, profileId: event.target.value })}>
            <option value="">{t("Choose an SSH profile")}</option>
            {profiles?.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={id + "-source"}>{t("File path root")}</label>
          <input id={id + "-source"} value={draft.sourceRoot}
            onChange={(event) => setDraft({ ...draft, sourceRoot: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={id + "-terminal"}>{t("SSH path root")}</label>
          <input id={id + "-terminal"} value={draft.terminalRoot} placeholder="/" required
            onChange={(event) => setDraft({ ...draft, terminalRoot: event.target.value })} />
        </div>
        {draft.terminalRoot && !mapped && <p role="status">{t("Enter absolute paths. The file path root must contain this script.")}</p>}
      </div>
      <footer className="dialog-footer">
        <Button className="secondary" type="button" onClick={onClose}>{t("Cancel")}</Button>
        <Button type="submit" className="primary" disabled={!valid}>{t("Save and run")}</Button>
      </footer>
    </form>
  </Dialog>;
}
