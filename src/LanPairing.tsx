import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Link2, Monitor } from "lucide-react";
import { api, describeError, type LanPairStatus, type LanPeer } from "./api";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { errorText, t } from "./i18n";

function usePairingStatus() {
  const [status, setStatus] = useState<LanPairStatus>();
  const [error, setError] = useState("");
  async function refresh() {
    try {
      const value = await api.lanPairingStatus();
      if (value?.paired && value.available) {
        setStatus(value);
        setError("");
      }
    } catch (error) {
      setError(describeError(error));
    }
  }

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const value = await api.lanPairingStatus();
        if (current && value?.paired && value.available) {
          setStatus(value);
          setError("");
        }
      } catch (error) {
        if (current) setError(describeError(error));
      } finally {
        if (current) timer = setTimeout(() => void poll(), 1_000);
      }
    }
    void poll();
    return () => { current = false; clearTimeout(timer); };
  }, []);
  return { status, error, refresh };
}

function PairDialog({ attempt, onRefresh }: {
  attempt: NonNullable<LanPairStatus["attempt"]>;
  onRefresh: () => Promise<void>;
}) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const checking = working || attempt.finishing;
  async function act(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    try {
      await action();
      await onRefresh();
    } catch (error) {
      setError(describeError(error));
    } finally {
      setWorking(false);
    }
  }
  const cancel = () => void act(() => api.cancelLanPairing(attempt.id));
  return <Dialog title={t(attempt.incoming ? "Incoming LAN pairing" : "Pair with a computer")}
    onClose={checking ? undefined : cancel} helpTopic="remote"
    footer={<Button className="secondary" data-initial-focus disabled={checking} onClick={cancel}>{t("Cancel")}</Button>}>
    <div className="dialog-body lan-pairing-dialog">
      <div className="lan-pairing-peer"><Monitor aria-hidden="true" /><strong>{attempt.peer}</strong></div>
      {attempt.finishing ? <p role="status">{t("Finishing pairing…")}</p> : attempt.incoming ? <>
        <p>{t("Select the number shown on the other computer.")}</p>
        <div className="lan-pairing-choices dialog-actions" role="group" aria-label={t("Matching number")}>
          {attempt.choices?.map((number) => <Button key={number} disabled={checking}
            onClick={() => void act(() => api.answerLanPairing(attempt.id, number))}>{number}</Button>)}
        </div>
      </> : attempt.number === null ? <p role="status">{t("Starting pairing…")}</p> : <>
        <p>{t("Choose this number on the other computer.")}</p>
        <output className="lan-pairing-number">{attempt.number}</output>
      </>}
      {error && <p role="alert" className="dialog-error">{errorText(error)}</p>}
    </div>
  </Dialog>;
}

export function IncomingLanPairing() {
  const { status, refresh } = usePairingStatus();
  const [dismissed, setDismissed] = useState("");
  const opened = useRef("");
  const attempt = status?.attempt?.incoming ? status.attempt : null;
  const notice = status?.notice?.incoming ? status.notice : null;
  const id = attempt?.id;
  useEffect(() => {
    if (!id || opened.current === id) return;
    opened.current = id;
    if (document.hasFocus()) return;
    void getCurrentWindow().setFocus().catch(() => {});
  }, [id]);
  if (attempt) return <PairDialog key={attempt.id} attempt={attempt} onRefresh={refresh} />;
  if (!notice || opened.current !== notice.id || notice.id === dismissed) return null;
  const close = () => setDismissed(notice.id);
  return <Dialog title={t(notice.error ? "Pairing ended" : "Computers paired")} onClose={close}
    footer={<Button data-initial-focus onClick={close}>{t("Close")}</Button>}>
    <div className="dialog-body">
      <p role={notice.error ? "alert" : "status"}>{notice.error ? errorText(notice.error) : t("{0} is now available under Dirlume LAN.", notice.peer)}</p>
    </div>
  </Dialog>;
}

