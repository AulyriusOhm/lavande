import { Component, useEffect, useState, type ReactNode } from "react";
import { Switch } from "@/components/ui/primitives";
import { ApiError, errorText, request } from "@/lib/api";
import { subscribeConnection } from "@/lib/connection";
import { demoReadOnly, READ_ONLY_NOTICE } from "@/lib/demo-mode";
import { panels } from "./registry";
import { access, compatible, setEnabled, type Contribution, type Entry } from "./sdk";

class PanelBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <p role="alert">Impossible d’afficher cette extension.</p> : this.props.children;
  }
}

function ExtensionCard({ initial, panel, signal, onFailure }: {
  initial: Entry;
  onFailure: (message: string) => void;
  panel?: Contribution;
  signal: AbortSignal;
}) {
  const [entry, setEntry] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  async function toggle(enabled: boolean) {
    setConfirming(false);
    setBusy(true);
    try {
      setEntry(await setEnabled(entry, enabled, signal));
    } catch (reason) {
      if (!signal.aborted) onFailure(errorText(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="min-w-0 space-y-3 rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-bold text-ink">{entry.name}</h3>
          <p>{panel?.description ?? "Version du client incompatible."}</p>
        </div>
        {panel && (
          <Switch label={entry.name} checked={entry.enabled} disabled={busy || confirming}
            onChange={(enabled) => enabled ? setConfirming(true) : void toggle(false)} />
        )}
      </div>
      {!panel && entry.enabled && (
        <button type="button" className="focus-ring min-h-11 font-bold text-accent" disabled={busy}
          onClick={() => toggle(false)}>Désactiver cette extension</button>
      )}
      {panel && (
        <ul className="list-inside list-disc text-xs text-ink-muted">
          {entry.capabilities.map((key) => <li key={key}>{access[key]}</li>)}
        </ul>
      )}
      {confirming && (
        <div className="space-y-2 rounded-xl bg-surface-2 p-3">
          <p>Autoriser ces accès pour {entry.name} sur cette instance ?</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="focus-ring min-h-11 px-2 font-semibold" onClick={() => setConfirming(false)}>Annuler</button>
            <button type="button" className="focus-ring min-h-11 rounded-xl bg-accent px-3 font-bold text-accent-contrast" onClick={() => toggle(true)}>Autoriser et activer</button>
          </div>
        </div>
      )}
      {entry.enabled && entry.capabilities.includes("credentials") && (
        <p>La désactivation efface le jeton de Lavande. Pour le révoquer à la source, utilisez le site du fournisseur.</p>
      )}
      {panel && entry.enabled && !busy && (
        <div className="border-t border-line pt-3">
          <PanelBoundary><panel.Panel signal={signal} /></PanelBoundary>
        </div>
      )}
    </section>
  );
}

export function ExtensionsSettings() {
  const [catalog, setCatalog] = useState<{ entries: Entry[]; signal: AbortSignal }>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  function refresh(message = "") {
    setError(message);
    setCatalog(undefined);
    setRevision((value) => value + 1);
  }
  useEffect(() => {
    if (demoReadOnly) return;
    const controller = new AbortController();
    const { signal } = controller;
    const unsubscribe = subscribeConnection(() => {
      controller.abort();
      refresh();
    });
    request<Entry[]>("/extensions", { signal }).then((entries) => {
      if (!Array.isArray(entries) || !entries.every((entry) => entry && typeof entry.id === "string"
        && /^[a-z][a-z0-9-]{0,47}$/.test(entry.id) && typeof entry.name === "string"
        && typeof entry.enabled === "boolean" && Number.isInteger(entry.apiVersion)
        && Array.isArray(entry.capabilities) && entry.capabilities.every((key) => typeof key === "string"))) {
        throw new Error("Catalogue d’extensions invalide.");
      }
      if (!signal.aborted) setCatalog({ entries, signal });
    }).catch((reason) => {
      if (signal.aborted) return;
      setError(reason instanceof ApiError && reason.status === 404
        ? "Cette version du serveur ne prend pas en charge les extensions."
        : errorText(reason));
    });
    return () => { controller.abort(); unsubscribe(); };
  }, [revision]);

  if (demoReadOnly) return <p>{READ_ONLY_NOTICE}</p>;
  return (
    <div className="space-y-3 text-[13px] leading-relaxed text-ink-soft">
      <p>Les extensions sont incluses dans Lavande. Sur un serveur, leur activation s’applique à tous les appareils connectés.</p>
      {error ? <p role="alert">{error}</p> : !catalog && <p role="status">Chargement…</p>}
      {catalog && (
        <div className="space-y-3">
          {catalog.entries.length === 0 && <p>Aucune extension disponible.</p>}
          {catalog.entries.map((entry) => (
            <ExtensionCard key={entry.id} initial={entry} panel={compatible(entry, panels)} signal={catalog.signal} onFailure={refresh} />
          ))}
        </div>
      )}
      <button type="button" className="focus-ring min-h-11 font-bold text-accent" onClick={() => refresh()}>Actualiser les extensions</button>
    </div>
  );
}
