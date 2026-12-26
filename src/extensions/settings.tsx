import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Blocks, CodeXml, type LucideIcon } from "lucide-react";
import { Switch, ToggleRow } from "@/components/ui/primitives";
import { usePrefs } from "@/lib/prefs";
import { ApiError, errorText, request } from "@/lib/api";
import { subscribeConnection } from "@/lib/connection";
import { demoReadOnly, READ_ONLY_NOTICE } from "@/lib/demo-mode";
import { panels } from "./registry";
import { access, compatible, PanelBoundary, setEnabled, type Contribution, type Entry } from "./sdk";
import { panelIcons } from "./panel-icons";
import { NativePanel } from "./native";
import { invalidateUmbra } from "./use-umbra";
import { Shop, type ShopSection } from "./shop";
import { activePackages, snapshot, type Installed, type Mutation, type Snapshot } from "./store";
import { offersTab, tabKey, updateExtensionTab } from "./main-tab";
import { card, primary, subtle } from "./styles";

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

export type ExtensionSectionId = `extension:${string}`;

function sectionId(id: string): ExtensionSectionId {
  return `extension:${id}`;
}

type ExtensionNavigation = {
  sections: { id: ExtensionSectionId; label: string; icon: LucideIcon; hint: string; keywords: string; tabKey?: string }[];
  shop: (open: (id: ExtensionSectionId) => void) => ReactElement;
  panel: (id: string | null, onManage: () => void) => ReactElement | null;
};

type Pending = { id?: string; sourceId?: string };

function activeSections(store?: Snapshot, pending?: Pending) {
  if (!store) return [];
  return activePackages(store).filter(({ sourceId, manifest }) =>
    manifest.id !== pending?.id && sourceId !== pending?.sourceId,
  ).map((item) => {
    const { manifest } = item;
    return {
      item,
      id: sectionId(manifest.id),
      tabKey: offersTab(item) ? tabKey(item) : undefined,
      label: manifest.name,
      hint: `Extension · ${manifest.author}`,
      keywords: `extension ${manifest.id} ${manifest.category} ${manifest.description}`,
      icon: panelIcons[manifest.panel.kind],
    };
  });
}

const container = "@container min-w-0 space-y-3 text-[13px] leading-relaxed text-ink-soft [overflow-wrap:anywhere]";

export function ExtensionTabToggle({ value, label, icon: Icon }: { value: string; label: string; icon: LucideIcon }) {
  const { extensionTab, setExtensionTab } = usePrefs();
  const [replacing, setReplacing] = useState<string>();
  const selected = extensionTab === value;
  const hint = "Onglet sur cet appareil uniquement. Le masquer laisse l’extension active.";
  return (
    <div className="[overflow-wrap:anywhere]">
      <ToggleRow icon={<Icon className="size-4" />} label={label} hint={hint} checked={selected}
        onChange={(checked) => {
          if (checked && extensionTab) setReplacing(extensionTab);
          else setExtensionTab(checked ? value : null);
        }} />
      {replacing && extensionTab === replacing && (
        <div className="space-y-2 px-4 pb-3 text-xs text-ink-soft">
          <p>Remplacer l’onglet de l’extension « {replacing.split(":")[0]} » sur cet appareil ?</p>
          <button type="button" className={primary} onClick={() => { setReplacing(undefined); setExtensionTab(value); }}>Remplacer l’onglet</button>
          <button type="button" className={subtle} onClick={() => setReplacing(undefined)}>Annuler</button>
        </div>
      )}
    </div>
  );
}

