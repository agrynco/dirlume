import { useEffect, useState, type FormEvent } from "react";
import { api, describeError, retiredKSwitcherLan, type ComputerSharing, type LanGroupStatus, type SavedConnection } from "./api";
import { Button } from "./Button";
import { errorText, t } from "./i18n";
import { RemoveConnectionDialog, SavedConnectionDialog } from "./SavedConnectionDialog";
import { LanPairingSettings } from "./LanPairing";
import { readRemoteProfiles, saveServerConnection } from "./savedConnections";
import type { Bindings } from "./preferences";

export function ComputersSettings({ bindings }: { bindings: Bindings }) {
  const [name, setName] = useState("");
  const [computers, setComputers] = useState(readRemoteProfiles);
  const [removing, setRemoving] = useState<SavedConnection | null>(null);
  const [editing, setEditing] = useState<{ profile?: SavedConnection } | null>(null);
  const [activeSharing, setActiveSharing] = useState<ComputerSharing | null>(null);
  const [pairCode, setPairCode] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [group, setGroup] = useState<LanGroupStatus | null>(null);
  const [groupCode, setGroupCode] = useState("");
  const [groupCopied, setGroupCopied] = useState(false);
  const [groupError, setGroupError] = useState("");
  const [groupPeers, setGroupPeers] = useState<Awaited<ReturnType<typeof api.lanGroupPeers>>>([]);

  useEffect(() => {
    let current = true;
    void api.computerName().then((name) => { if (current) setName(name ?? ""); }).catch(() => {});
    void api.lanGroupStatus().then((status) => { if (current) setGroup(status); })
      .catch((failure: unknown) => {
        if (current) {
          setGroupError(describeError(failure));
          setGroup({ active: false, remembered: false, writable: false, storageError: null });
        }
      });
    void api.activeComputerSharing().then((sharing) => { if (current) setActiveSharing(sharing); })
      .catch((error: unknown) => { if (current) setError(describeError(error)); });
    const refresh = () => setComputers(readRemoteProfiles());
    window.addEventListener("storage", refresh);
    return () => {
      current = false;
      window.removeEventListener("storage", refresh);
    };
  }, []);

  const groupActive = group?.active ?? false;
  const groupRestoring = !!group?.remembered && !group.active && !group.storageError;
  useEffect(() => {
    if (!groupRestoring || working) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const status = await api.lanGroupStatus();
        if (current) setGroup(status);
      } finally {
        if (current) timer = setTimeout(() => void refresh().catch(() => {}), 2_000);
      }
    }
    timer = setTimeout(() => void refresh().catch(() => {}), 2_000);
    return () => { current = false; clearTimeout(timer); };
  }, [groupRestoring, working]);

  useEffect(() => {
    if (!groupActive) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const peers = await api.lanGroupPeers();
        if (current) setGroupPeers(peers ?? []);
      } finally {
        if (current) timer = setTimeout(() => void refresh().catch(() => {}), 2_000);
      }
    }
    void refresh().catch(() => {});
    return () => { current = false; clearTimeout(timer); };
  }, [groupActive]);

  async function runPairing(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    try {
      await action();
    } catch (error) {
      setError(describeError(error));
    } finally {
      setWorking(false);
    }
  }

  function addComputer(event: FormEvent) {
    event.preventDefault();
    void runPairing(async () => {
      const code = pairCode.trim();
      const remoteName = await api.verifyComputerPairing(code);
      await saveServerConnection(remoteName, code, undefined, true);
      setComputers(readRemoteProfiles());
      setPairCode("");
    });
  }

  async function runGroup(action: () => Promise<void>) {
    setWorking(true);
    setGroupError("");
    setGroupCopied(false);
    try { await action(); }
    catch (failure) { setGroupError(describeError(failure)); }
    finally { setWorking(false); }
  }

  function startGroup(code?: string) {
    void runGroup(async () => {
      setGroup(await api.startLanGroup(code));
      setGroupCode("");
    });
  }

  function leaveGroup() {
    void runGroup(async () => {
      setGroup(await api.leaveLanGroup());
      setGroupPeers([]);
    });
  }

  const servers = computers.filter((computer) => computer.kind === "server");
  const retired = computers.filter((computer) => computer.kind === "kswitcher");
  return <div className="dialog-body settings-general">
    {name && <div className="setting"><span>{t("This computer")}</span><strong>{name}</strong></div>}
    <LanPairingSettings />
    <fieldset disabled={working || !group}>
      <legend>{t("Dirlume LAN group")}</legend>
      {groupActive ? <>
        <p role="status">{t("Your drives are shared with this group while Dirlume is running.")}</p>
        {!group?.remembered && <p>{t("Join the group again after restarting Dirlume.")}</p>}
        <label className="field-checkbox">
          <input type="checkbox" checked={group?.writable} onChange={(event) => {
            const writable = event.target.checked;
            void runGroup(async () => {
              await api.setLanGroupWritable(writable);
              setGroup((status) => status && { ...status, writable });
            });
          }} />
          {t("Allow group members to change files and folders")}
        </label>
        <div className="dialog-actions">
          <Button type="button" onClick={() => void runGroup(async () => {
            await api.copyLanGroupCode();
            setGroupCopied(true);
          })}>{t("Copy group code")}</Button>
          <Button type="button" onClick={leaveGroup}>{t("Leave group")}</Button>
        </div>
        {groupCopied && <p role="status">{t("Group code copied. Paste the same code on each computer.")}</p>}
        {groupPeers.length ? <ul className="computer-settings-list" aria-label={t("Group members")}>
          {groupPeers.map((peer) => <li key={peer.id}><span>{peer.name}</span>
            {!peer.online && <span>{t("Offline")}</span>}</li>)}
        </ul> : <p role="status">{t("Waiting for group members…")}</p>}
      </> : group?.remembered ? <>
        {groupRestoring && <p role="status">{t("Waiting for the local network to reconnect to your group…")}</p>}
        <div className="dialog-actions">
          <Button type="button" onClick={leaveGroup}>{t("Leave group")}</Button>
        </div>
      </> : <>
        <p>{t("Create a group on one computer and join it with the same code on the others. Members can browse and download from each other's drives.")}</p>
        <div className="dialog-actions">
          <Button type="button" onClick={() => startGroup()}>{t("Create group")}</Button>
        </div>
        <form onSubmit={(event) => { event.preventDefault(); if (groupCode.trim()) startGroup(groupCode.trim()); }}>
          <label className="field">{t("Group code")}
            <input type="password" autoComplete="off" spellCheck={false} value={groupCode}
              onChange={(event) => setGroupCode(event.target.value)} required />
          </label>
          <Button type="submit" disabled={!groupCode.trim()}>{t("Join group")}</Button>
        </form>
      </>}
      {groupError && <p role="alert" className="dialog-error">{errorText(groupError)}</p>}
      {group?.storageError && <p role="alert" className="dialog-error">{errorText(group.storageError)}</p>}
    </fieldset>
    <fieldset>
      <legend>{t("Saved servers")}</legend>
      <div className="dialog-actions">
        <Button onClick={() => setEditing({})}>{t("Add Dirlume server")}</Button>
      </div>
      {servers.length === 0 ? <p>{t("No saved servers.")}</p> :
        <ul className="computer-settings-list">
          {servers.map((computer) => <li key={computer.id}>
            <span>{computer.label}</span>
            <div className="saved-computer-actions">
              <Button type="button" aria-label={t("Edit {0}", computer.label)}
                onClick={() => setEditing({ profile: computer })}>{t("Edit")}</Button>
              <Button type="button" aria-label={t(computer.lan ? "Forget {0}" : "Remove {0}", computer.label)}
                onClick={() => setRemoving(computer)}>{t(computer.lan ? "Forget computer" : "Remove")}</Button>
            </div>
          </li>)}
        </ul>}
    </fieldset>
    {retired.length > 0 && <fieldset>
      <legend>{t("KSwitcher LAN (retired)")}</legend>
      <p>{t(retiredKSwitcherLan)}</p>
      <ul className="computer-settings-list">
        {retired.map((computer) => <li key={computer.id}>
          <span>{computer.label}</span>
          <Button type="button" aria-label={t("Remove {0}", computer.label)} onClick={() => setRemoving(computer)}>{t("Remove")}</Button>
        </li>)}
      </ul>
    </fieldset>}
    <details open={Boolean(activeSharing)}>
    <summary>{t("Legacy pairing codes")}</summary>
    <fieldset disabled={working}>
      <legend>{t("Direct connection")}</legend>
      <p>{t("Pairing lets another computer browse and download files from your local drives while Dirlume is running.")}</p>
      <div className="dialog-actions">
        {activeSharing ? <>
          <Button type="button" onClick={() => { void runPairing(async () => {
            await api.copyText(activeSharing.invitation);
            setCopied(true);
          }); }}>{t("Copy pairing code")}</Button>
          <Button type="button" onClick={() => { void runPairing(async () => {
            await api.stopComputerSharing();
            setActiveSharing(null);
            setCopied(false);
          }); }}>{t("Stop access to this computer")}</Button>
        </> : <Button type="button" onClick={() => { void runPairing(async () => {
          setActiveSharing(await api.startComputerSharing());
        }); }}>{t("Generate pairing code")}</Button>}
      </div>
      {copied && <p role="status">{t("Pairing code copied.")}</p>}
      <form onSubmit={addComputer}>
        <label className="field">{t("Pairing code")}
          <input type="password" autoComplete="off" spellCheck={false} value={pairCode}
            onChange={(event) => setPairCode(event.target.value)} required />
        </label>
        <Button type="submit" disabled={!pairCode.trim()}>{t("Pair computer")}</Button>
      </form>
      {error && <p role="alert" className="dialog-error">{errorText(error)}</p>}
    </fieldset>
    </details>
    {removing && <RemoveConnectionDialog profile={removing} onRemoved={() => {
      setComputers(readRemoteProfiles());
      setRemoving(null);
    }} onClose={() => setRemoving(null)} />}
    {editing && <SavedConnectionDialog source="remote" profile={editing.profile}
      bindings={bindings} onSaved={() => {
        setComputers(readRemoteProfiles());
        setEditing(null);
      }} onClose={() => setEditing(null)} />}
  </div>;
}