export function LanPairingSettings() {
  const { status, error: statusError, refresh } = usePairingStatus();
  const [forgetting, setForgetting] = useState<LanPeer | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const attempt = status?.attempt?.incoming === false ? status.attempt : null;
  const notice = status?.notice?.incoming === false ? status.notice : null;
  const failure = error || status?.storageError || statusError;
  const discoveryAction = status?.storageError ? "Retry LAN pairing access"
    : status?.storageRestoreRequired ? "Restore saved LAN pairings" : "Find nearby computers";
  async function act(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (error) {
      setError(describeError(error));
    } finally {
      setWorking(false);
    }
  }
  return <fieldset>
    <legend>{t("Pair nearby computers")}</legend>
    <p>{t("Choose a computer running Dirlume and match the number on its screen. Paired computers can browse and download from each other.")}</p>
    {status?.paired.length ? <>
      <ul className="computer-settings-list lan-pairing-list" aria-label={t("Paired computers")}>
        {status.paired.map((peer) => <li key={peer.id}>
          <span className="lan-pairing-peer"><Monitor aria-hidden="true" /><strong>{peer.name}</strong><small>{t(peer.online ? "Online" : "Offline")}</small></span>
          <Button disabled={working} aria-label={t("Forget {0}", peer.name)} onClick={() => setForgetting(peer)}>{t("Forget computer")}</Button>
        </li>)}
      </ul>
      <label className="field-checkbox">
        <input type="checkbox" checked={status.writable} disabled={working}
          onChange={(event) => { const writable = event.target.checked; void act(() => api.setLanPairingWritable(writable)); }} />
        {t("Allow paired computers to change files and folders")}
      </label>
    </> : null}
    {status && !status.discoveryEnabled && <Button disabled={working}
      onClick={() => void act(discoveryAction === "Find nearby computers" ? api.startLanPairingDiscovery : api.retryLanPairingStorage)}>
      {t(discoveryAction)}
    </Button>}
    {status?.available.length ? <ul className="computer-settings-list lan-pairing-list" aria-label={t("Nearby computers")}>
      {status.available.map((peer) => <li key={peer.id}>
        <span className="lan-pairing-peer"><Monitor aria-hidden="true" /><strong>{peer.name}</strong></span>
        <Button disabled={working || !!status.attempt} aria-label={t("Connect to {0}", peer.name)}
          onClick={() => void act(() => api.beginLanPairing(peer.id))}><Link2 aria-hidden="true" />{t("Connect")}</Button>
      </li>)}
    </ul> : status?.discoveryEnabled && <p role="status">{t(status.discovering ? "No other Dirlume computers found yet." : "Waiting for the local network…")}</p>}
    {failure && <p role="alert" className="dialog-error">{errorText(failure)}</p>}
    {notice && <p role={notice.error ? "alert" : "status"}>
      {notice.error ? errorText(notice.error) : t("{0} is now available under Dirlume LAN.", notice.peer)}
    </p>}
    {attempt && <PairDialog key={attempt.id} attempt={attempt} onRefresh={refresh} />}
    {forgetting && <Dialog title={t("Forget computer")} tone="warning"
      onClose={working ? undefined : () => setForgetting(null)} footer={<>
        <Button className="secondary" data-initial-focus disabled={working} onClick={() => setForgetting(null)}>{t("Cancel")}</Button>
        <Button className="danger" disabled={working} onClick={() => void act(async () => {
          await api.forgetLanPairing(forgetting.id);
          setForgetting(null);
        })}>{t("Forget computer")}</Button>
      </>}>
      <div className="dialog-body">
        <p>{t("Revoke file access for {0} and remove the saved pairing?", forgetting.name)}</p>
        {error && <p role="alert" className="dialog-error">{errorText(error)}</p>}
      </div>
    </Dialog>}
  </fieldset>;
}