function ExtensionPanel({ item, signal, manage }: { item: Installed; signal: AbortSignal; manage: () => void }) {
  const { manifest } = item;
  return (
    <div className={container}>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <p className="text-xs text-ink-muted">Extension · <bdi>{manifest.author}</bdi> · v{manifest.version}</p>
        <button type="button" className={subtle} onClick={manage}><Blocks aria-hidden size={16} />Gérer l’extension</button>
      </div>
      {offersTab(item) && (
        <div className="overflow-hidden rounded-2xl border border-line bg-surface">
          <ExtensionTabToggle value={tabKey(item)} label="Afficher dans la navigation" icon={panelIcons[manifest.panel.kind]} />
        </div>
      )}
      <div className={card}>
        <PanelBoundary><NativePanel item={item} signal={signal} /></PanelBoundary>
      </div>
    </div>
  );
}

export function useExtensionSettings(): ExtensionNavigation {
  const [catalog, setCatalog] = useState<{ store?: Snapshot; signal: AbortSignal }>();
  const [section, setSection] = useState<ShopSection>("discover");
  const [pending, setPending] = useState<Pending>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  function refresh(message = "") {
    setError(message);
    setCatalog(undefined);
    setPending(undefined);
    setSection("discover");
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
      if (signal.aborted) return;
      updateExtensionTab(store);
      setCatalog({ store, signal });
    }).catch((reason) => {
      if (signal.aborted) return;
      // En V1, la route PUT /extensions/{id} répond 405 au GET /extensions/store.
      if (reason instanceof ApiError && [404, 405].includes(reason.status)) setCatalog({ signal });
      else setError(errorText(reason));
    });
    return () => { controller.abort(); unsubscribe(); };
  }, [revision]);

  const store = catalog?.store;
  const sections = useMemo(() => activeSections(store, pending), [store, pending]);

  // La boutique peut être quittée pendant une mutation : les droits appartiennent à l’écran de réglages.
  async function update(body?: Mutation, fileId?: string) {
    if (!catalog || pending) return;
    const { signal } = catalog;
    const id = body && "id" in body ? body.id : fileId;
    const sourceId = body?.action === "remove_source" ? body.sourceId : undefined;
    setPending({ id, sourceId });
    if (store && (id || sourceId)) {
      updateExtensionTab({ ...store, installed: store.installed.filter((item) =>
        item.manifest.id !== id && item.sourceId !== sourceId) });
    }
    try {
      const next = await snapshot(signal, body);
      if (signal.aborted) return;
      updateExtensionTab(next);
      setCatalog({ store: next, signal });
      return next;
    } catch (reason) {
      if (signal.aborted) return;
      if (!body) throw reason;
      // Une écriture interrompue peut avoir modifié les droits sur le serveur.
      updateExtensionTab(null);
      refresh(errorText(reason));
    } finally {
      if (signal.aborted && body) updateExtensionTab();
      if (id === "umbra" || sourceId) {
        invalidateUmbra();
      }
      if (!signal.aborted) setPending(undefined);
    }
  }

  function shop(open: (id: ExtensionSectionId) => void) {
    if (demoReadOnly) return <p>{READ_ONLY_NOTICE}</p>;
    return (
      <div className={container}>
        {error && <p role="alert">{error}</p>}
        {!catalog && (error
          ? <button type="button" className={subtle} onClick={() => refresh()}>Réessayer</button>
          : <p role="status">Chargement…</p>)}
        {catalog && (store ? (
          <Shop data={store} signal={catalog.signal} section={section} setSection={setSection}
            pending={!!pending} update={update} open={(id) => open(sectionId(id))}>
            {import.meta.env.DEV && <DebugModules signal={catalog.signal} refresh={refresh} />}
          </Shop>
        ) : <LegacyCatalog signal={catalog.signal} refresh={refresh} />)}
      </div>
    );
  }

  function panel(id: string | null, onManage: () => void) {
    const item = sections.find((entry) => entry.id === id)?.item;
    if (!catalog || !item) return null;
    return <ExtensionPanel key={`${id}:${item.sha256}`} item={item} signal={catalog.signal}
      manage={() => { setSection("installed"); onManage(); }} />;
  }

  return { sections, shop, panel };
}
