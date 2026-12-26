import { useEffect, useState } from "react";
import { subscribeConnection } from "@/lib/connection";
import { demoReadOnly } from "@/lib/demo-mode";
import { usePrefs } from "@/lib/prefs";
import { activePackages, snapshot, type Installed, type Snapshot } from "./store";

export function tabKey(item: Installed) {
  return `${item.manifest.id}:${item.publicKey}`;
}

export function offersTab({ manifest }: Installed) {
  // Le paquet officiel déjà signé avant l’introduction du champ reste utilisable.
  return manifest.mainTab ?? (manifest.id === "umbra" && manifest.version === "1.0.0" && manifest.panel.kind === "aliases");
}

const listeners = new Set<(store: Snapshot | null | undefined) => void>();

// Une mutation interrompue peut déjà avoir été appliquée : relire hors du cycle des réglages.
export function updateExtensionTab(store?: Snapshot | null) {
  for (const receive of listeners) receive(store);
}

// Pas de catalogue au démarrage sans onglet épinglé. Une lecture locale ne lance aucun panneau.
export function useExtensionTab() {
  const { extensionTab } = usePrefs();
  const key = demoReadOnly ? null : extensionTab;
  const [resolved, setResolved] = useState<{ key: string; item: Installed | null }>();
  useEffect(() => {
    if (!key) {
      setResolved(undefined);
      return;
    }
    let controller: AbortController | undefined;
    const receive = (store: Snapshot | null | undefined) => {
      if (store === undefined) return reload();
      controller?.abort();
      const item = store && activePackages(store).find((pkg) => offersTab(pkg) && tabKey(pkg) === key);
      setResolved({ key, item: item ?? null });
    };
    function reload() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      snapshot(signal).then((store) => {
        if (!signal.aborted) receive(store);
      }).catch(() => { if (!signal.aborted) receive(null); });
    }
    listeners.add(receive);
    const unsubscribe = subscribeConnection(() => {
      setResolved(undefined);
      reload();
    });
    window.addEventListener("online", reload);
    reload();
    return () => {
      listeners.delete(receive);
      unsubscribe();
      window.removeEventListener("online", reload);
      controller?.abort();
    };
  }, [key]);
  if (!key) return null;
  return resolved?.key === key ? resolved.item : undefined;
}
