import { useEffect, useState } from "react";
import { CodeXml } from "lucide-react";
import { Switch } from "@/components/ui/primitives";
import { ApiError, errorText, request } from "@/lib/api";
import { subscribeConnection } from "@/lib/connection";
import { demoReadOnly, READ_ONLY_NOTICE } from "@/lib/demo-mode";
import { panels } from "./registry";
import { access, compatible, PanelBoundary, setEnabled, type Contribution, type Entry } from "./sdk";
import { Shop } from "./shop";
import { snapshot, type Snapshot } from "./store";
import { subtle } from "./styles";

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

type LegacyProps = { signal: AbortSignal; refresh: (message?: string) => void; debug?: boolean };

function LegacyCatalog({ signal, refresh, debug }: LegacyProps) {
  const [entries, setEntries] = useState<Entry[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    request<Entry[]>("/extensions", { signal }).then((entries) => {
      if (!Array.isArray(entries) || !entries.every((entry) => entry && typeof entry.id === "string"
        && /^[a-z][a-z0-9-]{0,47}$/.test(entry.id) && typeof entry.name === "string"
        && typeof entry.enabled === "boolean" && Number.isInteger(entry.apiVersion)
        && Array.isArray(entry.capabilities) && entry.capabilities.every((key) => typeof key === "string"))) {
        throw new Error("Catalogue d’extensions invalide.");
      }
      if (!signal.aborted) setEntries(debug ? entries.filter((entry) => entry.id !== "umbra") : entries);
    }).catch((reason) => {
      if (signal.aborted) return;
      setError(reason instanceof ApiError && reason.status === 404
        ? "Cette version du serveur ne prend pas en charge les extensions."
        : errorText(reason));
    });
  }, [signal, debug]);
  return (
    <div className="space-y-3">
      {!debug && <p>Les extensions sont incluses dans Lavande. Sur un serveur, leur activation s’applique à tous les appareils connectés.</p>}
      {error ? <p role="alert">{error}</p> : !entries && <p role="status">Chargement…</p>}
      {entries?.length === 0 && <p>Aucune extension disponible.</p>}
      {entries?.map((entry) => (
        <ExtensionCard key={entry.id} initial={entry} panel={compatible(entry, panels)} signal={signal} onFailure={refresh} />
      ))}
      {!debug && <button type="button" className={subtle} onClick={() => refresh()}>Actualiser les extensions</button>}
    </div>
  );
}

function DebugModules(props: LegacyProps) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" aria-expanded={open} className={subtle} onClick={() => setOpen(!open)}>
        <CodeXml aria-hidden size={16} />Modules de développement
      </button>
      {open && <LegacyCatalog {...props} debug />}
    </div>
  );
}

export function ExtensionsSettings() {
  const [catalog, setCatalog] = useState<{ store?: Snapshot; signal: AbortSignal }>();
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
    snapshot(signal).then((store) => {
      if (!signal.aborted) setCatalog({ store, signal });
    }).catch((reason) => {
      if (signal.aborted) return;
      // En V1, la route PUT /extensions/{id} répond 405 au GET /extensions/store.
      if (reason instanceof ApiError && [404, 405].includes(reason.status)) setCatalog({ signal });
      else setError(errorText(reason));
    });
    return () => { controller.abort(); unsubscribe(); };
  }, [revision]);

  if (demoReadOnly) return <p>{READ_ONLY_NOTICE}</p>;
  return (
    <div className="@container min-w-0 space-y-3 text-[13px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]">
      {error && <p role="alert">{error}</p>}
      {!catalog && (error
        ? <button type="button" className={subtle} onClick={() => refresh()}>Réessayer</button>
        : <p role="status">Chargement…</p>)}
      {catalog && (catalog.store ? (
        <Shop initial={catalog.store} signal={catalog.signal} onFailure={refresh}>
          {import.meta.env.DEV && <DebugModules signal={catalog.signal} refresh={refresh} />}
        </Shop>
      ) : <LegacyCatalog signal={catalog.signal} refresh={refresh} />)}
    </div>
  );
}
