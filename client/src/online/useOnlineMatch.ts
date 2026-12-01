import { useEffect, useState, useSyncExternalStore } from "react";
import { OnlineClient } from "./OnlineClient";

export function useOnlineMatch() {
  const [client] = useState(() => new OnlineClient());
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  useEffect(() => {
    client.resume();
    document.addEventListener("visibilitychange", client.visibility);
    return () => {
      document.removeEventListener("visibilitychange", client.visibility);
      client.dispose();
    };
  }, [client]);
  return { ...state, client };
}
