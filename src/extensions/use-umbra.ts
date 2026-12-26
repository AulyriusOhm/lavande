import { useSyncExternalStore } from "react";
import { ApiError, request } from "@/lib/api";
import { subscribeConnection } from "@/lib/connection";
import { demoReadOnly } from "@/lib/demo-mode";
import { storePath } from "./store";
import type { Connection, UmbraSession } from "./umbra-api";

// Une seule lecture du coffre pour les messages d’un même fil. Aucun appel à Umbra.
const listeners = new Set<() => void>();
let controller: AbortController | undefined;
let session: UmbraSession | null = null;
let unsubscribe: (() => void) | undefined;

function publish(value: UmbraSession | null) {
  session = value;
  for (const listener of listeners) listener();
}

export function invalidateUmbra() {
  controller?.abort();
  publish(null);
  if (!listeners.size || demoReadOnly) return;
  controller = new AbortController();
  const { signal } = controller;
  void request<(Connection & { sha256: string }) | null>(`${storePath}/umbra/session`, { signal })
    .then((data) => {
      if (signal.aborted || !data?.binding || !data.destination || !/^[a-f0-9]{64}$/.test(data.sha256)) return;
      const { binding, destination, sha256 } = data;
      publish({
        binding, destination,
        invoke: async (action, input) => {
          signal.throwIfAborted();
          try {
            return await request(`${storePath}/umbra/actions`, {
              method: "POST", body: { sha256, request: { ...input, action } }, signal, timeout: 30_000,
            });
          } catch (error) {
            if (!signal.aborted && error instanceof ApiError && error.kind !== "alias_inactive"
              && [403, 409].includes(error.status)) invalidateUmbra();
            throw error;
          }
        },
      });
    })
    .catch(() => { /* Un ancien démon ou une boîte hors ligne n’expose pas les actions. */ });
}

function reconnect() {
  if (!session) invalidateUmbra();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    unsubscribe = subscribeConnection(invalidateUmbra);
    invalidateUmbra();
    window.addEventListener("online", reconnect);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      unsubscribe?.();
      window.removeEventListener("online", reconnect);
      invalidateUmbra();
    }
  };
}

export function useUmbra() {
  return useSyncExternalStore(subscribe, () => session);
}
