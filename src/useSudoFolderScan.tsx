import { useCallback, useRef, useState } from "react";
import { api, placePath, type Listing, type SshPlace } from "./api";
import { SudoDialog } from "./SudoDialog";

type Request = {
  id: number;
  place: SshPlace;
  signal: AbortSignal;
  resolve: (listing: Listing) => void;
  reject: (error: unknown) => void;
  detach: () => void;
};

const denied = "SSH permission denied.";
export type AuthorizeFolderScan = (place: SshPlace, signal: AbortSignal) => Promise<Listing>;

export function useSudoFolderScan(operation: "measure" | "browse" = "measure") {
  const nextId = useRef(0);
  const pending = useRef<Request[]>([]);
  const declined = useRef(new WeakMap<AbortSignal, Set<number>>());
  const authorized = useRef(new Set<number>());
  const [request, setRequest] = useState<Request>();
  const replaceQueue = useCallback((queue: Request[]) => {
    pending.current = queue;
    setRequest(queue[0]);
  }, []);

  const authorize: AuthorizeFolderScan = useCallback(async (place, signal) => {
    const check = () => {
      if (signal.aborted) throw new Error("The folder scan was canceled.");
      if (declined.current.get(signal)?.has(place.id)) throw new Error(denied);
    };
    check();
    // The operation may have been denied just before another scan authorized this connection.
    if (operation === "measure" && authorized.current.has(place.id) &&
        !pending.current.some((other) => other.place.id === place.id)) {
      try {
        return await api.listSsh(place.id, place.segments, undefined, true, signal);
      } catch (error) {
        if ((error instanceof Error ? error.message : String(error)) !== denied) throw error;
        authorized.current.delete(place.id);
      }
      check();
    }
    return new Promise<Listing>((resolve, reject) => {
      const id = ++nextId.current;
      const abort = () => {
        replaceQueue(pending.current.filter((item) => item.id !== id));
        reject(new Error("The folder scan was canceled."));
      };
      signal.addEventListener("abort", abort, { once: true });
      replaceQueue([...pending.current, { id, place, signal, resolve, reject,
        detach: () => signal.removeEventListener("abort", abort) }]);
    });
  }, [operation, replaceQueue]);

  function takeGroup(first: Request) {
    const matches = (item: Request) => operation === "measure" ? item.place.id === first.place.id : item.id === first.id;
    const group = pending.current.filter(matches);
    replaceQueue(pending.current.filter((item) => !matches(item)));
    group.forEach((item) => item.detach());
    return group;
  }

  function cancel(first: Request) {
    // The dialog also calls onClose after a successful confirmation.
    if (!pending.current.some((item) => item.id === first.id)) return;
    for (const item of takeGroup(first)) {
      if (operation === "measure") {
        const ids = declined.current.get(item.signal) ?? new Set<number>();
        ids.add(item.place.id);
        declined.current.set(item.signal, ids);
      }
      item.reject(new Error(denied));
    }
  }

  const prompt = request && <SudoDialog key={request.id} operation={operation} address={request.place.address}
    path={placePath(request.place)} onClose={() => cancel(request)} onConfirm={async (password) => {
      const listing = await api.listSsh(request.place.id, request.place.segments, password, undefined, request.signal);
      if (operation === "measure") authorized.current.add(request.place.id);
      for (const item of takeGroup(request)) {
        if (item.id === request.id) item.resolve(listing);
        else void api.listSsh(item.place.id, item.place.segments, undefined, true, item.signal).then(item.resolve, item.reject);
      }
    }} />;
  return { authorize, prompt };
}
